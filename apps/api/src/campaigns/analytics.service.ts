import { Injectable } from '@nestjs/common';
import { type Campaign, Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { notFound } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import { CampaignActivity } from './activity.service';
import type {
  ActivityPageDto,
  ActivityPointDto,
  ActivityQueryDto,
  ActivityRowDto,
  CampaignAnalyticsDto,
  ClickMapDto,
  ExportQueryDto,
  LinkReportDto,
  ProviderRowDto,
  SegmentFromReportDto,
  ShareDto,
} from './analytics.dto';
import type { SegmentDto } from './segments.dto';
import { variantLetter } from './lib/abtest';
import { REPORT_PROVIDER_SQL, REPORT_PROVIDERS } from './lib/agents';
import { renderFor } from './lib/render';
import { csvLine, exportFileName, recipientState } from './lib/report';
import { clickMap } from './lib/web-version';
import { scoped } from './scope';
import { SegmentsService } from './segments.service';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const EXPORT_BATCH = 1000;

type MessageRow = Prisma.CampaignMessageGetPayload<object>;

interface PointRow {
  at: Date;
  opens: number;
  clicks: number;
  unsubscribes: number;
}

/** Turns stored numbers (bigint from count(*)) into plain numbers. */
function n(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : Number(value ?? 0);
}

export function providerRows(rows: Array<Record<string, unknown>>): ProviderRowDto[] {
  return REPORT_PROVIDERS.map((provider) => {
    const r = rows.find((x) => x.provider === provider);
    return { provider, sent: n(r?.sent), delivered: n(r?.delivered), deferred: n(r?.deferred), bounced: n(r?.bounced), complained: n(r?.complained) };
  });
}

/**
 * Campaign reports: totals, activity over time, links, mail apps and
 * providers, and every recipient with what they did. Everything is counted
 * in SQL; nothing loads a campaign's messages or events into memory except
 * one page (or one export batch) at a time.
 */
@Injectable()
export class CampaignAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly activity: CampaignActivity,
    private readonly segments: SegmentsService,
  ) {}

  async find(actor: Actor, id: string): Promise<Campaign> {
    const row = await this.prisma.campaign.findFirst({ where: scoped(actor, { id }) });
    if (!row) throw notFound('The campaign');
    return row;
  }

  // --- the report ------------------------------------------------------------------

  async report(actor: Actor, id: string, now = new Date()): Promise<CampaignAnalyticsDto> {
    const campaign = await this.find(actor, id);
    const cid = campaign.id;
    const [[totals], machineOnly, reasons, links, clients, systems, providers, retentionDays] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT count(*) AS recipients,
          count(*) FILTER (WHERE status IN ('queued', 'sending')) AS queued,
          count(*) FILTER (WHERE status = 'held') AS held,
          count(*) FILTER (WHERE status = 'sent') AS sent,
          count(*) FILTER (WHERE delivery = 'delivered') AS delivered,
          count(*) FILTER (WHERE delivery = 'deferred') AS deferred,
          count(*) FILTER (WHERE delivery = 'bounced' AND bounce_type = 'hard') AS hard,
          count(*) FILTER (WHERE delivery = 'bounced' AND bounce_type IS DISTINCT FROM 'hard') AS soft,
          count(*) FILTER (WHERE complained_at IS NOT NULL) AS complained,
          count(*) FILTER (WHERE unsubscribed_at IS NOT NULL) AS unsubscribed,
          count(*) FILTER (WHERE status = 'failed') AS failed,
          count(*) FILTER (WHERE status = 'skipped') AS skipped,
          count(*) FILTER (WHERE open_count > 0) AS opened,
          coalesce(sum(open_count), 0) AS opens,
          count(*) FILTER (WHERE click_count > 0) AS clicked,
          coalesce(sum(click_count), 0) AS clicks,
          count(*) FILTER (WHERE web_views > 0) AS web_viewers,
          coalesce(sum(web_views), 0) AS web_views
        FROM campaign_messages WHERE campaign_id = ${cid}::uuid`,
      // People whose every kept open (or click) looked automatic.
      this.prisma.$queryRaw<Array<{ type: string; people: bigint }>>`
        SELECT type, count(*) AS people FROM (
          SELECT message_id, type FROM campaign_events
          WHERE campaign_id = ${cid}::uuid AND type IN ('open', 'click')
          GROUP BY message_id, type HAVING bool_and(machine)
        ) x GROUP BY type`,
      this.prisma.$queryRaw<Array<{ type: string; reason: string; events: bigint }>>`
        SELECT type, machine_reason AS reason, count(*) AS events FROM campaign_events
        WHERE campaign_id = ${cid}::uuid AND machine AND type IN ('open', 'click')
        GROUP BY type, machine_reason`,
      this.links(cid),
      this.shares(cid, 'client'),
      this.shares(cid, 'os'),
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT ${Prisma.raw(REPORT_PROVIDER_SQL('email'))} AS provider,
          count(*) FILTER (WHERE status = 'sent') AS sent,
          count(*) FILTER (WHERE delivery = 'delivered') AS delivered,
          count(*) FILTER (WHERE delivery = 'deferred') AS deferred,
          count(*) FILTER (WHERE delivery = 'bounced') AS bounced,
          count(*) FILTER (WHERE complained_at IS NOT NULL) AS complained
        FROM campaign_messages WHERE campaign_id = ${cid}::uuid AND status <> 'held' GROUP BY 1`,
      this.activity.retentionDays(),
    ]);
    const t = totals ?? {};
    const byReason = (type: string): Record<string, number> =>
      Object.fromEntries(reasons.filter((r) => r.type === type).map((r) => [r.reason, n(r.events)]));
    const machineEvents = (type: string): number => reasons.filter((r) => r.type === type).reduce((sum, r) => sum + n(r.events), 0);
    const onlyMachine = (type: string): number => n(machineOnly.find((m) => m.type === type)?.people);
    const start = campaign.startedAt;
    const [hourly, daily] = start
      ? await Promise.all([
          this.timeline(cid, new Date(Math.floor(start.getTime() / HOUR_MS) * HOUR_MS), 'hour', 48),
          this.timeline(
            cid,
            new Date(Math.floor(start.getTime() / DAY_MS) * DAY_MS),
            'day',
            Math.min(90, Math.max(1, Math.floor((now.getTime() - Math.floor(start.getTime() / DAY_MS) * DAY_MS) / DAY_MS) + 1)),
          ),
        ])
      : [[], []];
    return {
      campaignId: cid,
      status: campaign.status,
      trackOpens: campaign.trackOpens,
      trackClicks: campaign.trackClicks,
      startedAt: campaign.startedAt,
      retentionDays,
      summary: {
        recipients: n(t.recipients),
        queued: n(t.queued),
        held: n(t.held),
        sent: n(t.sent),
        delivered: n(t.delivered),
        deferred: n(t.deferred),
        hardBounced: n(t.hard),
        softBounced: n(t.soft),
        complained: n(t.complained),
        unsubscribed: n(t.unsubscribed),
        failed: n(t.failed),
        skipped: n(t.skipped),
        opens: campaign.trackOpens
          ? { unique: n(t.opened), total: n(t.opens), likelyHuman: Math.max(0, n(t.opened) - onlyMachine('open')), machine: machineEvents('open'), machineByReason: byReason('open') }
          : null,
        clicks: campaign.trackClicks
          ? { unique: n(t.clicked), total: n(t.clicks), likelyHuman: Math.max(0, n(t.clicked) - onlyMachine('click')), machine: machineEvents('click'), machineByReason: byReason('click') }
          : null,
        webViews: { unique: n(t.web_viewers), total: n(t.web_views) },
      },
      hourly,
      daily,
      links,
      clients,
      systems,
      providers: providerRows(providers),
    };
  }

  /** Likely human opens and clicks, and unsubscribes, per hour or day (UTC) from `from`. */
  private async timeline(campaignId: string, from: Date, unit: 'hour' | 'day', count: number): Promise<ActivityPointDto[]> {
    const to = new Date(from.getTime() + count * (unit === 'hour' ? HOUR_MS : DAY_MS));
    const step = Prisma.raw(unit === 'hour' ? "interval '1 hour'" : "interval '1 day'");
    const trunc = Prisma.raw(`'${unit}'`);
    const rows = await this.prisma.$queryRaw<PointRow[]>`
      WITH b AS (
        SELECT generate_series(${from}::timestamptz, ${to}::timestamptz - ${step}, ${step}) AS at
      ), ev AS (
        SELECT date_trunc(${trunc}, at AT TIME ZONE 'UTC') AS h,
          count(*) FILTER (WHERE type = 'open') AS o, count(*) FILTER (WHERE type = 'click') AS c
        FROM campaign_events
        WHERE campaign_id = ${campaignId}::uuid AND NOT machine AND at >= ${from} AND at < ${to}
        GROUP BY 1
      ), un AS (
        SELECT date_trunc(${trunc}, unsubscribed_at AT TIME ZONE 'UTC') AS h, count(*) AS u
        FROM campaign_messages
        WHERE campaign_id = ${campaignId}::uuid AND unsubscribed_at >= ${from} AND unsubscribed_at < ${to}
        GROUP BY 1
      )
      SELECT b.at, coalesce(ev.o, 0) AS opens, coalesce(ev.c, 0) AS clicks, coalesce(un.u, 0) AS unsubscribes
      FROM b
      LEFT JOIN ev ON ev.h = (b.at AT TIME ZONE 'UTC')
      LEFT JOIN un ON un.h = (b.at AT TIME ZONE 'UTC')
      ORDER BY b.at`;
    return rows.map((r) => ({ at: r.at, opens: n(r.opens), clicks: n(r.clicks), unsubscribes: n(r.unsubscribes) }));
  }

  private async links(campaignId: string): Promise<LinkReportDto[]> {
    const rows = await this.prisma.$queryRaw<Array<{ idx: number; url: string; clicks: number; human: bigint; people: bigint }>>`
      SELECT l.idx, l.url, l.clicks,
        count(e.id) FILTER (WHERE NOT e.machine) AS human,
        count(DISTINCT e.message_id) FILTER (WHERE NOT e.machine) AS people
      FROM campaign_links l
      LEFT JOIN campaign_events e ON e.campaign_id = l.campaign_id AND e.type = 'click' AND e.link_idx = l.idx
      WHERE l.campaign_id = ${campaignId}::uuid
      GROUP BY l.idx, l.url, l.clicks
      ORDER BY l.idx`;
    return rows.map((r) => ({ index: r.idx, url: r.url, clicks: n(r.clicks), humanClicks: n(r.human), uniqueClickers: n(r.people) }));
  }

  /** Mail apps (or systems) seen opening and clicking. Security scanners are no one's mail app and are left out. */
  private async shares(campaignId: string, column: 'client' | 'os'): Promise<ShareDto[]> {
    const rows = await this.prisma.$queryRaw<Array<{ key: string; people: bigint; opens: bigint; clicks: bigint }>>`
      SELECT ${Prisma.raw(column === 'client' ? 'client' : 'os')} AS key,
        count(DISTINCT message_id) AS people,
        count(*) FILTER (WHERE type = 'open') AS opens,
        count(*) FILTER (WHERE type = 'click') AS clicks
      FROM campaign_events
      WHERE campaign_id = ${campaignId}::uuid AND type IN ('open', 'click') AND machine_reason <> 'scanner'
      GROUP BY 1 ORDER BY people DESC, key`;
    return rows.map((r) => ({ key: r.key, people: n(r.people), opens: n(r.opens), clicks: n(r.clicks) }));
  }

  /** The message with every tracked link labelled with its share of clicks. */
  async clickMap(actor: Actor, id: string): Promise<ClickMapDto> {
    const campaign = await this.find(actor, id);
    const [list, links] = await Promise.all([
      this.prisma.campaignList.findUnique({ where: { id: campaign.listId }, select: { name: true, postalAddress: true } }),
      this.prisma.campaignLink.findMany({ where: { campaignId: campaign.id }, orderBy: { idx: 'asc' } }),
    ]);
    const content = renderFor(
      { subject: campaign.subject, html: campaign.html, text: '' },
      { email: '', name: '', fields: {}, unsubscribeUrl: '#', postalAddress: list?.postalAddress ?? '', listName: list?.name ?? '', webVersionUrl: '#' },
    );
    return { html: clickMap(content.html, links.map((l) => ({ url: l.url, clicks: l.clicks }))) };
  }

  // --- recipients --------------------------------------------------------------------

  private where(campaignId: string, filter: string | undefined, q: string): Prisma.CampaignMessageWhereInput {
    const by: Record<string, Prisma.CampaignMessageWhereInput> = {
      opened: { openCount: { gt: 0 } },
      not_opened: { status: 'sent', openCount: 0 },
      clicked: { clickCount: { gt: 0 } },
      not_clicked: { status: 'sent', clickCount: 0 },
      bounced: { delivery: 'bounced' },
      hard_bounced: { delivery: 'bounced', bounceType: 'hard' },
      soft_bounced: { delivery: 'bounced', OR: [{ bounceType: 'soft' }, { bounceType: null }] },
      unsubscribed: { unsubscribedAt: { not: null } },
      complained: { complainedAt: { not: null } },
      failed: { status: 'failed' },
      queued: { status: { in: ['queued', 'sending'] } },
      held: { status: 'held' },
      sent: { status: 'sent' },
      delivered: { delivery: 'delivered' },
      deferred: { delivery: 'deferred' },
      skipped: { status: 'skipped' },
      web_viewed: { webViews: { gt: 0 } },
    };
    return { campaignId, ...(filter ? (by[filter] ?? {}) : {}), ...(q ? { email: { contains: q.toLowerCase() } } : {}) };
  }

  /** Names, links clicked and machine-only opens for one page of messages. */
  private async rows(campaign: Campaign, messages: MessageRow[]): Promise<ActivityRowDto[]> {
    if (messages.length === 0) return [];
    const ids = messages.map((m) => m.id);
    const subscriberIds = messages.map((m) => m.subscriberId).filter((x): x is string => Boolean(x));
    const [subscribers, events, links] = await Promise.all([
      this.prisma.campaignSubscriber.findMany({ where: { id: { in: subscriberIds } }, select: { id: true, name: true, email: true } }),
      this.prisma.$queryRaw<Array<{ message_id: string; machine_only: boolean | null; machine_clicks_only: boolean | null; links: number[] | null }>>`
        SELECT message_id::text AS message_id,
          bool_and(machine) FILTER (WHERE type = 'open') AS machine_only,
          bool_and(machine) FILTER (WHERE type = 'click') AS machine_clicks_only,
          array_agg(DISTINCT link_idx) FILTER (WHERE type = 'click' AND NOT machine AND link_idx IS NOT NULL) AS links
        FROM campaign_events WHERE message_id = ANY(${ids}::uuid[]) GROUP BY message_id`,
      campaign.trackClicks ? this.prisma.campaignLink.findMany({ where: { campaignId: campaign.id }, select: { idx: true, url: true } }) : [],
    ]);
    const people = new Map(subscribers.map((s) => [s.id, s]));
    const byMessage = new Map(events.map((e) => [e.message_id, e]));
    const urls = new Map(links.map((l) => [l.idx, l.url]));
    return messages.map((m) => {
      const person = m.subscriberId ? people.get(m.subscriberId) : undefined;
      const ev = byMessage.get(m.id);
      return {
        id: m.id,
        subscriberId: person && person.email === m.email ? person.id : null,
        email: m.email,
        name: person?.name ?? '',
        state: recipientState(m),
        status: m.status,
        delivery: m.delivery,
        bounceType: m.bounceType,
        detail: m.detail,
        provider: m.provider,
        sentAt: m.sentAt,
        deliveredAt: m.deliveredAt,
        firstOpenAt: m.openedAt,
        lastOpenAt: m.lastOpenedAt ?? m.openedAt,
        opens: m.openCount,
        machineOpensOnly: ev?.machine_only === true,
        clicks: m.clickCount,
        machineClicksOnly: ev?.machine_clicks_only === true,
        links: (ev?.links ?? []).map((i) => urls.get(i)).filter((u): u is string => Boolean(u)),
        webViews: m.webViews,
        unsubscribedAt: m.unsubscribedAt,
        complainedAt: m.complainedAt,
        variant: campaign.abEnabled && m.variant !== null && m.status !== 'held' ? variantLetter(m.variant) : null,
      };
    });
  }

  async recipients(actor: Actor, id: string, query: ActivityQueryDto): Promise<ActivityPageDto> {
    const campaign = await this.find(actor, id);
    const p = paging(query);
    const where = this.where(campaign.id, query.filter, p.q);
    const [messages, total] = await Promise.all([
      this.prisma.campaignMessage.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: p.skip, take: p.take }),
      this.prisma.campaignMessage.count({ where }),
    ]);
    return pageOf(await this.rows(campaign, messages), total, p);
  }

  /**
   * Every matching recipient as CSV, written in batches as they are read so
   * a large list never sits in memory. Recorded in the audit log, since it
   * is a copy of personal data leaving the server.
   */
  async exportCsv(actor: Actor, id: string, query: ExportQueryDto, res: Response, ctx: RequestContext): Promise<void> {
    const campaign = await this.find(actor, id);
    const q = (query.q ?? '').trim();
    await this.audit.record(
      {
        action: 'campaigns.campaign.export',
        actor,
        targetType: 'campaign',
        targetId: campaign.id,
        target: campaign.name,
        organizationId: campaign.organizationId,
        details: { filter: query.filter ?? 'all', ...(q ? { search: q } : {}) },
      },
      ctx,
    );
    res.status(200).set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exportFileName(campaign.name, query.filter)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    const write = async (chunk: string): Promise<void> => {
      if (!res.write(chunk)) await new Promise<void>((resolve) => res.once('drain', () => resolve()));
    };
    await write(
      csvLine([
        'email',
        'name',
        'status',
        'subject_variant',
        'sent_at',
        'delivered_at',
        'first_open_at',
        'last_open_at',
        'opens',
        'opens_all_automatic',
        'clicks',
        'clicks_all_automatic',
        'links_clicked',
        'web_views',
        'unsubscribed_at',
        'spam_report_at',
        'bounce',
        'detail',
      ]),
    );
    const where = this.where(campaign.id, query.filter, q);
    let after: string | null = null;
    for (;;) {
      const batch: MessageRow[] = await this.prisma.campaignMessage.findMany({
        where: after ? { AND: [where, { id: { gt: after } }] } : where,
        orderBy: { id: 'asc' },
        take: EXPORT_BATCH,
      });
      if (batch.length === 0 || res.destroyed) break;
      const rows = await this.rows(campaign, batch);
      await write(
        rows
          .map((r) =>
            csvLine([
              r.email,
              r.name,
              r.state,
              r.variant,
              r.sentAt,
              r.deliveredAt,
              r.firstOpenAt,
              r.lastOpenAt,
              r.opens,
              r.machineOpensOnly ? 'yes' : '',
              r.clicks,
              r.machineClicksOnly ? 'yes' : '',
              r.links.join(' '),
              r.webViews,
              r.unsubscribedAt,
              r.complainedAt,
              r.delivery === 'bounced' ? (r.bounceType ?? 'soft') : '',
              r.detail,
            ]),
          )
          .join(''),
      );
      after = batch[batch.length - 1]?.id ?? null;
      if (batch.length < EXPORT_BATCH) break;
    }
    res.end();
  }

  /** A segment of the campaign's list: the people who did (or did not do) something with this campaign. */
  async segmentFromReport(actor: Actor, id: string, dto: SegmentFromReportDto, ctx: RequestContext): Promise<SegmentDto> {
    const campaign = await this.find(actor, id);
    return this.segments.create(
      actor,
      campaign.listId,
      { name: dto.name, match: 'all', conditions: [{ field: 'campaign', op: dto.activity, value: campaign.id }] },
      ctx,
    );
  }
}
