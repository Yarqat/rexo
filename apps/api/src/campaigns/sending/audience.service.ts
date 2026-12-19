import { Injectable } from '@nestjs/common';
import { type Campaign, Prisma } from '@prisma/client';
import { validationFailed } from '../../common/errors';
import { PrismaService } from '../../infra/prisma.service';
import { isLocalDateTime, isTimeZone, personalSendAt, type QuietHours } from '../lib/schedule';
import { eligibleWhere, ruleSql, type SegmentRule, storedRule } from '../lib/segments';
import type { AudienceSummaryDto, AudienceTargetDto, AudienceTargetViewDto } from './sending.dto';

type Db = PrismaService | Prisma.TransactionClient;

export interface Target {
  listId: string;
  segmentId: string | null;
}

interface RuleTarget {
  listId: string;
  /** undefined: everyone on the list; null: a segment that cannot be read. */
  rule: SegmentRule | null | undefined;
}

export interface AudienceCount extends AudienceSummaryDto {
  /** Who would get it: matched minus excluded minus capped. */
  total: number;
}

type AudienceCampaign = Pick<
  Campaign,
  'id' | 'organizationId' | 'listId' | 'segmentId' | 'skipRisky' | 'frequencyCapHours' | 'resendOfId' | 'localDelivery' | 'sendAtLocal' | 'timeZone'
>;

const HOUR_MS = 3_600_000;
/** Zones per UPDATE when placing each person's delivery time (two parameters each). */
const ZONE_CHUNK = 1000;

/**
 * Who a campaign goes to. Its own list (or segment) plus any more lists or
 * segments, each person once (the first list they are on decides which
 * subscription their unsubscribe link ends); minus everyone on an excluded
 * list or segment, whatever their status there; minus people who got
 * another campaign of the organisation within the frequency cap. The usual
 * rules still hold for every list: only subscribed people, never suppressed
 * addresses or addresses checked as bad (or risky ones when asked).
 *
 * A resend goes to the people its original campaign reached who show no
 * open or click, and who can still receive campaigns.
 *
 * Everything is SQL, so counting and fixing the recipients never loads a
 * list into memory.
 */
@Injectable()
export class CampaignAudienceService {
  constructor(private readonly prisma: PrismaService) {}

  // --- targets -------------------------------------------------------------------------

  /** Checks targets against the organisation; returns them cleaned (no repeats). */
  async check(organizationId: string, field: 'includeTargets' | 'excludeTargets', input: AudienceTargetDto[] | undefined): Promise<Target[] | undefined> {
    if (input === undefined) return undefined;
    const out: Target[] = [];
    for (const t of input) {
      const target = { listId: t.listId, segmentId: t.segmentId ?? null };
      if (out.some((o) => o.listId === target.listId && o.segmentId === target.segmentId)) continue;
      out.push(target);
    }
    const lists = await this.prisma.campaignList.findMany({ where: { id: { in: out.map((t) => t.listId) }, organizationId }, select: { id: true } });
    const segmentIds = out.map((t) => t.segmentId).filter((s): s is string => Boolean(s));
    const segments = segmentIds.length ? await this.prisma.campaignSegment.findMany({ where: { id: { in: segmentIds }, organizationId }, select: { id: true, listId: true } }) : [];
    for (const t of out) {
      if (!lists.some((l) => l.id === t.listId)) throw validationFailed({ [field]: 'Choose lists of the campaign’s organisation.' });
      if (t.segmentId && !segments.some((s) => s.id === t.segmentId && s.listId === t.listId)) {
        throw validationFailed({ [field]: 'Each segment must belong to the list it is chosen with.' });
      }
    }
    return out;
  }

