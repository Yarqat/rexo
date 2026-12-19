import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import type { DnsRecordResult } from '../domains/dns-health.service';
import { AbReportDto, AbTestDto, AbTestInputDto } from './ab-test.dto';
import { CampaignSendingDto, SendingInputDto } from './sending/sending.dto';

/** An IANA time zone such as Europe/Berlin (checked by the service). */
const TIME_ZONE_FIELD = { max: 64 };

// The API's JSON body limit is 100 kB; content fields leave room for the rest.
export const MAX_HTML = 80_000;
export const MAX_TEXT = 40_000;
export const MAX_IMPORT_ROWS = 1000;

const LOCAL_PART_RE = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;
const LOCAL_PART_MESSAGE = 'Use lowercase letters, digits, dots, hyphens or underscores, such as news or hello.';

export const SUBSCRIBER_STATUSES = ['pending', 'subscribed', 'unsubscribed', 'bounced', 'complained'] as const;
export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled'] as const;
export const SUPPRESSION_REASONS = ['unsubscribed', 'hard_bounce', 'soft_bounce', 'complaint', 'manual'] as const;
export const VERIFICATION_PROVIDERS = ['zerobounce', 'neverbounce'] as const;

export class OrgQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class OrgListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

// --- sending domains --------------------------------------------------------

export class CreateSendingDomainDto {
  /** A verified domain of the organisation; the sending domain is a subdomain of it. */
  @IsUUID()
  parentDomainId!: string;

  /** The subdomain, either in full ("news.example.org") or just its first part ("news"). */
  @IsString()
  @MinLength(1)
  @MaxLength(253)
  name!: string;
}

export class UpdateSendingDomainDto {
  /** Most campaign messages a day while no warm-up schedule runs. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  dailyCap?: number;
}

export class StartWarmupDto {
  /** Messages a day the schedule should grow to. */
  @IsInt()
  @Min(100)
  @Max(1_000_000)
  target!: number;
}

export class HealthQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

export class WarmupDto {
  enabled!: boolean;
  target!: number;
  day!: number;
  startedAt!: Date | null;
  note!: string;
  /** The earliest day the schedule reaches the target. */
  daysToTarget!: number;
}

export class SlowdownDto {
  provider!: string;
  factor!: number;
  until!: string;
  reason!: string;
}

export class RecordToPublishDto {
  name!: string;
  value!: string;
}

export class SendingDomainDto {
  id!: string;
  organizationId!: string;
  parentDomainId!: string;
  name!: string;
  status!: 'pending' | 'verified';
  verifiedAt!: Date | null;
  dkimSelector!: string | null;
  /** The DKIM record to publish. */
  dkimRecord!: RecordToPublishDto | null;
  dnsRecords!: DnsRecordResult[];
  dnsCheckedAt!: Date | null;
  dailyCap!: number;
  /** Today's limit, from the warm-up schedule when one runs. */
  todayCap!: number;
  sentToday!: number;
  warmup!: WarmupDto;
  slowdowns!: SlowdownDto[];
  /** Send through: the outside provider this domain's mail goes through, or null when this server sends it. */
  sendThrough!: { kind: string; label: string } | null;
  createdAt!: Date;
}

