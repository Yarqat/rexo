/** Date helpers for the Calendar area. Days are "YYYY-MM-DD" in the browser's own time zone. */

export function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromYmd(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

export function addDays(ymd: string, n: number): string {
  const d = fromYmd(ymd);
  d.setDate(d.getDate() + n);
  return toYmd(d);
}

export function addMonths(ymd: string, n: number): string {
  const d = fromYmd(ymd);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return toYmd(d);
}

/** Monday of the week the day is in. */
export function startOfWeek(ymd: string): string {
  const d = fromYmd(ymd);
  return addDays(ymd, -((d.getDay() + 6) % 7));
}

export function startOfMonth(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

export function today(): string {
  return toYmd(new Date());
}

/** "HH:mm" of an instant in the browser's zone. */
export function timeOf(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function timeZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    return list.includes("UTC") ? list : ["UTC", ...list];
  } catch {
    return ["UTC"];
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
export function fmt(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, options);
    fmtCache.set(key, f);
  }
  return f;
}

export function formatDay(ymd: string, options: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long", year: "numeric" }): string {
  return fmt(options).format(fromYmd(ymd));
}

export function formatTime(iso: string): string {
  return fmt({ hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

/** Minutes since local midnight of `day` for an instant (may be negative or beyond 1440). */
export function minutesInto(day: string, iso: string): number {
  return (new Date(iso).getTime() - fromYmd(day).getTime()) / 60_000;
}
