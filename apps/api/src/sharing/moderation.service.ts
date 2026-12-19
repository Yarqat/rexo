import { Inject, Injectable } from '@nestjs/common';
import { ApiError, upstreamUnavailable } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { QUEUE_ID_RE } from '../queue/queue.service';
import type { HeldMessageDto } from './sharing.dto';

const TIMEOUT_MS = 15000;

/** One message in Postfix's hold queue, as the queue agent's GET /held reports it. */
export interface HeldEntry {
  id: string;
  sender: string;
  from: string;
  subject: string;
  size: number;
  arrivedAt: Date | null;
  /** Addresses as the sender wrote them (before group expansion), lowercase. */
  originalRecipients: string[];
}

const unavailable = (): ApiError =>
  upstreamUnavailable(
    'queue_unavailable',
    'Held messages could not be read because the mail server did not answer. Check that the Postfix service is running, then try again.',
  );

const gone = (): ApiError =>
  new ApiError(404, 'not_found', 'This message is no longer waiting. Another moderator may have released or declined it.');

function str(value: unknown, max = 998): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Strips a +extension, so team+urgent@example.org counts as team@example.org. */
function baseAddress(address: string): string {
  const lower = address.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0) return lower;
  const plus = lower.indexOf('+');
  return plus > 0 && plus < at ? lower.slice(0, plus) + lower.slice(at) : lower;
}

export function normalizeHeldEntry(raw: unknown): HeldEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = str(item.queue_id, 40);
  if (!QUEUE_ID_RE.test(id)) return null;
  const arrival = Number(item.arrival_time);
  const originals = Array.isArray(item.original_recipients) ? item.original_recipients : [];
  return {
    id,
    sender: str(item.sender, 320),
    from: str(item.from),
    subject: str(item.subject),
    size: Number(item.message_size) || 0,
    arrivedAt: Number.isFinite(arrival) && arrival > 0 ? new Date(arrival * 1000) : null,
    originalRecipients: originals.filter((r): r is string => typeof r === 'string').map(baseAddress),
  };
}

/**
 * Moderation uses Postfix's own hold queue. The group policy service answers
 * HOLD for a message to a moderated group from anyone but a moderator, so
 * the message waits, intact, inside Postfix. Releasing it lets Postfix
 * deliver it as if it had never stopped; declining deletes it. The queue
 * agent in the Postfix container does both.
 */
@Injectable()
export class ModerationService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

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
    if (response.status === 404) throw gone();
    if (!response.ok) {
      log('warn', 'Queue agent answered with an error.', { status: response.status });
      throw unavailable();
    }
    return response;
  }

  async held(): Promise<HeldEntry[]> {
    const response = await this.call('GET', '/held');
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw unavailable();
    }
    if (!Array.isArray(body)) throw unavailable();
    return body.map(normalizeHeldEntry).filter((e): e is HeldEntry => e !== null);
  }

  /** Held messages addressed to any of these groups, oldest first. */
  async heldFor(groups: Array<{ id: string; address: string }>): Promise<HeldMessageDto[]> {
    if (groups.length === 0) return [];
    const byAddress = new Map(groups.map((g) => [g.address, g]));
    const items: HeldMessageDto[] = [];
    for (const entry of await this.held()) {
      const group = entry.originalRecipients.map((r) => byAddress.get(r)).find((g) => g !== undefined);
      if (!group) continue;
      items.push({
        id: entry.id,
        groupId: group.id,
        groupAddress: group.address,
        sender: entry.sender,
        from: entry.from,
        subject: entry.subject,
        size: entry.size,
        arrivedAt: entry.arrivedAt,
      });
    }
    items.sort((a, b) => (a.arrivedAt?.getTime() ?? 0) - (b.arrivedAt?.getTime() ?? 0));
    return items;
  }

  /** Throws 404 unless the message is held and addressed to this group, so nobody can release other mail. */
  async requireHeldFor(group: { address: string }, queueId: string): Promise<HeldEntry> {
    if (!QUEUE_ID_RE.test(queueId)) throw gone();
    const entry = (await this.held()).find((e) => e.id === queueId);
    if (!entry || !entry.originalRecipients.includes(group.address)) throw gone();
    return entry;
  }

  async release(queueId: string): Promise<void> {
    await this.call('POST', `/queue/${queueId}/release`);
  }

  async decline(queueId: string): Promise<void> {
    await this.call('DELETE', `/queue/${queueId}`);
  }
}
