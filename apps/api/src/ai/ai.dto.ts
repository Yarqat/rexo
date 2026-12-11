import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { DRAFT_ACTIONS, type DraftAction } from './prompt';
import { PROVIDER_KINDS, type ProviderKind } from './providers/catalog';

/** Sizes that keep one request's prompt bounded; the admin panel and webmail check the same numbers. */
export const AI_LIMITS = {
  providerName: 80,
  apiKey: 500,
  baseUrl: 500,
  model: 200,
  tone: 4000,
  signature: 1000,
  savedAnswerTitle: 200,
  savedAnswerBody: 5000,
  savedAnswersPerDomain: 100,
  exampleText: 5000,
  examplesPerDomain: 30,
  learnFromSentMax: 20,
  sentExampleText: 2000,
  instruction: 2000,
  subject: 1000,
  draft: 12000,
  originalText: 16000,
  maxMonthlyRequests: 10_000_000,
  maxMonthlyTokens: 1_000_000_000_000,
} as const;

/* ------------------------------- Providers ------------------------------ */

export class CreateAiProviderDto {
  /** Leave out (owner) for a provider every organisation may use; an organisation's administrator gives their organisation. */
  @IsOptional()
  @IsUUID()
  organizationId?: string | null;

  @IsIn(PROVIDER_KINDS)
  kind!: ProviderKind;

  /** A name to tell providers apart, e.g. "Claude (company account)". */
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.providerName)
  name!: string;

  /** Stored encrypted and never returned. Optional only for self-hosted servers that need none. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.apiKey)
  apiKey?: string;

  /** Required for Azure OpenAI and OpenAI-compatible servers; not accepted for the others. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.baseUrl)
  baseUrl?: string;
}

export class UpdateAiProviderDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.providerName)
  name?: string;

  /** A new key replaces the old one. An empty string removes it (self-hosted servers only). */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.apiKey)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.baseUrl)
  baseUrl?: string;
}

export class TestAiProviderDto {
  /** Needed only for providers without a model list (Azure: the deployment name). */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.model)
  model?: string;
}

export class AiProviderListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class AiProviderDto {
  id!: string;
  /** Null for a server-wide provider. */
  organizationId!: string | null;
  kind!: ProviderKind;
  name!: string;
  /** Shown only to administrators who may change the provider. */
  baseUrl!: string | null;
  keySet!: boolean;
  /** Last four characters of the key, only for administrators who may change the provider. */
  keyLast4!: string | null;
  selfHosted!: boolean;
  canManage!: boolean;
  /** Domains (that the caller can see) set to use it. */
  domainsUsing!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export class AiProviderListDto {
  items!: AiProviderDto[];
}

export class AiTestResultDto {
  ok!: boolean;
  /** Error code when `ok` is false: bad_key, rate_limited, no_credit, model_not_found, provider_down, request_rejected, blocked_address. */
  code!: string | null;
  message!: string;
  /** Models the provider lists, when it has a list. */
  models!: string[] | null;
}

export class AiModelListDto {
  /** True when `models` came from the provider just now; false when only suggestions are available. */
  live!: boolean;
  models!: string[];
  suggestions!: string[];
  /** Why the live list could not be fetched, when it could not. */
  message!: string | null;
}

export class AiCatalogItemDto {
  kind!: ProviderKind;
  label!: string;
  needsBaseUrl!: boolean;
  needsKey!: boolean;
  listsModels!: boolean;
  selfHosted!: boolean;
  suggestions!: string[];
  docsUrl!: string;
  baseUrlHelp!: string | null;
  modelHelp!: string | null;
}

export class AiCatalogDto {
  items!: AiCatalogItemDto[];
}

/* -------------------------------- Domains ------------------------------- */

export class AiDomainListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class UpdateAiDomainDto {
  /** Off by default. Turning it on needs a provider and a model. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** A server-wide provider or one of the domain's organisation. Null clears it (and turns AI off). */
  @IsOptional()
  @IsUUID()
  providerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.model)
  model?: string;

  /** Let the assistant learn from each person's own recent sent replies. Off by default. */
  @IsOptional()
  @IsBoolean()
  learnFromSent?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(AI_LIMITS.learnFromSentMax)
  learnFromSentCount?: number;

