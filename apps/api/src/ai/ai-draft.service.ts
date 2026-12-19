import { Injectable } from '@nestjs/common';
import type { AiProvider } from '@prisma/client';
import { ApiError, forbidden, tooManyRequests } from '../common/errors';
import { log } from '../common/logger';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import type { DraftRequestDto } from './ai.dto';
import { AiService } from './ai.service';
import { AiUsageService, type UsageScope } from './ai-usage.service';
import { buildPrompt, type DraftTask } from './prompt';
import { isProviderKind, PROVIDERS, type ProviderKind } from './providers/catalog';
import { AiProviderError, aiErrorMessage } from './providers/errors';
import { createAdapter } from './providers/factory';
import { estimateTokens, type GenerateResult } from './providers/types';

/** Drafts per mailbox per minute, on top of the organisation's monthly limits. */
export const DRAFTS_PER_MINUTE = 20;
/** Cap on what the model may write per request. Reasoning models count their thinking here too. */
export const MAX_OUTPUT_TOKENS: Record<'anthropic' | 'other', number> = { anthropic: 16000, other: 8192 };

export interface AiStatus {
  enabled: boolean;
  provider: { name: string; kind: ProviderKind; label: string; selfHosted: boolean } | null;
  model: string | null;
  /** How many of the person's own sent replies webmail should send along; 0 when learning from them is off. */
  learnFromSent: number;
  savedAnswers: Array<{ id: string; title: string; body: string }>;
  /** Shown in compose: who the mail content goes to. */
  notice: string | null;
}

/** One line of the streamed answer (newline-delimited JSON). */
export type DraftEvent =
  | { type: 'text'; text: string }
  | { type: 'done'; stopReason: GenerateResult['stopReason']; message: string | null; usage: { inputTokens: number; outputTokens: number; estimated: boolean } }
  | { type: 'error'; code: string; message: string };

export interface DraftSink {
  write(event: DraftEvent): void;
  signal: AbortSignal;
}

interface LoadedSettings {
  domainName: string;
  provider: AiProvider;
  model: string;
  learnFromSent: boolean;
  learnFromSentCount: number;
  tone: string;
  signature: string;
}

export function privacyNotice(label: string, selfHosted: boolean): string {
  return selfHosted
    ? 'Drafts are written by an AI model your administrator runs on a server they chose. When you ask for a draft, the message you are answering and your text are sent to that server.'
    : `When you ask for a draft, the message you are answering and your text are sent to ${label} to write it. Nothing is sent until you ask, and nothing is ever sent by email without you.`;
}

/**
 * Drafting for webmail users. Only ever runs when AI is switched on for the
 * mailbox's own domain; the provider key stays in the API.
 */
