import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

// --- inputs on a campaign ----------------------------------------------------------

/** A list, or one segment of it. */
export class AudienceTargetDto {
  @IsUUID()
  listId!: string;

  /** Leave out (or null) for everyone on the list. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  segmentId?: string | null;
}

export class UtmInputDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  medium?: string;

  /** Empty: the campaign's name, such as spring-sale. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  campaign?: string;

  /** Only links to these domains (and their subdomains). Empty: every http and https link. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  domains?: string[];
}

export class ResendInputDto {
  @IsBoolean()
  enabled!: boolean;

  /** Days after the campaign finished sending. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(14)
  afterDays?: number;

  /** Empty keeps the original (or winning) subject. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;
}

/** Fields of CreateCampaignDto and UpdateCampaignDto about how a campaign is sent. */
export class SendingInputDto {
  /** Preview text shown after the subject in most inboxes. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  preheader?: string;

  /** Extra text in the footer of every message. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  footerText?: string;

  /** More lists or segments to send to; each person gets one message. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AudienceTargetDto)
  includeTargets?: AudienceTargetDto[];

  /** Lists or segments whose people must not get this campaign. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AudienceTargetDto)
  excludeTargets?: AudienceTargetDto[];

  /** Skip people who received another campaign, or any workflow email, in this many hours. 0 turns it off. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2160)
  frequencyCapHours?: number;

  /** IANA time zone, such as Europe/Berlin, for the schedule. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;

  /** Deliver at the chosen time in each person's own time zone. */
  @IsOptional()
  @IsBoolean()
  localDelivery?: boolean;

  /** Date and time to send, YYYY-MM-DDTHH:mm in timeZone. Empty: when you press send. */
  @IsOptional()
  @IsString()
  @Matches(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/, { message: 'Use a date and time such as 2027-03-01T09:00, or leave it empty.' })
  sendAtLocal?: string;

  /** At most this many messages of this campaign an hour. null: as fast as the limits allow. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxPerHour?: number | null;

  /** Spread sending evenly over this many hours. null: off. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(168)
  spreadHours?: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => UtmInputDto)
  utm?: UtmInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => ResendInputDto)
  resend?: ResendInputDto;
}

// --- on a campaign's answer ---------------------------------------------------------

export class AudienceTargetViewDto {
  listId!: string;
  listName!: string;
  segmentId!: string | null;
  segmentName!: string | null;
}

export class UtmDto {
  enabled!: boolean;
  source!: string;
  medium!: string;
  campaign!: string;
  domains!: string[];
}

export class ResendDto {
  enabled!: boolean;
  afterDays!: number;
  subject!: string;
  /** The resend once it was made. */
  campaignId!: string | null;
  campaignName!: string | null;
  campaignStatus!: string | null;
  /** When it will be made, once the campaign has finished. */
  dueAt!: Date | null;
}

export class CampaignRefDto {
  id!: string;
  name!: string;
}

export class AudienceSummaryDto {
  /** People matched by all lists and segments, each once. */
  matched!: number;
  /** Left out because they are on an excluded list or segment. */
  excluded!: number;
  /** Left out by the frequency cap. */
  capped!: number;
}

/** The sending settings on a campaign's answer (CampaignDto extends this). */
export class CampaignSendingDto {
  preheader!: string;
  footerText!: string;
  includeTargets!: AudienceTargetViewDto[];
  excludeTargets!: AudienceTargetViewDto[];
  frequencyCapHours!: number;
  timeZone!: string;
  localDelivery!: boolean;
  sendAtLocal!: string;
  maxPerHour!: number | null;
  spreadHours!: number | null;
  utm!: UtmDto;
  resend!: ResendDto;
  /** Set on an automatic resend: the campaign it follows up. */
  resendOf!: CampaignRefDto | null;
  /** Who was left out when sending started; null before. */
  audience!: AudienceSummaryDto | null;
}

// --- organisation settings ------------------------------------------------------------

export class UpdateOrgSettingsDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fromName?: string;

