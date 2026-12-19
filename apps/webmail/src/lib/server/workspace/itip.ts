import ICAL from "ical.js";
import type { Attendee, InvitationResponse, InvitationView, Person } from "@/lib/shared/workspace";
import {
  attendeesOf,
  emailOf,
  eventTimes,
  IcalError,
  masterEvent,
  parseCalendar,
  personOf,
  PRODID,
  recurrenceOf,
  sequenceOf,
  text,
} from "./ical";

/*
 * Invitations by email (iTIP, RFC 5546): reading a REQUEST, CANCEL or REPLY
 * that arrived in a message, and writing the REPLY, REQUEST and CANCEL that
 * Rexo sends.
 */

type Component = InstanceType<typeof ICAL.Component>;

export interface ParsedInvitation extends Omit<InvitationView, "myResponse" | "inCalendar" | "outdated"> {
  sequence: number;
  /** The response this invitation records for the signed-in address, if any. */
  listedResponse: Attendee["partstat"] | null;
}

const METHODS = ["REQUEST", "CANCEL", "REPLY", "PUBLISH", "ADD", "COUNTER", "REFRESH", "DECLINECOUNTER"];

/** Reads an invitation for the card in the reader. `me` is the signed-in address. */
export function parseInvitation(ics: string, me: string, zone = "UTC"): ParsedInvitation {
  const cal = parseCalendar(ics);
  const method = text(cal, "method").toUpperCase();
  const event = masterEvent(cal);
  if (!event || !event.hasProperty("dtstart")) throw new IcalError("This invitation has no event in it.");
  const organizer = personOf(event.getFirstProperty("organizer"));
  const attendees = attendeesOf(event);
  const times = eventTimes(cal, event, zone);
  const lower = me.toLowerCase();
  return {
    method: METHODS.includes(method) ? method : method || "PUBLISH",
    uid: text(event, "uid"),
    summary: text(event, "summary"),
    location: text(event, "location"),
    description: text(event, "description"),
    allDay: times.allDay,
    start: times.start,
    end: times.end,
    recurrence: recurrenceOf(cal, event, times.zone),
    organizer,
    attendees,
    replyFrom: method === "REPLY" ? (attendees[0] ?? null) : null,
    fromMe: organizer?.email === lower,
    sequence: sequenceOf(event),
    listedResponse: attendees.find((a) => a.email === lower)?.partstat ?? null,
  };
}

function copyProperty(from: Component, to: Component, name: string): void {
  for (const prop of from.getAllProperties(name)) to.addProperty(ICAL.Property.fromString(prop.toICALString()));
}

function utcNow(now: Date): InstanceType<typeof ICAL.Time> {
  return ICAL.Time.fromJSDate(new Date(Math.floor(now.getTime() / 1000) * 1000), true);
}

function attendeeProp(person: Person, partstat: string): InstanceType<typeof ICAL.Property> {
  const prop = new ICAL.Property("attendee");
  prop.setValue(`mailto:${person.email}`);
  if (person.name) prop.setParameter("cn", person.name);
  prop.setParameter("partstat", partstat);
  return prop;
}

export interface BuiltReply {
  ics: string;
  organizer: Person;
  summary: string;
}

/**
 * The answer to an invitation: METHOD:REPLY with the event's identity and
 * exactly one attendee, the person answering (RFC 5546, section 3.2.3).
 */
export function buildReply(invitation: string, me: Person, response: InvitationResponse, now = new Date()): BuiltReply {
  const source = parseCalendar(invitation);
  const event = masterEvent(source);
  if (!event) throw new IcalError("This invitation has no event in it.");
  const organizer = personOf(event.getFirstProperty("organizer"));
  if (!organizer) throw new IcalError("This invitation does not say who sent it, so no answer can be sent.");

  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", PRODID);
  cal.updatePropertyWithValue("version", "2.0");
  cal.updatePropertyWithValue("method", "REPLY");
  for (const vtz of source.getAllSubcomponents("vtimezone")) cal.addSubcomponent(new ICAL.Component(vtz.toJSON()));

  const reply = new ICAL.Component("vevent");
  for (const name of ["uid", "recurrence-id", "sequence", "dtstart", "dtend", "duration", "summary", "organizer"]) copyProperty(event, reply, name);
  reply.updatePropertyWithValue("dtstamp", utcNow(now));
  const listed = event.getAllProperties("attendee").find((p) => emailOf(p) === me.email.toLowerCase());
  reply.addProperty(attendeeProp({ email: me.email.toLowerCase(), name: me.name || String(listed?.getParameter("cn") ?? "") }, response));
  cal.addSubcomponent(reply);
  return { ics: cal.toString(), organizer, summary: text(event, "summary") };
}

/**
 * The invitation as it goes into the person's own calendar: no METHOD, and
 * their own answer recorded on their attendee line.
 */
