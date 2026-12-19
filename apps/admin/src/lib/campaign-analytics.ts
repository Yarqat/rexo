/**
 * Campaign reports in the panel: plain names for what the API reports,
 * chart scales, sorting and the like. Pure, so it is tested without a
 * browser.
 */

import type { ActivityFilter, CampaignActivityOp, CampaignRow, MachineReason, ProfileEventType, ActivityState, Share } from "@/lib/api/analytics-types";

export type ChipTone = "neutral" | "brand" | "pass" | "warn" | "violet" | "mint" | "sky" | "pink";

export const CLIENT_NAME: Record<string, string> = {
  apple_mail: "Apple Mail",
  gmail: "Gmail",
  outlook: "Outlook",
  yahoo: "Yahoo Mail",
  thunderbird: "Thunderbird",
  samsung: "Samsung Email",
  browser: "Web browser",
  other: "Other apps",
  unknown: "Not known",
};

export const OS_NAME: Record<string, string> = {
  ios: "iPhone and iPad",
  android: "Android",
  macos: "Mac",
  windows: "Windows",
  linux: "Linux",
  chromeos: "ChromeOS",
  other: "Other systems",
  unknown: "Not known",
};

export const REPORT_PROVIDER_NAME: Record<string, string> = {
  gmail: "Gmail",
  outlook: "Outlook and Hotmail",
  yahoo: "Yahoo and AOL",
  icloud: "Apple iCloud",
  other: "Other providers",
};

export const REASON_LABEL: Record<MachineReason, string> = {
  apple_privacy: "Apple Mail Privacy Protection",
  image_proxy: "Image proxy right after delivery",
  scanner: "Security scanners and link checkers",
  too_soon: "Within seconds of sending",
  burst: "Many links at once",
};

export const STATE_INFO: Record<ActivityState, { label: string; tone: ChipTone }> = {
  queued: { label: "Not sent yet", tone: "neutral" },
  held: { label: "Held for the subject test", tone: "sky" },
  sending: { label: "Sending", tone: "sky" },
  skipped: { label: "Left out", tone: "neutral" },
  failed: { label: "Failed", tone: "warn" },
  sent: { label: "Sent", tone: "neutral" },
  delivered: { label: "Delivered", tone: "pass" },
  deferred: { label: "Delayed", tone: "sky" },
  opened: { label: "Opened", tone: "brand" },
  clicked: { label: "Clicked", tone: "violet" },
  bounced_soft: { label: "Bounced (temporary)", tone: "warn" },
  bounced_hard: { label: "Bounced (address does not exist)", tone: "warn" },
  unsubscribed: { label: "Unsubscribed", tone: "neutral" },
  complained: { label: "Spam report", tone: "pink" },
};

export const ACTIVITY_FILTERS: { value: "" | ActivityFilter; label: string }[] = [
  { value: "", label: "Everyone" },
  { value: "opened", label: "Opened" },
  { value: "not_opened", label: "Didn't open" },
  { value: "clicked", label: "Clicked" },
  { value: "not_clicked", label: "Didn't click" },
  { value: "web_viewed", label: "Viewed in browser" },
  { value: "bounced", label: "Bounced" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "complained", label: "Spam report" },
  { value: "failed", label: "Failed" },
  { value: "delivered", label: "Delivered" },
  { value: "deferred", label: "Delayed" },
  { value: "queued", label: "Not sent yet" },
  { value: "held", label: "Held for the subject test" },
  { value: "skipped", label: "Left out" },
];

/** Which report filters can become a segment, and as what. */
export const SEGMENT_FROM_FILTER: Partial<Record<ActivityFilter, CampaignActivityOp>> = {
  opened: "opened",
  not_opened: "not_opened",
  clicked: "clicked",
  not_clicked: "not_clicked",
  bounced: "bounced",
  sent: "sent",
};

export const ACTIVITY_OP_LABEL: Record<CampaignActivityOp, string> = {
  sent: "was sent",
  opened: "opened",
  not_opened: "didn't open",
  clicked: "clicked",
  not_clicked: "didn't click",
  bounced: "bounced",
};

