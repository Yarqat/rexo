import { Injectable } from '@nestjs/common';
import type { CampaignDkimKey, CampaignSendingDomain, CampaignSendingProvider, Prisma } from '@prisma/client';
import { PROVIDERS as PROVIDER_CATALOG, type ProviderKind } from './providers/catalog';
import { optionsOf } from './providers/options';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { conflict, notFound, unprocessable, validationFailed } from '../common/errors';
import { normalizeDomainName } from '../common/names';
import { pageOf, paging } from '../common/pagination.dto';
import { dkimRecordValue, selectorFor } from '../domains/dkim.service';
import { type DnsRecordResult, parseTags } from '../domains/dns-health.service';
import { DnsLookupError } from '../domains/dns-resolver';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type {
  CreateSendingDomainDto,
  HealthDayDto,
  HealthDto,
  OrgListQueryDto,
  SendingDomainDto,
  SendingDomainListDto,
  SlowdownDto,
  StartWarmupDto,
  UpdateSendingDomainDto,
  WarmupDto,
} from './campaigns.dto';
import { type MailboxProvider, PROVIDERS } from './lib/addresses';
import {
  type DayStats,
  addDays,
  nextWarmupDay,
  providerSlowdown,
  type Slowdown,
  utcDay,
  warmupCap,
  warmupDaysToTarget,
} from './lib/pacing';
import { type CampaignReach, orgFilter, scoped } from './scope';
import { CampaignsSupport } from './support.service';
import { SendingIpsService } from '../network/sending-ips.service';

type Row = CampaignSendingDomain & { dkimKeys: CampaignDkimKey[] };

/** The checks a sending domain must pass before campaigns or a warm-up may use it. */
export const REQUIRED_DNS = ['MX', 'SPF', 'DKIM', 'DMARC', 'PTR'] as const;

export function todayCapOf(d: Pick<CampaignSendingDomain, 'warmupEnabled' | 'warmupDay' | 'warmupTarget' | 'dailyCap'>): number {
  return d.warmupEnabled ? warmupCap(d.warmupDay, d.warmupTarget) : d.dailyCap;
}

export function slowdownsOf(raw: Prisma.JsonValue, today = utcDay()): Partial<Record<MailboxProvider, Slowdown>> {
  const out: Partial<Record<MailboxProvider, Slowdown>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const provider of PROVIDERS) {
    const entry = (raw as Record<string, unknown>)[provider] as Slowdown | undefined;
    if (entry && typeof entry.until === 'string' && entry.until > today && typeof entry.factor === 'number') out[provider] = entry;
  }
  return out;
}

function warmupOf(d: CampaignSendingDomain): WarmupDto {
  return {
    enabled: d.warmupEnabled,
    target: d.warmupTarget,
    day: d.warmupDay,
    startedAt: d.warmupStartedAt,
    note: d.warmupNote,
    daysToTarget: d.warmupTarget > 0 ? warmupDaysToTarget(d.warmupTarget) : 0,
  };
}

function slowdownList(raw: Prisma.JsonValue): SlowdownDto[] {
  return Object.entries(slowdownsOf(raw)).map(([provider, s]) => ({ provider, factor: s.factor, until: s.until, reason: s.reason }));
}

const emptyStats = (): DayStats => ({ sent: 0, delivered: 0, deferred: 0, bounced: 0, complained: 0 });

/** The include a provider's SPF record needs: the catalog's, or the one given for Other SMTP. */
export function providerSpfInclude(provider: Pick<CampaignSendingProvider, 'kind' | 'options'>): string | null {
  const preset = PROVIDER_CATALOG[provider.kind as ProviderKind]?.spfInclude ?? null;
  return preset ?? optionsOf(provider).spfInclude ?? null;
}

/**
 * Send through: SPF and PTR for a domain whose mail a provider sends. SPF
 * passes when the record includes the provider (this server's address is
 * not needed: it sends none of this domain's mail); PTR is this server's
 * own name and does not apply.
 */