export class SendingDomainListDto {
  items!: SendingDomainDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class DayCountsDto {
  sent!: number;
  delivered!: number;
  deferred!: number;
  bounced!: number;
  complained!: number;
}

export class ScheduleDayDto {
  day!: number;
  cap!: number;
}

export class HealthDayDto {
  day!: string;
  sent!: number;
  delivered!: number;
  deferred!: number;
  bounced!: number;
  complained!: number;
  cap!: number | null;
  /** Keyed by provider: gmail, outlook, yahoo, other. */
  providers!: Record<string, DayCountsDto>;
}

export class HealthDto {
  sendingDomainId!: string;
  name!: string;
  todayCap!: number;
  warmup!: WarmupDto;
  slowdowns!: SlowdownDto[];
  /** Newest first. */
  days!: HealthDayDto[];
  /** Days 1 to 30 of the schedule for the current target, for a chart. */
  schedule!: ScheduleDayDto[];
}

// --- lists ---------------------------------------------------------------------

export class CreateListDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  /** Sends the sign-up confirmation messages. Needed before the sign-up form works. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  sendingDomainId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_PART_RE, { message: LOCAL_PART_MESSAGE })
  fromLocalPart?: string;

  /** Shown in every message footer. Anti-spam laws in many countries require one. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  postalAddress?: string;

  /** Optional https:// page the sign-up form sends people to afterwards. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(/^(https:\/\/[^\s"'<>]+)?$/, { message: 'Enter an address starting with https://, or leave this empty.' })
  redirectUrl?: string;
}

export class UpdateListDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  sendingDomainId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_PART_RE, { message: LOCAL_PART_MESSAGE })
  fromLocalPart?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  postalAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(/^(https:\/\/[^\s"'<>]+)?$/, { message: 'Enter an address starting with https://, or leave this empty.' })
  redirectUrl?: string;
}

export class ListCountsDto {
  subscribed!: number;
  pending!: number;
  unsubscribed!: number;
  bounced!: number;
  complained!: number;
}

export class CampaignListDto {
  id!: string;
  organizationId!: string;
  name!: string;
  description!: string;
  sendingDomainId!: string | null;
  sendingDomain!: string | null;
  fromName!: string;
  fromLocalPart!: string;
  postalAddress!: string;
  redirectUrl!: string;
  /** Address the sign-up form posts to. */
  formUrl!: string;
  counts!: ListCountsDto;
  createdAt!: Date;
}

export class CampaignListListDto {
  items!: CampaignListDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class SignupFormDto {
  action!: string;
  /** Ready-to-paste HTML for a website. */
  html!: string;
  /** False until the list has a verified sending domain; the form refuses sign-ups until then. */
  ready!: boolean;
}

// --- subscribers ---------------------------------------------------------------

export class SubscriberListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(SUBSCRIBER_STATUSES)
  status?: string;

  @IsOptional()
  @IsIn(['good', 'risky', 'bad', 'unchecked'])
  verification?: string;
}

export class CreateSubscriberDto {
  @IsString()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  /** Custom fields for merge tags, such as { "company": "Example Ltd" }. Text values only. */
  @IsOptional()
  @IsObject()
  fields?: Record<string, string>;

  /** Tag names (created when new), for segments and workflows. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  tags?: string[];

  /** How this person agreed to receive mail, e.g. "Asked at the shop counter on 3 May". */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  consentNote!: string;

  /** Must be true: the administrator confirms the person agreed. */
  @IsBoolean()
  @Equals(true, { message: 'Confirm that this person agreed to receive your mail.' })
  consentConfirmed!: boolean;

  /** The person's time zone, such as Europe/Berlin, for delivering in each person's time zone. */
  @IsOptional()
  @IsString()
  @MaxLength(TIME_ZONE_FIELD.max)
  timeZone?: string;
}

export class UpdateSubscriberDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  fields?: Record<string, string>;

  /** Replaces the person's tags with these names. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  tags?: string[];

  /** IANA time zone, or "" when unknown. */
  @IsOptional()
  @IsString()
  @MaxLength(TIME_ZONE_FIELD.max)
  timeZone?: string;

  /** "unsubscribed" removes the person from mailings (and suppresses the address). */
  @IsOptional()
  @IsIn(['unsubscribed'])
  status?: string;
}

export class ConsentDto {
  source!: string;
  at!: Date;
  by!: string;
  ip!: string | null;
  note!: string;
  confirmedAt!: Date | null;
}

export class SubscriberDto {
  id!: string;
  listId!: string;
  email!: string;
  name!: string;
  fields!: Record<string, unknown>;
  status!: string;
  consent!: ConsentDto;
  unsubscribedAt!: Date | null;
  softBounces!: number;
  verification!: string | null;
  verificationDetail!: string;
  verifiedAt!: Date | null;
  createdAt!: Date;
  /** Tag names, sorted. */
  tags!: string[];
  /** IANA time zone, or "" when unknown. */
  timeZone!: string;
}

