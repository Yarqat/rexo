import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { CAMPAIGN_ACTIVITY } from './lib/segments';

// --- one campaign's report ---------------------------------------------------------

export class OpenSummaryDto {
  /** People with at least one open of any kind. An estimate. */
  unique!: number;
  /** Every open counted, machines included. */
  total!: number;
  /** People with at least one open that did not look automatic. */
  likelyHuman!: number;
  /** Opens that looked automatic, among those still kept in detail. */
  machine!: number;
  /** The same, by reason: apple_privacy, image_proxy, scanner, too_soon. */
  machineByReason!: Record<string, number>;
}

export class ClickSummaryDto {
  /** People with at least one click of any kind. */
  unique!: number;
  total!: number;
  /** People with at least one click that did not look automatic. */
  likelyHuman!: number;
  /** Clicks that looked automatic (scanners, clicks right after delivery, many links at once). */
  machine!: number;
  machineByReason!: Record<string, number>;
}

export class ReportSummaryDto {
  recipients!: number;
  queued!: number;
  /** Waiting for a subject-line test's winner. */
  held!: number;
  sent!: number;
  delivered!: number;
  deferred!: number;
  hardBounced!: number;
  softBounced!: number;
  complained!: number;
  unsubscribed!: number;
  failed!: number;
  skipped!: number;
  /** null when open estimates were off. */
  opens!: OpenSummaryDto | null;
  /** null when click counting was off. */
  clicks!: ClickSummaryDto | null;
  /** People who looked at the web version, and views in all (machines left out). */
  webViews!: WebViewSummaryDto;
}

export class WebViewSummaryDto {
  unique!: number;
  total!: number;
}

export class ActivityPointDto {
  /** Start of the hour or day (UTC). */
  at!: Date;
  /** Likely human opens, clicks; unsubscribes. */
  opens!: number;
  clicks!: number;
  unsubscribes!: number;
}

export class LinkReportDto {
  index!: number;
  url!: string;
  /** Every click counted, machines included. */
  clicks!: number;
  /** Clicks that did not look automatic (from the kept detail). */
  humanClicks!: number;
  /** Different people who clicked it (not automatically). */
  uniqueClickers!: number;
}

export class ShareDto {
  /** A mail app (apple_mail, gmail, outlook, yahoo, thunderbird, samsung, browser, other, unknown) or a system. */
  key!: string;
  /** Different people seen with it. */
  people!: number;
  opens!: number;
  clicks!: number;
}

export class ProviderRowDto {
  /** gmail, outlook, yahoo, icloud, other */
  provider!: string;
  sent!: number;
  delivered!: number;
  deferred!: number;
  bounced!: number;
  complained!: number;
}

export class CampaignAnalyticsDto {
  campaignId!: string;
  status!: string;
  trackOpens!: boolean;
  trackClicks!: boolean;
  startedAt!: Date | null;
  /** Detail (times, mail apps, which looked automatic) is kept this many days; the totals are kept. */
  retentionDays!: number;
  summary!: ReportSummaryDto;
  /** Hour by hour for the first 48 hours after sending started. */
  hourly!: ActivityPointDto[];
  /** Day by day (UTC) from the day sending started, up to 90 days. */
  daily!: ActivityPointDto[];
  links!: LinkReportDto[];
  clients!: ShareDto[];
  systems!: ShareDto[];
  providers!: ProviderRowDto[];
}

export class ClickMapDto {
  /** The message with each tracked link labelled with its share of clicks. Show it in a sandboxed frame. */
  html!: string;
}

// --- recipients ------------------------------------------------------------------------

export const ACTIVITY_FILTERS = [
  'opened',
  'not_opened',
  'clicked',
  'not_clicked',
  'bounced',
  'hard_bounced',
  'soft_bounced',
  'unsubscribed',
  'complained',
  'failed',
  'queued',
  'held',
  'sent',
  'delivered',
  'deferred',
  'skipped',
  'web_viewed',
] as const;

export class ActivityQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(ACTIVITY_FILTERS)
  filter?: string;
}

