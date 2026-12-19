import { Injectable } from '@nestjs/common';
import type { CampaignMessage, CampaignSendingProvider, CampaignWorkflowMessage } from '@prisma/client';
import { sha256 } from '../../common/crypto';
import { clientKey } from '../../common/ip';
import { log } from '../../common/logger';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { InboundService } from '../inbound.service';
import { CampaignsSupport } from '../support.service';
import { suppress } from '../suppression';
import { WorkflowFeedback } from '../workflows.feedback';
import { PROVIDERS, type ProviderKind, WEBHOOK_SECRET_HEADER } from './catalog';
import { messageIdCandidates, type ParsedEvents, parserFor, type ProviderEvent, tokenCandidates } from './events';
import { PROVIDER_SIGNING_PURPOSE, PROVIDER_WEBHOOK_PURPOSE } from './providers.service';
import {
  asSnsMessage,
  type CertFetcher,
  isSnsUrl,
  snsCertFetcher,
  type Verdict,
  verifyBodyHmac,
  verifyMailgun,
  verifySendgrid,
  verifySns,
  verifyWebhookPassword,
} from './signatures';

/** Requests per minute one events URL takes. Providers send in bursts; SendGrid batches, others do not. */
export const EVENTS_PER_MINUTE = 1200;
/** Requests per minute per address for events URLs that do not exist (guessing). */
export const MISSES_PER_MINUTE = 30;
/** How far back an event with nothing but the recipient may be matched to a message. */
const FALLBACK_DAYS = 30;
/** How long event keys are kept to drop retries. Providers retry for at most a few days. */
const KEEP_EVENTS_DAYS = 14;

export interface ProviderEventsRequest {
  method: 'GET' | 'POST';
  raw: Buffer;
  /** Lower-case header names. */
  headers: Record<string, string | undefined>;
  query: Record<string, unknown>;
  ip: string;
}

export interface ProviderEventsResult {
  status: number;
  body: Record<string, unknown>;
  retryAfter?: number;
}

type Matched = { kind: 'campaign'; message: CampaignMessage } | { kind: 'workflow'; message: CampaignWorkflowMessage };

const TOKEN_RE = /^[0-9a-f]{48}$/;

function parseBody(raw: Buffer, contentType: string): unknown {
  const text = raw.toString('utf8');
  if (/application\/x-www-form-urlencoded/i.test(contentType)) return Object.fromEntries(new URLSearchParams(text));
  if (text.trim() === '') return null;
  // JSON, or JSON sent as text/plain (Amazon SNS).
  return JSON.parse(text) as unknown;
}

/**
 * Send through: the public events URL each sending domain's provider posts
 * bounces, complaints, unsubscribes and deliveries to
 * (/api/v1/public/campaigns/provider-events/<token>). The token finds the
 * provider; the provider's own check (signature, password) proves the
 * request is real; each event is stored by key so a retry changes nothing;
 * each is matched to the message it is about on that sending domain only,
 * and then handled exactly like a report that came back by mail.
 * Secrets never reach the logs: only the provider id and counts are logged.
 */
@Injectable()
export class ProviderEventsService {
  private fetchCert: CertFetcher = snsCertFetcher();
  /** Confirms an SNS subscription; replaced in tests. */
  confirmSubscription: (url: string) => Promise<void> = async (url) => {
    if (!isSnsUrl(url)) throw new Error('not an SNS URL');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly support: CampaignsSupport,
    private readonly inbound: InboundService,
    private readonly workflows: WorkflowFeedback,
  ) {}

  /** Tests only. */
  useCertFetcher(fetcher: CertFetcher): void {
    this.fetchCert = fetcher;
  }

  private async hit(key: string, limit: number): Promise<number | null> {
    try {
      const { count, ttl } = await this.redis.hit(key, 60);
      return count > limit ? Math.max(1, ttl) : null;
    } catch (err) {
      log('warn', 'Rate limit check skipped because Redis did not answer.', { err });
      return null;
    }
  }

