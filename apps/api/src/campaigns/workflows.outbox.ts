import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CampaignWorkflowAction } from '@prisma/client';
import { randomHex, randomToken } from '../common/crypto';
import { log } from '../common/logger';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import { BlockedAddressError, checkTarget, WEBHOOK_NETWORK, type WebhookNetworkPolicy } from '../identity/webhooks/address-policy';
import { sendWebhook } from '../identity/webhooks/webhook-sender';
import { retryDelaySeconds } from '../identity/webhooks/webhooks.dispatcher';
import { JobsService } from '../jobs/jobs.service';
import { buildMessage } from './lib/mime';
import { trimDetail } from './lib/pacing';
import { escapeHtml } from './lib/render';
import { parseHostPort, SmtpConnection, SmtpError } from './lib/smtp';
import { CampaignsSupport } from './support.service';

export const WORKFLOW_ACTIONS_QUEUE = 'rexo:campaigns:workflow-actions';
const SECRET_PURPOSE = 'campaign-workflow-webhook-secret';
const BATCH = 20;
const LOCK_MS = 5 * 60_000;
const STUCK_MS = 10 * 60_000;
/** A webhook is tried this many times (the first try and retries with growing waits), then given up. */
export const WEBHOOK_ATTEMPTS = 6;
/** A notification refused for now is tried this many times. */
const NOTIFY_ATTEMPTS = 5;

/**
 * Webhook and team-notification steps, sent outside the person's path so
 * a slow endpoint never holds a workflow up.
 *
 * Webhooks: POST to the step's address, signed exactly like the server's
 * other webhooks (X-Rexo-Timestamp, X-Rexo-Signature: sha256=HMAC of
 * "<timestamp>.<body>" with the organisation's workflow secret), through
 * the same sender (identity/webhooks/webhook-sender.ts): the host is
 * resolved, private, loopback and link-local addresses are refused unless
 * an organisation administrator allowed internal addresses for the
 * organisation AND the step, and the connection is pinned to the checked
 * address. Failures are retried with the dispatcher's waits; receivers can
 * use X-Rexo-Delivery to drop a repeat.
 *
 * Notifications: one plain message to an address on one of the
 * organisation's own domains, handed to the main Postfix (the normal path
 * for mail to local mailboxes), never to the campaign listener. Claimed
 * once like campaign messages: an interrupted send is never repeated.
 */
@Injectable()
export class WorkflowOutbox implements OnModuleInit {
  constructor(
    @Inject(WEBHOOK_NETWORK) private readonly network: WebhookNetworkPolicy,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jobs: JobsService,
    private readonly support: CampaignsSupport,
  ) {}

  onModuleInit(): void {
    this.jobs.process(WORKFLOW_ACTIONS_QUEUE, async () => {
      await this.run();
    }, { concurrency: 1 });
  }

  async enqueue(delayMs = 0): Promise<void> {
    await this.jobs.queue(WORKFLOW_ACTIONS_QUEUE).add('run', {}, { jobId: `wfa-${Date.now()}-${randomHex(3)}`, delay: delayMs, attempts: 1, removeOnComplete: true, removeOnFail: 100 });
  }

  // --- the organisation's signing secret ---------------------------------------------

  private newSecret(): { secret: string; secretEnc: string; secretLast4: string } {
    const secret = `whsec_${randomToken(32)}`;
    return { secret, secretEnc: this.support.box.seal(SECRET_PURPOSE, secret), secretLast4: secret.slice(-4) };
  }

  /** The settings row, made (with a new secret) the first time it is needed. */
  async settings(organizationId: string) {
    const existing = await this.prisma.campaignWorkflowSettings.findUnique({ where: { organizationId } });
    if (existing?.secretEnc) return existing;
    const fresh = this.newSecret();
    await this.prisma.campaignWorkflowSettings.upsert({
      where: { organizationId },
      create: { organizationId, secretEnc: fresh.secretEnc, secretLast4: fresh.secretLast4 },
      update: { secretEnc: fresh.secretEnc, secretLast4: fresh.secretLast4 },
    });
    return this.prisma.campaignWorkflowSettings.findUniqueOrThrow({ where: { organizationId } });
  }

  async rotateSecret(organizationId: string, by: string): Promise<string> {
    const fresh = this.newSecret();
    await this.prisma.campaignWorkflowSettings.upsert({
      where: { organizationId },
      create: { organizationId, secretEnc: fresh.secretEnc, secretLast4: fresh.secretLast4, updatedBy: by },
      update: { secretEnc: fresh.secretEnc, secretLast4: fresh.secretLast4, updatedBy: by },
    });
    return fresh.secret;
  }

  // --- sending ------------------------------------------------------------------------

  /** Actions claimed long ago without an outcome: a webhook is tried again, a notification is not. */
  async recoverStuck(now = new Date()): Promise<void> {
    const cutoff = new Date(now.getTime() - STUCK_MS);
    await this.prisma.campaignWorkflowAction.updateMany({ where: { kind: 'webhook', status: 'sending', claimedAt: { lt: cutoff } }, data: { status: 'queued', claimedAt: null } });
    const lost = await this.prisma.campaignWorkflowAction.findMany({ where: { kind: 'notify', status: 'sending', claimedAt: { lt: cutoff } } });
    for (const a of lost) await this.finish(a, 'failed', null, 'Sending was interrupted and it is not known whether the notification left. It was not sent again.', now);
  }