@Injectable()
export class AiDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly ai: AiService,
    private readonly usage: AiUsageService,
  ) {}

  private async load(mailbox: MailboxActor): Promise<LoadedSettings | null> {
    const settings = await this.prisma.aiDomainSetting.findUnique({ where: { domainId: mailbox.domainId }, include: { provider: true } });
    const provider = settings?.provider;
    if (!settings?.enabled || !provider || !settings.model || !isProviderKind(provider.kind)) return null;
    // A provider of another organisation is never used, even if a row somehow points at one.
    if (provider.organizationId !== null && provider.organizationId !== mailbox.organizationId) return null;
    const domain = await this.prisma.domain.findUnique({ where: { id: mailbox.domainId }, select: { name: true } });
    if (!domain) return null;
    return {
      domainName: domain.name,
      provider,
      model: settings.model,
      learnFromSent: settings.learnFromSent,
      learnFromSentCount: settings.learnFromSentCount,
      tone: settings.tone,
      signature: settings.signature,
    };
  }

  async status(mailbox: MailboxActor): Promise<AiStatus> {
    const loaded = await this.load(mailbox);
    if (!loaded) return { enabled: false, provider: null, model: null, learnFromSent: 0, savedAnswers: [], notice: null };
    const info = PROVIDERS[loaded.provider.kind as ProviderKind];
    const answers = await this.prisma.aiSavedAnswer.findMany({
      where: { domainId: mailbox.domainId },
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
      select: { id: true, title: true, body: true },
    });
    return {
      enabled: true,
      provider: { name: loaded.provider.name, kind: info.kind, label: info.label, selfHosted: info.selfHosted },
      model: loaded.model,
      learnFromSent: loaded.learnFromSent ? loaded.learnFromSentCount : 0,
      savedAnswers: answers,
      notice: privacyNotice(info.label, info.selfHosted),
    };
  }

  /**
   * Checks everything that can be refused with a plain HTTP error (switched
   * off, too many requests, monthly limit) and returns a function that does
   * the streaming. Nothing is streamed until these pass.
   */
  async prepare(mailbox: MailboxActor, dto: DraftRequestDto): Promise<(sink: DraftSink) => Promise<void>> {
    const loaded = await this.load(mailbox);
    if (!loaded) throw forbidden('AI drafting is not switched on for your domain. Ask your administrator.', 'ai_disabled');
    if (dto.action !== 'draft' && !dto.draft?.trim()) {
      throw new ApiError(400, 'draft_required', 'Write something first, then ask to improve, shorten or formalise it.');
    }
    if (dto.action === 'draft' && !dto.instruction?.trim() && !dto.original && !dto.draft?.trim()) {
      throw new ApiError(400, 'instruction_required', 'Say what the email should be about.');
    }

    const hit = await this.redis.hit(`rl:ai:mailbox:${mailbox.mailboxId}`, 60).catch(() => ({ count: 0, ttl: 0 }));
    if (hit.count > DRAFTS_PER_MINUTE) {
      throw tooManyRequests('You have asked for many drafts in a short time. Wait a minute and try again.', hit.ttl);
    }

    const scope: UsageScope = { organizationId: mailbox.organizationId, domainId: mailbox.domainId, domainName: loaded.domainName };
    await this.usage.reserve(scope);

    const [savedAnswers, examples, me] = await Promise.all([
      this.prisma.aiSavedAnswer.findMany({ where: { domainId: mailbox.domainId } }),
      this.prisma.aiExampleReply.findMany({ where: { domainId: mailbox.domainId } }),
      this.prisma.mailbox.findUnique({ where: { id: mailbox.mailboxId }, select: { displayName: true } }),
    ]);
    const task: DraftTask = {
      action: dto.action,
      instruction: dto.instruction ?? '',
      subject: dto.subject ?? '',
      draft: dto.draft ?? '',
      original: dto.original ? { from: dto.original.from, subject: dto.original.subject, text: dto.original.text } : null,
      senderName: me?.displayName ?? '',
      senderAddress: mailbox.address,
      // Used only when the domain allows it, and never more than it allows.
      sentExamples: loaded.learnFromSent ? (dto.sentExamples ?? []).slice(0, loaded.learnFromSentCount) : [],
    };
    const prompt = buildPrompt(
      { domainName: loaded.domainName, tone: loaded.tone, signature: loaded.signature, savedAnswers, examples },
      task,
    );
    const kind = loaded.provider.kind as ProviderKind;
    const config = this.ai.adapterConfig(loaded.provider);

    return async (sink) => {
      let written = '';
      const started = Date.now();
      try {
        const adapter = createAdapter(config);
        const result = await adapter.generate({
          model: loaded.model,
          system: prompt.system,
          user: prompt.user,
          maxOutputTokens: kind === 'anthropic' ? MAX_OUTPUT_TOKENS.anthropic : MAX_OUTPUT_TOKENS.other,
          signal: sink.signal,
          onText: (text) => {
            written += text;
            sink.write({ type: 'text', text });
          },
        });
        await this.usage.recordSuccess(scope, result.inputTokens, result.outputTokens);
        let message: string | null = null;
        if (result.stopReason === 'refused') message = aiErrorMessage('refused');
        else if (result.stopReason === 'length') message = 'The draft was cut off because it reached the length limit. Shorten it or ask for a shorter reply.';
        else if (!result.text.trim()) message = 'The AI provider returned an empty draft. Try again, or rephrase your instruction.';
        sink.write({
          type: 'done',
          stopReason: result.stopReason,
          message,
          usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, estimated: result.estimated },
        });
        log('info', 'AI draft written.', {
          provider: kind,
          model: loaded.model,
          action: dto.action,
          stopReason: result.stopReason,
          // Not named "...Tokens": log redaction hides any key containing "token".
          usageIn: result.inputTokens,
          usageOut: result.outputTokens,
          ms: Date.now() - started,
        });
      } catch (err) {
        const error = err instanceof AiProviderError ? err : new AiProviderError('provider_down');
        if (error.code === 'cancelled') {
          // The person stopped it: what was written so far still cost tokens.
          await this.usage.recordSuccess(scope, estimateTokens(prompt.system.stable + prompt.system.variable + prompt.user), estimateTokens(written)).catch(() => {});
        } else {
          await this.usage.recordFailure(scope).catch(() => {});
          sink.write({ type: 'error', code: error.code, message: error.message });
        }
        // Never the prompt, the key or the provider's own error text: only what kind of failure it was.
        log(error.code === 'cancelled' ? 'info' : 'warn', 'AI draft failed.', {
          provider: kind,
          model: loaded.model,
          code: error.code,
          providerStatus: error.providerStatus ?? null,
          unexpected: err instanceof AiProviderError ? undefined : (err as Error)?.name,
        });
      }
    };
  }
}
