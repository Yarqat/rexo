/** Shapes that cross the wire for the Calendar and Contacts areas (`/mailapi/workspace/*`). */

export interface CalendarInfo {
  /** The calendar's folder name on the calendar server, e.g. "calendar". */
  id: string;
  name: string;
  /** "#rrggbb" */
  color: string;
}

export type Weekday = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";
export const WEEKDAYS: readonly Weekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface Recurrence {
  freq: Frequency;
  /** Every N days, weeks, months or years. */
  interval: number;
  /**
   * WEEKLY: the weekdays ("MO", "WE"). MONTHLY: empty for "on the same day of
   * the month", or one entry such as "2TU" (second Tuesday) or "-1FR" (last Friday).
   */
  byDay: string[];
  /** Stop after this many times, or null. */
  count: number | null;
  /** Last day on which it may happen (YYYY-MM-DD), or null. */
  until: string | null;
  /**
   * True when the rule uses parts this app cannot edit (written by another
   * app). It is kept as it is unless the person replaces it.
   */
  custom: boolean;
}

export type PartStat = "NEEDS-ACTION" | "ACCEPTED" | "TENTATIVE" | "DECLINED" | "DELEGATED";
export type InvitationResponse = "ACCEPTED" | "TENTATIVE" | "DECLINED";

export interface Person {
  email: string;
  name: string;
}

export interface Attendee extends Person {
  partstat: PartStat;
}

/** One time an event happens, for the month, week and day views. */
export interface EventOccurrence {
  calendarId: string;
  /** File name of the event on the calendar server, e.g. "4f1c….ics". */
  name: string;
  uid: string;
  summary: string;
  location: string;
  allDay: boolean;
  /** All-day: first day, YYYY-MM-DD. Otherwise an ISO instant (UTC). */
  start: string;
  /** All-day: last day (inclusive), YYYY-MM-DD. Otherwise an ISO instant (UTC). */
  end: string;
  recurring: boolean;
  /** "CANCELLED", "TENTATIVE" or "CONFIRMED" (or empty). */
  status: string;
  /** The signed-in person's answer, when they were invited by someone else. */
  myResponse: PartStat | null;
}

/** An event as the editor sees it. Times are wall-clock times in `timeZone`. */
export interface EventDetail {
  calendarId: string;
  name: string;
  etag: string;
  uid: string;
  summary: string;
  location: string;
  description: string;
  allDay: boolean;
  /** All-day: YYYY-MM-DD. Otherwise YYYY-MM-DDTHH:mm in `timeZone`. */
  start: string;
  /** All-day: last day (inclusive). Otherwise YYYY-MM-DDTHH:mm in `timeZone`. */
  end: string;
  timeZone: string;
  recurrence: Recurrence | null;
  /** Minutes before the start at which to alert. */
  reminders: number[];
  organizer: Person | null;
  attendees: Attendee[];
  /** False when someone else organised it: guests and times then belong to them. */
  isOrganizer: boolean;
}

export interface EventInput {
  calendarId: string;
  summary: string;
  location: string;
  description: string;
  allDay: boolean;
  start: string;
  end: string;
  timeZone: string;
  recurrence: Recurrence | null;
  reminders: number[];
  attendees: Person[];
  /** Email guests about this change. */
  notify: boolean;
}

export interface InvitationView {
  method: string;
  uid: string;
  summary: string;
  location: string;
  description: string;
  allDay: boolean;
  /** All-day: YYYY-MM-DD. Otherwise an ISO instant (UTC). */
  start: string;
  end: string;
  recurrence: Recurrence | null;
  organizer: Person | null;
  attendees: Attendee[];
  /** For a reply: who answered and how. */
  replyFrom: Attendee | null;
  /** The answer already given, from the calendar (or null). */
  myResponse: PartStat | null;
  /** The event is in one of the person's calendars. */
  inCalendar: boolean;
  /** The calendar already holds a newer version than this message. */
  outdated: boolean;
  /** The person wrote this invitation themselves. */
  fromMe: boolean;
}

export type EmailType = "home" | "work" | "other";
export type PhoneType = "cell" | "home" | "work" | "other";

export interface PostalAddress {
  street: string;
  city: string;
  region: string;
  postcode: string;
  country: string;
}

export interface ContactInput {
  fullName: string;
  firstName: string;
  lastName: string;
  emails: Array<{ type: EmailType; value: string }>;
  phones: Array<{ type: PhoneType; value: string }>;
  organization: string;
  title: string;
  address: PostalAddress;
  /** YYYY-MM-DD, or "--MM-DD" without a year, or empty. */
  birthday: string;
  notes: string;
  groups: string[];
}

export interface Contact extends ContactInput {
  /** File name on the calendar server, e.g. "1b2c….vcf". */
  name: string;
  etag: string;
  uid: string;
}

export interface ImportResult {
  imported: number;
  skipped: number;
}

const DAY_NAMES: Record<Weekday, string> = {
  MO: "Monday",
  TU: "Tuesday",
  WE: "Wednesday",
  TH: "Thursday",
  FR: "Friday",
  SA: "Saturday",
  SU: "Sunday",
};
const ORDINALS: Record<string, string> = { "1": "first", "2": "second", "3": "third", "4": "fourth", "5": "fifth", "-1": "last" };
const UNITS: Record<Frequency, [string, string]> = { DAILY: ["day", "days"], WEEKLY: ["week", "weeks"], MONTHLY: ["month", "months"], YEARLY: ["year", "years"] };

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Splits "2TU" into ["2", "TU"]; a plain "TU" has an empty ordinal. */
export function splitByDay(value: string): [string, Weekday] | null {
  const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(value.toUpperCase());
  return m ? [(m[1] ?? "").replace(/^\+/, ""), m[2] as Weekday] : null;
}

/** "Every 2 weeks on Monday and Thursday, 10 times" */
export function describeRecurrence(r: Recurrence, formatDate: (ymd: string) => string = (d) => d): string {
  if (r.custom) return "Repeats (set up in another app)";
  const [one, many] = UNITS[r.freq];
  let text = r.interval > 1 ? `Every ${r.interval} ${many}` : `Every ${one}`;
  if (r.interval === 1 && r.freq === "DAILY") text = "Every day";
  if (r.freq === "WEEKLY" && r.byDay.length > 0) {
    const days = r.byDay.map((d) => splitByDay(d)?.[1]).filter((d): d is Weekday => !!d);
    text += ` on ${listJoin(WEEKDAYS.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]))}`;
  }
  if (r.freq === "MONTHLY" && r.byDay.length === 1) {
    const parts = splitByDay(r.byDay[0]!);
    if (parts && ORDINALS[parts[0]]) text += ` on the ${ORDINALS[parts[0]]} ${DAY_NAMES[parts[1]]}`;
  }
  if (r.count) text += r.count === 1 ? ", once" : `, ${r.count} times`;
  else if (r.until) text += `, until ${formatDate(r.until)}`;
  return text;
}

export const DEFAULT_CALENDAR_COLORS = ["#2f5bea", "#0f9d74", "#d9480f", "#ae3ec9", "#e8a400", "#0c8599", "#e03170", "#5c6370"];
