/**
 * Campaign shapes exchanged with the Rexo API (apps/api/src/campaigns/
 * campaigns.dto.ts), field for field. test/contract/campaigns.contract.test.ts
 * checks them against the real API.
 */

import type { DnsRecord, ListParams } from "./types";

export interface OrgListParams extends ListParams {
  organizationId?: string;
}

// --- sending domains ---

export interface Warmup {
  enabled: boolean;
  target: number;
  day: number;
  startedAt: string | null;
  note: string;
  daysToTarget: number;
}

export type MailProvider = "gmail" | "outlook" | "yahoo" | "other";

export interface Slowdown {
  provider: MailProvider;
  factor: number;
  until: string;
  reason: string;
}

export interface SendingDomain {
  id: string;
  organizationId: string;
  parentDomainId: string;
  name: string;
  status: "pending" | "verified";
  verifiedAt: string | null;
  dkimSelector: string | null;
  dkimRecord: { name: string; value: string } | null;
  dnsRecords: DnsRecord[];
  dnsCheckedAt: string | null;
  dailyCap: number;
  todayCap: number;
  sentToday: number;
  warmup: Warmup;
  slowdowns: Slowdown[];
  createdAt: string;
}

export interface SendingDomainCreateInput {
  parentDomainId: string;
  name: string;
}

export interface DayCounts {
  sent: number;
  delivered: number;
  deferred: number;
  bounced: number;
  complained: number;
}

export interface HealthDay extends DayCounts {
  day: string;
  cap: number | null;
  providers: Partial<Record<MailProvider, DayCounts>>;
}

export interface DomainHealth {
  sendingDomainId: string;
  name: string;
  todayCap: number;
  warmup: Warmup;
  slowdowns: Slowdown[];
  days: HealthDay[];
  schedule: { day: number; cap: number }[];
}

// --- lists and subscribers ---

export interface CampaignList {
  id: string;
  organizationId: string;
  name: string;
  description: string;
  sendingDomainId: string | null;
  sendingDomain: string | null;
  fromName: string;
  fromLocalPart: string;
  postalAddress: string;
  redirectUrl: string;
  formUrl: string;
  counts: { subscribed: number; pending: number; unsubscribed: number; bounced: number; complained: number };
  createdAt: string;
}

export interface CampaignListInput {
  organizationId?: string;
  name?: string;
  description?: string;
  sendingDomainId?: string | null;
  fromName?: string;
  fromLocalPart?: string;
  postalAddress?: string;
  redirectUrl?: string;
}

export interface SignupForm {
  action: string;
  html: string;
  ready: boolean;
}

export type SubscriberStatus = "pending" | "subscribed" | "unsubscribed" | "bounced" | "complained";
export type Verdict = "good" | "risky" | "bad";

export interface Subscriber {
  id: string;
  listId: string;
  email: string;
  name: string;
  fields: Record<string, unknown>;
  status: SubscriberStatus;
  consent: { source: string; at: string; by: string; ip: string | null; note: string; confirmedAt: string | null };
  unsubscribedAt: string | null;
  softBounces: number;
  verification: Verdict | null;
  verificationDetail: string;
  verifiedAt: string | null;
  createdAt: string;
}

export interface SubscriberListParams extends ListParams {
  status?: SubscriberStatus;
  verification?: Verdict | "unchecked";
}

export interface SubscriberCreateInput {
  email: string;
  name?: string;
  fields?: Record<string, string>;
  consentNote: string;
  consentConfirmed: boolean;
}

export interface ImportRow {
  email: string;
  name?: string;
  fields?: Record<string, string>;
}

export interface ImportRowResult {
  row: number;
  email: string;
  outcome: "add" | "skip";
  message: string;
}

export interface ImportPreview {
  rows: ImportRowResult[];
  add: number;
  skip: number;
}

export interface CampaignImport {
  id: string;
  listId: string;
  fileName: string;
  consentStatement: string;
  confirmedBy: string;
  added: number;
  skipped: number;
  createdAt: string;
}

