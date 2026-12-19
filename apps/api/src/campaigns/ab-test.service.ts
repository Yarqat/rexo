import { Injectable } from '@nestjs/common';
import type { Campaign, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { conflict, validationFailed } from '../common/errors';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { AbReportDto, AbResultDto, AbTestDto, AbTestInputDto } from './ab-test.dto';
import {
  aheadMetric,
  cleanVariants,
  type DecidedBy,
  DEFAULT_CHOOSE_HOURS,
  DEFAULT_TEST_PERCENT,
  DEFAULT_WAIT_HOURS,
  pickWinner,
  storedVariants,
  testGroupSize,
  trackingProblem,
  type Variant,
  variantLetter,
  type VariantResult,
  type WinnerMetric,
} from './lib/abtest';

type Db = PrismaService | Prisma.TransactionClient;

/** The campaign columns a test's settings are stored in. */
export interface AbColumns {
  abEnabled: boolean;
  abVariants: Prisma.InputJsonValue;
  abPhase: string;
  abTestPercent?: number;
  abWaitHours?: number;
  abWinnerBy?: string;
  abChooseHours?: number | null;
  subject?: string;
}

/** What the engine should do with a campaign's tick. */
export type AbStep = { proceed: true } | { proceed: false; next: number | null; waiting: string };

interface GroupRow {
  variant: number | null;
  in_test_group: boolean;
  recipients: bigint;
  sent: bigint;
  delivered: bigint;
  bounced: bigint;
  opened: bigint;
  clicked: bigint;
  /** People who clicked, leaving out those whose only clicks looked automatic (link scanners). */
  human_clicked: bigint;
  unsubscribed: bigint;
  complained: bigint;
  held: bigint;
}

const HOUR_MS = 3_600_000;

function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Subject-line tests. At the start a random test group (or, for an even
 * split, everyone) gets the variants and the rest are held back. Once the
 * test group is sent and the wait is over, the winner is picked (or an
 * administrator chooses) and the held messages are released with it. Every
 * step is a conditional update on the campaign row, so a step that runs
 * twice, or after a restart, does nothing the second time; the messages
 * themselves still move queued -> sending -> sent exactly once.
 */
@Injectable()
export class AbTestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  // --- settings ------------------------------------------------------------------

  /** The columns to store for a test, or to turn testing off (null). */
  settings(input: AbTestInputDto | null, effective: { trackClicks: boolean; trackOpens: boolean }): AbColumns {
    if (input === null) return { abEnabled: false, abVariants: [], abPhase: '' };
    const variants = cleanVariants(input.variants);
    if (!variants.ok) throw validationFailed({ abTest: variants.message });
    const problem = trackingProblem(input.winnerBy, effective.trackClicks, effective.trackOpens);
    if (problem) throw validationFailed({ abTest: problem });
    return {
      abEnabled: true,
      abVariants: variants.value as unknown as Prisma.InputJsonValue,
      abTestPercent: input.testPercent ?? DEFAULT_TEST_PERCENT,
      abWaitHours: input.waitHours ?? DEFAULT_WAIT_HOURS,
      abWinnerBy: input.winnerBy,
      // Only used by "I'll choose"; kept for the others so switching back keeps it.
      abChooseHours: input.chooseHours === undefined ? DEFAULT_CHOOSE_HOURS : input.chooseHours,
      abPhase: '',
      // Subject A is the campaign's own subject, for lists, previews and tests.
      subject: variants.value[0]?.subject ?? '',
    };
  }

  dto(row: Campaign): AbTestDto | null {
    if (!row.abEnabled) return null;
    return {
      variants: storedVariants(row.abVariants),
      testPercent: row.abTestPercent,
      waitHours: row.abWaitHours,
      winnerBy: row.abWinnerBy,
      phase: row.abPhase,
      chooseHours: row.abChooseHours,
      decideAt: row.abDecideAt,
      winner: row.abWinner,
      winnerReason: row.abWinnerReason,
      decidedAt: row.abDecidedAt,
      decidedBy: row.abDecidedBy,
    };
  }

  /** Problems that stop a test from being sent, in plain words. */
  problems(row: Campaign): string[] {
    if (!row.abEnabled) return [];
    const out: string[] = [];
    const variants = cleanVariants(storedVariants(row.abVariants));
    if (!variants.ok) out.push(variants.message);
    const tracking = trackingProblem(row.abWinnerBy, row.trackClicks, row.trackOpens);
    if (tracking) out.push(tracking);
    return out;
  }

  /** The subject and sender name one message is sent with. */
  contentOf(row: Campaign, variants: Variant[], variant: number | null): { subject: string; fromName: string } {
    const v = variant === null ? undefined : variants[variant];
    if (!row.abEnabled || !v) return { subject: row.subject, fromName: row.fromName };
    return { subject: v.subject, fromName: v.fromName || row.fromName };
  }

  // --- sending -------------------------------------------------------------------

  /**
   * Called inside the start transaction once every recipient has a queued
   * message: puts a random test group on the variants (evenly) and holds
   * the rest back for the winner.
   */
  async split(tx: Prisma.TransactionClient, campaign: Campaign, total: number): Promise<void> {
    if (!campaign.abEnabled) return;
    const variants = storedVariants(campaign.abVariants).length;
    if (variants < 2) return;
    const size = testGroupSize(total, campaign.abTestPercent, variants, campaign.abWinnerBy);
    await tx.$executeRaw`
      WITH ranked AS (
        SELECT id, row_number() OVER (ORDER BY random()) - 1 AS rn FROM campaign_messages WHERE campaign_id = ${campaign.id}::uuid
      )
      UPDATE campaign_messages m SET
        variant = CASE WHEN r.rn < ${size} THEN (r.rn % ${variants})::int ELSE NULL END,
        in_test_group = r.rn < ${size},
        status = CASE WHEN r.rn < ${size} THEN 'queued' ELSE 'held' END
      FROM ranked r WHERE m.id = r.id`;
    await tx.campaign.update({
      where: { id: campaign.id },
      data: { abPhase: campaign.abWinnerBy === 'split' ? 'split' : 'testing', abWinner: null, abWinnerReason: '', abDecideAt: null, abDecidedAt: null },
    });
  }

  /**
   * Runs at the start of each tick of a sending campaign. While the test
   * group still has messages to send, sending carries on; then the wait
   * starts; once it is over the winner is picked and the rest are released.
   */
  async step(campaign: Campaign, now: Date): Promise<AbStep> {
    if (!campaign.abEnabled || (campaign.abPhase !== 'testing' && campaign.abPhase !== 'waiting')) return { proceed: true };
    let row = campaign;
    if (row.abPhase === 'testing') {
      const open = await this.prisma.campaignMessage.count({ where: { campaignId: row.id, status: { in: ['queued', 'sending'] } } });
      if (open > 0) return { proceed: true };
      // "I'll choose" with a deadline: the subject that is ahead goes out then, unless someone chooses first.
      const hours = row.abWinnerBy === 'manual' ? row.abChooseHours : row.abWaitHours;
      const decideAt = hours ? new Date(now.getTime() + hours * HOUR_MS) : null;
      await this.prisma.campaign.updateMany({ where: { id: row.id, abPhase: 'testing' }, data: { abPhase: 'waiting', abDecideAt: decideAt } });
      row = await this.prisma.campaign.findUniqueOrThrow({ where: { id: row.id } });
      if (row.abPhase !== 'waiting') return { proceed: true };
    }
    if (row.abWinnerBy === 'manual') {
      if (!row.abDecideAt) {
        return { proceed: false, next: null, waiting: 'The test group has been sent. Choose the winning subject in the report below; the rest of the list gets it then.' };
      }
      if (now.getTime() < row.abDecideAt.getTime()) {
        return {
          proceed: false,
          next: row.abDecideAt.getTime() - now.getTime() + 1_000,
          waiting: `The test group has been sent. Choose the winning subject in the report below by ${formatUtc(row.abDecideAt)}; if nobody has chosen by then, Rexo sends the subject that is ahead.`,
        };
      }
      await this.decideAtDeadline(row, now);
      return { proceed: true };
    }
    const decideAt = row.abDecideAt ?? now;
    if (now.getTime() < decideAt.getTime()) {
      return {
        proceed: false,
        next: decideAt.getTime() - now.getTime() + 1_000,
        waiting: `Testing subject lines: the winner is picked at ${formatUtc(decideAt)} and then sent to the rest of the list.`,
      };
    }
    await this.decideAutomatically(row, now);
    return { proceed: true };
  }

  /** Test-group results per variant, for picking a winner. */
  private byVariant(groups: GroupRow[], campaign: Campaign, metric: WinnerMetric, humanClicks = false): VariantResult[] {
    const count = storedVariants(campaign.abVariants).length;
    return Array.from({ length: count }, (_v, index) => {
      const g = groups.find((x) => x.in_test_group && x.variant === index);
      const engaged = metric === 'clicks' ? (humanClicks ? g?.human_clicked : g?.clicked) : metric === 'opens' ? g?.opened : 0;
      return {
        index,
        sent: Number(g?.sent ?? 0),
        engaged: Number(engaged ?? 0),
        bounced: Number(g?.bounced ?? 0),
        complained: Number(g?.complained ?? 0),
      };
    });
  }

  /**
   * The subject an "I'll choose" test sends when nobody chose in time: the
   * most likely-human clicks when clicks are counted, else the most opens
   * when they are estimated, else the fewest bounces and spam reports; on a
   * tie, the earliest subject (the same rules as an automatic winner).
   */
  private ahead(groups: GroupRow[], campaign: Campaign): { winner: number; reason: string } {
    const metric = aheadMetric(campaign.trackClicks, campaign.trackOpens);
    return pickWinner(this.byVariant(groups, campaign, metric, true), metric, { humanClicks: true });
  }

  private async decideAutomatically(campaign: Campaign, now: Date): Promise<void> {
    const metric = campaign.abWinnerBy === 'opens' ? 'opens' : 'clicks';
    const groups = await this.groups(this.prisma, campaign.id);
    const { winner, reason } = pickWinner(this.byVariant(groups, campaign, metric), metric);
    const decided = await this.release(campaign, winner, reason, now, 'automatic');
    if (decided) {
      await this.events.emitQuietly(
        'campaign.ab_winner',
        { id: campaign.id, name: campaign.name, winner: variantLetter(winner), automatic: true },
        { organizationId: campaign.organizationId },
      );
    }
  }

  /** Nobody chose before the deadline: the subject that is ahead goes to the rest of the list. */
  private async decideAtDeadline(campaign: Campaign, now: Date): Promise<void> {
    const { winner, reason } = this.ahead(await this.groups(this.prisma, campaign.id), campaign);
    const why = `Nobody chose a subject before the deadline, so Rexo sent the one that was ahead. ${reason}`;
    const decided = await this.release(campaign, winner, why, now, 'deadline');
    if (decided) {
      await this.events.emitQuietly(
        'campaign.ab_winner',
        { id: campaign.id, name: campaign.name, winner: variantLetter(winner), automatic: true, deadline: true },
        { organizationId: campaign.organizationId },
      );
    }
  }

  /**
   * Records the winner and releases the held messages with it, in one
   * transaction, once. People who unsubscribed, were suppressed or were
   * checked as bad during the wait are left out.
   */
  private async release(
    campaign: Campaign,
    winner: number,
    reason: string,
    now: Date,
    decidedBy: DecidedBy,
    extra?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.campaign.updateMany({
        where: { id: campaign.id, abEnabled: true, abPhase: 'waiting' },
        data: { abPhase: 'winner', abWinner: winner, abWinnerReason: reason, abDecidedAt: now, abDecidedBy: decidedBy, waitingReason: '' },
      });
      if (claimed.count === 0) return false;
      await tx.$executeRaw`
        UPDATE campaign_messages m SET
          variant = ${winner},
          status = CASE
            WHEN s.status = 'subscribed'
              AND (s.verification IS NULL OR s.verification <> 'bad')
              AND (${campaign.skipRisky} = false OR s.verification IS NULL OR s.verification <> 'risky')
              AND NOT EXISTS (SELECT 1 FROM campaign_suppressions x WHERE x.organization_id = m.organization_id AND x.email = m.email)
            THEN 'queued' ELSE 'skipped' END,
          detail = CASE
            WHEN s.status = 'subscribed'
              AND (s.verification IS NULL OR s.verification <> 'bad')
              AND (${campaign.skipRisky} = false OR s.verification IS NULL OR s.verification <> 'risky')
              AND NOT EXISTS (SELECT 1 FROM campaign_suppressions x WHERE x.organization_id = m.organization_id AND x.email = m.email)
            THEN m.detail ELSE 'Left out: the address unsubscribed, bounced, was suppressed or failed an address check while the subject test ran.' END
        FROM campaign_subscribers s
        WHERE m.campaign_id = ${campaign.id}::uuid AND m.status = 'held' AND s.id = m.subscriber_id`;
      await tx.campaignMessage.updateMany({
        where: { campaignId: campaign.id, status: 'held' },
        data: { status: 'skipped', variant: winner, detail: 'Left out: the person was removed from the list while the subject test ran.' },
      });
      if (extra) await extra(tx);
      return true;
    });
  }

  /**
   * Resumes a paused campaign. Pausing holds an "I'll choose" deadline: it
   * moves on by the time the campaign was paused, so a pause never makes Rexo
   * choose for you sooner. A pause that started after the deadline had
   * passed does not move it. Returns 1 when resumed, 0 when not paused.
   */
  async resume(campaignId: string, now: Date): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE campaigns SET status = 'sending', paused_reason = '', paused_at = NULL, updated_at = ${now},
        ab_decide_at = CASE
          WHEN ab_enabled AND ab_winner_by = 'manual' AND ab_phase = 'waiting' AND ab_decide_at IS NOT NULL
            AND paused_at IS NOT NULL AND paused_at < ab_decide_at AND paused_at < ${now}
          THEN ab_decide_at + (${now}::timestamptz - paused_at)
          ELSE ab_decide_at END
      WHERE id = ${campaignId}::uuid AND status = 'paused'`;
  }

  /** An administrator picks the winner of an "I'll choose" test. */
  async choose(actor: Actor, campaign: Campaign, variant: number, ctx: RequestContext): Promise<boolean> {
    if (!campaign.abEnabled || campaign.abWinnerBy !== 'manual') throw conflict('ab_not_manual', 'This campaign picks its winning subject by itself.');
    if (!['sending', 'paused'].includes(campaign.status) || campaign.abPhase !== 'waiting') {
      const message =
        campaign.abPhase === '' && ['draft', 'scheduled'].includes(campaign.status)
          ? 'The test group has not been sent yet. Choose once it has been sent.'
          : campaign.abPhase === 'testing'
            ? 'The test group is still being sent. Choose once it has been sent.'
            : 'A winner can no longer be chosen for this campaign.';
      throw conflict('ab_not_waiting', message);
    }
    const variants = storedVariants(campaign.abVariants);
    if (variant >= variants.length) throw validationFailed({ variant: `Choose one of subjects A to ${variantLetter(variants.length - 1)}.` });
    const letter = variantLetter(variant);
    const released = await this.release(campaign, variant, `Chosen by ${actor.email}.`, new Date(), 'admin', async (tx) => {
      await this.audit.record(
        { action: 'campaigns.campaign.ab_winner', actor, targetType: 'campaign', targetId: campaign.id, target: campaign.name, organizationId: campaign.organizationId, details: { winner: letter } },
        ctx,
        tx,
      );
      await this.events.emit('campaign.ab_winner', { id: campaign.id, name: campaign.name, winner: letter, automatic: false }, { organizationId: campaign.organizationId }, tx);
    });
    if (!released) throw conflict('ab_not_waiting', 'A winner was already chosen for this campaign.');
    return campaign.status === 'sending';
  }

  // --- report --------------------------------------------------------------------

  private async groups(db: Db, campaignId: string): Promise<GroupRow[]> {
    return db.$queryRaw<GroupRow[]>`
      SELECT variant, in_test_group,
        count(*) AS recipients,
        count(*) FILTER (WHERE status = 'sent') AS sent,
        count(*) FILTER (WHERE delivery = 'delivered') AS delivered,
        count(*) FILTER (WHERE delivery = 'bounced') AS bounced,
        count(*) FILTER (WHERE open_count > 0) AS opened,
        count(*) FILTER (WHERE click_count > 0) AS clicked,
        -- Likely human: a click that did not look automatic, or clicks whose events were already pruned.
        count(*) FILTER (WHERE click_count > 0 AND (
          EXISTS (SELECT 1 FROM campaign_events e WHERE e.message_id = m.id AND e.type = 'click' AND NOT e.machine)
          OR NOT EXISTS (SELECT 1 FROM campaign_events e WHERE e.message_id = m.id AND e.type = 'click'))) AS human_clicked,
        count(*) FILTER (WHERE unsubscribed_at IS NOT NULL) AS unsubscribed,
        count(*) FILTER (WHERE complained_at IS NOT NULL) AS complained,
        count(*) FILTER (WHERE status = 'held') AS held
      FROM campaign_messages m WHERE campaign_id = ${campaignId}::uuid
      GROUP BY variant, in_test_group`;
  }

  async report(campaign: Campaign): Promise<AbReportDto | null> {
    if (!campaign.abEnabled) return null;
    const variants = storedVariants(campaign.abVariants);
    const groups = await this.groups(this.prisma, campaign.id);
    const result = (rows: GroupRow[]): AbResultDto => {
      const sum = (key: keyof GroupRow): number => rows.reduce((n, r) => n + Number(r[key] ?? 0), 0);
      return {
        recipients: sum('recipients'),
        sent: sum('sent'),
        delivered: sum('delivered'),
        bounced: sum('bounced'),
        opens: campaign.trackOpens ? sum('opened') : null,
        clicks: campaign.trackClicks ? sum('clicked') : null,
        unsubscribed: sum('unsubscribed'),
        complained: sum('complained'),
      };
    };
    const rest = groups.filter((g) => !g.in_test_group);
    const canChoose = campaign.abWinnerBy === 'manual' && campaign.abPhase === 'waiting' && ['sending', 'paused'].includes(campaign.status);
    return {
      winnerBy: campaign.abWinnerBy,
      phase: campaign.abPhase,
      testPercent: campaign.abTestPercent,
      waitHours: campaign.abWaitHours,
      chooseHours: campaign.abChooseHours,
      decideAt: campaign.abDecideAt,
      winner: campaign.abWinner,
      winnerReason: campaign.abWinnerReason,
      decidedAt: campaign.abDecidedAt,
      decidedBy: campaign.abDecidedBy,
      ahead: canChoose && campaign.abDecideAt ? this.ahead(groups, campaign).winner : null,
      variants: variants.map((v, index) => ({
        index,
        letter: variantLetter(index),
        subject: v.subject,
        fromName: v.fromName || campaign.fromName,
        winner: campaign.abWinner === index,
        ...result(groups.filter((g) => g.in_test_group && g.variant === index)),
      })),
      rest: campaign.abWinner !== null && rest.length > 0 ? result(rest) : null,
      waiting: rest.reduce((n, g) => n + Number(g.held), 0),
      canChoose,
    };
  }
}
