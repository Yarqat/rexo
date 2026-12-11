import { describe, expect, it } from "vitest";
import type { EventInput } from "@/lib/shared/workspace";
import { describeRecurrence } from "@/lib/shared/workspace";
import { HttpError } from "@/lib/server/errors";
import { buildEventIcs, eventDetail, expandOccurrences, IcalError, instantToWall, parseCalendar, validateEventInput, wallToInstant } from "@/lib/server/workspace/ical";

const ME = { email: "hana@example.org", name: "Hana" };
const opts = (from: string, to: string, zone = "UTC") => ({ calendarId: "calendar", name: "a.ics", me: ME.email, zone, from: new Date(from), to: new Date(to) });

function ics(...lines: string[]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...lines, "END:VCALENDAR", ""].join("\r\n");
}

const BERLIN = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Berlin",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const base: EventInput = {
  calendarId: "calendar",
  summary: "Planning",
  location: "Room 2",
  description: "Bring numbers",
  allDay: false,
  start: "2026-12-14T09:00",
  end: "2026-12-14T10:00",
  timeZone: "Europe/Berlin",
  recurrence: null,
  reminders: [15],
  attendees: [],
  notify: true,
};

describe("time zones", () => {
  it("converts wall-clock times on both sides of a clock change", () => {
    expect(wallToInstant("2026-01-15", "09:00", "Europe/Berlin").toISOString()).toBe("2026-01-15T08:00:00.000Z");
    expect(wallToInstant("2026-07-15", "09:00", "Europe/Berlin").toISOString()).toBe("2026-07-15T07:00:00.000Z");
    expect(wallToInstant("2026-07-15", "09:00", "America/New_York").toISOString()).toBe("2026-07-15T13:00:00.000Z");
    expect(instantToWall(new Date("2026-07-15T07:00:00Z"), "Europe/Berlin")).toEqual({ date: "2026-07-15", time: "09:00" });
  });
});

