/**
 * Segments and subject-line tests in the panel: the choices the condition
 * builder offers, plain descriptions of conditions, and the same checks
 * the API makes (apps/api/src/campaigns/lib/segments.ts and abtest.ts), so
 * most mistakes are caught before a request is sent.
 */

import type { AbTestInput, SegmentCondition, SegmentField, WinnerBy } from "@/lib/api/campaigns-types";

export const FIELD_OPTIONS: { value: SegmentField; label: string; group: "person" | "engagement" }[] = [
  { value: "email", label: "Email address", group: "person" },
  { value: "domain", label: "Email domain", group: "person" },
  { value: "name", label: "Name", group: "person" },
  { value: "field", label: "Merge field", group: "person" },
  { value: "joined", label: "Date joined", group: "person" },
  { value: "source", label: "How they joined", group: "person" },
  { value: "check", label: "Address check", group: "person" },
  { value: "tag", label: "Tag", group: "person" },
  { value: "clicked", label: "Clicked a campaign", group: "engagement" },
  { value: "opened", label: "Opened a campaign (estimate)", group: "engagement" },
  { value: "inactive", label: "No opens or clicks", group: "engagement" },
  { value: "campaign", label: "Activity in a campaign", group: "engagement" },
];

const TEXT_OPS = [
  { value: "is", label: "is" },
  { value: "is_not", label: "is not" },
  { value: "contains", label: "contains" },
];

export const OPS: Record<SegmentField, { value: string; label: string }[]> = {
  email: [...TEXT_OPS, { value: "ends_with", label: "ends with" }],
  domain: [...TEXT_OPS, { value: "ends_with", label: "ends with" }],
  name: [...TEXT_OPS, { value: "is_empty", label: "is empty" }, { value: "is_not_empty", label: "is not empty" }],
  field: [...TEXT_OPS, { value: "is_empty", label: "is empty" }, { value: "is_not_empty", label: "is not empty" }],
  joined: [
    { value: "before", label: "before" },
    { value: "after", label: "after" },
    { value: "in_last_days", label: "in the last" },
  ],
  source: [
    { value: "is", label: "is" },
    { value: "is_not", label: "is not" },
  ],
  check: [
    { value: "is", label: "is" },
    { value: "is_not", label: "is not" },
  ],
  clicked: [{ value: "in_last_days", label: "in the last" }],
  opened: [{ value: "in_last_days", label: "in the last" }],
  inactive: [{ value: "last_campaigns", label: "in the last" }],
  tag: [
    { value: "has", label: "has the tag" },
    { value: "has_not", label: "doesn't have the tag" },
  ],
  campaign: [
    { value: "not_opened", label: "didn't open" },
    { value: "opened", label: "opened (estimate)" },
    { value: "not_clicked", label: "didn't click" },
    { value: "clicked", label: "clicked" },
    { value: "bounced", label: "bounced" },
    { value: "sent", label: "was sent" },
  ],
};

export const SOURCE_OPTIONS = [
  { value: "form", label: "Sign-up form" },
  { value: "import", label: "Import" },
  { value: "manual", label: "Added by hand" },
  { value: "api", label: "API" },
  { value: "workflow", label: "Added by a workflow" },
];

export const CHECK_OPTIONS = [
  { value: "good", label: "Good" },
  { value: "risky", label: "Risky" },
  { value: "unchecked", label: "Not checked" },
];

/** What the value box holds for a condition. */
export type ValueKind = "none" | "text" | "date" | "days" | "campaigns" | "source" | "check" | "tag" | "campaign";

export function valueKind(c: SegmentCondition): ValueKind {
  if (c.field === "tag") return "tag";
  if (c.field === "campaign") return "campaign";
  if (c.op === "is_empty" || c.op === "is_not_empty") return "none";
  if (c.field === "source") return "source";
  if (c.field === "check") return "check";
  if (c.field === "inactive") return "campaigns";
  if (c.op === "in_last_days") return "days";
  if (c.field === "joined") return "date";
  return "text";
}

export function isEngagement(field: SegmentField): boolean {
  return field === "clicked" || field === "opened" || field === "inactive" || field === "campaign";
}