export function providerDnsRecord(record: DnsRecordResult, domain: string, provider: Pick<CampaignSendingProvider, 'kind' | 'options'>): DnsRecordResult {
  const label = PROVIDER_CATALOG[provider.kind as ProviderKind]?.label ?? provider.kind;
  if (record.type === 'PTR') {
    return { ...record, expected: '', found: [], status: 'ok', lookupFailed: false, help: `Not needed: ${label} sends this domain's mail from its own addresses, with their own reverse DNS.` };
  }
  if (record.lookupFailed) return record;
  const spf = record.found.filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));
  const include = providerSpfInclude(provider);
  if (spf.length > 1) {
    return { ...record, status: 'mismatch', help: `${domain} has more than one SPF record, which makes other servers ignore all of them. Combine them into a single TXT record.` };
  }
  const current = spf[0] ?? null;
  if (!include) {
    return current
      ? { ...record, expected: current, status: 'ok', help: `${label} sends this domain's mail. Make sure this record includes what your provider names for SPF.` }
      : { ...record, expected: 'v=spf1 include:<your provider> ~all', status: 'missing', help: `Add a TXT record with the SPF include your provider names, for example "v=spf1 include:spf.example.net ~all".` };
  }
  const escaped = include.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (current && new RegExp(`(^|\\s)\\+?include:${escaped}(\\s|$)`, 'i').test(current)) {
    return { ...record, expected: current, status: 'ok', help: `${label} sends this domain's mail and the SPF record allows it (include:${include}).` };
  }
  // The include goes before the "all" part, keeping everything else.
  const expected = !current
    ? `v=spf1 include:${include} ~all`
    : /\s[~?+-]?all\s*$/i.test(current)
      ? current.replace(/\s+([~?+-]?all)\s*$/i, ` include:${include} $1`)
      : `${current} include:${include}`;
  return {
    ...record,
    expected,
    status: current ? 'mismatch' : 'missing',
    help: `${label} sends this domain's mail, so its SPF record must include ${include}. Publish the value shown; this server's own address is not needed for it.`,
  };
}

