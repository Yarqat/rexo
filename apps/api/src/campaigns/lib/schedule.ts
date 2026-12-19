/**
 * Time zones, quiet hours and the estimated finish of a campaign. Pure
 * functions on top of the runtime's time zone data (Intl), so the rules
 * can be tested with any clock.
 *
 * Wall-clock times are written "YYYY-MM-DDTHH:mm". A time that does not
 * exist (the hour skipped when clocks go forward) is read with the offset
 * before the change, and a time that happens twice (clocks go back) as the
 * later one: the same as PostgreSQL's AT TIME ZONE, which places each
 * person's message when delivering in their own time zone.
 */

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const ZONE_RE = /^(UTC|[A-Za-z][A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2})$/;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The zone furthest ahead (UTC+14) and furthest behind (UTC-12): a time in "each person's zone" falls between them. */
export const EARLIEST_ZONE = 'Etc/GMT-14';
export const LATEST_ZONE = 'Etc/GMT+12';

/**
 * An IANA zone name such as Europe/Berlin, or UTC. Offsets ("+02:00") and
 * abbreviations ("EST") are refused: their meaning differs between systems.
 */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64 || !ZONE_RE.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isLocalDateTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = LOCAL_RE.exec(value);
  if (!m) return false;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d && h < 24 && mi < 60;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsIn(date: Date, zone: string): { y: number; mo: number; d: number; h: number; mi: number } {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    formatters.set(zone, f);
  }
  const get = (type: string): number => Number(f.formatToParts(date).find((p) => p.type === type)?.value ?? 0);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute') };
}

/** Milliseconds the zone is ahead of UTC at that moment (whole minutes). */
export function zoneOffset(date: Date, zone: string): number {
  const p = partsIn(date, zone);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  return asUtc - Math.floor(date.getTime() / MINUTE) * MINUTE;
}

/** The moment a wall-clock time happens in a zone. */
export function zonedToUtc(local: string, zone: string): Date {
  const m = LOCAL_RE.exec(local);
  if (!m) throw new Error(`"${local}" is not a date and time.`);
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const first = zoneOffset(new Date(wall), zone);
  let at = wall - first;
  const second = zoneOffset(new Date(at), zone);
  if (second !== first) at = wall - second;
  return new Date(at);
}

