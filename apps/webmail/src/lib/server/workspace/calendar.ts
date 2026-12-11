import type { EventDetail, EventInput, EventOccurrence, InvitationResponse, InvitationView, Person } from "@/lib/shared/workspace";
import { HttpError } from "../errors";
import { loadSettings } from "../settings";
import {
  checkName,
  deleteObject,
  type Dav,
  eventsInRange,
  findEventByUid,
  getObject,
  listCalendars,
  newObjectName,
  putObject,
} from "./dav";
import { buildEventIcs, eventDetail, eventTimes, expandOccurrences, IcalError, masterEvent, parseCalendar, personOf, sequenceOf, text } from "./ical";
import { applyReply, bumpSequence, buildReply, eventForCalendar, invitationFor, invitationText, parseInvitation } from "./itip";
import { formatWhen, type ImapRunner, sendCalendarMail } from "./mail";

/*
 * What the Calendar area and the invitation card do, on top of the calendar
 * server and the mail server.
 */

export interface WorkspaceContext {
  session: { address: string; password: string };
  dav: Dav;
  imap: ImapRunner;
}

const MAX_RANGE_DAYS = 120;

export async function occurrences(dav: Dav, from: Date, to: Date, zone: string): Promise<EventOccurrence[]> {
  if (!(to > from) || to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
    throw new HttpError(400, "invalid_range", "Choose a shorter period to show.");
  }
  const calendars = await listCalendars(dav);
  const lists = await Promise.all(
    calendars.map(async (cal) => {
      const objects = await eventsInRange(dav, cal.id, from, to);
      return objects.flatMap((o) => {
        try {
          return expandOccurrences(o.data, { calendarId: cal.id, name: o.name, me: dav.address, zone, from, to });
        } catch (err) {
          // One unreadable entry (written by some other app) must not hide the rest.
          if (err instanceof IcalError) return [];
          throw err;
        }
      });
    }),
  );
  return lists.flat().sort((a, b) => a.start.localeCompare(b.start));
}

export async function loadEvent(dav: Dav, calendarId: string, name: string, zone: string): Promise<EventDetail> {
  const stored = await getObject(dav, checkName(calendarId, "calendar"), name);
  try {
    return eventDetail(stored.data, { calendarId, name, etag: stored.etag, me: dav.address, zone });
  } catch (err) {
    if (err instanceof IcalError) throw new HttpError(422, "unreadable_event", "This event was written in a way this app cannot read. Open it in the app that created it.");
    throw err;
  }
}

async function me(session: { address: string }): Promise<Person> {
  const settings = await loadSettings(session.address).catch(() => ({ displayName: "" }));
  return { email: session.address.toLowerCase(), name: settings.displayName };
}

function displayWho(person: Person): string {
  return person.name ? `${person.name} (${person.email})` : person.email;
}

/** Emails the guests of an event the person organises: an invitation or update, and cancellations for anyone removed. */
async function notifyGuests(ctx: WorkspaceContext, ics: string, guests: Person[], removed: Person[], isNew: boolean, organizer: Person): Promise<number> {
  const cal = parseCalendar(ics);
  const event = masterEvent(cal)!;
  const times = eventTimes(cal, event, "UTC");
  const when = formatWhen(times, times.zone);
  const summary = text(event, "summary");
  const where = text(event, "location");
  let failed = 0;
  if (guests.length > 0) {
    await sendCalendarMail(ctx.session, ctx.imap, {
      to: guests,
      subject: isNew ? `Invitation: ${summary}` : `Updated invitation: ${summary}`,
      text: invitationText(isNew ? "invite" : "update", { who: displayWho(organizer), summary, when, where }),
      ics: invitationFor(ics, "REQUEST"),
      method: "REQUEST",
    }).catch(() => (failed += guests.length));
  }
  if (removed.length > 0) {
    await sendCalendarMail(ctx.session, ctx.imap, {
      to: removed,
      subject: `Cancelled: ${summary}`,
      text: invitationText("cancel", { who: displayWho(organizer), summary, when, where }),
      ics: invitationFor(ics, "CANCEL", new Date(), removed),
      method: "CANCEL",
    }).catch(() => (failed += removed.length));
  }
  return failed;
}

