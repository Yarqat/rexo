import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  type CampaignList,
  type CampaignSegment,
  type CampaignSendingDomain,
  type CampaignSubscriber,
  type CampaignWorkflow,
  type CampaignWorkflowRun,
  type CampaignWorkflowStep,
  Prisma,
} from '@prisma/client';
import { randomHex } from '../common/crypto';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { JobsService } from '../jobs/jobs.service';
import { type MailboxProvider, PROVIDERS, providerOf } from './lib/addresses';
import { encodeWords, type OutgoingMessage } from './lib/mime';
import { nextUtcMidnight, PROVIDER_LABEL, PROVIDER_PER_MINUTE, trimDetail, utcDay } from './lib/pacing';
import { countProviderSent, paceCount, paceUsed, releaseDaily, reserveDaily } from './lib/quota';
import { escapeHtml, renderFor, trackableLinks } from './lib/render';
import { clock, describeLocal, quietUntil } from './lib/schedule';
import { eligibleWhere, ruleSql, storedRule } from './lib/segments';
import { SmtpConnection, SmtpError } from './lib/smtp';
import { uuidToHex } from './lib/tokens';
import { conditionsSql } from './lib/workflow-conditions';
import {
  cleanConfig,
  cleanTrigger,
  type ConditionConfig,
  describeStep,
  type EmailConfig,
  type Graph,
  pickPath,
  type StepConfigs,
  type StepType,
  subtreeOf,
  type WaitConfig,
  type WorkflowStep,
} from './lib/workflow-graph';
import { describeWindow, HEALTH_DAYS, nextWindowOpen, type SendingWindow, workflowPauseReason } from './lib/workflow-schedule';
import { clockMinutes, dateTriggerTarget, localDay, localMinutes, waitUntil } from './lib/workflow-time';
import { SENDING_SUSPENDED, sendingAllowed } from './engine.service';
import { CampaignMailer } from './mailer.service';
import { ProviderRouting } from './providers/routing.service';
import { slowdownsOf, todayCapOf } from './sending-domains.service';
import { CampaignsSupport } from './support.service';
import { WorkflowStepActions } from './workflows.actions';
import { WorkflowOutbox } from './workflows.outbox';

export const WORKFLOW_QUEUE = 'rexo:campaigns:workflows';

const BATCH = 100;
const LOCK_MS = 120_000;
/** A message claimed this long ago without an outcome was interrupted mid-send. */
const STUCK_MS = 10 * 60_000;
const SWEEP_MS = 30_000;
/** An active workflow gets a tick from the sweep when it has had none for this long. */
const IDLE_MS = 25_000;
/** Triggers read from a little before the last look, for rows committed late. */
const TRIGGER_OVERLAP_MS = 10 * 60_000;
/** Everyone in a workflow is checked for leavers and goals this often. */
const PEOPLE_CHECK_MS = 5 * 60_000;
/** Steps one person may pass in one go before the engine moves on to others. */
const MAX_HOPS = 50;
/** A goal step set to wait looks again this often (goals met in between are found sooner by the people check). */
const GOAL_RECHECK_MS = 60 * 60_000;

export const NOT_SURE_SENT = 'Sending was interrupted and it is not known whether this message left. It was not sent again, to avoid a duplicate.';

interface TickData {
  workflowId: string;
}

export type FullWorkflow = CampaignWorkflow & { list: CampaignList; sendingDomain: CampaignSendingDomain | null; segment: CampaignSegment | null };
type Db = PrismaService | Prisma.TransactionClient;
type Run = CampaignWorkflowRun;

export interface LoadedGraph extends Graph {
  byId: Map<string, WorkflowStep>;
  /** Goal steps with the steps at and below them (people there do not jump to the goal). */
  goals: Array<{ step: WorkflowStep; below: Set<string> }>;
}

class StaleRun extends Error {}

export function windowOf(wf: Pick<CampaignWorkflow, 'windowStart' | 'windowEnd' | 'windowDays' | 'timeZone'>): SendingWindow | null {
  if (wf.windowStart === null || wf.windowEnd === null) return null;
  return { start: wf.windowStart, end: wf.windowEnd, days: wf.windowDays, timeZone: wf.timeZone };
}

/** A stored step as the graph functions use it. */
export function stepOf(row: Pick<CampaignWorkflowStep, 'id' | 'type' | 'name' | 'config' | 'next'>): WorkflowStep {
  const type = row.type as StepType;
  const next = row.next && typeof row.next === 'object' && !Array.isArray(row.next) ? (row.next as Record<string, string | null>) : {};
  return { id: row.id, type, name: row.name, config: cleanConfig(type, row.config), next: { ...next } };
}