export function eventForCalendar(invitation: string, me: Person, response: InvitationResponse): string {
  const cal = parseCalendar(invitation);
  cal.removeAllProperties("method");
  const email = me.email.toLowerCase();
  for (const event of cal.getAllSubcomponents("vevent")) {
    const mine = event.getAllProperties("attendee").find((p) => emailOf(p) === email);
    if (mine) {
      mine.setParameter("partstat", response);
      mine.removeParameter("rsvp");
    } else {
      event.addProperty(attendeeProp({ email, name: me.name }, response));
    }
  }
  return cal.toString();
}

/**
 * The message version of a stored event, for guests: METHOD:REQUEST (new or
 * changed) or METHOD:CANCEL (cancelled). Alerts are the organiser's own and
 * are not sent.
 */
export function invitationFor(eventIcs: string, method: "REQUEST" | "CANCEL", now = new Date(), cancelled: Person[] = []): string {
  const cal = parseCalendar(eventIcs);
  cal.removeAllProperties("method");
  cal.updatePropertyWithValue("method", method);
  for (const event of cal.getAllSubcomponents("vevent")) {
    for (const alarm of event.getAllSubcomponents("valarm")) event.removeSubcomponent(alarm);
    event.updatePropertyWithValue("dtstamp", utcNow(now));
    if (method === "CANCEL") {
      event.updatePropertyWithValue("status", "CANCELLED");
      if (cancelled.length > 0) {
        // Telling only some guests that they are off the list.
        event.removeAllProperties("attendee");
        for (const person of cancelled) event.addProperty(attendeeProp(person, "NEEDS-ACTION"));
      }
    }
  }
  if (method === "CANCEL") {
    // A cancellation describes the whole event: changed single dates are dropped.
    const master = masterEvent(cal);
    for (const event of cal.getAllSubcomponents("vevent")) if (event !== master) cal.removeSubcomponent(event);
  }
  return cal.toString();
}

/** Raises the SEQUENCE of a stored event, as a cancellation must (RFC 5546, 2.1.4). */
export function bumpSequence(eventIcs: string): string {
  const cal = parseCalendar(eventIcs);
  for (const event of cal.getAllSubcomponents("vevent")) event.updatePropertyWithValue("sequence", sequenceOf(event) + 1);
  return cal.toString();
}

/**
 * Records a guest's answer (a received REPLY) on the organiser's stored
 * event. Returns null when the reply is not about a guest of this event.
 */
export function applyReply(storedIcs: string, replyIcs: string): string | null {
  const reply = parseCalendar(replyIcs);
  const replyEvent = masterEvent(reply);
  const answer = replyEvent ? attendeesOf(replyEvent)[0] : undefined;
  if (!replyEvent || !answer) return null;
  const cal = parseCalendar(storedIcs);
  const recurrenceId = replyEvent.getFirstPropertyValue("recurrence-id")?.toString() ?? "";
  const same = cal.getAllSubcomponents("vevent").filter((e) => text(e, "uid") === text(replyEvent, "uid"));
  const rid = (e: Component) => e.getFirstPropertyValue("recurrence-id")?.toString() ?? "";
  // An answer about one date of a series goes on that date when it was
  // changed separately, and otherwise on the series itself.
  let targets = same.filter((e) => rid(e) === recurrenceId);
  if (targets.length === 0 && recurrenceId) targets = same.filter((e) => rid(e) === "");
  let changed = false;
  for (const event of targets) {
    const prop = event.getAllProperties("attendee").find((p) => emailOf(p) === answer.email);
    if (!prop) continue;
    prop.setParameter("partstat", answer.partstat);
    prop.removeParameter("rsvp");
    changed = true;
  }
  return changed ? cal.toString() : null;
}

/** A short plain-text body for invitation mail, for apps that do not read the calendar part. */
export function invitationText(kind: "invite" | "update" | "cancel" | "reply", details: { who: string; summary: string; when: string; where: string; response?: InvitationResponse }): string {
  const lines: string[] = [];
  const title = details.summary || "(no title)";
  if (kind === "invite") lines.push(`${details.who} invited you to: ${title}`);
  if (kind === "update") lines.push(`${details.who} changed this event: ${title}`);
  if (kind === "cancel") lines.push(`${details.who} cancelled this event: ${title}`);
  if (kind === "reply") {
    const verb = details.response === "ACCEPTED" ? "accepted" : details.response === "TENTATIVE" ? "might attend" : "declined";
    lines.push(`${details.who} ${verb}: ${title}`);
  }
  lines.push("", `When: ${details.when}`);
  if (details.where) lines.push(`Where: ${details.where}`);
  if (kind === "invite" || kind === "update") lines.push("", "Open this message in a calendar-aware mail app to answer.");
  return `${lines.join("\n")}\n`;
}
