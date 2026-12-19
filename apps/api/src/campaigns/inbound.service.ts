import { Injectable } from '@nestjs/common';
import type { CampaignMessage } from '@prisma/client';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { header, type Headers, parseInbound } from './lib/reports';
import { SOFT_BOUNCE_LIMIT, trimDetail, utcDay } from './lib/pacing';
import { BOUNCE_PREFIX, FBL_LOCAL_PART } from './lib/tokens';
import { CampaignEngine } from './engine.service';
import { CampaignEvents } from './sending/campaign-events.service';
import { WorkflowFeedback } from './workflows.feedback';
import { CampaignsSupport } from './support.service';
import { suppress } from './suppression';

export interface InboundResult {
  /** What the message was taken to be. */
  kind: 'bounce' | 'deferral' | 'delivery' | 'complaint' | 'ignored';
  messageId: string | null;
}

type Counter = 'delivered' | 'deferred' | 'bounced' | 'complained';

/**
 * Mail that arrives at a sending subdomain's bounces+<token>@ or fbl@
 * address. Postfix hands it to the API (see deployment/postfix: the
 * rexo-campaign-inbound pipe). Every change is a conditional update, so the
 * same report delivered twice (Postfix retries a pipe that timed out)
 * changes nothing the second time.
 */
@Injectable()
export class InboundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly engine: CampaignEngine,
    private readonly support: CampaignsSupport,
    private readonly workflows: WorkflowFeedback,
    private readonly campaignEvents: CampaignEvents,
  ) {}

  private messageFromToken(token: string | null | undefined): string | null {
    if (!token) return null;
    return this.support.tokens.verify('bounce', token.trim().toLowerCase(), 1)?.[0] ?? null;
  }

  private tokenFromAddress(address: string | null | undefined): string | null {
    if (!address) return null;
    const local = address.trim().replace(/^<|>$/g, '').toLowerCase().split('@')[0] ?? '';
    return local.startsWith(BOUNCE_PREFIX) ? local.slice(BOUNCE_PREFIX.length) : null;
  }

  /** Which campaign message a quoted original belongs to. */
  private fromOriginal(headers: Headers | null): string | null {
    if (!headers) return null;
    return (
      this.messageFromToken(header(headers, 'x-rexo-message')) ??
      this.messageFromToken(this.tokenFromAddress(header(headers, 'return-path')))
    );
  }

  async handle(recipient: string, raw: string): Promise<InboundResult> {
    const address = recipient.trim().toLowerCase();
    const at = address.lastIndexOf('@');
    const local = address.slice(0, at);
    const domain = address.slice(at + 1);
    const known = await this.prisma.campaignSendingDomain.findUnique({ where: { name: domain }, select: { id: true } });
    if (!known || (local !== FBL_LOCAL_PART && !local.startsWith(BOUNCE_PREFIX))) return { kind: 'ignored', messageId: null };

    const report = parseInbound(raw);
    const byAddress = this.messageFromToken(this.tokenFromAddress(address));

    if (report.kind === 'complaint') {
      const id =
        byAddress ?? this.fromOriginal(report.originalHeaders) ?? this.messageFromToken(this.tokenFromAddress(report.originalMailFrom));
      const message = await this.load(id, known.id);
      // Not a campaign message: it may be a workflow message.
      if (!message) return this.workflows.complaint(id, known.id, report.feedbackType);
      await this.complaint(message, report.feedbackType);
      return { kind: 'complaint', messageId: message.id };
    }

    if (report.kind === 'dsn') {
      const id = byAddress ?? this.messageFromToken(report.envid) ?? this.fromOriginal(report.originalHeaders);
      const message = await this.load(id, known.id);
      if (!message) return this.workflows.dsn(id, known.id, report.recipients);
      // One recipient per campaign message; take the most decisive entry.
      const entry =
        report.recipients.find((r) => r.action === 'failed') ??
        report.recipients.find((r) => r.action === 'delivered' || r.action === 'relayed') ??
        report.recipients.find((r) => r.action === 'delayed');
      if (!entry) return { kind: 'ignored', messageId: message.id };
      if (entry.action === 'failed') {
        await this.bounce(message, entry.bounceType ?? 'soft', `${entry.status} ${entry.diagnostic}`);
        return { kind: 'bounce', messageId: message.id };
      }
      if (entry.action === 'delayed') {
        await this.deferral(message, `${entry.status} ${entry.diagnostic}`);
        return { kind: 'deferral', messageId: message.id };
      }
      await this.delivered(message);
      return { kind: 'delivery', messageId: message.id };
    }
    return { kind: 'ignored', messageId: null };
  }

  /**
   * Send through: one event from a provider's webhook, already matched to a
   * campaign message of this sending domain for this recipient. The same
   * conditional updates as reports by mail, so the list is cleaned exactly
   * as for direct sending and a repeat changes nothing.
   */
  async providerEvent(
    message: CampaignMessage,
    event: { kind: 'hard_bounce' | 'soft_bounce' | 'deferred' | 'delivered' | 'complaint' | 'unsubscribe'; detail: string; feedbackType?: string },
  ): Promise<void> {
    if (event.kind === 'hard_bounce' || event.kind === 'soft_bounce') await this.bounce(message, event.kind === 'hard_bounce' ? 'hard' : 'soft', event.detail);
    else if (event.kind === 'deferred') await this.deferral(message, event.detail);
    else if (event.kind === 'delivered') await this.delivered(message);
    else if (event.kind === 'unsubscribe') await this.unsubscribed(message, event.detail);
    else await this.complaint(message, event.feedbackType ?? 'abuse');
  }

  /** The provider's own unsubscribe (its link or list header): the same as Rexo's unsubscribe link. */
  private async unsubscribed(message: CampaignMessage, detail: string): Promise<void> {
    const subscriber = message.subscriberId ? await this.prisma.campaignSubscriber.findUnique({ where: { id: message.subscriberId } }) : null;
    const firstTime = await this.prisma.$transaction(async (tx) => {
      if (subscriber && ['subscribed', 'pending'].includes(subscriber.status)) {
        await tx.campaignSubscriber.update({ where: { id: subscriber.id }, data: { status: 'unsubscribed', unsubscribedAt: new Date() } });
        await this.events.emit('subscriber.unsubscribed', { listId: subscriber.listId, subscriberId: subscriber.id, by: 'provider' }, { organizationId: message.organizationId }, tx);
      }
      const marked = await tx.campaignMessage.updateMany({ where: { id: message.id, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
      await suppress(tx, message.organizationId, message.email, 'unsubscribed', detail || 'Unsubscribed through the sending provider.');
      return marked.count > 0;
    });
    if (firstTime) await this.campaignEvents.message('unsubscribed', message, { via: 'provider' });
  }

  /** The message, only if it was sent from the subdomain the report arrived at. */
  private async load(id: string | null, sendingDomainId: string): Promise<CampaignMessage | null> {
    if (!id) return null;
    const message = await this.prisma.campaignMessage.findUnique({ where: { id }, include: { campaign: { select: { sendingDomainId: true } } } });
    if (!message || message.campaign.sendingDomainId !== sendingDomainId) return null;
    return message;
  }

  private async count(message: CampaignMessage, counter: Counter): Promise<void> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id: message.campaignId }, select: { sendingDomainId: true } });
    if (!campaign) return;
    const day = utcDay(message.sentAt ?? new Date());
    for (const provider of ['all', message.provider]) {
      await this.prisma.campaignDomainDay.upsert({
        where: { sendingDomainId_day_provider: { sendingDomainId: campaign.sendingDomainId, day, provider } },
        create: { sendingDomainId: campaign.sendingDomainId, day, provider, [counter]: 1 },
        update: { [counter]: { increment: 1 } },
      });
    }
  }

  private async delivered(message: CampaignMessage): Promise<void> {
    const changed = await this.prisma.campaignMessage.updateMany({
      where: { id: message.id, delivery: { in: ['pending', 'deferred'] } },
      data: { delivery: 'delivered', deliveredAt: new Date() },
    });
    if (changed.count === 0) return;
    await this.count(message, 'delivered');
    await this.campaignEvents.message('delivered', message);
    // A delivery ends a run of soft bounces.
    if (message.subscriberId) await this.prisma.campaignSubscriber.updateMany({ where: { id: message.subscriberId }, data: { softBounces: 0 } });
  }

  private async deferral(message: CampaignMessage, detail: string): Promise<void> {
    const changed = await this.prisma.campaignMessage.updateMany({
      where: { id: message.id, delivery: 'pending' },
      data: { delivery: 'deferred', detail: trimDetail(`Delayed: ${detail}`) },
    });
    if (changed.count > 0) await this.count(message, 'deferred');
  }

  private async bounce(message: CampaignMessage, type: 'hard' | 'soft', detail: string): Promise<void> {
    const changed = await this.prisma.campaignMessage.updateMany({
      where: { id: message.id, delivery: { not: 'bounced' } },
      data: { delivery: 'bounced', bounceType: type, bouncedAt: new Date(), detail: trimDetail(detail) },
    });
    if (changed.count === 0) return;
    await this.count(message, 'bounced');
    await this.campaignEvents.message('bounced', message, { bounceType: type, detail: trimDetail(detail) });
    const subscriber = message.subscriberId ? await this.prisma.campaignSubscriber.findUnique({ where: { id: message.subscriberId } }) : null;
    if (type === 'hard') {
      await suppress(this.prisma, message.organizationId, message.email, 'hard_bounce', trimDetail(detail));
      if (subscriber) await this.prisma.campaignSubscriber.updateMany({ where: { id: subscriber.id, status: { in: ['subscribed', 'pending'] } }, data: { status: 'bounced' } });
      await this.events.emitQuietly('subscriber.bounced', { listId: subscriber?.listId ?? null, subscriberId: subscriber?.id ?? null, type }, { organizationId: message.organizationId });
    } else if (subscriber) {
      const updated = await this.prisma.campaignSubscriber.update({ where: { id: subscriber.id }, data: { softBounces: { increment: 1 } } });
      if (updated.softBounces >= SOFT_BOUNCE_LIMIT) {
        await suppress(this.prisma, message.organizationId, message.email, 'soft_bounce', `${updated.softBounces} delivery failures in a row. Last: ${trimDetail(detail)}`);
        await this.prisma.campaignSubscriber.updateMany({ where: { id: subscriber.id, status: { in: ['subscribed', 'pending'] } }, data: { status: 'bounced' } });
        await this.events.emitQuietly('subscriber.bounced', { listId: subscriber.listId, subscriberId: subscriber.id, type }, { organizationId: message.organizationId });
      }
    }
    await this.engine.checkHealth(message.campaignId);
  }

  private async complaint(message: CampaignMessage, feedbackType: string): Promise<void> {
    const changed = await this.prisma.campaignMessage.updateMany({ where: { id: message.id, complainedAt: null }, data: { complainedAt: new Date() } });
    if (changed.count === 0) return;
    await this.count(message, 'complained');
    await this.campaignEvents.message('complained', message, { feedbackType });
    await suppress(this.prisma, message.organizationId, message.email, 'complaint', `Reported as ${feedbackType} through a feedback loop.`);
    if (message.subscriberId) {
      await this.prisma.campaignSubscriber.updateMany({ where: { id: message.subscriberId }, data: { status: 'complained' } });
    }
    await this.events.emitQuietly('subscriber.complained', { subscriberId: message.subscriberId, campaignId: message.campaignId }, { organizationId: message.organizationId });
    log('info', 'A campaign message was reported as spam.', { campaignId: message.campaignId });
    await this.engine.checkHealth(message.campaignId);
  }
}