  /** Sends what is due. Returns how many actions were handled. One run at a time across processes. */
  async run(now = new Date()): Promise<number> {
    // Marketing off: webhooks and notifications wait in the outbox until it is back on.
    if (!(await this.support.campaignsOn())) return 0;
    const token = randomHex(8);
    if ((await this.redis.client.set('campaigns:workflow-actions', token, 'PX', LOCK_MS, 'NX')) !== 'OK') return 0;
    let handled = 0;
    try {
      const due = await this.prisma.campaignWorkflowAction.findMany({
        where: { status: 'queued', nextAttemptAt: { lte: now } },
        orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
        take: BATCH,
      });
      // Webhooks to different places go out side by side; each waits at most ten seconds.
      for (let i = 0; i < due.length; i += 5) {
        await Promise.all(due.slice(i, i + 5).map((a) => this.handle(a, now)));
        handled += due.slice(i, i + 5).length;
      }
      if (due.length === BATCH) await this.enqueue();
    } catch (err) {
      log('error', 'Sending workflow webhooks and notifications failed; it will be tried again.', { err });
    } finally {
      await this.redis.client
        .eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, 'campaigns:workflow-actions', token)
        .catch(() => undefined);
    }
    return handled;
  }

  private async handle(action: CampaignWorkflowAction, now: Date): Promise<void> {
    const claimed = await this.prisma.campaignWorkflowAction.updateMany({ where: { id: action.id, status: 'queued' }, data: { status: 'sending', claimedAt: now } });
    if (claimed.count === 0) return;
    try {
      if (action.kind === 'webhook') await this.webhook(action, now);
      else await this.notify(action, now);
    } catch (err) {
      log('error', 'A workflow action failed.', { actionId: action.id, err });
      await this.retry(action, null, err instanceof Error ? err.message : String(err), now, WEBHOOK_ATTEMPTS);
    }
  }

  private async finish(action: CampaignWorkflowAction, status: 'delivered' | 'sent' | 'failed', statusCode: number | null, error: string, now: Date): Promise<void> {
    await this.prisma.campaignWorkflowAction.update({
      where: { id: action.id },
      data: { status, statusCode, error: trimDetail(error), doneAt: now, claimedAt: null, attempts: { increment: 1 } },
    });
    const what = action.kind === 'webhook' ? 'Webhook' : `Notification to ${action.target}`;
    const detail =
      status === 'failed' ? `${what} failed: ${error}` : action.kind === 'webhook' ? `Webhook delivered${statusCode ? ` (${statusCode})` : ''}` : `Notification sent to ${action.target}`;
    await this.prisma.campaignWorkflowVisit.updateMany({ where: { id: action.visitId }, data: { detail: trimDetail(detail) } });
  }

  private async retry(action: CampaignWorkflowAction, statusCode: number | null, error: string, now: Date, limit: number): Promise<void> {
    const attempts = action.attempts + 1;
    if (attempts >= limit) return this.finish(action, 'failed', statusCode, `${error} (tried ${attempts} times)`, now);
    await this.prisma.campaignWorkflowAction.update({
      where: { id: action.id },
      data: {
        status: 'queued',
        attempts,
        statusCode,
        error: trimDetail(error),
        claimedAt: null,
        nextAttemptAt: new Date(now.getTime() + retryDelaySeconds(attempts) * 1000),
      },
    });
  }

  private async webhook(action: CampaignWorkflowAction, now: Date): Promise<void> {
    const settings = await this.settings(action.organizationId);
    const internal = action.allowInternal && settings.allowInternalWebhooks;
    const policy: WebhookNetworkPolicy = internal ? { ...this.network, allowPrivateAddresses: true } : this.network;
    // A private address is refused for good, not retried.
    try {
      await checkTarget(action.target, policy);
    } catch (err) {
      if (err instanceof BlockedAddressError && /private or local|start with https|user name/.test(err.message)) {
        return this.finish(action, 'failed', null, err.message, now);
      }
    }
    const secret = this.support.box.open(SECRET_PURPOSE, settings.secretEnc);
    const body = JSON.stringify(action.payload);
    const result = await sendWebhook(policy, action.target, secret, { 'X-Rexo-Event': 'workflow.webhook', 'X-Rexo-Delivery': action.id }, body);
    if (result.ok) return this.finish(action, 'delivered', result.statusCode, '', now);
    await this.retry(action, result.statusCode, result.error ?? 'The endpoint could not be reached.', now, WEBHOOK_ATTEMPTS);
  }

  private async notify(action: CampaignWorkflowAction, now: Date): Promise<void> {
    const payload = (action.payload ?? {}) as { subject?: string; text?: string };
    const hostname = this.support.config.hostname;
    const { host, port } = parseHostPort(this.support.config.postfixAddr);
    let conn: SmtpConnection | null = null;
    try {
      conn = await SmtpConnection.open(host, port, hostname);
      await conn.send(
        { from: '', to: action.target },
        buildMessage({
          from: { name: 'Rexo.email workflows', address: `no-reply@${hostname}` },
          to: action.target,
          subject: payload.subject || 'Workflow notification',
          html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;white-space:pre-wrap">${escapeHtml(payload.text ?? '')}</div>`,
          text: payload.text ?? '',
          messageId: `${action.id.replace(/-/g, '')}.workflow@${hostname}`,
          headers: [
            ['Auto-Submitted', 'auto-generated'],
            ['X-Rexo-Workflow', action.workflowId],
          ],
        }),
      );
      await this.finish(action, 'sent', null, '', now);
    } catch (err) {
      const smtp = err instanceof SmtpError ? err : new SmtpError(err instanceof Error ? err.message : String(err), 0, 'connect');
      if (smtp.uncertain) return this.finish(action, 'failed', null, `The mail server stopped answering after the notification was handed over, so it may have been sent. (${smtp.message})`, now);
      if (smtp.temporary) return this.retry(action, null, smtp.message, now, NOTIFY_ATTEMPTS);
      await this.finish(action, 'failed', null, `Refused by the mail server: ${smtp.message}`, now);
    } finally {
      if (conn) await conn.close();
    }
  }
}
