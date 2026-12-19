/**
 * Workflow shapes exchanged with the Rexo API (apps/api/src/campaigns/
 * workflows.dto.ts and lib/workflow-graph.ts), field for field.
 * test/contract/workflows.contract.test.ts checks them against the real API.
 *
 * A workflow belongs to one list: everyone in it is a subscriber of that
 * list, and its emails carry that list's unsubscribe link and postal
 * address. One trigger decides who starts; the steps form a tree that
 * starts at `rootId` and follows each step's `next` outputs.
 */

import type { OrgListParams, SegmentCondition } from "./campaigns-types";
import type { ListParams } from "./types";

export type WorkflowStatus = "draft" | "active" | "paused";
export type RunStatus = "active" | "finished" | "stopped";
export type Audience = "new" | "everyone";

/** Why someone left a workflow. Finished runs use "", "ended", "goal" or "moved". */
export type ExitReason =
  | ""
  | "ended"
  | "goal"
  | "moved"
  | "unsubscribed"
  | "bounced"
  | "complained"
  | "suppressed"
  | "removed"
  | "left_segment"
  | "turned_off"
  | "removed_by_admin"
  | "loop_limit";

// --- trigger -------------------------------------------------------------------

export type TriggerType =
  | "list_join"
  | "tag_added"
  | "field_changed"
  | "link_clicked"
  | "campaign_opened"
  | "date"
  | "event"
  | "manual";

export interface WorkflowTrigger {
  type: TriggerType;
  /** list_join: people added by an import start too. */
  includeImports?: boolean;
  /** tag_added: the tag's name. */
  tag?: string;
  /** field_changed: the field's name. */
  field?: string;
  /** field_changed: start only when the field becomes this value (case-insensitive); empty or missing means any change. */
  value?: string;
  /** link_clicked, campaign_opened: one campaign, or null for any campaign. */
  campaignId?: string | null;
  /** link_clicked: only links whose address contains this text; empty means any link. */
  url?: string;
  /** date: the field holding the date, as YYYY-MM-DD (or MM-DD for yearly). */
  dateField?: string;
  /** date: days before (negative), on (0) or after (positive) the date, -365..365. */
  offsetDays?: number;
  /** date: every year (birthdays, renewals) or only once. */
  repeat?: "yearly" | "once";
  /** date: local time in the workflow's time zone, "09:00". */
  time?: string;
  /** event: the event name posted to POST /campaign-events. */
  eventName?: string;
}

// --- steps ---------------------------------------------------------------------

export type StepType =
  | "email"
  | "wait"
  | "branch"
  | "split"
  | "goal"
  | "end"
  | "tag"
  | "list"
  | "field"
  | "webhook"
  | "notify"
  | "workflow"
  | "goto";

export type DurationUnit = "minutes" | "hours" | "days" | "weeks";

export interface EmailConfig {
  subject: string;
  /** Short text shown after the subject in most inboxes. */
  preheader: string;
  /** With a design, the API renders this from the design on save (HTML sent with a design is ignored). */
  html: string;
  text: string;
  /** The email designer's JSON ({ version: 1, style, blocks }), or null for hand-written HTML. */
  design: Record<string, unknown> | null;
}

export type WaitConfig =
  | { kind: "duration"; amount: number; unit: DurationUnit }
  /** Until the next of these weekdays (0 = Sunday) at this local time. Empty days means any day. */
  | { kind: "weekday"; days: number[]; time: string }
  /** Until the date in a field, moved by offsetDays, at this local time. Missing or past dates go straight on. */
  | { kind: "date"; field: string; offsetDays: number; time: string }
  /** Until they open or click an earlier email step, at most maxDays; outputs "yes" and "no". */
  | { kind: "activity"; activity: "open" | "click"; stepId: string; maxDays: number };

/** Segment conditions (lib/segments.ts, now with "tag"), plus "event" and "activity". */
export type WorkflowCondition =
  | SegmentCondition
  /** A property of the event that started the workflow: ops is, is_not, contains, is_empty, is_not_empty. */
  | { field: "event"; op: string; key: string; value?: string }
  /** Activity in this workflow: ops opened, not_opened, clicked, not_clicked; value narrows clicked to links containing it. */
  | { field: "activity"; op: "opened" | "not_opened" | "clicked" | "not_clicked"; stepId: string; value?: string };

export interface ConditionConfig {
  match: "all" | "any";
  conditions: WorkflowCondition[];
}

export interface SplitPath {
  /** "a", "b", "c" or "d": the output name. */
  key: string;
  label: string;
  /** Whole percent; all paths add up to 100. */
  percent: number;
}

export interface GoalConfig extends ConditionConfig {
  /** Someone who reaches the goal step without meeting it: carries on, or waits here until they meet it. */
  ifNotMet: "continue" | "wait";
}

