import { Injectable } from '@nestjs/common';
import type { Mailbox, MailboxEncryption, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { conflict, notFound, validationFailed } from '../common/errors';
import { normalizeLocalPart } from '../common/names';
import type { MailboxEncryptionDto } from '../encryption/encryption.dto';
import { EncryptionService } from '../encryption/encryption.service';
import { EventsService } from '../events/events.service';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import { ACCESS_SWITCHES, type AccessSwitch, applyAccess } from './access';
import { type UsageSnapshot, UsageService } from './usage.service';
import type {
  CreateMailboxDto,
  DeletedMailboxDto,
  MailboxDto,
  MailboxListDto,
  MailboxListQueryDto,
  UpdateMailboxDto,
} from './mailboxes.dto';

/** Where Dovecot keeps mail, as fixed by the contract. The API itself never opens it. */
export const MAIL_ROOT = '/var/vmail';

/**
 * A mailbox's directory relative to MAIL_ROOT: the same value the
 * mail_mailboxes view gives Dovecot. Named after ids, which are never reused,
 * so mail left behind by a deleted mailbox or domain is never opened by a
 * new one with the same address. Mailboxes from before that change keep the
 * folder recorded in `legacyMaildir`.
 */
export function maildirOf(mailbox: Pick<Mailbox, 'id' | 'domainId' | 'legacyMaildir'>): string {
  return mailbox.legacyMaildir ?? `${domainMaildirOf(mailbox.domainId)}${mailbox.id}/`;
}

/** The directory, relative to MAIL_ROOT, that holds the folders of a domain's mailboxes. */
export function domainMaildirOf(domainId: string): string {
  return `${domainId}/`;
}

const NO_ENCRYPTION: MailboxEncryptionDto = { state: 'off', choice: 'organization', keys: false, recoveryKeySaved: false };

/** The only way a Mailbox row leaves the API: the password hash is never copied. */
export function toMailboxDto(row: Mailbox, usage: UsageSnapshot, usedMb: number | null, encryption: MailboxEncryptionDto = NO_ENCRYPTION): MailboxDto {
  return {
    id: row.id,
    domainId: row.domainId,
    address: row.address,
    localPart: row.localPart,
    displayName: row.displayName,
    quotaMb: row.quotaMb,
    usedMb,
    usageUpdatedAt: usage.updatedAt,
    canLogin: row.canLogin,
    canSend: row.canSend,
    // A row with canLogin = false (written by older code) can sign in nowhere.
    loginWebmail: row.canLogin && row.loginWebmail,
    loginImap: row.canLogin && row.loginImap,
    loginSmtp: row.canLogin && row.loginSmtp,
    canReceive: row.canReceive,
    encryption,
    createdAt: row.createdAt,
  };
}

type MailboxWithOrg = Mailbox & { domain: { name: string; organizationId: string }; encryption: MailboxEncryption | null };

/** A stored access switch as it actually works: canLogin = false switches every sign-in off. */
function effective(row: Mailbox, key: 'canLogin' | AccessSwitch): boolean {
  if (key === 'canLogin' || key === 'canReceive') return row[key];
  return row.canLogin && row[key];
}

@Injectable()
export class MailboxesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordsService,
    private readonly usage: UsageService,
    private readonly events: EventsService,
    private readonly encryption: EncryptionService,
  ) {}

  private async dto(id: string): Promise<MailboxDto> {
    const row = await this.prisma.mailbox.findUniqueOrThrow({
      where: { id },
      include: { domain: { select: { organizationId: true } }, encryption: true },
    });
    const [snapshot, encryption] = await Promise.all([
      this.usage.snapshot(),
      this.encryption.describeMany([{ id: row.id, shared: row.shared, organizationId: row.domain.organizationId, encryption: row.encryption }]),
    ]);
    return toMailboxDto(row, snapshot, this.usage.usedMb(snapshot, row.address), encryption.get(row.id));
  }

  async list(actor: Actor, query: MailboxListQueryDto): Promise<MailboxListDto> {
    const p = paging(query);
    // Shared mailboxes have their own endpoints (/shared-mailboxes).
    const filters: Prisma.MailboxWhereInput[] = [actor.mailboxWhere(), { shared: false }];
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ domain: { organizationId: query.organizationId } });
    if (p.q) {
      filters.push({
        OR: [{ address: { contains: p.q.toLowerCase() } }, { displayName: { contains: p.q, mode: 'insensitive' } }],
      });
    }
    const where: Prisma.MailboxWhereInput = { AND: filters };
    const [rows, total, snapshot] = await Promise.all([
      this.prisma.mailbox.findMany({
        where,
        orderBy: { address: 'asc' },
        skip: p.skip,
        take: p.take,
        include: { domain: { select: { organizationId: true } }, encryption: true },
      }),
      this.prisma.mailbox.count({ where }),
      this.usage.snapshot(),
    ]);
    const encryption = await this.encryption.describeMany(
      rows.map((r) => ({ id: r.id, shared: r.shared, organizationId: r.domain.organizationId, encryption: r.encryption })),
    );
    return pageOf(
      rows.map((row) => toMailboxDto(row, snapshot, this.usage.usedMb(snapshot, row.address), encryption.get(row.id))),
      total,
      p,
    );
  }

  private async find(actor: Actor, id: string): Promise<MailboxWithOrg> {
    const row = await this.prisma.mailbox.findFirst({
      where: { AND: [actor.mailboxWhere(), { id, shared: false }] },
      include: { domain: { select: { name: true, organizationId: true } }, encryption: true },
    });
    if (!row) throw notFound('This mailbox');
    return row;
  }

  async get(actor: Actor, id: string): Promise<MailboxDto> {
    return this.dto((await this.find(actor, id)).id);
  }

  async create(actor: Actor, dto: CreateMailboxDto, ctx: AuditContext): Promise<MailboxDto> {
    const domain = await this.prisma.domain.findFirst({
      where: { AND: [actor.domainWhere(), { id: dto.domainId }] },
    });
    if (!domain) throw notFound('This domain');

    const local = normalizeLocalPart(dto.localPart, 'mailbox');
    if (!local.ok) throw validationFailed({ localPart: local.message });
    this.passwords.checkPolicy(dto.password, 'mailbox');

    const address = `${local.value}@${domain.name}`;
    const [mailboxTaken, aliasTaken, groupTaken] = await Promise.all([
      this.prisma.mailbox.count({ where: { address } }),
      this.prisma.alias.count({ where: { source: address } }),
      this.prisma.distributionGroup.count({ where: { address } }),
    ]);
    if (mailboxTaken > 0) {
      throw conflict('address_taken', `${address} already exists.`, { localPart: 'This address is already a mailbox.' });
    }
    if (aliasTaken > 0) {
      throw conflict('address_taken', `${address} is already an alias. Delete the alias first if it should become a mailbox.`, {
        localPart: 'This address is already an alias.',
      });
    }
    if (groupTaken > 0) {
      throw conflict('address_taken', `${address} is already a group. Delete the group first if it should become a mailbox.`, {
        localPart: 'This address is already a group.',
      });
    }

    const passwordHash = await this.passwords.hashMailboxPassword(dto.password);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.mailbox.create({
        data: {
          domainId: domain.id,
          localPart: local.value,
          address,
          displayName: (dto.displayName ?? '').trim(),
          passwordHash,
          quotaMb: dto.quotaMb ?? domain.defaultQuotaMb,
        },
      });
      await this.audit.record(
        { action: 'mailbox.create', actor, targetType: 'mailbox', targetId: created.id, target: created.address, organizationId: domain.organizationId },
        ctx,
        tx,
      );
      await this.events.emit(
        'mailbox.created',
        { mailboxId: created.id, address: created.address, domainId: domain.id },
        { organizationId: domain.organizationId, domainId: domain.id },
        tx,
      );
      return created;
    });
    // encrypted-storage: the password is known now, so the keys can be made
    // at once when the organisation has encryption on. A failure only leaves
    // the mailbox waiting for the person's first sign-in.
    await this.encryption.createKeysIfWanted(row.id, dto.password);
    return this.dto(row.id);
  }

  async update(actor: Actor, id: string, dto: UpdateMailboxDto, ctx: AuditContext): Promise<MailboxDto> {
    const existing = await this.find(actor, id);
    const data: Prisma.MailboxUpdateInput = {};
    if (dto.displayName !== undefined) data.displayName = dto.displayName.trim();
    if (dto.quotaMb !== undefined) data.quotaMb = dto.quotaMb;
    if (dto.canSend !== undefined) data.canSend = dto.canSend;
    const accessTouched = [dto.canLogin, dto.loginWebmail, dto.loginImap, dto.loginSmtp, dto.canReceive].some((v) => v !== undefined);
    const access = applyAccess(existing, dto);
    // One audit entry per access switch that actually changes.
    const accessChanges = accessTouched
      ? (['canLogin', ...ACCESS_SWITCHES] as const).filter((key) => effective(existing, key) !== access[key]).map((key) => ({ key, from: effective(existing, key), to: access[key] }))
      : [];
    if (accessTouched) Object.assign(data, access);

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.mailbox.update({ where: { id: existing.id }, data });
      for (const change of accessChanges) {
        await this.audit.record(
          {
            action: 'mailbox.access_update',
            actor,
            targetType: 'mailbox',
            targetId: updated.id,
            target: updated.address,
            organizationId: existing.domain.organizationId,
            details: { setting: change.key, from: change.from, to: change.to },
          },
          ctx,
          tx,
        );
      }
      await this.audit.record(
        {
          action: 'mailbox.update',
          actor,
          targetType: 'mailbox',
          targetId: updated.id,
          target: updated.address,
          organizationId: existing.domain.organizationId,
          details: {
            changed: [...Object.keys(data).filter((key) => !(['canLogin', ...ACCESS_SWITCHES] as string[]).includes(key)), ...accessChanges.map((c) => c.key)],
            ...(dto.canLogin !== undefined ? { canLogin: dto.canLogin } : {}),
            ...(dto.canSend !== undefined ? { canSend: dto.canSend } : {}),
          },
        },
        ctx,
        tx,
      );
      // Switching sign-in or sending off is a suspension; switching either back on is not announced.
      const loginOff = existing.canLogin && !updated.canLogin;
      const sendOff = existing.canSend && !updated.canSend;
      if (loginOff || sendOff) {
        await this.events.emit(
          'mailbox.suspended',
          {
            mailboxId: updated.id,
            address: updated.address,
            domainId: updated.domainId,
            canLogin: updated.canLogin,
            canSend: updated.canSend,
          },
          { organizationId: existing.domain.organizationId, domainId: updated.domainId },
          tx,
        );
      }
      return updated;
    });
    return this.dto(row.id);
  }

  /**
   * Sets a new password. For a mailbox with encrypted storage the old
   * password cannot be used to protect the key again, so its encrypted mail
   * locks until the person enters their recovery key: `confirmAddress` must
   * be the mailbox's address, or the reset is refused (409
   * encrypted_storage_reset) and nothing changes.
   */
  async setPassword(actor: Actor, id: string, password: string, ctx: AuditContext, confirmAddress?: string): Promise<void> {
    const existing = await this.find(actor, id);
    this.passwords.checkPolicy(password, 'mailbox');
    const passwordHash = await this.passwords.hashMailboxPassword(password);
    await this.prisma.$transaction(async (tx) => {
      const locked = await this.encryption.lockForAdminReset(existing.id, existing.address, confirmAddress, tx);
      await tx.mailbox.update({ where: { id: existing.id }, data: { passwordHash } });
      // Campaign access that signs in with this mailbox's password: its admin-panel sessions end too.
      await tx.session.deleteMany({ where: { admin: { mailboxId: existing.id } } });
      await this.audit.record(
        {
          action: 'mailbox.password_reset',
          actor,
          targetType: 'mailbox',
          targetId: existing.id,
          target: existing.address,
          organizationId: existing.domain.organizationId,
          ...(locked ? { details: { encryptedMailLocked: true } } : {}),
        },
        ctx,
        tx,
      );
    });
    // A mailbox switched on but without keys yet gets them now.
    await this.encryption.createKeysIfWanted(existing.id, password);
  }

  /**
   * Removes the mailbox from the database, and so from sign-in and delivery.
   * The mail itself is deliberately left on disk: a wrong click must not
   * destroy years of mail, and the API cannot write to the mail volume.
   */
  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<DeletedMailboxDto> {
    const existing = await this.find(actor, id);
    const maildir = maildirOf(existing);
    await this.prisma.$transaction(async (tx) => {
      // Aliases that forwarded here would otherwise bounce. Drop this address
      // from them, and drop aliases that would be left with nowhere to go.
      // Only this organisation's aliases: one tenant's action must never
      // edit another tenant's data.
      const pointing = await tx.alias.findMany({
        where: { destinations: { has: existing.address }, domain: { organizationId: existing.domain.organizationId } },
      });
      let aliasesRemoved = 0;
      for (const alias of pointing) {
        const rest = alias.destinations.filter((d) => d !== existing.address);
        if (rest.length === 0) {
          await tx.alias.delete({ where: { id: alias.id } });
          aliasesRemoved += 1;
        } else {
          await tx.alias.update({ where: { id: alias.id }, data: { destinations: rest } });
        }
      }
      await tx.mailbox.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'mailbox.delete',
          actor,
          targetType: 'mailbox',
          targetId: existing.id,
          target: existing.address,
          organizationId: existing.domain.organizationId,
          // The path is recorded so an operator can find, archive or remove the mail later.
          details: { maildir, mailKeptOnDisk: true, aliasesUpdated: pointing.length - aliasesRemoved, aliasesRemoved },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'mailbox.deleted',
        { mailboxId: existing.id, address: existing.address, domainId: existing.domainId },
        { organizationId: existing.domain.organizationId, domainId: existing.domainId },
        tx,
      );
    });
    return {
      ok: true,
      mailKeptOnDisk: true,
      maildir,
      message: `${existing.address} was deleted and can no longer sign in or receive mail. Its mail is still on the server at ${MAIL_ROOT}/${maildir} and stays there until someone removes that folder. A new mailbox with the same address starts empty and cannot see it.`,
    };
  }
}
