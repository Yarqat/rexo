/**
 * Campaign report and analytics shapes (apps/api/src/campaigns/analytics.dto.ts),
 * field for field. test/contract/campaign-analytics.contract.test.ts checks
 * them against the real API.
 */

import type { ListParams } from "./types";

export type MachineReason = "apple_privacy" | "image_proxy" | "scanner" | "too_soon" | "burst";

export interface OpenSummary {
  unique: number;
  total: number;
  likelyHuman: number;
  machine: number;
  machineByReason: Partial<Record<MachineReason, number>>;
}

export interface ClickSummary {
  unique: number;
  total: number;
  likelyHuman: number;
  machine: number;
  machineByReason: Partial<Record<MachineReason, number>>;
}

export interface ReportSummary {
  recipients: number;
  queued: number;
  held: number;
  sent: number;
  delivered: number;
  deferred: number;
  hardBounced: number;
  softBounced: number;
  complained: number;
  unsubscribed: number;
  failed: number;
  skipped: number;
  opens: OpenSummary | null;
  clicks: ClickSummary | null;
  webViews: { unique: number; total: number };
}

export interface ActivityPoint {
  at: string;
  opens: number;
  clicks: number;
  unsubscribes: number;
}

export interface LinkReport {
  index: number;
  url: string;
  clicks: number;
  humanClicks: number;
  uniqueClickers: number;
}

export interface Share {
  key: string;
  people: number;
  opens: number;
  clicks: number;
}

export type ReportProvider = "gmail" | "outlook" | "yahoo" | "icloud" | "other";

export interface ProviderRow {
  provider: ReportProvider;
  sent: number;
  delivered: number;
  deferred: number;
  bounced: number;
  complained: number;
}

export interface CampaignAnalytics {
  campaignId: string;
  status: string;
  trackOpens: boolean;
  trackClicks: boolean;
  startedAt: string | null;
  retentionDays: number;
  summary: ReportSummary;
  hourly: ActivityPoint[];
  daily: ActivityPoint[];
  links: LinkReport[];
  clients: Share[];
  systems: Share[];
  providers: ProviderRow[];
}

export type ActivityFilter =
  | "opened"
  | "not_opened"
  | "clicked"
  | "not_clicked"
  | "bounced"
  | "hard_bounced"
  | "soft_bounced"
  | "unsubscribed"
  | "complained"
  | "failed"
  | "queued"
  | "held"
  | "sent"
  | "delivered"
  | "deferred"
  | "skipped"
  | "web_viewed";

export interface ActivityParams extends ListParams {
  filter?: ActivityFilter;
}

export type ActivityState =
  | "queued"
  | "held"
  | "sending"
  | "skipped"
  | "failed"
  | "sent"
  | "delivered"
  | "deferred"
  | "opened"
  | "clicked"
  | "bounced_soft"
  | "bounced_hard"
  | "unsubscribed"
  | "complained";

export interface ActivityRow {
  id: string;
  subscriberId: string | null;
  email: string;
  name: string;
  state: ActivityState;
  status: string;
  delivery: string;
  bounceType: string | null;
  detail: string;
  provider: string;
  sentAt: string | null;
  deliveredAt: string | null;
  firstOpenAt: string | null;
  lastOpenAt: string | null;
  opens: number;
  machineOpensOnly: boolean;
  clicks: number;
  machineClicksOnly: boolean;
  links: string[];
  webViews: number;
  unsubscribedAt: string | null;
  complainedAt: string | null;
  variant: string | null;
}

export type CampaignActivityOp = "sent" | "opened" | "not_opened" | "clicked" | "not_clicked" | "bounced";

export interface OverviewParams {
  organizationId?: string;
  days?: number;
}

export interface OverviewTotals {
  campaigns: number;
  sent: number;
  delivered: number;
  openTracked: number;
  opened: number;
  clickTracked: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}

export interface OverviewDay {
  day: string;
  sent: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}

export interface ListGrowth {
  listId: string;
  name: string;
  subscribed: number;
  joined: number;
  unsubscribed: number;
  days: { day: string; joined: number; unsubscribed: number }[];
}

export interface CampaignRow {
  id: string;
  name: string;
  status: string;
  startedAt: string | null;
  trackOpens: boolean;
  trackClicks: boolean;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
}

export interface CampaignOverview {
  days: number;
  from: string;
  to: string;
  totals: OverviewTotals;
  daily: OverviewDay[];
  lists: ListGrowth[];
  providers: ProviderRow[];
  campaigns: CampaignRow[];
}

export interface Membership {
  subscriberId: string;
  listId: string;
  listName: string;
  status: string;
  joinedAt: string;
  unsubscribedAt: string | null;
}

export interface Profile {
  subscriberId: string;
  organizationId: string;
  email: string;
  name: string;
  consent: { listName: string; source: string; at: string; by: string; ip: string | null; note: string; confirmedAt: string | null };
  lists: Membership[];
  suppression: { reason: string; detail: string; at: string } | null;
  segments: { id: string; name: string; listId: string; listName: string }[];
  totals: { campaigns: number; opened: number; clicked: number; workflowMessages: number };
}

export type ProfileEventType = "sent" | "delivered" | "deferred" | "opened" | "clicked" | "web_view" | "bounced" | "unsubscribed" | "complained" | "failed";

export interface ProfileEvent {
  at: string;
  type: ProfileEventType;
  source: "campaign" | "workflow";
  sourceId: string;
  sourceName: string;
  detail: string;
  machine: boolean;
}