export interface StepConfigs {
  email: EmailConfig;
  wait: WaitConfig;
  branch: ConditionConfig;
  split: { paths: SplitPath[] };
  goal: GoalConfig;
  end: Record<string, never>;
  tag: { action: "add" | "remove"; tag: string };
  /** add: only people subscribed to this workflow's list are added; consent is recorded as "workflow". unsubscribe: on that list only. */
  list: { action: "add" | "remove" | "unsubscribe"; listId: string };
  /** An empty value clears the field. Merge fields such as {{ event.plan }} are filled in. */
  field: { key: string; value: string };
  /** POST, signed like other Rexo webhooks. allowInternal needs an organisation administrator and the organisation setting. */
  webhook: { url: string; allowInternal: boolean };
  /** To an address on one of the organisation's own domains. Merge fields are filled in. */
  notify: { to: string; subject: string; message: string };
  /** start: start another workflow and carry on here. move: start it and leave this one. */
  workflow: { workflowId: string; mode: "start" | "move" };
  /** Jump to another step of this workflow. */
  goto: { stepId: string };
}

export interface WorkflowStep<T extends StepType = StepType> {
  id: string;
  type: T;
  /** Optional label shown on the card. */
  name: string;
  config: StepConfigs[T];
  /**
   * Where each output leads; null ends the path there. Outputs by type:
   * next (email, tag, list, field, webhook, notify, goal, workflow start, wait other than activity),
   * yes/no (branch, activity wait), the split's path keys (split), none (end, goto, workflow move).
   */
  next: Record<string, string | null>;
}

export interface GraphProblem {
  /** The step with the problem, or null for the trigger and settings. */
  stepId: string | null;
  message: string;
}

export interface StepStats {
  /** People at this step right now (waiting, or with a message on its way). */
  waiting: number;
  /** Visits to this step so far. */
  entered: number;
  /** Email steps: messages sent. 0 for other steps. */
  sent: number;
  /** null when open estimates are off or the step is not an email. */
  opened: number | null;
  /** null when click tracking is off or the step is not an email. */
  clicked: number | null;
}

// --- workflows -----------------------------------------------------------------

export interface SendingWindowInput {
  start: string;
  end: string;
  days: number[];
  timeZone: string;
}

export interface SendingWindow extends SendingWindowInput {
  description: string;
}

export interface PeopleCounts {
  active: number;
  finished: number;
  stopped: number;
}