export interface SaveResult {
  event: EventDetail;
  /** Guests the email could not be sent to (the event itself was saved). */
  notifyFailed: number;
}

/**
 * Creates an event, or changes one (`target` names it). Moving to another
 * calendar writes the new copy before deleting the old one, so a failure
 * part way leaves the event in at least one place.
 */
export async function saveEvent(ctx: WorkspaceContext, input: EventInput, target?: { calendarId: string; name: string; etag: string }, zone = "UTC"): Promise<SaveResult> {
  const calendars = await listCalendars(ctx.dav);
  const calendarId = checkName(input.calendarId || calendars[0]?.id, "calendar");
  if (!calendars.some((c) => c.id === calendarId)) throw new HttpError(404, "calendar_not_found", "That calendar no longer exists.");
  const organizer = await me(ctx.session);

  let existing: string | undefined;
  let uid: string;
  let name: string;
  if (target) {
    const stored = await getObject(ctx.dav, checkName(target.calendarId, "calendar"), target.name);
    if (target.etag && stored.etag && target.etag !== stored.etag) {
      throw new HttpError(409, "changed_elsewhere", "This event was changed on another device while you were editing. Close it, open it again and redo your change.");
    }
    existing = stored.data;
    const master = masterEvent(parseCalendar(existing));
    uid = master ? text(master, "uid") : newObjectName("ics").uid;
    name = target.name;
  } else {
    ({ uid, name } = newObjectName("ics"));
  }

  const built = buildEventIcs(input, { uid, existing, me: organizer });
  const moving = target && target.calendarId !== calendarId;
  let etag: string;
  if (!target || moving) {
    etag = await putObject(ctx.dav, calendarId, name, built.ics, "text/calendar", null);
    if (moving) await deleteObject(ctx.dav, target.calendarId, target.name).catch(() => {});
  } else {
    etag = await putObject(ctx.dav, calendarId, name, built.ics, "text/calendar", target.etag || "");
  }

  let notifyFailed = 0;
  if (built.isOrganizer && input.notify && (built.attendees.length > 0 || built.removed.length > 0)) {
    notifyFailed = await notifyGuests(ctx, built.ics, built.attendees, built.removed, !target, organizer);
  }
  return { event: eventDetail(built.ics, { calendarId, name, etag, me: ctx.dav.address, zone }), notifyFailed };
}

/**
 * Deletes an event. Guests of an event the person organises are told it is
 * cancelled; deleting someone else's invitation tells the organiser "no".
 */
export async function removeEvent(ctx: WorkspaceContext, calendarId: string, name: string, etag: string, notify: boolean): Promise<{ notifyFailed: number }> {
  const stored = await getObject(ctx.dav, checkName(calendarId, "calendar"), name);
  await deleteObject(ctx.dav, calendarId, name, etag || stored.etag || undefined);
  if (!notify) return { notifyFailed: 0 };
  let notifyFailed = 0;
  try {
    const cal = parseCalendar(stored.data);
    const event = masterEvent(cal);
    if (!event) return { notifyFailed: 0 };
    const organizer = personOf(event.getFirstProperty("organizer"));
    const self = await me(ctx.session);
    const guests = event
      .getAllProperties("attendee")
      .map((p) => personOf(p))
      .filter((p): p is Person => !!p && p.email !== self.email);
    const times = eventTimes(cal, event, "UTC");
    const details = { summary: text(event, "summary"), when: formatWhen(times, times.zone), where: text(event, "location") };
    if (organizer && organizer.email === self.email && guests.length > 0) {
      await sendCalendarMail(ctx.session, ctx.imap, {
        to: guests,
        subject: `Cancelled: ${details.summary}`,
        text: invitationText("cancel", { who: displayWho(self), ...details }),
        ics: invitationFor(bumpSequence(stored.data), "CANCEL"),
        method: "CANCEL",
      }).catch(() => (notifyFailed = guests.length));
    } else if (organizer && organizer.email !== self.email) {
      const mine = event.getAllProperties("attendee").find((p) => personOf(p)?.email === self.email);
      if (mine && String(mine.getParameter("partstat") ?? "").toUpperCase() !== "DECLINED") {
        const reply = buildReply(stored.data, self, "DECLINED");
        await sendCalendarMail(ctx.session, ctx.imap, {
          to: [organizer],
          subject: `Declined: ${details.summary}`,
          text: invitationText("reply", { who: displayWho(self), ...details, response: "DECLINED" }),
          ics: reply.ics,
          method: "REPLY",
        }).catch(() => (notifyFailed = 1));
      }
    }
  } catch (err) {
    if (!(err instanceof IcalError)) throw err;
  }
  return { notifyFailed };
}

