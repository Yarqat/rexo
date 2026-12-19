import { Injectable } from '@nestjs/common';
import type { Campaign, CampaignSendingDomain } from '@prisma/client';
import { PrismaService } from '../../infra/prisma.service';
import { PROVIDERS } from '../lib/addresses';
import { PROVIDER_PER_MINUTE, utcDay, warmupCap } from '../lib/pacing';
import { describeLocal, estimateFinish, isLocalDateTime, isTimeZone, LIMIT_LABEL, localDeliveryWindow, order, personalSendAt, zonedToUtc } from '../lib/schedule';
import { todayCapOf } from '../sending-domains.service';
import { type AudienceCount, CampaignAudienceService } from './audience.service';
import { hourlyLimit } from './delivery-gate.service';
import type { EstimateDto, EstimateInputDto } from './sending.dto';
import { CampaignSettingsService } from './settings.service';

const DAY_MS = 86_400_000;
const PACE_PER_HOUR = PROVIDERS.reduce((n, p) => n + PROVIDER_PER_MINUTE[p], 0) * 60;

type EstimateCampaign = Campaign & { sendingDomain: CampaignSendingDomain };

/** When a campaign would start, given its schedule settings. */
export function plannedStart(c: Pick<Campaign, 'status' | 'scheduledAt' | 'sendAtLocal' | 'timeZone' | 'localDelivery'>, now: Date): Date {
  if (c.status === 'sending' || c.status === 'paused') return now;
  if (c.status === 'scheduled' && c.scheduledAt) return c.scheduledAt.getTime() > now.getTime() ? c.scheduledAt : now;
  if (!isLocalDateTime(c.sendAtLocal)) return now;
  const at = c.localDelivery ? localDeliveryWindow(c.sendAtLocal).first : zonedToUtc(c.sendAtLocal, isTimeZone(c.timeZone) ? c.timeZone : 'UTC');
  return at.getTime() > now.getTime() ? at : now;
}

/**
 * How long a campaign will take: its recipients, when each becomes due, the
 * sending domain's daily limit (following the warm-up schedule, assuming it
 * keeps moving on), the campaign's speed, quiet hours and the provider pace.
 */
@Injectable()
export class EstimateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audience: CampaignAudienceService,
    private readonly settings: CampaignSettingsService,
  ) {}

  async estimate(campaign: EstimateCampaign, overrides: EstimateInputDto = {}, now = new Date(), counted?: AudienceCount): Promise<EstimateDto> {
    const c: EstimateCampaign = {
      ...campaign,
      ...(overrides.maxPerHour !== undefined ? { maxPerHour: overrides.maxPerHour } : {}),
      ...(overrides.spreadHours !== undefined ? { spreadHours: overrides.spreadHours } : {}),
      ...(overrides.timeZone !== undefined && isTimeZone(overrides.timeZone) ? { timeZone: overrides.timeZone } : {}),
      ...(overrides.localDelivery !== undefined ? { localDelivery: overrides.localDelivery } : {}),
      ...(overrides.sendAtLocal !== undefined ? { sendAtLocal: overrides.sendAtLocal } : {}),
    };
    const started = c.status === 'sending' || c.status === 'paused';
    const start = plannedStart(c, now);
    const org = await this.settings.of(c.organizationId);
    const recipients = counted ?? (started ? null : await this.audience.count(c, now));
    let due: Array<{ at: Date; count: number }>;
    let total: number;
    /** Someone's time was moved past quiet hours where they live. */
    let quietMoved = false;
    if (started) {
      const waiting = await this.prisma.campaignMessage.groupBy({ by: ['sendAfter'], where: { campaignId: c.id, status: { in: ['queued', 'held', 'sending'] } }, _count: { _all: true } });
      due = waiting.map((w) => ({ at: w.sendAfter && w.sendAfter.getTime() > start.getTime() ? w.sendAfter : start, count: w._count._all }));
      total = due.reduce((n, d) => n + d.count, 0);
    } else if (c.localDelivery && isLocalDateTime(c.sendAtLocal)) {
      const fallback = isTimeZone(c.timeZone) ? c.timeZone : 'UTC';
      const zones = await this.audience.zoneCounts(c, now);
      // Each person's time, moved past quiet hours where they live (the rule sending uses).
      const personalQuiet = org.quietHoursEnabled ? { start: org.quietStart, end: org.quietEnd } : null;
      due = zones.map((z) => {
        const personZone = isTimeZone(z.zone) ? z.zone : fallback;
        const at = personalSendAt(c.sendAtLocal, personZone, personalQuiet);
        if (z.count > 0 && at.getTime() !== zonedToUtc(c.sendAtLocal, personZone).getTime()) quietMoved = true;
        return { at: at.getTime() > start.getTime() ? at : start, count: z.count };
      });
      total = recipients?.total ?? 0;
    } else {
      total = recipients?.total ?? 0;
      due = [{ at: start, count: total }];
    }

    const domain = c.sendingDomain;
    const todayCap = todayCapOf(domain);
    const today = utcDay(now);
    const usedRow = await this.prisma.campaignDomainDay.findUnique({ where: { sendingDomainId_day_provider: { sendingDomainId: domain.id, day: today, provider: 'all' } } });
    const sentToday = usedRow?.sent ?? 0;
    const startDay = Math.floor((Date.parse(`${utcDay(start)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
    const capOn = (offset: number): number => (domain.warmupEnabled ? warmupCap(domain.warmupDay + offset, domain.warmupTarget) : domain.dailyCap);
    const result = estimateFinish({
      start,
      due,
      dailyCap: (index) => capOn(startDay + index),
      usedToday: startDay === 0 ? sentToday : 0,
      perHour: hourlyLimit({ maxPerHour: c.maxPerHour, spreadHours: c.spreadHours, totalRecipients: total }),
      paceHour: PACE_PER_HOUR,
      // Per-person delivery has quiet hours in each person's time already; the campaign's zone does not hold it back.
      quiet: org.quietHoursEnabled && !c.localDelivery ? { zone: isTimeZone(c.timeZone) ? c.timeZone : 'UTC', start: org.quietStart, end: org.quietEnd } : null,
    });
    const limits = quietMoved ? order(new Set([...result.limits, 'quiet_hours'])) : result.limits;
    const zone = isTimeZone(c.timeZone) ? c.timeZone : 'UTC';
    const people = `${total} ${total === 1 ? 'person' : 'people'}`;
    const summary =
      total === 0
        ? 'Nobody would receive it right now.'
        : result.finishAt
          ? `${people}. Sending ${start.getTime() <= now.getTime() + 60_000 ? 'starts at once' : `starts ${describeLocal(start, zone)}`} and should be done by ${describeLocal(result.finishAt, zone)}${
              limits.length ? `, paced by ${limits.map((l) => LIMIT_LABEL[l]).join(' and ')}` : ''
            }. This assumes nothing else uses the sending domain's daily limit meanwhile.`
          : `${people}. At the current limits this would take more than 60 days; raise the sending domain's daily limit or send to fewer people.`;
    return {
      recipients: recipients ? { matched: recipients.matched, excluded: recipients.excluded, capped: recipients.capped } : { matched: total, excluded: 0, capped: 0 },
      total,
      startAt: start,
      finishAt: total === 0 ? null : result.finishAt,
      limits,
      summary,
      todayCap,
      sentToday,
      warmup: domain.warmupEnabled,
    };
  }
}
