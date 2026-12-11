import { ApiError, FinishReason, GoogleGenAI } from '@google/genai';
import { PROVIDERS } from './catalog';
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

/** Turns whatever the Google Gen AI SDK threw into an AiProviderError, using its typed ApiError. */
export function mapGoogleError(err: unknown, signal?: AbortSignal): AiProviderError {
  if (err instanceof AiProviderError) return err;
  if (signal?.aborted) return new AiProviderError('cancelled');
  if (err instanceof ApiError) {
    // The Gemini API answers 400 (not 401) for a key it does not recognise; the
    // SDK gives no finer signal than the status, so a 400 on a model list,
    // which takes no other input, is treated as a bad key by the caller.
    return new AiProviderError(codeForStatus(err.status), err.status);
  }
  // Anything else is a failure to connect (the SDK passes fetch's own errors through).
  return new AiProviderError('provider_down');
}

const REFUSALS = new Set<string>([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
]);

/** Google's Gemini API through the official `@google/genai` SDK. */
export class GoogleAdapter implements AiAdapter {
  readonly kind = 'google' as const;
  private readonly client: GoogleGenAI;

  constructor(config: AdapterConfig) {
    if (!config.apiKey) throw new AiProviderError('bad_key');
    this.client = new GoogleGenAI({
      apiKey: config.apiKey,
      // Explicit, so GOOGLE_GENAI_USE_VERTEXAI and GOOGLE_GENAI_API_VERSION in the environment are never used.
      vertexai: false,
      apiVersion: 'v1beta',
      httpOptions: {
        baseUrl: config.overrideBaseUrl ?? PROVIDERS.google.defaultBaseUrl ?? undefined,
        timeout: config.timeoutMs ?? 120_000,
        retryOptions: { attempts: 2 },
      },
    });
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    const systemInstruction = request.system.variable ? `${request.system.stable}\n\n${request.system.variable}` : request.system.stable;
    let text = '';
    let finish: string | undefined;
    let blocked = false;
    let usage: { prompt?: number; output?: number } | null = null;
    try {
      const stream = await this.client.models.generateContentStream({
        model: request.model,
        contents: [{ role: 'user', parts: [{ text: request.user }] }],
        config: { systemInstruction, maxOutputTokens: request.maxOutputTokens, abortSignal: request.signal },
      });
      for await (const chunk of stream) {
        if (chunk.promptFeedback?.blockReason) blocked = true;
        const candidate = chunk.candidates?.[0];
        if (candidate?.finishReason) finish = candidate.finishReason;
        // Only the answer's own text: thought summaries are left out.
        const delta = (candidate?.content?.parts ?? [])
          .filter((part) => typeof part.text === 'string' && !part.thought)
          .map((part) => part.text as string)
          .join('');
        if (delta) {
          text += delta;
          request.onText?.(delta);
        }
        if (chunk.usageMetadata) {
          const meta = chunk.usageMetadata;
          usage = {
            prompt: meta.promptTokenCount,
            // Thinking is billed as output, so it counts against the limits too.
            output: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
          };
        }
      }
      if (request.signal?.aborted) throw new AiProviderError('cancelled');
    } catch (err) {
      throw mapGoogleError(err, request.signal);
    }
    let stopReason: StopReason = 'other';
    if (blocked || (finish && REFUSALS.has(finish))) stopReason = 'refused';
    else if (finish === FinishReason.STOP) stopReason = 'end';
    else if (finish === FinishReason.MAX_TOKENS) stopReason = 'length';
    const estimated = usage?.prompt === undefined;
    return {
      text,
      inputTokens: usage?.prompt ?? estimateTokens(systemInstruction + request.user),
      outputTokens: usage?.output || estimateTokens(text),
      estimated,
      stopReason,
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const pager = await this.client.models.list({ config: { pageSize: 100, abortSignal: signal } });
      const ids: string[] = [];
      for await (const model of pager) {
        // Only models that can write text; names come as "models/<id>".
        if (model.supportedActions && !model.supportedActions.includes('generateContent')) continue;
        if (model.name) ids.push(model.name.replace(/^models\//, ''));
        if (ids.length >= 500) break;
      }
      return ids;
    } catch (err) {
      const mapped = mapGoogleError(err, signal);
      if (err instanceof ApiError && err.status === 400) return Promise.reject(new AiProviderError('bad_key', 400));
      throw mapped;
    }
  }

  async testConnection(_model?: string, signal?: AbortSignal): Promise<TestResult> {
    return { models: await this.listModels(signal) };
  }
}