describe("expandOccurrences", () => {
  it("reads a single timed event in its own zone", () => {
    const data = ics(...BERLIN, "BEGIN:VEVENT", "UID:one", "DTSTAMP:20261201T000000Z", "DTSTART;TZID=Europe/Berlin:20261214T090000", "DTEND;TZID=Europe/Berlin:20261214T100000", "SUMMARY:Planning", "END:VEVENT");
    const list = expandOccurrences(data, opts("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ uid: "one", summary: "Planning", allDay: false, start: "2026-12-14T08:00:00.000Z", end: "2026-12-14T09:00:00.000Z", recurring: false });
  });

  it("leaves out events outside the window", () => {
    const data = ics("BEGIN:VEVENT", "UID:x", "DTSTART:20260101T090000Z", "DTEND:20260101T100000Z", "END:VEVENT");
    expect(expandOccurrences(data, opts("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"))).toEqual([]);
  });

  it("gives all-day events an inclusive last day", () => {
    const data = ics("BEGIN:VEVENT", "UID:trip", "DTSTART;VALUE=DATE:20261221", "DTEND;VALUE=DATE:20261224", "SUMMARY:Trip", "END:VEVENT");
    const [occ] = expandOccurrences(data, opts("2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z"));
    expect(occ).toMatchObject({ allDay: true, start: "2026-12-21", end: "2026-12-23" });
  });

  it("expands weekly repeats across a clock change, skipping removed dates and applying moved ones", () => {
    const data = ics(
      ...BERLIN,
      "BEGIN:VEVENT",
      "UID:weekly",
      "DTSTART;TZID=Europe/Berlin:20260316T090000",
      "DTEND;TZID=Europe/Berlin:20260316T093000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=5",
      "EXDATE;TZID=Europe/Berlin:20260323T090000",
      "SUMMARY:Stand-up",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:weekly",
      "RECURRENCE-ID;TZID=Europe/Berlin:20260406T090000",
      "DTSTART;TZID=Europe/Berlin:20260406T140000",
      "DTEND;TZID=Europe/Berlin:20260406T143000",
      "SUMMARY:Stand-up (moved)",
      "END:VEVENT",
    );
    const list = expandOccurrences(data, opts("2026-03-01T00:00:00Z", "2026-05-01T00:00:00Z"));
    expect(list.map((o) => o.start)).toEqual([
      "2026-03-16T08:00:00.000Z", // winter time, UTC+1
      "2026-03-30T07:00:00.000Z", // summer time, UTC+2
      "2026-04-06T12:00:00.000Z", // moved to 14:00
      "2026-04-13T07:00:00.000Z",
    ]);
    expect(list[2]!.summary).toBe("Stand-up (moved)");
    expect(list.every((o) => o.recurring)).toBe(true);
  });

  it("reads zones defined only inside the document, as some desktop apps write them", () => {
    const data = ics(
      "BEGIN:VTIMEZONE",
      "TZID:W. Europe Standard Time",
      "BEGIN:STANDARD",
      "DTSTART:16010101T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
      "END:STANDARD",
      "BEGIN:DAYLIGHT",
      "DTSTART:16010101T020000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
      "END:DAYLIGHT",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:win",
      "DTSTART;TZID=W. Europe Standard Time:20260715T090000",
      "DTEND;TZID=W. Europe Standard Time:20260715T100000",
      "END:VEVENT",
    );
    const [occ] = expandOccurrences(data, opts("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z"));
    expect(occ!.start).toBe("2026-07-15T07:00:00.000Z");
  });

  it("reads times without a zone in the person's own zone", () => {
    const data = ics("BEGIN:VEVENT", "UID:float", "DTSTART:20260715T090000", "DTEND:20260715T100000", "END:VEVENT");
    const [occ] = expandOccurrences(data, opts("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z", "America/New_York"));
    expect(occ!.start).toBe("2026-07-15T13:00:00.000Z");
  });

  it("reports the person's own answer to someone else's invitation", () => {
    const data = ics(
      "BEGIN:VEVENT",
      "UID:inv",
      "DTSTART:20260715T090000Z",
      "DTEND:20260715T100000Z",
      "ORGANIZER;CN=Bo:mailto:bo@example.com",
      "ATTENDEE;PARTSTAT=TENTATIVE:mailto:Hana@example.org",
      "END:VEVENT",
    );
    expect(expandOccurrences(data, opts("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z"))[0]!.myResponse).toBe("TENTATIVE");
  });

  it("refuses data that is not a calendar", () => {
    expect(() => expandOccurrences("hello", opts("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z"))).toThrow(IcalError);
  });
});

describe("buildEventIcs and eventDetail", () => {
  it("writes a new event that reads back the same", () => {
    const built = buildEventIcs(
      { ...base, recurrence: { freq: "WEEKLY", interval: 2, byDay: ["MO", "TH"], count: null, until: "2027-03-01", custom: false } },
      { uid: "u-1", me: ME, now: new Date("2026-12-01T10:00:00Z") },
    );
    expect(built.ics).toContain("DTSTART;TZID=Europe/Berlin:20261214T090000");
    expect(built.ics).toContain("BEGIN:VTIMEZONE");
    expect(built.ics).toMatch(/RRULE:FREQ=WEEKLY;.*UNTIL=20270301T225959Z/);
    expect(built.ics).toContain("TRIGGER:-PT15M");
    expect(built.ics).not.toContain("METHOD");
    expect(built.sequence).toBe(0);
    const detail = eventDetail(built.ics, { calendarId: "calendar", name: "u-1.ics", etag: '"1"', me: ME.email, zone: "UTC" });
    expect(detail).toMatchObject({
      uid: "u-1",
      summary: "Planning",
      location: "Room 2",
      description: "Bring numbers",
      start: "2026-12-14T09:00",
      end: "2026-12-14T10:00",
      timeZone: "Europe/Berlin",
      reminders: [15],
      isOrganizer: true,
      recurrence: { freq: "WEEKLY", interval: 2, byDay: ["MO", "TH"], count: null, until: "2027-03-01", custom: false },
    });
  });

  it("writes all-day events with an exclusive end date", () => {
    const built = buildEventIcs({ ...base, allDay: true, start: "2026-12-21", end: "2026-12-23" }, { uid: "u-2", me: ME });
    expect(built.ics).toContain("DTSTART;VALUE=DATE:20261221");
    expect(built.ics).toContain("DTEND;VALUE=DATE:20261224");
    const detail = eventDetail(built.ics, { calendarId: "c", name: "n", etag: "", me: ME.email, zone: "UTC" });
    expect(detail).toMatchObject({ allDay: true, start: "2026-12-21", end: "2026-12-23" });
  });

  it("keeps what other apps wrote when an event is changed, and counts the change", () => {
    const original = ics(
      "BEGIN:VEVENT",
      "UID:keep",
      "DTSTAMP:20261201T000000Z",
      "DTSTART:20261214T080000Z",
      "DTEND:20261214T090000Z",
      "SUMMARY:Old",
      "SEQUENCE:3",
      "X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER;VALUE=DATE-TIME:20261213T080000Z",
      "END:VALARM",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:-PT1H",
      "END:VALARM",
      "END:VEVENT",
    );
    const built = buildEventIcs({ ...base, reminders: [10] }, { uid: "ignored", existing: original, me: ME });
    expect(built.ics).toContain("UID:keep");
    expect(built.ics).toContain("X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC");
    expect(built.ics).toContain("TRIGGER;VALUE=DATE-TIME:20261213T080000Z");
    expect(built.ics).not.toContain("TRIGGER:-PT1H");
    expect(built.ics).toContain("TRIGGER:-PT10M");
    expect(built.ics).toContain("SEQUENCE:4");
    expect(built.sequence).toBe(4);
  });

  it("drops changed and skipped dates when the pattern changes", () => {
    const original = ics(
      "BEGIN:VEVENT",
      "UID:s",
      "DTSTART:20261214T080000Z",
      "DTEND:20261214T090000Z",
      "RRULE:FREQ=DAILY;COUNT=5",
      "EXDATE:20261215T080000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:s",
      "RECURRENCE-ID:20261216T080000Z",
      "DTSTART:20261216T100000Z",
      "DTEND:20261216T110000Z",
      "END:VEVENT",
    );
    const built = buildEventIcs(
      { ...base, timeZone: "UTC", start: "2026-12-14T08:00", end: "2026-12-14T09:00", recurrence: { freq: "WEEKLY", interval: 1, byDay: [], count: 3, until: null, custom: false } },
      { uid: "s", existing: original, me: ME },
    );
    expect(built.ics).not.toContain("EXDATE");
    expect(built.ics).not.toContain("RECURRENCE-ID");
    expect(parseCalendar(built.ics).getAllSubcomponents("vevent")).toHaveLength(1);
  });

  it("keeps a repeat rule written by another app when the person did not replace it", () => {
    const original = ics("BEGIN:VEVENT", "UID:c", "DTSTART:20261214T080000Z", "DTEND:20261214T090000Z", "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR", "END:VEVENT");
    const detail = eventDetail(original, { calendarId: "c", name: "n", etag: "", me: ME.email, zone: "UTC" });
    expect(detail.recurrence?.custom).toBe(true);
    const built = buildEventIcs({ ...base, timeZone: "UTC", start: "2026-12-14T08:00", end: "2026-12-14T09:00", recurrence: detail.recurrence }, { uid: "c", existing: original, me: ME });
    expect(built.ics).toContain("RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU,WE,TH,FR");
  });

  it("reads and writes 'the second Tuesday of every month'", () => {
    const built = buildEventIcs({ ...base, recurrence: { freq: "MONTHLY", interval: 1, byDay: ["2TU"], count: 6, until: null, custom: false } }, { uid: "m", me: ME });
    expect(built.ics).toContain("RRULE:FREQ=MONTHLY;COUNT=6;BYDAY=2TU");
    const detail = eventDetail(built.ics, { calendarId: "c", name: "n", etag: "", me: ME.email, zone: "UTC" });
    expect(detail.recurrence).toMatchObject({ freq: "MONTHLY", byDay: ["2TU"], count: 6, custom: false });
    expect(describeRecurrence(detail.recurrence!)).toBe("Every month on the second Tuesday, 6 times");
  });

  it("makes the person the organiser of an event with guests and keeps earlier answers", () => {
    const first = buildEventIcs({ ...base, attendees: [{ email: "bo@example.com", name: "Bo" }, { email: ME.email, name: "" }] }, { uid: "g", me: ME });
    expect(first.ics).toContain("ORGANIZER;CN=Hana:mailto:hana@example.org");
    expect(first.attendees).toEqual([{ email: "bo@example.com", name: "Bo" }]);
    const answered = first.ics.replace("PARTSTAT=NEEDS-ACTION", "PARTSTAT=ACCEPTED");
    const second = buildEventIcs({ ...base, summary: "Planning v2", attendees: [{ email: "bo@example.com", name: "Bo" }, { email: "cy@example.net", name: "" }] }, { uid: "g", existing: answered, me: ME });
    const detail = eventDetail(second.ics, { calendarId: "c", name: "n", etag: "", me: ME.email, zone: "UTC" });
    expect(detail.attendees).toEqual([
      { email: "bo@example.com", name: "Bo", partstat: "ACCEPTED" },
      { email: "cy@example.net", name: "", partstat: "NEEDS-ACTION" },
    ]);
    const third = buildEventIcs({ ...base, attendees: [{ email: "cy@example.net", name: "" }] }, { uid: "g", existing: second.ics, me: ME });
    expect(third.removed).toEqual([{ email: "bo@example.com", name: "Bo" }]);
    const none = buildEventIcs({ ...base, attendees: [] }, { uid: "g", existing: third.ics, me: ME });
    expect(none.ics).not.toContain("ORGANIZER");
    expect(none.ics).not.toContain("ATTENDEE");
  });

  it("leaves the guest list of someone else's event alone", () => {
    const invite = ics("BEGIN:VEVENT", "UID:o", "DTSTART:20261214T080000Z", "DTEND:20261214T090000Z", "ORGANIZER:mailto:bo@example.com", "ATTENDEE;PARTSTAT=ACCEPTED:mailto:hana@example.org", "END:VEVENT");
    const built = buildEventIcs({ ...base, attendees: [] }, { uid: "o", existing: invite, me: ME });
    expect(built.isOrganizer).toBe(false);
    expect(built.ics).toContain("ORGANIZER:mailto:bo@example.com");
    expect(built.ics).toContain("ATTENDEE;PARTSTAT=ACCEPTED:mailto:hana@example.org");
  });
});

describe("validateEventInput", () => {
  it("accepts a complete event", () => {
    expect(validateEventInput(base)).toMatchObject({ summary: "Planning", timeZone: "Europe/Berlin", reminders: [15] });
  });

  it("names every field that is wrong", () => {
    try {
      validateEventInput({ ...base, summary: " ", timeZone: "Mars/Base", end: "2026-12-13T10:00", attendees: [{ email: "not an address" }] });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect(Object.keys((err as HttpError).fields ?? {}).sort()).toEqual(["attendees", "end", "summary", "timeZone"]);
    }
  });

  it("refuses impossible dates and repeat settings", () => {
    expect(() => validateEventInput({ ...base, start: "2026-02-30T09:00" })).toThrow(HttpError);
    expect(() => validateEventInput({ ...base, recurrence: { freq: "HOURLY", interval: 1 } })).toThrow(HttpError);
    expect(() => validateEventInput({ ...base, recurrence: { freq: "DAILY", interval: 1, until: "2026-01-01" } })).toThrow(HttpError);
  });
});
