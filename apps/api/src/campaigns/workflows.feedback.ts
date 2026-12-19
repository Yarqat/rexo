import { Injectable } from '@nestjs/common';
import type { CampaignWorkflowMessage } from '@prisma/client';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { InboundResult } from './inbound.service';
import { SOFT_BOUNCE_LIMIT, trimDetail, utcDay } from './lib/pacing';
import { countReport } from './lib/quota';
import type { DsnRecipient } from './lib/reports';
import { suppress } from './suppression';
import { WorkflowEngine } from './workflows.engine';

type Counter = 'delivered' | 'deferred' | 'bounced' | 'complained';

/**
 * What comes back about workflow emails: delivery reports and spam reports
 * (handed on by InboundService when the token is not a campaign
 * message's), tracked clicks and open estimates (handed on by
 * PublicCampaignsService). The rules are the campaign ones: the same
 * suppression, the same soft-bounce count, the same daily counters for the
 * warm-up, and every change is conditional so a repeated report counts
 * once. Clicks and opens also wake the person, for waits and conditions on
 * them.
 */
@Injectable()
export class WorkflowFeedback {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly engine: WorkflowEngine,
  ) {}

  /** The message, only if it was sent from the subdomain the report arrived at. */
  private async load(id: string | null, sendingDomainId: string): Promise<CampaignWorkflowMessage | null> {
    if (!id) return null;
    const message = await this.prisma.campaignWorkflowMessage.findUnique({ where: { id } });
    if (!message || message.sendingDomainId !== sendingDomainId) return null;
    return message;
  }

  async complaint(id: string | null, sendingDomainId: string, feedbackType: string): Promise<InboundResult> {
    const message = await this.load(id, sendingDomainId);
    if (!message) return { kind: 'ignored', messageId: null };
    const changed = await this.prisma.campaignWorkflowMessage.updateMany({ where: { id: message.id, complainedAt: null }, data: { complainedAt: new Date() } });
    if (changed.count > 0) {
      await this.count(message, 'complained');
      await suppress(this.prisma, message.organizationId, message.email, 'complaint', `Reported as ${feedbackType} through a feedback loop.`);
      if (message.subscriberId) await this.prisma.campaignSubscriber.updateMany({ where: { id: message.subscriberId }, data: { status: 'complained' } });
      await this.events.emitQuietly('subscriber.complained', { subscriberId: message.subscriberId, workflowId: message.workflowId }, { organizationId: message.organizationId });
      log('info', 'A workflow message was reported as spam.', { workflowId: message.workflowId });
      await this.engine.checkHealth(message.workflowId);
    }
    return { kind: 'complaint', messageId: message.id };
  }

  async dsn(id: string | null, sendingDomainId: string, recipients: DsnRecipient[]): Promise<InboundResult> {
    const message = await this.load(id, sendingDomainId);
    if (!message) return { kind: 'ignored', messageId: null };
    const entry =
      recipients.find((r) => r.action === 'failed') ??
      recipients.find((r) => r.action === 'delivered' || r.action === 'relayed') ??
      recipients.find((r) => r.action === 'delayed');
    if (!entry) return { kind: 'ignored', messageId: message.id };
    if (entry.action === 'failed') {
      await this.bounce(message, entry.bounceType ?? 'soft', `${entry.status} ${entry.diagnostic}`);
      return { kind: 'bounce', messageId: message.id };
    }
    if (entry.action === 'delayed') {
      const changed = await this.prisma.campaignWorkflowMessage.updateMany({
        where: { id: message.id, delivery: 'pending' },
        data: { delivery: 'deferred', detail: trimDetail(`Delayed: ${entry.status} ${entry.diagnostic}`) },
      });
      if (changed.count > 0) await this.count(message, 'deferred');
      return { kind: 'deferral', messageId: message.id };
    }
    const changed = await this.prisma.campaignWorkflowMessage.updateMany({
      where: { id: message.id, delivery: { in: ['pending', 'deferred'] } },
      data: { delivery: 'delivered', deliveredAt: new Date() },
    });
    if (changed.count > 0) {
      await this.count(message, 'delivered');
      if (message.subscriberId) await this.prisma.campaignSubscriber.updateMany({ where: { id: message.subscriberId }, data: { softBounces: 0 } });
    }
    return { kind: 'delivery', messageId: message.id };
  }

  /**
   * Send through: one event from a provider's webhook, already matched to a
   * workflow message of this sending domain for this recipient. Goes through
   * the same paths as reports by mail.
   */
  async providerEvent(
    message: CampaignWorkflowMessage,
    event: { kind: 'hard_bounce' | 'soft_bounce' | 'deferred' | 'delivered' | 'complaint' | 'unsubscribe'; detail: string; feedbackType?: string },
  ): Promise<void> {
    const domainId = message.sendingDomainId ?? '';
    if (event.kind === 'complaint') {
      await this.complaint(message.id, domainId, event.feedbackType ?? 'abuse');
      return;
    }
    if (event.kind === 'unsubscribe') {
      await this.prisma.campaignWorkflowMessage.updateMany({ where: { id: message.id, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
      if (message.subscriberId) {
        await this.prisma.campaignSubscriber.updateMany({
          where: { id: message.subscriberId, status: { in: ['subscribed', 'pending'] } },
          data: { status: 'unsubscribed', unsubscribedAt: new Date() },
        });
      }
      await suppress(this.prisma, message.organizationId, message.email, 'unsubscribed', event.detail || 'Unsubscribed through the sending provider.');
      return;
    }
    const action = event.kind === 'delivered' ? 'delivered' : event.kind === 'deferred' ? 'delayed' : 'failed';
    await this.dsn(message.id, domainId, [
      { recipient: message.email, action, status: '', diagnostic: event.detail, bounceType: event.kind === 'hard_bounce' ? 'hard' : event.kind === 'soft_bounce' ? 'soft' : null },
    ]);
  }

  private async count(message: CampaignWorkflowMessage, counter: Counter): Promise<void> {
    if (!message.sendingDomainId) return;
    await countReport(this.prisma, message.sendingDomainId, utcDay(message.sentAt ?? new Date()), message.provider, counter);
  }

  private async bounce(message: CampaignWorkflowMessage, type: 'hard' | 'soft', detail: string): Promise<void> {
    const changed = await this.prisma.campaignWorkflowMessage.updateMany({
      where: { id: message.id, delivery: { not: 'bounced' } },
      data: { delivery: 'bounced', bounceType: type, bouncedAt: new Date(), detail: trimDetail(detail) },
    });
    if (changed.count === 0) return;
    await this.count(message, 'bounced');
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
    await this.engine.checkHealth(message.workflowId);
  }

  /** Where a tracked link in a workflow email goes; null when the message or link is unknown. */
  async click(id: string, index: number): Promise<string | null> {
    const message = await this.prisma.campaignWorkflowMessage.findUnique({ where: { id }, select: { id: true, stepId: true, runId: true, clickedAt: true } });
    if (!message) return null;
    const link = await this.prisma.campaignWorkflowLink.findUnique({ where: { stepId_idx: { stepId: message.stepId, idx: index } } });
    if (!link) return null;
    await this.prisma.campaignWorkflowMessage.update({
      where: { id: message.id },
      data: { clickCount: { increment: 1 }, ...(message.clickedAt ? {} : { clickedAt: new Date() }) },
    });
    await this.prisma.campaignWorkflowLink.update({ where: { stepId_idx: { stepId: message.stepId, idx: index } }, data: { clicks: { increment: 1 } } });
    await this.prisma.campaignWorkflowClick.create({ data: { messageId: message.id, idx: index, url: link.url } });
    await this.engine.wake(message.runId);
    return link.url;
  }

  async open(id: string): Promise<void> {
    const message = await this.prisma.campaignWorkflowMessage.findUnique({ where: { id }, select: { id: true, runId: true, openedAt: true, workflow: { select: { trackOpens: true } } } });
    if (!message?.workflow.trackOpens) return;
    await this.prisma.campaignWorkflowMessage.update({
      where: { id: message.id },
      data: { openCount: { increment: 1 }, ...(message.openedAt ? {} : { openedAt: new Date() }) },
    });
    if (!message.openedAt) await this.engine.wake(message.runId);
  }

  /** Marks the workflow email an unsubscribe link came from, so the step's report counts it. */
  async unsubscribed(id: string, subscriberId: string): Promise<{ organizationId: string; email: string } | null> {
    const message = await this.prisma.campaignWorkflowMessage.findFirst({ where: { id, subscriberId }, select: { id: true, organizationId: true, email: true } });
    if (!message) return null;
    await this.prisma.campaignWorkflowMessage.updateMany({ where: { id: message.id, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
    return { organizationId: message.organizationId, email: message.email };
  }
}