/* ------------------------------- Invitations ------------------------------- */

function unreadable(): HttpError {
  return new HttpError(422, "unreadable_invitation", "This invitation could not be read. Open the attached file in a calendar app instead.");
}

/** What the invitation card shows: the invitation itself, and where things stand in the calendar. */
export async function invitationView(dav: Dav, ics: string, zone: string): Promise<InvitationView> {
  let parsed;
  try {
    parsed = parseInvitation(ics, dav.address, zone);
  } catch (err) {
    if (err instanceof IcalError) throw unreadable();
    throw err;
  }
  const stored = await findEventByUid(dav, parsed.uid);
  let myResponse = parsed.method === "REQUEST" ? null : parsed.listedResponse;
  let outdated = false;
  if (stored) {
    try {
      const cal = parseCalendar(stored.data);
      const event = masterEvent(cal);
      if (event) {
        outdated = sequenceOf(event) > parsed.sequence;
        const mine = event.getAllProperties("attendee").find((p) => personOf(p)?.email === dav.address);
        const status = mine ? (String(mine.getParameter("partstat") ?? "NEEDS-ACTION").toUpperCase() as InvitationView["myResponse"]) : null;
        if (parsed.method === "REQUEST" && sequenceOf(event) >= parsed.sequence) myResponse = status === "NEEDS-ACTION" ? null : status;
      }
    } catch {
      // The stored copy is unreadable; the card still shows the invitation.
    }
  }
  const view: Partial<typeof parsed> = { ...parsed };
  delete view.sequence;
  delete view.listedResponse;
  return { ...(view as Omit<typeof parsed, "sequence" | "listedResponse">), myResponse, inCalendar: stored !== null, outdated };
}

/**
 * Answers an invitation: sends the reply to the organiser from the person's
 * own address, then puts the event in their calendar (or takes it out when
 * they decline). The mail goes first: if it cannot be sent, nothing changes.
 */
