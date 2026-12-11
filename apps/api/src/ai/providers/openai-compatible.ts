import OpenAI from 'openai';
import { isBlockedAddress, publicOnlyFetch } from '../net-guard';
import { PROVIDERS, type ProviderKind } from './catalog';
import { AiProviderError, codeForStatus } from './errors';
import {
  type AdapterConfig,
  type AiAdapter,
  estimateTokens,
  type GenerateRequest,
  type GenerateResult,
  type StopReason,
  type TestResult,
} from './types';

/** Placeholder sent to servers that need no key; the SDK insists on a value. Ollama and vLLM ignore it. */
const NO_KEY = 'not-needed';

/** Turns whatever the OpenAI SDK threw into an AiProviderError, by its typed error classes. */
export function mapOpenAiError(err: unknown, signal?: AbortSignal): AiProviderError {
  if (err instanceof AiProviderError) return err;
  if (isBlockedAddress(err)) return new AiProviderError('blocked_address');
  if (err instanceof OpenAI.APIUserAbortError || signal?.aborted) return new AiProviderError('cancelled');
  if (err instanceof OpenAI.APIConnectionError) return new AiProviderError('provider_down');
  if (err instanceof OpenAI.APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    const code = typeof err.code === 'string' ? err.code : null;
    return new AiProviderError(codeForStatus(status, code), status);
  }
  return new AiProviderError('provider_down');
}

/** Model ids from a /models answer: `{ data: [...] }` from most servers, a bare array from some (Together). */
export function modelIds(body: unknown): string[] {
  const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown })?.data) ? (body as { data: unknown[] }).data : [];
  const ids = list
    .map((item) => (typeof (item as { id?: unknown })?.id === 'string' ? (item as { id: string }).id : null))
    .filter((id): id is string => !!id);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/**
 * OpenAI, and every provider that documents an OpenAI-compatible API (xAI,
 * Mistral, Groq, DeepSeek, OpenRouter, Together, Azure OpenAI's v1 API and
 * self-hosted servers such as Ollama, vLLM, LM Studio and LocalAI), through
 * the official `openai` SDK with the provider's base URL.
 */
export class OpenAiCompatibleAdapter implements AiAdapter {
  readonly kind: ProviderKind;
  private readonly client: OpenAI;
  private readonly info;

  constructor(config: AdapterConfig) {
    this.kind = config.kind;
    this.info = PROVIDERS[config.kind];
    const baseURL = config.overrideBaseUrl ?? (this.info.needsBaseUrl ? config.baseUrl : this.info.defaultBaseUrl);
    if (!baseURL) throw new AiProviderError('request_rejected');
    const key = config.apiKey || NO_KEY;
    // Azure's v1 API takes the key in an `api-key` header; a Bearer token there means Microsoft Entra.
    const azure = config.kind === 'azure_openai';
    this.client = new OpenAI({
      apiKey: key,
      // Always explicit, so OPENAI_BASE_URL, OPENAI_ORG_ID and friends in the environment are never used.
      baseURL,
      organization: null,
      project: null,
      webhookSecret: null,
      adminAPIKey: null,
      timeout: config.timeoutMs ?? 120_000,
      maxRetries: 1,
      // The SDK's own logging could print request details; Rexo logs failures itself, without content.
      logLevel: 'off',
      defaultHeaders: azure ? { 'api-key': key, Authorization: null } : undefined,
      ...(config.publicOnly ? { fetch: publicOnlyFetch } : {}),
    });
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    // Stable part first: OpenAI and several others cache matching prompt prefixes automatically.
    const systemText = request.system.variable ? `${request.system.stable}\n\n${request.system.variable}` : request.system.stable;
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemText },
      { role: 'user', content: request.user },
    ];
    const cap = this.info.maxTokensParam === 'max_completion_tokens' ? { max_completion_tokens: request.maxOutputTokens } : { max_tokens: request.maxOutputTokens };
    let text = '';
    let finish: string | null = null;
    let refusal = '';
    let usage: { prompt_tokens: number; completion_tokens: number } | null = null;
    try {
      const stream = await this.client.chat.completions.create(
        {
          model: request.model,
          messages,
          stream: true,
          ...cap,
          ...(this.info.streamUsageOption ? { stream_options: { include_usage: true } } : {}),
        },
        { signal: request.signal },
      );
      for await (const chunk of stream) {
        // Usage arrives on the last chunk (with no choices) or, for some servers, on every chunk.
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta?.content ?? '';
        if (delta) {
          text += delta;
          request.onText?.(delta);
        }
        if (choice.delta?.refusal) refusal += choice.delta.refusal;
        if (choice.finish_reason) finish = choice.finish_reason;
      }
      // The SDK ends the loop quietly when the request is aborted mid-stream.
      if (request.signal?.aborted) throw new AiProviderError('cancelled');
    } catch (err) {
      throw mapOpenAiError(err, request.signal);
    }
    let stopReason: StopReason = 'other';
    if (refusal || finish === 'content_filter') stopReason = 'refused';
    else if (finish === 'stop') stopReason = 'end';
    else if (finish === 'length') stopReason = 'length';
    const estimated = !usage;
    return {
      text,
      inputTokens: usage?.prompt_tokens ?? estimateTokens(`${systemText}\n${request.user}`),
      outputTokens: usage?.completion_tokens ?? estimateTokens(text),
      estimated,
      stopReason,
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    if (!this.info.listsModels) return null;
    try {
      // A plain GET rather than client.models.list(), because some compatible servers answer with a bare array.
      return modelIds(await this.client.get<unknown>('/models', { signal }));
    } catch (err) {
      throw mapOpenAiError(err, signal);
    }
  }

  async testConnection(model?: string, signal?: AbortSignal): Promise<TestResult> {
    const models = await this.listModels(signal);
    if (models) return { models };
    if (!model) throw new AiProviderError('model_not_found');
    // No model list (Azure): a tiny request proves the address, key and deployment.
    await this.generate({ model, system: { stable: 'Reply with the word OK.', variable: '' }, user: 'OK?', maxOutputTokens: 64, signal });
    return { models: null };
  }
}