/** The wall-clock time of a moment in a zone, as YYYY-MM-DDTHH:mm. */
export function utcToLocal(date: Date, zone: string): string {
  const p = partsIn(date, zone);
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** "18 December 2026 at 09:00 (Europe/Berlin)" */
export function describeLocal(date: Date, zone: string): string {
  const text = new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${text.replace(',', ' at')} (${zone})`;
}

function addLocalDays(local: string, days: number): string {
  const m = LOCAL_RE.exec(local);
  if (!m) return local;
  const [y, mo, d] = m.slice(1, 4).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d) + days * DAY);
  return `${date.toISOString().slice(0, 10)}${local.slice(10)}`;
}

/** "HH:mm" for minutes after midnight. */
export function clock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export interface QuietHours {
  zone: string;
  /** Minutes after midnight the quiet time starts (e.g. 21:00 = 1260) and ends (08:00 = 480). */
  start: number;
  end: number;
}

/** Whether a wall-clock minute of the day is inside the quiet time. */
export function inQuietMinutes(minuteOfDay: number, q: Pick<QuietHours, 'start' | 'end'>): boolean {
  if (q.start === q.end) return false;
  return q.start < q.end ? minuteOfDay >= q.start && minuteOfDay < q.end : minuteOfDay >= q.start || minuteOfDay < q.end;
}

/** When the quiet time that `now` falls in ends, or null when it is not quiet. */
export function quietUntil(now: Date, q: QuietHours): Date | null {
  const local = utcToLocal(now, q.zone);
  const minute = Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
  if (!inQuietMinutes(minute, q)) return null;
  // Ends today, unless the quiet time runs past midnight and has only just started.
  const endsTomorrow = q.start > q.end && minute >= q.start;
  const endLocal = `${addLocalDays(local, endsTomorrow ? 1 : 0).slice(0, 11)}${clock(q.end)}`;
  const end = zonedToUtc(endLocal, q.zone);
  // A clock change inside the quiet time can only move the end later, never before now.
  return end.getTime() > now.getTime() ? end : new Date(now.getTime() + MINUTE);
}

/**
 * When delivering in each person's time zone: the moment one person's
 * message goes. The chosen wall-clock time in their zone; when that falls
 * inside the organisation's quiet hours there (read on their own clock,
 * after any clock change that day), the end of those quiet hours in their
 * zone instead, the next morning for quiet hours that run past midnight.
 */
export function personalSendAt(local: string, zone: string, quiet: Pick<QuietHours, 'start' | 'end'> | null): Date {
  const at = zonedToUtc(local, zone);
  if (!quiet) return at;
  return quietUntil(at, { zone, start: quiet.start, end: quiet.end }) ?? at;
}

/** When delivering in each person's time zone: the first and last moment someone somewhere reaches the chosen time. */
export function localDeliveryWindow(local: string, quiet: Pick<QuietHours, 'start' | 'end'> | null = null): { first: Date; last: Date } {
  return { first: personalSendAt(local, EARLIEST_ZONE, quiet), last: personalSendAt(local, LATEST_ZONE, quiet) };
}

// --- estimated finish -------------------------------------------------------------

export type Limit = 'daily_limit' | 'speed' | 'quiet_hours' | 'time_zones' | 'provider_pace';

export interface EstimateInput {
  start: Date;
  /** How many messages become due when; together the recipients. */
  due: Array<{ at: Date; count: number }>;
  /** The domain's limit for the UTC day `index` days after the start's (0 = that day). */
  dailyCap: (index: number) => number;
  /** Already used of the start day's limit. */
  usedToday: number;
  /** This campaign's own speed limit, if any. */
  perHour: number | null;
  /** The most the provider pacing allows in an hour. */
  paceHour: number;
  quiet: QuietHours | null;
  /** Give up after this many days. */
  maxDays?: number;
}

export interface Estimate {
  /** null: not within maxDays. */
  finishAt: Date | null;
  /** What held sending back, most important first. */
  limits: Limit[];
}

function utcDayIndex(start: Date, at: Date): number {
  const d0 = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  return Math.floor((at.getTime() - d0) / DAY);
}

/**
 * Walks forward an hour at a time: each hour sends what is due, up to the
 * speed limit, the provider pace and what is left of the day's limit, and
 * nothing during quiet hours. Assumes nothing else uses the domain's limit
 * and that a warm-up keeps moving on (it can hold after a slow day).
 */
export function estimateFinish(input: EstimateInput): Estimate {
  const total = input.due.reduce((n, d) => n + d.count, 0);
  const limits = new Set<Limit>();
  if (total === 0) return { finishAt: input.start, limits: [] };
  const due = [...input.due].sort((a, b) => a.at.getTime() - b.at.getTime());
  const maxHours = (input.maxDays ?? 60) * 24;
  let sent = 0;
  let day = 0;
  let leftToday = Math.max(0, input.dailyCap(0) - input.usedToday);
  let t = input.start.getTime();
  for (let step = 0; step < maxHours; step += 1) {
    const hourEnd = t + HOUR;
    const d = utcDayIndex(input.start, new Date(t));
    if (d !== day) {
      day = d;
      leftToday = input.dailyCap(d);
    }
    // Only up to the end of the UTC day: the limit starts again after midnight.
    const dayEnd = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate() + 1);
    const end = Math.min(hourEnd, dayEnd);
    const span = (end - t) / HOUR;
    const quiet = input.quiet ? quietUntil(new Date(t), input.quiet) : null;
    if (quiet) {
      if (sent < total) limits.add('quiet_hours');
      t = Math.max(Math.min(quiet.getTime(), dayEnd), t + MINUTE);
      continue;
    }
    const dueNow = due.filter((x) => x.at.getTime() < end).reduce((n, x) => n + x.count, 0);
    const waiting = dueNow - sent;
    if (waiting <= 0) {
      limits.add('time_zones');
      const next = due.find((x) => x.at.getTime() >= end);
      t = next ? Math.max(next.at.getTime(), end) : end;
      continue;
    }
    const bySpeed = input.perHour !== null ? input.perHour * span : Infinity;
    const byPace = input.paceHour * span;
    const capacity = Math.max(0, Math.min(bySpeed, byPace, leftToday));
    const sendNow = Math.min(waiting, Math.floor(capacity));
    if (sendNow < waiting) {
      if (capacity === leftToday) limits.add('daily_limit');
      else if (capacity === bySpeed) limits.add('speed');
      else limits.add('provider_pace');
    }
    if (sendNow > 0 && sent + sendNow >= total) {
      const fraction = capacity > 0 ? (total - sent) / capacity : 1;
      return { finishAt: new Date(t + Math.ceil(fraction * (end - t))), limits: order(limits) };
    }
    sent += sendNow;
    leftToday -= sendNow;
    t = end;
  }
  return { finishAt: null, limits: order(limits) };
}

const LIMIT_ORDER: Limit[] = ['daily_limit', 'speed', 'quiet_hours', 'time_zones', 'provider_pace'];

/** Limits in order of importance. */
export function order(limits: Set<Limit>): Limit[] {
  return LIMIT_ORDER.filter((l) => limits.has(l));
}

export const LIMIT_LABEL: Record<Limit, string> = {
  daily_limit: "the sending domain's daily limit",
  speed: "this campaign's speed setting",
  quiet_hours: 'quiet hours',
  time_zones: "delivery in each person's time zone",
  provider_pace: 'the pace mail providers accept',
};
