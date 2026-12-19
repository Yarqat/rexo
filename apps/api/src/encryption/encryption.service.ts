import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { MailboxEncryption, Prisma } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { sha256 } from '../common/crypto';
import { ApiError, conflict, notFound, tooManyRequests, upstreamUnavailable, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { agentMessage, AgentHttp } from '../migration/agent-http';
import type { EncryptionChoice, MailboxEncryptionDto, OrganizationEncryptionDto } from './encryption.dto';
import {
  credentialSecret,
  encryptionEnabled,
  encryptionState,
  KEY_SECRET_RE,
  keyCheck,
  newKeySecret,
  newRecoveryKey,
  normalizeRecoveryKey,
  recoverySecret,
  WRAP_OPTIONS,
} from './keys';

type Db = PrismaService | Prisma.TransactionClient;

/** What the API needs to know about a mailbox to talk about its encryption. */
interface MailboxForCrypt {
  id: string;
  address: string;
  shared: boolean;
  passwordHash: string;
  domainId: string;
  organizationId: string;
  maildir: string;
  encryption: MailboxEncryption | null;
}

/** The latest "encrypt existing mail" run, as stored in mailbox_encryption.existing_job. */
export interface ExistingMailJob {
  id: string;
  state: 'running' | 'finished' | 'failed' | 'cancelled';
  detail: string;
  /** Messages found unencrypted when the run started (null until the agent has counted). */
  total: number | null;
  done: number;
  partial: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface WebmailEncryptionStatus extends MailboxEncryptionDto {
  /** The switch that applies to this mailbox right now (its own choice, else the organisation's). */
  enabled: boolean;
  /** True when an administrator reset the password and the recovery key is needed. */
  locked: boolean;
  existingMail: ExistingMailJob | null;
  /** Messages still stored unencrypted, when the mail server could count them. */
  unencryptedMessages: number | null;
}

interface AgentJob {
  id: string;
  state: string;
  detail: string;
  partial: boolean;
  sourceMessages: number | null;
  copiedMessages: number;
}

const LOCK_SECONDS = 120;
const FAILURE_LIMIT = 10;
const FAILURE_WINDOW_SECONDS = 15 * 60;

/** Same shape as the `maildirOf` the mailbox service uses (kept here to avoid a circular import). */
function maildirOf(m: { id: string; domainId: string; legacyMaildir: string | null }): string {
  return m.legacyMaildir ?? `${m.domainId}/${m.id}/`;
}

const hasKeys = (row: MailboxEncryption | null | undefined): row is MailboxEncryption => Boolean(row?.keyCheck);
const isLocked = (row: MailboxEncryption | null | undefined): boolean =>
  hasKeys(row) && (row.lockedAt !== null || row.passwordWrap === null);

/**
 * Encrypted storage: the organisation switch, the per-mailbox choice and the
 * whole life of a mailbox's keys (made at sign-in, re-wrapped when the
 * password changes, locked by an administrator's reset, opened again with
 * the recovery key). Dovecot does the encrypting; see the migration
 * 20261219200100_encrypted_storage and conf.d/35-encrypted-storage.conf.
 *
 * The mailbox secret K only ever exists in memory here and in the agent's
 * one-command configuration file. Wraps never leave the database.
 */
@Injectable()
export class EncryptionService implements OnModuleInit {
  private readonly agent: AgentHttp;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly passwords: PasswordsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    @Inject(CONFIG) config: AppConfig,
  ) {
    this.agent = new AgentHttp({
      baseUrl: config.migrationAgentUrl,
      token: config.migrationAgentToken,
      name: 'migration agent',
      unavailable: () =>
        upstreamUnavailable(
          'encryption_unavailable',
          "Encrypted storage cannot reach the mail server's helper right now, so keys cannot be made or opened. Check that the Dovecot service is running (rexo status), then try again.",
        ),
    });
  }

  /** The migration grants EXECUTE when rexo_mail exists; repeating it at start covers a role made later. */
  async onModuleInit(): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(`
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail')
             AND to_regprocedure('public.rexo_mail_crypt_unwrap(bytea, text)') IS NOT NULL THEN
            GRANT EXECUTE ON FUNCTION rexo_mail_crypt_unwrap(bytea, text) TO rexo_mail;
          END IF;
        END
        $$;`);
    } catch (err) {
      log('warn', 'Could not confirm the encrypted storage function grant.', { err });
    }
  }

  // --- wrapping ------------------------------------------------------------------

  private async wrap(key: string, secret: string, db: Db = this.prisma): Promise<Uint8Array<ArrayBuffer>> {
    const rows = await db.$queryRaw<Array<{ w: Uint8Array<ArrayBuffer> }>>`SELECT pgp_sym_encrypt(${key}, ${secret}, ${WRAP_OPTIONS}) AS w`;
    const wrapped = rows[0]?.w;
    if (!wrapped) throw new Error('pgp_sym_encrypt returned nothing');
    return new Uint8Array(wrapped);
  }

  /** K from a wrap, or null. The same function Dovecot's sign-in query uses. */
  private async unwrap(wrapped: Uint8Array | null | undefined, secret: string, expectedCheck: string | null): Promise<string | null> {
    if (!wrapped || !expectedCheck) return null;
    const rows = await this.prisma.$queryRaw<Array<{ k: string | null }>>`SELECT rexo_mail_crypt_unwrap(${Buffer.from(wrapped)}, ${secret}) AS k`;
    const key = rows[0]?.k ?? null;
    if (!key || !KEY_SECRET_RE.test(key) || keyCheck(key) !== expectedCheck) return null;
    return key;
  }

  // --- reading state ---------------------------------------------------------------

  private async organizationOn(organizationId: string, db: Db = this.prisma): Promise<boolean> {
    const row = await db.organizationEncryptionSettings.findUnique({ where: { organizationId } });
    return row?.encryptedStorage ?? false;
  }

  private describe(m: { shared: boolean; encryption: MailboxEncryption | null }, organizationOn: boolean): MailboxEncryptionDto & { enabled: boolean; locked: boolean } {
    const row = m.encryption;
    const choice: EncryptionChoice = row?.choice === 'on' || row?.choice === 'off' ? row.choice : 'organization';
    const enabled = encryptionEnabled({ shared: m.shared, choice: row?.choice, organizationOn });
    const keys = hasKeys(row);
    const locked = isLocked(row);
    return {
      state: encryptionState({ enabled, keys, locked }),
      choice,
      keys,
      recoveryKeySaved: Boolean(keys && row?.recoveryWrap && row.recoverySavedAt),
      enabled,
      locked,
    };
  }

  /** Status of several mailboxes at once, for the admin panel's list. */
  async describeMany(rows: Array<{ id: string; shared: boolean; organizationId: string; encryption: MailboxEncryption | null }>): Promise<Map<string, MailboxEncryptionDto>> {
    const orgIds = [...new Set(rows.map((r) => r.organizationId))];
    const settings = orgIds.length
      ? await this.prisma.organizationEncryptionSettings.findMany({ where: { organizationId: { in: orgIds } } })
      : [];
    const on = new Map(settings.map((s) => [s.organizationId, s.encryptedStorage]));
    const out = new Map<string, MailboxEncryptionDto>();
    for (const r of rows) {
      const { state, choice, keys, recoveryKeySaved } = this.describe(r, on.get(r.organizationId) ?? false);
      out.set(r.id, { state, choice, keys, recoveryKeySaved });
    }
    return out;
  }

  private async loadMailbox(where: Prisma.MailboxWhereInput): Promise<MailboxForCrypt | null> {
    const row = await this.prisma.mailbox.findFirst({
      where,
      select: {
        id: true,
        address: true,
        shared: true,
        passwordHash: true,
        domainId: true,
        legacyMaildir: true,
        domain: { select: { organizationId: true } },
        encryption: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      address: row.address,
      shared: row.shared,
      passwordHash: row.passwordHash,
      domainId: row.domainId,
      organizationId: row.domain.organizationId,
      maildir: maildirOf(row),
      encryption: row.encryption,
    };
  }

  private async mailboxFor(actor: MailboxActor): Promise<MailboxForCrypt> {
    const m = await this.loadMailbox({ id: actor.mailboxId });
    if (!m) throw notFound('This mailbox');
    return m;
  }

  // --- administrator side ----------------------------------------------------------

  private async scopedOrganization(actor: Actor, id: string): Promise<{ id: string; name: string }> {
    const org = await this.prisma.organization.findFirst({ where: { AND: [{ id }, actor.orgWhere()] }, select: { id: true, name: true } });
    if (!org) throw notFound('This organisation');
    return org;
  }

  async getOrganization(actor: Actor, organizationId: string): Promise<OrganizationEncryptionDto> {
    const org = await this.scopedOrganization(actor, organizationId);
    return this.organizationDto(org.id);
  }

  private async organizationDto(organizationId: string): Promise<OrganizationEncryptionDto> {
    const on = await this.organizationOn(organizationId);
    const rows = await this.prisma.mailbox.findMany({
      where: { shared: false, domain: { organizationId } },
      select: { shared: true, encryption: true },
    });
    const counts = { mailboxes: rows.length, on: 0, waiting: 0, locked: 0, off: 0 };
    for (const r of rows) counts[this.describe(r, on).state] += 1;
    return { organizationId, encryptedStorage: on, counts };
  }

  async updateOrganization(actor: Actor, organizationId: string, encryptedStorage: boolean, ctx: AuditContext): Promise<OrganizationEncryptionDto> {
    const org = await this.scopedOrganization(actor, organizationId);
    if (!actor.canManageOrganization(org.id)) throw notFound('This organisation');
    const before = await this.organizationOn(org.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationEncryptionSettings.upsert({
        where: { organizationId: org.id },
        create: { organizationId: org.id, encryptedStorage },
        update: { encryptedStorage },
      });
      if (before !== encryptedStorage) {
        await this.audit.record(
          {
            action: encryptedStorage ? 'organization.encrypted_storage_on' : 'organization.encrypted_storage_off',
            actor,
            targetType: 'organization',
            targetId: org.id,
            target: org.name,
            organizationId: org.id,
          },
          ctx,
          tx,
        );
        await this.events.emit('organization.encrypted_storage_changed', { organizationId: org.id, encryptedStorage }, { organizationId: org.id }, tx);
      }
    });
    return this.organizationDto(org.id);
  }

  async getMailbox(actor: Actor, mailboxId: string): Promise<MailboxEncryptionDto> {
    const m = await this.loadMailbox({ AND: [{ id: mailboxId, shared: false }, actor.mailboxWhere()] });
    if (!m) throw notFound('This mailbox');
    const { state, choice, keys, recoveryKeySaved } = this.describe(m, await this.organizationOn(m.organizationId));
    return { state, choice, keys, recoveryKeySaved };
  }

  async setMailboxChoice(actor: Actor, mailboxId: string, choice: EncryptionChoice, ctx: AuditContext): Promise<MailboxEncryptionDto> {
    const m = await this.loadMailbox({ AND: [{ id: mailboxId, shared: false }, actor.mailboxWhere()] });
    if (!m) throw notFound('This mailbox');
    const stored = choice === 'organization' ? null : choice;
    await this.prisma.$transaction(async (tx) => {
      await tx.mailboxEncryption.upsert({
        where: { mailboxId: m.id },
        create: { mailboxId: m.id, choice: stored },
        update: { choice: stored },
      });
      if ((m.encryption?.choice ?? null) !== stored) {
        await this.audit.record(
          {
            action: 'mailbox.encrypted_storage_choice',
            actor,
            targetType: 'mailbox',
            targetId: m.id,
            target: m.address,
            organizationId: m.organizationId,
            details: { choice },
          },
          ctx,
          tx,
        );
      }
    });
    return this.getMailbox(actor, m.id);
  }

  // --- guards used by other features ---------------------------------------------

  /** True when the mailbox has keys or is switched on (its mail is, or will be, encrypted to its own key). */
  async encryptsMail(mailboxId: string): Promise<boolean> {
    const m = await this.loadMailbox({ id: mailboxId });
    if (!m) return false;
    const d = this.describe(m, await this.organizationOn(m.organizationId));
    return d.keys || d.enabled;
  }

  /** Delegation shares the owner's own mail, which mail_crypt encrypts to the owner's key only. */
  async assertCanDelegate(mailboxId: string): Promise<void> {
    if (await this.encryptsMail(mailboxId)) {
      throw conflict(
        'encrypted_storage',
        "This mailbox uses encrypted storage: its mail is encrypted with its owner's own key, so nobody else can open it. Delegation is not available for it.",
      );
    }
  }

  /**
   * Copying mail in from another server or from a backup reads the mail
   * already in the mailbox, which needs the person's key.
   */
  async assertNoKeys(mailboxId: string, what: 'migration' | 'restore'): Promise<void> {
    const row = await this.prisma.mailboxEncryption.findUnique({ where: { mailboxId }, select: { keyCheck: true } });
    if (!row?.keyCheck) return;
    throw conflict(
      'encrypted_storage',
      what === 'migration'
        ? 'This mailbox uses encrypted storage, and copying mail in from another server needs to read the mail already here. Move mail in before turning encrypted storage on, then use "Encrypt my existing mail" in webmail.'
        : 'This mailbox uses encrypted storage. Restored mail cannot be imported into it, because the server cannot read encrypted mail without the person signing in. Restore its whole mail folder and the database from the same backup instead (see the encrypted storage documentation).',
    );
  }

  // --- making keys -----------------------------------------------------------------

  private async withLock<T>(mailboxId: string, fn: () => Promise<T>): Promise<T> {
    const key = `encryption:lock:${mailboxId}`;
    const token = randomUUID();
    const got = await this.redis.client.set(key, token, 'EX', LOCK_SECONDS, 'NX');
    if (got !== 'OK') {
      throw conflict('encryption_busy', 'The keys of this mailbox are being changed right now. Try again in a moment.');
    }
    try {
      return await fn();
    } finally {
      if ((await this.redis.client.get(key)) === token) await this.redis.client.del(key);
    }
  }

  private async callAgent<T>(path: string, body: unknown, timeoutMs = 120_000): Promise<T> {
    const reply = await this.agent.call<T>('POST', path, body, timeoutMs);
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    const message = agentMessage(reply.body, 'The mail server could not do this.');
    if (reply.status === 409) throw conflict('keys_exist', message);
    if (reply.status === 429) throw conflict('encryption_busy', message);
    if (reply.status === 400) throw new ApiError(502, 'encryption_failed', message);
    throw upstreamUnavailable('encryption_failed', message);
  }

  /**
   * Makes the mailbox's keys with Dovecot, protected by a new K, and stores K
   * wrapped with the password. Throws when the mail server cannot do it.
   */
  async createKeys(mailbox: { id: string; address: string }, password: string): Promise<void> {
    await this.withLock(mailbox.id, async () => {
      const current = await this.prisma.mailboxEncryption.findUnique({ where: { mailboxId: mailbox.id }, select: { keyCheck: true } });
      if (current?.keyCheck) return;
      const key = newKeySecret();
      await this.callAgent('/crypt/keys', { user: mailbox.address, key });
      const passwordWrap = await this.wrap(key, credentialSecret(password));
      await this.prisma.mailboxEncryption.upsert({
        where: { mailboxId: mailbox.id },
        create: { mailboxId: mailbox.id, keyCheck: keyCheck(key), passwordWrap, keysCreatedAt: new Date() },
        update: { keyCheck: keyCheck(key), passwordWrap, keysCreatedAt: new Date(), lockedAt: null, recoveryWrap: null, recoverySavedAt: null },
      });
      await this.audit.record({
        action: 'mailbox.encryption_keys_created',
        actorLabel: mailbox.address,
        targetType: 'mailbox',
        targetId: mailbox.id,
        target: mailbox.address,
      });
    });
  }

  /** createKeys for a moment when the password is known anyway; a failure only leaves the mailbox waiting. */
  async createKeysIfWanted(mailboxId: string, password: string): Promise<boolean> {
    const m = await this.loadMailbox({ id: mailboxId });
    if (!m || hasKeys(m.encryption) || !this.agent.configured) return false;
    if (!this.describe(m, await this.organizationOn(m.organizationId)).enabled) return false;
    try {
      await this.createKeys(m, password);
      return true;
    } catch (err) {
      log('warn', 'Encrypted storage keys were not made yet; they will be made at the next sign-in.', { mailbox: m.address, err });
      return false;
    }
  }

  // --- password changes --------------------------------------------------------------

  /**
   * An administrator sets a new password. Without the old one, K cannot be
   * wrapped again: the mailbox is locked until the person enters their
   * recovery key. The caller must have the address typed to confirm.
   */
  async lockForAdminReset(mailboxId: string, address: string, confirmAddress: string | undefined, tx: Prisma.TransactionClient): Promise<boolean> {
    const row = await tx.mailboxEncryption.findUnique({ where: { mailboxId } });
    if (!hasKeys(row)) return false;
    if ((confirmAddress ?? '').trim().toLowerCase() !== address) {
      throw conflict(
        'encrypted_storage_reset',
        `${address} stores its mail encrypted. After a password reset that mail can only be read again with the person's recovery key. Type the address to confirm.`,
        { confirmAddress: 'Type the mailbox address to confirm.' },
      );
    }
    await tx.mailboxEncryption.update({ where: { mailboxId }, data: { passwordWrap: null, lockedAt: new Date() } });
    await tx.mailboxAppPassword.updateMany({ where: { mailboxId }, data: { keyWrap: null } });
    return true;
  }

  /**
   * The person changes their own password in webmail: checked against the
   * current one, and K is wrapped again with the new one in the same step.
   */
  async changeOwnPassword(actor: MailboxActor, currentPassword: string, newPassword: string): Promise<{ ok: true }> {
    await this.limitFailures(`identity:pwchange:${actor.mailboxId}`);
    const m = await this.mailboxFor(actor);
    if (!(await this.checkMailboxPassword(m, currentPassword))) {
      await this.countFailure(`identity:pwchange:${actor.mailboxId}`);
      throw validationFailed({ currentPassword: 'This is not your current password.' });
    }
    this.passwords.checkPolicy(newPassword, 'mailbox', 'newPassword');
    if (newPassword === currentPassword) throw validationFailed({ newPassword: 'Choose a password that is different from the current one.' });
    const passwordHash = await this.passwords.hashMailboxPassword(newPassword);
    let newWrap: Uint8Array<ArrayBuffer> | null = null;
    if (hasKeys(m.encryption) && !isLocked(m.encryption)) {
      const key = await this.unwrap(m.encryption.passwordWrap, credentialSecret(currentPassword), m.encryption.keyCheck);
      if (key) newWrap = await this.wrap(key, credentialSecret(newPassword));
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.mailbox.update({ where: { id: m.id }, data: { passwordHash } });
      if (newWrap) await tx.mailboxEncryption.update({ where: { mailboxId: m.id }, data: { passwordWrap: newWrap } });
      // App passwords stop working with a new password (mail_app_passwords
      // compares fingerprints); their wraps go with them.
      await tx.mailboxAppPassword.updateMany({ where: { mailboxId: m.id }, data: { keyWrap: null } });
      await tx.session.deleteMany({ where: { admin: { mailboxId: m.id } } });
      await this.audit.record(
        {
          action: 'mailbox.password_change',
          actorLabel: m.address,
          targetType: 'mailbox',
          targetId: m.id,
          target: m.address,
          organizationId: m.organizationId,
          details: { encryptedStorageRewrapped: newWrap !== null },
        },
        {},
        tx,
      );
    });
    return { ok: true };
  }

  // --- the person's side (webmail) ---------------------------------------------------

  private async limitFailures(key: string): Promise<void> {
    const failures = Number((await this.redis.client.get(key)) ?? 0);
    if (failures >= FAILURE_LIMIT) {
      const ttl = await this.redis.client.ttl(key);
      throw tooManyRequests('Too many wrong attempts. Wait a few minutes and try again.', ttl > 0 ? ttl : 60, 'too_many_attempts');
    }
  }

  private async countFailure(key: string): Promise<void> {
    await this.redis.hit(key, FAILURE_WINDOW_SECONDS);
  }

  private async checkMailboxPassword(m: MailboxForCrypt, password: string): Promise<boolean> {
    if (!password || Buffer.byteLength(password, 'utf8') > 72) return false;
    return this.passwords.verifyMailboxPassword(m.passwordHash, password).catch(() => false);
  }

  private async requirePassword(m: MailboxForCrypt, password: string, field = 'password'): Promise<void> {
    const key = `encryption:pw:${m.id}`;
    await this.limitFailures(key);
    if (!(await this.checkMailboxPassword(m, password))) {
      await this.countFailure(key);
      throw validationFailed({ [field]: 'This is not your current password.' });
    }
  }

  /** The app password row a credential belongs to (webmail's own sign-in credential included), when it is current. */
  private async appPasswordFor(m: MailboxForCrypt, credential: string): Promise<{ id: string; keyWrap: Uint8Array | null } | null> {
    const lookup = credential.slice(0, 4);
    if (!/^[a-z0-9]{4}$/.test(lookup)) return null;
    const row = await this.prisma.mailboxAppPassword.findFirst({
      where: { mailboxId: m.id, lookup, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { id: true, secretHash: true, passwordFingerprint: true, keyWrap: true },
    });
    if (!row || row.passwordFingerprint !== sha256(m.passwordHash)) return null;
    const ok = await this.passwords.verifyMailboxPassword(row.secretHash, credential).catch(() => false);
    return ok ? { id: row.id, keyWrap: row.keyWrap } : null;
  }

  /**
   * K from whatever webmail signs in with: the mailbox password, or an app
   * password / webmail credential that carries its own wrap.
   */
  async keyFromCredential(m: MailboxForCrypt, credential: string): Promise<string | null> {
    const row = m.encryption;
    if (!hasKeys(row) || !credential) return null;
    const fromPassword = await this.unwrap(row.passwordWrap, credentialSecret(credential), row.keyCheck);
    if (fromPassword) return fromPassword;
    const app = await this.appPasswordFor(m, credential);
    return app ? this.unwrap(app.keyWrap, credentialSecret(credential), row.keyCheck) : null;
  }

  private async wrapForCredential(m: MailboxForCrypt, credential: string | undefined, key: string): Promise<void> {
    if (!credential) return;
    const app = await this.appPasswordFor(m, credential);
    if (!app) return;
    await this.prisma.mailboxAppPassword.update({ where: { id: app.id }, data: { keyWrap: await this.wrap(key, credentialSecret(credential)) } });
  }

  /**
   * Called by the app-password service right after it made a new app
   * password (or webmail credential), with the credential the person is
   * using now. `required`: refuse when the mailbox has keys but K cannot be
   * opened, instead of making a password that cannot read encrypted mail.
   */
  async wrapNewAppPassword(mailboxId: string, appPasswordId: string, plain: string, credential: string | undefined, required: boolean): Promise<void> {
    const m = await this.loadMailbox({ id: mailboxId });
    if (!m || !hasKeys(m.encryption)) return;
    const key = credential ? await this.keyFromCredential(m, credential) : null;
    if (!key) {
      if (required) {
        await this.prisma.mailboxAppPassword.delete({ where: { id: appPasswordId } }).catch(() => undefined);
        throw conflict(
          'encryption_locked',
          'Your mail is stored encrypted and is locked right now, so a new app password could not open it. Unlock it with your recovery key first, or sign out and sign in again.',
        );
      }
      return;
    }
    await this.prisma.mailboxAppPassword.update({ where: { id: appPasswordId }, data: { keyWrap: await this.wrap(key, credentialSecret(plain)) } });
  }

  /** Whether the mailbox has keys at all (cheap check for other services). */
  async mailboxHasKeys(mailboxId: string): Promise<boolean> {
    const row = await this.prisma.mailboxEncryption.findUnique({ where: { mailboxId }, select: { keyCheck: true } });
    return Boolean(row?.keyCheck);
  }

  private async storeRecoveryKey(mailboxId: string, key: string): Promise<string> {
    const recoveryKey = newRecoveryKey();
    const normalized = normalizeRecoveryKey(recoveryKey);
    if (!normalized) throw new Error('a new recovery key did not normalise');
    const recoveryWrap = await this.wrap(key, recoverySecret(normalized));
    await this.prisma.mailboxEncryption.update({ where: { mailboxId }, data: { recoveryWrap, recoverySavedAt: null } });
    return recoveryKey;
  }

  /**
   * Webmail, right after a successful sign-in (password checked, passkey
   * done). Makes the keys when encryption is on and there are none yet,
   * and hands out a recovery key while the person has not saved one.
   */
  async onSignIn(actor: MailboxActor, password: string): Promise<WebmailEncryptionStatus & { recoveryKey?: string }> {
    let m = await this.mailboxFor(actor);
    await this.requirePassword(m, password);
    const on = await this.organizationOn(m.organizationId);
    if (!hasKeys(m.encryption) && this.describe(m, on).enabled && this.agent.configured) {
      try {
        await this.createKeys(m, password);
      } catch (err) {
        log('warn', 'Encrypted storage keys could not be made at sign-in.', { mailbox: m.address, err });
      }
      m = await this.mailboxFor(actor);
    }
    const status = await this.statusOf(m, on, false);
    if (!hasKeys(m.encryption) || isLocked(m.encryption)) return status;
    const key = await this.unwrap(m.encryption.passwordWrap, credentialSecret(password), m.encryption.keyCheck);
    if (!key) return { ...status, state: 'locked', locked: true };
    if (m.encryption.recoveryWrap && m.encryption.recoverySavedAt) return status;
    const recoveryKey = await this.storeRecoveryKey(m.id, key);
    return { ...status, recoveryKeySaved: false, recoveryKey };
  }

  async status(actor: MailboxActor, withCounts: boolean): Promise<WebmailEncryptionStatus> {
    const m = await this.mailboxFor(actor);
    return this.statusOf(m, await this.organizationOn(m.organizationId), withCounts);
  }

  private async statusOf(m: MailboxForCrypt, organizationOn: boolean, withCounts: boolean): Promise<WebmailEncryptionStatus> {
    const d = this.describe(m, organizationOn);
    const existingMail = await this.refreshExistingJob(m);
    let unencryptedMessages: number | null = null;
    if (withCounts && d.keys && this.agent.configured) {
      try {
        const scan = await this.callAgent<{ plain?: unknown }>('/crypt/scan', { user: m.address, maildir: m.maildir }, 60_000);
        unencryptedMessages = typeof scan.plain === 'number' ? scan.plain : null;
      } catch {
        unencryptedMessages = null;
      }
    }
    return { ...d, existingMail, unencryptedMessages };
  }

  /** A new recovery key; the old one stops working. Needs the password (or the session's credential) to open K. */
  async newRecoveryKeyFor(actor: MailboxActor, password: string): Promise<{ recoveryKey: string }> {
    const m = await this.mailboxFor(actor);
    if (!hasKeys(m.encryption)) throw conflict('no_keys', 'This mailbox has no encryption keys yet, so it has no recovery key.');
    if (isLocked(m.encryption)) throw conflict('encryption_locked', 'Your encrypted mail is locked. Enter your current recovery key first.');
    await this.requirePassword(m, password);
    const key = await this.unwrap(m.encryption.passwordWrap, credentialSecret(password), m.encryption.keyCheck);
    if (!key) throw conflict('encryption_locked', 'Your password does not open your encrypted mail. Enter your recovery key first.');
    const recoveryKey = await this.storeRecoveryKey(m.id, key);
    await this.audit.record({ action: 'mailbox.recovery_key_created', actorLabel: m.address, targetType: 'mailbox', targetId: m.id, target: m.address, organizationId: m.organizationId });
    return { recoveryKey };
  }

  async confirmRecoveryKey(actor: MailboxActor): Promise<WebmailEncryptionStatus> {
    const m = await this.mailboxFor(actor);
    if (!m.encryption?.recoveryWrap) throw conflict('no_recovery_key', 'There is no recovery key to confirm. Create one first.');
    await this.prisma.mailboxEncryption.update({ where: { mailboxId: m.id }, data: { recoverySavedAt: new Date() } });
    return this.status(actor, false);
  }

  /** After an administrator's reset: the recovery key opens K, which is then wrapped with the current password. */
  async recover(actor: MailboxActor, recoveryKey: string, password: string, sessionCredential?: string): Promise<WebmailEncryptionStatus> {
    const m = await this.mailboxFor(actor);
    const row = m.encryption;
    if (!hasKeys(row)) throw conflict('no_keys', 'This mailbox has no encryption keys, so there is nothing to unlock.');
    const failures = `encryption:recover:${m.id}`;
    await this.limitFailures(failures);
    const normalized = normalizeRecoveryKey(recoveryKey);
    if (!normalized) throw validationFailed({ recoveryKey: 'A recovery key has 24 letters and numbers, like ABCD-EFGH-JKMN-PQRS-TVWX-YZ23.' });
    await this.requirePassword(m, password);
    const key = await this.unwrap(row.recoveryWrap, recoverySecret(normalized), row.keyCheck);
    if (!key) {
      await this.countFailure(failures);
      throw validationFailed({ recoveryKey: 'This recovery key does not match. Check it and try again; only the newest key you were shown works.' });
    }
    const passwordWrap = await this.wrap(key, credentialSecret(password));
    await this.prisma.mailboxEncryption.update({
      where: { mailboxId: m.id },
      data: { passwordWrap, lockedAt: null, recoverySavedAt: row.recoverySavedAt ?? new Date() },
    });
    await this.wrapForCredential(m, sessionCredential, key);
    await this.audit.record({ action: 'mailbox.encryption_recovered', actorLabel: m.address, targetType: 'mailbox', targetId: m.id, target: m.address, organizationId: m.organizationId });
    return this.status(actor, false);
  }

  /**
   * The person has no recovery key: new keys, so new mail can be read again.
   * Mail encrypted with the old keys stays on the server and stays unreadable.
   */
  async startOver(actor: MailboxActor, password: string, confirm: boolean, sessionCredential?: string): Promise<{ recoveryKey: string; foldersNotRenewed: string[] }> {
    const m = await this.mailboxFor(actor);
    const row = m.encryption;
    if (!hasKeys(row)) throw conflict('no_keys', 'This mailbox has no encryption keys, so there is nothing to start over.');
    if (!confirm) throw validationFailed({ confirm: 'Confirm that mail encrypted with the old keys will stay unreadable.' });
    await this.requirePassword(m, password);
    if (!isLocked(row) && (await this.unwrap(row.passwordWrap, credentialSecret(password), row.keyCheck))) {
      throw conflict('not_locked', 'Your encrypted mail is not locked, so there is no need to start over.');
    }
    return this.withLock(m.id, async () => {
      const key = newKeySecret();
      const reply = await this.callAgent<{ foldersNotRenewed?: unknown }>('/crypt/replace-keys', { user: m.address, key });
      const passwordWrap = await this.wrap(key, credentialSecret(password));
      await this.prisma.$transaction(async (tx) => {
        await tx.mailboxEncryption.update({
          where: { mailboxId: m.id },
          data: {
            keyCheck: keyCheck(key),
            passwordWrap,
            recoveryWrap: null,
            recoverySavedAt: null,
            lockedAt: null,
            keysCreatedAt: new Date(),
            generation: { increment: 1 },
          },
        });
        await tx.mailboxAppPassword.updateMany({ where: { mailboxId: m.id }, data: { keyWrap: null } });
      });
      const recoveryKey = await this.storeRecoveryKey(m.id, key);
      const fresh = await this.mailboxFor(actor);
      await this.wrapForCredential(fresh, sessionCredential, key);
      await this.audit.record({
        action: 'mailbox.encryption_keys_replaced',
        actorLabel: m.address,
        targetType: 'mailbox',
        targetId: m.id,
        target: m.address,
        organizationId: m.organizationId,
      });
      const folders = Array.isArray(reply.foldersNotRenewed) ? reply.foldersNotRenewed.filter((f): f is string => typeof f === 'string') : [];
      return { recoveryKey, foldersNotRenewed: folders };
    });
  }

  // --- encrypting mail stored before -------------------------------------------------

  async encryptExisting(actor: MailboxActor, credential: string): Promise<WebmailEncryptionStatus> {
    const m = await this.mailboxFor(actor);
    const on = await this.organizationOn(m.organizationId);
    const d = this.describe(m, on);
    if (d.state !== 'on') {
      throw conflict('encryption_not_on', d.state === 'locked' ? 'Unlock your encrypted mail with your recovery key first.' : 'Encrypted storage is not on for this mailbox.');
    }
    const running = await this.refreshExistingJob(m);
    if (running?.state === 'running') throw conflict('encryption_busy', 'Your existing mail is being encrypted already.');
    const failures = `encryption:pw:${m.id}`;
    await this.limitFailures(failures);
    const key = await this.keyFromCredential(m, credential);
    if (!key) {
      await this.countFailure(failures);
      throw validationFailed({ password: 'This is not your current password.' });
    }
    const id = randomUUID();
    await this.callAgent('/crypt/encrypt', { id, user: m.address, key, maildir: m.maildir });
    const job: ExistingMailJob = { id, state: 'running', detail: '', total: null, done: 0, partial: false, startedAt: new Date().toISOString(), finishedAt: null };
    await this.prisma.mailboxEncryption.update({ where: { mailboxId: m.id }, data: { existingJob: job as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ action: 'mailbox.encrypt_existing_mail', actorLabel: m.address, targetType: 'mailbox', targetId: m.id, target: m.address, organizationId: m.organizationId });
    return this.status(actor, false);
  }

  private async refreshExistingJob(m: MailboxForCrypt): Promise<ExistingMailJob | null> {
    const stored = (m.encryption?.existingJob ?? null) as unknown as ExistingMailJob | null;
    if (!stored || stored.state !== 'running' || !this.agent.configured) return stored;
    let reply: { status: number; body: AgentJob };
    try {
      reply = await this.agent.call<AgentJob>('GET', `/jobs/${stored.id}`, undefined, 15_000);
    } catch {
      return stored;
    }
    let next: ExistingMailJob;
    if (reply.status === 404) {
      next = { ...stored, state: 'failed', detail: 'The mail server restarted while your mail was being encrypted. Nothing was lost; start it again to finish.', finishedAt: new Date().toISOString() };
    } else if (reply.status !== 200) {
      return stored;
    } else {
      const j = reply.body;
      const state = j.state === 'finished' || j.state === 'failed' || j.state === 'cancelled' ? j.state : 'running';
      next = {
        ...stored,
        state,
        detail: typeof j.detail === 'string' ? j.detail : '',
        total: typeof j.sourceMessages === 'number' ? j.sourceMessages : null,
        done: typeof j.copiedMessages === 'number' ? j.copiedMessages : 0,
        partial: j.partial === true,
        finishedAt: state === 'running' ? null : new Date().toISOString(),
      };
    }
    await this.prisma.mailboxEncryption.update({ where: { mailboxId: m.id }, data: { existingJob: next as unknown as Prisma.InputJsonValue } });
    return next;
  }
}
