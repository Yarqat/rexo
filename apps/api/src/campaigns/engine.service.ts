import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Campaign, CampaignList, CampaignSendingDomain, CampaignSubscriber, Prisma } from '@prisma/client';
import { randomHex } from '../common/crypto';
import { log } from '../common/logger';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { JobsService } from '../jobs/jobs.service';
import { AbTestService } from './ab-test.service';
import { storedVariants } from './lib/abtest';
import { type MailboxProvider, PROVIDERS, providerOf } from './lib/addresses';
import { encodeWords, type OutgoingMessage } from './lib/mime';
import { nextUtcMidnight, pauseReason, PROVIDER_LABEL, PROVIDER_PER_MINUTE, trimDetail, utcDay } from './lib/pacing';
import { renderFor, trackableLinks } from './lib/render';
import { isTimeZone, quietUntil } from './lib/schedule';
import { SmtpConnection, SmtpError } from './lib/smtp';
import { uuidToHex } from './lib/tokens';
import { CampaignMailer } from './mailer.service';
import { SendingDomainsService, slowdownsOf, todayCapOf } from './sending-domains.service';
import { CampaignAudienceService } from './sending/audience.service';
import { CampaignEvents } from './sending/campaign-events.service';
import { DeliveryGate } from './sending/delivery-gate.service';
import { ResendService } from './sending/resend.service';
import { CampaignSettingsService } from './sending/settings.service';
import { CampaignsSupport } from './support.service';
// multi-ip: which address of the campaign's IP pool each message goes from.
import { SendingIpsService } from '../network/sending-ips.service';
// Send through: a sending domain that goes through an outside provider.
import { ProviderRouting } from './providers/routing.service';

export const SEND_QUEUE = 'rexo:campaigns:send';

const BATCH = 100;
const LOCK_MS = 120_000;
/** A message claimed this long ago without an outcome was interrupted mid-send. */
const STUCK_MS = 10 * 60_000;
/** A sending campaign with no tick for this long gets one from the sweep. */
const IDLE_MS = 2 * 60_000;
const SWEEP_MS = 30_000;

interface TickData {
  campaignId: string;
}

type FullCampaign = Campaign & { list: CampaignList; sendingDomain: CampaignSendingDomain };

/**
 * The sending engine. A campaign is sent by "ticks": BullMQ jobs that each
 * send one batch and queue the next. Every recipient is a row in
 * campaign_messages that moves from queued to sending to sent exactly once
 * (a conditional update claims it), so a tick that runs twice, a retried
 * job or two API processes never send the same message twice. A message
 * whose outcome is unknown (the connection broke after the whole message was
 * handed over) is marked failed, not retried.
 *
 * Limits, all enforced here because this is the only way campaign mail
 * reaches Postfix:
 * - the sending domain's daily cap (warm-up schedule or fixed), reserved
 *   one message at a time with an atomic counter shared by every campaign
 *   on that domain;
 * - a per-minute pace for each mailbox provider, halved while a provider is
 *   slowed down, and half of the daily cap for a slowed provider.
 */
type Db = PrismaService | Prisma.TransactionClient;

/**
 * A sending subdomain may only send while its own domain is verified and
 * neither that domain nor its organisation is suspended, the same rule as
 * Postfix's mail_campaign_domains view on port 2525.
 */
export async function sendingAllowed(db: Db, sendingDomainId: string): Promise<boolean> {
  const count = await db.campaignSendingDomain.count({
    where: { id: sendingDomainId, verifiedAt: { not: null }, parentDomain: { verifiedAt: { not: null }, suspended: false, organization: { suspended: false } } },
  });
  return count > 0;
}

export const SENDING_SUSPENDED =
  'Sending is stopped because this domain or its organisation is suspended, or the domain is no longer verified. It carries on by itself once that is resolved.';

