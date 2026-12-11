import ICAL from "ical.js";
import { tzlib_get_ical_block, tzlib_get_offset, tzlib_get_timezones } from "timezones-ical-library";
import type { Attendee, EventDetail, EventInput, EventOccurrence, Frequency, PartStat, Person, Recurrence } from "@/lib/shared/workspace";
import { splitByDay, WEEKDAYS } from "@/lib/shared/workspace";
import { HttpError } from "../errors";

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;
type Time = InstanceType<typeof ICAL.Time>;
type Timezone = InstanceType<typeof ICAL.Timezone>;

export const PRODID = "-//Rexo.email//Webmail//EN";
const MAX_ITERATIONS = 50_000;
const MAX_OCCURRENCES = 2_000;

/** Thrown for calendar data that cannot be read. */
export class IcalError extends Error {}

/* --------------------------------- Parsing -------------------------------- */

/** Parses an iCalendar document and returns its VCALENDAR. Never returns anything else. */
export function parseCalendar(text: string): Component {
  let root: Component;
  try {
    root = new ICAL.Component(ICAL.parse(text.replace(/^﻿/, "")) as unknown[]);
  } catch {
    throw new IcalError("This calendar data could not be read.");
  }
  if (root.name !== "vcalendar") throw new IcalError("This is not calendar data.");
  return root;
}

/** The main VEVENT (the one without RECURRENCE-ID), or the first one. */
export function masterEvent(cal: Component): Component | null {
  const events = cal.getAllSubcomponents("vevent");
  return events.find((e) => !e.hasProperty("recurrence-id")) ?? events[0] ?? null;
}

