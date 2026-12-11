import Anthropic from '@anthropic-ai/sdk';
import { PROVIDERS } from './catalog';
import { AiProviderError, codeForStatus } from './errors';
import type { AdapterConfig, AiAdapter, GenerateRequest, GenerateResult, StopReason, TestResult } from './types';

/** Turns whatever the Anthropic SDK threw into an AiProviderError, using the SDK's typed errors. */
export function mapAnthropicError(err: unknown, signal?: AbortSignal): AiProviderError {
  if (err instanceof AiProviderError) return err;
  if (err instanceof Anthropic.APIUserAbortError || signal?.aborted) return new AiProviderError('cancelled');
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiProviderError('bad_key', err.status);
  }
  if (err instanceof Anthropic.RateLimitError) return new AiProviderError('rate_limited', err.status);
  if (err instanceof Anthropic.NotFoundError) return new AiProviderError('model_not_found', err.status);
  if (err instanceof Anthropic.APIConnectionError) return new AiProviderError('provider_down');
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    return new AiProviderError(codeForStatus(status), status);
  }
  return new AiProviderError('provider_down');
}

/**
 * Anthropic's Claude models through the official `@anthropic-ai/sdk`.
 *
 * Requests carry only `model`, `max_tokens`, `system` and `messages`:
 * current models reject `temperature`, `top_p` and `top_k`, refuse an
 * assistant prefill, and no longer take a thinking budget, so none of those
 * are ever sent. Thinking is left to the model's default.
 */
export class AnthropicAdapter implements AiAdapter {
  readonly kind = 'anthropic' as const;
  private readonly client: Anthropic;

  constructor(config: AdapterConfig) {
    if (!config.apiKey) throw new AiProviderError('bad_key');
    this.client = new Anthropic({
      apiKey: config.apiKey,
      // Explicit, so ANTHROPIC_BASE_URL in the environment is never used.
      baseURL: config.overrideBaseUrl ?? PROVIDERS.anthropic.defaultBaseUrl,
      timeout: config.timeoutMs ?? 120_000,
      maxRetries: 1,
      logLevel: 'off',
    });
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    // The domain's instructions and training come first and are marked for
    // prompt caching; the person's own examples follow, outside the cached part.
    const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: request.system.stable, cache_control: { type: 'ephemeral' } }];
    if (request.system.variable) system.push({ type: 'text', text: request.system.variable });
    let message: Anthropic.Message;
    try {
      const stream = this.client.messages.stream(
        {
          model: request.model,
          max_tokens: request.maxOutputTokens,
          system,
          messages: [{ role: 'user', content: request.user }],
        },
        { signal: request.signal },
      );
      if (request.onText) stream.on('text', (delta) => request.onText?.(delta));
      message = await stream.finalMessage();
    } catch (err) {
      throw mapAnthropicError(err, request.signal);
    }
    const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    let stopReason: StopReason = 'other';
    if (message.stop_reason === 'refusal') stopReason = 'refused';
    else if (message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence') stopReason = 'end';
    else if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') stopReason = 'length';
    const usage = message.usage;
    return {
      text,
      inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
      estimated: false,
      stopReason,
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const ids: string[] = [];
      for await (const model of this.client.models.list({ limit: 100 }, { signal })) {
        ids.push(model.id);
        if (ids.length >= 500) break;
      }
      return ids;
    } catch (err) {
      throw mapAnthropicError(err, signal);
    }
  }

  async testConnection(_model?: string, signal?: AbortSignal): Promise<TestResult> {
    return { models: await this.listModels(signal) };
  }
}
