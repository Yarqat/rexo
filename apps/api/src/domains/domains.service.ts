import { domainToUnicode } from 'node:url';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { randomHex } from '../common/crypto';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { normalizeDomainName } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import { domainMaildirOf, MAIL_ROOT, maildirOf } from '../mailboxes/mailboxes.service';
import { DKIM_OVERLAP_DAYS, dkimRecordValue, DkimService } from './dkim.service';
import { type MtaStsMode, mtaStsPolicyId, mtaStsPolicyText } from '../mail-ops/mta-sts';
import { DnsHealthService } from './dns-health.service';
import { SendingIpsService } from '../network/sending-ips.service';
import type {
  CreateDomainDto,
  DeletedDomainDto,
  DkimRotationDto,
  DnsHealthDto,
  DnsRecordDto,
  DomainDto,
  DomainListDto,
  DomainListQueryDto,
  DomainVerifyResultDto,
  UpdateDomainDto,
} from './domains.dto';

// The audit row lists the folders of deleted mailboxes; a very large domain is cut off here
// (every folder is under the domain's own folder, which is always recorded).
const MAX_MAILDIRS_IN_AUDIT = 500;

/** A domain nobody has verified within this many days is removed, so a name cannot be held for ever. */
export const PENDING_DOMAIN_DAYS = 7;
const PENDING_SWEEP_MS = 60 * 60 * 1000;

const WITH_DETAIL = {
  _count: { select: { mailboxes: true, aliases: true } },
  dkimKeys: { where: { current: true }, select: { id: true, selector: true, publicKey: true } },
} satisfies Prisma.DomainInclude;

type DomainRow = Prisma.DomainGetPayload<{ include: typeof WITH_DETAIL }>;

export function domainStatus(d: { suspended: boolean; verifiedAt: Date | null }): 'pending' | 'verified' | 'suspended' {
  if (d.suspended) return 'suspended';
  return d.verifiedAt ? 'verified' : 'pending';
}

export function verificationRecord(name: string, token: string): { name: string; value: string } {
  return { name: `_rexo-verify.${name}`, value: `rexo-verify=${token}` };
}

function toDto(row: DomainRow): DomainDto {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    displayName: domainToUnicode(row.name) || row.name,
    status: domainStatus(row),
    verificationToken: row.verificationToken,
    verification: verificationRecord(row.name, row.verificationToken),
    verifiedAt: row.verifiedAt,
    defaultQuotaMb: row.defaultQuotaMb,
    catchAllEnabled: row.catchAllEnabled,
    dkimSelector: row.dkimKeys[0]?.selector ?? null,
    createdAt: row.createdAt,
    counts: { mailboxes: row._count.mailboxes, aliases: row._count.aliases },
  };
}

