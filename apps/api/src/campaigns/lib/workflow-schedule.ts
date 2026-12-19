import {
  CAMPAIGN_BOUNCE_LIMIT,
  CAMPAIGN_BOUNCE_MIN_SENT,
  CAMPAIGN_COMPLAINT_LIMIT,
  CAMPAIGN_COMPLAINT_MAX,
  CAMPAIGN_COMPLAINT_MIN_SENT,
  type CampaignHealth,
  percent,
} from './pacing';

/**
 * Timing rules for workflows: delays, the sending window in a chosen time
 * zone, and the automatic pause. Pure functions so they can be tested and
 * read in one place.
 */

export type DelayUnit = 'minutes' | 'hours' | 'days';
export const DELAY_UNITS: readonly DelayUnit[] = ['minutes', 'hours', 'days'];
const UNIT_MINUTES: Record<DelayUnit, number> = { minutes: 1, hours: 60, days: 1440 };
/** The longest wait before a step: a year. */
export const MAX_DELAY_MINUTES = 366 * 1440;

export function delayMinutes(amount: number, unit: DelayUnit): number {
  return Math.max(0, Math.round(amount)) * UNIT_MINUTES[unit];
}

/** The delay as it was entered, e.g. 2880 minutes in days is 2. */
export function delayAmount(minutes: number, unit: string): number {
  const per = UNIT_MINUTES[unit as DelayUnit] ?? 1;
  return Math.round(minutes / per);
}

/** "2 days", "1 hour", "no wait". */
export function describeDelay(minutes: number, unit: string): string {
  if (minutes <= 0) return 'no wait';
  const u = (DELAY_UNITS as readonly string[]).includes(unit) ? (unit as DelayUnit) : 'minutes';
  const amount = delayAmount(minutes, u);
  const one = u.slice(0, -1);
  return `${amount} ${amount === 1 ? one : u}`;
}

/**
 * When messages may go out: between `start` and `end` (minutes after local
 * midnight, start before end) on the given weekdays (0 = Sunday; empty means
 * every day), in `timeZone`.
 */
export interface SendingWindow {
  start: number;
  end: number;
  days: number[];
  timeZone: string;
}

/** The shortest window accepted, so the search below cannot step over it. */
export const MIN_WINDOW_MINUTES = 15;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday (0 = Sunday) and minutes after midnight of an instant, on the clock in `timeZone`. */
export function localClock(date: Date, timeZone: string): { weekday: number; minutes: number } {
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  for (const part of formatter(timeZone).formatToParts(date)) {
    if (part.type === 'weekday') weekday = WEEKDAY[part.value] ?? 0;
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
  }
  return { weekday, minutes: hour * 60 + minute };
}

export function inWindow(date: Date, window: SendingWindow | null): boolean {
  if (!window) return true;
  const { weekday, minutes } = localClock(date, window.timeZone);
  if (window.days.length > 0 && !window.days.includes(weekday)) return false;
  return minutes >= window.start && minutes < window.end;
}

const MINUTE = 60_000;
const STEP = 5 * MINUTE;
const SEARCH = 8 * 24 * 60 * MINUTE;

/**
 * The first moment at or after `date` inside the window. Walks forward in
 * five-minute steps on the real clock and then back to the exact minute, so
 * daylight-saving changes (a missing or repeated hour) need no special case:
 * whatever the local clock shows is what counts.
 */
export function nextWindowOpen(date: Date, window: SendingWindow | null): Date {
  if (!window || inWindow(date, window)) return date;
  const from = date.getTime();
  let t = Math.ceil(from / STEP) * STEP;
  if (t === from) t += STEP;
  for (; t <= from + SEARCH; t += STEP) {
    if (!inWindow(new Date(t), window)) continue;
    let first = t;
    while (first - MINUTE > from && inWindow(new Date(first - MINUTE), window)) first -= MINUTE;
    return new Date(first);
  }
  // No open time within a week: only possible with a window shorter than a step.
  return new Date(from + SEARCH);
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function clockTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** "Monday to Friday, 09:00 to 17:00 (Europe/London)". */
export function describeWindow(window: SendingWindow): string {
  const days = [...new Set(window.days)].sort((a, b) => a - b);
  let dayText: string;
  if (days.length === 0 || days.length === 7) dayText = 'Every day';
  else if (days.join(',') === '1,2,3,4,5') dayText = 'Monday to Friday';
  else if (days.join(',') === '0,6') dayText = 'Saturday and Sunday';
  else dayText = days.map((d) => DAY_NAMES[d]).join(', ');
  return `${dayText}, ${clockTime(window.start)} to ${clockTime(window.end)} (${window.timeZone})`;
}

/** How far back the automatic pause looks. */
export const HEALTH_DAYS = 30;

/**
 * The reason to pause a workflow, or null while it is within safe levels.
 * Same thresholds as campaigns, counted over the workflow's sends in the
 * last HEALTH_DAYS days.
 */
export function workflowPauseReason(h: CampaignHealth): string | null {
  if (h.sent >= CAMPAIGN_BOUNCE_MIN_SENT && h.bounced / h.sent > CAMPAIGN_BOUNCE_LIMIT) {
    return `Paused automatically: ${h.bounced} of the ${h.sent} messages sent in the last ${HEALTH_DAYS} days bounced (${percent(h.bounced / h.sent)}), above the safe level of ${percent(CAMPAIGN_BOUNCE_LIMIT)}. The list probably has old or mistyped addresses; check it before turning the workflow back on.`;
  }
  if (h.complained >= CAMPAIGN_COMPLAINT_MAX || (h.sent >= CAMPAIGN_COMPLAINT_MIN_SENT && h.complained / h.sent > CAMPAIGN_COMPLAINT_LIMIT)) {
    return `Paused automatically: ${h.complained} people reported messages from this workflow as spam (${percent(h.sent ? h.complained / h.sent : 0)} of ${h.sent} sent in the last ${HEALTH_DAYS} days), above the safe level of ${percent(CAMPAIGN_COMPLAINT_LIMIT)}. Make sure everyone on the list asked for this mail before turning it back on.`;
  }
  return null;
}