/** A new condition for a field, with a sensible first comparison and value. */
export function defaultCondition(field: SegmentField, fieldKeys: string[] = []): SegmentCondition {
  const op = OPS[field][0]?.value ?? "is";
  switch (field) {
    case "field":
      return { field, op, key: fieldKeys[0] ?? "", value: "" };
    case "source":
      return { field, op, value: "form" };
    case "check":
      return { field, op, value: "good" };
    case "clicked":
    case "opened":
      return { field, op, value: "30" };
    case "inactive":
      return { field, op, value: "5" };
    case "campaign":
      return { field, op, value: "" };
    default:
      return { field, op, value: "" };
  }
}

/** Keeps what still fits when the comparison changes. */
export function withOp(c: SegmentCondition, op: string): SegmentCondition {
  const next = { ...c, op };
  const before = valueKind(c);
  const after = valueKind(next);
  if (before !== after) next.value = after === "days" ? "30" : "";
  return next;
}

/** The same checks the API makes, in the same words. Null when fine. */
export function conditionProblem(c: SegmentCondition): string | null {
  const value = (c.value ?? "").trim();
  switch (valueKind(c)) {
    case "none":
      return c.field === "field" && !c.key ? "Choose the merge field to look at." : null;
    case "text":
      if (c.field === "field" && !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(c.key ?? "")) return "Choose the merge field to look at.";
      return value ? null : c.field === "domain" ? "Enter the domain, such as example.com." : "Enter the text to compare with.";
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : "Enter a date.";
    case "days":
      return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 3650 ? null : "Enter a number of days from 1 to 3650.";
    case "campaigns":
      return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 50 ? null : "Enter a number of campaigns from 1 to 50.";
    case "source":
    case "check":
      return value ? null : "Choose one.";
    case "tag":
      return value && value.length <= 50 ? null : "Enter the tag's name.";
    case "campaign":
      return /^[0-9a-f-]{36}$/i.test(value) ? null : "Choose the campaign.";
  }
}

export function segmentProblem(name: string, conditions: SegmentCondition[]): { name?: string; conditions?: string } {
  const out: { name?: string; conditions?: string } = {};
  if (!name.trim()) out.name = "Give the segment a name.";
  if (conditions.length === 0) out.conditions = "Add at least one condition.";
  const index = conditions.findIndex((c) => conditionProblem(c) !== null);
  if (index >= 0) out.conditions = `Condition ${index + 1}: ${conditionProblem(conditions[index] as SegmentCondition)}`;
  return out;
}

function label(options: { value: string; label: string }[], value: string | undefined): string {
  return options.find((o) => o.value === value)?.label ?? value ?? "";
}

/**
 * One condition as a short sentence, such as "Email domain is gmail.com".
 * `campaigns` names campaigns by id for "Activity in a campaign".
 */
export function describeCondition(c: SegmentCondition, campaigns: Record<string, string> = {}): string {
  const field = c.field === "field" ? `${c.key || "Merge field"}` : label(FIELD_OPTIONS, c.field);
  const op = label(OPS[c.field] ?? [], c.op);
  switch (valueKind(c)) {
    case "campaign": {
      const name = c.value ? campaigns[c.value] : undefined;
      return `People who ${op} ${name ? `"${name}"` : "a campaign"}`;
    }
    case "none":
      return `${field} ${op}`;
    case "source":
      return `${field} ${op} ${label(SOURCE_OPTIONS, c.value).toLowerCase()}`;
    case "check":
      return `${field} ${op} ${label(CHECK_OPTIONS, c.value).toLowerCase()}`;
    case "days":
      return `${field} ${op} ${c.value} ${c.value === "1" ? "day" : "days"}`;
    case "campaigns":
      return `${field} ${op} ${c.value} ${c.value === "1" ? "campaign" : "campaigns"} sent to them`;
    case "tag":
      return c.op === "has_not" ? `Doesn't have the tag ${c.value}` : `Has the tag ${c.value}`;
    default:
      return `${field} ${op} ${c.value}`;
  }
}

export function describeRule(match: "all" | "any", conditions: SegmentCondition[], campaigns: Record<string, string> = {}): string {
  // Later conditions continue the sentence; merge field names keep their own spelling.
  const parts = conditions.map((c, i) => {
    const text = describeCondition(c, campaigns);
    return i > 0 && c.field !== "field" ? text.charAt(0).toLowerCase() + text.slice(1) : text;
  });
  return parts.join(match === "all" ? ", and " : ", or ");
}

// --- subject-line tests ---

export const WINNER_OPTIONS: { value: WinnerBy; label: string }[] = [
  { value: "clicks", label: "Most clicks" },
  { value: "opens", label: "Most opens (estimate)" },
  { value: "manual", label: "I'll choose on the report" },
  { value: "split", label: "No winner: send the whole list split evenly" },
];

