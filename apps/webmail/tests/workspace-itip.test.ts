import { describe, expect, it } from "vitest";
import { masterEvent, parseCalendar, text } from "@/lib/server/workspace/ical";
import { applyReply, bumpSequence, buildReply, eventForCalendar, invitationFor, invitationText, parseInvitation } from "@/lib/server/workspace/itip";
import { buildCalendarMessage, formatWhen } from "@/lib/server/workspace/mail";

const ME = { email: "hana@example.org", name: "Hana" };

const REQUEST = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//EN",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  "UID:meet-1@example.com",
  "SEQUENCE:2",
  "DTSTAMP:20261201T090000Z",
  "DTSTART:20261215T140000Z",
  "DTEND:20261215T150000Z",
  "RRULE:FREQ=WEEKLY;COUNT=4",
  "SUMMARY:Quarterly review",
  "LOCATION:Main office",
  "DESCRIPTION:Agenda to follow",
  "ORGANIZER;CN=Bo Example:mailto:bo@example.com",
  "ATTENDEE;CN=Bo Example;PARTSTAT=ACCEPTED:mailto:bo@example.com",
  "ATTENDEE;CN=Hana;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:HANA@example.org",
  "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:cy@example.net",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER:-PT10M",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

describe("parseInvitation", () => {
  it("reads what the invitation card shows", () => {
    const inv = parseInvitation(REQUEST, ME.email);
    expect(inv).toMatchObject({
      method: "REQUEST",
      uid: "meet-1@example.com",
      summary: "Quarterly review",
      location: "Main office",
      allDay: false,
      start: "2026-12-15T14:00:00.000Z",
      end: "2026-12-15T15:00:00.000Z",
      organizer: { email: "bo@example.com", name: "Bo Example" },
      fromMe: false,
      sequence: 2,
      listedResponse: "NEEDS-ACTION",
      recurrence: { freq: "WEEKLY", count: 4 },
    });
    expect(inv.attendees.map((a) => a.email)).toEqual(["bo@example.com", "hana@example.org", "cy@example.net"]);
  });

  it("recognises the person's own invitation and a guest's reply", () => {
    expect(parseInvitation(REQUEST, "bo@example.com").fromMe).toBe(true);
    const reply = buildReply(REQUEST, ME, "TENTATIVE");
    const parsed = parseInvitation(reply.ics, "bo@example.com");
    expect(parsed.method).toBe("REPLY");
    expect(parsed.replyFrom).toEqual({ email: "hana@example.org", name: "Hana", partstat: "TENTATIVE" });
  });
});

describe("buildReply", () => {
  it("answers with METHOD:REPLY, the event's identity and exactly one attendee", () => {
    const reply = buildReply(REQUEST, ME, "ACCEPTED", new Date("2026-12-02T08:00:00Z"));
    expect(reply.organizer).toEqual({ email: "bo@example.com", name: "Bo Example" });
    expect(reply.summary).toBe("Quarterly review");
    const cal = parseCalendar(reply.ics);
    expect(text(cal, "method")).toBe("REPLY");
    const event = masterEvent(cal)!;
    expect(text(event, "uid")).toBe("meet-1@example.com");
    expect(event.getFirstPropertyValue("sequence")).toBe(2);
    expect(event.getFirstPropertyValue("dtstamp")?.toString()).toBe("2026-12-02T08:00:00Z");
    const attendees = event.getAllProperties("attendee");
    expect(attendees).toHaveLength(1);
    expect(attendees[0]!.getFirstValue()).toBe("mailto:hana@example.org");
    expect(attendees[0]!.getParameter("partstat")).toBe("ACCEPTED");
    expect(reply.ics).not.toContain("VALARM");
    expect(reply.ics).not.toContain("cy@example.net");
  });

  it("refuses an invitation that does not say who sent it", () => {
    expect(() => buildReply(REQUEST.replace(/ORGANIZER[^\r]*\r\n/, ""), ME, "ACCEPTED")).toThrow(/does not say who sent it/);
  });
});

