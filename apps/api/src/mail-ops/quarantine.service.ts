import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, QuarantineMessage, QuarantinePolicy } from '@prisma/client';
import { type AuditContext, AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { ApiError, conflict, forbidden, notFound, upstreamUnavailable } from '../common/errors';
import { log } from '../common/logger';
import { pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { AgentUnavailable, type HeldEntry, MailOpsAgent } from './agent.client';
import type {
  QuarantineDetailDto,
  QuarantineItemDto,
  QuarantineLinkDto,
  QuarantineLinkResultDto,
  QuarantineListDto,
  QuarantineListQueryDto,
  QuarantinePolicyDto,
  QuarantinePolicyInputDto,
} from './mail-ops.dto';
import { headerValue, parseMessage, readableHeader, textPreview } from './parse/mime';
import { digestMessage, type DigestItem, domainOf, isPlainAddress, parseQuarantineHeader, signLink, verifyLink } from './quarantine';
import { findDomain, findManageableDomain } from './scope';

export const QUARANTINE_MAP_FILE = 'quarantine-domains.map';
const DEFAULT_RETENTION_DAYS = 14;
/** The daily summary goes out at the first run after this hour (UTC). */
const DIGEST_HOUR_UTC = 8;
const DIGEST_DAY_KEY = 'mail_ops.quarantine_digest_day';
const SYNC_STALE_MS = 15_000;
const SHOWN_HEADERS = ['from', 'reply-to', 'to', 'cc', 'subject', 'date', 'x-spam-status', 'authentication-results'];

type Row = QuarantineMessage;

const agentDown = (): ApiError =>
  upstreamUnavailable('mailops_unavailable', 'The mail server could not be reached. Check that the Postfix service is running, then try again.');

@Injectable()
export class QuarantineService {
  private lastSync = 0;
  private syncing: Promise<number> | null = null;
  /** Held messages that are not Rexo's (put on hold by hand): never fetched again. */
  private readonly foreign = new Set<string>();
  private lastMap: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly agent: MailOpsAgent,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // --- Policy ---------------------------------------------------------------------------

  private policyDto(domainId: string, row: QuarantinePolicy | null): QuarantinePolicyDto {
    return {
      domainId,
      mode: row?.mode === 'hold' ? 'hold' : 'refuse',
      userRelease: row?.userRelease ?? false,
      digest: row?.digest ?? false,
      retentionDays: row?.retentionDays ?? DEFAULT_RETENTION_DAYS,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async getPolicy(actor: Actor, domainId: string): Promise<QuarantinePolicyDto> {
    const domain = await findDomain(this.prisma, actor, domainId);
    return this.policyDto(domain.id, await this.prisma.quarantinePolicy.findUnique({ where: { domainId: domain.id } }));
  }

  async putPolicy(actor: Actor, domainId: string, dto: QuarantinePolicyInputDto, ctx: AuditContext): Promise<QuarantinePolicyDto> {
    const domain = await findManageableDomain(this.prisma, actor, domainId, "this domain's spam handling");
    const data = { mode: dto.mode, userRelease: dto.userRelease, digest: dto.digest, retentionDays: dto.retentionDays };
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.quarantinePolicy.upsert({ where: { domainId: domain.id }, create: { domainId: domain.id, ...data }, update: data });
      await this.audit.record(
        { action: 'quarantine.policy_update', actor, targetType: 'domain', targetId: domain.id, target: domain.name, organizationId: domain.organizationId, details: data },
        ctx,
        tx,
      );
      await this.events.emit('quarantine.policy_updated', { domainId: domain.id, name: domain.name, ...data }, { organizationId: domain.organizationId, domainId: domain.id }, tx);
      return saved;
    });
    await this.writeMapQuietly();
    return this.policyDto(domain.id, row);
  }

  // --- The map Rspamd reads ----------------------------------------------------------------

  /** "<domain> <organisation id>" for every domain whose mail flows and that holds spam. */
  async mapContent(): Promise<string> {
    const rows = await this.prisma.$queryRaw<Array<{ name: string; organization_id: string }>>`
      SELECT d.name, d.organization_id
      FROM quarantine_policies q
      JOIN domains d ON d.id = q.domain_id
      JOIN organizations o ON o.id = d.organization_id
      WHERE q.mode = 'hold' AND d.verified_at IS NOT NULL AND NOT d.suspended AND NOT o.suspended
      ORDER BY d.name`;
    return [
      '# Written by the Rexo API: domains that hold spam for review. Do not edit.',
      ...rows.map((r) => `${r.name} ${r.organization_id}`),
      '',
    ].join('\n');
  }

  /** Writes the map when it changed: temporary name, then rename, so Rspamd never reads half a file. */
  async writeMap(): Promise<boolean> {
    const content = await this.mapContent();
    const file = path.join(this.config.mailOpsDir, QUARANTINE_MAP_FILE);
    if (this.lastMap === content) return false;
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current === content) {
      this.lastMap = content;
      return false;
    }
    await mkdir(this.config.mailOpsDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, content, { mode: 0o640 });
    await rename(tmp, file);
    this.lastMap = content;
    return true;
  }

  async writeMapQuietly(): Promise<void> {
    try {
      await this.writeMap();
    } catch (err) {
      log('error', 'Could not write the held-mail domain list for Rspamd.', { err });
    }
  }

  // --- Following Postfix's hold queue ----------------------------------------------------------

  /** Brings the list in line with Postfix's hold queue. Returns how many new messages were found. */
  sync(timeoutMs = 10_000): Promise<number> {
    if (!this.syncing) {
      this.syncing = this.syncOnce(timeoutMs).finally(() => {
        this.syncing = null;
      });
    }
    return this.syncing;
  }

  private async syncOnce(timeoutMs: number): Promise<number> {
    const held = await this.agent.listHeld(timeoutMs);
    this.lastSync = Date.now();
    const present = new Set(held.map((e) => e.queue_id).filter((id) => typeof id === 'string'));
    const known = await this.prisma.quarantineMessage.findMany({ where: { status: 'held' }, select: { id: true, queueId: true } });
    const knownIds = new Set(known.map((k) => k.queueId));

    // Gone from Postfix without Rexo releasing or deleting it (an operator
    // used postsuper, or the queue was cleared).
    const gone = known.filter((k) => !present.has(k.queueId)).map((k) => k.id);
    if (gone.length > 0) {
      await this.prisma.quarantineMessage.updateMany({ where: { id: { in: gone }, status: 'held' }, data: { status: 'gone', decidedAt: new Date() } });
    }
    for (const id of this.foreign) if (!present.has(id)) this.foreign.delete(id);

    let added = 0;
    for (const entry of held) {
      if (typeof entry.queue_id !== 'string' || knownIds.has(entry.queue_id) || this.foreign.has(entry.queue_id)) continue;
      if (await this.adopt(entry)) added += 1;
    }
    return added;
  }

  /** Records one newly held message if Rspamd held it for one of Rexo's domains. */
  private async adopt(entry: HeldEntry): Promise<boolean> {
    const raw = await this.agent.fetchHeld(entry.queue_id);
    if (!raw) return false;
    const message = parseMessage(raw.subarray(0, 256 * 1024));
    const mark = parseQuarantineHeader(headerValue(message.headers, 'x-rexo-quarantine'));
    const recipients = (entry.recipients ?? [])
      .map((r) => (typeof r.address === 'string' ? r.address.toLowerCase() : ''))
      .filter(isPlainAddress);
    if (!mark || recipients.length === 0) {
      this.foreign.add(entry.queue_id);
      return false;
    }
    const domains = await this.prisma.domain.findMany({
      where: { name: { in: [...new Set(recipients.map(domainOf))] } },
      select: { id: true, name: true, organizationId: true },
    });
    // Every recipient must be in a domain of the organisation Rspamd named,
    // exactly as the Rspamd rule required; anything else is not adopted.
    const byName = new Map(domains.map((d) => [d.name, d]));
    const first = byName.get(domainOf(recipients[0] as string));
    if (!first || recipients.some((r) => byName.get(domainOf(r))?.organizationId !== mark.organizationId)) {
      this.foreign.add(entry.queue_id);
      return false;
    }
    const arrival = Number(entry.arrival_time);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.quarantineMessage.create({
        data: {
          queueId: entry.queue_id,
          domainId: first.id,
          organizationId: first.organizationId,
          sender: (typeof entry.sender === 'string' ? entry.sender : '').toLowerCase().slice(0, 254),
          recipients: recipients.slice(0, 100),
          subject: readableHeader(message.headers, 'subject', 300),
          score: mark.score,
          size: Number(entry.message_size) || raw.length,
          receivedAt: Number.isFinite(arrival) && arrival > 0 ? new Date(arrival * 1000) : new Date(),
        },
      });
      await this.events.emit(
        'quarantine.held',
        { messageId: created.id, domainId: first.id, score: mark.score, recipients: created.recipients.length },
        { organizationId: first.organizationId, domainId: first.id },
        tx,
      );
      return created;
    });
    return Boolean(row);
  }

  /** Before a list is shown: a quick sync if the last one is older than a few seconds. Never fails the request. */
  private async syncIfStale(): Promise<void> {
    if (Date.now() - this.lastSync < SYNC_STALE_MS) return;
    try {
      await this.sync(3000);
    } catch (err) {
      if (!(err instanceof AgentUnavailable)) log('warn', 'Could not refresh the held mail list.', { err });
    }
  }

  // --- Listing and acting (administrators) ----------------------------------------------------

  private async retentionFor(domainIds: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.quarantinePolicy.findMany({ where: { domainId: { in: domainIds } }, select: { domainId: true, retentionDays: true } });
    return new Map(rows.map((r) => [r.domainId, r.retentionDays]));
  }

  private toItem(row: Row, domainName: string, retentionDays: number): QuarantineItemDto {
    return {
      id: row.id,
      domainId: row.domainId,
      domainName,
      organizationId: row.organizationId,
      sender: row.sender,
      recipients: row.recipients,
      subject: row.subject,
      score: row.score,
      size: row.size,
      receivedAt: row.receivedAt,
      status: row.status as QuarantineItemDto['status'],
      decidedAt: row.decidedAt,
      decidedBy: row.decidedBy,
      expiresAt: row.status === 'held' ? new Date(row.receivedAt.getTime() + retentionDays * 86400_000) : null,
    };
  }

  /** Ids and names of the domains the caller may see; null means every domain (the owner). */
  private async scopeDomains(actor: Actor): Promise<Map<string, string> | null> {
    if (actor.isOwner) return null;
    const rows = await this.prisma.domain.findMany({ where: actor.domainWhere(), select: { id: true, name: true } });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async list(actor: Actor, query: QuarantineListQueryDto): Promise<QuarantineListDto> {
    await this.syncIfStale();
    const p = paging(query);
    const scope = await this.scopeDomains(actor);
    const status = query.status ?? 'held';
    const filters: Prisma.QuarantineMessageWhereInput[] = [
      status === 'deleted' ? { status: { in: ['deleted', 'gone'] } } : { status },
    ];
    if (scope) filters.push({ domainId: { in: [...scope.keys()] } });
    if (query.domainId) filters.push({ domainId: query.domainId });
    if (query.organizationId) filters.push({ organizationId: query.organizationId });
    if (p.q) {
      filters.push({
        OR: [
          { sender: { contains: p.q.toLowerCase() } },
          { subject: { contains: p.q, mode: 'insensitive' } },
          { recipients: { has: p.q.toLowerCase() } },
        ],
      });
    }
    const where: Prisma.QuarantineMessageWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.quarantineMessage.findMany({ where, orderBy: { receivedAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.quarantineMessage.count({ where }),
    ]);
    const ids = [...new Set(rows.map((r) => r.domainId))];
    const [names, retention] = await Promise.all([
      scope ?? this.prisma.domain.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }).then((d) => new Map(d.map((x) => [x.id, x.name]))),
      this.retentionFor(ids),
    ]);
    return pageOf(
      rows.map((r) => this.toItem(r, names.get(r.domainId) ?? '', retention.get(r.domainId) ?? DEFAULT_RETENTION_DAYS)),
      total,
      p,
    );
  }

  /** A message the caller may see. Out of scope and missing look the same: 404. */
  private async find(actor: Actor, id: string): Promise<{ row: Row; domainName: string; retentionDays: number }> {
    const row = await this.prisma.quarantineMessage.findUnique({ where: { id } });
    if (!row) throw notFound('This held message');
    const domain = await this.prisma.domain.findFirst({ where: { AND: [actor.domainWhere(), { id: row.domainId }] }, select: { name: true } });
    if (!domain) throw notFound('This held message');
    const policy = await this.prisma.quarantinePolicy.findUnique({ where: { domainId: row.domainId } });
    return { row, domainName: domain.name, retentionDays: policy?.retentionDays ?? DEFAULT_RETENTION_DAYS };
  }

  async detail(actor: Actor, id: string): Promise<QuarantineDetailDto> {
    const { row, domainName, retentionDays } = await this.find(actor, id);
    const item = this.toItem(row, domainName, retentionDays);
    if (row.status !== 'held') return { ...item, headers: [], preview: '' };
    let raw: Buffer | null;
    try {
      raw = await this.agent.fetchHeld(row.queueId);
    } catch (err) {
      if (err instanceof AgentUnavailable) throw agentDown();
      throw err;
    }
    if (!raw) {
      const gone = await this.prisma.quarantineMessage.update({ where: { id: row.id }, data: { status: 'gone', decidedAt: new Date() } });
      return { ...this.toItem(gone, domainName, retentionDays), headers: [], preview: '' };
    }
    const message = parseMessage(raw);
    const headers = SHOWN_HEADERS.filter((name) => headerValue(message.headers, name) !== null).map((name) => ({
      name,
      value: readableHeader(message.headers, name, 1000),
    }));
    return { ...item, headers, preview: textPreview(message, 2000) };
  }

  /** Releases or deletes one held message through the agent and records who did it. */
  private async decide(
    row: Row,
    action: 'release' | 'delete',
    who: { actor?: Actor; label: string },
    ctx: AuditContext,
  ): Promise<Row> {
    if (row.status !== 'held') {
      throw conflict('no_longer_held', 'This message is no longer held. It may have been delivered or deleted already.');
    }
    let done: boolean;
    try {
      done = action === 'release' ? await this.agent.releaseHeld(row.queueId) : await this.agent.deleteHeld(row.queueId);
    } catch (err) {
      if (err instanceof AgentUnavailable) throw agentDown();
      throw err;
    }
    if (!done) {
      await this.prisma.quarantineMessage.updateMany({ where: { id: row.id, status: 'held' }, data: { status: 'gone', decidedAt: new Date() } });
      throw conflict('no_longer_held', 'This message is no longer held. It may have been delivered or deleted already.');
    }
    const status = action === 'release' ? 'released' : 'deleted';
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.quarantineMessage.update({
        where: { id: row.id },
        data: { status, decidedAt: new Date(), decidedBy: who.label.slice(0, 254) },
      });
      await this.audit.record(
        {
          action: `quarantine.${action}`,
          actor: who.actor ?? null,
          actorLabel: who.label,
          targetType: 'quarantine_message',
          targetId: row.id,
          target: `${row.sender || '(no sender)'} → ${row.recipients.slice(0, 3).join(', ')}`.slice(0, 500),
          organizationId: row.organizationId,
          details: { queueId: row.queueId, score: row.score, subject: row.subject.slice(0, 200) },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        action === 'release' ? 'quarantine.released' : 'quarantine.deleted',
        { messageId: row.id, domainId: row.domainId, by: who.actor ? 'administrator' : 'recipient' },
        { organizationId: row.organizationId, domainId: row.domainId },
        tx,
      );
      return updated;
    });
  }

  async release(actor: Actor, id: string, ctx: AuditContext): Promise<QuarantineItemDto> {
    const { row, domainName, retentionDays } = await this.find(actor, id);
    return this.toItem(await this.decide(row, 'release', { actor, label: actor.email }, ctx), domainName, retentionDays);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const { row } = await this.find(actor, id);
    await this.decide(row, 'delete', { actor, label: actor.email }, ctx);
  }

  // --- Retention ----------------------------------------------------------------------------

  /** Deletes held messages older than their domain's retention period. Returns how many went. */
  async expireOld(now = new Date()): Promise<number> {
    const held = await this.prisma.quarantineMessage.findMany({ where: { status: 'held' }, orderBy: { receivedAt: 'asc' }, take: 1000 });
    if (held.length === 0) return 0;
    const retention = await this.retentionFor([...new Set(held.map((h) => h.domainId))]);
    let expired = 0;
    for (const row of held) {
      const days = retention.get(row.domainId) ?? DEFAULT_RETENTION_DAYS;
      if (row.receivedAt.getTime() + days * 86400_000 > now.getTime()) continue;
      const deleted = await this.agent.deleteHeld(row.queueId);
      await this.prisma.$transaction(async (tx) => {
        await tx.quarantineMessage.update({ where: { id: row.id }, data: { status: deleted ? 'expired' : 'gone', decidedAt: now, decidedBy: deleted ? 'system' : null } });
        if (deleted) {
          await this.events.emit('quarantine.expired', { messageId: row.id, domainId: row.domainId, days }, { organizationId: row.organizationId, domainId: row.domainId }, tx);
        }
      });
      if (deleted) expired += 1;
    }
    return expired;
  }

  // --- Recipients' links and the daily summary --------------------------------------------------

  private linkUrl(token: string): string {
    return `https://${this.config.hostname}/admin/held?token=${encodeURIComponent(token)}`;
  }

  /**
   * Sends each recipient a summary of what was held for them since the last
   * one, once a day after DIGEST_HOUR_UTC, for domains that ask for it.
   * Returns how many summaries were sent.
   */
  async sendDigests(now = new Date(), force = false): Promise<number> {
    const today = now.toISOString().slice(0, 10);
    if (!force) {
      if (now.getUTCHours() < DIGEST_HOUR_UTC) return 0;
      const last = await this.prisma.setting.findUnique({ where: { key: DIGEST_DAY_KEY } });
      if (last?.value === today) return 0;
    }
    const policies = await this.prisma.quarantinePolicy.findMany({ where: { digest: true } });
    const byDomain = new Map(policies.map((p) => [p.domainId, p]));
    const rows = byDomain.size
      ? await this.prisma.quarantineMessage.findMany({
          where: { status: 'held', digestSentAt: null, domainId: { in: [...byDomain.keys()] } },
          orderBy: { receivedAt: 'asc' },
          take: 5000,
        })
      : [];
    // One summary per recipient address in a domain that asked for one.
    const perRecipient = new Map<string, { domainName: string; policy: QuarantinePolicy; rows: Row[] }>();
    const recipientDomains = new Map<string, { id: string; name: string }>();
    for (const d of await this.prisma.domain.findMany({ where: { id: { in: [...byDomain.keys()] } }, select: { id: true, name: true } })) {
      recipientDomains.set(d.name, d);
    }
    for (const row of rows) {
      for (const recipient of row.recipients) {
        const domain = recipientDomains.get(domainOf(recipient));
        const policy = domain ? byDomain.get(domain.id) : undefined;
        if (!domain || !policy || !isPlainAddress(recipient)) continue;
        const entry = perRecipient.get(recipient) ?? { domainName: domain.name, policy, rows: [] };
        if (entry.rows.length < 50) entry.rows.push(row);
        perRecipient.set(recipient, entry);
      }
    }
    let sent = 0;
    const included = new Set<string>();
    for (const [recipient, entry] of perRecipient) {
      const items: DigestItem[] = entry.rows.map((row) => {
        const expires = Math.floor((row.receivedAt.getTime() + entry.policy.retentionDays * 86400_000) / 1000);
        return {
          receivedAt: row.receivedAt,
          sender: row.sender,
          subject: row.subject,
          link: entry.policy.userRelease ? this.linkUrl(signLink(this.config.secretKey, { m: row.id, r: recipient, e: expires })) : null,
        };
      });
      const message = digestMessage({
        from: `postmaster@${entry.domainName}`,
        to: recipient,
        hostname: this.config.hostname,
        retentionDays: entry.policy.retentionDays,
        canRelease: entry.policy.userRelease,
        items,
        now,
      });
      try {
        await this.agent.send(`postmaster@${entry.domainName}`, [recipient], message);
        sent += 1;
        for (const row of entry.rows) included.add(row.id);
      } catch (err) {
        log('warn', 'A held-mail summary could not be sent.', { domain: entry.domainName, err });
      }
    }
    if (included.size > 0) {
      await this.prisma.quarantineMessage.updateMany({ where: { id: { in: [...included] } }, data: { digestSentAt: now } });
    }
    if (!force) {
      await this.prisma.setting.upsert({ where: { key: DIGEST_DAY_KEY }, create: { key: DIGEST_DAY_KEY, value: today }, update: { value: today } });
    }
    return sent;
  }

  /** Builds the review link for one recipient of one message (used by tests and the summary). */
  linkFor(messageId: string, recipient: string, expiresAt: Date): string {
    return signLink(this.config.secretKey, { m: messageId, r: recipient, e: Math.floor(expiresAt.getTime() / 1000) });
  }

  private async fromLink(token: string): Promise<{ row: Row; recipient: string; policy: QuarantinePolicy | null }> {
    const claims = verifyLink(this.config.secretKey, token);
    const invalid = new ApiError(404, 'link_invalid', 'This review link is not valid or has expired. Ask your mail administrator for help.');
    if (!claims) throw invalid;
    const row = await this.prisma.quarantineMessage.findUnique({ where: { id: claims.m } });
    if (!row || !row.recipients.includes(claims.r)) throw invalid;
    const policy = await this.prisma.quarantinePolicy.findUnique({ where: { domainId: row.domainId } });
    return { row, recipient: claims.r, policy };
  }

  async linkInfo(token: string): Promise<QuarantineLinkDto> {
    const { row, recipient, policy } = await this.fromLink(token);
    const retention = policy?.retentionDays ?? DEFAULT_RETENTION_DAYS;
    return {
      subject: row.subject,
      sender: row.sender,
      recipient,
      receivedAt: row.receivedAt,
      status: row.status as QuarantineLinkDto['status'],
      canRelease: row.status === 'held' && policy?.userRelease === true,
      expiresAt: row.status === 'held' ? new Date(row.receivedAt.getTime() + retention * 86400_000) : null,
    };
  }

  async linkAction(token: string, action: 'release' | 'delete', ctx: AuditContext): Promise<QuarantineLinkResultDto> {
    const { row, recipient, policy } = await this.fromLink(token);
    // Checked now, not when the link was made: an administrator can take the right back.
    if (policy?.userRelease !== true) {
      throw forbidden('Your mail administrator has not allowed releasing held mail yourself. Ask them to deliver it.', 'release_not_allowed');
    }
    if (row.status !== 'held') {
      return { ok: false, status: row.status as QuarantineLinkResultDto['status'], message: 'This message is no longer held.' };
    }
    const updated = await this.decide(row, action, { label: `${recipient} (review link)` }, ctx);
    return {
      ok: true,
      status: updated.status as QuarantineLinkResultDto['status'],
      message: action === 'release' ? 'The message is on its way to your inbox.' : 'The message was deleted.',
    };
  }
}
