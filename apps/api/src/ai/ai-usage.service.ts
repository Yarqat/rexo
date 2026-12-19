import { Injectable } from '@nestjs/common';
import { tooManyRequests } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import type { AiLimitValuesDto } from './ai.dto';

/** Settings key holding the limits for organisations without their own. */
export const DEFAULT_LIMITS_KEY = 'ai.default_limits';
/** Used until the owner sets server defaults: generous for a small office, a ceiling for mistakes. */
export const BUILT_IN_DEFAULT_LIMITS: AiLimitValuesDto = { monthlyRequests: 1000, monthlyTokens: 2_000_000 };

export interface EffectiveLimits extends AiLimitValuesDto {
  usesDefault: boolean;
}

/** The first day of the month `at` falls in, UTC, as stored in ai_usage.month. */
export function monthStart(at: Date = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** "2026-12" for a month start. */
export function monthLabel(month: Date): string {
  return month.toISOString().slice(0, 7);
}

/** Seconds until the next month starts (UTC), for Retry-After. */
export function secondsUntilNextMonth(at: Date = new Date()): number {
  const next = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - at.getTime()) / 1000));
}

function asLimit(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

export function readDefaultLimits(value: unknown): AiLimitValuesDto {
  if (!value || typeof value !== 'object') return { ...BUILT_IN_DEFAULT_LIMITS };
  const v = value as Record<string, unknown>;
  return { monthlyRequests: asLimit(v.monthlyRequests), monthlyTokens: asLimit(v.monthlyTokens) };
}

export interface UsageScope {
  organizationId: string;
  domainId: string;
  domainName: string;
}

export interface MonthTotals {
  requests: number;
  tokens: number;
}

/**
 * Monthly limits per organisation, enforced here and nowhere else.
 *
 * A request is counted before it is sent (so two at once cannot both slip
 * under the request limit) and handed back if the provider fails. The token
 * limit is checked before each request against what has been used so far;
 * the request that crosses it is allowed to finish, so the total can end up
 * above the limit by at most one request's tokens.
 */
@Injectable()
export class AiUsageService {
  constructor(private readonly prisma: PrismaService) {}

  async defaultLimits(): Promise<AiLimitValuesDto> {
    const row = await this.prisma.setting.findUnique({ where: { key: DEFAULT_LIMITS_KEY } });
    return row ? readDefaultLimits(row.value) : { ...BUILT_IN_DEFAULT_LIMITS };
  }

  async limitsFor(organizationId: string, defaults?: AiLimitValuesDto): Promise<EffectiveLimits> {
    const own = await this.prisma.aiOrgLimit.findUnique({ where: { organizationId } });
    if (own) {
      return {
        monthlyRequests: own.monthlyRequests,
        monthlyTokens: own.monthlyTokens === null ? null : Number(own.monthlyTokens),
        usesDefault: false,
      };
    }
    return { ...(defaults ?? (await this.defaultLimits())), usesDefault: true };
  }

  async totals(organizationId: string, month: Date = monthStart()): Promise<MonthTotals> {
    const rows = await this.prisma.$queryRaw<Array<{ requests: bigint | null; tokens: bigint | null }>>`
      SELECT SUM("requests")::bigint AS "requests", SUM("input_tokens" + "output_tokens")::bigint AS "tokens"
      FROM "ai_usage" WHERE "organization_id" = ${organizationId}::uuid AND "month" = ${month}::date`;
    const row = rows[0];
    return { requests: Number(row?.requests ?? 0), tokens: Number(row?.tokens ?? 0) };
  }

  /** Counts one request, or refuses with 429 when a monthly limit is reached. */
  async reserve(scope: UsageScope, now: Date = new Date()): Promise<void> {
    const month = monthStart(now);
    const limits = await this.limitsFor(scope.organizationId);
    const retry = secondsUntilNextMonth(now);
    if (limits.monthlyTokens !== null || limits.monthlyRequests !== null) {
      const before = await this.totals(scope.organizationId, month);
      if (limits.monthlyTokens !== null && before.tokens >= limits.monthlyTokens) {
        throw tooManyRequests(
          'Your organisation has used its AI drafting allowance for this month. It starts again on the 1st; your administrator can raise the limit.',
          retry,
          'ai_limit_reached',
        );
      }
    }
    await this.prisma.$executeRaw`
      INSERT INTO "ai_usage" ("organization_id", "domain_id", "domain_name", "month", "requests", "updated_at")
      VALUES (${scope.organizationId}::uuid, ${scope.domainId}::uuid, ${scope.domainName}, ${month}::date, 1, now())
      ON CONFLICT ("organization_id", "domain_id", "month")
      DO UPDATE SET "requests" = "ai_usage"."requests" + 1, "domain_name" = EXCLUDED."domain_name", "updated_at" = now()`;
    if (limits.monthlyRequests !== null) {
      const after = await this.totals(scope.organizationId, month);
      if (after.requests > limits.monthlyRequests) {
        await this.adjust(scope, month, { requests: -1 });
        throw tooManyRequests(
          'Your organisation has used its AI drafting requests for this month. They start again on the 1st; your administrator can raise the limit.',
          retry,
          'ai_limit_reached',
        );
      }
    }
  }

  /** Adds the tokens a finished request used. */
  async recordSuccess(scope: UsageScope, inputTokens: number, outputTokens: number, now: Date = new Date()): Promise<void> {
    await this.adjust(scope, monthStart(now), { inputTokens, outputTokens });
  }

  /** A request the provider did not answer is handed back and counted as failed instead. */
  async recordFailure(scope: UsageScope, now: Date = new Date()): Promise<void> {
    await this.adjust(scope, monthStart(now), { requests: -1, failedRequests: 1 });
  }

  private async adjust(
    scope: UsageScope,
    month: Date,
    change: { requests?: number; failedRequests?: number; inputTokens?: number; outputTokens?: number },
  ): Promise<void> {
    const requests = change.requests ?? 0;
    const failed = change.failedRequests ?? 0;
    const input = BigInt(Math.max(0, Math.round(change.inputTokens ?? 0)));
    const output = BigInt(Math.max(0, Math.round(change.outputTokens ?? 0)));
    await this.prisma.$executeRaw`
      UPDATE "ai_usage" SET
        "requests" = GREATEST(0, "requests" + ${requests}),
        "failed_requests" = "failed_requests" + ${failed},
        "input_tokens" = "input_tokens" + ${input},
        "output_tokens" = "output_tokens" + ${output},
        "updated_at" = now()
      WHERE "organization_id" = ${scope.organizationId}::uuid AND "domain_id" = ${scope.domainId}::uuid AND "month" = ${month}::date`;
  }
}