export function segmentNameFor(campaignName: string, op: CampaignActivityOp): string {
  return `${campaignName}: ${ACTIVITY_OP_LABEL[op]}`.slice(0, 100);
}

export const EVENT_LABEL: Record<ProfileEventType, string> = {
  sent: "Sent",
  delivered: "Delivered",
  deferred: "Delayed",
  opened: "Opened",
  clicked: "Clicked",
  web_view: "Viewed in browser",
  bounced: "Bounced",
  unsubscribed: "Unsubscribed",
  complained: "Spam report",
  failed: "Failed",
};

export const EVENT_TONE: Record<ProfileEventType, ChipTone> = {
  sent: "neutral",
  delivered: "pass",
  deferred: "sky",
  opened: "brand",
  clicked: "violet",
  web_view: "mint",
  bounced: "warn",
  unsubscribed: "neutral",
  complained: "pink",
  failed: "warn",
};

/** "12%", "0.4%", or a dash when there is nothing to divide by. */
export function percent(part: number, whole: number): string {
  if (!whole) return "–";
  const value = (part / whole) * 100;
  return `${value > 0 && value < 1 ? value.toFixed(1) : Math.round(value)}%`;
}

/** A round top for a chart's scale (1, 2, 5, 10, 20, 50...) and its gridlines. */
export function niceScale(max: number, steps = 4): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: steps, ticks: Array.from({ length: steps + 1 }, (_v, i) => i) };
  const raw = max / steps;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? 10 * magnitude;
  const whole = Math.max(1, Math.ceil(step));
  const top = whole * steps >= max ? whole * steps : whole * (steps + 1);
  const count = Math.round(top / whole);
  return { top, ticks: Array.from({ length: count + 1 }, (_v, i) => i * whole) };
}

/** Every nth index to label on an axis so that at most `max` labels show. */
export function labelEvery(count: number, max = 8): number {
  return Math.max(1, Math.ceil(count / max));
}

/** Hour by hour for a campaign that started less than two days ago, day by day after that. */
export function defaultGranularity(startedAt: string | null, now = new Date()): "hourly" | "daily" {
  if (!startedAt) return "hourly";
  return now.getTime() - new Date(startedAt).getTime() < 48 * 3_600_000 ? "hourly" : "daily";
}

/** Shares with their percentage of the whole, largest first; tiny ones are kept. */
export function withShares(shares: Share[], names: Record<string, string>): { key: string; label: string; people: number; share: number }[] {
  const total = shares.reduce((n, s) => n + s.people, 0);
  return [...shares]
    .sort((a, b) => b.people - a.people || a.key.localeCompare(b.key))
    .map((s) => ({ key: s.key, label: names[s.key] ?? s.key, people: s.people, share: total ? Math.round((s.people / total) * 100) : 0 }));
}

export type CampaignSort = "startedAt" | "name" | "sent" | "openRate" | "clickRate" | "unsubscribed" | "bounced" | "complained";

function rateOf(part: number, whole: number, tracked: boolean): number {
  return tracked && whole > 0 ? part / whole : -1;
}

/** Sorts the overview's campaign table; campaigns that did not track a rate go last. */
export function sortCampaigns(rows: CampaignRow[], key: CampaignSort, direction: "asc" | "desc"): CampaignRow[] {
  const value = (r: CampaignRow): number | string => {
    switch (key) {
      case "name":
        return r.name.toLowerCase();
      case "startedAt":
        return r.startedAt ? new Date(r.startedAt).getTime() : 0;
      case "openRate":
        return rateOf(r.opened, r.sent, r.trackOpens);
      case "clickRate":
        return rateOf(r.clicked, r.sent, r.trackClicks);
      default:
        return r[key];
    }
  };
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (typeof va === "number" && typeof vb === "number" && (va < 0 || vb < 0) && va !== vb) return va < 0 ? 1 : -1;
    if (va < vb) return -sign;
    if (va > vb) return sign;
    return a.name.localeCompare(b.name);
  });
}

/** "14:00" for hourly points and "18 Dec" for daily ones; dates from the API are UTC. */
export function pointLabel(at: string, granularity: "hourly" | "daily"): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  if (granularity === "hourly") return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}
