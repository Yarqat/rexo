import { randomInt } from 'node:crypto';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import { PasswordsService } from '../../auth/passwords.service';
import { sha256 } from '../../common/crypto';
import { ApiError, conflict, notFound, tooManyRequests, validationFailed } from '../../common/errors';
import { log } from '../../common/logger';
import { EncryptionService } from '../../encryption/encryption.service';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import type { MailboxActor } from '../../internal/mailbox-actor';

/** No 0/o/1/i/l: an app password copied by hand cannot turn into another one. */
export const APP_PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const APP_PASSWORD_RE = /^[a-hj-km-np-z2-9]{4}(-[a-hj-km-np-z2-9]{4}){3}$/;
export const APP_PASSWORD_LIMIT = 20;
/** Webmail's own sign-in credential while app passwords are required. */
export const WEBMAIL_CREDENTIAL_DAYS = 30;
// Main-password checks through the internal API, per mailbox. Webmail has
// its own, tighter limits in front; this one stops a webmail bug or a
// leaked internal token from turning the API into a fast guessing oracle.
const CHECK_MAX_FAILURES = 20;
const CHECK_WINDOW_SECONDS = 15 * 60;

export type AppPasswordKind = 'app' | 'webmail';
export type StoppedReason = 'password_changed' | null;

export interface AppPasswordDto {
  id: string;
  name: string;
  createdAt: Date;
  stoppedReason: StoppedReason;
}

export interface AdminAppPasswordDto extends AppPasswordDto {
  kind: AppPasswordKind;
  expiresAt: Date | null;
}

/** sha256 hex of the stored hash; the view computes the same thing in SQL. */
export function passwordFingerprint(passwordHash: string): string {
  return sha256(passwordHash);
}

/** `abcd-efgh-ijkl-mnop`: 16 characters from a 31-letter alphabet, about 79 bits. */
export function newAppPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g += 1) {
    let part = '';
    for (let i = 0; i < 4; i += 1) part += APP_PASSWORD_ALPHABET[randomInt(APP_PASSWORD_ALPHABET.length)];
    groups.push(part);
  }
  return groups.join('-');
}

interface MailboxRow {
  id: string;
  address: string;
  passwordHash: string;
  organizationId: string;
}

