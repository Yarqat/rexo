import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import { notFound } from '../common/errors';
import { ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type { ListGrowthDto, OverviewDto, OverviewQueryDto, ProfileActivityPageDto, ProfileDto } from './analytics.dto';
import { providerRows } from './analytics.service';
import { REPORT_PROVIDER_SQL } from './lib/agents';
import { dayKeys } from './lib/report';
import { eligibleWhere, storedRule } from './lib/segments';
import { type OrgFilter, orgFilter, scoped } from './scope';

const DAY_MS = 86_400_000;
/** Opens and clicks keep coming in for a while after a campaign is sent; the daily trend looks this far back for them. */
const LOOKBACK_DAYS = 30;
const MAX_LISTS = 50;
const MAX_SEGMENTS = 200;

function n(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : Number(value ?? 0);
}

/** The scope filter as SQL on an organisation id column. */
export function orgSql(filter: OrgFilter, column: string): Prisma.Sql {
  const col = Prisma.raw(column);
  const value = filter.organizationId;
  if (value === undefined) return Prisma.sql`TRUE`;
  if (typeof value === 'string') return Prisma.sql`${col} = ${value}::uuid`;
  return Prisma.sql`${col} = ANY(${value.in}::uuid[])`;
}

/**
 * Across campaigns: the overview dashboard of an organisation (or every
 * organisation the caller sees), and one person's profile with everything
 * campaigns and workflows sent them and what they did with it.
 */
@Injectable()
export class CampaignInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(actor: Actor, query: OverviewQueryDto, now = new Date()): Promise<OverviewDto> {
    const days = query.days ?? 30;
    const filter = orgFilter(actor, query.organizationId);
    const to = now;
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY_MS);
    const lookback = new Date(from.getTime() - LOOKBACK_DAYS * DAY_MS);
    const campaignOrg = orgSql(filter, 'c.organization_id');

    const perCampaign = Prisma.sql`
      SELECT c.id, c.name, c.status, c.started_at, c.track_opens, c.track_clicks,
        count(m.id) FILTER (WHERE m.status = 'sent') AS sent,
        count(m.id) FILTER (WHERE m.delivery = 'delivered') AS delivered,
        count(m.id) FILTER (WHERE m.open_count > 0) AS opened,
        count(m.id) FILTER (WHERE m.click_count > 0) AS clicked,
        count(m.id) FILTER (WHERE m.unsubscribed_at IS NOT NULL) AS unsubscribed,
        count(m.id) FILTER (WHERE m.delivery = 'bounced') AS bounced,
        count(m.id) FILTER (WHERE m.complained_at IS NOT NULL) AS complained
      FROM campaigns c LEFT JOIN campaign_messages m ON m.campaign_id = c.id
      WHERE ${campaignOrg} AND c.started_at >= ${from} AND c.started_at <= ${to}
      GROUP BY c.id`;

    const [campaigns, [totals], daily, providers, lists] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`${perCampaign} ORDER BY c.started_at DESC LIMIT 100`,
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT count(*) AS campaigns, coalesce(sum(sent), 0) AS sent, coalesce(sum(delivered), 0) AS delivered,
          coalesce(sum(sent) FILTER (WHERE track_opens), 0) AS open_tracked, coalesce(sum(opened) FILTER (WHERE track_opens), 0) AS opened,
          coalesce(sum(sent) FILTER (WHERE track_clicks), 0) AS click_tracked, coalesce(sum(clicked) FILTER (WHERE track_clicks), 0) AS clicked,
          coalesce(sum(unsubscribed), 0) AS unsubscribed, coalesce(sum(bounced), 0) AS bounced, coalesce(sum(complained), 0) AS complained
        FROM (${perCampaign}) x`,
      this.prisma.$queryRaw<Array<{ metric: string; day: string; count: bigint }>>`
        WITH cm AS (
          SELECT m.sent_at, m.opened_at, m.clicked_at, m.unsubscribed_at, m.bounced_at, m.complained_at
          FROM campaign_messages m JOIN campaigns c ON c.id = m.campaign_id
          WHERE ${campaignOrg} AND c.started_at >= ${lookback}
        )
        SELECT 'sent' AS metric, to_char(sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS count FROM cm WHERE sent_at >= ${from} GROUP BY 2
        UNION ALL SELECT 'opened', to_char(opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*) FROM cm WHERE opened_at >= ${from} GROUP BY 2
        UNION ALL SELECT 'clicked', to_char(clicked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*) FROM cm WHERE clicked_at >= ${from} GROUP BY 2
        UNION ALL SELECT 'unsubscribed', to_char(unsubscribed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*) FROM cm WHERE unsubscribed_at >= ${from} GROUP BY 2
        UNION ALL SELECT 'bounced', to_char(bounced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*) FROM cm WHERE bounced_at >= ${from} GROUP BY 2
        UNION ALL SELECT 'complained', to_char(complained_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*) FROM cm WHERE complained_at >= ${from} GROUP BY 2`,
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT ${Prisma.raw(REPORT_PROVIDER_SQL('m.email'))} AS provider,
          count(*) AS sent,
          count(*) FILTER (WHERE m.delivery = 'delivered') AS delivered,
          count(*) FILTER (WHERE m.delivery = 'deferred') AS deferred,
          count(*) FILTER (WHERE m.delivery = 'bounced') AS bounced,
          count(*) FILTER (WHERE m.complained_at IS NOT NULL) AS complained
        FROM campaign_messages m
        WHERE ${orgSql(filter, 'm.organization_id')} AND m.sent_at >= ${from} AND m.sent_at <= ${to} AND m.status = 'sent'
        GROUP BY 1`,
      this.listGrowth(filter, from, to),
    ]);

    const keys = dayKeys(from, to);
    const metric = (name: string, day: string): number => n(daily.find((d) => d.metric === name && d.day === day)?.count);
    const t = totals ?? {};
    return {
      days,
      from,
      to,
      totals: {
        campaigns: n(t.campaigns),
        sent: n(t.sent),
        delivered: n(t.delivered),
        openTracked: n(t.open_tracked),
        opened: n(t.opened),
        clickTracked: n(t.click_tracked),
        clicked: n(t.clicked),
        unsubscribed: n(t.unsubscribed),
        bounced: n(t.bounced),
        complained: n(t.complained),
      },
      daily: keys.map((day) => ({
        day,
        sent: metric('sent', day),
        opened: metric('opened', day),
        clicked: metric('clicked', day),
        unsubscribed: metric('unsubscribed', day),
        bounced: metric('bounced', day),
        complained: metric('complained', day),
      })),
      lists,
      providers: providerRows(providers),
      campaigns: campaigns.map((c) => ({
        id: c.id as string,
        name: c.name as string,
        status: c.status as string,
        startedAt: (c.started_at as Date | null) ?? null,
        trackOpens: Boolean(c.track_opens),
        trackClicks: Boolean(c.track_clicks),
        sent: n(c.sent),
        delivered: n(c.delivered),
        opened: n(c.opened),
        clicked: n(c.clicked),
        unsubscribed: n(c.unsubscribed),
        bounced: n(c.bounced),
        complained: n(c.complained),
      })),
    };
  }

  /** People joining (confirmed) and unsubscribing per day, for each list. */
  private async listGrowth(filter: OrgFilter, from: Date, to: Date): Promise<ListGrowthDto[]> {
    const lists = await this.prisma.$queryRaw<Array<{ id: string; name: string; subscribed: bigint }>>`
      SELECT l.id::text AS id, l.name,
        (SELECT count(*) FROM campaign_subscribers s WHERE s.list_id = l.id AND s.status = 'subscribed') AS subscribed
      FROM campaign_lists l WHERE ${orgSql(filter, 'l.organization_id')}
      ORDER BY l.name LIMIT ${MAX_LISTS}`;
    if (lists.length === 0) return [];
    const ids = lists.map((l) => l.id);
    const rows = await this.prisma.$queryRaw<Array<{ list_id: string; metric: string; day: string; count: bigint }>>`
      SELECT list_id::text AS list_id, 'joined' AS metric, to_char(consent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS count
      FROM campaign_subscribers WHERE list_id = ANY(${ids}::uuid[]) AND status <> 'pending' AND consent_at >= ${from} AND consent_at <= ${to}
      GROUP BY 1, 3
      UNION ALL
      SELECT list_id::text, 'unsubscribed', to_char(unsubscribed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*)
      FROM campaign_subscribers WHERE list_id = ANY(${ids}::uuid[]) AND unsubscribed_at >= ${from} AND unsubscribed_at <= ${to}
      GROUP BY 1, 3`;
    const keys = dayKeys(from, to);
    return lists.map((l) => {
      const of = (metric: string, day: string): number => n(rows.find((r) => r.list_id === l.id && r.metric === metric && r.day === day)?.count);
      const days = keys.map((day) => ({ day, joined: of('joined', day), unsubscribed: of('unsubscribed', day) }));
      return {
        listId: l.id,
        name: l.name,
        subscribed: n(l.subscribed),
        joined: days.reduce((sum, d) => sum + d.joined, 0),
        unsubscribed: days.reduce((sum, d) => sum + d.unsubscribed, 0),
        days,
      };
    });
  }

  // --- one person ------------------------------------------------------------------------

  private async subscriber(actor: Actor, id: string) {
    const row = await this.prisma.campaignSubscriber.findFirst({ where: scoped(actor, { id }), include: { list: { select: { name: true } } } });
    if (!row) throw notFound('The subscriber');
    return row;
  }

  async profile(actor: Actor, id: string, now = new Date()): Promise<ProfileDto> {
    const row = await this.subscriber(actor, id);
    const [memberships, suppression, [totals]] = await Promise.all([
      this.prisma.campaignSubscriber.findMany({
        where: { organizationId: row.organizationId, email: row.email },
        include: { list: { select: { name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId: row.organizationId, email: row.email } } }),
      this.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT
          (SELECT count(*) FROM campaign_messages m WHERE m.organization_id = ${row.organizationId}::uuid AND m.email = ${row.email} AND m.status = 'sent') AS campaigns,
          (SELECT count(*) FROM campaign_messages m WHERE m.organization_id = ${row.organizationId}::uuid AND m.email = ${row.email} AND m.open_count > 0) AS opened,
          (SELECT count(*) FROM campaign_messages m WHERE m.organization_id = ${row.organizationId}::uuid AND m.email = ${row.email} AND m.click_count > 0) AS clicked,
          (SELECT count(*) FROM campaign_workflow_messages q WHERE q.organization_id = ${row.organizationId}::uuid AND q.email = ${row.email} AND q.status = 'sent') AS workflow_messages`,
    ]);
    const segments = await this.prisma.campaignSegment.findMany({
      where: { listId: { in: memberships.map((m) => m.listId) } },
      orderBy: { name: 'asc' },
      take: MAX_SEGMENTS,
    });
    let matched: string[] = [];
    if (segments.length > 0) {
      const checks = segments.map((seg) => {
        const member = memberships.find((m) => m.listId === seg.listId);
        return Prisma.sql`SELECT ${seg.id}::text AS id WHERE EXISTS (
          SELECT 1 FROM campaign_subscribers s WHERE s.id = ${member?.id ?? row.id}::uuid AND ${eligibleWhere(seg.listId, false, storedRule(seg.match, seg.conditions), now)})`;
      });
      const found = await this.prisma.$queryRaw<Array<{ id: string }>>`${Prisma.join(checks, ' UNION ALL ')}`;
      matched = found.map((f) => f.id);
    }
    const listName = new Map(memberships.map((m) => [m.listId, m.list.name]));
    const t = totals ?? {};
    return {
      subscriberId: row.id,
      organizationId: row.organizationId,
      email: row.email,
      name: row.name,
      consent: {
        listName: row.list.name,
        source: row.consentSource,
        at: row.consentAt,
        by: row.consentBy,
        ip: row.consentIp,
        note: row.consentNote,
        confirmedAt: row.confirmedAt,
      },
      lists: memberships.map((m) => ({
        subscriberId: m.id,
        listId: m.listId,
        listName: m.list.name,
        status: m.status,
        joinedAt: m.consentAt,
        unsubscribedAt: m.unsubscribedAt,
      })),
      suppression: suppression ? { reason: suppression.reason, detail: suppression.detail, at: suppression.createdAt } : null,
      segments: segments
        .filter((s) => matched.includes(s.id))
        .map((s) => ({ id: s.id, name: s.name, listId: s.listId, listName: listName.get(s.listId) ?? '' })),
      totals: { campaigns: n(t.campaigns), opened: n(t.opened), clicked: n(t.clicked), workflowMessages: n(t.workflow_messages) },
    };
  }

  /** Everything campaigns and workflows sent this address in the organisation, and what happened, newest first. */
  async profileActivity(actor: Actor, id: string, query: ListQueryDto): Promise<ProfileActivityPageDto> {
    const row = await this.subscriber(actor, id);
    const p = paging(query);
    const org = row.organizationId;
    const email = row.email;
    const campaignMsg = Prisma.sql`FROM campaign_messages m JOIN campaigns c ON c.id = m.campaign_id WHERE m.organization_id = ${org}::uuid AND m.email = ${email}`;
    // Workflow emails (sequences became workflows, with their history).
    const seqMsg = Prisma.sql`FROM campaign_workflow_messages q JOIN campaign_workflows sq ON sq.id = q.workflow_id JOIN campaign_workflow_steps st ON st.id = q.step_id
      WHERE q.organization_id = ${org}::uuid AND q.email = ${email}`;
    const seq = (column: string, type: string, detail = Prisma.sql`coalesce(st.config ->> 'subject', '')`): Prisma.Sql =>
      Prisma.sql`SELECT q.${Prisma.raw(column)} AS at, ${type} AS type, 'workflow' AS source, sq.id::text AS source_id, sq.name AS source_name, ${detail} AS detail, false AS machine
        ${seqMsg} AND q.${Prisma.raw(column)} IS NOT NULL`;
    const camp = (column: string, type: string, detail = Prisma.sql`''`): Prisma.Sql =>
      Prisma.sql`SELECT m.${Prisma.raw(column)} AS at, ${type} AS type, 'campaign' AS source, c.id::text AS source_id, c.name AS source_name, ${detail} AS detail, false AS machine
        ${campaignMsg} AND m.${Prisma.raw(column)} IS NOT NULL`;
    const union = Prisma.join(
      [
        camp('sent_at', 'sent'),
        camp('delivered_at', 'delivered'),
        camp('bounced_at', 'bounced', Prisma.sql`coalesce(m.bounce_type, 'soft')`),
        camp('unsubscribed_at', 'unsubscribed'),
        camp('complained_at', 'complained'),
        Prisma.sql`SELECT coalesce(m.claimed_at, m.created_at) AS at, 'failed' AS type, 'campaign' AS source, c.id::text, c.name, m.detail, false
          ${campaignMsg} AND m.status = 'failed'`,
        Prisma.sql`SELECT e.at, CASE e.type WHEN 'open' THEN 'opened' WHEN 'click' THEN 'clicked' ELSE 'web_view' END, 'campaign', c.id::text, c.name, coalesce(l.url, ''), e.machine
          FROM campaign_events e JOIN campaign_messages m ON m.id = e.message_id JOIN campaigns c ON c.id = e.campaign_id
          LEFT JOIN campaign_links l ON l.campaign_id = e.campaign_id AND l.idx = e.link_idx
          WHERE m.organization_id = ${org}::uuid AND m.email = ${email}`,
        // Older than the kept detail: the first open and first click are still known.
        Prisma.sql`SELECT m.opened_at, 'opened', 'campaign', c.id::text, c.name, '', false
          ${campaignMsg} AND m.opened_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campaign_events e WHERE e.message_id = m.id AND e.type = 'open')`,
        Prisma.sql`SELECT m.clicked_at, 'clicked', 'campaign', c.id::text, c.name, '', false
          ${campaignMsg} AND m.clicked_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campaign_events e WHERE e.message_id = m.id AND e.type = 'click')`,
        seq('sent_at', 'sent'),
        seq('delivered_at', 'delivered'),
        seq('opened_at', 'opened'),
        seq('clicked_at', 'clicked'),
        seq('bounced_at', 'bounced', Prisma.sql`coalesce(q.bounce_type, 'soft')`),
        seq('unsubscribed_at', 'unsubscribed'),
        seq('complained_at', 'complained'),
      ],
      ' UNION ALL ',
    );
    const [items, [count]] = await Promise.all([
      this.prisma.$queryRaw<Array<{ at: Date; type: string; source: string; source_id: string; source_name: string; detail: string; machine: boolean }>>`
        SELECT * FROM (${union}) x ORDER BY at DESC, type LIMIT ${p.take} OFFSET ${p.skip}`,
      this.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM (${union}) x`,
    ]);
    return pageOf(
      items.map((i) => ({ at: i.at, type: i.type, source: i.source, sourceId: i.source_id, sourceName: i.source_name, detail: i.detail ?? '', machine: Boolean(i.machine) })),
      n(count?.n),
      p,
    );
  }
}
