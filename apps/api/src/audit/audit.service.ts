import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { type Actor } from '../auth/actor';
import { log, redact } from '../common/logger';
import { PrismaService } from '../infra/prisma.service';

export interface AuditContext {
  ip?: string | null;
  requestId?: string | null;
}

export interface AuditEntry {
  /** dot.separated verb, e.g. `mailbox.create`. */
  action: string;
  actor?: Actor | null;
  /** Used when there is no signed-in actor (setup, failed sign-in). */
  actorLabel?: string;
  /** Admin id when it is known but no Actor exists yet (a successful sign-in). */
  actorId?: string;
  targetType?: string;
  targetId?: string;
  /** Human-readable target, e.g. `hana@example.org`. */
  target?: string;
  organizationId?: string | null;
  details?: Record<string, unknown>;
}

type Db = PrismaService | Prisma.TransactionClient;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records a state change. Pass the transaction client when the change is
   * made in a transaction so the audit row commits or rolls back with it.
   */
  async record(entry: AuditEntry, ctx: AuditContext = {}, db: Db = this.prisma): Promise<void> {
    await db.auditEvent.create({
      data: {
        actorId: entry.actor?.adminId ?? entry.actorId ?? null,
        actor: entry.actor?.email ?? entry.actorLabel ?? 'system',
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        target: entry.target ?? '',
        organizationId: entry.organizationId ?? null,
        ip: ctx.ip ?? null,
        requestId: ctx.requestId ?? null,
        // Details pass through the same redaction as logs, so a password or
        // token can never be written here by mistake.
        details: entry.details ? (redact(entry.details) as Prisma.InputJsonValue) : undefined,
      },
    });
  }

  /** For events where losing the audit row must not fail the request (e.g. a failed sign-in). */
  async recordQuietly(entry: AuditEntry, ctx: AuditContext = {}): Promise<void> {
    try {
      await this.record(entry, ctx);
    } catch (err) {
      log('error', 'Could not write an audit event.', { action: entry.action, err });
    }
  }
}