  @IsOptional()
  @IsString()
  @Matches(/^([a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?)?$/, { message: 'Use lowercase letters, digits, dots, hyphens or underscores, such as news or hello.' })
  fromLocalPart?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  replyTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  postalAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  footerText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2160)
  frequencyCapHours?: number;

  @IsOptional()
  @IsBoolean()
  quietHoursEnabled?: boolean;

  /** "HH:mm" */
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Use a time such as 21:00.' })
  quietStart?: string;

  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Use a time such as 08:00.' })
  quietEnd?: string;

  @IsOptional()
  @IsBoolean()
  trackClicks?: boolean;

  @IsOptional()
  @IsBoolean()
  trackOpens?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => UtmInputDto)
  utm?: UtmInputDto;
}

export class OrgSettingsDto {
  organizationId!: string;
  fromName!: string;
  fromLocalPart!: string;
  replyTo!: string;
  postalAddress!: string;
  footerText!: string;
  timeZone!: string;
  frequencyCapHours!: number;
  quietHoursEnabled!: boolean;
  quietStart!: string;
  quietEnd!: string;
  trackClicks!: boolean;
  trackOpens!: boolean;
  utm!: UtmDto;
  /** False for people with campaign access only: they can read these, not change them. */
  canEdit!: boolean;
  updatedBy!: string;
  updatedAt!: Date | null;
}

// --- estimate and pre-send check ---------------------------------------------------------

/** Unsaved changes to try in the estimate; anything left out comes from the saved campaign. */
export class EstimateInputDto {
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxPerHour?: number | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(168)
  spreadHours?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;

  @IsOptional()
  @IsBoolean()
  localDelivery?: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/)
  sendAtLocal?: string;
}

export class EstimateDto {
  recipients!: AudienceSummaryDto;
  /** Number who will get it. */
  total!: number;
  /** When sending starts (now, or the scheduled time; the first time zone when delivering in each person's zone). */
  startAt!: Date;
  /** null when it would take more than 60 days. */
  finishAt!: Date | null;
  /** What sets the pace: daily_limit, speed, quiet_hours, time_zones, provider_pace. */
  limits!: string[];
  /** The same in plain words. */
  summary!: string;
  todayCap!: number;
  sentToday!: number;
  warmup!: boolean;
}

export class CheckItemDto {
  id!: string;
  /** pass, info, warn, block (stops sending), unknown (could not be checked) */
  level!: string;
  /** recipients, message, sender, schedule, delivery, tracking */
  section!: string;
  title!: string;
  detail!: string;
}

export class SpamSymbolDto {
  name!: string;
  score!: number;
  description!: string;
}

export class SpamCheckDto {
  /** ok, or unavailable when the spam filter could not be asked. */
  status!: string;
  score!: number | null;
  /** Rspamd's own threshold for treating mail as spam. */
  required!: number | null;
  action!: string | null;
  symbols!: SpamSymbolDto[];
  reason!: string;
}

export class LinkCheckDto {
  url!: string;
  /** ok, redirect, broken, unreachable, blocked */
  status!: string;
  code!: number | null;
  detail!: string;
}

export class PresendSummaryDto {
  recipients!: AudienceSummaryDto;
  total!: number;
  sender!: string;
  replyTo!: string;
  subjects!: string[];
  /** In plain words, e.g. "Now" or "18 December 2026 at 09:00 (Europe/Berlin)". */
  schedule!: string;
  startAt!: Date;
  finishAt!: Date | null;
  estimate!: string;
}

export class PresendDto {
  /** False while any item blocks sending. */
  ready!: boolean;
  items!: CheckItemDto[];
  spam!: SpamCheckDto;
  links!: LinkCheckDto[];
  summary!: PresendSummaryDto;
  checkedAt!: Date;
}
