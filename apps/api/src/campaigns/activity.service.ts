import { Injectable, type OnModuleInit } from '@nestjs/common';
import { log } from '../common/logger';
import { DeliveryService } from '../delivery/delivery.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { JobsService } from '../jobs/jobs.service';
import { CampaignEvents } from './sending/campaign-events.service';
import { BURST_LINKS, BURST_WINDOW_MS, classifyAgent, clickVerdict, type EventType, openVerdict, type Verdict } from './lib/agents';

export const CAMPAIGN_EVENTS_PRUNE_QUEUE = 'rexo:campaigns:events:prune';
const PRUNE_EVERY_MS = 6 * 3600 * 1000;
const DAY_MS = 86_400_000;
/** Events stored per message per minute; more are still counted on the message but not kept one by one. */
const EVENTS_PER_MESSAGE_PER_MINUTE = 60;

/** Who fetched a tracking address, as far as the request shows. Read, classified, then dropped. */
export interface Visit {
  userAgent: string;
  ip: string;
  method?: string;
  at?: Date;
}

/** The message columns an event needs. */
export interface TrackedMessage {
  id: string;
  campaignId: string;
  organizationId: string;
  sentAt: Date | null;
  deliveredAt: Date | null;
}

export const TRACKED_MESSAGE_SELECT = { id: true, campaignId: true, organizationId: true, sentAt: true, deliveredAt: true } as const;

/**
 * Records opens, clicks and web-version views of campaign messages: the
 * running counters on the message (kept as long as the campaign) and one
 * event row each (kept for the delivery retention period, like the
 * mailbox tracking). Classifying happens here, when the request arrives;
 * the user agent and address are not stored.
 */
@Injectable()
export class CampaignActivity implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly delivery: DeliveryService,
    // campaign webhooks (sending/campaign-events.service.ts)
    private readonly webhooks: CampaignEvents,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      this.jobs.process(CAMPAIGN_EVENTS_PRUNE_QUEUE, async () => this.prune());
      await this.jobs.queue(CAMPAIGN_EVENTS_PRUNE_QUEUE).upsertJobScheduler('prune', { every: PRUNE_EVERY_MS }, { name: 'prune' });
    } catch (err) {
      log('warn', 'Could not schedule the clean-up of old campaign activity.', { err });
    }
  }

  /** Days campaign events are kept: the server's delivery retention period. */
  async retentionDays(): Promise<number> {
    return (await this.delivery.settings()).retentionDays;
  }

  /** Deletes events older than the retention period. Counters on the messages stay. Idempotent. */
  async prune(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - (await this.retentionDays()) * DAY_MS);
    const done = await this.prisma.campaignEvent.deleteMany({ where: { at: { lt: cutoff } } });
    return done.count;
  }

  /** False once a message has had many events this minute; the counters still move. */
  private async keepEvent(messageId: string): Promise<boolean> {
    try {
      const hit = await this.redis.hit(`campaigns:events:${messageId}`, 60);
      return hit.count <= EVENTS_PER_MESSAGE_PER_MINUTE;
    } catch {
      return true;
    }
  }

  private async insert(message: TrackedMessage, type: EventType, at: Date, visit: Visit, verdict: Verdict, linkIdx: number | null): Promise<bigint | null> {
    if (!(await this.keepEvent(message.id))) return null;
    const agent = classifyAgent(visit.userAgent, visit.ip);
    const row = await this.prisma.campaignEvent.create({
      data: {
        campaignId: message.campaignId,
        messageId: message.id,
        organizationId: message.organizationId,
        type,
        at,
        linkIdx,
        client: agent.client,
        os: agent.os,
        machine: verdict.machine,
        machineReason: verdict.reason,
      },
      select: { id: true },
    });
    return row.id;
  }

  async open(message: TrackedMessage, visit: Visit): Promise<void> {
    const at = visit.at ?? new Date();
    const verdict = openVerdict(classifyAgent(visit.userAgent, visit.ip), at, message);
    const updated = await this.prisma.$queryRaw<Array<{ first: boolean }>>`
      UPDATE campaign_messages SET open_count = open_count + 1, opened_at = coalesce(opened_at, ${at}), last_opened_at = greatest(last_opened_at, ${at})
      WHERE id = ${message.id}::uuid
      RETURNING open_count = 1 AS first`;
    await this.insert(message, 'open', at, visit, verdict, null);
    // Webhooks get the first open only: mail apps load the image again and again.
    if (updated[0]?.first) void this.webhooks.message('opened', message, { estimate: true, machine: verdict.machine, machineReason: verdict.reason });
  }

  async click(message: TrackedMessage, linkIdx: number, visit: Visit): Promise<void> {
    const at = visit.at ?? new Date();
    const verdict = clickVerdict(classifyAgent(visit.userAgent, visit.ip), at, message, visit.method);
    await this.prisma.$executeRaw`
      UPDATE campaign_messages SET click_count = click_count + 1, clicked_at = coalesce(clicked_at, ${at}) WHERE id = ${message.id}::uuid`;
    await this.prisma.$executeRaw`UPDATE campaign_links SET clicks = clicks + 1 WHERE campaign_id = ${message.campaignId}::uuid AND idx = ${linkIdx}`;
    const id = await this.insert(message, 'click', at, visit, verdict, linkIdx);
    if (id !== null) await this.flagBurst(message.id, at);
    void this.webhooks.message('clicked', message, { linkIdx, machine: verdict.machine, machineReason: verdict.reason });
  }

  /**
   * A link scanner clicks many links of a message within seconds. Checked
   * after inserting, so two clicks arriving together still see each other:
   * when BURST_LINKS different links were clicked within the window, every
   * click in it is marked as a machine's.
   */
  private async flagBurst(messageId: string, at: Date): Promise<void> {
    const from = new Date(at.getTime() - BURST_WINDOW_MS);
    const to = new Date(at.getTime() + BURST_WINDOW_MS);
    await this.prisma.$executeRaw`
      UPDATE campaign_events e SET machine = true, machine_reason = 'burst'
      WHERE e.message_id = ${messageId}::uuid AND e.type = 'click' AND e.machine = false AND e.at BETWEEN ${from} AND ${to}
        AND (SELECT count(DISTINCT x.link_idx) FROM campaign_events x
             WHERE x.message_id = ${messageId}::uuid AND x.type = 'click' AND x.at BETWEEN ${from} AND ${to}) >= ${BURST_LINKS}`;
  }

  /** Counts a view of the web version. Machines (link checkers) are kept as events but not counted on the message. */
  async webView(message: TrackedMessage, visit: Visit): Promise<void> {
    const at = visit.at ?? new Date();
    const verdict = clickVerdict(classifyAgent(visit.userAgent, visit.ip), at, message, visit.method);
    if (!verdict.machine) {
      await this.prisma.$executeRaw`
        UPDATE campaign_messages SET web_views = web_views + 1, web_viewed_at = coalesce(web_viewed_at, ${at}) WHERE id = ${message.id}::uuid`;
    }
    await this.insert(message, 'web_view', at, visit, verdict, null);
  }
}