  private open(purpose: string, sealed: string | null): string | null {
    if (!sealed) return null;
    try {
      return this.support.box.open(purpose, sealed);
    } catch {
      log('error', 'A stored provider secret could not be decrypted. Was REXO_SECRET_KEY changed?', { purpose });
      return null;
    }
  }

  private async reject(row: CampaignSendingProvider, reason: string): Promise<ProviderEventsResult> {
    // At most one write a minute, so a flood of bad requests cannot hammer the database.
    if (!row.lastRejectedAt || Date.now() - row.lastRejectedAt.getTime() > 60_000 || row.lastRejectedReason !== reason) {
      await this.prisma.campaignSendingProvider
        .update({ where: { id: row.id }, data: { lastRejectedAt: new Date(), lastRejectedReason: reason } })
        .catch(() => undefined);
    }
    log('warn', 'A provider webhook request was refused.', { providerId: row.id, reason });
    return { status: 401, body: { error: { code: 'invalid_signature', message: reason } } };
  }

  async handle(token: string, req: ProviderEventsRequest): Promise<ProviderEventsResult> {
    const row = TOKEN_RE.test(token) ? await this.prisma.campaignSendingProvider.findUnique({ where: { webhookToken: token } }) : null;
    if (!row) {
      const wait = await this.hit(`rl:provider-events-miss:${sha256(clientKey(req.ip)).slice(0, 32)}`, MISSES_PER_MINUTE);
      if (wait) return { status: 429, body: { error: { code: 'rate_limited', message: 'Too many requests.' } }, retryAfter: wait };
      return { status: 404, body: { error: { code: 'not_found', message: 'There is no events URL here.' } } };
    }
    const wait = await this.hit(`rl:provider-events:${row.id}`, EVENTS_PER_MINUTE);
    if (wait) return { status: 429, body: { error: { code: 'rate_limited', message: 'Too many requests.' } }, retryAfter: wait };

    const kind = row.kind as ProviderKind;
    const info = PROVIDERS[kind];
    if (!info || info.webhookAuth === 'none') return { status: 404, body: { error: { code: 'not_found', message: 'There is no events URL here.' } } };
    // Elastic Email sends GET with query parameters by default; everyone else posts.
    if (req.method === 'GET' && kind !== 'elasticemail') {
      return { status: 200, body: { ok: true, message: 'This is the events URL. Providers post events here.' } };
    }

    let body: unknown;
    try {
      body = req.method === 'GET' ? req.query : parseBody(req.raw, req.headers['content-type'] ?? '');
    } catch {
      return { status: 400, body: { error: { code: 'bad_request', message: 'The request body is not valid JSON.' } } };
    }

    // Who sent it.
    let verdict: Verdict;
    switch (info.webhookAuth) {
      case 'mailgun': {
        const key = this.open(PROVIDER_SIGNING_PURPOSE, row.signingKeyEnc);
        verdict = key ? verifyMailgun(body, key) : { ok: false, reason: 'No Mailgun webhook signing key is saved for this sending domain.' };
        break;
      }
      case 'sendgrid':
        verdict = row.publicKey ? verifySendgrid(req.raw, req.headers, row.publicKey) : { ok: false, reason: 'No SendGrid verification key is saved for this sending domain.' };
        break;
      case 'mailersend': {
        const key = this.open(PROVIDER_SIGNING_PURPOSE, row.signingKeyEnc);
        verdict = key ? verifyBodyHmac(req.raw, req.headers.signature, key, 'MailerSend') : { ok: false, reason: 'No MailerSend signing secret is saved for this sending domain.' };
        break;
      }
      case 'basic':
      case 'basic_optional': {
        const password = this.open(PROVIDER_WEBHOOK_PURPOSE, row.webhookPasswordEnc);
        verdict = password
          ? verifyWebhookPassword(req.headers.authorization, req.headers[WEBHOOK_SECRET_HEADER], password, info.webhookAuth === 'basic_optional')
          : { ok: false, reason: 'The events password could not be read. Make a new events URL.' };
        break;
      }
      case 'sns':
        return this.sns(row, body);
      case 'token':
        verdict = { ok: true };
        break;
    }
    if (!verdict.ok) return this.reject(row, verdict.reason);

    const parser = parserFor(kind);
    if (!parser) return { status: 200, body: { ok: true, accepted: 0, skipped: 0 } };
    return this.process(row, parser(body));
  }

