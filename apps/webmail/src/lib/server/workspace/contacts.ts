import type { Contact, ContactInput, ImportResult } from "@/lib/shared/workspace";
import { HttpError } from "../errors";
import { checkName, DEFAULT_ADDRESS_BOOK, type Dav, davFor, deleteObject, getObject, listCards, newObjectName, putObject } from "./dav";
import { buildVCard, cleanContact, parseVCard, splitVCards } from "./vcard";

/*
 * The address book: one per mailbox ("contacts" on the calendar server),
 * shared with phones and desktop apps over CardDAV.
 */

interface SessionLike {
  id?: string;
  address: string;
  password: string;
}

const CACHE_MS = 60_000;
const MAX_CACHED = 500;
const holder = globalThis as typeof globalThis & { __rexoContactsCache?: Map<string, { at: number; contacts: Contact[] }> };

function cache(): Map<string, { at: number; contacts: Contact[] }> {
  holder.__rexoContactsCache ??= new Map();
  return holder.__rexoContactsCache;
}

// Keyed by session as well as address: the cache must never answer for a
// password that has since stopped working.
function cacheKey(session: SessionLike): string {
  return `${session.id ?? ""}\n${session.address.toLowerCase()}`;
}

export function forgetContacts(session: SessionLike): void {
  cache().delete(cacheKey(session));
}

/** Reads every card in the address book. Cards that cannot be read are left out, not fatal. */
export async function loadContacts(session: SessionLike, dav: Dav = davFor(session)): Promise<Contact[]> {
  const key = cacheKey(session);
  const hit = cache().get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.contacts;
  const cards = await listCards(dav);
  const contacts: Contact[] = [];
  for (const card of cards) {
    try {
      const parsed = parseVCard(card.data);
      contacts.push({ ...parsed, name: card.name, etag: card.etag });
    } catch {
      // Written by another app in a form this one cannot read; it stays on the server untouched.
    }
  }
  contacts.sort((a, b) => sortName(a).localeCompare(sortName(b), undefined, { sensitivity: "base" }));
  if (cache().size >= MAX_CACHED) cache().delete(cache().keys().next().value as string);
  cache().set(key, { at: Date.now(), contacts });
  return contacts;
}

export function sortName(c: ContactInput): string {
  return (c.fullName || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.organization || c.emails[0]?.value || "").trim();
}

function fold(value: string): string {
  return value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** True when every word of the query appears in the contact's name, addresses, phones, company or groups. */
export function contactMatches(c: ContactInput, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold([c.fullName, c.firstName, c.lastName, c.organization, c.title, ...c.emails.map((e) => e.value), ...c.phones.map((p) => p.value), ...c.groups].join(" "));
  return words.every((w) => hay.includes(w));
}

/**
 * Address-book entries for recipient suggestions: one per email address,
 * best matches first (name or address starting with the query).
 */
export function suggestionsFrom(contacts: ContactInput[], query: string, limit = 10): Array<{ name: string; email: string }> {
  const q = fold(query.trim());
  if (!q) return [];
  const scored: Array<{ name: string; email: string; score: number }> = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    const name = sortName(c);
    for (const e of c.emails) {
      const email = e.value.toLowerCase();
      if (seen.has(email)) continue;
      const n = fold(name);
      const parts = [n, ...n.split(/\s+/), email, ...fold(c.groups.join(" ")).split(/\s+/)];
      let score = 0;
      if (email.startsWith(q) || n.startsWith(q)) score = 3;
      else if (parts.some((p) => p.startsWith(q))) score = 2;
      else if (n.includes(q) || email.includes(q)) score = 1;
      if (score === 0) continue;
      seen.add(email);
      scored.push({ name: c.fullName || [c.firstName, c.lastName].filter(Boolean).join(" "), email, score });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, email }) => ({ name, email }));
}

/**
 * The address book as a source of recipient suggestions for compose.
 * Returns at most 10 entries; an empty query returns nothing.
 */
export async function searchAddressBook(session: SessionLike, query: string, clientIp?: string): Promise<{ name: string; email: string }[]> {
  if (!query.trim()) return [];
  return suggestionsFrom(await loadContacts(session, davFor(session, clientIp)), query.slice(0, 200));
}

export async function saveContact(session: SessionLike, input: ContactInput, target?: { name: string; etag: string }, dav: Dav = davFor(session)): Promise<Contact> {
  let existing: string | undefined;
  let uid: string;
  let name: string;
  if (target) {
    name = checkName(target.name, "contact");
    const stored = await getObject(dav, DEFAULT_ADDRESS_BOOK, name);
    if (target.etag && stored.etag && target.etag !== stored.etag) {
      throw new HttpError(409, "changed_elsewhere", "This contact was changed on another device while you were editing. Close it, open it again and redo your change.");
    }
    existing = stored.data;
    try {
      uid = parseVCard(existing).uid || newObjectName("vcf").uid;
    } catch {
      uid = newObjectName("vcf").uid;
      existing = undefined;
    }
  } else {
    ({ uid, name } = newObjectName("vcf"));
  }
  const card = buildVCard(input, { uid, existing });
  const etag = await putObject(dav, DEFAULT_ADDRESS_BOOK, name, card, "text/vcard", target ? target.etag || "" : null);
  forgetContacts(session);
  return { ...parseVCard(card), name, etag };
}

export async function deleteContact(session: SessionLike, name: string, etag: string, dav: Dav = davFor(session)): Promise<void> {
  await deleteObject(dav, DEFAULT_ADDRESS_BOOK, checkName(name, "contact"), etag || undefined);
  forgetContacts(session);
}

export const MAX_IMPORT = 5000;

/** Adds contacts to the address book, a few at a time. Each one is a new card. */
export async function importContacts(session: SessionLike, items: Array<{ input: ContactInput; original?: string }>, dav: Dav = davFor(session)): Promise<ImportResult> {
  if (items.length > MAX_IMPORT) throw new HttpError(413, "too_many_contacts", `A file can hold at most ${MAX_IMPORT} contacts. Split it and import the parts one by one.`);
  let imported = 0;
  let skipped = 0;
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const { uid, name } = newObjectName("vcf");
      try {
        // A card from a file keeps what this app does not edit (photos, web
        // addresses); it gets a new identity so it never replaces an existing card.
        await putObject(dav, DEFAULT_ADDRESS_BOOK, name, buildVCard(item.input, { uid, existing: item.original }), "text/vcard", null);
        imported += 1;
      } catch (err) {
        if (err instanceof HttpError && err.status === 503) throw err;
        skipped += 1;
      }
    }
  };
  try {
    await Promise.all([worker(), worker(), worker(), worker()]);
  } finally {
    forgetContacts(session);
  }
  return { imported, skipped };
}

/** Reads a vCard file into importable items. */
export function itemsFromVCardFile(textData: string): { items: Array<{ input: ContactInput; original: string }>; unusable: number } {
  const items: Array<{ input: ContactInput; original: string }> = [];
  let unusable = 0;
  for (const block of splitVCards(textData)) {
    try {
      // The card gets a new identity on import, so its own UID is not used.
      items.push({ input: cleanContact(parseVCard(block), false), original: block });
    } catch {
      unusable += 1;
    }
  }
  return { items, unusable };
}
