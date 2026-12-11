import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma, WebhookDelivery, WebhookEndpoint } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { randomToken } from '../../common/crypto';
import { log } from '../../common/logger';
import { type AppConfig, CONFIG } from '../../config/config';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { JobsService } from '../../jobs/jobs.service';
import { WEBHOOK_NETWORK, type WebhookNetworkPolicy } from './address-policy';
import { matchesEventType } from './event-types';
import { sendWebhook } from './webhook-sender';
import { WebhooksService } from './webhooks.service';

export const WEBHOOK_TICK_QUEUE = 'rexo:webhooks:tick';
export const CURSOR_KEY = 'identity.webhooks.cursor';
const TICK_EVERY_MS = 10_000;
/**
 * `events.created_at` is the time the emitting transaction started, so a
 * slow transaction can commit an event older than ones already read. Each
 * run reads this far behind the cursor again; queueing is idempotent.
 */
const LOOKBACK_MS = 2 * 60 * 1000;
const EVENTS_PER_RUN = 500;
const DELIVERIES_PER_ENDPOINT_PER_RUN = 25;
const ENDPOINTS_IN_PARALLEL = 4;
const LOCK_TTL_MS = 5 * 60 * 1000;
/** Seconds before attempt n+1 after n failed attempts; the last value repeats. */
export const RETRY_DELAYS_SECONDS = [60, 300, 900, 3600, 3 * 3600, 6 * 3600, 12 * 3600];
/** An endpoint is turned off when it has failed this long and at least this often in a row. */
export const DISABLE_AFTER_MS = 3 * 24 * 3600 * 1000;
export const DISABLE_AFTER_FAILURES = 8;

export function retryDelaySeconds(failedAttempts: number): number {
  const i = Math.min(Math.max(failedAttempts, 1), RETRY_DELAYS_SECONDS.length) - 1;
  return RETRY_DELAYS_SECONDS[i] as number;
}

interface Cursor {
  at: string;
}

export interface RunSummary {
  queued: number;
  delivered: number;
  failed: number;
  disabled: number;
}

/**
 * Reads new rows from `events`, queues one delivery per matching enabled
 * endpoint, and sends due deliveries. Runs every ten seconds as a BullMQ
 * job (one at a time across processes, by a Redis lock).
 *
 * Guarantees: at least once (a crash after sending but before recording
 * sends again; receivers dedupe on X-Rexo-Event-Id); in event order per
 * endpoint (a failing delivery holds back the later ones to the same
 * endpoint until it succeeds or the endpoint is turned off).
 */