/** Steps that are not deleted. */
export async function liveStepRows(db: Db, workflowId: string): Promise<CampaignWorkflowStep[]> {
  return db.campaignWorkflowStep.findMany({ where: { workflowId, deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}

export function loadGraph(rootId: string | null, rows: CampaignWorkflowStep[]): LoadedGraph {
  const steps = rows.map(stepOf);
  const graph: Graph = { rootId, steps };
  const byId = new Map(steps.map((s) => [s.id, s]));
  const goals = steps.filter((s) => s.type === 'goal').map((step) => ({ step, below: subtreeOf(graph, step.id) }));
  return { ...graph, byId, goals };
}

/** The extra merge fields of a run: {{ event.name }} and {{ event.<property> }}. */
export function contextFields(context: Prisma.JsonValue): Record<string, string> {
  const ctx = context && typeof context === 'object' && !Array.isArray(context) ? (context as Record<string, unknown>) : {};
  const event = ctx.event && typeof ctx.event === 'object' ? (ctx.event as { name?: unknown; properties?: unknown }) : null;
  if (!event) return {};
  const out: Record<string, string> = { 'event.name': typeof event.name === 'string' ? event.name : '' };
  const props = event.properties && typeof event.properties === 'object' && !Array.isArray(event.properties) ? (event.properties as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[`event.${key}`] = String(value);
  }
  return out;
}

/** HTML with a hidden preheader at the start of the body. */
export function withPreheader(html: string, preheader: string): string {
  const text = preheader.trim();
  if (!text || !html.trim()) return html;
  const hidden = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:transparent" aria-hidden="true">${escapeHtml(text)}${'&#847;&zwnj;&nbsp;'.repeat(20)}</div>`;
  const body = /<body\b[^>]*>/i.exec(html);
  if (!body) return `${hidden}${html}`;
  const at = body.index + body[0].length;
  return `${html.slice(0, at)}${hidden}${html.slice(at)}`;
}

type Outcome =
  | { kind: 'wait'; until: Date | null }
  | { kind: 'move'; output: string; detail: string; at: Date; effects?: (tx: Prisma.TransactionClient) => Promise<string | void> }
  | { kind: 'finish'; reason: string; detail: string; at: Date; effects?: (tx: Prisma.TransactionClient) => Promise<string | void> }
  | { kind: 'jump'; to: string; detail: string; at: Date; outcome: string };

/**
 * The engine for workflows. Like the campaign engine it works in "ticks",
 * BullMQ jobs per workflow that each do one round of work, plus a sweep
 * every 30 seconds that wakes every active workflow. Nothing is held in
 * memory between ticks, so a restart loses nothing.
 *
 * One tick:
 * 1. Starts people the trigger found since the last look (one SQL
 *    statement reading only new rows), and every few minutes checks
 *    everyone for leavers and goals.
 * 2. Takes people who are due (indexed on workflow, status and due time)
 *    and walks each one through their steps. Every step visit is a row
 *    (unique per person, step, round and visit) written in the same
 *    transaction as the step's effects and the move to the next step, under
 *    a row lock on the person, so a step never happens twice, even when
 *    ticks overlap or the server stops half way.
 * 3. Sends queued email exactly like campaign messages: each is claimed
 *    queued -> sending by a conditional update, inside the sending domain's
 *    shared daily cap and per-provider pace (lib/quota.ts), and a message
 *    whose outcome is unknown is marked failed, never sent again. When a
 *    message is settled the person is due again and moves on.
 * Webhooks and team notifications go through the outbox (workflows.outbox.ts).
 */
@Injectable()
export class WorkflowEngine implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly events: EventsService,
    private readonly mailer: CampaignMailer,
    private readonly support: CampaignsSupport,
    private readonly actions: WorkflowStepActions,
    private readonly outbox: WorkflowOutbox,
    private readonly routing: ProviderRouting,
  ) {}

  onModuleInit(): void {
    this.jobs.process<TickData>(WORKFLOW_QUEUE, async (job) => {
      await this.tick(job.data.workflowId);
    }, { concurrency: 4 });
    if (this.support.config.campaigns.engineTimer) {
      this.timer = setInterval(() => {
        this.sweep().catch((err: unknown) => log('error', 'The workflow sweep failed.', { err }));
      }, SWEEP_MS);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async enqueue(workflowId: string, delayMs = 0): Promise<void> {
    await this.jobs.queue<TickData>(WORKFLOW_QUEUE).add(
      'tick',
      { workflowId },
      { jobId: `wf-${workflowId}-${Date.now()}-${randomHex(3)}`, delay: Math.max(0, Math.round(delayMs)), attempts: 3 },
    );
  }

  /** Closes out interrupted messages, runs the outbox, and wakes every active workflow that has not had a tick lately. */
  async sweep(now = new Date()): Promise<void> {
    if (!(await this.support.campaignsOn())) return;
    await this.recoverStuck(now);
    await this.outbox.enqueue();
    const idle = await this.prisma.campaignWorkflow.findMany({
      where: { status: 'active', OR: [{ lastTickAt: null }, { lastTickAt: { lt: new Date(now.getTime() - IDLE_MS) } }] },
      select: { id: true },
    });
    for (const w of idle) await this.enqueue(w.id);
  }

  /** Messages left in "sending" by a crash are marked failed (never sent again), and their people move on. */
  async recoverStuck(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_MS);
    const rows = await this.prisma.$queryRaw<Array<{ run_id: string }>>`
      UPDATE campaign_workflow_messages SET status = 'failed', detail = ${NOT_SURE_SENT}
      WHERE status = 'sending' AND claimed_at < ${cutoff}
      RETURNING run_id`;
    for (const r of rows) await this.release(this.prisma, r.run_id, now);
    await this.outbox.recoverStuck(now);
    return rows.length;
  }

  /** A message of this person was settled: they are due again (and move on from the email step). */
  async release(db: Db, runId: string, at: Date): Promise<void> {
    await db.$executeRaw`UPDATE campaign_workflow_runs SET due_at = ${at} WHERE id = ${runId}::uuid AND status = 'active' AND due_at IS NULL`;
  }

  /** Something happened that a wait or goal may be waiting for (a click, an open): look at the person soon. */
  async wake(runId: string, now = new Date()): Promise<void> {
    const rows = await this.prisma.$queryRaw<Array<{ workflow_id: string }>>`
      UPDATE campaign_workflow_runs SET due_at = ${now}
      WHERE id = ${runId}::uuid AND status = 'active' AND due_at IS NOT NULL AND due_at > ${now}
      RETURNING workflow_id`;
    if (rows[0]) await this.enqueue(rows[0].workflow_id).catch(() => undefined);
  }

  private lockKey(workflowId: string): string {
    return `campaigns:workflow-tick:${workflowId}`;
  }

  private async lock(workflowId: string): Promise<string | null> {
    const token = randomHex(8);
    const ok = await this.redis.client.set(this.lockKey(workflowId), token, 'PX', LOCK_MS, 'NX');
    return ok === 'OK' ? token : null;
  }

  private async unlock(workflowId: string, token: string): Promise<void> {
    await this.redis.client.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      this.lockKey(workflowId),
      token,
    );
  }

  async load(workflowId: string): Promise<FullWorkflow | null> {
    return this.prisma.campaignWorkflow.findUnique({ where: { id: workflowId }, include: { list: true, sendingDomain: true, segment: true } });
  }

  // --- starting -------------------------------------------------------------------

  private segmentRule(wf: FullWorkflow) {
    if (!wf.segmentId) return undefined;
    return wf.segment ? storedRule(wf.segment.match, wf.segment.conditions) : null;
  }

  /** Subscribers of the workflow's list who may get its mail (and are in its segment, when it has one). */
  private eligible(wf: FullWorkflow, now: Date): Prisma.Sql {
    return eligibleWhere(wf.listId, false, this.segmentRule(wf), now);
  }

  /**
   * Starts (or, when allowed, starts again) everyone a source query finds.
   * The source yields one row per person: sid, org, email, at (when the
   * trigger happened), anchor (when their first step's wait starts), ctx
   * and key.
   */
  private async startFrom(wf: FullWorkflow, source: Prisma.Sql, now: Date, restart: { allowed: boolean; byKey?: boolean }): Promise<number> {
    const started = await this.prisma.$executeRaw`
      INSERT INTO campaign_workflow_runs (workflow_id, organization_id, subscriber_id, email, arrived_at, due_at, enrolled_at, context, trigger_key)
      SELECT ${wf.id}::uuid, q.org, q.sid, q.email, q.anchor, q.anchor, ${now}, q.ctx, q.key
      FROM (${source}) q
      WHERE NOT EXISTS (SELECT 1 FROM campaign_workflow_runs e WHERE e.workflow_id = ${wf.id}::uuid AND e.email = q.email)
      ON CONFLICT (workflow_id, email) DO NOTHING`;
    let again = 0;
    if (restart.allowed) {
      const keyCheck = restart.byKey ? Prisma.sql`AND e.trigger_key <> q.key` : Prisma.sql`AND q.at > e.ended_at`;
      again = await this.prisma.$executeRaw`
        UPDATE campaign_workflow_runs e
        SET status = 'active', round = e.round + 1, step_id = NULL, visit = 1, arrived_at = q.anchor, due_at = q.anchor,
            jump_to = NULL, jump_reason = '', subscriber_id = q.sid, stop_reason = '', ended_at = NULL, enrolled_at = ${now},
            context = q.ctx, trigger_key = q.key
        FROM (${source}) q
        WHERE e.workflow_id = ${wf.id}::uuid AND e.email = q.email AND e.status IN ('finished', 'stopped') AND e.ended_at IS NOT NULL ${keyCheck}`;
    }
    return started + again;
  }

  /** People the trigger found since the last look. */
  async runTrigger(wf: FullWorkflow, now: Date): Promise<void> {
    const trigger = cleanTrigger(wf.trigger);
    if (trigger.type === 'manual') return;
    if (trigger.type === 'date') return this.runDateTrigger(wf, trigger, now);
    const [clock] = await this.prisma.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
    const recent = wf.triggerCheckedAt ? new Date(wf.triggerCheckedAt.getTime() - TRIGGER_OVERLAP_MS) : null;
    const from = wf.enrollFrom && recent ? (wf.enrollFrom > recent ? wf.enrollFrom : recent) : (wf.enrollFrom ?? recent);
    const fromSql = Prisma.sql`${from}::timestamptz`;
    const eligible = this.eligible(wf, now);
    let source: Prisma.Sql;
    if (trigger.type === 'list_join') {
      // People already subscribed when it was turned on for everyone wait from that moment, not from when they joined.
      const floor = wf.activatedAt ?? now;
      source = Prisma.sql`
        SELECT s.id AS sid, s.organization_id AS org, s.email AS email, s.consent_at AS at,
               GREATEST(s.consent_at, ${floor}) AS anchor, '{}'::jsonb AS ctx, '' AS key
        FROM campaign_subscribers s
        WHERE ${eligible}
          AND (${trigger.includeImports === true} OR s.consent_source <> 'import')
          AND (${fromSql} IS NULL OR s.consent_at >= ${fromSql})`;
      await this.startFrom(wf, source, now, { allowed: false });
      if (wf.allowReentry) {
        // Someone who left (or finished) and joined again after that starts again; the wait counts from when they joined again.
        const again = Prisma.sql`
          SELECT s.id AS sid, s.organization_id AS org, s.email AS email, s.consent_at AS at, s.consent_at AS anchor, '{}'::jsonb AS ctx, '' AS key
          FROM campaign_subscribers s
          WHERE ${eligible}
            AND (${trigger.includeImports === true} OR s.consent_source <> 'import')
            AND (${fromSql} IS NULL OR s.consent_at >= ${fromSql})`;
        await this.startFrom(wf, again, now, { allowed: true });
      }
    } else {
      let match: Prisma.Sql;
      let ctx = Prisma.sql`'{}'::jsonb`;
      let join = Prisma.sql`s.organization_id = g.organization_id AND s.email = g.email`;
      switch (trigger.type) {
        case 'tag_added':
          match = Prisma.sql`g.kind = 'tag_added' AND g.name = ${(trigger.tag ?? '').toLowerCase()}
            AND EXISTS (SELECT 1 FROM campaign_subscriber_tags st JOIN campaign_tags t ON t.id = st.tag_id WHERE st.subscriber_id = s.id AND t.key = g.name)`;
          join = Prisma.sql`s.id = g.subscriber_id`;
          break;
        case 'field_changed':
          match = trigger.value
            ? Prisma.sql`g.kind = 'field_changed' AND lower(g.name) = ${(trigger.field ?? '').toLowerCase()} AND lower(btrim(g.value)) = ${trigger.value.toLowerCase()}`
            : Prisma.sql`g.kind = 'field_changed' AND lower(g.name) = ${(trigger.field ?? '').toLowerCase()}`;
          join = Prisma.sql`s.id = g.subscriber_id`;
          break;
        case 'link_clicked':
          match = Prisma.sql`g.kind = 'clicked'
            AND (${trigger.campaignId ?? null}::uuid IS NULL OR g.campaign_id = ${trigger.campaignId ?? null}::uuid)
            AND (${trigger.url ?? ''} = '' OR lower(g.value) LIKE ${`%${(trigger.url ?? '').toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`})`;
          break;
        case 'campaign_opened':
          match = Prisma.sql`g.kind = 'opened' AND (${trigger.campaignId ?? null}::uuid IS NULL OR g.campaign_id = ${trigger.campaignId ?? null}::uuid)`;
          break;
        case 'event':
          match = Prisma.sql`g.kind = 'event' AND g.name = ${trigger.eventName ?? ''}`;
          ctx = Prisma.sql`jsonb_build_object('event', jsonb_build_object('name', g.name, 'properties', g.data))`;
          break;
        default:
          return;
      }
      source = Prisma.sql`
        SELECT DISTINCT ON (s.email) s.id AS sid, s.organization_id AS org, s.email AS email, g.created_at AS at, g.created_at AS anchor, ${ctx} AS ctx, '' AS key
        FROM campaign_workflow_signals g
        JOIN campaign_subscribers s ON ${join}
        WHERE g.organization_id = ${wf.organizationId}::uuid AND ${match}
          AND g.origin_workflow_id IS DISTINCT FROM ${wf.id}::uuid
          AND (${fromSql} IS NULL OR g.created_at >= ${fromSql})
          AND ${eligible}
        ORDER BY s.email, g.created_at DESC`;
      await this.startFrom(wf, source, now, { allowed: wf.allowReentry });
    }
    await this.prisma.campaignWorkflow.update({ where: { id: wf.id }, data: { triggerCheckedAt: clock?.now ?? now } });
  }

  /**
   * Date triggers: once a day, at the chosen local time, everyone whose
   * date (moved by the offset) is today starts. Yearly dates start again
   * every year once the previous round has ended.
   */
  private async runDateTrigger(wf: FullWorkflow, trigger: ReturnType<typeof cleanTrigger>, now: Date): Promise<void> {
    const today = localDay(now, wf.timeZone);
    if (wf.triggerCheckedDay === today || localMinutes(now, wf.timeZone) < clockMinutes(trigger.time ?? '09:00')) return;
    if (!trigger.dateField) return;
    const target = dateTriggerTarget(today, trigger.offsetDays ?? 0);
    const value = Prisma.sql`btrim(coalesce(s.fields ->> ${trigger.dateField}, ''))`;
    const matches =
      trigger.repeat === 'once'
        ? Prisma.sql`substr(${value}, 1, 10) = ${target.full}`
        : Prisma.sql`((${value} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND substr(${value}, 6, 5) = ${target.monthDay}) OR ${value} = ${target.monthDay}
            OR (${target.alsoLeapDay} AND ((${value} ~ '^[0-9]{4}-02-29') OR ${value} = '02-29')))`;
    const source = Prisma.sql`
      SELECT s.id AS sid, s.organization_id AS org, s.email AS email, ${now}::timestamptz AS at, ${now}::timestamptz AS anchor, '{}'::jsonb AS ctx, ${today} AS key
      FROM campaign_subscribers s
      WHERE ${this.eligible(wf, now)} AND ${matches}`;
    await this.startFrom(wf, source, now, { allowed: trigger.repeat !== 'once' || wf.allowReentry, byKey: true });
    await this.prisma.campaignWorkflow.update({ where: { id: wf.id }, data: { triggerCheckedDay: today, triggerCheckedAt: now } });
  }

  /**
   * Starts these subscribers now (people added by hand, or by a step of
   * another workflow). Only subscribed, unsuppressed people of the
   * workflow's list start. Returns how many started.
   */
  async startPeople(wf: FullWorkflow, subscriberIds: string[], now: Date, context: Record<string, unknown> = {}): Promise<number> {
    if (subscriberIds.length === 0) return 0;
    const source = Prisma.sql`
      SELECT s.id AS sid, s.organization_id AS org, s.email AS email, ${now}::timestamptz AS at, ${now}::timestamptz AS anchor,
             ${JSON.stringify(context)}::jsonb AS ctx, '' AS key
      FROM campaign_subscribers s
      WHERE s.id = ANY(${subscriberIds}::uuid[]) AND ${this.eligible(wf, now)}`;
    // Someone who already went through starts again only when the workflow allows re-entry.
    return this.startFrom(wf, source, now, { allowed: wf.allowReentry });
  }

  // --- leaving --------------------------------------------------------------------

  /** Marks the open step visit of these people as where they left. */
  async closeVisits(db: Db, runIds: string[], now: Date, detail: string): Promise<void> {
    if (runIds.length === 0) return;
    await db.$executeRaw`
      UPDATE campaign_workflow_visits v SET left_at = ${now}, outcome = 'exit', detail = ${detail}
      FROM campaign_workflow_runs r
      WHERE r.id = ANY(${runIds}::uuid[]) AND v.run_id = r.id AND v.step_id = r.step_id AND v.round = r.round AND v.visit = r.visit AND v.left_at IS NULL`;
  }

  /**
   * Stops people who unsubscribed, bounced, reported spam, were suppressed,
   * were removed from the list or (when asked) no longer match the
   * workflow's segment. All active people, or only `ids`.
   */
  async stopLeavers(wf: FullWorkflow, now: Date, ids?: string[]): Promise<number> {
    const only = ids ? Prisma.sql`AND r2.id = ANY(${ids}::uuid[])` : Prisma.empty;
    // A segment that can no longer be read sends nobody away.
    const rule = this.segmentRule(wf);
    const segmentExit = wf.exitOnSegmentLeave && rule ? Prisma.sql`WHEN NOT ${ruleSql(rule, now)} THEN 'left_segment'` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Array<{ id: string; reason: string }>>`
      UPDATE campaign_workflow_runs r
      SET status = 'stopped', stop_reason = q.reason, ended_at = ${now}, due_at = NULL, jump_to = NULL
      FROM (
        SELECT r2.id,
          CASE
            WHEN s.id IS NULL OR s.list_id <> ${wf.listId}::uuid THEN 'removed'
            WHEN s.status = 'bounced' THEN 'bounced'
            WHEN s.status = 'complained' THEN 'complained'
            WHEN s.status <> 'subscribed' THEN 'unsubscribed'
            WHEN x.reason = 'unsubscribed' THEN 'unsubscribed'
            WHEN x.reason = 'complaint' THEN 'complained'
            WHEN x.reason IN ('hard_bounce', 'soft_bounce') THEN 'bounced'
            WHEN x.reason IS NOT NULL THEN 'suppressed'
            ${segmentExit}
          END AS reason
        FROM campaign_workflow_runs r2
        LEFT JOIN campaign_subscribers s ON s.id = r2.subscriber_id
        LEFT JOIN campaign_suppressions x ON x.organization_id = r2.organization_id AND x.email = r2.email
        WHERE r2.workflow_id = ${wf.id}::uuid AND r2.status = 'active' ${only}
      ) q
      WHERE r.id = q.id AND q.reason IS NOT NULL AND r.status = 'active'
      RETURNING r.id, q.reason`;
    for (const reason of new Set(rows.map((r) => r.reason))) {
      await this.closeVisits(this.prisma, rows.filter((r) => r.reason === reason).map((r) => r.id), now, LEAVE_DETAIL[reason] ?? 'Left the workflow.');
    }
    return rows.length;
  }

  /** Marks people who met a goal (and are not at or past it) to jump there at their next look. */
  async checkGoals(wf: FullWorkflow, graph: LoadedGraph, now: Date): Promise<void> {
    for (const goal of graph.goals) {
      const config = goal.step.config as ConditionConfig;
      if (config.conditions.length === 0) continue;
      const below = [...goal.below];
      await this.prisma.$executeRaw`
        UPDATE campaign_workflow_runs r
        SET jump_to = ${goal.step.id}::uuid, jump_reason = 'goal', due_at = ${now}
        FROM campaign_subscribers s
        WHERE r.workflow_id = ${wf.id}::uuid AND r.status = 'active' AND r.due_at IS NOT NULL AND r.jump_to IS NULL
          AND (r.step_id IS NULL OR NOT (r.step_id = ANY(${below}::uuid[])))
          AND s.id = r.subscriber_id AND ${conditionsSql(config, now)}`;
      // People waiting at the goal step itself move on.
      await this.prisma.$executeRaw`
        UPDATE campaign_workflow_runs r SET due_at = ${now}
        FROM campaign_subscribers s
        WHERE r.workflow_id = ${wf.id}::uuid AND r.status = 'active' AND r.step_id = ${goal.step.id}::uuid AND r.due_at > ${now}
          AND s.id = r.subscriber_id AND ${conditionsSql(config, now)}`;
    }
  }

  /** Safety net: a person whose message is settled but who was never released. */
  private async repairBlocked(workflowId: string, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE campaign_workflow_runs r SET due_at = ${now}
      WHERE r.workflow_id = ${workflowId}::uuid AND r.status = 'active' AND r.due_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM campaign_workflow_messages m WHERE m.run_id = r.id AND m.status IN ('queued', 'sending'))`;
  }

  /** Starts people the trigger found and, every few minutes, checks everyone for leavers and goals. */
  async refreshPeople(wf: FullWorkflow, graph: LoadedGraph, now: Date, force = false): Promise<void> {
    await this.runTrigger(wf, now);
    if (force || !wf.peopleCheckedAt || wf.peopleCheckedAt.getTime() < now.getTime() - PEOPLE_CHECK_MS) {
      await this.stopLeavers(wf, now);
      await this.checkGoals(wf, graph, now);
      await this.prisma.campaignWorkflow.update({ where: { id: wf.id }, data: { peopleCheckedAt: now } });
    }
    await this.repairBlocked(wf.id, now);
  }

  // --- walking people through their steps ------------------------------------------------

  /** Locks the person's row and checks they are still where we found them. */
  private async claim(tx: Prisma.TransactionClient, run: Run): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM campaign_workflow_runs
      WHERE id = ${run.id}::uuid AND status = 'active' AND round = ${run.round} AND visit = ${run.visit}
        AND step_id IS NOT DISTINCT FROM ${run.stepId}::uuid AND jump_to IS NOT DISTINCT FROM ${run.jumpTo}::uuid
      FOR UPDATE`;
    if (rows.length === 0) throw new StaleRun();
  }

  /**
   * Closes the current visit and enters `target` (or finishes when there is
   * none), inside the transaction that holds the person's row. The visit to
   * the new step is counted for the loop guard.
   */
  private async enter(
    tx: Prisma.TransactionClient,
    wf: FullWorkflow,
    run: Run,
    leave: { outcome: string; detail: string },
    target: string | null,
    at: Date,
    finishReason = 'ended',
    /** When the visit is logged, if not `at` (moving on from a deleted step keeps the wait but logs the move now). */
    loggedAt: Date = at,
  ): Promise<void> {
    if (run.stepId) {
      await tx.campaignWorkflowVisit.updateMany({
        where: { runId: run.id, stepId: run.stepId, round: run.round, visit: run.visit },
        data: { leftAt: loggedAt, outcome: leave.outcome, detail: trimDetail(leave.detail) },
      });
    }
    if (!target) {
      await tx.campaignWorkflowRun.update({
        where: { id: run.id },
        data: { status: 'finished', stopReason: finishReason, stepId: null, dueAt: null, jumpTo: null, jumpReason: '', endedAt: at },
      });
      return;
    }
    const visits = await tx.campaignWorkflowVisit.count({ where: { runId: run.id, stepId: target, round: run.round } });
    if (visits >= wf.maxVisits) {
      await tx.campaignWorkflowRun.update({
        where: { id: run.id },
        data: { status: 'stopped', stopReason: 'loop_limit', stepId: target, dueAt: null, jumpTo: null, jumpReason: '', endedAt: at },
      });
      return;
    }
    await tx.campaignWorkflowVisit.create({ data: { runId: run.id, workflowId: wf.id, stepId: target, round: run.round, visit: visits + 1, enteredAt: loggedAt } });
    await tx.campaignWorkflowRun.update({
      where: { id: run.id },
      data: { stepId: target, visit: visits + 1, arrivedAt: at, dueAt: at, jumpTo: null, jumpReason: '' },
    });
  }

  private async subscriberOf(run: Run): Promise<CampaignSubscriber | null> {
    return run.subscriberId ? this.prisma.campaignSubscriber.findUnique({ where: { id: run.subscriberId } }) : null;
  }

  /** Whether the conditions hold for this person now. */
  async matches(run: Pick<Run, 'id'>, config: ConditionConfig, now: Date): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ ok: boolean | null }>>`
      SELECT ${conditionsSql(config, now)} AS ok
      FROM campaign_workflow_runs r LEFT JOIN campaign_subscribers s ON s.id = r.subscriber_id
      WHERE r.id = ${run.id}::uuid`;
    return rows[0]?.ok === true;
  }

  /** A goal this person met and is not at or past yet, if any. */
  private async goalMet(graph: LoadedGraph, run: Run, now: Date): Promise<string | null> {
    for (const goal of graph.goals) {
      if (run.stepId && goal.below.has(run.stepId)) continue;
      const config = goal.step.config as ConditionConfig;
      if (config.conditions.length > 0 && (await this.matches(run, config, now))) return goal.step.id;
    }
    return null;
  }

  /** What happens at the person's current step. */
  private async decide(wf: FullWorkflow, graph: LoadedGraph, run: Run, step: WorkflowStep, now: Date): Promise<Outcome> {
    // The moment the step was due: waits end then, even when the tick comes later.
    const at = run.dueAt && run.dueAt < now ? run.dueAt : now;
    const arrived = run.arrivedAt ?? at;
    const out = (output: string, detail: string, effects?: (tx: Prisma.TransactionClient) => Promise<string | void>): Outcome => ({ kind: 'move', output, detail, at, effects });
    switch (step.type) {
      case 'email': {
        const message = await this.prisma.campaignWorkflowMessage.findUnique({
          where: { runId_stepId_round_visit: { runId: run.id, stepId: step.id, round: run.round, visit: run.visit } },
        });
        if (!message) {
          if (!wf.sendingDomainId) return out('next', 'Not sent: the workflow has no sending domain.');
          return { kind: 'wait', until: null };
        }
        if (message.status === 'queued' || message.status === 'sending') return { kind: 'wait', until: null };
        return out('next', message.status === 'sent' ? 'Sent' : message.status === 'failed' ? `Not sent: ${message.detail}` : message.detail || 'Left out');
      }
      case 'wait': {
        const config = step.config as WaitConfig;
        if (config.kind === 'activity') {
          const message = await this.prisma.campaignWorkflowMessage.findFirst({
            where: { runId: run.id, stepId: config.stepId, round: run.round },
            orderBy: { visit: 'desc' },
            select: { openedAt: true, clickedAt: true },
          });
          const done = config.activity === 'open' ? message?.openedAt : message?.clickedAt;
          if (done) return out('yes', config.activity === 'open' ? 'Opened' : 'Clicked');
          const deadline = new Date(arrived.getTime() + config.maxDays * 86_400_000);
          if (deadline <= now) return { kind: 'move', output: 'no', detail: `No ${config.activity === 'open' ? 'open' : 'click'} within ${config.maxDays} days`, at: deadline };
          return { kind: 'wait', until: deadline };
        }
        const subscriber = config.kind === 'date' ? await this.subscriberOf(run) : null;
        const until = waitUntil(config, arrived, wf.timeZone, (subscriber?.fields ?? {}) as Record<string, unknown>);
        if (!until) return out('next', 'No date to wait for');
        if (until > now) return { kind: 'wait', until };
        return { kind: 'move', output: 'next', detail: `Waited until ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC`, at: until > arrived ? until : arrived };
      }
      case 'branch': {
        const yes = await this.matches(run, step.config as ConditionConfig, now);
        return out(yes ? 'yes' : 'no', yes ? 'Matched' : 'Did not match');
      }
      case 'split': {
        const paths = (step.config as StepConfigs['split']).paths;
        const key = pickPath(paths, Math.random()) ?? 'a';
        return out(key, `Path ${paths.find((p) => p.key === key)?.label || key.toUpperCase()}`);
      }
      case 'goal': {
        const config = step.config as StepConfigs['goal'];
        const met = config.conditions.length > 0 && (await this.matches(run, config, now));
        if (met) return step.next.next ? out('next', 'Goal met') : { kind: 'finish', reason: 'goal', detail: 'Goal met', at };
        if (config.ifNotMet === 'wait') return { kind: 'wait', until: new Date(now.getTime() + GOAL_RECHECK_MS) };
        return out('next', 'Goal not met; carried on');
      }
      case 'end':
        return { kind: 'finish', reason: 'ended', detail: 'Ended', at };
      case 'goto': {
        const target = (step.config as StepConfigs['goto']).stepId;
        if (!graph.byId.has(target)) return { kind: 'finish', reason: 'ended', detail: 'The step to go to no longer exists', at };
        return { kind: 'jump', to: target, detail: `Went to "${describeStep(graph.byId.get(target) as WorkflowStep)}"`, at, outcome: 'goto' };
      }
      case 'workflow': {
        const config = step.config as StepConfigs['workflow'];
        const effects = (tx: Prisma.TransactionClient) => this.actions.startOther(tx, wf, run, config.workflowId, now);
        if (config.mode === 'move') return { kind: 'finish', reason: 'moved', detail: 'Moved to another workflow', at, effects };
        return out('next', 'Started another workflow', effects);
      }
      default:
        return out('next', '', (tx) => this.actions.perform(tx, wf, run, step, now));
    }
  }

  /** Walks one person forward until they have to wait. Returns false when someone else moved them first. */
  async advance(wf: FullWorkflow, graph: LoadedGraph, start: Run, now: Date): Promise<void> {
    let run: Run | null = start;
    let goalsChecked = false;
    for (let hop = 0; hop < MAX_HOPS && run; hop += 1) {
      if (run.status !== 'active' || !run.dueAt || run.dueAt > now) return;
      const current: Run = run;
      try {
        if (!goalsChecked && graph.goals.length > 0 && !current.jumpTo) {
          goalsChecked = true;
          const goal = await this.goalMet(graph, current, now);
          if (goal) {
            await this.prisma.$transaction(async (tx) => {
              await this.claim(tx, current);
              await tx.campaignWorkflowRun.update({ where: { id: current.id }, data: { jumpTo: goal, jumpReason: 'goal' } });
            });
            run = await this.prisma.campaignWorkflowRun.findUnique({ where: { id: current.id } });
            continue;
          }
        }
        if (current.jumpTo || !current.stepId) {
          const target = current.jumpTo ?? graph.rootId;
          const reason = current.jumpTo ? (current.jumpReason === 'goal' ? 'Goal met: moved to the goal' : 'Moved on: the step was changed') : '';
          const due = current.dueAt && current.dueAt < now ? current.dueAt : now;
          // Starting counts from the trigger; moving on from a deleted step keeps the time already waited.
          const at = !current.stepId || current.jumpReason === 'edited' ? (current.arrivedAt ?? due) : due;
          await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current);
            await this.enter(tx, wf, current, { outcome: current.jumpReason || 'jump', detail: reason }, target && graph.byId.has(target) ? target : null, at, 'ended', current.stepId ? due : at);
          });
        } else {
          const step = graph.byId.get(current.stepId);
          if (!step) {
            // The step was deleted under them and nobody moved them: they finish rather than get lost.
            await this.prisma.$transaction(async (tx) => {
              await this.claim(tx, current);
              await this.enter(tx, wf, current, { outcome: 'exit', detail: 'The step was deleted' }, null, now);
            });
          } else {
            const outcome = await this.decide(wf, graph, current, step, now);
            await this.apply(wf, graph, current, step, outcome, now);
            if (outcome.kind === 'wait') return;
          }
        }
      } catch (err) {
        if (err instanceof StaleRun) return;
        log('error', 'A workflow step failed; it will be tried again.', { workflowId: wf.id, runId: current.id, err });
        await this.prisma.campaignWorkflowRun.updateMany({
          where: { id: current.id, status: 'active', stepId: current.stepId, visit: current.visit },
          data: { dueAt: new Date(now.getTime() + 5 * 60_000) },
        });
        await this.prisma.campaignWorkflowVisit.updateMany({
          where: { runId: current.id, stepId: current.stepId ?? undefined, round: current.round, visit: current.visit, leftAt: null },
          data: { detail: trimDetail(`Failed, trying again in 5 minutes: ${err instanceof Error ? err.message : String(err)}`) },
        });
        return;
      }
      run = await this.prisma.campaignWorkflowRun.findUnique({ where: { id: current.id } });
    }
  }

  private async apply(wf: FullWorkflow, graph: LoadedGraph, run: Run, step: WorkflowStep, outcome: Outcome, now: Date): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        await this.claim(tx, run);
        switch (outcome.kind) {
          case 'wait': {
            if (step.type === 'email' && outcome.until === null) {
              // Writes the message once; the unique key (person, step, round, visit) makes a second write impossible.
              await tx.campaignWorkflowMessage.createMany({
                data: [
                  {
                    workflowId: wf.id,
                    stepId: step.id,
                    runId: run.id,
                    organizationId: run.organizationId,
                    sendingDomainId: wf.sendingDomainId,
                    subscriberId: run.subscriberId,
                    email: run.email,
                    round: run.round,
                    visit: run.visit,
                    provider: providerOf(run.email),
                    createdAt: now,
                  },
                ],
                skipDuplicates: true,
              });
            }
            await tx.campaignWorkflowRun.update({ where: { id: run.id }, data: { dueAt: outcome.until } });
            return;
          }
          case 'jump':
            await this.enter(tx, wf, run, { outcome: outcome.outcome, detail: outcome.detail }, outcome.to, outcome.at);
            return;
          case 'finish': {
            const extra = outcome.effects ? await outcome.effects(tx) : undefined;
            await this.enter(tx, wf, run, { outcome: 'exit', detail: [outcome.detail, extra].filter(Boolean).join('. ') }, null, outcome.at, outcome.reason);
            return;
          }
          case 'move': {
            const extra = outcome.effects ? await outcome.effects(tx) : undefined;
            const detail = [outcome.detail, extra].filter(Boolean).join('. ');
            // A step that took the person off this workflow's list ends their run here.
            const left = await tx.campaignWorkflowRun.findUnique({ where: { id: run.id }, select: { status: true } });
            if (left?.status !== 'active') return;
            const target = step.next[outcome.output] ?? null;
            await this.enter(tx, wf, run, { outcome: outcome.output, detail }, target && graph.byId.has(target) ? target : null, outcome.at);
            return;
          }
        }
      },
      { timeout: 30_000 },
    );
  }

  /** Walks everyone who is due. Returns true when there may be more right away. */
  private async processDue(wf: FullWorkflow, graph: LoadedGraph, now: Date): Promise<boolean> {
    const due = await this.prisma.campaignWorkflowRun.findMany({
      where: { workflowId: wf.id, status: 'active', dueAt: { lte: now } },
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
    });
    if (due.length === 0) return false;
    // Whoever left since the last full check is stopped instead of moved on.
    await this.stopLeavers(wf, now, due.map((r) => r.id));
    const fresh = await this.prisma.campaignWorkflowRun.findMany({ where: { id: { in: due.map((r) => r.id) }, status: 'active' } });
    for (const run of fresh) await this.advance(wf, graph, run, now);
    return due.length === BATCH;
  }

  // --- sending --------------------------------------------------------------------

  /** Click-tracked links of an email step, in index order; new links in the HTML are added at the end. */
  async stepLinks(stepId: string, html: string): Promise<string[]> {
    const existing = await this.prisma.campaignWorkflowLink.findMany({ where: { stepId }, orderBy: { idx: 'asc' } });
    const urls = existing.map((l) => l.url);
    const fresh = trackableLinks(html).filter((url) => !urls.includes(url));
    if (fresh.length > 0) {
      await this.prisma.campaignWorkflowLink.createMany({ data: fresh.map((url, i) => ({ stepId, idx: urls.length + i, url })), skipDuplicates: true });
      return (await this.prisma.campaignWorkflowLink.findMany({ where: { stepId }, orderBy: { idx: 'asc' } })).map((l) => l.url);
    }
    return urls;
  }

  /** The message one person gets for one email step, and its envelope. */
  build(
    wf: FullWorkflow & { sendingDomain: CampaignSendingDomain },
    stepId: string,
    email: EmailConfig,
    messageId: string,
    subscriber: Pick<CampaignSubscriber, 'id' | 'email' | 'name' | 'fields'>,
    links: string[],
    context: Prisma.JsonValue = {},
    /** Send through: the provider's headers for this message's bounce token. */
    providerHeaders?: (token: string) => Array<[string, string]>,
  ): { message: OutgoingMessage; from: string; envid: string } {
    const domain = wf.sendingDomain.name;
    const token = this.mailer.bounceToken(messageId);
    // The second id lets the unsubscribe be counted against this step.
    const unsubscribeUrl = this.support.unsubscribeUrl(subscriber.id, messageId);
    const content = renderFor(
      { subject: email.subject, html: withPreheader(email.html, email.preheader), text: email.text },
      {
        email: subscriber.email,
        name: subscriber.name,
        fields: { ...((subscriber.fields ?? {}) as Record<string, unknown>), ...contextFields(context) },
        unsubscribeUrl,
        postalAddress: wf.list.postalAddress,
        listName: wf.list.name,
        clickUrls: links.map((_url, idx) => this.support.clickUrl(messageId, idx)),
      },
      { links: wf.trackClicks ? links : undefined, openPixelUrl: wf.trackOpens ? this.support.openUrl(messageId) : undefined },
    );
    void stepId;
    const listName = wf.list.name.replace(/["\\\r\n<>]/g, '').trim();
    const listId = `<${uuidToHex(wf.list.id)}.list-id.${domain}>`;
    return {
      from: this.mailer.bounceAddress(token, domain),
      envid: token,
      message: {
        from: { name: wf.fromName, address: `${wf.fromLocalPart}@${domain}` },
        to: subscriber.email,
        replyTo: wf.replyTo || undefined,
        subject: content.subject,
        html: content.html,
        text: content.text,
        messageId: `${uuidToHex(messageId)}.${uuidToHex(wf.id).slice(0, 12)}@${domain}`,
        headers: [
          ['List-Unsubscribe', `<${unsubscribeUrl}>`],
          ['List-Unsubscribe-Post', 'List-Unsubscribe=One-Click'],
          ['List-Id', listName ? `${encodeWords(listName)} ${listId}` : listId],
          ['Feedback-ID', `${uuidToHex(wf.id).slice(0, 16)}:${uuidToHex(wf.organizationId).slice(0, 16)}:workflows:rexo`],
          ['X-Rexo-Message', token],
          ['Precedence', 'bulk'],
          ...(providerHeaders ? providerHeaders(token) : []),
        ],
      },
    };
  }

  private async setWaiting(workflowId: string, reason: string): Promise<void> {
    await this.prisma.campaignWorkflow.updateMany({ where: { id: workflowId, status: 'active', waitingReason: { not: reason } }, data: { waitingReason: reason } });
  }

  /**
   * With the workflow's own frequency limit on: addresses in this batch that
   * got a campaign, or an email of another workflow, of the organisation in
   * the last N hours. The workflow's own emails do not count, so a series
   * keeps its own spacing. Index-backed: (organization_id, email, sent_at).
   */
  private async capped(wf: Pick<CampaignWorkflow, 'id' | 'organizationId' | 'frequencyCapHours'>, batch: Array<{ email: string }>, now: Date): Promise<Set<string>> {
    if (wf.frequencyCapHours <= 0 || batch.length === 0) return new Set();
    const since = new Date(now.getTime() - wf.frequencyCapHours * 3_600_000);
    const emails = [...new Set(batch.map((m) => m.email))];
    const [campaigns, workflows] = await Promise.all([
      this.prisma.campaignMessage.findMany({
        where: { organizationId: wf.organizationId, email: { in: emails }, status: 'sent', sentAt: { gt: since } },
        select: { email: true },
        distinct: ['email'],
      }),
      this.prisma.campaignWorkflowMessage.findMany({
        where: { organizationId: wf.organizationId, email: { in: emails }, status: 'sent', sentAt: { gt: since }, workflowId: { not: wf.id } },
        select: { email: true },
        distinct: ['email'],
      }),
    ]);
    return new Set([...campaigns, ...workflows].map((r) => r.email));
  }

  /** A message settled without being sent (left out, refused, unsure): the person moves on. */
  private async settle(messageId: string, runId: string, status: 'failed' | 'skipped', detail: string, now: Date, from: string[] = ['queued', 'sending']): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.campaignWorkflowMessage.updateMany({ where: { id: messageId, status: { in: from } }, data: { status, detail: trimDetail(detail) } });
      if (done.count > 0) await this.release(tx, runId, now);
    });
  }

  /**
   * One round of work for one workflow. `now` is the engine's clock; tests
   * pass their own. Returns false when another tick held the workflow.
   */
  async tick(workflowId: string, now = new Date()): Promise<boolean> {
    // Marketing off: nobody moves on and nothing is sent; the sweep wakes the workflow once it is back on.
    if (!(await this.support.campaignsOn())) return true;
    const lock = await this.lock(workflowId);
    if (!lock) return false;
    let next: number | null = null;
    const wakeIn = (ms: number): void => {
      next = next === null ? ms : Math.min(next, ms);
    };
    try {
      const wf = await this.load(workflowId);
      if (!wf || wf.status !== 'active') return true;
      await this.prisma.campaignWorkflow.update({ where: { id: wf.id }, data: { lastTickAt: now } });
      const graph = loadGraph(wf.rootStepId, await liveStepRows(this.prisma, wf.id));
      await this.refreshPeople(wf, graph, now);
      if (await this.processDue(wf, graph, now)) wakeIn(0);
      const sent = await this.sendQueued(wf, now, wakeIn);
      // People whose message just went are due again: move them on now.
      if (sent > 0 && (await this.processDue(wf, graph, now))) wakeIn(0);
      if (await this.prisma.campaignWorkflowAction.count({ where: { workflowId: wf.id, status: 'queued' } })) await this.outbox.enqueue();
      // Otherwise the engine sleeps until the next person is due; the sweep also wakes it every 30 seconds.
      const soonest = await this.prisma.campaignWorkflowRun.findFirst({
        where: { workflowId: wf.id, status: 'active', dueAt: { gt: now } },
        orderBy: { dueAt: 'asc' },
        select: { dueAt: true },
      });
      if (soonest?.dueAt) wakeIn(soonest.dueAt.getTime() - now.getTime() + 500);
      return true;
    } catch (err) {
      log('error', 'A workflow tick failed; it will be retried.', { workflowId, err });
      next = 60_000;
      return true;
    } finally {
      await this.unlock(workflowId, lock).catch(() => undefined);
      const delay: number | null = next;
      // Longer sleeps are left to the sweep, which runs every 30 seconds.
      if (delay !== null && delay < IDLE_MS) {
        await this.enqueue(workflowId, delay).catch((err: unknown) => log('error', 'Could not queue the next workflow tick.', { workflowId, err }));
      }
    }
  }

  /**
   * Sends the workflow's queued messages within the window, the shared
   * daily cap and the providers' pace. Returns how many messages it
   * looked at (sent or settled), so the caller knows people may be due.
   */
  private async sendQueued(wf: FullWorkflow, now: Date, wakeIn: (ms: number) => void): Promise<number> {
    const domain = wf.sendingDomain;
    const queuedCount = await this.prisma.campaignWorkflowMessage.count({ where: { workflowId: wf.id, status: 'queued' } });
    if (!domain) {
      if (queuedCount > 0) {
        const rows = await this.prisma.campaignWorkflowMessage.findMany({ where: { workflowId: wf.id, status: 'queued' }, select: { id: true, runId: true } });
        for (const m of rows) await this.settle(m.id, m.runId, 'skipped', 'Left out: the workflow has no sending domain.', now, ['queued']);
      }
      return queuedCount;
    }
    if (!(await sendingAllowed(this.prisma, domain.id))) {
      await this.setWaiting(wf.id, SENDING_SUSPENDED);
      return 0;
    }
    // Send through: nothing leaves from this server's own address while the provider route is not in place.
    const route = queuedCount > 0 ? await this.routing.forDomain(domain) : null;
    if (route && !route.ready) {
      await this.setWaiting(wf.id, route.waiting);
      wakeIn(60_000);
      return 0;
    }
    const window = windowOf(wf);
    const opens = nextWindowOpen(now, window);
    if (window && opens.getTime() > now.getTime()) {
      await this.setWaiting(wf.id, `Outside the sending window (${describeWindow(window)}). Sending carries on when it opens.`);
      if (queuedCount > 0) wakeIn(opens.getTime() - now.getTime() + 1_000);
      return 0;
    }
    // Without a window of its own, a workflow keeps the organisation's quiet hours (in the workflow's time zone).
    if (!window && queuedCount > 0) {
      const org = await this.prisma.campaignOrgSettings.findUnique({ where: { organizationId: wf.organizationId } });
      const until = org?.quietHoursEnabled ? quietUntil(now, { zone: wf.timeZone, start: org.quietStart, end: org.quietEnd }) : null;
      if (org && until) {
        await this.setWaiting(
          wf.id,
          `Quiet hours: no campaign or workflow mail between ${clock(org.quietStart)} and ${clock(org.quietEnd)} (${wf.timeZone}). Sending carries on at ${describeLocal(until, wf.timeZone)}.`,
        );
        wakeIn(until.getTime() - now.getTime() + 1_000);
        return 0;
      }
    }
    const day = utcDay(now);
    const cap = todayCapOf(domain);
    const capReached = `Today's limit of ${cap} messages for ${domain.name} has been reached; campaigns and workflows share it. Sending carries on after midnight (UTC).`;
    const totals = await this.prisma.campaignDomainDay.findMany({ where: { sendingDomainId: domain.id, day } });
    if (queuedCount > 0 && (totals.find((t) => t.provider === 'all')?.sent ?? 0) >= cap) {
      await this.setWaiting(wf.id, capReached);
      wakeIn(nextUtcMidnight(now).getTime() - now.getTime() + 5_000);
      return 0;
    }
    const batch = await this.prisma.campaignWorkflowMessage.findMany({ where: { workflowId: wf.id, status: 'queued' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: BATCH });
    if (batch.length === 0) {
      await this.setWaiting(wf.id, '');
      return 0;
    }
    const slow = slowdownsOf(domain.providerSlowdown, day);
    const minute = Math.floor(now.getTime() / 60_000);
    const budget = new Map<MailboxProvider, number>();
    for (const provider of PROVIDERS) {
      const factor = slow[provider]?.factor ?? 1;
      let left = Math.max(0, Math.floor(PROVIDER_PER_MINUTE[provider] * factor) - (await paceUsed(this.redis.client, domain.id, provider, minute)));
      if (slow[provider]) {
        const providerSent = totals.find((t) => t.provider === provider)?.sent ?? 0;
        left = Math.min(left, Math.max(0, Math.floor(cap * factor) - providerSent));
      }
      budget.set(provider, left);
    }

    const subscriberIds = batch.map((m) => m.subscriberId).filter((id): id is string => Boolean(id));
    const subscribers = new Map((await this.prisma.campaignSubscriber.findMany({ where: { id: { in: subscriberIds } } })).map((s) => [s.id, s]));
    const runs = new Map((await this.prisma.campaignWorkflowRun.findMany({ where: { id: { in: batch.map((m) => m.runId) } }, select: { id: true, status: true, context: true } })).map((r) => [r.id, r]));
    const suppressed = new Set(
      (await this.prisma.campaignSuppression.findMany({ where: { organizationId: wf.organizationId, email: { in: batch.map((m) => m.email) } }, select: { email: true } })).map((s) => s.email),
    );
    const stepRows = new Map(
      (await this.prisma.campaignWorkflowStep.findMany({ where: { id: { in: [...new Set(batch.map((m) => m.stepId))] } } })).map((s) => [s.id, s]),
    );
    const capped = await this.capped(wf, batch, now);
    const links = new Map<string, string[]>();
    if (wf.trackClicks) {
      for (const row of stepRows.values()) if (!row.deletedAt) links.set(row.id, await this.stepLinks(row.id, (cleanConfig('email', row.config) as EmailConfig).html));
    }

    let conn: SmtpConnection | null = null;
    let paced: MailboxProvider | null = null;
    let sent = 0;
    const full = wf as FullWorkflow & { sendingDomain: CampaignSendingDomain };
    try {
      for (const [index, msg] of batch.entries()) {
        if (index > 0 && index % 20 === 0) {
          await this.redis.client.pexpire(this.lockKey(wf.id), LOCK_MS);
          const current = await this.prisma.campaignWorkflow.findUnique({ where: { id: wf.id }, select: { status: true } });
          if (current?.status !== 'active') return index;
        }
        const row = stepRows.get(msg.stepId);
        const subscriber = msg.subscriberId ? subscribers.get(msg.subscriberId) : undefined;
        const run = runs.get(msg.runId);
        if (!row || row.deletedAt || row.type !== 'email') {
          await this.settle(msg.id, msg.runId, 'skipped', 'Left out: the step was deleted before this message went.', now, ['queued']);
          continue;
        }
        if (!run || run.status !== 'active') {
          await this.settle(msg.id, msg.runId, 'skipped', 'Left out: the person left the workflow before this message went.', now, ['queued']);
          continue;
        }
        if (!subscriber || subscriber.listId !== wf.listId || subscriber.status !== 'subscribed' || suppressed.has(msg.email)) {
          await this.settle(msg.id, msg.runId, 'skipped', 'Left out: the person unsubscribed, bounced, was suppressed or was removed from the list.', now, ['queued']);
          continue;
        }
        if (subscriber.verification === 'bad') {
          await this.settle(msg.id, msg.runId, 'skipped', 'Left out: an address check marked this address as bad.', now, ['queued']);
          continue;
        }
        if (capped.has(msg.email)) {
          await this.settle(
            msg.id,
            msg.runId,
            'skipped',
            `Left out by the frequency limit: the address got a campaign or another workflow's email in the last ${wf.frequencyCapHours} hours.`,
            now,
            ['queued'],
          );
          continue;
        }
        const provider = providerOf(msg.email);
        if ((budget.get(provider) ?? 0) <= 0) {
          paced = provider;
          continue;
        }
        if (!(await reserveDaily(this.prisma, domain.id, day, cap))) {
          await this.setWaiting(wf.id, capReached);
          wakeIn(nextUtcMidnight(now).getTime() - now.getTime() + 5_000);
          return index;
        }
        const claimed = await this.prisma.campaignWorkflowMessage.updateMany({
          where: { id: msg.id, status: 'queued' },
          data: { status: 'sending', claimedAt: now, provider, sendingDomainId: domain.id },
        });
        if (claimed.count === 0) {
          await releaseDaily(this.prisma, domain.id, day);
          continue;
        }
        budget.set(provider, (budget.get(provider) ?? 0) - 1);
        await paceCount(this.redis.client, domain.id, provider, minute);

        const built = this.build(full, row.id, cleanConfig('email', row.config) as EmailConfig, msg.id, subscriber, links.get(row.id) ?? [], run.context, route?.headers);
        try {
          conn ??= await this.mailer.open();
          const response = await conn.send({ from: built.from, to: msg.email, envid: built.envid }, this.mailer.render(built.message));
          await this.prisma.$transaction(async (tx) => {
            await tx.campaignWorkflowMessage.update({ where: { id: msg.id }, data: { status: 'sent', sentAt: now, detail: trimDetail(response) } });
            await this.release(tx, msg.runId, now);
          });
          await countProviderSent(this.prisma, domain.id, day, provider);
          sent += 1;
        } catch (err) {
          const smtp = err instanceof SmtpError ? err : new SmtpError(err instanceof Error ? err.message : String(err), 0, 'connect');
          if (smtp.uncertain) {
            await this.settle(
              msg.id,
              msg.runId,
              'failed',
              `The mail server stopped answering after the message was handed over, so it may have been sent. It was not sent again, to avoid a duplicate. (${smtp.message})`,
              now,
            );
            conn?.destroy();
            conn = null;
            continue;
          }
          await releaseDaily(this.prisma, domain.id, day);
          if (smtp.temporary) {
            await this.prisma.campaignWorkflowMessage.update({ where: { id: msg.id }, data: { status: 'queued', claimedAt: null } });
            await this.setWaiting(wf.id, `The mail server asked to try again later (${smtp.message}). Sending resumes automatically.`);
            conn?.destroy();
            conn = null;
            wakeIn(60_000);
            return index;
          }
          await this.settle(msg.id, msg.runId, 'failed', `Refused by the mail server: ${smtp.message}`, now);
        }
      }
    } finally {
      if (conn) await conn.close();
    }
    if (paced) {
      await this.setWaiting(
        wf.id,
        `Pacing: ${PROVIDER_LABEL[paced]} ${slow[paced] ? 'is being sent to more slowly at the moment' : `gets at most ${PROVIDER_PER_MINUTE[paced]} messages a minute`} from ${domain.name}.`,
      );
      wakeIn(60_000 - (now.getTime() % 60_000) + 500);
    } else {
      if (sent > 0) await this.setWaiting(wf.id, '');
      // Sent people are due again now; another round moves them on.
      if (sent > 0 || batch.length === BATCH) wakeIn(0);
    }
    return batch.length;
  }

  /** Pauses an active workflow when its recent sends bounce or draw complaints past the safe levels. */
  async checkHealth(workflowId: string, now = new Date()): Promise<void> {
    const wf = await this.prisma.campaignWorkflow.findUnique({ where: { id: workflowId } });
    if (!wf || wf.status !== 'active') return;
    const since = new Date(now.getTime() - HEALTH_DAYS * 24 * 3600_000);
    const recent = { workflowId, sentAt: { gte: since } };
    const [sent, bounced, complained] = await Promise.all([
      this.prisma.campaignWorkflowMessage.count({ where: { ...recent, status: 'sent' } }),
      this.prisma.campaignWorkflowMessage.count({ where: { ...recent, delivery: 'bounced' } }),
      this.prisma.campaignWorkflowMessage.count({ where: { ...recent, complainedAt: { not: null } } }),
    ]);
    const reason = workflowPauseReason({ sent, bounced, complained });
    if (!reason) return;
    const paused = await this.prisma.campaignWorkflow.updateMany({ where: { id: workflowId, status: 'active' }, data: { status: 'paused', pausedReason: reason, waitingReason: '' } });
    if (paused.count > 0) {
      await this.events.emitQuietly('campaign_workflow.paused', { id: workflowId, name: wf.name, automatic: true, reason }, { organizationId: wf.organizationId });
    }
  }
}

export const LEAVE_DETAIL: Record<string, string> = {
  unsubscribed: 'Unsubscribed',
  bounced: 'Their address bounced',
  complained: 'Reported a message as spam',
  suppressed: 'Their address was suppressed',
  removed: 'Removed from the list',
  left_segment: 'No longer in the segment',
  turned_off: 'The workflow was turned off',
  removed_by_admin: 'Removed from the workflow by an administrator',
};
