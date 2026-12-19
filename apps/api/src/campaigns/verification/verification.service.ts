import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import type { RequestContext } from '../../auth/decorators';
import { ApiError, conflict, notFound, unprocessable, validationFailed } from '../../common/errors';
import { log } from '../../common/logger';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import type {
  AddressCheckDto,
  CheckAddressDto,
  CreditsDto,
  SaveVerificationDto,
  VerificationRunDto,
  VerificationRunListDto,
  VerificationSettingsDto,
} from '../campaigns.dto';
import { normalizeEmail } from '../lib/addresses';
import { resolveOrganization, scoped } from '../scope';
import { CampaignsSupport } from '../support.service';
import { NeverBounceProvider, VerificationError, type VerificationProvider, ZeroBounceProvider } from './providers';

export const VERIFY_QUEUE = 'rexo:campaigns:verify';
const KEY_PURPOSE = 'campaigns:verification-key';

interface RunData {
  runId: string;
}

function asApiError(err: VerificationError): ApiError {
  if (err.code === 'invalid_key') return unprocessable('provider_key_invalid', err.message);
  if (err.code === 'no_credits') return unprocessable('provider_no_credits', err.message);
  if (err.code === 'rate_limited') return new ApiError(429, 'provider_rate_limited', err.message);
  return new ApiError(502, 'provider_unavailable', err.message);
}

/**
 * Address checks through the organisation's own account at a verification
 * service. The key is sealed with SecretBox, never returned (only its last
 * four characters), and only sent to the provider it belongs to.
 */