export function text(component: Component, name: string): string {
  const value = component.getFirstPropertyValue(name);
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function emailOf(prop: Property | null): string {
  const value = prop?.getFirstValue();
  if (typeof value !== "string") return "";
  return value.replace(/^mailto:/i, "").trim().toLowerCase();
}

export function personOf(prop: Property | null): Person | null {
  const email = emailOf(prop);
  if (!email) return null;
  const cn = prop?.getParameter("cn");
  return { email, name: typeof cn === "string" ? cn : "" };
}

const PARTSTATS: PartStat[] = ["NEEDS-ACTION", "ACCEPTED", "TENTATIVE", "DECLINED", "DELEGATED"];

export function attendeesOf(event: Component): Attendee[] {
  return event
    .getAllProperties("attendee")
    .map((prop) => {
      const person = personOf(prop);
      if (!person) return null;
      const raw = String(prop.getParameter("partstat") ?? "NEEDS-ACTION").toUpperCase() as PartStat;
      return { ...person, partstat: PARTSTATS.includes(raw) ? raw : "NEEDS-ACTION" };
    })
    .filter((a): a is Attendee => a !== null);
}

/* -------------------------------- Time zones ------------------------------- */

let knownZones: Set<string> | null = null;

/** True for a time zone name this server has rules for, such as "Europe/Berlin". */
export function isKnownTimeZone(name: string): boolean {
  if (!knownZones) {
    const list = tzlib_get_timezones();
    knownZones = new Set(Array.isArray(list) ? list : (JSON.parse(list) as string[]));
  }
  return name === "UTC" || (knownZones.has(name) && name.includes("/"));
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

export function ymd(t: { year: number; month: number; day: number }): string {
  return `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Offset from UTC in minutes for a wall-clock time in an IANA zone. */
function ianaOffsetMinutes(zone: string, date: string, hhmm: string): number {
  if (zone === "UTC") return 0;
  const raw = tzlib_get_offset(zone, date, hhmm);
  const m = /^([+-])(\d{2})(\d{2})$/.exec(raw);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** Converts a wall-clock time in an IANA zone to an instant. */
export function wallToInstant(date: string, hhmm: string, zone: string): Date {
  const asUtc = Date.parse(`${date}T${hhmm}:00Z`);
  // Clocks change by at most a few hours, so the offset found for the
  // estimated instant is checked once more for times near a change.
  let offset = ianaOffsetMinutes(zone, date, hhmm);
  const guess = new Date(asUtc - offset * 60_000);
  const again = ianaOffsetMinutes(zone, guess.toISOString().slice(0, 10), guess.toISOString().slice(11, 16));
  if (again !== offset && zone !== "UTC") offset = ianaOffsetMinutes(zone, date, hhmm);
  return new Date(asUtc - offset * 60_000);
}

/** The wall-clock date and time of an instant in an IANA zone. */
export function instantToWall(instant: Date, zone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

type Zone = { kind: "utc" } | { kind: "iana"; name: string } | { kind: "vtimezone"; zone: Timezone };

/**
 * Decides which clock a date-time property is written in: UTC, a zone this
 * server knows by name, a zone defined in the same document (common for
 * invitations from some desktop apps, which use their own zone names), or
 * none at all ("floating"), which is read in the person's own zone.
 */
function zoneOf(prop: Property | null, cal: Component, fallbackZone: string): Zone {
  const value = prop?.getFirstValue() as Time | undefined;
  if (value && value.zone === ICAL.Timezone.utcTimezone) return { kind: "utc" };
  const raw = prop?.getParameter("tzid");
  const tzid = typeof raw === "string" ? raw.replace(/^\/(mozilla\.org\/[^/]+\/)?/, "") : "";
  if (tzid) {
    if (isKnownTimeZone(tzid)) return { kind: "iana", name: tzid };
    const vtz = cal.getAllSubcomponents("vtimezone").find((c) => text(c, "tzid") === raw);
    if (vtz) {
      try {
        return { kind: "vtimezone", zone: new ICAL.Timezone(vtz) };
      } catch {
        // A broken definition: fall back to the person's zone below.
      }
    }
  }
  return { kind: "iana", name: fallbackZone };
}

function hhmm(t: Time): string {
  return `${pad(t.hour)}:${pad(t.minute)}`;
}

function toInstant(t: Time, zone: Zone): Date {
  const date = ymd(t);
  if (zone.kind === "utc") return new Date(`${date}T${hhmm(t)}:${pad(t.second)}Z`);
  if (zone.kind === "iana") return new Date(wallToInstant(date, hhmm(t), zone.name).getTime() + t.second * 1000);
  const wall = ICAL.Time.fromData({ year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second });
  return new Date(Date.parse(`${date}T${hhmm(t)}:${pad(t.second)}Z`) - zone.zone.utcOffset(wall) * 1000);
}

/* ------------------------------- Recurrence -------------------------------- */

const FREQUENCIES: Frequency[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

/** Reads an RRULE into the shape the editor understands, marking anything else as custom. */
export function readRecurrence(event: Component, zone: Zone, start: Time): Recurrence | null {
  const rule = event.getFirstPropertyValue("rrule") as InstanceType<typeof ICAL.Recur> | null;
  if (!rule) return null;
  const freq = rule.freq as Frequency;
  const parts = { ...(rule.parts as Record<string, Array<string | number>>) };
  delete parts.WKST;
  let custom = !FREQUENCIES.includes(freq) || event.getAllProperties("rrule").length > 1;
  let byDay: string[] = [];
  const byDayPart = (parts.BYDAY ?? []).map(String);
  delete parts.BYDAY;
  if (freq === "WEEKLY") {
    byDay = byDayPart;
    if (byDay.some((d) => splitByDay(d)?.[0] !== "")) custom = true;
  } else if (freq === "MONTHLY") {
    const monthDay = parts.BYMONTHDAY;
    delete parts.BYMONTHDAY;
    if (byDayPart.length > 1 || (byDayPart.length === 1 && !splitByDay(byDayPart[0]!)?.[0])) custom = true;
    if (monthDay && (monthDay.length !== 1 || Number(monthDay[0]) !== start.day)) custom = true;
    byDay = byDayPart;
  } else if (freq === "YEARLY") {
    const month = parts.BYMONTH;
    const monthDay = parts.BYMONTHDAY;
    delete parts.BYMONTH;
    delete parts.BYMONTHDAY;
    if (byDayPart.length > 0) custom = true;
    if (month && (month.length !== 1 || Number(month[0]) !== start.month)) custom = true;
    if (monthDay && (monthDay.length !== 1 || Number(monthDay[0]) !== start.day)) custom = true;
  } else if (byDayPart.length > 0) {
    custom = true;
  }
  if (Object.keys(parts).length > 0) custom = true;

  let until: string | null = null;
  if (rule.until) {
    const u = rule.until;
    if (u.isDate) until = ymd(u);
    else {
      const instant = toInstant(u, u.zone === ICAL.Timezone.utcTimezone ? { kind: "utc" } : zone);
      until = zone.kind === "iana" ? instantToWall(instant, zone.name).date : instant.toISOString().slice(0, 10);
    }
  }
  return {
    freq: FREQUENCIES.includes(freq) ? freq : "DAILY",
    interval: Math.max(1, Number(rule.interval) || 1),
    byDay,
    count: rule.count ? Number(rule.count) : null,
    until,
    custom,
  };
}

/** Builds an RRULE. For timed events UNTIL must be in UTC: the end of that day in the event's zone. */
function buildRule(r: Recurrence, allDay: boolean, zone: string): InstanceType<typeof ICAL.Recur> {
  const data: Record<string, unknown> = { freq: r.freq, interval: r.interval };
  if (r.freq === "WEEKLY" && r.byDay.length > 0) data.byday = WEEKDAYS.filter((d) => r.byDay.includes(d));
  if (r.freq === "MONTHLY" && r.byDay.length === 1) data.byday = [r.byDay[0]];
  if (r.count) data.count = r.count;
  else if (r.until) {
    data.until = allDay
      ? ICAL.Time.fromDateString(r.until)
      : ICAL.Time.fromJSDate(new Date(wallToInstant(r.until, "23:59", zone).getTime() + 59_000), true);
  }
  return ICAL.Recur.fromData(data as Parameters<typeof ICAL.Recur.fromData>[0]);
}

/* ------------------------------- Occurrences ------------------------------- */

export interface OccurrenceOptions {
  calendarId: string;
  name: string;
  /** The signed-in address, lowercase. */
  me: string;
  /** The person's own zone, for times written without one. */
  zone: string;
  from: Date;
  to: Date;
}

function myResponse(event: Component, me: string): PartStat | null {
  const organizer = emailOf(event.getFirstProperty("organizer"));
  if (!organizer || organizer === me) return null;
  return attendeesOf(event).find((a) => a.email === me)?.partstat ?? null;
}

function occurrence(
  event: Component,
  cal: Component,
  start: Time,
  end: Time | null,
  recurring: boolean,
  opts: OccurrenceOptions,
): EventOccurrence | null {
  const base = {
    calendarId: opts.calendarId,
    name: opts.name,
    uid: text(event, "uid"),
    summary: text(event, "summary"),
    location: text(event, "location"),
    recurring,
    status: text(event, "status").toUpperCase(),
    myResponse: myResponse(event, opts.me),
  };
  if (start.isDate) {
    const first = ymd(start);
    // DTEND of an all-day event is the day after it ends.
    const after = end && end.isDate ? ymd(end) : addDays(first, 1);
    const last = after > first ? addDays(after, -1) : first;
    const fromDay = opts.from.toISOString().slice(0, 10);
    const toDay = opts.to.toISOString().slice(0, 10);
    if (last < addDays(fromDay, -1) || first > addDays(toDay, 1)) return null;
    return { ...base, allDay: true, start: first, end: last };
  }
  const zone = zoneOf(event.getFirstProperty("dtstart"), cal, opts.zone);
  const s = toInstant(start, zone);
  const endZone = event.hasProperty("dtend") ? zoneOf(event.getFirstProperty("dtend"), cal, opts.zone) : zone;
  let e = end ? toInstant(end, endZone) : s;
  if (e < s) e = s;
  if (e < opts.from || s > opts.to || (e.getTime() === opts.from.getTime() && e > s)) return null;
  return { ...base, allDay: false, start: s.toISOString(), end: e.toISOString() };
}

/**
 * Every time the events in one calendar object happen between `from` and
 * `to`, with repeats expanded and changed or removed repeats applied.
 */
export function expandOccurrences(textData: string, opts: OccurrenceOptions): EventOccurrence[] {
  const cal = parseCalendar(textData);
  const vevents = cal.getAllSubcomponents("vevent");
  const masters = vevents.filter((e) => !e.hasProperty("recurrence-id"));
  const overrides = vevents.filter((e) => e.hasProperty("recurrence-id"));
  const out: EventOccurrence[] = [];

  // An invitation to a single date of someone else's series arrives without its master.
  if (masters.length === 0) {
    for (const ov of overrides) {
      const ev = new ICAL.Event(ov);
      const occ = occurrence(ov, cal, ev.startDate, ev.endDate, false, opts);
      if (occ) out.push(occ);
    }
    return out;
  }

  for (const master of masters) {
    if (!master.hasProperty("dtstart")) continue;
    const event = new ICAL.Event(master, { strictExceptions: false });
    for (const ov of overrides) {
      if (text(ov, "uid") === event.uid) event.relateException(ov);
    }
    if (!event.isRecurring()) {
      const occ = occurrence(master, cal, event.startDate, event.endDate, false, opts);
      if (occ) out.push(occ);
      continue;
    }
    const iterator = event.iterator();
    const zone = zoneOf(master.getFirstProperty("dtstart"), cal, opts.zone);
    let steps = 0;
    for (let next = iterator.next(); next; next = iterator.next()) {
      if (++steps > MAX_ITERATIONS || out.length >= MAX_OCCURRENCES) break;
      const startsAt = next.isDate ? new Date(`${ymd(next)}T00:00:00Z`) : toInstant(next, zone);
      // Overrides can move an occurrence; a week of slack covers ordinary moves.
      if (startsAt.getTime() > opts.to.getTime() + 7 * 86_400_000) break;
      const details = event.getOccurrenceDetails(next);
      const item = details.item.component;
      const occ = occurrence(item, cal, details.startDate, details.endDate, true, opts);
      if (occ) out.push(occ);
    }
  }
  return out;
}

/* ---------------------------------- Detail --------------------------------- */

/** Minutes before the start, for each alert set relative to the start. */
function remindersOf(event: Component): number[] {
  const minutes = new Set<number>();
  for (const alarm of event.getAllSubcomponents("valarm")) {
    const trigger = alarm.getFirstProperty("trigger");
    const value = trigger?.getFirstValue();
    if (!(value instanceof ICAL.Duration) || String(trigger?.getParameter("related") ?? "START").toUpperCase() !== "START") continue;
    const seconds = value.toSeconds();
    if (seconds <= 0) minutes.add(Math.round(-seconds / 60));
  }
  return [...minutes].sort((a, b) => a - b);
}

export interface DetailOptions {
  calendarId: string;
  name: string;
  etag: string;
  me: string;
  zone: string;
}

/** The event as the editor shows it, in its own time zone where it has one this server knows. */
export function eventDetail(textData: string, opts: DetailOptions): EventDetail {
  const cal = parseCalendar(textData);
  const master = masterEvent(cal);
  if (!master || !master.hasProperty("dtstart")) throw new IcalError("This calendar entry has no event in it.");
  const event = new ICAL.Event(master);
  const start = event.startDate;
  const end = event.endDate;
  const organizer = personOf(master.getFirstProperty("organizer"));
  const zone = zoneOf(master.getFirstProperty("dtstart"), cal, opts.zone);
  const timeZone = zone.kind === "iana" ? zone.name : opts.zone;

  let startText: string;
  let endText: string;
  if (start.isDate) {
    startText = ymd(start);
    const after = end?.isDate ? ymd(end) : addDays(startText, 1);
    endText = after > startText ? addDays(after, -1) : startText;
  } else {
    const s = toInstant(start, zone);
    const endZone = master.hasProperty("dtend") ? zoneOf(master.getFirstProperty("dtend"), cal, opts.zone) : zone;
    const e = end ? toInstant(end, endZone) : s;
    const ws = instantToWall(s, timeZone);
    const we = instantToWall(e < s ? s : e, timeZone);
    startText = `${ws.date}T${ws.time}`;
    endText = `${we.date}T${we.time}`;
  }

  return {
    calendarId: opts.calendarId,
    name: opts.name,
    etag: opts.etag,
    uid: text(master, "uid"),
    summary: text(master, "summary"),
    location: text(master, "location"),
    description: text(master, "description"),
    allDay: start.isDate,
    start: startText,
    end: endText,
    timeZone,
    recurrence: readRecurrence(master, zone.kind === "iana" ? zone : { kind: "iana", name: timeZone }, start),
    reminders: remindersOf(master),
    organizer,
    attendees: attendeesOf(master),
    isOrganizer: !organizer || organizer.email === opts.me,
  };
}

/* --------------------------------- Writing --------------------------------- */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function cleanLine(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "";
}

/** Checks everything the editor sent. Errors name the field so the form can mark it. */
export function validateEventInput(raw: unknown): EventInput {
  const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const allDay = v.allDay === true;
  const timeZone = typeof v.timeZone === "string" ? v.timeZone : "";
  if (!isKnownTimeZone(timeZone)) fields.timeZone = "Choose a time zone from the list.";
  const start = typeof v.start === "string" ? v.start : "";
  const end = typeof v.end === "string" ? v.end : "";
  if (allDay) {
    if (!isRealDate(start)) fields.start = "Enter the first day.";
    if (!isRealDate(end)) fields.end = "Enter the last day.";
    else if (isRealDate(start) && end < start) fields.end = "The last day cannot be before the first.";
  } else {
    const s = DATE_TIME.exec(start);
    const e = DATE_TIME.exec(end);
    if (!s || !isRealDate(s[1]!) || Number(s[2]) > 23 || Number(s[3]) > 59) fields.start = "Enter a start date and time.";
    if (!e || !isRealDate(e[1]!) || Number(e[2]) > 23 || Number(e[3]) > 59) fields.end = "Enter an end date and time.";
    else if (s && end < start) fields.end = "The end cannot be before the start.";
  }

  let recurrence: Recurrence | null = null;
  if (v.recurrence && typeof v.recurrence === "object") {
    const r = v.recurrence as Record<string, unknown>;
    const freq = r.freq as Frequency;
    const interval = Number(r.interval ?? 1);
    const byDay = Array.isArray(r.byDay) ? r.byDay.filter((d): d is string => typeof d === "string" && splitByDay(d) !== null).slice(0, 7) : [];
    const count = r.count == null || r.count === "" ? null : Number(r.count);
    const until = typeof r.until === "string" && r.until ? r.until : null;
    if (!FREQUENCIES.includes(freq)) fields.recurrence = "Choose how often it repeats.";
    else if (!Number.isInteger(interval) || interval < 1 || interval > 999) fields.recurrence = "Repeat every 1 to 999.";
    else if (count !== null && (!Number.isInteger(count) || count < 1 || count > 999)) fields.recurrence = "Repeat 1 to 999 times.";
    else if (until !== null && (!isRealDate(until) || until < start.slice(0, 10))) fields.recurrence = "The repeat end date must be on or after the start.";
    else if (freq === "MONTHLY" && byDay.length > 1) fields.recurrence = "Choose one day of the month.";
    recurrence = {
      freq,
      interval,
      byDay: freq === "WEEKLY" ? byDay.filter((d) => /^[A-Z]{2}$/.test(d)) : freq === "MONTHLY" ? byDay : [],
      count,
      until: count === null ? until : null,
      custom: r.custom === true,
    };
  }

  const reminders = Array.isArray(v.reminders)
    ? [...new Set(v.reminders.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 40_320))].slice(0, 5)
    : [];

  const attendees: Person[] = [];
  const seen = new Set<string>();
  for (const a of Array.isArray(v.attendees) ? v.attendees.slice(0, 101) : []) {
    const item = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
    const email = cleanLine(item.email, 254).toLowerCase();
    if (!email) continue;
    if (!EMAIL.test(email)) {
      fields.attendees = `This is not a valid address: ${email}`;
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    attendees.push({ email, name: cleanLine(item.name, 200) });
  }
  if (attendees.length > 100) fields.attendees = "An event can have at most 100 guests.";

  const summary = cleanLine(v.summary, 500);
  if (!summary) fields.summary = "Give the event a title.";
  const calendarId = typeof v.calendarId === "string" ? v.calendarId : "";
  if (Object.keys(fields).length > 0) {
    throw new HttpError(400, "invalid_event", "The event could not be saved. Check the marked fields.", fields);
  }
  return {
    calendarId,
    summary,
    location: cleanLine(v.location, 1000),
    description: typeof v.description === "string" ? v.description.replace(/\r\n/g, "\n").slice(0, 20_000) : "",
    allDay,
    start,
    end,
    timeZone,
    recurrence,
    reminders,
    attendees,
    notify: v.notify !== false,
  };
}

function newCalendar(): Component {
  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", PRODID);
  cal.updatePropertyWithValue("version", "2.0");
  cal.updatePropertyWithValue("calscale", "GREGORIAN");
  return cal;
}

function setTime(event: Component, name: "dtstart" | "dtend", value: string, allDay: boolean, zone: string): void {
  event.removeAllProperties(name);
  if (allDay) {
    const prop = new ICAL.Property(name);
    prop.setValue(ICAL.Time.fromDateString(value));
    event.addProperty(prop);
    return;
  }
  const [date, time] = value.split("T") as [string, string];
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [h, min] = time.split(":").map(Number) as [number, number];
  const prop = new ICAL.Property(name);
  if (zone === "UTC") {
    prop.setValue(ICAL.Time.fromData({ year: y, month: m, day: d, hour: h, minute: min, second: 0 }, ICAL.Timezone.utcTimezone));
  } else {
    prop.setValue(ICAL.Time.fromData({ year: y, month: m, day: d, hour: h, minute: min, second: 0 }));
    prop.setParameter("tzid", zone);
  }
  event.addProperty(prop);
}

function setText(event: Component, name: string, value: string): void {
  if (value) event.updatePropertyWithValue(name, value);
  else event.removeAllProperties(name);
}

function utcNow(now: Date): Time {
  return ICAL.Time.fromJSDate(new Date(Math.floor(now.getTime() / 1000) * 1000), true);
}

function setPerson(prop: Property, person: Person): void {
  prop.setValue(`mailto:${person.email}`);
  if (person.name) prop.setParameter("cn", person.name);
  else prop.removeParameter("cn");
}

export interface BuildOptions {
  uid: string;
  /** The stored event being changed, or undefined for a new one. */
  existing?: string;
  me: Person;
  now?: Date;
}

export interface BuiltEvent {
  ics: string;
  /** Guests after the change, without the organiser. */
  attendees: Person[];
  /** Guests who were on the event before and are not any more. */
  removed: Person[];
  /** Whether the signed-in person organises it (and so sends invitations). */
  isOrganizer: boolean;
  sequence: number;
}

function ruleText(event: Component): string {
  return event
    .getAllProperties("rrule")
    .map((p) => String(p.getFirstValue()))
    .join("|");
}

/**
 * Writes an event. Changing an existing one keeps everything this app does
 * not edit (properties written by other apps, alerts with fixed times),
 * which matters because phones and desktop apps share the same data.
 */
export function buildEventIcs(input: EventInput, opts: BuildOptions): BuiltEvent {
  const now = opts.now ?? new Date();
  const me = { email: opts.me.email.toLowerCase(), name: opts.me.name };
  const cal = opts.existing ? parseCalendar(opts.existing) : newCalendar();
  // A stored event never carries a scheduling method; that belongs in mail.
  cal.removeAllProperties("method");
  let master = opts.existing ? masterEvent(cal) : null;
  const isNew = !master;
  if (!master) {
    master = new ICAL.Component("vevent");
    cal.addSubcomponent(master);
    master.updatePropertyWithValue("uid", opts.uid);
    master.updatePropertyWithValue("created", utcNow(now));
  }
  const event = master;
  const before = {
    start: String(event.getFirstPropertyValue("dtstart") ?? ""),
    rule: ruleText(event),
    attendees: attendeesOf(event),
    sequence: Number(event.getFirstPropertyValue("sequence") ?? 0) || 0,
  };
  const organizer = personOf(event.getFirstProperty("organizer"));
  const isOrganizer = !organizer || organizer.email === me.email;

  event.updatePropertyWithValue("dtstamp", utcNow(now));
  event.updatePropertyWithValue("last-modified", utcNow(now));
  setText(event, "summary", input.summary);
  setText(event, "location", input.location);
  setText(event, "description", input.description);

  event.removeAllProperties("duration");
  setTime(event, "dtstart", input.start, input.allDay, input.timeZone);
  setTime(event, "dtend", input.allDay ? addDays(input.end, 1) : input.end, input.allDay, input.timeZone);
  if (!input.allDay) ensureTimezone(cal, input.timeZone);

  if (!input.recurrence) {
    event.removeAllProperties("rrule");
    event.removeAllProperties("rdate");
    event.removeAllProperties("exdate");
  } else if (!(input.recurrence.custom && before.rule)) {
    event.removeAllProperties("rrule");
    event.addPropertyWithValue("rrule", buildRule(input.recurrence, input.allDay, input.timeZone));
  }
  const startChanged = before.start !== "" && before.start !== String(event.getFirstPropertyValue("dtstart"));
  const ruleChanged = ruleText(event) !== before.rule;
  if (!isNew && (startChanged || ruleChanged)) {
    // Changed or skipped dates belong to the old pattern and would now point at nothing.
    event.removeAllProperties("exdate");
    for (const ov of cal.getAllSubcomponents("vevent")) {
      if (ov !== event && ov.hasProperty("recurrence-id")) cal.removeSubcomponent(ov);
    }
  }

  for (const alarm of event.getAllSubcomponents("valarm")) {
    const trigger = alarm.getFirstProperty("trigger");
    if (trigger?.getFirstValue() instanceof ICAL.Duration) event.removeSubcomponent(alarm);
  }
  for (const minutes of input.reminders) {
    const alarm = new ICAL.Component("valarm");
    alarm.updatePropertyWithValue("action", "DISPLAY");
    alarm.updatePropertyWithValue("description", input.summary);
    const trigger = new ICAL.Property("trigger");
    trigger.setValue(ICAL.Duration.fromSeconds(-minutes * 60));
    alarm.addProperty(trigger);
    event.addSubcomponent(alarm);
  }

  let attendees = before.attendees.map(({ email, name }) => ({ email, name }));
  let removed: Person[] = [];
  if (isOrganizer) {
    const wanted = input.attendees.filter((a) => a.email !== me.email);
    removed = before.attendees.filter((a) => a.email !== me.email && !wanted.some((w) => w.email === a.email)).map(({ email, name }) => ({ email, name }));
    event.removeAllProperties("attendee");
    event.removeAllProperties("organizer");
    if (wanted.length > 0) {
      const org = new ICAL.Property("organizer");
      setPerson(org, me);
      event.addProperty(org);
      for (const person of wanted) {
        const previous = before.attendees.find((a) => a.email === person.email);
        const prop = new ICAL.Property("attendee");
        setPerson(prop, { email: person.email, name: person.name || previous?.name || "" });
        prop.setParameter("cutype", "INDIVIDUAL");
        prop.setParameter("role", "REQ-PARTICIPANT");
        // A changed time asks everyone again; otherwise earlier answers stand.
        const keep = previous && !startChanged && !ruleChanged ? previous.partstat : "NEEDS-ACTION";
        prop.setParameter("partstat", keep);
        if (keep === "NEEDS-ACTION") prop.setParameter("rsvp", "TRUE");
        event.addProperty(prop);
      }
    }
    attendees = wanted;
  } else {
    attendees = attendees.filter((a) => a.email !== me.email);
  }

  const sequence = isNew ? 0 : before.sequence + 1;
  event.updatePropertyWithValue("sequence", sequence);
  return { ics: cal.toString(), attendees, removed, isOrganizer, sequence };
}

/** Adds the definition of an IANA zone unless it is there, ahead of the events. */
export function ensureTimezone(cal: Component, zone: string): void {
  if (zone === "UTC") return;
  if (cal.getAllSubcomponents("vtimezone").some((c) => text(c, "tzid") === zone)) return;
  const block = tzlib_get_ical_block(zone);
  const ics = Array.isArray(block) ? block[0] : undefined;
  if (!ics) return;
  const vtz = new ICAL.Component(ICAL.parse(ics) as unknown[]);
  const rest = [...cal.getAllSubcomponents()];
  cal.removeAllSubcomponents();
  cal.addSubcomponent(vtz);
  for (const c of rest) cal.addSubcomponent(c);
}

/** The UID of the first event in a document, or "". */
export function uidOf(textData: string): string {
  try {
    const master = masterEvent(parseCalendar(textData));
    return master ? text(master, "uid") : "";
  } catch {
    return "";
  }
}

export function sequenceOf(event: Component): number {
  return Number(event.getFirstPropertyValue("sequence") ?? 0) || 0;
}

/** Instants for an event's start and end, for invitation cards and mail text. */
export function eventTimes(cal: Component, event: Component, fallbackZone: string): { allDay: boolean; start: string; end: string; zone: string } {
  const ev = new ICAL.Event(event);
  const start = ev.startDate;
  const end = ev.endDate;
  if (start.isDate) {
    const first = ymd(start);
    const after = end?.isDate ? ymd(end) : addDays(first, 1);
    return { allDay: true, start: first, end: after > first ? addDays(after, -1) : first, zone: fallbackZone };
  }
  const zone = zoneOf(event.getFirstProperty("dtstart"), cal, fallbackZone);
  const s = toInstant(start, zone);
  const endZone = event.hasProperty("dtend") ? zoneOf(event.getFirstProperty("dtend"), cal, fallbackZone) : zone;
  const e = end ? toInstant(end, endZone) : s;
  return { allDay: false, start: s.toISOString(), end: (e < s ? s : e).toISOString(), zone: zone.kind === "iana" ? zone.name : fallbackZone };
}

export function recurrenceOf(cal: Component, event: Component, fallbackZone: string): Recurrence | null {
  const zone = zoneOf(event.getFirstProperty("dtstart"), cal, fallbackZone);
  const start = event.getFirstPropertyValue("dtstart") as Time | null;
  if (!start) return null;
  return readRecurrence(event, zone.kind === "iana" ? zone : { kind: "iana", name: fallbackZone }, start);
}

