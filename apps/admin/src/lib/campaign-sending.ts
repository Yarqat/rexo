/**
 * Pure helpers for the campaign editor's sending settings: time zones and
 * wall-clock times, speed settings, the pre-send check's ordering, and
 * checks done before saving. The API checks everything again.
 */

import type { CheckItem, CheckLevel, CheckSection, Limit } from "./api/campaign-sending-types";

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Every IANA zone the browser knows, UTC first. */
export function timeZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const zones = intl.supportedValuesOf ? intl.supportedValuesOf("timeZone") : [];
  return ["UTC", ...zones.filter((z) => z !== "UTC")];
}

/** The admin's own zone, as the browser reports it. */
export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function offsetAt(date: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"));
  return asUtc - Math.floor(date.getTime() / 60_000) * 60_000;
}

/** The moment a wall-clock time (YYYY-MM-DDTHH:mm) happens in a zone; the same rules as the API's. */
export function zonedToUtc(local: string, zone: string): Date | null {
  const m = LOCAL_RE.exec(local);
  if (!m) return null;
  try {
    const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
    const wall = Date.UTC(y, mo - 1, d, h, mi);
    const first = offsetAt(new Date(wall), zone);
    let at = wall - first;
    const second = offsetAt(new Date(at), zone);
    if (second !== first) at = wall - second;
    return new Date(at);
  } catch {
    return null;
  }
}

/** "Tue 9 Mar 2027, 09:00" in a zone. */
export function formatIn(date: Date | string, zone: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  } catch {
    return d.toISOString();
  }
}

/** When delivering in each person's zone: the first and last moment someone reaches the chosen time (UTC+14 and UTC-12). */
export function localWindow(local: string): { first: Date; last: Date } | null {
  const first = zonedToUtc(local, "Etc/GMT-14");
  const last = zonedToUtc(local, "Etc/GMT+12");
  return first && last ? { first, last } : null;
}

/** A wall-clock value for a datetime-local field, some hours from now in a zone. */
export function localInputFrom(date: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`;
}

export type SpeedMode = "fastest" | "per_hour" | "spread";

export function speedModeOf(value: { maxPerHour?: number | null; spreadHours?: number | null }): SpeedMode {
  if (value.maxPerHour) return "per_hour";
  if (value.spreadHours) return "spread";
  return "fastest";
}

/** Domains typed one per line or separated by commas. */
export function splitDomains(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);
}

export const LIMIT_TEXT: Record<Limit, string> = {
  daily_limit: "the daily limit",
  speed: "your speed setting",
  quiet_hours: "quiet hours",
  time_zones: "time zones",
  provider_pace: "provider pace",
};

const LEVEL_RANK: Record<CheckLevel, number> = { block: 0, warn: 1, unknown: 2, info: 3, pass: 4 };

export const SECTION_LABEL: Record<CheckSection, string> = {
  recipients: "Recipients",
  message: "Message",
  sender: "Sender",
  schedule: "Schedule",
  delivery: "Delivery",
  tracking: "Tracking",
};

/** Check items grouped by section in the editor's order, most serious first within each. */
export function groupChecks(items: CheckItem[]): { section: CheckSection; items: CheckItem[] }[] {
  const order: CheckSection[] = ["recipients", "message", "sender", "schedule", "delivery", "tracking"];
  return order
    .map((section) => ({ section, items: items.filter((i) => i.section === section).sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]) }))
    .filter((g) => g.items.length > 0);
}

export function countLevels(items: CheckItem[]): Record<CheckLevel, number> {
  const out: Record<CheckLevel, number> = { block: 0, warn: 0, unknown: 0, info: 0, pass: 0 };
  for (const i of items) out[i.level] += 1;
  return out;
}

/** Problems with the sending settings worth showing before saving, by field. */
export function sendingProblems(value: {
  maxPerHour?: number | null;
  spreadHours?: number | null;
  frequencyCapHours?: number;
  localDelivery?: boolean;
  sendAtLocal?: string;
  abTest?: unknown;
  resend?: { enabled: boolean; afterDays?: number };
  trackOpens?: boolean;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (value.maxPerHour !== undefined && value.maxPerHour !== null && (!Number.isInteger(value.maxPerHour) || value.maxPerHour < 1)) out.maxPerHour = "Enter a whole number of messages an hour.";
  if (value.spreadHours !== undefined && value.spreadHours !== null && (!Number.isInteger(value.spreadHours) || value.spreadHours < 1 || value.spreadHours > 168)) {
    out.spreadHours = "Spread over 1 to 168 hours.";
  }
  if (value.frequencyCapHours !== undefined && (!Number.isInteger(value.frequencyCapHours) || value.frequencyCapHours < 0 || value.frequencyCapHours > 2160)) {
    out.frequencyCapHours = "Enter 0 to 2160 hours (90 days).";
  }
  if (value.localDelivery && !LOCAL_RE.test(value.sendAtLocal ?? "")) out.sendAtLocal = "Choose the date and time it should arrive where each person lives.";
  if (value.localDelivery && value.abTest) out.localDelivery = "A subject-line test cannot be combined with delivering in each person's time zone. Turn one of them off.";
  if (value.resend?.enabled && !value.trackOpens) out.resend = 'Turn on "Estimate opens" under Tracking: the resend goes to people with no recorded open.';
  return out;
}
