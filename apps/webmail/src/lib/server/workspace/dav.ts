import { randomBytes } from "node:crypto";
import { calendarQuery, fetchCalendarObjects, fetchCalendars, fetchVCards, getBasicAuthHeaders, makeCalendar } from "tsdav";
import type { CalendarInfo } from "@/lib/shared/workspace";
import { DEFAULT_CALENDAR_COLORS } from "@/lib/shared/workspace";
import { davUrl } from "../env";
import { HttpError } from "../errors";
import { uidOf } from "./ical";

/*
 * Talks CalDAV and CardDAV to the calendar server (Radicale) as the signed-in
 * person, with their own address and password from the webmail session.
 * Radicale checks the password with Dovecot, so it accepts exactly what the
 * mail server accepts. Every collection lives under /<address>/; the server
 * creates "calendar" and "contacts" there the first time someone signs in.
 */

export const DEFAULT_CALENDAR = "calendar";
export const DEFAULT_ADDRESS_BOOK = "contacts";
const TIMEOUT_MS = 20_000;

export interface Dav {
  base: string;
  home: string;
  address: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
}

const UNAVAILABLE = "The calendar server is not answering. Try again in a moment; if it continues, tell your administrator.";

/**
 * fetch for the calendar server: adds the sign-in, gives up after a while,
 * and turns the answers that mean "cannot continue" into errors the
 * interface can show. Other statuses are left to the caller.
 */
export function davFetch(headers: Record<string, string>, inner: typeof fetch = fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const merged = new Headers(init?.headers);
    for (const [k, v] of Object.entries(headers)) merged.set(k, v);
    let response: Response;
    try {
      response = await inner(input, { ...init, headers: merged, redirect: "manual", signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new HttpError(503, "calendar_unavailable", UNAVAILABLE);
    }
    if (response.status === 401) {
      throw new HttpError(503, "calendar_sign_in_failed", "The calendar server did not accept your sign-in. Wait a minute and try again; if it continues, tell your administrator.");
    }
    if (response.status === 403) {
      throw new HttpError(403, "calendar_forbidden", "The calendar server does not let you change that.");
    }
    if (response.status === 507) {
      throw new HttpError(507, "calendar_full", "There is no room left on the calendar server. Tell your administrator.");
    }
    if (response.status >= 500) throw new HttpError(503, "calendar_unavailable", UNAVAILABLE);
    return response;
  }) as typeof fetch;
}

/**
 * `clientIp` is the browser's address. Radicale passes it on to Dovecot,
 * whose growing delay after failed sign-ins then applies to that browser
 * instead of to webmail's own address, which every webmail user shares.
 */
export function davFor(session: { address: string; password: string }, clientIp?: string, inner?: typeof fetch): Dav {
  const base = davUrl();
  const address = session.address.toLowerCase();
  const headers = getBasicAuthHeaders({ username: address, password: session.password }) as Record<string, string>;
  if (clientIp && clientIp !== "unknown" && /^[0-9a-fA-F:.]{2,45}$/.test(clientIp)) headers["x-remote-addr"] = clientIp;
  return { base, home: `${base}/${encodeURIComponent(address)}/`, address, headers: {}, fetch: davFetch(headers, inner) };
}

/** Collection and object names come from the server or the browser; they never contain a path. */
export function checkName(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[^/\\\u0000-\u001f\u007f]{1,255}$/.test(value) || value === "." || value === "..") {
    throw new HttpError(400, "invalid_request", `That ${what} reference is not valid.`);
  }
  return value;
}

export function lastSegment(url: string): string {
  const parts = new URL(url, "http://x").pathname.split("/").filter(Boolean);
  try {
    return decodeURIComponent(parts[parts.length - 1] ?? "");
  } catch {
    return parts[parts.length - 1] ?? "";
  }
}

export function collectionUrl(dav: Dav, id: string): string {
  return `${dav.home}${encodeURIComponent(checkName(id, "calendar"))}/`;
}

export function objectUrl(dav: Dav, collection: string, name: string): string {
  return `${collectionUrl(dav, collection)}${encodeURIComponent(checkName(name, "item"))}`;
}

export function newObjectName(extension: "ics" | "vcf"): { uid: string; name: string } {
  const hex = randomBytes(16).toString("hex");
  const uid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { uid, name: `${uid}.${extension}` };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normaliseColor(value: unknown): string | null {
  const m = typeof value === "string" ? /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim()) : null;
  return m ? `#${m[1]!.toLowerCase()}` : null;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v._cdata === "string") return v._cdata;
    if (typeof v._text === "string") return v._text;
  }
  return "";
}

/* -------------------------------- Calendars -------------------------------- */