@Injectable()
export class VerificationService implements OnModuleInit {
  readonly providers: Record<string, VerificationProvider>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly jobs: JobsService,
    private readonly support: CampaignsSupport,
  ) {
    const c = support.config.campaigns;
    this.providers = { zerobounce: new ZeroBounceProvider(c.zeroBounceUrl), neverbounce: new NeverBounceProvider(c.neverBounceUrl) };
  }

  onModuleInit(): void {
    this.jobs.process<RunData>(VERIFY_QUEUE, async (job) => this.processRun(job.data.runId), { concurrency: 2 });
    this.support.whenCampaignsTurnedOn(() => this.resumeRuns());
  }

  /** Checks that stopped while marketing was off carry on where they stopped. */
  async resumeRuns(): Promise<number> {
    const runs = await this.prisma.campaignVerificationRun.findMany({ where: { status: { in: ['queued', 'running'] } }, select: { id: true } });
    for (const run of runs) {
      await this.jobs
        .queue<RunData>(VERIFY_QUEUE)
        .add('run', { runId: run.id }, { jobId: `verify-${run.id}-${Date.now()}`, attempts: 8, backoff: { type: 'exponential', delay: 30_000 } });
    }
    return runs.length;
  }

  private provider(id: string): VerificationProvider {
    const provider = this.providers[id];
    if (!provider) throw new Error(`Unknown verification provider ${id}.`);
    return provider;
  }

  private async account(organizationId: string): Promise<{ provider: VerificationProvider; apiKey: string }> {
    const setting = await this.prisma.campaignVerificationSetting.findUnique({ where: { organizationId } });
    if (!setting) throw unprocessable('verification_not_set_up', 'Connect an address-verification service first, with your own API key.');
    return { provider: this.provider(setting.provider), apiKey: this.support.box.open(KEY_PURPOSE, setting.apiKeyEnc) };
  }

  async settings(actor: Actor, organizationId?: string): Promise<VerificationSettingsDto> {
    const orgId = await resolveOrganization(this.prisma, actor, organizationId);
    const setting = await this.prisma.campaignVerificationSetting.findUnique({ where: { organizationId: orgId } });
    return {
      organizationId: orgId,
      provider: setting?.provider ?? null,
      keySet: Boolean(setting),
      keyLast4: setting?.apiKeyLast4 ?? null,
      updatedAt: setting?.updatedAt ?? null,
      providers: Object.values(this.providers).map((p) => ({ id: p.id, name: p.name, pricing: p.pricing })),
    };
  }

  async save(actor: Actor, dto: SaveVerificationDto, ctx: RequestContext): Promise<VerificationSettingsDto> {
    const orgId = await resolveOrganization(this.prisma, actor, dto.organizationId, 'manage');
    const provider = this.provider(dto.provider);
    // Only a key the provider accepts is stored.
    try {
      await provider.credits(dto.apiKey);
    } catch (err) {
      if (err instanceof VerificationError) {
        if (err.code === 'invalid_key') throw validationFailed({ apiKey: err.message }, err.message);
        throw asApiError(err);
      }
      throw err;
    }
    const data = {
      provider: provider.id,
      apiKeyEnc: this.support.box.seal(KEY_PURPOSE, dto.apiKey),
      apiKeyLast4: dto.apiKey.slice(-4),
      updatedBy: actor.email,
    };
    await this.prisma.campaignVerificationSetting.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...data }, update: data });
    await this.audit.record({ action: 'campaigns.verification.save', actor, targetType: 'organization', targetId: orgId, organizationId: orgId, details: { provider: provider.id } }, ctx);
    return this.settings(actor, orgId);
  }

  async remove(actor: Actor, organizationId: string | undefined, ctx: RequestContext): Promise<void> {
    const orgId = await resolveOrganization(this.prisma, actor, organizationId, 'manage');
    await this.prisma.campaignVerificationSetting.deleteMany({ where: { organizationId: orgId } });
    await this.audit.record({ action: 'campaigns.verification.remove', actor, targetType: 'organization', targetId: orgId, organizationId: orgId }, ctx);
  }

  async credits(actor: Actor, organizationId?: string): Promise<CreditsDto> {
    const orgId = await resolveOrganization(this.prisma, actor, organizationId);
    const { provider, apiKey } = await this.account(orgId);
    try {
      return { provider: provider.id, credits: await provider.credits(apiKey), cost: provider.pricing };
    } catch (err) {
      if (err instanceof VerificationError) throw asApiError(err);
      throw err;
    }
  }

  async check(actor: Actor, dto: CheckAddressDto): Promise<AddressCheckDto> {
    const orgId = await resolveOrganization(this.prisma, actor, dto.organizationId);
    const email = normalizeEmail(dto.email);
    if (!email) throw validationFailed({ email: 'Enter a valid email address.' });
    const { provider, apiKey } = await this.account(orgId);
    try {
      const result = await provider.checkOne(apiKey, email);
      await this.prisma.campaignSubscriber.updateMany({
        where: { organizationId: orgId, email },
        data: { verification: result.result, verificationDetail: `${provider.name}: ${result.detail}`, verifiedAt: new Date() },
      });
      return { email, ...result };
    } catch (err) {
      if (err instanceof VerificationError) throw asApiError(err);
      throw err;
    }
  }

  private runDto(r: {
    id: string;
    listId: string;
    provider: string;
    status: string;
    total: number;
    checked: number;
    good: number;
    risky: number;
    bad: number;
    error: string;
    createdAt: Date;
    finishedAt: Date | null;
  }): VerificationRunDto {
    return {
      id: r.id,
      listId: r.listId,
      provider: r.provider,
      status: r.status,
      total: r.total,
      checked: r.checked,
      good: r.good,
      risky: r.risky,
      bad: r.bad,
      error: r.error,
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
    };
  }

  async startRun(actor: Actor, listId: string, ctx: RequestContext): Promise<VerificationRunDto> {
    const list = await this.prisma.campaignList.findFirst({ where: scoped(actor, { id: listId }) });
    if (!list) throw notFound('The list');
    const { provider } = await this.account(list.organizationId);
    const active = await this.prisma.campaignVerificationRun.findFirst({ where: { listId: list.id, status: { in: ['queued', 'running'] } } });
    if (active) throw conflict('verification_running', 'This list is already being checked. Wait for that check to finish.');
    const total = await this.prisma.campaignSubscriber.count({ where: { listId: list.id, status: { in: ['subscribed', 'pending'] } } });
    if (total === 0) throw unprocessable('nothing_to_check', 'This list has no subscribed addresses to check.');
    const run = await this.prisma.campaignVerificationRun.create({
      data: { organizationId: list.organizationId, listId: list.id, provider: provider.id, total, createdBy: actor.email },
    });
    await this.audit.record(
      { action: 'campaigns.verification.run', actor, targetType: 'campaign_list', targetId: list.id, target: list.name, organizationId: list.organizationId, details: { runId: run.id, total } },
      ctx,
    );
    await this.jobs.queue<RunData>(VERIFY_QUEUE).add('run', { runId: run.id }, { jobId: `verify-${run.id}`, attempts: 8, backoff: { type: 'exponential', delay: 30_000 } });
    return this.runDto(run);
  }

  async runs(actor: Actor, listId: string): Promise<VerificationRunListDto> {
    const list = await this.prisma.campaignList.findFirst({ where: scoped(actor, { id: listId }) });
    if (!list) throw notFound('The list');
    const rows = await this.prisma.campaignVerificationRun.findMany({ where: { listId: list.id }, orderBy: { createdAt: 'desc' }, take: 20 });
    return { items: rows.map((r) => this.runDto(r)) };
  }

  /**
   * Checks every subscribed address on the list that has not been checked
   * since the run started, in batches. A retried job carries on where the
   * last attempt stopped, so no address is paid for twice in one run.
   */
  async processRun(runId: string): Promise<void> {
    const run = await this.prisma.campaignVerificationRun.findUnique({ where: { id: runId } });
    if (!run || run.status === 'done' || run.status === 'failed') return;
    // Marketing off: nothing is sent to the provider. resumeRuns() starts it again once it is back on.
    if (!(await this.support.campaignsOn())) return;
    await this.prisma.campaignVerificationRun.update({ where: { id: run.id }, data: { status: 'running' } });
    let account: { provider: VerificationProvider; apiKey: string };
    try {
      account = await this.account(run.organizationId);
    } catch {
      await this.fail(run.id, 'The verification service was disconnected before the check finished.');
      return;
    }
    const { provider, apiKey } = account;
    for (;;) {
      if (!(await this.support.campaignsOn())) return;
      const batch = await this.prisma.campaignSubscriber.findMany({
        where: { listId: run.listId, status: { in: ['subscribed', 'pending'] }, OR: [{ verifiedAt: null }, { verifiedAt: { lt: run.createdAt } }] },
        select: { id: true, email: true },
        orderBy: { id: 'asc' },
        take: provider.batchSize,
      });
      if (batch.length === 0) break;
      let results: Map<string, { result: string; detail: string }>;
      try {
        results = await provider.checkMany(apiKey, batch.map((b) => b.email));
      } catch (err) {
        if (err instanceof VerificationError && !err.transient) {
          await this.fail(run.id, err.message);
          return;
        }
        await this.prisma.campaignVerificationRun.update({
          where: { id: run.id },
          data: { error: err instanceof Error ? err.message.slice(0, 300) : 'The provider could not be reached; retrying.' },
        });
        // Let the job retry with backoff.
        throw err;
      }
      const counts = { good: 0, risky: 0, bad: 0 };
      const now = new Date();
      for (const subscriber of batch) {
        // An address the provider skipped counts as risky rather than being asked about again and again.
        const r = results.get(subscriber.email) ?? { result: 'risky', detail: 'not returned by the provider' };
        counts[r.result as keyof typeof counts] += 1;
        await this.prisma.campaignSubscriber.update({
          where: { id: subscriber.id },
          data: { verification: r.result, verificationDetail: `${provider.name}: ${r.detail}`.slice(0, 200), verifiedAt: now },
        });
      }
      await this.prisma.campaignVerificationRun.update({
        where: { id: run.id },
        data: { checked: { increment: batch.length }, good: { increment: counts.good }, risky: { increment: counts.risky }, bad: { increment: counts.bad }, error: '' },
      });
    }
    const done = await this.prisma.campaignVerificationRun.update({ where: { id: run.id }, data: { status: 'done', finishedAt: new Date() } });
    await this.events.emitQuietly(
      'verification.finished',
      { runId: run.id, listId: run.listId, checked: done.checked, good: done.good, risky: done.risky, bad: done.bad },
      { organizationId: run.organizationId },
    );
  }

  private async fail(runId: string, message: string): Promise<void> {
    log('warn', 'An address check of a list stopped.', { runId, message });
    await this.prisma.campaignVerificationRun.update({ where: { id: runId }, data: { status: 'failed', error: message.slice(0, 300), finishedAt: new Date() } });
  }
}
