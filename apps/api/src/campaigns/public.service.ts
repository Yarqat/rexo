import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CampaignList, CampaignSendingDomain, CampaignSubscriber } from '@prisma/client';
import { sha256 } from '../common/crypto';
import { clientKey } from '../common/ip';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { CampaignActivity, TRACKED_MESSAGE_SELECT, type Visit } from './activity.service';
import { sendingAllowed } from './engine.service';
import { normalizeEmail } from './lib/addresses';
import { escapeHtml } from './lib/render';
import { cleanTimeZone } from './lists.service';
import { CampaignMailer } from './mailer.service';
import { CampaignEvents } from './sending/campaign-events.service';
import { WorkflowFeedback } from './workflows.feedback';
import { recordSignals } from './tags';
import { CampaignsSupport } from './support.service';
import { suppress } from './suppression';

export type SignupOutcome =
  | { kind: 'ok'; list: CampaignList }
  | { kind: 'invalid'; message: string }
  | { kind: 'unavailable' }
  | { kind: 'rate_limited'; retryAfter: number };

/** Sign-ups per client address in ten minutes, per list in an hour, confirmation messages per address in a day. */
const PER_IP = 10;
const PER_LIST = 300;
const PER_ADDRESS = 3;

/**
 * The parts of campaigns that people outside the admin panel touch: the
 * sign-up form, the confirmation link, unsubscribe links (including the
 * one-click POST mail providers send) and tracked links. None of them uses
 * cookies or a session, so there is nothing for another site to ride on;
 * every action is authorised by a signed token or, for sign-ups, by the
 * confirmation the person must click.
 */