export class SubscriberListDto {
  items!: SubscriberDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class ImportRowDto {
  @IsString()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  fields?: Record<string, string>;

  /** Tag names, from a "tags" column with comma-separated values. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  tags?: string[];

  /** The person's time zone, such as Europe/Berlin. Values that are not a known zone are left out. */
  @IsOptional()
  @IsString()
  @MaxLength(TIME_ZONE_FIELD.max)
  timeZone?: string;
}

export class ImportRowsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMPORT_ROWS)
  @ValidateNested({ each: true })
  @Type(() => ImportRowDto)
  rows!: ImportRowDto[];
}

export class CreateImportDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;

  /** How the people in the file agreed to receive mail. Kept with every subscriber added. */
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  consentStatement!: string;

  @IsBoolean()
  @Equals(true, { message: 'Confirm that everyone in the file agreed to receive your mail.' })
  consentConfirmed!: boolean;
}

export class ImportRowResultDto {
  /** 1-based position in the rows sent. */
  row!: number;
  email!: string;
  /** add, skip */
  outcome!: string;
  /** Why a row is skipped; empty when it is added. */
  message!: string;
}

export class ImportPreviewDto {
  rows!: ImportRowResultDto[];
  add!: number;
  skip!: number;
}

export class ImportDto {
  id!: string;
  listId!: string;
  fileName!: string;
  consentStatement!: string;
  confirmedBy!: string;
  added!: number;
  skipped!: number;
  createdAt!: Date;
}

export class ImportRowsResultDto {
  added!: number;
  skipped!: number;
  rows!: ImportRowResultDto[];
}

// --- suppressions --------------------------------------------------------------

export class SuppressionListQueryDto extends OrgListQueryDto {
  @IsOptional()
  @IsIn(SUPPRESSION_REASONS)
  reason?: string;
}

export class CreateSuppressionDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  detail?: string;
}

export class SuppressionDto {
  id!: string;
  organizationId!: string;
  email!: string;
  reason!: string;
  detail!: string;
  /** Unsubscribes and spam reports can only be lifted by the person signing up again. */
  removable!: boolean;
  createdAt!: Date;
}

export class SuppressionListDto {
  items!: SuppressionDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

// --- templates -----------------------------------------------------------------

export class CreateTemplateDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML)
  html?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TEXT)
  text?: string;

  /** A design from the email designer. When given, `html` is rendered from it and any `html` sent is ignored. */
  @IsOptional()
  @IsObject()
  design?: Record<string, unknown> | null;
}

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML)
  html?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TEXT)
  text?: string;

  /** A design from the email designer: `html` is rendered from it. `null` keeps the HTML and stops using the designer for this template. */
  @IsOptional()
  @IsObject()
  design?: Record<string, unknown> | null;
}

