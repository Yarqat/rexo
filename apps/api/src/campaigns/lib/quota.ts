import type { Prisma } from '@prisma/client';
import type Redis from 'ioredis';
import type { PrismaService } from '../../infra/prisma.service';
import type { MailboxProvider } from './addresses';

/**
 * The sending domain's shared limits, for senders other than the campaign
 * engine (workflows). They use the very same counters as campaigns: the
 * daily cap row in campaign_domain_days (provider "all"), the per-provider
 * daily rows the warm-up reads, and the per-minute pace keys in Redis. So a
 * campaign and a workflow on one domain share one daily limit, one warm-up
 * schedule and one pace per provider.
 *
 * Keep these in step with the private copies in engine.service.ts.
 */

type Db = PrismaService | Prisma.TransactionClient;

/** Reserves one message of today's cap. False when the cap is used up. */
export async function reserveDaily(db: Db, domainId: string, day: string, cap: number): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ sent: number }>>`
    INSERT INTO campaign_domain_days (sending_domain_id, day, provider, sent)
    VALUES (${domainId}::uuid, ${day}, 'all', 1)
    ON CONFLICT (sending_domain_id, day, provider)
    DO UPDATE SET sent = campaign_domain_days.sent + 1 WHERE campaign_domain_days.sent < ${cap}
    RETURNING sent`;
  return rows.length > 0;
}

/** Gives back a reservation for a message that did not go. */
export async function releaseDaily(db: Db, domainId: string, day: string): Promise<void> {
  await db.campaignDomainDay.updateMany({
    where: { sendingDomainId: domainId, day, provider: 'all', sent: { gt: 0 } },
    data: { sent: { decrement: 1 } },
  });
}

/** Counts a sent message for its provider (warm-up and slow-down figures). */
export async function countProviderSent(db: Db, domainId: string, day: string, provider: MailboxProvider): Promise<void> {
  await db.$executeRaw`
    INSERT INTO campaign_domain_days (sending_domain_id, day, provider, sent)
    VALUES (${domainId}::uuid, ${day}, ${provider}, 1)
    ON CONFLICT (sending_domain_id, day, provider) DO UPDATE SET sent = campaign_domain_days.sent + 1`;
}

/** Counts a delivery report against the day the message was sent. */
export async function countReport(
  db: Db,
  domainId: string,
  day: string,
  provider: string,
  counter: 'delivered' | 'deferred' | 'bounced' | 'complained',
): Promise<void> {
  for (const p of ['all', provider]) {
    await db.campaignDomainDay.upsert({
      where: { sendingDomainId_day_provider: { sendingDomainId: domainId, day, provider: p } },
      create: { sendingDomainId: domainId, day, provider: p, [counter]: 1 },
      update: { [counter]: { increment: 1 } },
    });
  }
}

/** Redis key counting one minute's messages to one provider from one sending domain. */
export function paceKey(domainId: string, provider: MailboxProvider, minute: number): string {
  return `campaigns:pace:${domainId}:${provider}:${minute}`;
}

export async function paceUsed(redis: Redis, domainId: string, provider: MailboxProvider, minute: number): Promise<number> {
  return Number((await redis.get(paceKey(domainId, provider, minute))) ?? 0);
}

export async function paceCount(redis: Redis, domainId: string, provider: MailboxProvider, minute: number): Promise<void> {
  const key = paceKey(domainId, provider, minute);
  await redis.multi().incr(key).expire(key, 120).exec();
}
