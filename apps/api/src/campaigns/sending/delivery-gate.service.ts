import { Injectable } from '@nestjs/common';
import type { Campaign, CampaignMessage, Prisma } from '@prisma/client';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { clock, describeLocal, quietUntil } from '../lib/schedule';
import { CampaignSettingsService } from './settings.service';

/** What a campaign's tick may do now. */
export type Gate = { proceed: true; budget: number; limited: boolean } | { proceed: false; next: number; waiting: string };

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;

type GateCampaign = Pick<Campaign, 'id' | 'organizationId' | 'localDelivery' | 'timeZone' | 'maxPerHour' | 'spreadHours' | 'totalRecipients' | 'frequencyCapHours' | 'resendOfId'>;

/** The hourly limit a campaign's speed setting gives, or null when it has none. */
export function hourlyLimit(c: Pick<Campaign, 'maxPerHour' | 'spreadHours' | 'totalRecipients'>): number | null {
  if (c.maxPerHour) return c.maxPerHour;
  if (c.spreadHours) return Math.max(1, Math.ceil(c.totalRecipients / c.spreadHours));
  return null;
}

/**
 * The campaign's own sending rules, checked at each tick on top of the
 * domain's daily limit and the provider pace: the organisation's quiet
 * hours, the campaign's speed (counted per minute in Redis, against the
 * tick's clock, and never more than the limit in any 60 minutes), messages
 * that wait for the person's own time zone, and the frequency cap for
 * people who got another campaign since sending started.
 */
@Injectable()
export class DeliveryGate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly settings: CampaignSettingsService,
  ) {}

  private speedKey(campaignId: string, minute: number): string {
    return `campaigns:speed:${campaignId}:${minute}`;
  }

  async before(campaign: GateCampaign, now: Date): Promise<Gate> {
    // Delivery in each person's time zone applies quiet hours on each
    // person's own clock instead: their send_after is placed outside them
    // (audience.service.ts) and the engine re-checks each message as it goes.
    // Quiet hours in the campaign's zone must not hold those messages back.
    if (!campaign.localDelivery) {
      const org = await this.settings.of(campaign.organizationId);
      if (org.quietHoursEnabled) {
        const until = quietUntil(now, { zone: campaign.timeZone, start: org.quietStart, end: org.quietEnd });
        if (until) {
          return {
            proceed: false,
            next: until.getTime() - now.getTime() + 1_000,
            waiting: `Quiet hours: no campaign mail between ${clock(org.quietStart)} and ${clock(org.quietEnd)} (${campaign.timeZone}). Sending carries on at ${describeLocal(until, campaign.timeZone)}.`,
          };
        }
      }
    }
    const limit = hourlyLimit(campaign);
    if (limit === null) return { proceed: true, budget: Number.POSITIVE_INFINITY, limited: false };
    const minute = Math.floor(now.getTime() / MINUTE_MS);
    const keys = Array.from({ length: HOUR_MINUTES }, (_v, i) => this.speedKey(campaign.id, minute - HOUR_MINUTES + 1 + i));
    const counts = (await this.redis.client.mget(...keys)).map((v) => Number(v ?? 0));
    const usedHour = counts.reduce((n, c) => n + c, 0);
    const usedMinute = counts[HOUR_MINUTES - 1] ?? 0;
    const perMinute = Math.max(1, Math.ceil(limit / HOUR_MINUTES));
    const budget = Math.min(perMinute - usedMinute, limit - usedHour);
    if (budget > 0) return { proceed: true, budget, limited: true };
    const speed = campaign.maxPerHour ? `at most ${campaign.maxPerHour} messages an hour` : `spread evenly over ${campaign.spreadHours} hours (about ${limit} an hour)`;
    let wait = MINUTE_MS - (now.getTime() % MINUTE_MS) + 500;
    if (usedHour >= limit) {
      // Wait until enough of the last hour's messages have dropped out of it.
      let freed = 0;
      for (let i = 0; i < HOUR_MINUTES; i += 1) {
        freed += counts[i] ?? 0;
        if (usedHour - freed < limit) {
          wait = Math.max(wait, (minute - HOUR_MINUTES + 1 + i + HOUR_MINUTES) * MINUTE_MS - now.getTime() + 500);
          break;
        }
      }
    }
    return { proceed: false, next: wait, waiting: `This campaign is set to send ${speed}. Sending carries on by itself.` };
  }

  /** Counts one message against the campaign's speed. */
  async sent(campaign: GateCampaign, now: Date): Promise<void> {
    if (hourlyLimit(campaign) === null) return;
    const key = this.speedKey(campaign.id, Math.floor(now.getTime() / MINUTE_MS));
    await this.redis.client.multi().incr(key).expire(key, 2 * 3600).exec();
  }

  /** Queued messages that may go now (not waiting for the person's time zone). */
  due(now: Date): Prisma.CampaignMessageWhereInput {
    return { OR: [{ sendAfter: null }, { sendAfter: { lte: now } }] };
  }

  /** When nothing is due yet: how long until the next person's time comes. Null when nothing waits. */
  async later(campaign: Pick<Campaign, 'id' | 'timeZone'>, now: Date): Promise<{ next: number; waiting: string } | null> {
    const next = await this.prisma.campaignMessage.findFirst({
      where: { campaignId: campaign.id, status: 'queued', sendAfter: { gt: now } },
      orderBy: { sendAfter: 'asc' },
      select: { sendAfter: true },
    });
    if (!next?.sendAfter) return null;
    const left = await this.prisma.campaignMessage.count({ where: { campaignId: campaign.id, status: 'queued', sendAfter: { gt: now } } });
    return {
      next: next.sendAfter.getTime() - now.getTime() + 500,
      waiting: `Delivering in each person's time zone: ${left} ${left === 1 ? 'message waits' : 'messages wait'} for the chosen time where the person lives. The next goes at ${describeLocal(next.sendAfter, campaign.timeZone)}.`,
    };
  }

  /** Addresses in this batch that got another campaign, or a workflow email, of the organisation within the cap since sending started. */
  async capped(campaign: GateCampaign, batch: Pick<CampaignMessage, 'email'>[], now: Date): Promise<Set<string>> {
    if (campaign.frequencyCapHours <= 0 || batch.length === 0) return new Set();
    const since = new Date(now.getTime() - campaign.frequencyCapHours * 3_600_000);
    const emails = batch.map((m) => m.email);
    const [campaigns, workflows] = await Promise.all([
      this.prisma.campaignMessage.findMany({
        where: {
          organizationId: campaign.organizationId,
          email: { in: emails },
          status: 'sent',
          sentAt: { gt: since },
          campaignId: { notIn: [campaign.id, ...(campaign.resendOfId ? [campaign.resendOfId] : [])] },
        },
        select: { email: true },
        distinct: ['email'],
      }),
      this.prisma.campaignWorkflowMessage.findMany({
        where: { organizationId: campaign.organizationId, email: { in: emails }, status: 'sent', sentAt: { gt: since } },
        select: { email: true },
        distinct: ['email'],
      }),
    ]);
    return new Set([...campaigns, ...workflows].map((r) => r.email));
  }
}