export interface WorkflowSummary {
  id: string;
  organizationId: string;
  name: string;
  listId: string;
  listName: string;
  sendingDomainId: string | null;
  sendingDomain: string | null;
  status: WorkflowStatus;
  pausedReason: string;
  trigger: WorkflowTrigger;
  /** Plain words: "Joins Newsletter", "Gets the tag customer". */
  triggerLabel: string;
  stepCount: number;
  emailCount: number;
  people: PeopleCounts;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Workflow extends WorkflowSummary {
  description: string;
  fromName: string;
  fromLocalPart: string;
  /** null without a sending domain. */
  fromAddress: string | null;
  replyTo: string;
  waitingReason: string;
  trackOpens: boolean;
  trackClicks: boolean;
  /** Used by the sending window, date triggers, weekday and date waits. */
  timeZone: string;
  window: SendingWindow | null;
  /** Someone who left or finished can start again when the trigger happens again. */
  allowReentry: boolean;
  /** How many times one person may pass through the same step in one run, 1 to 10. */
  maxVisits: number;
  /** Only people in this segment (of the workflow's list) start. */
  segmentId: string | null;
  segmentName: string | null;
  /** People who no longer match the segment leave. */
  exitOnSegmentLeave: boolean;
  /** Skip an email when the person got a campaign or another workflow's email in this many hours; 0 is off. */
  frequencyCapHours: number;
  /** Who it was last turned on for; null while never turned on. */
  audience: Audience | null;
  rootId: string | null;
  steps: WorkflowStep[];
  /** Goes up by one on every graph save; send it back with PUT .../graph. */
  version: number;
  /** What stops it from being turned on, or from saving while on. */
  problems: GraphProblem[];
  /** Per step id. */
  stats: Record<string, StepStats>;
  createdBy: string;
}

export interface WorkflowListParams extends OrgListParams {
  status?: WorkflowStatus;
}

export type WorkflowTemplateKey = "blank" | "welcome" | "reengage" | "birthday" | "onboarding" | "tag_followup";

export interface WorkflowTemplate {
  key: WorkflowTemplateKey;
  name: string;
  description: string;
  trigger: WorkflowTrigger;
  /** Step ids here are placeholders; creating from the template makes new ones. */
  rootId: string | null;
  steps: WorkflowStep[];
}

export interface WorkflowInput {
  organizationId?: string;
  name?: string;
  description?: string;
  /** Only while off, and only before anyone has been through it. */
  listId?: string;
  sendingDomainId?: string | null;
  fromName?: string;
  fromLocalPart?: string;
  replyTo?: string;
  trackOpens?: boolean;
  trackClicks?: boolean;
  timeZone?: string;
  /** null removes the window. */
  window?: SendingWindowInput | null;
  allowReentry?: boolean;
  maxVisits?: number;
  segmentId?: string | null;
  exitOnSegmentLeave?: boolean;
  /** 0 to 2160 hours; 0 turns it off. */
  frequencyCapHours?: number;
}

export interface WorkflowCreateInput extends WorkflowInput {
  name: string;
  listId: string;
  /** Starts from a template; "blank" or missing gives an empty workflow. */
  template?: WorkflowTemplateKey;
  trigger?: WorkflowTrigger;
}

export interface WorkflowGraphInput {
  /** The version the edit started from; 409 workflow_changed when someone saved in between. */
  version: number;
  trigger: WorkflowTrigger;
  rootId: string | null;
  steps: WorkflowStep[];
}

export interface WorkflowPreview {
  subject: string;
  html: string;
  text: string;
  unknownTags: string[];
}

export interface StepReport {
  stepId: string;
  type: StepType;
  name: string;
  /** Email subject, or a short description of the step. */
  label: string;
  deleted: boolean;
  waiting: number;
  entered: number;
  /** Per output key: how many visits left by it. */
  paths: Record<string, number>;
  /** Email steps only; null otherwise. */
  email: {
    queued: number;
    sent: number;
    failed: number;
    skipped: number;
    delivered: number;
    deferred: number;
    bounced: number;
    complained: number;
    unsubscribed: number;
    opens: { unique: number; total: number; estimate: true } | null;
    clicks: { unique: number; total: number; links: Array<{ url: string; clicks: number }> } | null;
  } | null;
  /** Webhook and notify steps: deliveries by status (queued, delivered, sent, failed). */
  actions: Record<string, number> | null;
}

export interface WorkflowReport {
  workflowId: string;
  status: WorkflowStatus;
  people: PeopleCounts & { exitedBy: Record<string, number> };
  steps: StepReport[];
}

export interface PeopleParams extends ListParams {
  status?: RunStatus;
}

export interface WorkflowPerson {
  id: string;
  subscriberId: string | null;
  email: string;
  status: RunStatus;
  exitReason: ExitReason;
  round: number;
  /** The step they are at; null once they left. */
  stepId: string | null;
  /** When they will move on from a wait, if known. */
  dueAt: string | null;
  enteredAt: string;
  endedAt: string | null;
  /** Steps visited in this round. */
  visits: number;
}

export interface WorkflowVisit {
  stepId: string;
  stepType: StepType;
  /** The step's label at the time of reading ("Step deleted" for removed steps). */
  stepLabel: string;
  round: number;
  enteredAt: string;
  leftAt: string | null;
  /** The output taken: next, yes, no, a, b... or "" while still there. */
  outcome: string;
  /** Plain words: "Sent", "Tag added", "Webhook delivered (200)", "Waited 2 days". */
  detail: string;
}

export interface WorkflowPersonDetail extends WorkflowPerson {
  context: { event?: { name: string; properties: Record<string, string | number | boolean> } };
  activity: WorkflowVisit[];
}

export interface AddPeopleInput {
  /** Subscribers of the workflow's list. */
  subscriberIds?: string[];
  /** Everyone in a segment of the workflow's list who is subscribed. */
  segmentId?: string;
}

export interface AddPeopleResult {
  added: number;
  /** Already in it, not subscribed, suppressed, or not on the list. */
  skipped: number;
}

export interface WorkflowOrgSettings {
  organizationId: string;
  /** Webhook steps may reach private and local network addresses when the step allows it too. Organisation administrators only. */
  allowInternalWebhooks: boolean;
  /** Last four characters of the signing secret for webhook steps. */
  secretLast4: string;
}

export interface WorkflowSecret {
  /** Shown once. Webhook steps sign with it: X-Rexo-Signature: sha256=HMAC(secret, "<timestamp>.<body>"). */
  secret: string;
}

// --- tags and events -----------------------------------------------------------

export interface CampaignTag {
  id: string;
  organizationId: string;
  name: string;
  /** Subscribers (list memberships) with this tag. */
  subscribers: number;
  createdAt: string;
}

export interface TagInput {
  organizationId?: string;
  name: string;
}

export interface SubscriberTagsInput {
  add?: string[];
  remove?: string[];
}

export interface CampaignEventInput {
  organizationId?: string;
  email: string;
  /** Letters, digits, dots, dashes and underscores, up to 64. */
  name: string;
  /** Up to 30 properties; values are text, numbers or true/false. */
  properties?: Record<string, string | number | boolean>;
}

export interface CampaignEventResult {
  accepted: true;
  /** Subscribers in the organisation with this address. */
  subscribers: number;
}