  /** Tone and style instructions, in plain words. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.tone)
  tone?: string;

  /** The sign-off drafts end with. Leave empty when people add their own signature. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.signature)
  signature?: string;
}

export class AiDomainProviderDto {
  id!: string;
  name!: string;
  kind!: ProviderKind;
  label!: string;
  selfHosted!: boolean;
}

export class AiDomainCountsDto {
  savedAnswers!: number;
  examples!: number;
}

export class AiDomainDto {
  domainId!: string;
  domainName!: string;
  organizationId!: string;
  enabled!: boolean;
  providerId!: string | null;
  provider!: AiDomainProviderDto | null;
  model!: string;
  learnFromSent!: boolean;
  learnFromSentCount!: number;
  tone!: string;
  signature!: string;
  counts!: AiDomainCountsDto;
  /** True when the caller may switch AI on or off and choose the provider (owner, organisation administrator). */
  canManage!: boolean;
  /** Null until the domain's AI settings were first saved. */
  updatedAt!: Date | null;
}

export class AiDomainListDto {
  items!: AiDomainDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

/* -------------------------------- Training ------------------------------ */

export class CreateSavedAnswerDto {
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.savedAnswerTitle)
  title!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.savedAnswerBody)
  body!: string;
}

export class UpdateSavedAnswerDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.savedAnswerTitle)
  title?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.savedAnswerBody)
  body?: string;
}

export class SavedAnswerDto {
  id!: string;
  domainId!: string;
  title!: string;
  body!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export class SavedAnswerListDto {
  items!: SavedAnswerDto[];
}

export class CreateExampleReplyDto {
  /** The message the example answered. Optional. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.exampleText)
  incoming?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.exampleText)
  reply!: string;
}

export class UpdateExampleReplyDto {
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.exampleText)
  incoming?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(AI_LIMITS.exampleText)
  reply?: string;
}

export class ExampleReplyDto {
  id!: string;
  domainId!: string;
  incoming!: string;
  reply!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export class ExampleReplyListDto {
  items!: ExampleReplyDto[];
}

/* ----------------------------- Limits and usage ---------------------------- */

export class UpdateAiLimitsDto {
  /** Requests per calendar month. Null means no limit. Left out: unchanged. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(AI_LIMITS.maxMonthlyRequests)
  monthlyRequests?: number | null;

  /** Tokens (sent plus written) per calendar month. Null means no limit. Left out: unchanged. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(AI_LIMITS.maxMonthlyTokens)
  monthlyTokens?: number | null;
}

export class UpdateOrgAiLimitsDto extends UpdateAiLimitsDto {
  /** True: forget this organisation's own limits and use the server default again. */
  @IsOptional()
  @IsBoolean()
  useDefault?: boolean;
}

export class AiLimitValuesDto {
  monthlyRequests!: number | null;
  monthlyTokens!: number | null;
}

export class AiOrgLimitsDto extends AiLimitValuesDto {
  organizationId!: string;
  organizationName!: string;
  usesDefault!: boolean;
}

export class AiLimitsDto {
  default!: AiLimitValuesDto;
  organizations!: AiOrgLimitsDto[];
}

export class AiUsageQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** Calendar month as YYYY-MM (UTC). Default: this month. */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Enter a month as YYYY-MM, for example 2026-12.' })
  month?: string;
}

export class AiUsageTotalsDto {
  requests!: number;
  failedRequests!: number;
  inputTokens!: number;
  outputTokens!: number;
}

export class AiDomainUsageDto extends AiUsageTotalsDto {
  /** Null when the domain has since been deleted. */
  domainId!: string | null;
  domainName!: string;
}

export class AiOrgUsageDto {
  organizationId!: string;
  organizationName!: string;
  limits!: AiLimitValuesDto;
  totals!: AiUsageTotalsDto;
  domains!: AiDomainUsageDto[];
}

export class AiUsageDto {
  month!: string;
  organizations!: AiOrgUsageDto[];
}

/* -------------------------------- Internal ------------------------------- */

export class DraftOriginalDto {
  @IsString()
  @MaxLength(500)
  from!: string;

  @IsString()
  @MaxLength(AI_LIMITS.subject)
  subject!: string;

  @IsString()
  @MaxLength(AI_LIMITS.originalText)
  text!: string;
}

export class DraftRequestDto {
  @IsIn(DRAFT_ACTIONS)
  action!: DraftAction;

  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.instruction)
  instruction?: string;

  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.subject)
  subject?: string;

  /** The person's own text so far, without the quoted message or signature. */
  @IsOptional()
  @IsString()
  @MaxLength(AI_LIMITS.draft)
  draft?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DraftOriginalDto)
  original?: DraftOriginalDto;

  /** The person's own recent sent replies; used only when the domain allows learning from them. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AI_LIMITS.learnFromSentMax)
  @IsString({ each: true })
  @MaxLength(AI_LIMITS.sentExampleText, { each: true })
  sentExamples?: string[];
}