@Injectable()
export class DomainsService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly dkim: DkimService,
    private readonly dnsHealth: DnsHealthService,
    private readonly events: EventsService,
    // multi-ip: a domain sending from another address needs it in SPF.
    private readonly sendingIps: SendingIpsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.expirePending().catch((err: unknown) => log('warn', 'Could not remove expired pending domains.', { err }));
    }, PENDING_SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Removes domains that are still unverified PENDING_DOMAIN_DAYS after they
   * were added, whatever else is set on them (a suspended pending domain
   * included), with their mailboxes and aliases. Nobody has shown they own
   * the name, and none of it can send, receive or sign in, so nothing is
   * lost. Returns how many were removed.
   */
  async expirePending(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - PENDING_DOMAIN_DAYS * 24 * 3600 * 1000);
    const stale = await this.prisma.domain.findMany({
      where: { verifiedAt: null, createdAt: { lt: cutoff } },
      select: { id: true },
      take: 500,
    });
    let removed = 0;
    for (const { id } of stale) {
      const done = await this.prisma.$transaction(async (tx) => {
        // Checked again inside the transaction: it may have been verified since.
        const row = await tx.domain.findFirst({
          where: { id, verifiedAt: null, createdAt: { lt: cutoff } },
          include: { _count: { select: { mailboxes: true, aliases: true } } },
        });
        if (!row) return false;
        await tx.domain.delete({ where: { id: row.id } });
        await this.audit.record(
          {
            action: 'domain.expire',
            actorLabel: 'system',
            targetType: 'domain',
            targetId: row.id,
            target: row.name,
            organizationId: row.organizationId,
            details: {
              reason: `not verified within ${PENDING_DOMAIN_DAYS} days`,
              addedAt: row.createdAt.toISOString(),
              mailboxes: row._count.mailboxes,
              aliases: row._count.aliases,
            },
          },
          {},
          tx,
        );
        await this.events.emit(
          'domain.deleted',
          { domainId: row.id, name: row.name, reason: 'expired' },
          { organizationId: row.organizationId, domainId: row.id },
          tx,
        );
        return true;
      });
      if (done) removed += 1;
    }
    if (removed > 0) await this.dkim.syncFilesQuietly();
    return removed;
  }

  async list(actor: Actor, query: DomainListQueryDto): Promise<DomainListDto> {
    const p = paging(query);
    const filters: Prisma.DomainWhereInput[] = [actor.domainWhere()];
    if (query.organizationId) filters.push({ organizationId: query.organizationId });
    if (query.status === 'suspended') filters.push({ suspended: true });
    if (query.status === 'verified') filters.push({ suspended: false, verifiedAt: { not: null } });
    if (query.status === 'pending') filters.push({ suspended: false, verifiedAt: null });
    if (p.q) {
      const ascii = normalizeDomainName(p.q);
      filters.push({
        OR: [{ name: { contains: p.q.toLowerCase() } }, ...(ascii.ok ? [{ name: { contains: ascii.value } }] : [])],
      });
    }
    const where: Prisma.DomainWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.domain.findMany({ where, include: WITH_DETAIL, orderBy: { name: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.domain.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  /** A domain the caller may see. Out-of-scope and missing look the same: 404. */
  private async find(actor: Actor, id: string): Promise<DomainRow> {
    const row = await this.prisma.domain.findFirst({
      where: { AND: [actor.domainWhere(), { id }] },
      include: WITH_DETAIL,
    });
    if (!row) throw notFound('This domain');
    return row;
  }

  /** A domain whose settings the caller may change (owner or its organisation's admin). */
  private async findManageable(actor: Actor, id: string): Promise<DomainRow> {
    const row = await this.find(actor, id);
    if (!actor.isOwner && !actor.orgIds.includes(row.organizationId)) {
      throw forbidden("Only an organisation administrator can change this domain's settings.");
    }
    return row;
  }

  async get(actor: Actor, id: string): Promise<DomainDto> {
    return toDto(await this.find(actor, id));
  }

  private async resolveOrganization(actor: Actor, requested: string | undefined): Promise<{ id: string; name: string }> {
    if (requested) {
      const org = await this.prisma.organization.findFirst({
        where: { AND: [actor.orgWhere(), { id: requested }] },
        select: { id: true, name: true },
      });
      if (!org) throw notFound('This organisation');
      return org;
    }
    const orgs = await this.prisma.organization.findMany({
      where: actor.orgWhere(),
      select: { id: true, name: true },
      take: 2,
    });
    const only = orgs[0];
    if (orgs.length !== 1 || !only) {
      throw validationFailed({ organizationId: 'Choose which organisation this domain belongs to.' });
    }
    return only;
  }

  async create(actor: Actor, dto: CreateDomainDto, ctx: AuditContext): Promise<DomainDto> {
    const name = normalizeDomainName(dto.name);
    if (!name.ok) throw validationFailed({ name: name.message });
    const organization = await this.resolveOrganization(actor, dto.organizationId);

    // A domain belongs to one organisation at a time, server-wide. A name
    // another organisation has added but never verified does not block it:
    // nobody has shown they own it, so the pending entry is replaced (and
    // pending entries expire anyway). Otherwise anyone could hold any name
    // by adding it, and learn which names other tenants use from the error.
    const held = await this.prisma.domain.findUnique({ where: { name: name.value } });
    let replaces: { id: string; organizationId: string } | null = null;
    if (held) {
      if (held.organizationId === organization.id) {
        throw conflict('domain_exists', `${name.value} has already been added to this organisation.`, {
          name: 'This domain has already been added.',
        });
      }
      if (held.verifiedAt) {
        // Only an owner, who can see every organisation anyway, is told why.
        if (actor.isOwner) {
          throw conflict('domain_exists', `${name.value} is already verified in another organisation on this server.`, {
            name: 'This domain is already in use in another organisation.',
          });
        }
        throw conflict('domain_unavailable', 'This domain cannot be added.', { name: 'This domain cannot be added.' });
      }
      replaces = { id: held.id, organizationId: held.organizationId };
    }

    // The server owner controls the whole server, including which domains it
    // hosts, so a domain they add is verified at once: no TXT proof, and the
    // 7-day removal of unverified domains never applies to it. Organisation
    // and domain administrators still prove ownership, which protects a
    // server that hosts several organisations. A name verified in another
    // organisation is refused above for the owner too, so this never takes
    // one over; a pending entry elsewhere is replaced exactly as for anyone.
    const verifiedByOwner = actor.isOwner;

    // Generating an RSA key takes a moment; do it before the transaction opens.
    const key = await this.dkim.generate();
    const row = await this.prisma.$transaction(async (tx) => {
      if (replaces) {
        // Still pending and still theirs? If it was verified meanwhile, stop.
        const released = await tx.domain.deleteMany({
          where: { id: replaces.id, organizationId: replaces.organizationId, verifiedAt: null },
        });
        if (released.count !== 1) {
          throw conflict('domain_unavailable', 'This domain cannot be added.', { name: 'This domain cannot be added.' });
        }
        // Recorded for the organisation that loses the entry, without saying
        // who took it (no actor, no address). The owner can match it to the
        // domain.create event through the request id.
        await this.audit.record(
          {
            action: 'domain.release',
            actorLabel: 'system',
            targetType: 'domain',
            targetId: replaces.id,
            target: name.value,
            organizationId: replaces.organizationId,
            details: { reason: 'added by another organisation while still unverified' },
          },
          { requestId: ctx.requestId },
          tx,
        );
        await this.events.emit(
          'domain.deleted',
          { domainId: replaces.id, name: name.value, reason: 'replaced' },
          { organizationId: replaces.organizationId, domainId: replaces.id },
          tx,
        );
      }
      const created = await tx.domain.create({
        data: {
          organizationId: organization.id,
          name: name.value,
          verificationToken: randomHex(16),
          ...(verifiedByOwner ? { verifiedAt: new Date() } : {}),
          ...(dto.defaultQuotaMb !== undefined ? { defaultQuotaMb: dto.defaultQuotaMb } : {}),
        },
      });
      await this.dkim.createInitial(tx, created.id, key);
      const details = {
        ...(replaces ? { replacedPendingDomainId: replaces.id } : {}),
        ...(verifiedByOwner ? { verifiedBy: 'server owner' } : {}),
      };
      await this.audit.record(
        {
          action: 'domain.create',
          actor,
          targetType: 'domain',
          targetId: created.id,
          target: created.name,
          organizationId: organization.id,
          ...(Object.keys(details).length > 0 ? { details } : {}),
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'domain.created',
        { domainId: created.id, name: created.name },
        { organizationId: organization.id, domainId: created.id },
        tx,
      );
      if (verifiedByOwner) {
        await this.audit.record(
          {
            action: 'domain.verify',
            actor,
            targetType: 'domain',
            targetId: created.id,
            target: created.name,
            organizationId: organization.id,
            details: { method: 'verified by the server owner' },
          },
          ctx,
          tx,
        );
        await this.events.emit(
          'domain.verified',
          { domainId: created.id, name: created.name, verifiedBy: 'server_owner' },
          { organizationId: organization.id, domainId: created.id },
          tx,
        );
      }
      return tx.domain.findUniqueOrThrow({ where: { id: created.id }, include: WITH_DETAIL });
    });
    await this.dkim.syncFilesQuietly();
    return toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateDomainDto, ctx: AuditContext): Promise<DomainDto> {
    const existing = await this.findManageable(actor, id);
    const data: Prisma.DomainUpdateInput = {};
    if (dto.defaultQuotaMb !== undefined) data.defaultQuotaMb = dto.defaultQuotaMb;
    if (dto.catchAllEnabled !== undefined) data.catchAllEnabled = dto.catchAllEnabled;

    let suspended: boolean | undefined = dto.suspended;
    if (suspended === undefined && dto.status !== undefined) suspended = dto.status === 'suspended';
    if (suspended !== undefined) data.suspended = suspended;

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.domain.update({ where: { id: existing.id }, data, include: WITH_DETAIL });
      const action =
        suspended !== undefined && suspended !== existing.suspended
          ? suspended
            ? 'domain.suspend'
            : 'domain.restore'
          : 'domain.update';
      await this.audit.record(
        { action, actor, targetType: 'domain', targetId: updated.id, target: updated.name, organizationId: updated.organizationId, details: { changed: Object.keys(data) } },
        ctx,
        tx,
      );
      return updated;
    });
    return toDto(row);
  }

  /** Mail is deliberately left on disk; see MailboxesService.remove. */
  async remove(actor: Actor, id: string, force: boolean, ctx: AuditContext): Promise<DeletedDomainDto> {
    const existing = await this.findManageable(actor, id);
    if (!force && (existing._count.mailboxes > 0 || existing._count.aliases > 0)) {
      throw conflict(
        'domain_not_empty',
        `${existing.name} still has ${existing._count.mailboxes} mailbox(es) and ${existing._count.aliases} alias(es). Delete them first, or delete the domain together with everything in it.`,
      );
    }
    const maildir = domainMaildirOf(existing.id);
    // Mailboxes created before folders were named by id keep their mail under the domain's name.
    const legacyMaildir = `${existing.name}/`;
    const hasLegacy = (await this.prisma.mailbox.count({ where: { domainId: existing.id, legacyMaildir: { not: null } } })) > 0;
    await this.prisma.$transaction(async (tx) => {
      const mailboxes = await tx.mailbox.findMany({
        where: { domainId: existing.id },
        select: { id: true, domainId: true, legacyMaildir: true },
        orderBy: { localPart: 'asc' },
        take: MAX_MAILDIRS_IN_AUDIT,
      });
      // Mailboxes, aliases, DKIM keys and role assignments go with the domain (ON DELETE CASCADE).
      await tx.domain.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'domain.delete',
          actor,
          targetType: 'domain',
          targetId: existing.id,
          target: existing.name,
          organizationId: existing.organizationId,
          details: {
            mailboxes: existing._count.mailboxes,
            aliases: existing._count.aliases,
            forced: force,
            // Recorded so an operator can find, archive or remove the mail later.
            maildir,
            ...(hasLegacy ? { legacyMaildir } : {}),
            mailKeptOnDisk: true,
            mailboxMaildirs: mailboxes.map((m) => maildirOf(m)),
          },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'domain.deleted',
        { domainId: existing.id, name: existing.name, reason: 'deleted', mailboxesDeleted: existing._count.mailboxes },
        { organizationId: existing.organizationId, domainId: existing.id },
        tx,
      );
    });
    await this.dkim.syncFilesQuietly();
    return {
      ok: true,
      mailKeptOnDisk: true,
      maildir,
      mailboxesDeleted: existing._count.mailboxes,
      message: `${existing.name} was deleted and no longer receives mail. Any mail its mailboxes held is still on the server under ${MAIL_ROOT}/${maildir}${hasLegacy ? ` and ${MAIL_ROOT}/${legacyMaildir}` : ''} and stays there until someone removes it. If the domain is added again, its new mailboxes start empty.`,
    };
  }

  async verify(actor: Actor, id: string, ctx: AuditContext): Promise<DomainVerifyResultDto> {
    const existing = await this.find(actor, id);
    const expected = verificationRecord(existing.name, existing.verificationToken);
    if (existing.verifiedAt) {
      return { ...toDto(existing), verified: true, found: [], message: `${existing.name} is already verified.` };
    }

    const { found, lookupFailed } = await this.dnsHealth.verificationRecords(existing.name);
    // Some DNS panels wrap the value in quotes or add spaces; accept those.
    const matches = found.some((value) => value.trim().replace(/^"|"$/g, '') === expected.value);
    if (!matches) {
      const message = lookupFailed
        ? 'DNS did not answer in time, so the record could not be checked. Wait a minute and try again.'
        : found.length === 0
          ? `No TXT record was found at ${expected.name}. Add it with the value ${expected.value}, wait a few minutes for it to spread, then check again.`
          : `A TXT record exists at ${expected.name}, but its value is different. Change it to ${expected.value} and check again.`;
      return { ...toDto(existing), verified: false, found, message };
    }

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.domain.update({
        where: { id: existing.id },
        data: { verifiedAt: new Date() },
        include: WITH_DETAIL,
      });
      await this.audit.record(
        { action: 'domain.verify', actor, targetType: 'domain', targetId: updated.id, target: updated.name, organizationId: updated.organizationId },
        ctx,
        tx,
      );
      await this.events.emit(
        'domain.verified',
        { domainId: updated.id, name: updated.name },
        { organizationId: updated.organizationId, domainId: updated.id },
        tx,
      );
      return updated;
    });
    return {
      ...toDto(row),
      verified: true,
      found,
      message: `${row.name} is verified. It can now receive and send mail once its other DNS records are in place.`,
    };
  }

  async dns(actor: Actor, id: string): Promise<DnsHealthDto> {
    const existing = await this.find(actor, id);
    const key = existing.dkimKeys[0] ?? null;
    // mail-ops: the MTA-STS rows appear while MTA-STS is on for the domain.
    const mtaSts = await this.prisma.mtaStsPolicy.findUnique({ where: { domainId: existing.id } });
    const policy = mtaSts ? mtaStsPolicyText(mtaSts.mode as MtaStsMode, this.dnsHealth.hostname, mtaSts.extraMx) : null;
    const records: DnsRecordDto[] = await this.dnsHealth.check({
      domain: existing.name,
      dkimSelector: key?.selector ?? null,
      dkimPublicKey: key?.publicKey ?? null,
      mtaStsPolicyId: policy ? mtaStsPolicyId(policy) : null,
      ...((await this.sendingIps.dnsHintsForDomain(existing.id)) ?? {}),
    });
    const checkedAt = new Date();
    await this.prisma.dnsCheck.upsert({
      where: { domainId: existing.id },
      create: { domainId: existing.id, records: records as unknown as Prisma.InputJsonValue, checkedAt },
      update: { records: records as unknown as Prisma.InputJsonValue, checkedAt },
    });

    // Once the new key is visible in DNS it is safe to start signing with it.
    const dkimOk = records.find((r) => r.type === 'DKIM')?.status === 'ok';
    if (key && dkimOk && (await this.dkim.markPublished(key.id))) {
      await this.dkim.syncFilesQuietly();
    }
    return { records, checkedAt };
  }

  async rotateDkim(actor: Actor, id: string, ctx: AuditContext): Promise<DkimRotationDto> {
    const existing = await this.findManageable(actor, id);
    const key = await this.dkim.generate();
    const result = await this.prisma.$transaction(async (tx) => {
      const rotated = await this.dkim.rotate(tx, existing.id, key);
      await this.audit.record(
        {
          action: 'domain.dkim_rotate',
          actor,
          targetType: 'domain',
          targetId: existing.id,
          target: existing.name,
          organizationId: existing.organizationId,
          details: { selector: rotated.created.selector, previousSelector: rotated.previous?.selector ?? null },
        },
        ctx,
        tx,
      );
      return rotated;
    });
    await this.dkim.syncFilesQuietly();
    const name = `${result.created.selector}._domainkey.${existing.name}`;
    return {
      selector: result.created.selector,
      record: { name, value: dkimRecordValue(result.created.publicKey) },
      previousSelector: result.previous?.selector ?? null,
      previousExpiresAt: result.previousExpiresAt,
      message: result.previous
        ? `Publish the new TXT record at ${name}. Mail keeps being signed with the old key (${result.previous.selector}) until the new record is seen in a DNS check; the old key is deleted after ${DKIM_OVERLAP_DAYS} days, so leave its DNS record in place until then.`
        : `Publish the new TXT record at ${name}.`,
    };
  }
}