  /** Replaces the stored targets of the modes given. */
  async save(db: Db, campaign: Pick<Campaign, 'id' | 'organizationId'>, include: Target[] | undefined, exclude: Target[] | undefined): Promise<void> {
    for (const [mode, targets] of [['include', include], ['exclude', exclude]] as const) {
      if (targets === undefined) continue;
      await db.campaignAudience.deleteMany({ where: { campaignId: campaign.id, mode } });
      if (targets.length > 0) {
        await db.campaignAudience.createMany({
          data: targets.map((t, position) => ({ campaignId: campaign.id, organizationId: campaign.organizationId, mode, listId: t.listId, segmentId: t.segmentId, position })),
        });
      }
    }
  }

  async views(campaignId: string): Promise<{ include: AudienceTargetViewDto[]; exclude: AudienceTargetViewDto[] }> {
    const rows = await this.prisma.campaignAudience.findMany({
      where: { campaignId },
      orderBy: { position: 'asc' },
      include: { list: { select: { name: true } }, segment: { select: { name: true } } },
    });
    const view = (mode: string): AudienceTargetViewDto[] =>
      rows.filter((r) => r.mode === mode).map((r) => ({ listId: r.listId, listName: r.list.name, segmentId: r.segmentId, segmentName: r.segment?.name ?? null }));
    return { include: view('include'), exclude: view('exclude') };
  }

  private async ruleTargets(db: Db, campaign: AudienceCampaign): Promise<{ include: RuleTarget[]; exclude: RuleTarget[] }> {
    const rows = await db.campaignAudience.findMany({ where: { campaignId: campaign.id }, orderBy: { position: 'asc' }, include: { segment: true } });
    const own = campaign.segmentId ? await db.campaignSegment.findUnique({ where: { id: campaign.segmentId } }) : null;
    const ruleOf = (segmentId: string | null, segment: { match: string; conditions: Prisma.JsonValue } | null): SegmentRule | null | undefined =>
      segmentId ? (segment ? storedRule(segment.match, segment.conditions) : null) : undefined;
    return {
      include: [
        { listId: campaign.listId, rule: ruleOf(campaign.segmentId, own) },
        ...rows.filter((r) => r.mode === 'include').map((r) => ({ listId: r.listId, rule: ruleOf(r.segmentId, r.segment) })),
      ],
      exclude: rows.filter((r) => r.mode === 'exclude').map((r) => ({ listId: r.listId, rule: ruleOf(r.segmentId, r.segment) })),
    };
  }

  // --- SQL pieces ------------------------------------------------------------------------

  /** Subscriber rows that may receive the campaign: organization_id, id, email, time_zone. */
  private includeSelects(campaign: AudienceCampaign, include: RuleTarget[], now: Date): Prisma.Sql[] {
    if (campaign.resendOfId) {
      return [
        Prisma.sql`SELECT s.organization_id, s.id, s.email, s.time_zone
          FROM campaign_messages pm JOIN campaign_subscribers s ON s.id = pm.subscriber_id
          WHERE pm.campaign_id = ${campaign.resendOfId}::uuid AND pm.status = 'sent'
            -- Engaged means a likely-human open or click. Opens and clicks that looked automatic
            -- (Apple Mail Privacy Protection, scanners) do not take a person out of the resend.
            -- Once the events have been pruned, the per-message times are all that is left.
            AND NOT EXISTS (SELECT 1 FROM campaign_events e
              WHERE e.message_id = pm.id AND e.type IN ('open', 'click') AND e.machine = false)
            AND (EXISTS (SELECT 1 FROM campaign_events e WHERE e.message_id = pm.id AND e.type IN ('open', 'click'))
              OR (pm.opened_at IS NULL AND pm.clicked_at IS NULL))
            AND pm.delivery <> 'bounced' AND pm.complained_at IS NULL AND pm.unsubscribed_at IS NULL
            AND s.status = 'subscribed'
            AND (s.verification IS NULL OR s.verification <> 'bad')
            AND (${campaign.skipRisky} = false OR s.verification IS NULL OR s.verification <> 'risky')
            AND NOT EXISTS (SELECT 1 FROM campaign_suppressions x WHERE x.organization_id = s.organization_id AND x.email = s.email)`,
      ];
    }
    return include.map(
      (t) => Prisma.sql`SELECT s.organization_id, s.id, s.email, s.time_zone FROM campaign_subscribers s WHERE ${eligibleWhere(t.listId, campaign.skipRisky, t.rule, now)}`,
    );
  }

