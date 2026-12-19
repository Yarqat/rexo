import { durationMinutes, type WaitConfig } from './workflow-graph';

/**
 * Clock arithmetic for workflows in the workflow's time zone: waits until a
 * weekday and time or until a date held in a field, and the day a date
 * trigger looks for. Pure; daylight-saving changes are handled by asking
 * Intl what the local clock shows.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function localParts(date: Date, timeZone: string): LocalParts {
  const out: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return { year: out.year ?? 1970, month: out.month ?? 1, day: out.day ?? 1, hour: (out.hour ?? 0) % 24, minute: out.minute ?? 0, second: out.second ?? 0 };
}

/** "YYYY-MM-DD" of an instant on the local calendar. */
export function localDay(date: Date, timeZone: string): string {
  const p = localParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Minutes after local midnight. */
export function localMinutes(date: Date, timeZone: string): number {
  const p = localParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

export function clockMinutes(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Adds days to a "YYYY-MM-DD" date. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The instant the local clock in `timeZone` shows `minutes` after midnight
 * on `day`. A time skipped when clocks go forward is read with the offset
 * from before the change (01:30 becomes 02:30), as calendars usually do; in
 * the repeated hour it is one of the two.
 */
export function zonedInstant(day: string, minutes: number, timeZone: string): Date {
  const [y, mo, d] = day.split('-').map(Number);
  const wanted = Date.UTC(y ?? 1970, (mo ?? 1) - 1, d ?? 1, Math.floor(minutes / 60), minutes % 60);
  const guesses: number[] = [];
  let guess = wanted;
  for (let i = 0; i < 3; i += 1) {
    const p = localParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const diff = shown - wanted;
    if (diff === 0) return new Date(guess);
    guesses.push(guess);
    guess -= diff;
  }
  return new Date(Math.max(...guesses, guess));
}

/** A date in a field: "YYYY-MM-DD" (time after it ignored), or null. */
export function fieldDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : null;
}

/**
 * When a wait that started at `arrivedAt` is over, for the kinds that only
 * depend on the clock (activity waits are decided by the engine). Null
 * means "no date to wait for": the person goes straight on.
 */
export function waitUntil(config: WaitConfig, arrivedAt: Date, timeZone: string, fields: Record<string, unknown> = {}): Date | null {
  switch (config.kind) {
    case 'duration':
      return new Date(arrivedAt.getTime() + durationMinutes(config) * 60_000);
    case 'weekday': {
      const at = clockMinutes(config.time);
      const start = localDay(arrivedAt, timeZone);
      for (let i = 0; i <= 8; i += 1) {
        const day = addDays(start, i);
        const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
        if (config.days.length > 0 && !config.days.includes(weekday)) continue;
        const instant = zonedInstant(day, at, timeZone);
        if (instant.getTime() >= arrivedAt.getTime()) return instant;
      }
      return null;
    }
    case 'date': {
      const day = fieldDate(fields[config.field]);
      if (!day) return null;
      return zonedInstant(addDays(day, config.offsetDays), clockMinutes(config.time), timeZone);
    }
    case 'activity':
      return new Date(arrivedAt.getTime() + config.maxDays * 86_400_000);
  }
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * For a date trigger running on local day `today`: the date a person's
 * field must hold. `offsetDays` -3 means three days before the date, so
 * the date is three days after today.
 */
export function dateTriggerTarget(today: string, offsetDays: number): { full: string; monthDay: string; alsoLeapDay: boolean } {
  const full = addDays(today, -offsetDays);
  const monthDay = full.slice(5);
  // Someone born on 29 February is celebrated on 28 February in other years.
  const alsoLeapDay = monthDay === '02-28' && !isLeap(Number(full.slice(0, 4)));
  return { full, monthDay, alsoLeapDay };
}