@Injectable()
export class CampaignEngine implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly events: EventsService,
    private readonly mailer: CampaignMailer,
    private readonly support: CampaignsSupport,
    private readonly domains: SendingDomainsService,
    private readonly abTests: AbTestService,
    // Sending settings (src/campaigns/sending): who gets it, the campaign's
    // own rules at each tick, prepared content, webhook events, resends.
    private readonly audience: CampaignAudienceService,
    private readonly gate: DeliveryGate,
    private readonly settings: CampaignSettingsService,
    private readonly campaignEvents: CampaignEvents,
    private readonly resends: ResendService,
    private readonly sendingIps: SendingIpsService,
    private readonly routing: ProviderRouting,
  ) {}

  onModuleInit(): void {
    this.jobs.process<TickData>(SEND_QUEUE, async (job) => {
      await this.tick(job.data.campaignId);
    }, { concurrency: 4 });
    if (this.support.config.campaigns.engineTimer) {
      this.timer = setInterval(() => {
        this.sweep().catch((err: unknown) => log('error', 'The campaign sweep failed.', { err }));
      }, SWEEP_MS);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async enqueue(campaignId: string, delayMs = 0): Promise<void> {
    await this.jobs.queue<TickData>(SEND_QUEUE).add(
      'tick',
      { campaignId },
      // Unique id per tick: a finished tick's id stays in Redis for a day and
      // would turn a later add with the same id into a no-op.
      { jobId: `tick-${campaignId}-${Date.now()}-${randomHex(3)}`, delay: Math.max(0, Math.round(delayMs)), attempts: 3 },
    );
  }

  /**
   * Housekeeping every 30 seconds: start scheduled campaigns that are due,
   * wake sending campaigns whose next tick went missing, close out
   * interrupted messages, and run the daily warm-up adjustment.
   */
  async sweep(now = new Date()): Promise<void> {
    // Marketing off: no warm-up step, no scheduled start, no wake-up. Picked up again when it is turned on.
    if (!(await this.support.campaignsOn())) return;
    await this.domains.evaluateDay(now);
    // Resends to people who did not open are made as scheduled campaigns, due now.
    await this.resends.sweep(now);
    const due = await this.prisma.campaign.findMany({ where: { status: 'scheduled', scheduledAt: { lte: now } }, select: { id: true } });
    for (const c of due) await this.start(c.id);
    await this.prisma.campaignMessage.updateMany({
      where: { status: 'sending', claimedAt: { lt: new Date(now.getTime() - STUCK_MS) } },
      data: { status: 'failed', detail: 'Sending was interrupted and it is not known whether this message left. It was not sent again, to avoid a duplicate.' },
    });
    const idle = await this.prisma.campaign.findMany({
      where: { status: 'sending', OR: [{ lastTickAt: null }, { lastTickAt: { lt: new Date(now.getTime() - IDLE_MS) } }] },
      select: { id: true },
    });
    for (const c of idle) await this.enqueue(c.id);
  }

  /** People a campaign would go to if it started now: its lists and segments, each person once, after exclusions and the frequency cap. */
  async eligibleCount(campaign: Campaign): Promise<number> {
    return (await this.audience.count(campaign)).total;
  }

  /**
   * Moves a scheduled campaign to sending and fixes its recipients: everyone
   * subscribed now on its lists (in the chosen segments), each once, minus
   * suppressed addresses, addresses checked as bad (and risky ones when
   * asked), exclusions and the frequency cap (sending/audience.service.ts).
   * A subject-line test then splits them. Safe to call twice.
   */
  async start(campaignId: string): Promise<boolean> {
    const started = await this.prisma.$transaction(
      async (tx) => {
        const claimed = await tx.campaign.updateMany({
          where: { id: campaignId, status: 'scheduled' },
          data: { status: 'sending', startedAt: new Date(), waitingReason: '' },
        });
        if (claimed.count === 0) return null;
        const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { segment: true, list: true } });
        // Delivery in each person's time zone keeps the organisation's quiet hours in that zone.
        const org = campaign.localDelivery ? await this.settings.of(campaign.organizationId) : null;
        const quiet = org?.quietHoursEnabled ? { start: org.quietStart, end: org.quietEnd } : null;
        const audience = await this.audience.snapshot(tx, campaign, new Date(), quiet);
        const targets = await this.audience.views(campaign.id);
        await tx.campaign.update({
          where: { id: campaign.id },
          data: { audienceSummary: { include: targets.include, exclude: targets.exclude, matched: audience.matched, excluded: audience.excluded, capped: audience.capped } as unknown as Prisma.InputJsonValue },
        });
        if (campaign.segment) await tx.campaign.update({ where: { id: campaign.id }, data: { segmentName: campaign.segment.name } });
        if (campaign.trackClicks) {
          // The links as sent: with UTM tags and the footer text (lib/prepare.ts).
          const links = trackableLinks((await this.settings.prepared(campaign, tx)).html);
          await tx.campaignLink.createMany({ data: links.map((url, idx) => ({ campaignId: campaign.id, idx, url })), skipDuplicates: true });
        }
        const total = await tx.campaignMessage.count({ where: { campaignId: campaign.id } });
        await tx.campaign.update({ where: { id: campaign.id }, data: { totalRecipients: total } });
        await this.abTests.split(tx, campaign, total);
        await this.events.emit('campaign.started', { id: campaign.id, name: campaign.name, recipients: total }, { organizationId: campaign.organizationId }, tx);
        return campaign;
      },
      { timeout: 120_000 },
    );
    if (started) await this.enqueue(campaignId);
    return Boolean(started);
  }

  private lockKey(campaignId: string): string {
    return `campaigns:tick:${campaignId}`;
  }

  private async lock(campaignId: string): Promise<string | null> {
    const token = randomHex(8);
    const ok = await this.redis.client.set(this.lockKey(campaignId), token, 'PX', LOCK_MS, 'NX');
    return ok === 'OK' ? token : null;
  }

  private async unlock(campaignId: string, token: string): Promise<void> {
    await this.redis.client.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      this.lockKey(campaignId),
      token,
    );
  }

  /** Reserves one message of today's cap. False when the cap is used up. */
  private async reserve(domainId: string, day: string, cap: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ sent: number }>>`
      INSERT INTO campaign_domain_days (sending_domain_id, day, provider, sent)
      VALUES (${domainId}::uuid, ${day}, 'all', 1)
      ON CONFLICT (sending_domain_id, day, provider)
      DO UPDATE SET sent = campaign_domain_days.sent + 1 WHERE campaign_domain_days.sent < ${cap}
      RETURNING sent`;
    return rows.length > 0;
  }

  private async release(domainId: string, day: string): Promise<void> {
    await this.prisma.campaignDomainDay.updateMany({
      where: { sendingDomainId: domainId, day, provider: 'all', sent: { gt: 0 } },
      data: { sent: { decrement: 1 } },
    });
  }

  private async countProvider(domainId: string, day: string, provider: MailboxProvider): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO campaign_domain_days (sending_domain_id, day, provider, sent)
      VALUES (${domainId}::uuid, ${day}, ${provider}, 1)
      ON CONFLICT (sending_domain_id, day, provider) DO UPDATE SET sent = campaign_domain_days.sent + 1`;
  }

  private paceKey(domainId: string, provider: MailboxProvider, minute: number): string {
    return `campaigns:pace:${domainId}:${provider}:${minute}`;
  }

  /** The message one recipient gets, and its envelope. */
  build(
    campaign: FullCampaign,
    messageId: string,
    subscriber: CampaignSubscriber,
    links: string[],
    /** Send through: the provider's headers for this message's bounce token. */
    providerHeaders?: (token: string) => Array<[string, string]>,
  ): { message: OutgoingMessage; from: string; envid: string } {
    const domain = campaign.sendingDomain.name;
    const token = this.mailer.bounceToken(messageId);
    const unsubscribeUrl = this.support.unsubscribeUrl(subscriber.id, campaign.id);
    const content = renderFor(
      { subject: campaign.subject, html: campaign.html, text: campaign.text },
      {
        email: subscriber.email,
        name: subscriber.name,
        fields: (subscriber.fields ?? {}) as Record<string, unknown>,
        unsubscribeUrl,
        postalAddress: campaign.list.postalAddress,
        listName: campaign.list.name,
        clickUrls: links.map((_url, idx) => this.support.clickUrl(messageId, idx)),
        webVersionUrl: this.support.webVersionUrl(messageId),
      },
      {
        links: campaign.trackClicks ? links : undefined,
        openPixelUrl: campaign.trackOpens ? this.support.openUrl(messageId) : undefined,
        webVersionLine: campaign.webVersionLink,
      },
    );
    const listName = campaign.list.name.replace(/["\\\r\n<>]/g, '').trim();
    const listId = `<${uuidToHex(campaign.list.id)}.list-id.${domain}>`;
    return {
      from: this.mailer.bounceAddress(token, domain),
      envid: token,
      message: {
        from: { name: campaign.fromName, address: `${campaign.fromLocalPart}@${domain}` },
        to: subscriber.email,
        replyTo: campaign.replyTo || undefined,
        subject: content.subject,
        html: content.html,
        text: content.text,
        messageId: `${uuidToHex(messageId)}.${uuidToHex(campaign.id).slice(0, 12)}@${domain}`,
        headers: [
          // RFC 8058: providers show their own unsubscribe button and POST here; no sign-in needed.
          ['List-Unsubscribe', `<${unsubscribeUrl}>`],
          ['List-Unsubscribe-Post', 'List-Unsubscribe=One-Click'],
          ['List-Id', listName ? `${encodeWords(listName)} ${listId}` : listId],
          // Gmail groups its feedback-loop figures by this.
          ['Feedback-ID', `${uuidToHex(campaign.id).slice(0, 16)}:${uuidToHex(campaign.organizationId).slice(0, 16)}:campaigns:rexo`],
          // Lets a complaint report that quotes the message be matched to it.
          ['X-Rexo-Message', token],
          ['Precedence', 'bulk'],
          ...(providerHeaders ? providerHeaders(token) : []),
        ],
      },
    };
  }

  private async setWaiting(campaignId: string, reason: string): Promise<void> {
    await this.prisma.campaign.updateMany({ where: { id: campaignId, status: 'sending' }, data: { waitingReason: reason } });
  }

  /** Sends one batch of a campaign and queues the next tick. */
  async tick(campaignId: string, now = new Date()): Promise<void> {
    // Marketing off: nothing is sent and no next tick is queued; the sweep wakes the campaign once it is back on.
    if (!(await this.support.campaignsOn())) return;
    const lock = await this.lock(campaignId);
    if (!lock) return;
    let conn: SmtpConnection | null = null;
    let next: number | null = null;
    try {
      const campaign = await this.prisma.campaign.findUnique({ where: { id: campaignId }, include: { list: true, sendingDomain: true } });
      if (!campaign || campaign.status !== 'sending') return;
      await this.prisma.campaign.update({ where: { id: campaign.id }, data: { lastTickAt: now } });

      const domain = campaign.sendingDomain;
      if (!(await sendingAllowed(this.prisma, domain.id))) {
        await this.setWaiting(campaign.id, SENDING_SUSPENDED);
        next = 15 * 60_000;
        return;
      }
      // Send through: never let mail meant for a provider leave from this server's own address.
      const route = await this.routing.forDomain(domain);
      if (route && !route.ready) {
        await this.setWaiting(campaign.id, route.waiting);
        next = 60_000;
        return;
      }
      // A subject-line test waits between its test group and the winner.
      const ab = await this.abTests.step(campaign, now);
      if (!ab.proceed) {
        await this.setWaiting(campaign.id, ab.waiting);
        next = ab.next;
        return;
      }
      // The campaign's own rules: quiet hours and its speed (sending/delivery-gate.service.ts).
      const gate = await this.gate.before(campaign, now);
      if (!gate.proceed) {
        await this.setWaiting(campaign.id, gate.waiting);
        next = gate.next;
        return;
      }
      const day = utcDay(now);
      const cap = todayCapOf(domain);
      const capReached = `Today's limit of ${cap} messages for ${domain.name} has been reached. Sending carries on after midnight (UTC).`;
      const totals = await this.prisma.campaignDomainDay.findMany({ where: { sendingDomainId: domain.id, day } });
      const sentToday = totals.find((t) => t.provider === 'all')?.sent ?? 0;
      if (sentToday >= cap) {
        await this.setWaiting(campaign.id, capReached);
        next = nextUtcMidnight(now).getTime() - now.getTime() + 5_000;
        return;
      }

      const batch = await this.prisma.campaignMessage.findMany({
        // Messages waiting for the person's own time zone are not due yet.
        where: { campaignId: campaign.id, status: 'queued', ...this.gate.due(now) },
        orderBy: [{ sendAfter: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }, { id: 'asc' }],
        take: Math.min(BATCH, gate.budget),
      });
      if (batch.length === 0) {
        const later = await this.gate.later(campaign, now);
        if (later) {
          await this.setWaiting(campaign.id, later.waiting);
          next = later.next;
          return;
        }
        const inFlight = await this.prisma.campaignMessage.count({ where: { campaignId: campaign.id, status: 'sending' } });
        if (inFlight === 0) await this.finish(campaign);
        else next = 30_000;
        return;
      }

      const slow = slowdownsOf(domain.providerSlowdown, day);
      const minute = Math.floor(now.getTime() / 60_000);
      const budget = new Map<MailboxProvider, number>();
      for (const provider of PROVIDERS) {
        const factor = slow[provider]?.factor ?? 1;
        const used = Number((await this.redis.client.get(this.paceKey(domain.id, provider, minute))) ?? 0);
        let left = Math.max(0, Math.floor(PROVIDER_PER_MINUTE[provider] * factor) - used);
        if (slow[provider]) {
          const providerSent = totals.find((t) => t.provider === provider)?.sent ?? 0;
          left = Math.min(left, Math.max(0, Math.floor(cap * factor) - providerSent));
        }
        budget.set(provider, left);
      }

      const subscribers = await this.prisma.campaignSubscriber.findMany({ where: { id: { in: batch.map((m) => m.subscriberId).filter((id): id is string => Boolean(id)) } } });
      const byId = new Map(subscribers.map((s) => [s.id, s]));
      const suppressed = new Set(
        (await this.prisma.campaignSuppression.findMany({ where: { organizationId: campaign.organizationId, email: { in: batch.map((m) => m.email) } }, select: { email: true } })).map(
          (s) => s.email,
        ),
      );
      const links = campaign.trackClicks
        ? (await this.prisma.campaignLink.findMany({ where: { campaignId: campaign.id }, orderBy: { idx: 'asc' } })).map((l) => l.url)
        : [];
      const variants = storedVariants(campaign.abVariants);
      const org = await this.settings.of(campaign.organizationId);
      const prepared = this.settings.prepare(campaign, org);
      const capped = await this.gate.capped(campaign, batch, now);
      // Delivery in each person's time zone: quiet hours apply on each person's own clock.
      const personalQuiet = campaign.localDelivery && org.quietHoursEnabled ? { start: org.quietStart, end: org.quietEnd } : null;
      const fallbackZone = isTimeZone(campaign.timeZone) ? campaign.timeZone : 'UTC';

      // multi-ip: null when the campaign has no IP pool (Postfix then follows the domain, organisation and server default).
      // Send through: a provider wins over the pool (Postfix asks the relay map first), so no address is picked.
      const pickIp = route ? null : await this.sendingIps.picker(campaign.ipPoolId);

      let paced: MailboxProvider | null = null;
      let sent = 0;
      for (const [index, msg] of batch.entries()) {
        if (index > 0 && index % 20 === 0) {
          await this.redis.client.pexpire(this.lockKey(campaign.id), LOCK_MS);
          const status = await this.prisma.campaign.findUnique({ where: { id: campaign.id }, select: { status: true } });
          if (status?.status !== 'sending') return;
          if (!(await this.support.campaignsOn())) return;
        }
        const subscriber = msg.subscriberId ? byId.get(msg.subscriberId) : undefined;
        if (!subscriber || subscriber.status !== 'subscribed' || suppressed.has(msg.email)) {
          await this.prisma.campaignMessage.updateMany({
            where: { id: msg.id, status: 'queued' },
            data: { status: 'skipped', detail: 'Left out: the address unsubscribed, bounced or was suppressed after the campaign started.' },
          });
          continue;
        }
        if (capped.has(msg.email)) {
          await this.prisma.campaignMessage.updateMany({
            where: { id: msg.id, status: 'queued' },
            data: { status: 'skipped', detail: `Left out by the frequency cap: the address got another campaign or a workflow email in the last ${campaign.frequencyCapHours} hours.` },
          });
          continue;
        }
        if (personalQuiet) {
          // Placed outside quiet hours when sending started; this catches a message that comes due
          // late (after a pause, say) at a time that is quiet where the person lives: it waits for the morning there.
          const until = quietUntil(now, { zone: isTimeZone(subscriber.timeZone) ? subscriber.timeZone : fallbackZone, ...personalQuiet });
          if (until) {
            await this.prisma.campaignMessage.updateMany({ where: { id: msg.id, status: 'queued' }, data: { sendAfter: until } });
            continue;
          }
        }
        const provider = providerOf(msg.email);
        if ((budget.get(provider) ?? 0) <= 0) {
          paced = provider;
          continue;
        }
        if (!(await this.reserve(domain.id, day, cap))) {
          await this.setWaiting(campaign.id, capReached);
          next = nextUtcMidnight(now).getTime() - now.getTime() + 5_000;
          return;
        }
        const claimed = await this.prisma.campaignMessage.updateMany({
          where: { id: msg.id, status: 'queued' },
          data: { status: 'sending', claimedAt: new Date(), provider, ...(pickIp ? { sendIp: await pickIp() } : {}) },
        });
        if (claimed.count === 0) {
          await this.release(domain.id, day);
          continue;
        }
        budget.set(provider, (budget.get(provider) ?? 0) - 1);
        await this.redis.client.multi().incr(this.paceKey(domain.id, provider, minute)).expire(this.paceKey(domain.id, provider, minute), 120).exec();

        const built = this.build({ ...prepared, ...this.abTests.contentOf(campaign, variants, msg.variant) }, msg.id, subscriber, links, route?.headers);
        try {
          conn ??= await this.mailer.open();
          const response = await conn.send({ from: built.from, to: msg.email, envid: built.envid }, this.mailer.render(built.message));
          await this.prisma.campaignMessage.update({ where: { id: msg.id }, data: { status: 'sent', sentAt: new Date(), detail: trimDetail(response) } });
          await this.countProvider(domain.id, day, provider);
          await this.gate.sent(campaign, now);
          void this.campaignEvents.message('sent', msg);
          sent += 1;
        } catch (err) {
          const smtp = err instanceof SmtpError ? err : new SmtpError(err instanceof Error ? err.message : String(err), 0, 'connect');
          if (smtp.uncertain) {
            await this.prisma.campaignMessage.update({
              where: { id: msg.id },
              data: { status: 'failed', detail: trimDetail(`The mail server stopped answering after the message was handed over, so it may have been sent. It was not sent again, to avoid a duplicate. (${smtp.message})`) },
            });
            conn?.destroy();
            conn = null;
            continue;
          }
          await this.release(domain.id, day);
          if (smtp.temporary) {
            // Postfix (or Rspamd behind it) asked to try later: put the
            // message back and stop this batch.
            await this.prisma.campaignMessage.update({ where: { id: msg.id }, data: { status: 'queued', claimedAt: null } });
            await this.setWaiting(campaign.id, `The mail server asked to try again later (${smtp.message}). Sending resumes automatically.`);
            conn?.destroy();
            conn = null;
            next = 60_000;
            return;
          }
          await this.prisma.campaignMessage.update({ where: { id: msg.id }, data: { status: 'failed', detail: trimDetail(`Refused by the mail server: ${smtp.message}`) } });
        }
      }

      if (paced) {
        await this.setWaiting(
          campaign.id,
          `Pacing: ${PROVIDER_LABEL[paced]} ${slow[paced] ? 'is being sent to more slowly at the moment' : `gets at most ${PROVIDER_PER_MINUTE[paced]} messages a minute`} from ${domain.name}.`,
        );
        next = 60_000 - (now.getTime() % 60_000) + 500;
      } else {
        if (sent > 0) await this.setWaiting(campaign.id, '');
        next = 0;
      }
    } catch (err) {
      log('error', 'A campaign batch failed; it will be retried.', { campaignId, err });
      next = 60_000;
    } finally {
      if (conn) await conn.close();
      await this.unlock(campaignId, lock).catch(() => undefined);
      if (next !== null) await this.enqueue(campaignId, next).catch((err: unknown) => log('error', 'Could not queue the next campaign batch.', { campaignId, err }));
    }
  }

  private async finish(campaign: Campaign): Promise<void> {
    const done = await this.prisma.campaign.updateMany({
      where: { id: campaign.id, status: 'sending' },
      data: { status: 'sent', finishedAt: new Date(), waitingReason: '' },
    });
    if (done.count > 0) {
      const sent = await this.prisma.campaignMessage.count({ where: { campaignId: campaign.id, status: 'sent' } });
      await this.events.emitQuietly('campaign.sent', { id: campaign.id, name: campaign.name, sent }, { organizationId: campaign.organizationId });
    }
  }

  /** Pauses a sending campaign when bounces or complaints pass the safe levels. */
  async checkHealth(campaignId: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<void> {
    const campaign = await db.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign || campaign.status !== 'sending') return;
    const [sent, bounced, complained] = await Promise.all([
      db.campaignMessage.count({ where: { campaignId, status: 'sent' } }),
      db.campaignMessage.count({ where: { campaignId, delivery: 'bounced' } }),
      db.campaignMessage.count({ where: { campaignId, complainedAt: { not: null } } }),
    ]);
    const reason = pauseReason({ sent, bounced, complained });
    if (!reason) return;
    const paused = await db.campaign.updateMany({ where: { id: campaignId, status: 'sending' }, data: { status: 'paused', pausedReason: reason, waitingReason: '', pausedAt: new Date() } });
    if (paused.count > 0) {
      await this.events.emitQuietly('campaign.paused', { id: campaignId, name: campaign.name, automatic: true, reason }, { organizationId: campaign.organizationId });
    }
  }
}