export async function respondToInvitation(ctx: WorkspaceContext, ics: string, response: InvitationResponse): Promise<InvitationView> {
  const self = await me(ctx.session);
  let parsed;
  let reply;
  try {
    parsed = parseInvitation(ics, self.email);
    if (parsed.method !== "REQUEST") throw new HttpError(400, "not_an_invitation", "This message is not an invitation you can answer.");
    if (parsed.fromMe) throw new HttpError(400, "own_invitation", "This is your own invitation.");
    reply = buildReply(ics, self, response);
  } catch (err) {
    if (err instanceof IcalError) throw unreadable();
    throw err;
  }
  const calendars = await listCalendars(ctx.dav);
  const stored = await findEventByUid(ctx.dav, parsed.uid, calendars);
  if (stored) {
    // Only an invitation from the same organiser may change or remove an
    // event already in the calendar: a stranger who learns an event's UID
    // must not be able to overwrite or delete it.
    const storedOrganizer = (() => {
      try {
        const m = masterEvent(parseCalendar(stored.data));
        return m ? personOf(m.getFirstProperty("organizer")) : null;
      } catch {
        return null;
      }
    })();
    if (!storedOrganizer || storedOrganizer.email !== parsed.organizer?.email) {
      throw new HttpError(409, "not_the_organiser", "An event with the same identity is already in your calendar and was organised by someone else, so this invitation cannot change it.");
    }
  }
  const cal = parseCalendar(ics);
  const event = masterEvent(cal)!;
  const times = eventTimes(cal, event, "UTC");
  await sendCalendarMail(ctx.session, ctx.imap, {
    to: [reply.organizer],
    subject: `${response === "ACCEPTED" ? "Accepted" : response === "TENTATIVE" ? "Maybe" : "Declined"}: ${reply.summary}`,
    text: invitationText("reply", { who: displayWho(self), summary: reply.summary, when: formatWhen(times, times.zone), where: text(event, "location"), response }),
    ics: reply.ics,
    method: "REPLY",
  });

  if (response === "DECLINED") {
    if (stored) await deleteObject(ctx.dav, stored.collection, stored.name).catch(() => {});
  } else {
    const copy = eventForCalendar(ics, self, response);
    if (stored) {
      const storedSeq = (() => {
        try {
          const m = masterEvent(parseCalendar(stored.data));
          return m ? sequenceOf(m) : 0;
        } catch {
          return 0;
        }
      })();
      // An older invitation must not overwrite a newer version already in the calendar.
      const data = storedSeq > parsed.sequence ? eventForCalendar(stored.data, self, response) : copy;
      await putObject(ctx.dav, stored.collection, stored.name, data, "text/calendar", stored.etag || "");
    } else {
      const { name } = newObjectName("ics");
      await putObject(ctx.dav, calendars[0]!.id, name, copy, "text/calendar", null);
    }
  }
  return invitationView(ctx.dav, ics, "UTC");
}

/** Removes a cancelled event from the calendar. `sender` is the From address of the message. */
export async function applyCancellation(dav: Dav, ics: string, sender: string): Promise<void> {
  const parsed = parseInvitation(ics, dav.address);
  if (parsed.method !== "CANCEL") throw new HttpError(400, "not_a_cancellation", "This message does not cancel an event.");
  if (!parsed.organizer || parsed.organizer.email !== sender.toLowerCase()) {
    throw new HttpError(403, "not_the_organiser", "This cancellation did not come from the person who organised the event.");
  }
  const stored = await findEventByUid(dav, parsed.uid);
  if (!stored) return;
  const event = masterEvent(parseCalendar(stored.data));
  const organizer = event ? personOf(event.getFirstProperty("organizer")) : null;
  // Only the organiser can cancel; anyone else's "cancel" for the same event is ignored.
  if (!organizer || organizer.email !== (parsed.organizer?.email ?? "")) {
    throw new HttpError(403, "not_the_organiser", "This cancellation did not come from the person who organised the event.");
  }
  await deleteObject(dav, stored.collection, stored.name);
}

/** Records a guest's answer on the person's own event. `sender` is the From address of the message. */
export async function applyGuestReply(dav: Dav, ics: string, sender: string): Promise<void> {
  const parsed = parseInvitation(ics, dav.address);
  if (parsed.method !== "REPLY") throw new HttpError(400, "not_a_reply", "This message is not an answer to an invitation.");
  // A guest can only answer for themselves.
  if (!parsed.replyFrom || parsed.replyFrom.email !== sender.toLowerCase()) {
    throw new HttpError(403, "not_the_guest", "This answer did not come from the guest it names.");
  }
  const stored = await findEventByUid(dav, parsed.uid);
  if (!stored) throw new HttpError(404, "not_found", "This event is no longer in your calendar.");
  const updated = applyReply(stored.data, ics);
  if (!updated) throw new HttpError(400, "not_a_guest", "The person who answered is not a guest of this event.");
  await putObject(dav, stored.collection, stored.name, updated, "text/calendar", stored.etag || "");
}
