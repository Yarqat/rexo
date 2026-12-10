/** Display helpers. Pure, so they can be tested without a browser. */

function trim(value: number): string {
  return value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
}

/** Megabytes as people say them: 512 MB, 1.5 GB, 2 TB. */
export function formatMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb < 1) return "Under 1 MB";
  if (mb < 1024) return `${trim(mb)} MB`;
  if (mb < 1024 * 1024) return `${trim(mb / 1024)} GB`;
  return `${trim(mb / (1024 * 1024))} TB`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "Unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${trim(bytes / 1024)} KB`;
  return formatMb(bytes / (1024 * 1024));
}

/** A quota of 0 means the mailbox has no limit (contract section 5). */
export function formatQuota(quotaMb: number): string {
  return quotaMb > 0 ? formatMb(quotaMb) : "No limit";
}

/** What to show while the server has not yet measured how much space is in use. */
export const NOT_MEASURED = "Not measured yet";

/** Used space; null means the server has not measured it yet, which is not the same as empty. */
export function formatUsedMb(usedMb: number | null): string {
  return usedMb === null ? NOT_MEASURED : formatMb(usedMb);
}

/** "measured 4 minutes ago", or an empty string when there are no figures at all. */
export function measuredLabel(usageUpdatedAt: string | null, now: Date = new Date()): string {
  if (!usageUpdatedAt) return "";
  const when = relativeTime(usageUpdatedAt, now);
  return when === "Unknown" ? "" : `measured ${when}`;
}

/** Share of the quota in use, 0 to 100, or null when there is no limit or usage is not known. */
export function quotaPercent(usedMb: number | null, quotaMb: number): number | null {
  if (usedMb === null || !(quotaMb > 0)) return null;
  return Math.min(100, Math.max(0, Math.round((usedMb / quotaMb) * 100)));
}

export type QuotaLevel = "ok" | "high" | "full";

export function quotaLevel(percent: number | null): QuotaLevel {
  if (percent === null || percent < 80) return "ok";
  return percent >= 95 ? "full" : "high";
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat("en").format(value);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string | null | undefined): string {
  const date = parse(value);
  if (!date) return "Unknown";
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

export function formatDateTime(value: string | null | undefined): string {
  const date = parse(value);
  if (!date) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** "just now", "5 minutes ago", "3 days ago"; falls back to a date after a month. */
export function relativeTime(value: string | null | undefined, now: Date = new Date()): string {
  const date = parse(value);
  if (!date) return "Unknown";
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 0) return formatDateTime(value);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days <= 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return formatDate(value);
}

/** Turns a date field's value (YYYY-MM-DD, local) into the instant that day starts or ends. */
export function dayBoundary(day: string, edge: "start" | "end"): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(`${day}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