/** A calendar without a colour of its own always gets the same one. */
function fallbackColor(id: string): string {
  if (id === DEFAULT_CALENDAR) return DEFAULT_CALENDAR_COLORS[0]!;
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return DEFAULT_CALENDAR_COLORS[1 + (hash % (DEFAULT_CALENDAR_COLORS.length - 1))]!;
}

async function fetchEventCalendars(dav: Dav): Promise<CalendarInfo[]> {
  const calendars = await fetchCalendars({
    account: { accountType: "caldav", serverUrl: dav.base, rootUrl: `${dav.base}/`, homeUrl: dav.home },
    headers: dav.headers,
    fetch: dav.fetch,
  });
  return calendars
    .filter((c) => !c.components || c.components.length === 0 || c.components.includes("VEVENT"))
    .map((c) => {
      const id = lastSegment(c.url);
      const name = typeof c.displayName === "string" && c.displayName.trim() ? c.displayName.trim() : id === DEFAULT_CALENDAR ? "Calendar" : id;
      return { id, name, color: normaliseColor(c.calendarColor) ?? fallbackColor(id) };
    })
    .sort((a, b) => (a.id === DEFAULT_CALENDAR ? -1 : b.id === DEFAULT_CALENDAR ? 1 : a.name.localeCompare(b.name)));
}

/** Every calendar of the person that can hold events. Makes one if there are none. */
export async function listCalendars(dav: Dav): Promise<CalendarInfo[]> {
  const found = await fetchEventCalendars(dav);
  if (found.length > 0) return found;
  await createCalendar(dav, "Calendar", DEFAULT_CALENDAR_COLORS[0]!, DEFAULT_CALENDAR);
  return fetchEventCalendars(dav);
}

export async function createCalendar(dav: Dav, name: string, color: string, id = randomBytes(8).toString("hex")): Promise<CalendarInfo> {
  const responses = await makeCalendar({
    url: collectionUrl(dav, id),
    props: {
      "d:displayname": name,
      "ca:calendar-color": color,
      "c:supported-calendar-component-set": { "c:comp": { _attributes: { name: "VEVENT" } } },
    },
    headers: dav.headers,
    fetch: dav.fetch,
  });
  if (responses.some((r) => r.status && r.status >= 400 && r.status !== 405)) {
    throw new HttpError(400, "calendar_not_created", "The calendar could not be created. Try a different name.");
  }
  return { id, name, color };
}

