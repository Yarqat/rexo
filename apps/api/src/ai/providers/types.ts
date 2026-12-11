import type { ProviderKind } from './catalog';

/**
 * The system prompt in two parts. `stable` is the same for every request of
 * a domain (instructions, tone, saved answers, examples) and comes first, so
 * providers that cache prompt prefixes can reuse it. `variable` changes per
 * person (their own sent replies) and follows it.
 */
export interface SystemPrompt {
  stable: string;
  variable: string;
}

export interface GenerateRequest {
  model: string;
  system: SystemPrompt;
  /** The task, including the message being answered. One user turn. */
  user: string;
  maxOutputTokens: number;
  signal?: AbortSignal;
  /** Called with each piece of text as it arrives. */
  onText?: (delta: string) => void;
}

/** Why the model stopped. `refused` means the provider declined to write it. */
export type StopReason = 'end' | 'length' | 'refused' | 'other';

export interface GenerateResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** True when the provider did not report usage and it was estimated from the text length. */
  estimated: boolean;
  stopReason: StopReason;
}

export interface TestResult {
  /** Model ids the provider lists, or null when it has no list (then a short test request was made). */
  models: string[] | null;
}

/** One provider behind one interface. Each call talks to the provider; nothing is cached. */
export interface AiAdapter {
  readonly kind: ProviderKind;
  generate(request: GenerateRequest): Promise<GenerateResult>;
  /** Null when the provider has no model list. */
  listModels(signal?: AbortSignal): Promise<string[] | null>;
  /** Proves the address and key work. `model` is needed only for providers without a model list. */
  testConnection(model?: string, signal?: AbortSignal): Promise<TestResult>;
}

/** What an adapter needs to talk to a provider. The key is the decrypted value, held only for the call. */
export interface AdapterConfig {
  kind: ProviderKind;
  apiKey: string | null;
  /** For Azure and OpenAI-compatible servers; ignored for providers with a fixed address. */
  baseUrl: string | null;
  /** Refuse to connect to private, loopback or link-local addresses (set for organisation-owned providers). */
  publicOnly: boolean;
  /** Tests only: send every request to this address instead of the provider's. */
  overrideBaseUrl?: string;
  /** Milliseconds before a request is given up. */
  timeoutMs?: number;
}

/** Rough tokens for text when a provider does not say: about four characters each. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
