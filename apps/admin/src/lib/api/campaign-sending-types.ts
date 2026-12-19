/**
 * Sending settings of campaigns, field for field as the Rexo API sends them
 * (apps/api/src/campaigns/sending/sending.dto.ts). Campaign and
 * CampaignInput in campaigns-types.ts extend these.
 * test/contract/campaign-sending.contract.test.ts checks them against the
 * real API.
 */

export interface AudienceTarget {
  listId: string;
  /** null: everyone on the list. */
  segmentId?: string | null;
}

export interface AudienceTargetView {
  listId: string;
  listName: string;
  segmentId: string | null;
  segmentName: string | null;
}

export interface Utm {
  enabled: boolean;
  source: string;
  medium: string;
  /** "": the campaign's name. */
  campaign: string;
  /** Only links to these domains; empty for every link. */
  domains: string[];
}

export interface UtmInput {
  enabled: boolean;
  source?: string;
  medium?: string;
  campaign?: string;
  domains?: string[];
}

export interface Resend {
  enabled: boolean;
  afterDays: number;
  subject: string;
  campaignId: string | null;
  campaignName: string | null;
  campaignStatus: string | null;
  dueAt: string | null;
}

export interface AudienceSummary {
  matched: number;
  excluded: number;
  capped: number;
}

/** On every campaign. */
export interface CampaignSending {
  preheader: string;
  footerText: string;
  includeTargets: AudienceTargetView[];
  excludeTargets: AudienceTargetView[];
  frequencyCapHours: number;
  timeZone: string;
  localDelivery: boolean;
  /** YYYY-MM-DDTHH:mm in timeZone; "" for when you press send. */
  sendAtLocal: string;
  maxPerHour: number | null;
  spreadHours: number | null;
  utm: Utm;
  resend: Resend;
  resendOf: { id: string; name: string } | null;
  /** Who was left out when sending started; null before. */
  audience: AudienceSummary | null;
}

export interface SendingInput {
  preheader?: string;
  footerText?: string;
  includeTargets?: AudienceTarget[];
  excludeTargets?: AudienceTarget[];
  frequencyCapHours?: number;
  timeZone?: string;
  localDelivery?: boolean;
  sendAtLocal?: string;
  maxPerHour?: number | null;
  spreadHours?: number | null;
  utm?: UtmInput;
  resend?: { enabled: boolean; afterDays?: number; subject?: string };
}

/** POST /campaigns/:id/schedule */
export interface ScheduleInput {
  at?: string;
  localTime?: string;
  timeZone?: string;
  localDelivery?: boolean;
}

export interface OrgCampaignSettings {
  organizationId: string;
  fromName: string;
  fromLocalPart: string;
  replyTo: string;
  postalAddress: string;
  footerText: string;
  timeZone: string;
  frequencyCapHours: number;
  quietHoursEnabled: boolean;
  /** HH:mm */
  quietStart: string;
  quietEnd: string;
  trackClicks: boolean;
  trackOpens: boolean;
  utm: Utm;
  canEdit: boolean;
  updatedBy: string;
  updatedAt: string | null;
}

export type OrgCampaignSettingsInput = Partial<Omit<OrgCampaignSettings, "organizationId" | "utm" | "canEdit" | "updatedBy" | "updatedAt">> & {
  organizationId?: string;
  utm?: UtmInput;
};

export type Limit = "daily_limit" | "speed" | "quiet_hours" | "time_zones" | "provider_pace";

export interface CampaignEstimate {
  recipients: AudienceSummary;
  total: number;
  startAt: string;
  finishAt: string | null;
  limits: Limit[];
  summary: string;
  todayCap: number;
  sentToday: number;
  warmup: boolean;
}

export interface EstimateInput {
  maxPerHour?: number | null;
  spreadHours?: number | null;
  timeZone?: string;
  localDelivery?: boolean;
  sendAtLocal?: string;
}

export type CheckLevel = "pass" | "info" | "warn" | "block" | "unknown";
export type CheckSection = "recipients" | "message" | "sender" | "schedule" | "delivery" | "tracking";

export interface CheckItem {
  id: string;
  level: CheckLevel;
  section: CheckSection;
  title: string;
  detail: string;
}

export interface SpamCheck {
  status: "ok" | "unavailable";
  score: number | null;
  required: number | null;
  action: string | null;
  symbols: { name: string; score: number; description: string }[];
  reason: string;
}

export interface LinkCheck {
  url: string;
  status: "ok" | "redirect" | "broken" | "unreachable" | "blocked";
  code: number | null;
  detail: string;
}

export interface PresendCheck {
  ready: boolean;
  items: CheckItem[];
  spam: SpamCheck;
  links: LinkCheck[];
  summary: {
    recipients: AudienceSummary;
    total: number;
    sender: string;
    replyTo: string;
    subjects: string[];
    schedule: string;
    startAt: string;
    finishAt: string | null;
    estimate: string;
  };
  checkedAt: string;
}