  /** True when the address is on an excluded list (any status) and matches the segment, if one is given. */
  private excludedSql(email: Prisma.Sql, exclude: RuleTarget[], now: Date): Prisma.Sql {
    if (exclude.length === 0) return Prisma.sql`FALSE`;
    // A segment that cannot be read excludes the whole list: the careful choice.
    const parts = exclude.map((t) => Prisma.sql`(s.list_id = ${t.listId}::uuid AND ${t.rule ? ruleSql(t.rule, now) : Prisma.sql`TRUE`})`);
    return Prisma.sql`EXISTS (SELECT 1 FROM campaign_subscribers s WHERE s.email = ${email} AND (${Prisma.join(parts, ' OR ')}))`;
  }

  /**
   * True when the address got another campaign, or any workflow email, of
   * the organisation within the cap (a resend's own original does not
   * count). Both look-ups use the (organization_id, email, sent_at) indexes.
   */
  private cappedSql(email: Prisma.Sql, campaign: AudienceCampaign, now: Date): Prisma.Sql {
    if (campaign.frequencyCapHours <= 0) return Prisma.sql`FALSE`;
    const since = new Date(now.getTime() - campaign.frequencyCapHours * HOUR_MS);
    return Prisma.sql`(EXISTS (SELECT 1 FROM campaign_messages x
      WHERE x.organization_id = ${campaign.organizationId}::uuid AND x.email = ${email} AND x.status = 'sent' AND x.sent_at > ${since}
        AND x.campaign_id <> ${campaign.id}::uuid AND x.campaign_id IS DISTINCT FROM ${campaign.resendOfId}::uuid)
      OR EXISTS (SELECT 1 FROM campaign_workflow_messages w
      WHERE w.organization_id = ${campaign.organizationId}::uuid AND w.email = ${email} AND w.status = 'sent' AND w.sent_at > ${since}))`;
  }

  private deduped(selects: Prisma.Sql[]): Prisma.Sql {
    return Prisma.sql`SELECT DISTINCT ON (u.email) u.email, u.time_zone FROM (${Prisma.join(selects, ' UNION ALL ')}) u ORDER BY u.email`;
  }

  // --- counting ---------------------------------------------------------------------------

  /** Who the campaign would go to if it started now. */
  async count(campaign: AudienceCampaign, now = new Date(), db: Db = this.prisma): Promise<AudienceCount> {
    const targets = await this.ruleTargets(db, campaign);
    const rows = await db.$queryRaw<Array<{ matched: number; excluded: number; capped: number }>>`
      SELECT count(*)::int AS matched,
        count(*) FILTER (WHERE t.excluded)::int AS excluded,
        count(*) FILTER (WHERE NOT t.excluded AND t.capped)::int AS capped
      FROM (
        SELECT i.email, ${this.excludedSql(Prisma.sql`i.email`, targets.exclude, now)} AS excluded, ${this.cappedSql(Prisma.sql`i.email`, campaign, now)} AS capped
        FROM (${this.deduped(this.includeSelects(campaign, targets.include, now))}) i
      ) t`;
    const r = rows[0] ?? { matched: 0, excluded: 0, capped: 0 };
    return { matched: r.matched, excluded: r.excluded, capped: r.capped, total: r.matched - r.excluded - r.capped };
  }

  /** How many recipients are in each time zone ("" for unknown), for the estimate. */
  async zoneCounts(campaign: AudienceCampaign, now = new Date()): Promise<Array<{ zone: string; count: number }>> {
    const targets = await this.ruleTargets(this.prisma, campaign);
    return this.prisma.$queryRaw<Array<{ zone: string; count: number }>>`
      SELECT i.time_zone AS zone, count(*)::int AS count
      FROM (${this.deduped(this.includeSelects(campaign, targets.include, now))}) i
      WHERE NOT ${this.excludedSql(Prisma.sql`i.email`, targets.exclude, now)} AND NOT ${this.cappedSql(Prisma.sql`i.email`, campaign, now)}
      GROUP BY i.time_zone`;
  }