@Injectable()
export class WebhooksDispatcher implements OnModuleInit {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(WEBHOOK_NETWORK) private readonly network: WebhookNetworkPolicy,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhooksService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      this.jobs.process(WEBHOOK_TICK_QUEUE, async () => this.runOnce(), { concurrency: 1 });
      await this.jobs
        .queue(WEBHOOK_TICK_QUEUE)
        .upsertJobScheduler('webhooks-tick', { every: TICK_EVERY_MS }, { name: 'tick', opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 } });
    } catch (err) {
      // Webhooks wait until Redis is back; nothing else depends on them.
      log('warn', 'Webhook delivery could not be scheduled.', { err });
    }
  }

  /** One full pass. Safe to call at any time; concurrent calls wait for each other. */
  async runOnce(now: Date = new Date()): Promise<RunSummary> {
    const token = randomToken(12);
    const lockKey = 'identity:webhooks:lock';
    const deadline = Date.now() + 30_000;
    while ((await this.redis.client.set(lockKey, token, 'PX', LOCK_TTL_MS, 'NX')) !== 'OK') {
      if (Date.now() > deadline) return { queued: 0, delivered: 0, failed: 0, disabled: 0 };
      await new Promise((r) => setTimeout(r, 100));
    }
    try {
      const queued = await this.enqueue(now);
      const sent = await this.deliverDue();
      return { queued, ...sent };
    } finally {
      // Release only our own lock.
      await this.redis.client.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        lockKey,
        token,
      );
    }
  }

  private async readCursor(now: Date): Promise<Date> {
    const row = await this.prisma.setting.findUnique({ where: { key: CURSOR_KEY } });
    const at = (row?.value as Cursor | undefined)?.at;
    if (at && !Number.isNaN(Date.parse(at))) return new Date(at);
    // First run on this server: start from now rather than sending history.
    await this.writeCursor(now);
    return now;
  }

  private async writeCursor(at: Date): Promise<void> {
    const value = { at: at.toISOString() } as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: CURSOR_KEY }, create: { key: CURSOR_KEY, value }, update: { value } });
  }

  /** Queues deliveries for new events. Returns how many deliveries were added. */
  async enqueue(now: Date = new Date()): Promise<number> {
    const cursor = await this.readCursor(now);
    const endpoints = await this.prisma.webhookEndpoint.findMany({ where: { enabled: true } });
    const fresh = await this.prisma.event.findMany({
      where: { createdAt: { gt: cursor } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: EVENTS_PER_RUN,
    });
    const late = await this.prisma.event.findMany({
      where: { createdAt: { gt: new Date(cursor.getTime() - LOOKBACK_MS), lte: cursor } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: EVENTS_PER_RUN * 4,
    });
    let queued = 0;
    if (endpoints.length > 0) {
      const rows: Prisma.WebhookDeliveryCreateManyInput[] = [];
      for (const event of [...late, ...fresh]) {
        for (const endpoint of endpoints) {
          if (!this.wants(endpoint, event)) continue;
          rows.push({
            endpointId: endpoint.id,
            eventId: event.id,
            eventType: event.type,
            eventCreatedAt: event.createdAt,
            payload: {
              id: event.id,
              type: event.type,
              createdAt: event.createdAt.toISOString(),
              organizationId: event.organizationId,
              domainId: event.domainId,
              data: event.data as Prisma.InputJsonValue,
            },
            nextAttemptAt: now,
          });
        }
      }
      for (let i = 0; i < rows.length; i += 500) {
        queued += (await this.prisma.webhookDelivery.createMany({ data: rows.slice(i, i + 500), skipDuplicates: true })).count;
      }
    }
    const last = fresh[fresh.length - 1];
    if (last) await this.writeCursor(last.createdAt);
    return queued;
  }

  private wants(endpoint: WebhookEndpoint, event: { type: string; organizationId: string | null; createdAt: Date }): boolean {
    // An endpoint receives what happened after it was added, not the backlog.
    if (event.createdAt.getTime() < endpoint.createdAt.getTime()) return false;
    if (endpoint.organizationId !== null && event.organizationId !== endpoint.organizationId) return false;
    return matchesEventType(endpoint.eventTypes, event.type);
  }

  /** Sends what is due, endpoint by endpoint, a few endpoints at a time. */
  async deliverDue(): Promise<Omit<RunSummary, 'queued'>> {
    const due = await this.prisma.webhookDelivery.findMany({
      where: { status: 'pending', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }] },
      select: { endpointId: true },
      distinct: ['endpointId'],
    });
    const endpointIds = due.map((d) => d.endpointId);
    const summary = { delivered: 0, failed: 0, disabled: 0 };
    for (let i = 0; i < endpointIds.length; i += ENDPOINTS_IN_PARALLEL) {
      const batch = endpointIds.slice(i, i + ENDPOINTS_IN_PARALLEL);
      const results = await Promise.all(batch.map((id) => this.deliverForEndpoint(id)));
      for (const r of results) {
        summary.delivered += r.delivered;
        summary.failed += r.failed;
        summary.disabled += r.disabled;
      }
    }
    return summary;
  }

  private async deliverForEndpoint(endpointId: string): Promise<Omit<RunSummary, 'queued'>> {
    const result = { delivered: 0, failed: 0, disabled: 0 };
    const endpoint = await this.prisma.webhookEndpoint.findUnique({ where: { id: endpointId } });
    if (!endpoint || !endpoint.enabled) return result;
    // In event order. The head of the line decides: if it is not due yet
    // (waiting for its retry), nothing behind it goes out either.
    const pending = await this.prisma.webhookDelivery.findMany({
      where: { endpointId, status: 'pending' },
      orderBy: [{ eventCreatedAt: 'asc' }, { eventId: 'asc' }],
      take: DELIVERIES_PER_ENDPOINT_PER_RUN,
    });
    let secret: string;
    try {
      secret = this.webhooks.openSecret(endpoint);
    } catch (err) {
      log('error', 'A webhook secret could not be decrypted.', { endpointId, err });
      return result;
    }
    let current = endpoint;
    for (const delivery of pending) {
      if (delivery.nextAttemptAt && delivery.nextAttemptAt.getTime() > Date.now()) break;
      const ok = await this.attempt(current, delivery, secret);
      if (ok) {
        result.delivered += 1;
        if (current.consecutiveFailures > 0 || current.failingSince) {
          current = await this.prisma.webhookEndpoint.update({
            where: { id: current.id },
            data: { consecutiveFailures: 0, failingSince: null },
          });
        }
        continue;
      }
      result.failed += 1;
      const disabled = await this.recordFailure(current);
      if (disabled) result.disabled += 1;
      break;
    }
    return result;
  }

  private async attempt(endpoint: WebhookEndpoint, delivery: WebhookDelivery, secret: string): Promise<boolean> {
    const body = JSON.stringify(delivery.payload);
    const res = await sendWebhook(
      this.network,
      endpoint.url,
      secret,
      { 'X-Rexo-Event': delivery.eventType, 'X-Rexo-Event-Id': delivery.eventId, 'X-Rexo-Delivery': delivery.id },
      body,
    );
    const attempts = delivery.attempts + 1;
    if (res.ok) {
      await this.prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: 'delivered', attempts, lastStatusCode: res.statusCode, lastError: null, deliveredAt: new Date(), nextAttemptAt: null },
      });
      return true;
    }
    await this.prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        attempts,
        lastStatusCode: res.statusCode,
        lastError: (res.error ?? 'Delivery failed.').slice(0, 500),
        nextAttemptAt: new Date(Date.now() + retryDelaySeconds(attempts) * 1000),
      },
    });
    return false;
  }

  /** Counts a failure for the endpoint; turns it off after sustained failure. Returns true when it did. */
  private async recordFailure(endpoint: WebhookEndpoint): Promise<boolean> {
    const failingSince = endpoint.failingSince ?? new Date();
    const consecutiveFailures = endpoint.consecutiveFailures + 1;
    const sustained = consecutiveFailures >= DISABLE_AFTER_FAILURES && Date.now() - failingSince.getTime() >= DISABLE_AFTER_MS;
    if (!sustained) {
      await this.prisma.webhookEndpoint.update({ where: { id: endpoint.id }, data: { consecutiveFailures, failingSince } });
      return false;
    }
    const last = await this.prisma.webhookDelivery.findFirst({
      where: { endpointId: endpoint.id, lastError: { not: null } },
      orderBy: { nextAttemptAt: 'desc' },
      select: { lastError: true },
    });
    const reason =
      `Turned off on ${new Date().toISOString().slice(0, 10)} because deliveries kept failing for more than three days` +
      (last?.lastError ? `. Last problem: ${last.lastError}` : '.') +
      ' Fix the receiving end, turn the webhook back on, then resend what was missed.';
    await this.prisma.$transaction(async (tx) => {
      await tx.webhookEndpoint.update({
        where: { id: endpoint.id },
        data: { enabled: false, disabledReason: reason.slice(0, 1000), disabledAt: new Date(), consecutiveFailures, failingSince },
      });
      // What was still waiting is given up on; it can be resent one by one.
      await tx.webhookDelivery.updateMany({
        where: { endpointId: endpoint.id, status: 'pending' },
        data: { status: 'failed', nextAttemptAt: null },
      });
      await this.audit.record(
        {
          action: 'webhook.disabled',
          actorLabel: 'system',
          targetType: 'webhook',
          targetId: endpoint.id,
          target: endpoint.url,
          organizationId: endpoint.organizationId,
          details: { consecutiveFailures },
        },
        {},
        tx,
      );
      await this.events.emit(
        'webhook.disabled',
        { webhookId: endpoint.id, url: endpoint.url, reason },
        { organizationId: endpoint.organizationId },
        tx,
      );
    });
    log('warn', 'A webhook was turned off after failing for too long.', { endpointId: endpoint.id, version: this.config.version });
    return true;
  }
}
