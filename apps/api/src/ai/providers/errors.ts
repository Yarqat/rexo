/**
 * Every provider failure becomes one of these codes with a plain sentence.
 * Nothing from the provider's own error text is passed on: it can echo the
 * request, and its wording is written for developers.
 */
export type AiErrorCode =
  | 'bad_key'
  | 'rate_limited'
  | 'no_credit'
  | 'model_not_found'
  | 'provider_down'
  | 'request_rejected'
  | 'refused'
  | 'blocked_address'
  | 'cancelled';

const MESSAGES: Record<AiErrorCode, string> = {
  bad_key: 'The AI provider did not accept the API key. Check the key in the AI drafting settings of the admin panel.',
  rate_limited: 'The AI provider is limiting requests right now. Wait a minute and try again.',
  no_credit: 'The AI provider refused because the account has no credit or has reached its spending limit. Check the account with the provider.',
  model_not_found: 'The AI provider does not know this model, or the key cannot use it. Choose another model in the AI drafting settings.',
  provider_down: 'The AI provider could not be reached or is having problems. Try again in a few minutes.',
  request_rejected: 'The AI provider could not handle this request. Try a shorter message, or choose another model.',
  refused: 'The AI provider declined to write this. Rephrase your instruction, or write this one yourself.',
  blocked_address:
    'This server address is on a private network. Only the server owner can set up providers on private addresses; ask them, or use a public address.',
  cancelled: 'The request was cancelled.',
};

export class AiProviderError extends Error {
  constructor(
    readonly code: AiErrorCode,
    /** HTTP status the provider answered, when there was one. Kept for logs, never shown. */
    readonly providerStatus?: number,
  ) {
    super(MESSAGES[code]);
    this.name = 'AiProviderError';
  }
}

export function aiErrorMessage(code: AiErrorCode): string {
  return MESSAGES[code];
}

/**
 * The code for an HTTP status from a provider. Used by every adapter after
 * it has picked out the SDK's own error class, so 401 means the same thing
 * whichever provider sent it.
 */
export function codeForStatus(status: number | undefined, providerCode?: string | null): AiErrorCode {
  if (status === 401 || status === 403) return 'bad_key';
  if (status === 402) return 'no_credit';
  if (status === 404) return 'model_not_found';
  // OpenAI and others send 429 with the code "insufficient_quota" when the account is out of credit.
  if (status === 429) return providerCode === 'insufficient_quota' ? 'no_credit' : 'rate_limited';
  if (status === undefined || status >= 500) return 'provider_down';
  return 'request_rejected';
}
