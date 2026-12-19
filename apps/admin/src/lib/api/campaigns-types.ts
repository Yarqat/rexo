/**
 * Campaign shapes exchanged with the Rexo API (apps/api/src/campaigns/
 * campaigns.dto.ts), field for field. test/contract/campaigns.contract.test.ts
 * checks them against the real API.
 */

import type { EmailDesign } from "@/components/campaigns/designer/email-design";
import type { CampaignSending, SendingInput } from "./campaign-sending-types";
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
  /** Send through: the outside provider, or null when this server sends. */
  sendThrough: { kind: string; label: string } | null;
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
  /** Tag names, sorted. */
  tags: string[];
  /** IANA time zone such as Europe/Berlin, or "" when unknown. */
  timeZone: string;
}

export interface SubscriberListParams extends ListParams {
  status?: SubscriberStatus;
  verification?: Verdict | "unchecked";
}

export interface SubscriberCreateInput {
  email: string;
  name?: string;
  fields?: Record<string, string>;
  tags?: string[];
  consentNote: string;
  consentConfirmed: boolean;
  timeZone?: string;
}

export interface ImportRow {
  email: string;
  name?: string;
  fields?: Record<string, string>;
  tags?: string[];
  /** A time zone such as Europe/Berlin; anything the server does not know is left out. */
  timeZone?: string;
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
  /** The email designer's document; null for a message written as HTML. */
  design: EmailDesign | null;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateInput {
  organizationId?: string;
  name?: string;
  subject?: string;
  /** Ignored by the API when `design` is given: it renders the HTML from the design itself. */
  html?: string;
  text?: string;
  /** null stops using the designer and keeps the HTML. */
  design?: EmailDesign | null;
}

// --- images for the email designer ---

export interface CampaignImage {
  id: string;
  organizationId: string;
  /** Public address used in messages; works without sign-in. */
  url: string;
  contentType: string;
  size: number;
  width: number | null;
  height: number | null;
  fileName: string;
  createdAt: string;
}

// --- campaigns ---

export type CampaignStatus = "draft" | "scheduled" | "sending" | "paused" | "sent" | "cancelled";

/** Sending settings (preview text, more lists, time zones, speed, UTM, resend) come from CampaignSending. */
export interface Campaign extends CampaignSending {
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
  /** The email designer's document; null for a message written as HTML. */
  design: EmailDesign | null;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  pausedReason: string;
  waitingReason: string;
  trackOpens: boolean;
  trackClicks: boolean;
  skipRisky: boolean;
  /** A "View in browser" line at the top of every message. */
  webVersionLink: boolean;
  totalRecipients: number;
  sent: number;
  createdBy: string;
  createdAt: string;
  /** null: everyone on the list. */
  segmentId: string | null;
  segmentName: string | null;
  /** null: one subject. */
  abTest: AbTest | null;
}

export interface CampaignListParams extends OrgListParams {
  status?: CampaignStatus;
}

export interface CampaignInput extends SendingInput {
  organizationId?: string;
  name?: string;
  listId?: string;
  sendingDomainId?: string;
  templateId?: string;
  subject?: string;
  fromName?: string;
  fromLocalPart?: string;
  replyTo?: string;
  /** Ignored by the API when `design` is given: it renders the HTML from the design itself. */
  html?: string;
  text?: string;
  /** null stops using the designer and keeps the HTML. */
  design?: EmailDesign | null;
  trackOpens?: boolean;
  trackClicks?: boolean;
  skipRisky?: boolean;
  webVersionLink?: boolean;
  /** null sends to everyone on the list. */
  segmentId?: string | null;
  /** null turns subject-line testing off. */
  abTest?: AbTestInput | null;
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
  /** The segment it went to; null for the whole list. */
  segmentName: string | null;
  abTest: AbReport | null;
}

export type RecipientFilter =
  | "queued"
  | "held"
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
  status: "queued" | "held" | "sending" | "sent" | "failed" | "skipped";
  delivery: "pending" | "delivered" | "deferred" | "bounced";
  bounceType: "hard" | "soft" | null;
  detail: string;
  sentAt: string | null;
  deliveredAt: string | null;
  complainedAt: string | null;
  unsubscribedAt: string | null;
  /** A, B, C or D in a subject-line test. */
  variant: string | null;
}

// --- segments ---

export type SegmentField = "email" | "domain" | "name" | "field" | "joined" | "source" | "check" | "clicked" | "opened" | "inactive" | "campaign" | "tag";

export interface SegmentCondition {
  field: SegmentField;
  op: string;
  /** The merge field's name, for field "field". */
  key?: string;
  value?: string;
}

export interface SegmentRule {
  match: "all" | "any";
  conditions: SegmentCondition[];
}

export interface Segment extends SegmentRule {
  id: string;
  organizationId: string;
  listId: string;
  name: string;
  count: number;
  activeCampaigns: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SegmentInput {
  name?: string;
  match?: "all" | "any";
  conditions?: SegmentCondition[];
}

export interface SegmentCount {
  count: number;
  total: number;
}

// --- subject-line tests ---

export type WinnerBy = "clicks" | "opens" | "manual" | "split";
export type AbPhase = "" | "testing" | "waiting" | "winner" | "split";

export interface AbVariant {
  subject: string;
  fromName: string;
}

export interface AbTestInput {
  variants: { subject: string; fromName?: string }[];
  testPercent?: number;
  waitHours?: number;
  winnerBy: WinnerBy;
  /** "I'll choose": hours to wait for a choice before the subject that is ahead is sent, 1 to 168; null keeps waiting. Default 24. */
  chooseHours?: number | null;
}

/** Who decided the winner: by clicks or opens, chosen on the report, or the subject that was ahead at the deadline. */
export type AbDecidedBy = "" | "automatic" | "admin" | "deadline";

export interface AbTest {
  variants: AbVariant[];
  testPercent: number;
  waitHours: number;
  winnerBy: WinnerBy;
  chooseHours: number | null;
  phase: AbPhase;
  decideAt: string | null;
  winner: number | null;
  winnerReason: string;
  decidedAt: string | null;
  decidedBy: AbDecidedBy;
}

export interface AbResult {
  recipients: number;
  sent: number;
  delivered: number;
  bounced: number;
  opens: number | null;
  clicks: number | null;
  unsubscribed: number;
  complained: number;
}

export interface AbVariantReport extends AbResult {
  index: number;
  letter: string;
  subject: string;
  fromName: string;
  winner: boolean;
}

export interface AbReport {
  winnerBy: WinnerBy;
  phase: AbPhase;
  testPercent: number;
  waitHours: number;
  chooseHours: number | null;
  /** For "I'll choose" with a deadline: when the subject that is ahead is sent unless someone chooses. */
  decideAt: string | null;
  winner: number | null;
  winnerReason: string;
  decidedAt: string | null;
  decidedBy: AbDecidedBy;
  /** While waiting for a choice with a deadline: the subject that would be sent then, as things stand. */
  ahead: number | null;
  variants: AbVariantReport[];
  rest: AbResult | null;
  waiting: number;
  canChoose: boolean;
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
