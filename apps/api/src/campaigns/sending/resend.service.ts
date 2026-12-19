import { Injectable } from '@nestjs/common';
import { type Campaign, Prisma } from '@prisma/client';
import { log } from '../../common/logger';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { storedVariants } from '../lib/abtest';
import type { ResendDto } from './sending.dto';

const DAY_MS = 86_400_000;

/**
 * "Send again to people who did not open": once a campaign has finished
 * and the chosen number of days has passed, a follow-up campaign is made
 * from it, optionally with another subject, and scheduled at once. It goes
 * to the people the original reached who show no open or click (opens are
 * only an estimate, so some who read it get it again) and who can still
 * receive campaigns; suppression, consent and the frequency cap apply as to
 * any campaign (the original itself does not count against the cap). It
 * has its own report. At most one resend per campaign: the database keeps
 * resend_of_id unique.
 */
@Injectable()
export class ResendService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  /** Makes the resends that are due; the engine's sweep then starts them like any scheduled campaign. */
  async sweep(now: Date): Promise<number> {
    const candidates = await this.prisma.campaign.findMany({
      where: { resendEnabled: true, resendOfId: null, status: 'sent', finishedAt: { not: null }, resend: { is: null } },
      take: 50,
    });
    let made = 0;
    for (const c of candidates) {
      if (!c.finishedAt || c.finishedAt.getTime() + c.resendAfterDays * DAY_MS > now.getTime()) continue;
      if (!c.trackOpens) continue;
      if (await this.create(c, now)) made += 1;
    }
    return made;
  }

  private subjectOf(c: Campaign): { subject: string; fromName: string } {
    const variants = c.abEnabled ? storedVariants(c.abVariants) : [];
    const winner = c.abWinner !== null ? variants[c.abWinner] : undefined;
    const subject = c.resendSubject.trim() || winner?.subject || c.subject;
    return { subject, fromName: winner?.fromName || c.fromName };
  }

  private async create(c: Campaign, now: Date): Promise<boolean> {
    const { subject, fromName } = this.subjectOf(c);
    try {
      await this.prisma.$transaction(async (tx) => {
        const child = await tx.campaign.create({
          data: {
            organizationId: c.organizationId,
            listId: c.listId,
            sendingDomainId: c.sendingDomainId,
            name: `${c.name} (resend)`.slice(0, 100),
            subject,
            fromName,
            fromLocalPart: c.fromLocalPart,
            replyTo: c.replyTo,
            html: c.html,
            text: c.text,
            design: c.design === null ? Prisma.DbNull : (c.design as Prisma.InputJsonValue),
            trackOpens: c.trackOpens,
            trackClicks: c.trackClicks,
            skipRisky: c.skipRisky,
            preheader: c.preheader,
            footerText: c.footerText,
            timeZone: c.timeZone,
            frequencyCapHours: c.frequencyCapHours,
            maxPerHour: c.maxPerHour,
            spreadHours: c.spreadHours,
            utmEnabled: c.utmEnabled,
            utmSource: c.utmSource,
            utmMedium: c.utmMedium,
            utmCampaign: c.utmCampaign,
            utmDomains: c.utmDomains,
            resendOfId: c.id,
            status: 'scheduled',
            scheduledAt: now,
            createdBy: 'Rexo (automatic resend)',
          },
        });
        await this.events.emit('campaign.resend_created', { id: child.id, name: child.name, resendOf: c.id }, { organizationId: c.organizationId }, tx);
      });
      return true;
    } catch (err) {
      // Another process made it first: the unique key refused the second.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
      log('error', 'Could not make the resend of a campaign.', { campaignId: c.id, err });
      return false;
    }
  }

  async dto(c: Campaign): Promise<ResendDto> {
    const child = c.resendOfId ? null : await this.prisma.campaign.findFirst({ where: { resendOfId: c.id }, select: { id: true, name: true, status: true } });
    const dueAt = c.resendEnabled && c.finishedAt && c.status === 'sent' ? new Date(c.finishedAt.getTime() + c.resendAfterDays * DAY_MS) : null;
    return {
      enabled: c.resendEnabled,
      afterDays: c.resendAfterDays,
      subject: c.resendSubject,
      campaignId: child?.id ?? null,
      campaignName: child?.name ?? null,
      campaignStatus: child?.status ?? null,
      dueAt: child ? null : dueAt,
    };
  }
}
