import { AnthropicAdapter } from './anthropic';
import { PROVIDERS } from './catalog';
import { GoogleAdapter } from './google';
import { OpenAiCompatibleAdapter } from './openai-compatible';
import type { AdapterConfig, AiAdapter } from './types';

/** Builds the adapter for a provider. A new one per request, so a changed key takes effect at once. */
export function createAdapter(config: AdapterConfig): AiAdapter {
  switch (PROVIDERS[config.kind].family) {
    case 'anthropic':
      return new AnthropicAdapter(config);
    case 'google':
      return new GoogleAdapter(config);
    default:
      return new OpenAiCompatibleAdapter(config);
  }
}