  /** Amazon SES through SNS: confirm the subscription (after checking it), then read notifications. */
  private async sns(row: CampaignSendingProvider, body: unknown): Promise<ProviderEventsResult> {
    const msg = asSnsMessage(body);
    if (!msg) return this.reject(row, 'The request is not an Amazon SNS message.');
    const verdict = await verifySns(msg, this.fetchCert);
    if (!verdict.ok) return this.reject(row, verdict.reason);
    // Once a topic is confirmed, only that topic may post here.
    if (row.topicArn && row.topicArn !== msg.TopicArn) return this.reject(row, 'The message came from a different SNS topic than the one confirmed.');
    if (msg.Type === 'SubscriptionConfirmation') {
      if (!msg.SubscribeURL || !isSnsUrl(msg.SubscribeURL)) return this.reject(row, 'The SNS subscription link is not on an Amazon SNS address.');
      try {
        await this.confirmSubscription(msg.SubscribeURL);
      } catch (err) {
        log('warn', 'The SNS subscription could not be confirmed.', { providerId: row.id, err });
        return { status: 502, body: { error: { code: 'confirm_failed', message: 'The SNS subscription could not be confirmed. SNS will send it again.' } } };
      }
      await this.prisma.campaignSendingProvider.update({
        where: { id: row.id },
        data: { topicArn: msg.TopicArn, lastEventAt: new Date(), lastEventType: 'subscription_confirmed', lastRejectedAt: null, lastRejectedReason: null },
      });
      return { status: 200, body: { ok: true, confirmed: true } };
    }
    if (msg.Type === 'UnsubscribeConfirmation') return { status: 200, body: { ok: true } };
    if (!row.topicArn) {
      await this.prisma.campaignSendingProvider.update({ where: { id: row.id }, data: { topicArn: msg.TopicArn } });
    }
    let inner: unknown;
    try {
      inner = JSON.parse(msg.Message) as unknown;
    } catch {
      // A test message from the SNS console is plain text.
      return { status: 200, body: { ok: true, accepted: 0, skipped: 1 } };
    }
    return this.process(row, parserFor('ses')?.(inner) ?? { events: [], skipped: 1 });
  }

  private async process(row: CampaignSendingProvider, parsed: ParsedEvents): Promise<ProviderEventsResult> {
    const domain = await this.prisma.campaignSendingDomain.findUnique({ where: { id: row.sendingDomainId }, select: { id: true, name: true } });
    if (!domain) return { status: 404, body: { error: { code: 'not_found', message: 'There is no events URL here.' } } };
    let accepted = 0;
    let duplicates = 0;
    let unmatched = 0;
    let lastType: string | null = null;
    for (const event of parsed.events) {
      // Stored first: a retry, or the same event in two batches, stops here.
      const fresh = await this.prisma.campaignProviderEvent
        .create({ data: { providerId: row.id, key: event.key } })
        .then(() => true)
        .catch((err: unknown) => {
          if ((err as { code?: string }).code === 'P2002') return false;
          throw err;
        });
      if (!fresh) {
        duplicates += 1;
        continue;
      }
      try {
        const matched = await this.match(domain, event);
        if (matched?.kind === 'campaign') await this.inbound.providerEvent(matched.message, event);
        else if (matched?.kind === 'workflow') await this.workflows.providerEvent(matched.message, event);
        else {
          unmatched += 1;
          await this.unmatched(row.organizationId, event);
        }
      } catch (err) {
        // Forget the key so the provider's retry is handled.
        await this.prisma.campaignProviderEvent.delete({ where: { providerId_key: { providerId: row.id, key: event.key } } }).catch(() => undefined);
        throw err;
      }
      accepted += 1;
      lastType = event.kind;
    }
    await this.prisma.campaignSendingProvider.update({
      where: { id: row.id },
      data: { lastEventAt: new Date(), ...(lastType ? { lastEventType: lastType } : {}), eventCount: { increment: accepted } },
    });
    await this.prune();
    return { status: 200, body: { ok: true, accepted, duplicates, unmatched, skipped: parsed.skipped } };
  }