export function letter(index: number): string {
  return String.fromCharCode(65 + index);
}

/** Same rule as the API: the share of recipients, at least one per subject. */
export function testGroupSize(total: number, percent: number, variants: number, winnerBy: WinnerBy): number {
  if (total <= 0) return 0;
  if (winnerBy === "split") return total;
  return Math.min(total, Math.max(Math.round((total * percent) / 100), variants));
}

/** What happens to the people a campaign goes to, in one sentence. */
export function splitSummary(total: number, input: AbTestInput): string {
  const variants = input.variants.length;
  const size = testGroupSize(total, input.testPercent ?? 20, variants, input.winnerBy);
  const each = Math.floor(size / variants);
  const perSubject = size % variants === 0 ? `${each.toLocaleString("en-GB")}` : `${each.toLocaleString("en-GB")} or ${(each + 1).toLocaleString("en-GB")}`;
  if (input.winnerBy === "split") return `Everyone gets one of the ${variants} subjects: ${perSubject} people each.`;
  const rest = total - size;
  const chooseHours = input.chooseHours === undefined ? DEFAULT_CHOOSE_HOURS : input.chooseHours;
  const then =
    input.winnerBy === "manual"
      ? chooseHours === null
        ? "the one you choose"
        : `the one you choose, or the one that is ahead if you haven't chosen after ${hours(chooseHours)}`
      : `the winner after ${hours(input.waitHours ?? 4)}`;
  return `If it were sent now, ${size.toLocaleString("en-GB")} people would get the test (${perSubject} per subject) and the other ${rest.toLocaleString("en-GB")} would get ${then}.`;
}

function hours(n: number): string {
  return `${n} ${n === 1 ? "hour" : "hours"}`;
}

/** "I'll choose": the deadline for a choice, 1 to 168 hours (a week); null keeps waiting. */
export const DEFAULT_CHOOSE_HOURS = 24;
export const MIN_CHOOSE_HOURS = 1;
export const MAX_CHOOSE_HOURS = 168;

/** What decides which subject is ahead when nobody chose, like the server: likely-human clicks, else opens, else bounces and spam reports. */
export function aheadBasis(trackClicks: boolean, trackOpens: boolean): string {
  if (trackClicks) return "the most clicks by people (link scanners left out)";
  if (trackOpens) return "the most opens (an estimate)";
  return "the fewest bounces and spam reports";
}

/**
 * "Rexo will send subject B at 14:00 unless you choose." The time alone
 * when the deadline is today, with the date otherwise. `timeZone` is for
 * tests; the panel uses the browser's.
 */
export function deadlineLine(aheadLetter: string, decideAt: string, now: Date, paused: boolean, timeZone?: string): string {
  const at = new Date(decideAt);
  const day = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  const when = day(at) === day(now) ? `at ${time}` : `on ${new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long" }).format(at)} at ${time}`;
  const line = `Rexo will send subject ${aheadLetter} ${when} unless you choose.`;
  return paused ? `${line} The campaign is paused, so this moves later by the time it stays paused.` : line;
}

/** Problems with the "I'll choose" deadline, or null. */
export function chooseHoursProblem(value: number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < MIN_CHOOSE_HOURS || value > MAX_CHOOSE_HOURS) return `Choose ${MIN_CHOOSE_HOURS} to ${MAX_CHOOSE_HOURS} hours (a week), or keep waiting.`;
  return null;
}

/** Checks the test settings like the API does. Null when fine. */
export function abProblem(input: AbTestInput, trackClicks: boolean, trackOpens: boolean): string | null {
  if (input.variants.length < 2 || input.variants.length > 4) return "Test 2 to 4 subject lines.";
  const seen = new Set<string>();
  for (const [index, v] of input.variants.entries()) {
    if (!v.subject.trim()) return `Write subject ${letter(index)}.`;
    const key = `${v.subject.trim()}\u0000${(v.fromName ?? "").trim()}`;
    if (seen.has(key)) return `Subject ${letter(index)} is the same as an earlier one. Make each one different.`;
    seen.add(key);
  }
  if (input.winnerBy === "clicks" && !trackClicks) return 'Picking the winner by clicks needs click counting. Turn on "Count link clicks", or choose another way to pick the winner.';
  if (input.winnerBy === "opens" && !trackOpens) return 'Picking the winner by opens needs open estimates. Turn on "Estimate opens", or choose another way to pick the winner.';
  return null;
}