@Injectable()
export class PublicCampaignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly events: EventsService,
    private readonly mailer: CampaignMailer,
    private readonly support: CampaignsSupport,
    private readonly workflows: WorkflowFeedback,
    private readonly campaignEvents: CampaignEvents,
    private readonly activity: CampaignActivity,
  ) {}

  /** Whether marketing is on for the server (sign-up forms are closed while it is off). */
  campaignsOn(): Promise<boolean> {
    return this.support.campaignsOn();
  }

  private async limited(key: string, limit: number, windowSeconds: number): Promise<number | null> {
    try {
      const hit = await this.redis.hit(key, windowSeconds);
      return hit.count > limit ? hit.ttl : null;
    } catch {
      // Without Redis the form would be unprotected; refuse instead.
      return 60;
    }
  }

  async signup(formKey: string, body: Record<string, unknown>, ip: string): Promise<SignupOutcome> {
    const list = await this.prisma.campaignList.findUnique({ where: { formKey }, include: { sendingDomain: true } });
    if (!list) return { kind: 'unavailable' };
    // The hidden "website" field is left empty by people and filled by bots.
    if (typeof body.website === 'string' && body.website.trim()) return { kind: 'ok', list };
    const ipWait = await this.limited(`campaigns:signup:ip:${sha256(clientKey(ip)).slice(0, 32)}`, PER_IP, 600);
    if (ipWait) return { kind: 'rate_limited', retryAfter: ipWait };
    const listWait = await this.limited(`campaigns:signup:list:${list.id}`, PER_LIST, 3600);
    if (listWait) return { kind: 'rate_limited', retryAfter: listWait };
    if (!list.sendingDomain?.verifiedAt || !(await sendingAllowed(this.prisma, list.sendingDomain.id))) return { kind: 'unavailable' };

    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : null;
    if (!email) return { kind: 'invalid', message: 'Enter a valid email address.' };
    const name = typeof body.name === 'string' ? body.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200) : '';

    let subscriber = await this.prisma.campaignSubscriber.findUnique({ where: { listId_email: { listId: list.id, email } } });
    // Already subscribed: say the same thing as for a new sign-up, so the
    // form cannot be used to find out who is on the list.
    if (subscriber?.status === 'subscribed') return { kind: 'ok', list };
    const suppression = await this.prisma.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId: list.organizationId, email } } });
    if (suppression?.reason === 'hard_bounce') return { kind: 'ok', list };

    if (!subscriber) {
      subscriber = await this.prisma.campaignSubscriber
        .create({
          data: {
            organizationId: list.organizationId,
            listId: list.id,
            email,
            name,
            status: 'pending',
            consentSource: 'form',
            consentAt: new Date(),
            consentBy: 'sign-up form',
            consentIp: ip,
            consentNote: 'Signed up on the sign-up form; waiting for the person to confirm by email.',
            // Filled in by the form's optional one-line script; anything that is not a known zone is dropped.
            timeZone: cleanTimeZone(typeof body.timezone === 'string' ? body.timezone.trim() : ''),
          },
        })
        .catch(async (err: unknown) => {
          if ((err as { code?: string }).code !== 'P2002') throw err;
          return this.prisma.campaignSubscriber.findUniqueOrThrow({ where: { listId_email: { listId: list.id, email } } });
        });
    }
    const addressWait = await this.limited(`campaigns:signup:addr:${list.id}:${sha256(email).slice(0, 32)}`, PER_ADDRESS, 86400);
    if (addressWait) return { kind: 'ok', list };
    await this.sendConfirmation(list as CampaignList & { sendingDomain: CampaignSendingDomain }, subscriber);
    return { kind: 'ok', list };
  }

  private async sendConfirmation(list: CampaignList & { sendingDomain: CampaignSendingDomain }, subscriber: CampaignSubscriber): Promise<void> {
    const domain = list.sendingDomain.name;
    const url = this.support.confirmUrl(subscriber.id);
    const listName = list.name;
    const text = [
      `Please confirm that you want to receive ${listName}.`,
      '',
      `Confirm: ${url}`,
      '',
      'If you did not ask for this, ignore this message and you will not hear from us again.',
      ...(list.postalAddress ? ['', list.postalAddress] : []),
    ].join('\n');
    const html = `<p>Please confirm that you want to receive <strong>${escapeHtml(listName)}</strong>.</p>
<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#111827;color:#ffffff;text-decoration:none;font-weight:600">Confirm my subscription</a></p>
<p>If you did not ask for this, ignore this message and you will not hear from us again.</p>
${list.postalAddress ? `<p style="font-size:12px;color:#6b7280">${escapeHtml(list.postalAddress)}</p>` : ''}`;
    try {
      await this.mailer.sendSingle(
        {
          from: { name: list.fromName, address: `${list.fromLocalPart}@${domain}` },
          to: subscriber.email,
          subject: `Confirm your subscription to ${listName}`,
          html,
          text,
          messageId: this.mailer.messageId(randomUUID(), domain),
        },
        this.mailer.systemBounceAddress(domain),
      );
    } catch (err) {
      // The person sees the same page either way; trying the form again sends another.
      log('warn', 'A sign-up confirmation message could not be handed to the mail server.', { listId: list.id, err });
    }
  }

  async subscriberForConfirm(token: string): Promise<CampaignSubscriber | null> {
    const ids = this.support.tokens.verify('confirm', token, 1);
    if (!ids) return null;
    return this.prisma.campaignSubscriber.findUnique({ where: { id: ids[0] } });
  }

  /** The person clicked the link in the confirmation message: that is their consent. */
  async confirm(token: string, ip: string): Promise<{ listName: string } | null> {
    const subscriber = await this.subscriberForConfirm(token);
    if (!subscriber) return null;
    const list = await this.prisma.campaignList.findUnique({ where: { id: subscriber.listId } });
    if (subscriber.status !== 'subscribed') {
      await this.prisma.$transaction(async (tx) => {
        await tx.campaignSubscriber.update({
          where: { id: subscriber.id },
          data: {
            status: 'subscribed',
            confirmedAt: new Date(),
            consentAt: new Date(),
            consentSource: 'form',
            consentBy: 'sign-up form',
            consentIp: ip,
            consentNote: 'Signed up on the sign-up form and confirmed by clicking the link in the confirmation email.',
            softBounces: 0,
            unsubscribedAt: null,
          },
        });
        // A fresh, confirmed sign-up lifts an earlier unsubscribe or spam report.
        await tx.campaignSuppression.deleteMany({ where: { organizationId: subscriber.organizationId, email: subscriber.email } });
        await this.events.emit('subscriber.subscribed', { listId: subscriber.listId, subscriberId: subscriber.id, source: 'form' }, { organizationId: subscriber.organizationId }, tx);
      });
    }
    return { listName: list?.name ?? 'the list' };
  }

  /** Decodes an unsubscribe token: subscriber id, and the campaign it came from when known. */
  readUnsubscribe(token: string): { subscriberId: string; campaignId: string | null } | null {
    const two = this.support.tokens.verify('unsubscribe', token, 2);
    if (two) return { subscriberId: two[0] as string, campaignId: two[1] as string };
    const one = this.support.tokens.verify('unsubscribe', token, 1);
    return one ? { subscriberId: one[0] as string, campaignId: null } : null;
  }

  async unsubscribe(token: string, via: 'one-click' | 'page'): Promise<{ listName: string } | null> {
    const parsed = this.readUnsubscribe(token);
    if (!parsed) return null;
    const subscriber = await this.prisma.campaignSubscriber.findUnique({ where: { id: parsed.subscriberId }, include: { list: true } });
    // The subscriber may have been deleted since; the campaign message still says who it was.
    const message = parsed.campaignId
      ? await this.prisma.campaignMessage.findFirst({ where: { campaignId: parsed.campaignId, subscriberId: parsed.subscriberId } })
      : null;
    // Links in workflow messages carry the workflow message's id instead of a campaign's.
    const fromWorkflow = parsed.campaignId && !message ? await this.workflows.unsubscribed(parsed.campaignId, parsed.subscriberId) : null;
    const organizationId = subscriber?.organizationId ?? message?.organizationId ?? fromWorkflow?.organizationId;
    const email = subscriber?.email ?? message?.email ?? fromWorkflow?.email;
    if (!organizationId || !email) return null;
    const firstTime = await this.prisma.$transaction(async (tx) => {
      if (subscriber && ['subscribed', 'pending'].includes(subscriber.status)) {
        await tx.campaignSubscriber.update({ where: { id: subscriber.id }, data: { status: 'unsubscribed', unsubscribedAt: new Date() } });
        await this.events.emit('subscriber.unsubscribed', { listId: subscriber.listId, subscriberId: subscriber.id, by: via }, { organizationId }, tx);
      }
      const marked = message ? await tx.campaignMessage.updateMany({ where: { id: message.id, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } }) : null;
      await suppress(tx, organizationId, email, 'unsubscribed', via === 'one-click' ? 'One-click unsubscribe from the mail app.' : 'Unsubscribe link.');
      return (marked?.count ?? 0) > 0;
    });
    if (message && firstTime) await this.campaignEvents.message('unsubscribed', message, { via });
    return { listName: subscriber?.list.name ?? 'this list' };
  }

  /** Where a tracked link goes. The address comes from the campaign, never from the request, so this is no open redirect. */
  async click(token: string, index: number, visit: Visit = { userAgent: '', ip: '' }): Promise<string | null> {
    const id = this.support.tokens.verify('click', token, 1)?.[0];
    if (!id || !Number.isInteger(index) || index < 0 || index > 1000) return null;
    const message = await this.prisma.campaignMessage.findUnique({ where: { id }, select: { ...TRACKED_MESSAGE_SELECT, subscriberId: true, email: true } });
    // Workflow messages keep their own counters.
    if (!message) return this.workflows.click(id, index);
    const link = await this.prisma.campaignLink.findUnique({ where: { campaignId_idx: { campaignId: message.campaignId, idx: index } } });
    if (!link) return null;
    await this.activity.click(message, index, visit);
    // For workflows that start when someone clicks a link in a campaign.
    await recordSignals(this.prisma, [{ organizationId: message.organizationId, subscriberId: message.subscriberId, email: message.email, kind: 'clicked', value: link.url, campaignId: message.campaignId }]);
    return link.url;
  }

  async open(token: string, visit: Visit = { userAgent: '', ip: '' }): Promise<void> {
    const id = this.support.tokens.verify('open', token, 1)?.[0];
    if (!id) return;
    const message = await this.prisma.campaignMessage.findUnique({
      where: { id },
      select: { ...TRACKED_MESSAGE_SELECT, subscriberId: true, email: true, openedAt: true, campaign: { select: { trackOpens: true } } },
    });
    // Workflow messages keep their own counters.
    if (!message) return this.workflows.open(id);
    if (!message.campaign.trackOpens) return;
    await this.activity.open(message, visit);
    // For workflows that start when someone opens a campaign (first open only).
    if (!message.openedAt) {
      await recordSignals(this.prisma, [{ organizationId: message.organizationId, subscriberId: message.subscriberId, email: message.email, kind: 'opened', campaignId: message.campaignId }]);
    }
  }
}