  // --- fixing the recipients ------------------------------------------------------------------

  /**
   * Called in the start transaction: one queued message per recipient (the
   * unique (campaign, email) key keeps each person to one), then the
   * exclusions and the frequency cap, then each person's delivery time when
   * delivering in their own time zone. Returns who was left out, also kept
   * on the campaign for its report.
   */
  async snapshot(tx: Prisma.TransactionClient, campaign: AudienceCampaign, now: Date, quiet: Pick<QuietHours, 'start' | 'end'> | null = null): Promise<AudienceCount> {
    const targets = await this.ruleTargets(tx, campaign);
    for (const select of this.includeSelects(campaign, targets.include, now)) {
      await tx.$executeRaw`
        INSERT INTO campaign_messages (campaign_id, organization_id, subscriber_id, email, provider)
        SELECT ${campaign.id}::uuid, r.organization_id, r.id, r.email, 'other' FROM (${select}) r
        ON CONFLICT (campaign_id, email) DO NOTHING`;
    }
    const matched = await tx.campaignMessage.count({ where: { campaignId: campaign.id } });
    const excluded = await tx.$executeRaw`
      DELETE FROM campaign_messages m WHERE m.campaign_id = ${campaign.id}::uuid AND ${this.excludedSql(Prisma.sql`m.email`, targets.exclude, now)}`;
    const capped = await tx.$executeRaw`
      DELETE FROM campaign_messages m WHERE m.campaign_id = ${campaign.id}::uuid AND ${this.cappedSql(Prisma.sql`m.email`, campaign, now)}`;
    if (campaign.localDelivery && isLocalDateTime(campaign.sendAtLocal)) {
      await this.placeLocal(tx, campaign, quiet);
    }
    return { matched, excluded, capped, total: matched - excluded - capped };
  }

  /**
   * Delivery in each person's time zone: each message's send_after is the
   * chosen wall-clock time in the person's zone, moved to the end of the
   * organisation's quiet hours there when it falls inside them
   * (personalSendAt in lib/schedule.ts, the same rule the estimate uses).
   * Worked out once per distinct zone, so a big list costs a handful of
   * updates; a zone this server does not know gets the campaign's zone.
   */
  private async placeLocal(tx: Prisma.TransactionClient, campaign: AudienceCampaign, quiet: Pick<QuietHours, 'start' | 'end'> | null): Promise<void> {
    const fallback = isTimeZone(campaign.timeZone) ? campaign.timeZone : 'UTC';
    const zones = await tx.$queryRaw<Array<{ zone: string }>>`
      SELECT DISTINCT s.time_zone AS zone FROM campaign_messages m JOIN campaign_subscribers s ON s.id = m.subscriber_id
      WHERE m.campaign_id = ${campaign.id}::uuid`;
    const placed = zones.map((z) => ({ zone: z.zone, at: personalSendAt(campaign.sendAtLocal, isTimeZone(z.zone) ? z.zone : fallback, quiet) }));
    for (let i = 0; i < placed.length; i += ZONE_CHUNK) {
      const values = placed.slice(i, i + ZONE_CHUNK).map((p) => Prisma.sql`(${p.zone}, ${p.at}::timestamptz)`);
      await tx.$executeRaw`
        UPDATE campaign_messages m SET send_after = v.at
        FROM campaign_subscribers s, (VALUES ${Prisma.join(values)}) AS v(zone, at)
        WHERE m.campaign_id = ${campaign.id}::uuid AND s.id = m.subscriber_id AND s.time_zone = v.zone`;
    }
    await tx.$executeRaw`
      UPDATE campaign_messages SET send_after = ${personalSendAt(campaign.sendAtLocal, fallback, quiet)}::timestamptz
      WHERE campaign_id = ${campaign.id}::uuid AND send_after IS NULL`;
  }
}