describe("eventForCalendar", () => {
  it("stores the event without METHOD and with the person's answer", () => {
    const stored = eventForCalendar(REQUEST, ME, "TENTATIVE");
    expect(stored).not.toContain("METHOD");
    const event = masterEvent(parseCalendar(stored))!;
    const mine = event.getAllProperties("attendee").find((p) => String(p.getFirstValue()).toLowerCase() === "mailto:hana@example.org")!;
    expect(mine.getParameter("partstat")).toBe("TENTATIVE");
    expect(mine.getParameter("rsvp")).toBeUndefined();
  });

  it("adds the person when they were invited through another address", () => {
    const stored = eventForCalendar(REQUEST, { email: "sales@example.org", name: "" }, "ACCEPTED");
    expect(stored).toContain("PARTSTAT=ACCEPTED:mailto:sales@example.org");
  });
});

describe("invitations Rexo sends", () => {
  const STORED = REQUEST.replace("METHOD:REQUEST\r\n", "").replace(/ORGANIZER[^\r]*/, "ORGANIZER;CN=Hana:mailto:hana@example.org");

  it("sends a REQUEST without the organiser's alerts", () => {
    const out = invitationFor(STORED, "REQUEST");
    expect(text(parseCalendar(out), "method")).toBe("REQUEST");
    expect(out).not.toContain("VALARM");
  });

  it("cancels with a higher sequence, only to the guests named", () => {
    const out = invitationFor(bumpSequence(STORED), "CANCEL", new Date(), [{ email: "cy@example.net", name: "" }]);
    const event = masterEvent(parseCalendar(out))!;
    expect(text(parseCalendar(out), "method")).toBe("CANCEL");
    expect(text(event, "status")).toBe("CANCELLED");
    expect(event.getFirstPropertyValue("sequence")).toBe(3);
    expect(event.getAllProperties("attendee").map((p) => p.getFirstValue())).toEqual(["mailto:cy@example.net"]);
  });

  it("records a guest's answer on the organiser's event", () => {
    const reply = buildReply(REQUEST, { email: "cy@example.net", name: "Cy" }, "DECLINED");
    const updated = applyReply(STORED, reply.ics)!;
    expect(updated).toMatch(/PARTSTAT=DECLINED:mailto:cy@example\.net/);
    expect(applyReply(STORED, buildReply(REQUEST, { email: "stranger@example.com", name: "" }, "ACCEPTED").ics)).toBeNull();
  });

  it("writes a plain-text body and builds a message with a calendar part", async () => {
    const when = formatWhen({ allDay: false, start: "2026-12-15T14:00:00.000Z", end: "2026-12-15T15:00:00.000Z" }, "Europe/Berlin");
    expect(when).toBe("Tuesday, 15 December 2026, 15:00 to 16:00 (Europe/Berlin)");
    expect(formatWhen({ allDay: true, start: "2026-12-21", end: "2026-12-21" }, "UTC")).toBe("Monday, 21 December 2026 (all day)");
    const body = invitationText("reply", { who: "Hana", summary: "Quarterly review", when, where: "", response: "TENTATIVE" });
    expect(body).toContain("Hana might attend: Quarterly review");
    const reply = buildReply(REQUEST, ME, "ACCEPTED");
    const message = await buildCalendarMessage(ME, { to: [reply.organizer], subject: "Accepted: Quarterly review", text: body, ics: reply.ics, method: "REPLY" });
    const raw = message.wire.toString("utf8");
    expect(raw).toMatch(/Content-Type: text\/calendar; charset=utf-8; method=REPLY/i);
    expect(raw).toContain("From: Hana <hana@example.org>");
    expect(raw).toContain("To: Bo Example <bo@example.com>");
    expect(message.recipients).toEqual(["bo@example.com"]);
  });
});