@Injectable()
export class SendingDomainsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly support: CampaignsSupport,
    // multi-ip: the pool addresses its campaigns send from must be in its SPF.
    private readonly sendingIps: SendingIpsService,
  ) {}

  private async toDto(row: Row): Promise<SendingDomainDto> {
    const today = utcDay();
    const day = await this.prisma.campaignDomainDay.findUnique({
      where: { sendingDomainId_day_provider: { sendingDomainId: row.id, day: today, provider: 'all' } },
    });
    const key = row.dkimKeys.find((k) => k.current) ?? null;
    const provider = await this.prisma.campaignSendingProvider.findUnique({ where: { sendingDomainId: row.id }, select: { kind: true } });
    return {
      id: row.id,
      organizationId: row.organizationId,
      parentDomainId: row.parentDomainId,
      name: row.name,
      status: row.verifiedAt ? 'verified' : 'pending',
      verifiedAt: row.verifiedAt,
      dkimSelector: key?.selector ?? null,
      dkimRecord: key ? { name: `${key.selector}._domainkey.${row.name}`, value: dkimRecordValue(key.publicKey) } : null,
      dnsRecords: Array.isArray(row.dnsRecords) ? (row.dnsRecords as unknown as DnsRecordResult[]) : [],
      dnsCheckedAt: row.dnsCheckedAt,
      dailyCap: row.dailyCap,
      todayCap: todayCapOf(row),
      sentToday: day?.sent ?? 0,
      warmup: warmupOf(row),
      slowdowns: slowdownList(row.providerSlowdown),
      sendThrough: provider ? { kind: provider.kind, label: PROVIDER_CATALOG[provider.kind as ProviderKind]?.label ?? provider.kind } : null,
      createdAt: row.createdAt,
    };
  }

  /** The domain in the caller's scope, or 404. */
  async find(actor: Actor, id: string, reach: CampaignReach = 'use'): Promise<Row> {
    const row = await this.prisma.campaignSendingDomain.findFirst({ where: scoped(actor, { id }, reach), include: { dkimKeys: true } });
    if (!row) throw notFound('The sending domain');
    return row;
  }

  async list(actor: Actor, query: OrgListQueryDto): Promise<SendingDomainListDto> {
    const p = paging(query);
    const where: Prisma.CampaignSendingDomainWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(p.q ? { name: { contains: p.q.toLowerCase() } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignSendingDomain.findMany({ where, include: { dkimKeys: true }, orderBy: { name: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignSendingDomain.count({ where }),
    ]);
    return pageOf(await Promise.all(rows.map((r) => this.toDto(r))), total, p);
  }

  async get(actor: Actor, id: string): Promise<SendingDomainDto> {
    return this.toDto(await this.find(actor, id));
  }

  async create(actor: Actor, dto: CreateSendingDomainDto, ctx: RequestContext): Promise<SendingDomainDto> {
    const parent = await this.prisma.domain.findFirst({
      where: { id: dto.parentDomainId, ...(actor.isOwner ? {} : { organizationId: { in: actor.orgIds } }) },
    });
    if (!parent) throw notFound('The domain');
    if (!parent.verifiedAt || parent.suspended) {
      throw unprocessable('domain_not_verified', `Verify ${parent.name} first. A sending domain must be a subdomain of a verified domain.`, {
        parentDomainId: 'This domain is not verified yet.',
      });
    }
    const raw = dto.name.trim().toLowerCase();
    const full = raw.includes('.') ? raw : `${raw}.${parent.name}`;
    const normalized = normalizeDomainName(full);
    if (!normalized.ok) throw validationFailed({ name: normalized.message });
    const name = normalized.value;
    if (!name.endsWith(`.${parent.name}`)) {
      throw validationFailed({ name: `Use a subdomain of ${parent.name}, such as news.${parent.name}.` });
    }
    const [asDomain, existing] = await Promise.all([
      this.prisma.domain.findUnique({ where: { name }, select: { id: true } }),
      this.prisma.campaignSendingDomain.findUnique({ where: { name }, select: { id: true } }),
    ]);
    if (asDomain) {
      throw conflict('domain_exists', `${name} is already set up as a mail domain on this server. Choose another subdomain for campaigns.`, {
        name: 'This name is already a mail domain.',
      });
    }
    if (existing) throw conflict('sending_domain_exists', `${name} is already a sending domain.`, { name: 'This sending domain already exists.' });

    const key = await this.support.dkim.generate();
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.campaignSendingDomain.create({
        data: {
          organizationId: parent.organizationId,
          parentDomainId: parent.id,
          name,
          dkimKeys: { create: { selector: selectorFor(new Date()), publicKey: key.publicKey, privateKeyEnc: key.privateKeyEnc } },
        },
        include: { dkimKeys: true },
      });
      await this.audit.record(
        { action: 'campaigns.sending_domain.create', actor, targetType: 'sending_domain', targetId: row.id, target: name, organizationId: row.organizationId },
        ctx,
        tx,
      );
      await this.events.emit('sending_domain.created', { id: row.id, name }, { organizationId: row.organizationId, domainId: parent.id }, tx);
      return row;
    });
    await this.support.dkim.syncFilesQuietly();
    // A first check fills in every record to publish, with its expected value.
    return this.checkDns(actor, created.id).catch(() => this.toDto(created));
  }

  async update(actor: Actor, id: string, dto: UpdateSendingDomainDto, ctx: RequestContext): Promise<SendingDomainDto> {
    const row = await this.find(actor, id, 'manage');
    const updated = await this.prisma.campaignSendingDomain.update({
      where: { id: row.id },
      data: { ...(dto.dailyCap !== undefined ? { dailyCap: dto.dailyCap } : {}) },
      include: { dkimKeys: true },
    });
    await this.audit.record(
      { action: 'campaigns.sending_domain.update', actor, targetType: 'sending_domain', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { ...dto } },
      ctx,
    );
    return this.toDto(updated);
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.find(actor, id, 'manage');
    const active = await this.prisma.campaign.count({ where: { sendingDomainId: row.id, status: { in: ['scheduled', 'sending', 'paused'] } } });
    if (active > 0) {
      throw conflict('sending_domain_in_use', `${row.name} has campaigns that are scheduled, sending or paused. Cancel them first.`);
    }
    if ((await this.prisma.campaignWorkflow.count({ where: { sendingDomainId: row.id, status: { in: ['active', 'paused'] } } })) > 0) {
      throw conflict('sending_domain_in_use', `${row.name} sends workflows that are on or paused. Turn them off first.`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.campaignSendingDomain.delete({ where: { id: row.id } });
      await this.audit.record(
        { action: 'campaigns.sending_domain.delete', actor, targetType: 'sending_domain', targetId: row.id, target: row.name, organizationId: row.organizationId },
        ctx,
        tx,
      );
      await this.events.emit('sending_domain.deleted', { id: row.id, name: row.name }, { organizationId: row.organizationId }, tx);
    });
    await this.support.dkim.syncFilesQuietly();
  }

  /** Live DNS check. The domain becomes verified once MX, SPF, DKIM, DMARC and PTR all pass. */
  async checkDns(actor: Actor, id: string): Promise<SendingDomainDto> {
    const row = await this.find(actor, id);
    const records = await this.lookup(row);
    const passed = REQUIRED_DNS.every((type) => records.find((r) => r.type === type)?.status === 'ok');
    const key = row.dkimKeys.find((k) => k.current);
    const dkimOk = records.find((r) => r.type === 'DKIM')?.status === 'ok';
    const newlyVerified = passed && !row.verifiedAt;
    const updated = await this.prisma.campaignSendingDomain.update({
      where: { id: row.id },
      data: {
        dnsRecords: records as unknown as Prisma.InputJsonValue,
        dnsCheckedAt: new Date(),
        // Verification is kept once earned, so bounce reports for mail
        // already sent keep arriving even if a record breaks later; sending
        // and warm-up look at the latest check themselves.
        ...(newlyVerified ? { verifiedAt: new Date() } : {}),
      },
      include: { dkimKeys: true },
    });
    if (key && dkimOk && !key.publishedAt) {
      await this.prisma.campaignDkimKey.update({ where: { id: key.id }, data: { publishedAt: new Date() } });
    }
    if (newlyVerified) {
      await this.events.emitQuietly('sending_domain.verified', { id: row.id, name: row.name }, { organizationId: row.organizationId, domainId: row.parentDomainId });
    }
    return this.toDto(updated);
  }

  /**
   * The five checks, with DMARC allowed to come from the parent domain
   * (receivers fall back to it). Send through: for a domain that sends
   * through a provider, SPF asks for the provider's include instead of this
   * server, and PTR (this server's own name) does not apply. MX, DKIM (Rexo
   * still signs) and DMARC stay as they are.
   */
  async lookup(row: Row): Promise<DnsRecordResult[]> {
    const key = row.dkimKeys.find((k) => k.current) ?? null;
    const provider = await this.prisma.campaignSendingProvider.findUnique({ where: { sendingDomainId: row.id } });
    const records = await this.support.dnsHealth.check({
      domain: row.name,
      dkimSelector: key?.selector ?? null,
      dkimPublicKey: key?.publicKey ?? null,
      // Only bounces+…@ and fbl@ are accepted there, so no TLS reports.
      tlsReporting: false,
      ...(provider ? {} : ((await this.sendingIps.dnsHintsForSendingDomain(row.id)) ?? {})),
    });
    const parent = await this.prisma.domain.findUnique({ where: { id: row.parentDomainId }, select: { name: true } });
    return Promise.all(
      records.map(async (record) => {
        if (provider && (record.type === 'SPF' || record.type === 'PTR')) return providerDnsRecord(record, row.name, provider);
        if (record.type === 'MX' && record.status !== 'ok' && !record.lookupFailed) {
          return { ...record, help: `${record.help} Bounce reports for campaigns come back to ${row.name}, so its MX record must point to this server.` };
        }
        if (record.type !== 'DMARC' || record.status !== 'missing' || record.lookupFailed || !parent) return record;
        try {
          const inherited = (await this.support.dns.txt(`_dmarc.${parent.name}`)).filter((t) => /^v=dmarc1\s*(;|$)/i.test(t.trim()));
          const policy = (parseTags(inherited[0] ?? '').get('p') ?? '').toLowerCase();
          if (inherited.length === 1 && ['none', 'quarantine', 'reject'].includes(policy)) {
            return {
              ...record,
              found: inherited,
              status: 'ok' as const,
              help: `${row.name} has no DMARC record of its own, so receivers use the one for ${parent.name} (p=${policy}). That is enough.`,
            };
          }
        } catch (err) {
          if (!(err instanceof DnsLookupError)) throw err;
        }
        return record;
      }),
    );
  }

  async startWarmup(actor: Actor, id: string, dto: StartWarmupDto, ctx: RequestContext): Promise<SendingDomainDto> {
    const row = await this.find(actor, id, 'manage');
    // The pre-flight check is live: a warm-up on broken DNS teaches
    // providers to distrust the domain, which is the opposite of the point.
    const records = await this.lookup(row);
    const failing = REQUIRED_DNS.filter((type) => records.find((r) => r.type === type)?.status !== 'ok');
    await this.prisma.campaignSendingDomain.update({
      where: { id: row.id },
      data: { dnsRecords: records as unknown as Prisma.InputJsonValue, dnsCheckedAt: new Date(), ...(failing.length === 0 && !row.verifiedAt ? { verifiedAt: new Date() } : {}) },
    });
    if (failing.length > 0) {
      throw unprocessable(
        'dns_not_ready',
        `The warm-up cannot start until these DNS checks pass: ${failing.join(', ')}. Fix them on the sending domain's page and try again.`,
      );
    }
    const updated = await this.prisma.campaignSendingDomain.update({
      where: { id: row.id },
      data: {
        warmupEnabled: true,
        warmupTarget: dto.target,
        warmupDay: 1,
        warmupStartedAt: new Date(),
        warmupEvaluated: utcDay(),
        warmupNote: `Started. Day 1 allows ${warmupCap(1, dto.target)} messages.`,
      },
      include: { dkimKeys: true },
    });
    await this.audit.record(
      { action: 'campaigns.warmup.start', actor, targetType: 'sending_domain', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { target: dto.target } },
      ctx,
    );
    await this.events.emitQuietly('warmup.started', { sendingDomainId: row.id, name: row.name, target: dto.target }, { organizationId: row.organizationId });
    return this.toDto(updated);
  }

  async stopWarmup(actor: Actor, id: string, ctx: RequestContext): Promise<SendingDomainDto> {
    const row = await this.find(actor, id, 'manage');
    const updated = await this.prisma.campaignSendingDomain.update({
      where: { id: row.id },
      data: { warmupEnabled: false, warmupNote: 'Stopped. The fixed daily limit applies again.' },
      include: { dkimKeys: true },
    });
    await this.audit.record(
      { action: 'campaigns.warmup.stop', actor, targetType: 'sending_domain', targetId: row.id, target: row.name, organizationId: row.organizationId },
      ctx,
    );
    await this.events.emitQuietly('warmup.stopped', { sendingDomainId: row.id, name: row.name }, { organizationId: row.organizationId });
    return this.toDto(updated);
  }

  async health(actor: Actor, id: string, days = 30): Promise<HealthDto> {
    const row = await this.find(actor, id);
    const today = utcDay();
    const from = addDays(today, -(days - 1));
    const rows = await this.prisma.campaignDomainDay.findMany({ where: { sendingDomainId: row.id, day: { gte: from } } });
    const byDay = new Map<string, HealthDayDto>();
    for (let i = 0; i < days; i += 1) {
      const day = addDays(today, -i);
      byDay.set(day, { day, ...emptyStats(), cap: null, providers: {} });
    }
    for (const r of rows) {
      const entry = byDay.get(r.day);
      if (!entry) continue;
      const stats = { sent: r.sent, delivered: r.delivered, deferred: r.deferred, bounced: r.bounced, complained: r.complained };
      if (r.provider === 'all') Object.assign(entry, stats);
      else entry.providers[r.provider] = stats;
    }
    const todayEntry = byDay.get(today);
    if (todayEntry) todayEntry.cap = todayCapOf(row);
    const target = row.warmupTarget || 5000;
    return {
      sendingDomainId: row.id,
      name: row.name,
      todayCap: todayCapOf(row),
      warmup: warmupOf(row),
      slowdowns: slowdownList(row.providerSlowdown),
      days: [...byDay.values()],
      schedule: Array.from({ length: 30 }, (_v, i) => ({ day: i + 1, cap: warmupCap(i + 1, target) })),
    };
  }

  /**
   * Once per UTC day per domain: moves the warm-up schedule on (or holds or
   * steps it back) from yesterday's numbers, and slows down providers that
   * deferred or bounced too much. Safe to call often; each domain is
   * adjusted at most once per day.
   */
  async evaluateDay(now = new Date()): Promise<void> {
    const today = utcDay(now);
    const yesterday = addDays(today, -1);
    const due = await this.prisma.campaignSendingDomain.findMany({
      where: { OR: [{ warmupEvaluated: null }, { warmupEvaluated: { lt: today } }] },
    });
    for (const domain of due) {
      // Claim the day first so two API processes never adjust twice.
      const claimed = await this.prisma.campaignSendingDomain.updateMany({
        where: { id: domain.id, OR: [{ warmupEvaluated: null }, { warmupEvaluated: { lt: today } }] },
        data: { warmupEvaluated: today },
      });
      if (claimed.count === 0) continue;
      const stats = await this.prisma.campaignDomainDay.findMany({ where: { sendingDomainId: domain.id, day: yesterday } });
      const all = stats.find((s) => s.provider === 'all') ?? emptyStats();
      const slowdowns: Record<string, Slowdown> = { ...slowdownsOf(domain.providerSlowdown, today) };
      const notes: string[] = [];
      for (const provider of PROVIDERS) {
        const s = stats.find((x) => x.provider === provider);
        const slow = s ? providerSlowdown(provider, s, today) : null;
        if (slow) {
          slowdowns[provider] = slow;
          notes.push(slow.reason);
        }
      }
      const data: Prisma.CampaignSendingDomainUpdateInput = { providerSlowdown: slowdowns as unknown as Prisma.InputJsonValue };
      if (domain.warmupEnabled) {
        const yesterdayCap = warmupCap(domain.warmupDay, domain.warmupTarget);
        const decision = nextWarmupDay(domain.warmupDay, all, yesterdayCap);
        data.warmupDay = decision.day;
        data.warmupNote = [decision.note, ...notes].join(' ');
        if (decision.day !== domain.warmupDay) {
          await this.events.emitQuietly(
            'warmup.adjusted',
            { sendingDomainId: domain.id, name: domain.name, day: decision.day, cap: warmupCap(decision.day, domain.warmupTarget), note: decision.note },
            { organizationId: domain.organizationId },
          );
        }
      } else if (notes.length) {
        data.warmupNote = notes.join(' ');
      }
      await this.prisma.campaignSendingDomain.update({ where: { id: domain.id }, data });
    }
  }
}