export class TemplateDto {
  id!: string;
  organizationId!: string;
  name!: string;
  subject!: string;
  html!: string;
  text!: string;
  /** The email designer's document, or null for a message written as HTML. */
  design!: Record<string, unknown> | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class TemplateListDto {
  items!: TemplateDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

// --- campaigns -----------------------------------------------------------------

export class CampaignListQueryDto extends OrgListQueryDto {
  @IsOptional()
  @IsIn(CAMPAIGN_STATUSES)
  status?: string;
}

/** Sending settings (preview text, more lists, time zones, speed, UTM, resend) come from SendingInputDto. */
export class CreateCampaignDto extends SendingInputDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsUUID()
  listId!: string;

  @IsUUID()
  sendingDomainId!: string;

  /** Copies the template's subject, HTML and text where those are not given. */
  @IsOptional()
  @IsUUID()
  templateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  /** Left out: the organisation's default sender address, or the list's. */
  @IsOptional()
  @IsString()
  @Matches(LOCAL_PART_RE, { message: LOCAL_PART_MESSAGE })
  fromLocalPart?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  replyTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML)
  html?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TEXT)
  text?: string;

  /** A design from the email designer; `html` is rendered from it. Copied from the template when left out. */
  @IsOptional()
  @IsObject()
  design?: Record<string, unknown> | null;

  /** Off by default. Opens can only ever be estimated. */
  @IsOptional()
  @IsBoolean()
  trackOpens?: boolean;

  /** Off by default. Links are sent through a signed redirect on this server. */
  @IsOptional()
  @IsBoolean()
  trackClicks?: boolean;

  /** Leave out subscribers whose address check came back "risky". "Bad" ones are always left out. */
  @IsOptional()
  @IsBoolean()
  skipRisky?: boolean;

  /** A "View in browser" line at the top of every message, linking to the person's own web version. On by default. */
  @IsOptional()
  @IsBoolean()
  webVersionLink?: boolean;

  /** Send only to this segment of the list. Leave out (or null) for everyone on it. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  segmentId?: string | null;

  /** Test 2 to 4 subject lines. Leave out (or null) for one subject. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => AbTestInputDto)
  abTest?: AbTestInputDto | null;
}

export class UpdateCampaignDto extends SendingInputDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsUUID()
  listId?: string;

  @IsOptional()
  @IsUUID()
  sendingDomainId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @IsOptional()
  @IsString()
  @Matches(LOCAL_PART_RE, { message: LOCAL_PART_MESSAGE })
  fromLocalPart?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  replyTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML)
  html?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TEXT)
  text?: string;

  /** A design from the email designer: `html` is rendered from it. `null` keeps the HTML and stops using the designer. */
  @IsOptional()
  @IsObject()
  design?: Record<string, unknown> | null;

  @IsOptional()
  @IsBoolean()
  trackOpens?: boolean;

  @IsOptional()
  @IsBoolean()
  trackClicks?: boolean;

  @IsOptional()
  @IsBoolean()
  skipRisky?: boolean;

  @IsOptional()
  @IsBoolean()
  webVersionLink?: boolean;

  /** null sends to everyone on the list. A segment must belong to the campaign's list. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  segmentId?: string | null;

  /** null turns subject-line testing off. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => AbTestInputDto)
  abTest?: AbTestInputDto | null;
}

export class PreviewCampaignDto {
  /** Render for this subscriber of the campaign's list; a made-up example is used when left out. */
  @IsOptional()
  @IsUUID()
  subscriberId?: string;
}

export class TestSendDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  to!: string[];
}

export class ScheduleCampaignDto {
  /** When to start. Leave out (and leave out `localTime`) to start now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  at?: string;

  /** Or a wall-clock date and time, YYYY-MM-DDTHH:mm, read in `timeZone` (the campaign's when left out). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, { message: 'Use a date and time such as 2027-03-01T09:00.' })
  localTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(TIME_ZONE_FIELD.max)
  timeZone?: string;

  /** With `localTime`: deliver at that time in each person's own time zone (people without one get `timeZone`). */
  @IsOptional()
  @IsBoolean()
  localDelivery?: boolean;
}

export class CampaignDto extends CampaignSendingDto {
  id!: string;
  organizationId!: string;
  name!: string;
  listId!: string;
  listName!: string;
  sendingDomainId!: string;
  sendingDomain!: string;
  subject!: string;
  fromName!: string;
  fromLocalPart!: string;
  fromAddress!: string;
  replyTo!: string;
  html!: string;
  text!: string;
  /** The email designer's document, or null for a message written as HTML. */
  design!: Record<string, unknown> | null;
  status!: string;
  scheduledAt!: Date | null;
  startedAt!: Date | null;
  finishedAt!: Date | null;
  pausedReason!: string;
  waitingReason!: string;
  trackOpens!: boolean;
  trackClicks!: boolean;
  skipRisky!: boolean;
  /** A "View in browser" line at the top of every message. */
  webVersionLink!: boolean;
  totalRecipients!: number;
  sent!: number;
  createdBy!: string;
  createdAt!: Date;
  /** null: everyone on the list. */
  segmentId!: string | null;
  /** The segment's name (as it was when sending started, once started). */
  segmentName!: string | null;
  /** null when the campaign has one subject. */
  abTest!: AbTestDto | null;
}