export class ExportQueryDto {
  @IsOptional()
  @IsIn(ACTIVITY_FILTERS)
  filter?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class ActivityRowDto {
  /** The campaign message's id. */
  id!: string;
  /** null when the subscriber has since been deleted. */
  subscriberId!: string | null;
  email!: string;
  name!: string;
  /**
   * One word for where the person got to: queued, held, sending, skipped,
   * failed, sent, delivered, deferred, opened, clicked, bounced_soft,
   * bounced_hard, unsubscribed, complained.
   */
  state!: string;
  status!: string;
  delivery!: string;
  bounceType!: string | null;
  detail!: string;
  provider!: string;
  sentAt!: Date | null;
  deliveredAt!: Date | null;
  firstOpenAt!: Date | null;
  lastOpenAt!: Date | null;
  opens!: number;
  /** True when every open kept in detail looked automatic. */
  machineOpensOnly!: boolean;
  clicks!: number;
  /** True when every click kept in detail looked automatic. */
  machineClicksOnly!: boolean;
  /** Addresses of links clicked (not automatically), while the detail is kept. */
  links!: string[];
  webViews!: number;
  unsubscribedAt!: Date | null;
  complainedAt!: Date | null;
  /** Subject-line test variant: A to D; null otherwise. */
  variant!: string | null;
}

export class ActivityPageDto {
  items!: ActivityRowDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class SegmentFromReportDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  /** Who to put in it: sent, opened, not_opened, clicked, not_clicked or bounced. Only people still subscribed ever count. */
  @IsIn(CAMPAIGN_ACTIVITY)
  activity!: string;
}

// --- overview --------------------------------------------------------------------------

export class OverviewQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /** 30 or 90 (default 30). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(365)
  days?: number;
}

export class OverviewTotalsDto {
  campaigns!: number;
  sent!: number;
  delivered!: number;
  /** Sent by campaigns with open estimates on, and how many of those people opened. */
  openTracked!: number;
  opened!: number;
  /** Sent by campaigns with click counting on, and how many of those people clicked. */
  clickTracked!: number;
  clicked!: number;
  unsubscribed!: number;
  bounced!: number;
  complained!: number;
}

export class OverviewDayDto {
  day!: string;
  sent!: number;
  opened!: number;
  clicked!: number;
  unsubscribed!: number;
  bounced!: number;
  complained!: number;
}

export class ListGrowthDayDto {
  day!: string;
  joined!: number;
  unsubscribed!: number;
}

export class ListGrowthDto {
  listId!: string;
  name!: string;
  subscribed!: number;
  joined!: number;
  unsubscribed!: number;
  days!: ListGrowthDayDto[];
}

export class CampaignRowDto {
  id!: string;
  name!: string;
  status!: string;
  startedAt!: Date | null;
  trackOpens!: boolean;
  trackClicks!: boolean;
  sent!: number;
  delivered!: number;
  opened!: number;
  clicked!: number;
  unsubscribed!: number;
  bounced!: number;
  complained!: number;
}

export class OverviewDto {
  days!: number;
  from!: Date;
  to!: Date;
  totals!: OverviewTotalsDto;
  daily!: OverviewDayDto[];
  lists!: ListGrowthDto[];
  providers!: ProviderRowDto[];
  /** Campaigns that started in the period, newest first (up to 100). */
  campaigns!: CampaignRowDto[];
}

// --- subscriber profile ----------------------------------------------------------------

export class MembershipDto {
  subscriberId!: string;
  listId!: string;
  listName!: string;
  status!: string;
  joinedAt!: Date;
  unsubscribedAt!: Date | null;
}

export class ProfileConsentDto {
  listName!: string;
  source!: string;
  at!: Date;
  by!: string;
  ip!: string | null;
  note!: string;
  confirmedAt!: Date | null;
}

export class ProfileSuppressionDto {
  reason!: string;
  detail!: string;
  at!: Date;
}

export class ProfileSegmentDto {
  id!: string;
  name!: string;
  listId!: string;
  listName!: string;
}

export class ProfileTotalsDto {
  campaigns!: number;
  opened!: number;
  clicked!: number;
  /** Emails sent by workflows. */
  workflowMessages!: number;
}

export class ProfileDto {
  subscriberId!: string;
  organizationId!: string;
  email!: string;
  name!: string;
  /** How and when they agreed, on this list. */
  consent!: ProfileConsentDto;
  /** Every list of the organisation this address is on. */
  lists!: MembershipDto[];
  /** Why the address is on the suppression list; null when it is not. */
  suppression!: ProfileSuppressionDto | null;
  /** Segments of those lists the person is in right now. */
  segments!: ProfileSegmentDto[];
  totals!: ProfileTotalsDto;
}

export class ProfileActivityDto {
  at!: Date;
  /** sent, delivered, deferred, opened, clicked, web_view, bounced, unsubscribed, complained, failed */
  type!: string;
  /** campaign or workflow */
  source!: string;
  sourceId!: string;
  sourceName!: string;
  /** The link for a click; hard or soft for a bounce. */
  detail!: string;
  /** Looked automatic (opens and clicks only). */
  machine!: boolean;
}

export class ProfileActivityPageDto {
  items!: ProfileActivityDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}