export interface ImportRowsResult {
  added: number;
  skipped: number;
  rows: ImportRowResult[];
}

// --- suppression and templates ---

export type SuppressionReason = "unsubscribed" | "hard_bounce" | "soft_bounce" | "complaint" | "manual";

export interface Suppression {
  id: string;
  organizationId: string;
  email: string;
  reason: SuppressionReason;
  detail: string;
  removable: boolean;
  createdAt: string;
}

export interface SuppressionListParams extends OrgListParams {
  reason?: SuppressionReason;
}

export interface Template {
  id: string;
  organizationId: string;
  name: string;
  subject: string;
  html: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateInput {
  organizationId?: string;
  name?: string;
  subject?: string;
  html?: string;
  text?: string;
}

// --- campaigns ---

export type CampaignStatus = "draft" | "scheduled" | "sending" | "paused" | "sent" | "cancelled";

export interface Campaign {
  id: string;
  organizationId: string;
  name: string;
  listId: string;
  listName: string;
  sendingDomainId: string;
  sendingDomain: string;
  subject: string;
  fromName: string;
  fromLocalPart: string;
  fromAddress: string;
  replyTo: string;
  html: string;
  text: string;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  pausedReason: string;
  waitingReason: string;
  trackOpens: boolean;
  trackClicks: boolean;
  skipRisky: boolean;
  totalRecipients: number;
  sent: number;
  createdBy: string;
  createdAt: string;
}

export interface CampaignListParams extends OrgListParams {
  status?: CampaignStatus;
}

export interface CampaignInput {
  organizationId?: string;
  name?: string;
  listId?: string;
  sendingDomainId?: string;
  templateId?: string;
  subject?: string;
  fromName?: string;
  fromLocalPart?: string;
  replyTo?: string;
  html?: string;
  text?: string;
  trackOpens?: boolean;
  trackClicks?: boolean;
  skipRisky?: boolean;
}

export interface CampaignPreview {
  subject: string;
  html: string;
  text: string;
  unknownTags: string[];
  recipients: number;
}

export interface TestSendResult {
  sent: string[];
  failed: { to: string; message: string }[];
}

export interface ProviderReport extends DayCounts {
  provider: MailProvider;
}

export interface CampaignReport {
  campaignId: string;
  status: CampaignStatus;
  recipients: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
  delivered: number;
  deferred: number;
  bounced: number;
  hardBounced: number;
  softBounced: number;
  complained: number;
  unsubscribed: number;
  opens: { unique: number; total: number; estimate: boolean } | null;
  clicks: { unique: number; total: number; links: { url: string; clicks: number }[] } | null;
  byProvider: ProviderReport[];
}

export type RecipientFilter =
  | "queued"
  | "sending"
  | "sent"
  | "failed"
  | "skipped"
  | "delivered"
  | "deferred"
  | "bounced"
  | "complained"
  | "unsubscribed";

export interface Recipient {
  id: string;
  email: string;
  provider: MailProvider;
  status: "queued" | "sending" | "sent" | "failed" | "skipped";
  delivery: "pending" | "delivered" | "deferred" | "bounced";
  bounceType: "hard" | "soft" | null;
  detail: string;
  sentAt: string | null;
  deliveredAt: string | null;
  complainedAt: string | null;
  unsubscribedAt: string | null;
}

export interface RecipientListParams extends ListParams {
  status?: RecipientFilter;
}

// --- address verification ---

export interface VerificationSettings {
  organizationId: string;
  provider: string | null;
  keySet: boolean;
  keyLast4: string | null;
  updatedAt: string | null;
  providers: { id: string; name: string; pricing: string }[];
}

export interface VerificationCredits {
  provider: string;
  credits: number;
  cost: string;
}

export interface AddressCheck {
  email: string;
  result: Verdict;
  detail: string;
}

export interface VerificationRun {
  id: string;
  listId: string;
  provider: string;
  status: "queued" | "running" | "done" | "failed";
  total: number;
  checked: number;
  good: number;
  risky: number;
  bad: number;
  error: string;
  createdAt: string;
  finishedAt: string | null;
}