export class CampaignPageDto {
  items!: CampaignDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class PreviewDto {
  subject!: string;
  html!: string;
  text!: string;
  /** Merge tags in the content that this list has no data for; they come out empty unless a default is given. */
  unknownTags!: string[];
  /** Subscribers who would receive the campaign if it started now. */
  recipients!: number;
}

export class TestSendFailureDto {
  to!: string;
  message!: string;
}

export class TestSendResultDto {
  sent!: string[];
  failed!: TestSendFailureDto[];
}

export class OpensDto {
  unique!: number;
  total!: number;
  /** Always true: many mail apps block or fake image loads. */
  estimate!: boolean;
}

export class LinkClicksDto {
  url!: string;
  clicks!: number;
}

export class ClicksDto {
  unique!: number;
  total!: number;
  links!: LinkClicksDto[];
}

export class ProviderReportDto {
  provider!: string;
  sent!: number;
  delivered!: number;
  deferred!: number;
  bounced!: number;
  complained!: number;
}

export class ReportDto {
  campaignId!: string;
  status!: string;
  recipients!: number;
  queued!: number;
  sent!: number;
  failed!: number;
  skipped!: number;
  delivered!: number;
  deferred!: number;
  bounced!: number;
  hardBounced!: number;
  softBounced!: number;
  complained!: number;
  unsubscribed!: number;
  /** null when open tracking is off for this campaign. Always an estimate. */
  opens!: OpensDto | null;
  /** null when click tracking is off. */
  clicks!: ClicksDto | null;
  byProvider!: ProviderReportDto[];
  /** The segment the campaign went to; null for the whole list. */
  segmentName!: string | null;
  /** Per-variant results of a subject-line test; null without one. */
  abTest!: AbReportDto | null;
}

export class RecipientDto {
  id!: string;
  email!: string;
  provider!: string;
  status!: string;
  delivery!: string;
  bounceType!: string | null;
  detail!: string;
  sentAt!: Date | null;
  deliveredAt!: Date | null;
  complainedAt!: Date | null;
  unsubscribedAt!: Date | null;
  /** Subject-line test variant this person gets: A, B, C or D; null otherwise or while waiting for the winner. */
  variant!: string | null;
}

export class RecipientListQueryDto extends ListQueryDto {
  /** held: waiting for a subject-line test's winner. */
  @IsOptional()
  @IsIn(['queued', 'held', 'sending', 'sent', 'failed', 'skipped', 'delivered', 'deferred', 'bounced', 'complained', 'unsubscribed'])
  status?: string;
}

export class RecipientListDto {
  items!: RecipientDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

// --- address verification ------------------------------------------------------

export class SaveVerificationDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsIn(VERIFICATION_PROVIDERS)
  provider!: string;

  /** The organisation's own key from the provider. Stored encrypted and never shown again. */
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  @Matches(/^[\x21-\x7e]+$/, { message: 'Paste the key exactly as the provider shows it, without spaces.' })
  apiKey!: string;
}

export class CheckAddressDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsString()
  @MaxLength(320)
  email!: string;
}

export class ProviderInfoDto {
  id!: string;
  name!: string;
  pricing!: string;
}

export class VerificationSettingsDto {
  organizationId!: string;
  provider!: string | null;
  keySet!: boolean;
  /** Last four characters of the stored key, to tell keys apart. */
  keyLast4!: string | null;
  updatedAt!: Date | null;
  providers!: ProviderInfoDto[];
}

export class CreditsDto {
  provider!: string;
  credits!: number;
  /** What one check costs, in the provider's words. */
  cost!: string;
}

export class AddressCheckDto {
  email!: string;
  result!: 'good' | 'risky' | 'bad';
  /** The provider's own verdict, e.g. "catch-all" or "mailbox_not_found". */
  detail!: string;
}

export class VerificationRunDto {
  id!: string;
  listId!: string;
  provider!: string;
  status!: string;
  total!: number;
  checked!: number;
  good!: number;
  risky!: number;
  bad!: number;
  error!: string;
  createdAt!: Date;
  finishedAt!: Date | null;
}

export class VerificationRunListDto {
  items!: VerificationRunDto[];
}
