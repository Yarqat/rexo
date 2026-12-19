/**
 * AI drafting: the shapes the API's /ai routes send and accept
 * (apps/api/src/ai/ai.dto.ts). test/contract checks them field by field.
 */

export type AiProviderKind =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "mistral"
  | "groq"
  | "deepseek"
  | "openrouter"
  | "together"
  | "azure_openai"
  | "openai_compatible";

export interface AiCatalogItem {
  kind: AiProviderKind;
  label: string;
  needsBaseUrl: boolean;
  needsKey: boolean;
  listsModels: boolean;
  selfHosted: boolean;
  /** Documented model ids, shown as suggestions only. */
  suggestions: string[];
  docsUrl: string;
  baseUrlHelp: string | null;
  modelHelp: string | null;
}

export interface AiProvider {
  id: string;
  /** Null for a provider every organisation may use (set up by the server owner). */
  organizationId: string | null;
  kind: AiProviderKind;
  name: string;
  /** Only for administrators who may change the provider. */
  baseUrl: string | null;
  keySet: boolean;
  /** Last four characters of the key; only for administrators who may change the provider. */
  keyLast4: string | null;
  selfHosted: boolean;
  canManage: boolean;
  domainsUsing: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiProviderCreateInput {
  organizationId?: string;
  kind: AiProviderKind;
  name: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface AiProviderUpdateInput {
  name?: string;
  /** A new key replaces the old one; an empty string removes it (self-hosted servers only). */
  apiKey?: string;
  baseUrl?: string;
}

export interface AiTestResult {
  ok: boolean;
  code: string | null;
  message: string;
  models: string[] | null;
}

export interface AiModelList {
  live: boolean;
  models: string[];
  suggestions: string[];
  message: string | null;
}

export interface AiDomainProvider {
  id: string;
  name: string;
  kind: AiProviderKind;
  label: string;
  selfHosted: boolean;
}

export interface AiDomain {
  domainId: string;
  domainName: string;
  organizationId: string;
  enabled: boolean;
  providerId: string | null;
  provider: AiDomainProvider | null;
  model: string;
  learnFromSent: boolean;
  learnFromSentCount: number;
  tone: string;
  signature: string;
  counts: { savedAnswers: number; examples: number };
  canManage: boolean;
  updatedAt: string | null;
}

export interface AiDomainUpdateInput {
  enabled?: boolean;
  providerId?: string | null;
  model?: string;
  learnFromSent?: boolean;
  learnFromSentCount?: number;
  tone?: string;
  signature?: string;
}

export interface AiDomainListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  organizationId?: string;
}

export interface SavedAnswer {
  id: string;
  domainId: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExampleReply {
  id: string;
  domainId: string;
  incoming: string;
  reply: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiLimitValues {
  /** Null means no limit. */
  monthlyRequests: number | null;
  monthlyTokens: number | null;
}

export interface AiOrgLimits extends AiLimitValues {
  organizationId: string;
  organizationName: string;
  usesDefault: boolean;
}

export interface AiLimits {
  default: AiLimitValues;
  organizations: AiOrgLimits[];
}

export interface AiLimitsInput {
  monthlyRequests?: number | null;
  monthlyTokens?: number | null;
}

export interface AiUsageTotals {
  requests: number;
  failedRequests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AiDomainUsage extends AiUsageTotals {
  /** Null when the domain has since been deleted. */
  domainId: string | null;
  domainName: string;
}

export interface AiOrgUsage {
  organizationId: string;
  organizationName: string;
  limits: AiLimitValues;
  totals: AiUsageTotals;
  domains: AiDomainUsage[];
}

export interface AiUsage {
  /** YYYY-MM */
  month: string;
  organizations: AiOrgUsage[];
}

/** Limits in the API's own validation; the forms check the same numbers. */
export const AI_FIELD_LIMITS = {
  providerName: 80,
  model: 200,
  tone: 4000,
  signature: 1000,
  savedAnswerTitle: 200,
  savedAnswerBody: 5000,
  exampleText: 5000,
  learnFromSentMax: 20,
} as const;
