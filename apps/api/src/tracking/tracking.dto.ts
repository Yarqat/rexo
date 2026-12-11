import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { ClientClass } from './clients';
import { MAX_LINKS } from './tokens';

export const SUMMARY_MAX_IDS = 100;
export const DETAIL_MAX_EVENTS = 200;
export const MAX_URL_LENGTH = 2048;

/* ------------------------------- Webmail -------------------------------- */

/** Registers tracking for a message about to be sent. */
export class RegisterTrackingDto {
  /** The message's Message-ID, with or without angle brackets. */
  @IsString()
  @MaxLength(252)
  messageId!: string;

  @IsBoolean()
  opens!: boolean;

  @IsBoolean()
  clicks!: boolean;

  /** The http(s) links of the sent copy, in order; position n becomes link n. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKS)
  @IsString({ each: true })
  @MaxLength(MAX_URL_LENGTH, { each: true })
  links?: string[];
}

export class RegisterTrackingResultDto {
  messageId!: string;
  /** The open pixel's address; null when opens are not tracked. */
  openUrl!: string | null;
  /** One address per link, in the same order; empty when clicks are not tracked. */
  links!: string[];
}

export class TrackingSummaryQueryDto {
  /** Comma-separated Message-IDs, at most 100. */
  @IsString()
  @MaxLength(SUMMARY_MAX_IDS * 254)
  messageIds!: string;
}

export class TrackingDetailQueryDto {
  @IsString()
  @MaxLength(252)
  messageId!: string;
}

export class TrackedIdsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;
}

export class TrackingOptionsDto {
  opens!: boolean;
  clicks!: boolean;
}

export interface TrackingSummaryDto {
  messageId: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  lastEventAt?: string;
}

export interface TrackingEventDto {
  at: string;
  kind: 'open' | 'click';
  link?: number;
  client: ClientClass;
  likelyAutomatic: boolean;
}

export interface TrackingDetailDto {
  messageId: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  firstOpenAt?: string;
  lastEventAt?: string;
  links: Array<{ index: number; url: string; clicks: number }>;
  events: TrackingEventDto[];
}
