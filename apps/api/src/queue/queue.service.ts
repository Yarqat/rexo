import { Inject, Injectable } from '@nestjs/common';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { ApiError, upstreamUnavailable } from '../common/errors';
import { log } from '../common/logger';
import { type ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { type AppConfig, CONFIG } from '../config/config';
import type { QueueItemDto, QueueListDto } from './queue.dto';

/** Same pattern the queue agent enforces (CONTRACTS.md section 6). */
export const QUEUE_ID_RE = /^[A-F0-9]{6,20}$/;
const TIMEOUT_MS = 8000;

const unavailable = (): ApiError =>
  upstreamUnavailable(
    'queue_unavailable',
    'The mail queue could not be reached. Check that the Postfix service is running, then try again.',
  );

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Turns one `postqueue -j` object into the API's shape, ignoring anything unexpected. */
export function normalizeQueueItem(raw: unknown): QueueItemDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = asString(item.queue_id);
  if (!id) return null;
  const recipients = (Array.isArray(item.recipients) ? item.recipients : [])
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object')
    .map((r) => ({ address: asString(r.address), delayReason: asString(r.delay_reason) || null }));
  const arrival = typeof item.arrival_time === 'number' ? item.arrival_time : Number(item.arrival_time);
  return {
    id,
    queueName: asString(item.queue_name),
    sender: asString(item.sender),
    recipients,
    size: typeof item.message_size === 'number' ? item.message_size : Number(item.message_size) || 0,
    arrivedAt: Number.isFinite(arrival) && arrival > 0 ? new Date(arrival * 1000) : null,
    reason: recipients.find((r) => r.delayReason)?.delayReason ?? null,
  };
}

@Injectable()
export class QueueService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private async call(method: 'GET' | 'POST' | 'DELETE', path: string): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.config.queueAgentUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.config.queueAgentToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      log('warn', 'Queue agent did not answer.', { err });
      throw unavailable();
    }
    if (response.status === 404) {
      throw new ApiError(404, 'not_found', 'This message is no longer in the queue. It may have been delivered or removed.');
    }
    if (!response.ok) {
      log('warn', 'Queue agent answered with an error.', { status: response.status });
      throw unavailable();
    }
    return response;
  }

  /** Every queued message, or null when the agent cannot be reached. */
  async sizeOrNull(): Promise<number | null> {
    try {
      return (await this.fetchAll()).length;
    } catch {
      return null;
    }
  }

  private async fetchAll(): Promise<QueueItemDto[]> {
    const response = await this.call('GET', '/queue');
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw unavailable();
    }
    if (!Array.isArray(body)) throw unavailable();
    return body.map(normalizeQueueItem).filter((item): item is QueueItemDto => item !== null);
  }

  async list(query: ListQueryDto): Promise<QueueListDto> {
    const p = paging(query);
    let items = await this.fetchAll();
    if (p.q) {
      const q = p.q.toLowerCase();
      items = items.filter(
        (item) =>
          item.id.toLowerCase().includes(q) ||
          item.sender.toLowerCase().includes(q) ||
          item.recipients.some((r) => r.address.toLowerCase().includes(q)),
      );
    }
    // Oldest first: the messages that have waited longest are the ones to look at.
    items.sort((a, b) => (a.arrivedAt?.getTime() ?? 0) - (b.arrivedAt?.getTime() ?? 0));
    return pageOf(items.slice(p.skip, p.skip + p.take), items.length, p);
  }

  async flush(actor: Actor, ctx: AuditContext): Promise<void> {
    await this.call('POST', '/queue/flush');
    await this.audit.record({ action: 'queue.flush', actor, targetType: 'queue', target: 'all messages' }, ctx);
  }

  private checkId(id: string): string {
    if (!QUEUE_ID_RE.test(id)) {
      throw new ApiError(404, 'not_found', 'This message is no longer in the queue. It may have been delivered or removed.');
    }
    return id;
  }

  async retry(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    await this.call('POST', `/queue/${this.checkId(id)}/retry`);
    await this.audit.record({ action: 'queue.retry', actor, targetType: 'queue_message', targetId: id, target: id }, ctx);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    await this.call('DELETE', `/queue/${this.checkId(id)}`);
    await this.audit.record({ action: 'queue.delete', actor, targetType: 'queue_message', targetId: id, target: id }, ctx);
  }
}