export async function updateCalendar(dav: Dav, id: string, name: string, color: string): Promise<void> {
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<d:propertyupdate xmlns:d="DAV:" xmlns:ca="http://apple.com/ns/ical/"><d:set><d:prop>` +
    `<d:displayname>${escapeXml(name)}</d:displayname><ca:calendar-color>${escapeXml(color)}</ca:calendar-color>` +
    `</d:prop></d:set></d:propertyupdate>`;
  const res = await dav.fetch(collectionUrl(dav, id), { method: "PROPPATCH", headers: { "content-type": "application/xml; charset=utf-8" }, body });
  if (res.status === 404) throw new HttpError(404, "calendar_not_found", "That calendar no longer exists.");
  if (!res.ok) throw new HttpError(400, "calendar_not_saved", "The calendar could not be changed.");
}

export async function deleteCollection(dav: Dav, id: string): Promise<void> {
  const res = await dav.fetch(collectionUrl(dav, id), { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new HttpError(400, "calendar_not_deleted", "The calendar could not be deleted.");
}

/* --------------------------------- Objects --------------------------------- */

export interface StoredObject {
  collection: string;
  name: string;
  etag: string;
  data: string;
}

/** Every event object in a calendar that touches the time range. */
export async function eventsInRange(dav: Dav, calendarId: string, from: Date, to: Date): Promise<StoredObject[]> {
  const objects = await fetchCalendarObjects({
    calendar: { url: collectionUrl(dav, calendarId) },
    timeRange: { start: from.toISOString(), end: to.toISOString() },
    urlFilter: (url) => !url.endsWith("/"),
    headers: dav.headers,
    fetch: dav.fetch,
  });
  return objects
    .filter((o) => typeof o.data === "string" && o.data.length > 0)
    .map((o) => ({ collection: calendarId, name: lastSegment(o.url), etag: o.etag ?? "", data: o.data as string }));
}

export async function getObject(dav: Dav, collection: string, name: string): Promise<StoredObject> {
  const res = await dav.fetch(objectUrl(dav, collection, name), { method: "GET" });
  if (res.status === 404) throw new HttpError(404, "not_found", "That item no longer exists. It may have been deleted on another device.");
  if (!res.ok) throw new HttpError(502, "calendar_error", "The calendar server could not return that item.");
  return { collection, name, etag: res.headers.get("etag") ?? "", data: await res.text() };
}

/**
 * Stores an object. A new one must not overwrite anything (If-None-Match),
 * a changed one must still be the version the person opened (If-Match), so
 * an edit made on a phone in the meantime is never silently lost.
 */
export async function putObject(dav: Dav, collection: string, name: string, data: string, contentType: "text/calendar" | "text/vcard", etag: string | null): Promise<string> {
  const headers: Record<string, string> = { "content-type": `${contentType}; charset=utf-8` };
  if (etag === null) headers["if-none-match"] = "*";
  else if (etag) headers["if-match"] = etag;
  const res = await dav.fetch(objectUrl(dav, collection, name), { method: "PUT", headers, body: data });
  if (res.status === 412) {
    throw new HttpError(409, "changed_elsewhere", "This was changed on another device while you were editing. Close it, open it again and redo your change.");
  }
  if (res.status === 404 || res.status === 409) throw new HttpError(404, "collection_not_found", "That calendar or address book no longer exists.");
  if (res.status === 413) throw new HttpError(413, "too_large", "That is too large to save.");
  if (!res.ok) throw new HttpError(400, "not_saved", "The calendar server refused to save this. Check the details and try again.");
  return res.headers.get("etag") ?? "";
}

export async function deleteObject(dav: Dav, collection: string, name: string, etag?: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (etag) headers["if-match"] = etag;
  const res = await dav.fetch(objectUrl(dav, collection, name), { method: "DELETE", headers });
  if (res.status === 412) {
    throw new HttpError(409, "changed_elsewhere", "This was changed on another device. Open it again before deleting it.");
  }
  if (!res.ok && res.status !== 404) throw new HttpError(400, "not_deleted", "The calendar server could not delete this.");
}

/** Finds an event by its UID in any of the person's calendars. */
export async function findEventByUid(dav: Dav, uid: string, calendars?: CalendarInfo[]): Promise<StoredObject | null> {
  if (!uid) return null;
  for (const cal of calendars ?? (await listCalendars(dav))) {
    const responses = await calendarQuery({
      url: collectionUrl(dav, cal.id),
      props: { "d:getetag": {}, "c:calendar-data": {} },
      filters: {
        "comp-filter": {
          _attributes: { name: "VCALENDAR" },
          "comp-filter": {
            _attributes: { name: "VEVENT" },
            "prop-filter": { _attributes: { name: "UID" }, "text-match": { _attributes: { collation: "i;octet" }, _text: uid } },
          },
        },
      },
      depth: "1",
      headers: dav.headers,
      fetch: dav.fetch,
    });
    for (const r of responses) {
      const data = textOf(r.props?.calendarData);
      if (!r.href || r.href.endsWith("/") || !data) continue;
      // CalDAV's text-match is a substring match: "-" would find every event.
      if (uidOf(data) !== uid) continue;
      return { collection: cal.id, name: lastSegment(r.href), etag: textOf(r.props?.getetag), data };
    }
  }
  return null;
}

/* ------------------------------- Address book ------------------------------ */

/** Makes sure the address book exists; the server normally creates it on first sign-in. */
export async function ensureAddressBook(dav: Dav): Promise<void> {
  const url = collectionUrl(dav, DEFAULT_ADDRESS_BOOK);
  const probe = await dav.fetch(url, {
    method: "PROPFIND",
    headers: { depth: "0", "content-type": "application/xml; charset=utf-8" },
    body: `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`,
  });
  if (probe.status !== 404) return;
  const res = await dav.fetch(url, {
    method: "MKCOL",
    headers: { "content-type": "application/xml; charset=utf-8" },
    body:
      `<?xml version="1.0" encoding="utf-8"?><d:mkcol xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:set><d:prop>` +
      `<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>Contacts</d:displayname>` +
      `</d:prop></d:set></d:mkcol>`,
  });
  if (!res.ok && res.status !== 405) throw new HttpError(503, "contacts_unavailable", "Your address book could not be opened. Try again in a moment.");
}

export async function listCards(dav: Dav): Promise<StoredObject[]> {
  await ensureAddressBook(dav);
  const cards = await fetchVCards({
    addressBook: { url: collectionUrl(dav, DEFAULT_ADDRESS_BOOK) },
    urlFilter: (url) => !url.endsWith("/"),
    headers: dav.headers,
    fetch: dav.fetch,
  });
  return cards
    .filter((c) => typeof c.data === "string" && c.data.length > 0)
    .map((c) => ({ collection: DEFAULT_ADDRESS_BOOK, name: lastSegment(c.url), etag: c.etag ?? "", data: c.data as string }));
}