@Injectable()
export class AppPasswordsService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly passwords: PasswordsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly encryption: EncryptionService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.grantView();
    this.timer = setInterval(() => {
      this.purgeExpired().catch((err: unknown) => log('warn', 'Could not remove expired webmail sign-in credentials.', { err }));
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * The migration grants SELECT on mail_app_passwords when `rexo_mail`
   * exists; repeating it at start covers a role created later, as
   * PrismaService does for the four original views.
   */
  private async grantView(): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail')
             AND to_regclass('public.mail_app_passwords') IS NOT NULL THEN
            GRANT SELECT ON "mail_app_passwords" TO rexo_mail;
          END IF;
        END
        $$;`);
    } catch (err) {
      log('warn', 'Could not confirm the app password view grant.', { err });
    }
  }

  async purgeExpired(): Promise<void> {
    await this.prisma.mailboxAppPassword.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  }

  // --- organisation option ----------------------------------------------------

  async requiresAppPasswords(organizationId: string): Promise<boolean> {
    const row = await this.prisma.organizationIdentitySettings.findUnique({ where: { organizationId } });
    return row?.requireAppPasswords ?? false;
  }

  async getOrganizationSettings(actor: Actor, organizationId: string): Promise<{ organizationId: string; requireAppPasswords: boolean }> {
    await this.findOrganization(actor, organizationId);
    return { organizationId, requireAppPasswords: await this.requiresAppPasswords(organizationId) };
  }

  async updateOrganizationSettings(
    actor: Actor,
    organizationId: string,
    requireAppPasswords: boolean,
    ctx: AuditContext,
  ): Promise<{ organizationId: string; requireAppPasswords: boolean }> {
    const org = await this.findOrganization(actor, organizationId);
    if (!actor.canManageOrganization(org.id)) throw notFound('This organisation');
    const before = await this.requiresAppPasswords(org.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationIdentitySettings.upsert({
        where: { organizationId: org.id },
        create: { organizationId: org.id, requireAppPasswords },
        update: { requireAppPasswords },
      });
      if (before !== requireAppPasswords) {
        await this.audit.record(
          {
            action: 'organization.app_passwords_policy_change',
            actor,
            targetType: 'organization',
            targetId: org.id,
            target: org.name,
            organizationId: org.id,
            details: { requireAppPasswords },
          },
          ctx,
          tx,
        );
        await this.events.emit(
          'organization.app_passwords_policy_changed',
          { organizationId: org.id, requireAppPasswords },
          { organizationId: org.id },
          tx,
        );
      }
    });
    return { organizationId: org.id, requireAppPasswords };
  }

  private async findOrganization(actor: Actor, id: string): Promise<{ id: string; name: string }> {
    const org = await this.prisma.organization.findFirst({ where: { AND: [{ id }, actor.orgWhere()] }, select: { id: true, name: true } });
    if (!org) throw notFound('This organisation');
    return org;
  }

  // --- mailbox side (webmail) -------------------------------------------------

  private async mailbox(id: string): Promise<MailboxRow> {
    const row = await this.prisma.mailbox.findUnique({
      where: { id },
      select: { id: true, address: true, passwordHash: true, domain: { select: { organizationId: true } } },
    });
    if (!row) throw notFound('This mailbox');
    return { id: row.id, address: row.address, passwordHash: row.passwordHash, organizationId: row.domain.organizationId };
  }

  private stopped(row: { passwordFingerprint: string }, mailbox: MailboxRow): StoppedReason {
    return row.passwordFingerprint === passwordFingerprint(mailbox.passwordHash) ? null : 'password_changed';
  }

  async listForMailbox(actor: MailboxActor): Promise<{ items: AppPasswordDto[]; requireAppPasswords: boolean; limit: number }> {
    const mailbox = await this.mailbox(actor.mailboxId);
    const rows = await this.prisma.mailboxAppPassword.findMany({
      where: { mailboxId: mailbox.id, kind: 'app' },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, stoppedReason: this.stopped(r, mailbox) })),
      requireAppPasswords: await this.requiresAppPasswords(mailbox.organizationId),
      limit: APP_PASSWORD_LIMIT,
    };
  }

  async createForMailbox(actor: MailboxActor, rawName: string, credential?: string): Promise<AppPasswordDto & { password: string }> {
    const name = rawName.trim();
    if (!name) throw validationFailed({ name: 'Give the app password a name, such as "Phone".' });
    const mailbox = await this.mailbox(actor.mailboxId);
    const count = await this.prisma.mailboxAppPassword.count({ where: { mailboxId: mailbox.id, kind: 'app' } });
    if (count >= APP_PASSWORD_LIMIT) {
      throw conflict(
        'app_password_limit',
        `A mailbox can have up to ${APP_PASSWORD_LIMIT} app passwords. Remove one you no longer use, then try again.`,
      );
    }
    const { row, password } = await this.insert(mailbox, 'app', name, null);
    // encrypted-storage: the new password gets its own wrap of the mailbox's
    // key, or is withdrawn again when the key cannot be opened right now.
    await this.encryption.wrapNewAppPassword(mailbox.id, row.id, password, credential, true);
    await this.audit.record({
      action: 'mailbox.app_password_create',
      actorLabel: mailbox.address,
      targetType: 'mailbox',
      targetId: mailbox.id,
      target: mailbox.address,
      organizationId: mailbox.organizationId,
      details: { name },
    });
    await this.events.emit(
      'mailbox.app_password_created',
      { mailboxId: mailbox.id, address: mailbox.address, name },
      { organizationId: mailbox.organizationId, domainId: actor.domainId },
    );
    return { id: row.id, name: row.name, createdAt: row.createdAt, stoppedReason: null, password };
  }

  /** Inserts with a lookup prefix that is unique for the mailbox (retries the rare clash). */
  private async insert(
    mailbox: MailboxRow,
    kind: AppPasswordKind,
    name: string,
    expiresAt: Date | null,
  ): Promise<{ row: { id: string; name: string; createdAt: Date; expiresAt: Date | null }; password: string }> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const password = newAppPassword();
      const secretHash = await this.passwords.hashMailboxPassword(password);
      try {
        const row = await this.prisma.mailboxAppPassword.create({
          data: {
            mailboxId: mailbox.id,
            kind,
            name,
            lookup: password.slice(0, 4),
            secretHash,
            passwordFingerprint: passwordFingerprint(mailbox.passwordHash),
            expiresAt,
          },
          select: { id: true, name: true, createdAt: true, expiresAt: true },
        });
        return { row, password };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
        throw err;
      }
    }
    throw new ApiError(503, 'try_again', 'A new password could not be made just now. Try again.');
  }

  async removeForMailbox(actor: MailboxActor, id: string): Promise<void> {
    const mailbox = await this.mailbox(actor.mailboxId);
    const row = await this.prisma.mailboxAppPassword.findFirst({ where: { id, mailboxId: mailbox.id, kind: 'app' } });
    if (!row) throw notFound('This app password');
    await this.prisma.mailboxAppPassword.delete({ where: { id: row.id } });
    await this.audit.record({
      action: 'mailbox.app_password_revoke',
      actorLabel: mailbox.address,
      targetType: 'mailbox',
      targetId: mailbox.id,
      target: mailbox.address,
      organizationId: mailbox.organizationId,
      details: { name: row.name },
    });
    await this.events.emit(
      'mailbox.app_password_revoked',
      { mailboxId: mailbox.id, address: mailbox.address, name: row.name },
      { organizationId: mailbox.organizationId, domainId: actor.domainId },
    );
  }

  /**
   * Checks the mailbox's own password. Failures are counted per mailbox and
   * refused for a while after too many, so this cannot be used to guess.
   */
  async checkPassword(actor: MailboxActor, password: string): Promise<{ valid: boolean; requireAppPasswords: boolean }> {
    const key = `identity:pwcheck:${actor.mailboxId}`;
    const failures = Number((await this.redis.client.get(key)) ?? 0);
    if (failures >= CHECK_MAX_FAILURES) {
      const ttl = await this.redis.client.ttl(key);
      throw tooManyRequests('Too many wrong passwords for this mailbox. Wait a few minutes and try again.', ttl > 0 ? ttl : 60, 'too_many_attempts');
    }
    const mailbox = await this.mailbox(actor.mailboxId);
    const valid =
      password.length > 0 &&
      Buffer.byteLength(password, 'utf8') <= 72 &&
      (await this.passwords.verifyMailboxPassword(mailbox.passwordHash, password).catch(() => false));
    if (!valid) await this.redis.hit(key, CHECK_WINDOW_SECONDS);
    return { valid, requireAppPasswords: await this.requiresAppPasswords(mailbox.organizationId) };
  }

  /**
   * Webmail's sign-in credential while the organisation requires app
   * passwords: the mailbox password is checked here, and webmail signs in
   * to IMAP and SMTP with the returned secret instead.
   */
  async createWebmailCredential(actor: MailboxActor, password: string): Promise<{ id: string; secret: string; expiresAt: Date }> {
    const check = await this.checkPassword(actor, password);
    if (!check.valid) throw new ApiError(401, 'invalid_credentials', 'That address and password do not match.');
    if (!check.requireAppPasswords) {
      throw conflict('not_needed', 'This mailbox can sign in with its password; no separate webmail credential is needed.');
    }
    const mailbox = await this.mailbox(actor.mailboxId);
    const expiresAt = new Date(Date.now() + WEBMAIL_CREDENTIAL_DAYS * 24 * 3600 * 1000);
    const { row, password: secret } = await this.insert(mailbox, 'webmail', 'Webmail sign-in', expiresAt);
    // encrypted-storage: webmail's credential opens the key like the password
    // does. While the mail is locked (after an administrator's reset) it does
    // not, and the person can still sign in to enter their recovery key.
    await this.encryption.wrapNewAppPassword(mailbox.id, row.id, secret, password, false);
    return { id: row.id, secret, expiresAt };
  }

  async removeWebmailCredential(actor: MailboxActor, id: string): Promise<void> {
    await this.prisma.mailboxAppPassword.deleteMany({ where: { id, mailboxId: actor.mailboxId, kind: 'webmail' } });
  }

  // --- administrator side -----------------------------------------------------

  private async scopedMailbox(actor: Actor, mailboxId: string): Promise<MailboxRow> {
    const row = await this.prisma.mailbox.findFirst({
      where: { AND: [{ id: mailboxId }, actor.mailboxWhere()] },
      select: { id: true, address: true, passwordHash: true, domain: { select: { organizationId: true } } },
    });
    if (!row) throw notFound('This mailbox');
    return { id: row.id, address: row.address, passwordHash: row.passwordHash, organizationId: row.domain.organizationId };
  }

  async listForAdmin(actor: Actor, mailboxId: string): Promise<{ items: AdminAppPasswordDto[] }> {
    const mailbox = await this.scopedMailbox(actor, mailboxId);
    const rows = await this.prisma.mailboxAppPassword.findMany({
      where: { mailboxId: mailbox.id, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind as AppPasswordKind,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        stoppedReason: this.stopped(r, mailbox),
      })),
    };
  }

  async removeForAdmin(actor: Actor, mailboxId: string, id: string, ctx: AuditContext): Promise<void> {
    const mailbox = await this.scopedMailbox(actor, mailboxId);
    const row = await this.prisma.mailboxAppPassword.findFirst({ where: { id, mailboxId: mailbox.id } });
    if (!row) throw notFound('This app password');
    await this.prisma.$transaction(async (tx) => {
      await tx.mailboxAppPassword.delete({ where: { id: row.id } });
      await this.audit.record(
        {
          action: 'mailbox.app_password_revoke',
          actor,
          targetType: 'mailbox',
          targetId: mailbox.id,
          target: mailbox.address,
          organizationId: mailbox.organizationId,
          details: { name: row.name, kind: row.kind },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'mailbox.app_password_revoked',
        { mailboxId: mailbox.id, address: mailbox.address, name: row.name },
        { organizationId: mailbox.organizationId },
        tx,
      );
    });
  }
}
