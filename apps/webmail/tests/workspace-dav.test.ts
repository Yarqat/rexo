import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "@/lib/server/errors";
import { checkName, davFor, findEventByUid, listCalendars, listCards, objectUrl, putObject } from "@/lib/server/workspace/dav";

interface Seen {
  method: string;
  url: string;
  headers: Headers;
  body: string;
}

let seen: Seen[] = [];
let answer: (req: Seen) => Response = () => new Response("", { status: 200 });

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req: Seen = { method: init?.method ?? "GET", url: String(input), headers: new Headers(init?.headers), body: typeof init?.body === "string" ? init.body : "" };
  seen.push(req);
  return answer(req);
}) as typeof fetch;

const SESSION = { address: "Hana@Example.org", password: "s3cret pass" };
const saved = process.env.REXO_DAV_URL;
beforeEach(() => {
  process.env.REXO_DAV_URL = "http://radicale.test:5232/";
  seen = [];
  answer = () => new Response("", { status: 200 });
});
afterEach(() => {
  if (saved === undefined) delete process.env.REXO_DAV_URL;
  else process.env.REXO_DAV_URL = saved;
});

function multistatus(...responses: string[]): Response {
  return new Response(`<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:ICAL="http://apple.com/ns/ical/">${responses.join("")}</multistatus>`, {
    status: 207,
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
}

describe("davFor", () => {
  it("signs in as the mailbox, lower-cased, and passes the browser's address on", async () => {
    const dav = davFor(SESSION, "203.0.113.25", fakeFetch);
    expect(dav.home).toBe("http://radicale.test:5232/hana%40example.org/");
    await dav.fetch(dav.home, { method: "GET" });
    expect(seen[0]!.headers.get("authorization")).toBe(`Basic ${Buffer.from("hana@example.org:s3cret pass").toString("base64")}`);
    expect(seen[0]!.headers.get("x-remote-addr")).toBe("203.0.113.25");
    await davFor(SESSION, "not an address\r\nX: y", fakeFetch).fetch(dav.home);
    expect(seen[1]!.headers.get("x-remote-addr")).toBeNull();
  });

  it("turns a refused sign-in and an unreachable server into clear errors", async () => {
    answer = () => new Response("", { status: 401 });
    const dav = davFor(SESSION, undefined, fakeFetch);
    await expect(dav.fetch(dav.home)).rejects.toMatchObject({ status: 503, code: "calendar_sign_in_failed" });
    answer = () => {
      throw new TypeError("fetch failed");
    };
    await expect(dav.fetch(dav.home)).rejects.toMatchObject({ status: 503, code: "calendar_unavailable" });
    answer = () => new Response("", { status: 403 });
    await expect(dav.fetch(dav.home)).rejects.toMatchObject({ status: 403 });
  });

  it("never lets a name become a path", () => {
    const dav = davFor(SESSION, undefined, fakeFetch);
    expect(objectUrl(dav, "calendar", "a b@c.ics")).toBe("http://radicale.test:5232/hana%40example.org/calendar/a%20b%40c.ics");
    for (const bad of ["../x", "..", "a/b", "", "a\\b", "x\u0000"]) expect(() => checkName(bad, "item")).toThrow(HttpError);
  });
});

describe("writing objects", () => {
  it("creates without overwriting and changes only the version that was opened", async () => {
    const dav = davFor(SESSION, undefined, fakeFetch);
    answer = () => new Response("", { status: 201, headers: { etag: '"e2"' } });
    expect(await putObject(dav, "calendar", "x.ics", "DATA", "text/calendar", null)).toBe('"e2"');
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.headers.get("if-none-match")).toBe("*");
    expect(seen[0]!.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    await putObject(dav, "contacts", "x.vcf", "DATA", "text/vcard", '"e1"');
    expect(seen[1]!.headers.get("if-match")).toBe('"e1"');
    answer = () => new Response("", { status: 412 });
    await expect(putObject(dav, "calendar", "x.ics", "DATA", "text/calendar", '"old"')).rejects.toMatchObject({ status: 409, code: "changed_elsewhere" });
  });
});

describe("reading collections", () => {
  it("lists event calendars with names and colours, the main one first", async () => {
    answer = (req) => {
      if (req.method === "PROPFIND" && req.url.endsWith("/hana%40example.org/")) {
        return multistatus(
          `<response><href>/hana%40example.org/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
          `<response><href>/hana%40example.org/work/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Work</displayname><ICAL:calendar-color>#E03170FF</ICAL:calendar-color><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
          `<response><href>/hana%40example.org/calendar/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Calendar</displayname><C:supported-calendar-component-set><C:comp name="VEVENT"/><C:comp name="VTODO"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
          `<response><href>/hana%40example.org/tasks/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Tasks</displayname><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
        );
      }
      return multistatus();
    };
    const calendars = await listCalendars(davFor(SESSION, undefined, fakeFetch));
    expect(calendars).toEqual([
      { id: "calendar", name: "Calendar", color: "#2f5bea" },
      { id: "work", name: "Work", color: "#e03170" },
    ]);
  });

  const eventResponse = (name: string, uid: string) =>
    `<response><href>/hana%40example.org/calendar/${name}</href><propstat><prop><getetag>"7"</getetag><C:calendar-data>BEGIN:VCALENDAR&#13;\nVERSION:2.0&#13;\nPRODID:-//Example//EN&#13;\nBEGIN:VEVENT&#13;\nUID:${uid}&#13;\nDTSTAMP:20261201T090000Z&#13;\nDTSTART:20261210T090000Z&#13;\nEND:VEVENT&#13;\nEND:VCALENDAR</C:calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;

  it("finds an event by its UID", async () => {
    answer = (req) => (req.method === "REPORT" ? multistatus(eventResponse("abc.ics", "meet-1@example.com")) : multistatus());
    const found = await findEventByUid(davFor(SESSION, undefined, fakeFetch), "meet-1@example.com", [{ id: "calendar", name: "Calendar", color: "#000000" }]);
    expect(found).toMatchObject({ collection: "calendar", name: "abc.ics", etag: '"7"' });
    expect(found!.data).toContain("BEGIN:VCALENDAR");
    const report = seen.find((s) => s.method === "REPORT")!;
    expect(report.body).toContain("meet-1@example.com");
    expect(report.body).toContain('name="UID"');
  });

  it("ignores events whose UID only contains the one asked for", async () => {
    // CalDAV's text-match finds substrings, so a UID of "-" matches nearly everything.
    answer = (req) => (req.method === "REPORT" ? multistatus(eventResponse("other.ics", "1b2c-3d4e@example.org")) : multistatus());
    const found = await findEventByUid(davFor(SESSION, undefined, fakeFetch), "-", [{ id: "calendar", name: "Calendar", color: "#000000" }]);
    expect(found).toBeNull();
  });

  it("creates the address book when the server has none", async () => {
    answer = (req) => (req.method === "PROPFIND" ? new Response("", { status: 404 }) : req.method === "MKCOL" ? new Response("", { status: 201 }) : multistatus());
    expect(await listCards(davFor(SESSION, undefined, fakeFetch))).toEqual([]);
    const mkcol = seen.find((s) => s.method === "MKCOL")!;
    expect(mkcol.url).toBe("http://radicale.test:5232/hana%40example.org/contacts/");
    expect(mkcol.body).toContain("<card:addressbook/>");
  });
});