  /**
   * The message an event is about, on this sending domain and for this
   * recipient only: by the signed bounce token the provider echoed back,
   * then by Rexo's Message-ID, then the latest message to that address
   * from this domain.
   */
  async match(domain: { id: string; name: string }, event: ProviderEvent): Promise<Matched | null> {
    const ids: string[] = [];
    for (const token of tokenCandidates(event.refs)) {
      const id = this.support.tokens.verify('bounce', token, 1)?.[0];
      if (id) ids.push(id);
    }
    for (const hex of messageIdCandidates(event.refs, domain.name)) {
      ids.push(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
    }
    for (const id of [...new Set(ids)]) {
      const campaign = await this.prisma.campaignMessage.findFirst({ where: { id, email: event.email, campaign: { sendingDomainId: domain.id } } });
      if (campaign) return { kind: 'campaign', message: campaign };
      const workflow = await this.prisma.campaignWorkflowMessage.findFirst({ where: { id, email: event.email, sendingDomainId: domain.id } });
      if (workflow) return { kind: 'workflow', message: workflow };
    }
    const since = new Date(Date.now() - FALLBACK_DAYS * 86_400_000);
    const [campaign, workflow] = await Promise.all([
      this.prisma.campaignMessage.findFirst({
        where: { email: event.email, status: 'sent', sentAt: { gt: since }, campaign: { sendingDomainId: domain.id } },
        orderBy: { sentAt: 'desc' },
      }),
      this.prisma.campaignWorkflowMessage.findFirst({
        where: { email: event.email, status: 'sent', sentAt: { gt: since }, sendingDomainId: domain.id },
        orderBy: { sentAt: 'desc' },
      }),
    ]);
    if (campaign && (!workflow || (campaign.sentAt?.getTime() ?? 0) >= (workflow.sentAt?.getTime() ?? 0))) return { kind: 'campaign', message: campaign };
    if (workflow) return { kind: 'workflow', message: workflow };
    return null;
  }

  /** No message matched (a test send, or mail older than a month): the address is still kept off the lists. */
  private async unmatched(organizationId: string, event: ProviderEvent): Promise<void> {
    if (event.kind === 'hard_bounce') await suppress(this.prisma, organizationId, event.email, 'hard_bounce', event.detail);
    else if (event.kind === 'complaint') await suppress(this.prisma, organizationId, event.email, 'complaint', `Reported as ${event.feedbackType ?? 'abuse'} through the sending provider.`);
    else if (event.kind === 'unsubscribe') await suppress(this.prisma, organizationId, event.email, 'unsubscribed', event.detail);
  }

  /** At most once an hour across all processes: forget event keys older than any provider retries. */
  private async prune(): Promise<void> {
    try {
      const first = await this.redis.client.set('campaigns:provider-events:prune', '1', 'EX', 3600, 'NX');
      if (first !== 'OK') return;
      await this.prisma.campaignProviderEvent.deleteMany({ where: { receivedAt: { lt: new Date(Date.now() - KEEP_EVENTS_DAYS * 86_400_000) } } });
    } catch (err) {
      log('warn', 'Old provider event keys could not be pruned.', { err });
    }
  }
}
