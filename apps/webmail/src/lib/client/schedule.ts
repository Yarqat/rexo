/**
 * Times offered for snoozing a message and for sending one later. All in
 * the browser's own time zone; the server receives ISO instants.
 */

export interface TimePreset {
  id: string;
  label: string;
  at: Date;
}

const MORNING = 8;

function at(base: Date, days: number, hour: number, minute = 0): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, hour, minute, 0, 0);
  return d;
}

/** Days from `now` until the next given weekday (0 = Sunday), never 0. */
function daysUntil(now: Date, weekday: number): number {
  const diff = (weekday - now.getDay() + 7) % 7;
  return diff === 0 ? 7 : diff;
}

/**
 * Later today (three hours on, to the hour; only before 6 pm), Tomorrow,
 * This weekend (Saturday morning; next Saturday at weekends) and Next week
 * (Monday morning).
 */
export function snoozePresets(now = new Date()): TimePreset[] {
  const presets: TimePreset[] = [];
  if (now.getHours() < 18) {
    const later = new Date(now.getTime() + 3 * 3_600_000);
    later.setMinutes(later.getMinutes() > 0 ? 60 : 0, 0, 0);
    presets.push({ id: "later", label: "Later today", at: later });
  }
  presets.push({ id: "tomorrow", label: "Tomorrow", at: at(now, 1, MORNING) });
  const saturday = at(now, daysUntil(now, 6), 9);
  const weekend = now.getDay() === 6 || now.getDay() === 0;
  presets.push({ id: "weekend", label: weekend ? "Next weekend" : "This weekend", at: saturday });
  presets.push({ id: "week", label: "Next week", at: at(now, daysUntil(now, 1), MORNING) });
  // Two presets can land on the same moment (on a Friday, "tomorrow" is Saturday): keep the first.
  return presets.filter((p, i) => presets.findIndex((q) => Math.abs(q.at.getTime() - p.at.getTime()) < 3_600_000) === i);
}

/** Tomorrow morning and Monday morning, without repeating the same day. */
export function sendLaterPresets(now = new Date()): TimePreset[] {
  const presets: TimePreset[] = [];
  if (now.getHours() < 12) presets.push({ id: "afternoon", label: "This afternoon", at: at(now, 0, 13) });
  presets.push({ id: "tomorrow", label: "Tomorrow morning", at: at(now, 1, MORNING) });
  const monday = daysUntil(now, 1);
  if (monday > 1) presets.push({ id: "monday", label: "Monday morning", at: at(now, monday, MORNING) });
  return presets;
}

const MINUTE = 60_000;
const YEAR = 365 * 24 * 60 * MINUTE;

/** Why a chosen time cannot be used, or null when it can. The server allows one minute to one year ahead. */
export function scheduleProblem(when: Date, now = new Date(), kind: "send" | "snooze" = "send"): string | null {
  if (Number.isNaN(when.getTime())) return "Choose a date and a time.";
  if (when.getTime() < now.getTime() + MINUTE) return kind === "send" ? "Choose a time at least a minute from now." : "Choose a time in the future.";
  if (when.getTime() > now.getTime() + YEAR) return "Choose a time within the next year.";
  return null;
}

/** "Tomorrow, 08:00", "Sat 9:00", "12 Jan, 08:00": short and unambiguous, for menus and lists. */
export function whenLabel(when: Date | string, now = new Date()): string {
  const d = typeof when === "string" ? new Date(when) : when;
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((at(d, 0, 0).getTime() - at(now, 0, 0).getTime()) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(undefined, { weekday: "short" })}, ${time}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) })}, ${time}`;
}

/** Value for an `<input type="datetime-local">`. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
