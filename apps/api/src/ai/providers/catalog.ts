/**
 * The AI providers Rexo can draft with, and what each needs. Model names
 * are not hard-coded lists: the administrator picks from the provider's
 * live model list where it has one, or types a model id. `suggestions` are
 * a few documented defaults, shown as suggestions only, checked against
 * each provider's own documentation on 2026-12-11 (see `docsUrl`).
 */

export const PROVIDER_KINDS = [
  'openai',
  'anthropic',
  'google',
  'xai',
  'mistral',
  'groq',
  'deepseek',
  'openrouter',
  'together',
  'azure_openai',
  'openai_compatible',
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === 'string' && (PROVIDER_KINDS as readonly string[]).includes(value);
}

/** Which SDK an adapter is built on. */
export type ProviderFamily = 'openai' | 'anthropic' | 'google';

export interface ProviderInfo {
  kind: ProviderKind;
  label: string;
  family: ProviderFamily;
  /** Fixed address of the provider's API, or null when the administrator gives it. */
  defaultBaseUrl: string | null;
  /** The administrator must give the API address (Azure resource, self-hosted server). */
  needsBaseUrl: boolean;
  /** An API key is required. Self-hosted servers often need none. */
  needsKey: boolean;
  /** The provider has an endpoint that lists models. */
  listsModels: boolean;
  /** Runs where the administrator chooses, so mail content need not leave their network. */
  selfHosted: boolean;
  /** OpenAI-style chat completions: which name the output cap goes under. */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens';
  /** OpenAI-style: ask for token usage at the end of a stream with stream_options. */
  streamUsageOption?: boolean;
  /** Documented model ids, shown as suggestions; the first is the default suggestion. */
  suggestions: string[];
  /** Where the administrator gets a key, or learns how to set the server up. */
  docsUrl: string;
  /** Short help for the address field, when there is one. */
  baseUrlHelp?: string;
  /** Short help for the model field. */
  modelHelp?: string;
}

export const PROVIDERS: Record<ProviderKind, ProviderInfo> = {
  openai: {
    kind: 'openai',
    label: 'OpenAI',
    family: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_completion_tokens',
    streamUsageOption: true,
    // https://developers.openai.com/api/docs/models
    suggestions: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.2-astra'],
    docsUrl: 'https://platform.openai.com/api-keys',
  },
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic (Claude)',
    family: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    // https://platform.claude.com/docs/en/about-claude/models/overview
    suggestions: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    docsUrl: 'https://platform.claude.com/settings/keys',
  },
  google: {
    kind: 'google',
    label: 'Google Gemini',
    family: 'google',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    // https://aistudio.google.com/docs/models
    suggestions: ['gemini-3.8-flash', 'gemini-4-carbon', 'gemini-3.5-flash-lite'],
    docsUrl: 'https://aistudio.google.com/apikey',
  },
  xai: {
    kind: 'xai',
    label: 'xAI (Grok)',
    family: 'openai',
    defaultBaseUrl: 'https://api.x.ai/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_completion_tokens',
    streamUsageOption: true,
    // https://docs.grok.com/docs/models
    suggestions: ['grok-4.7', 'grok-4.3'],
    docsUrl: 'https://console.x.ai',
  },
  mistral: {
    kind: 'mistral',
    label: 'Mistral',
    family: 'openai',
    // Documented as an OpenAI-compatible base URL: https://docs.mistral.ai/resources/migration-guides
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_tokens',
    streamUsageOption: false,
    // https://docs.mistral.ai/api/endpoint/chat
    suggestions: ['mistral-large-latest', 'mistral-small-latest'],
    docsUrl: 'https://console.mistral.ai/api-keys',
  },
  groq: {
    kind: 'groq',
    label: 'Groq',
    family: 'openai',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_completion_tokens',
    streamUsageOption: true,
    // https://console.groq.com/docs/models
    suggestions: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'],
    docsUrl: 'https://console.groq.com/keys',
  },
  deepseek: {
    kind: 'deepseek',
    label: 'DeepSeek',
    family: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_tokens',
    streamUsageOption: true,
    // https://api-docs.deepseek.com/
    suggestions: ['deepseek-v4-pro', 'deepseek-flash'],
    docsUrl: 'https://platform.deepseek.com/api_keys',
  },
  openrouter: {
    kind: 'openrouter',
    label: 'OpenRouter',
    family: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_tokens',
    // Usage arrives at the end of every stream without asking.
    streamUsageOption: false,
    // https://openrouter.ai/docs/quickstart
    suggestions: ['openai/gpt-5.4', 'anthropic/claude-sonnet-4.5'],
    docsUrl: 'https://openrouter.ai/settings/keys',
    modelHelp: 'OpenRouter model ids name the maker first, for example openai/gpt-5.4.',
  },
  together: {
    kind: 'together',
    label: 'Together AI',
    family: 'openai',
    defaultBaseUrl: 'https://api.together.ai/v1',
    needsBaseUrl: false,
    needsKey: true,
    listsModels: true,
    selfHosted: false,
    maxTokensParam: 'max_tokens',
    streamUsageOption: false,
    // https://docs.together.ai/docs/serverless/models.md
    suggestions: ['Qwen/Qwen3.7-Plus', 'deepseek-ai/DeepSeek-V4.1-Flash'],
    docsUrl: 'https://api.together.ai/settings/api-keys',
  },
  azure_openai: {
    kind: 'azure_openai',
    label: 'Azure OpenAI',
    family: 'openai',
    defaultBaseUrl: null,
    needsBaseUrl: true,
    needsKey: true,
    // Models are your own deployments; their names are not listed by this endpoint.
    listsModels: false,
    selfHosted: false,
    maxTokensParam: 'max_completion_tokens',
    streamUsageOption: true,
    suggestions: [],
    docsUrl: 'https://learn.microsoft.com/azure/ai-foundry/openai/api-version-lifecycle',
    baseUrlHelp: 'Your resource address, for example https://your-resource.openai.azure.com/openai/v1/',
    modelHelp: 'Type the name of your deployment, as shown in the Azure portal.',
  },
  openai_compatible: {
    kind: 'openai_compatible',
    label: 'Self-hosted or other OpenAI-compatible',
    family: 'openai',
    defaultBaseUrl: null,
    needsBaseUrl: true,
    needsKey: false,
    listsModels: true,
    selfHosted: true,
    maxTokensParam: 'max_tokens',
    streamUsageOption: true,
    // Popular Ollama tags: https://ollama.com/library
    suggestions: ['llama3.1:8b', 'qwen3:8b', 'gemma3:12b'],
    docsUrl: 'https://docs.ollama.com/api/openai-compatibility',
    baseUrlHelp:
      'The address of the server, ending in /v1. Ollama: http://<server>:11434/v1, vLLM: http://<server>:8000/v1, LM Studio: http://<server>:1234/v1.',
    modelHelp: 'The model name as your server knows it, for example llama3.1:8b on Ollama.',
  },
};

/** What the admin panel shows about each provider. */
export function catalog(): ProviderInfo[] {
  return PROVIDER_KINDS.map((kind) => PROVIDERS[kind]);
}
