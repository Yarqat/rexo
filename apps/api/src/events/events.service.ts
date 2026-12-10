import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { log, redact } from '../common/logger';
import { PrismaService } from '../infra/prisma.service';

/** Which tenant an event belongs to. Leave both out for server-wide events. */
export interface EventScope {
  organizationId?: string | null;
  domainId?: string | null;
}

/** Plain JSON describing what happened. Never put passwords, tokens or keys here. */
export type EventData = Record<string, unknown>;

type Db = PrismaService | Prisma.TransactionClient;

/** `<area>.<past-tense verb>`, lowercase, e.g. `domain.verified` or `campaign.sent`. */
export const EVENT_TYPE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * Records user-visible state changes in the `events` table. Webhooks and
 * activity views read that table; code that emits does not need to know who
 * listens.
 */
@Injectable()
export class EventsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores one event. Pass the transaction client as `db` when the change
   * itself is made in a transaction, so the event exists exactly when the
   * change does. Values under secret-looking keys are redacted, as in logs.
   */
  async emit(type: string, data: EventData, scope: EventScope = {}, db: Db = this.prisma): Promise<void> {
    if (!EVENT_TYPE_RE.test(type)) throw new Error(`Event type "${type}" must look like "area.verb".`);
    await db.event.create({
      data: {
        type,
        organizationId: scope.organizationId ?? null,
        domainId: scope.domainId ?? null,
        data: redact(data) as Prisma.InputJsonValue,
      },
    });
  }

  /** For events that must not fail the request if they cannot be written. Logs instead. */
  async emitQuietly(type: string, data: EventData, scope: EventScope = {}): Promise<void> {
    try {
      await this.emit(type, data, scope);
    } catch (err) {
      log('error', 'Could not record an event.', { type, err });
    }
  }
}
