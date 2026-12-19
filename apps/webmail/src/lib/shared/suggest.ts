import { formatAddress } from "./format";
import type { ContactSuggestion } from "./types";

/**
 * Ranking for address suggestions in the To, Cc and Bcc fields. People you
 * write to count for much more than people who write to you, and recent
 * contact counts for more than old. Used on the server for the history index
 * and in the browser to merge in other sources such as the address book.
 */

export interface ContactStats {
  email: string;
  name: string;
  /** Messages you sent that included this address. */
  sent: number;
  /** Milliseconds since 1970 of the latest of those, 0 if none. */
  lastSent: number;
  /** Messages received from this address. */
  received: number;
  lastReceived: number;
}

export const SENT_WEIGHT = 4;
export const RECEIVED_WEIGHT = 1;
export const HALF_LIFE_DAYS = 45;
/** Where an address-book entry you have never exchanged mail with ranks: below recent contacts, above stale ones. */
export const ADDRESS_BOOK_SCORE = 0.75;
const DAY_MS = 24 * 60 * 60 * 1000;

function decay(lastMs: number, now: number): number {
  if (!(lastMs > 0)) return 0;
  const ageDays = Math.max(0, now - lastMs) / DAY_MS;
  return 0.5 ** (ageDays / HALF_LIFE_DAYS);
}

/** How likely you are to want this address. Counts grow slowly (log) so one busy thread does not swamp everything. */
export function contactScore(c: ContactStats, now: number): number {
  const sent = SENT_WEIGHT * Math.log2(1 + Math.max(0, c.sent)) * decay(c.lastSent, now);
  const received = RECEIVED_WEIGHT * Math.log2(1 + Math.max(0, c.received)) * decay(c.lastReceived, now);
  // A tiny floor keeps very old contacts findable, in order of how much you dealt with them.
  return sent + received + 0.001 * (c.sent * SENT_WEIGHT + c.received * RECEIVED_WEIGHT);
}

/** Lower case without accents, so "zoe" finds "Zoë". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * How well an entry matches what was typed, or null for no match. Every word
 * typed must match. 0: the start of the address or of a word of the name.
 * 1: the start of a later part of the address (after a dot, dash or the @).
 * 2: anywhere in the address or name.
 */
export function matchTier(entry: { name: string; email: string }, query: string): 0 | 1 | 2 | null {
  const words = fold(query).trim().split(/[\s,;<>"]+/).filter(Boolean);
  if (words.length === 0) return null;
  const email = fold(entry.email);
  const name = fold(entry.name);
  const nameWords = name.split(/[\s.,'"()-]+/).filter(Boolean);
  const emailParts = email.split(/[._+@-]+/).filter(Boolean);
  let worst: 0 | 1 | 2 = 0;
  for (const w of words) {
    let tier: 0 | 1 | 2 | null = null;
    if (email.startsWith(w) || nameWords.some((n) => n.startsWith(w)) || name.startsWith(w)) tier = 0;
    else if (emailParts.some((p) => p.startsWith(w))) tier = 1;
    else if (email.includes(w) || name.includes(w)) tier = 2;
    if (tier === null) return null;
    if (tier > worst) worst = tier;
  }
  return worst;
}

function byTierThenScore(query: string) {
  return (a: ContactSuggestion, b: ContactSuggestion) =>
    (matchTier(a, query) ?? 3) - (matchTier(b, query) ?? 3) || (b.score ?? 0) - (a.score ?? 0) || a.email.localeCompare(b.email);
}

/** The best matches from your history, best first. */
export function rankContacts(list: ContactStats[], query: string, now: number, limit = 8): ContactSuggestion[] {
  return list
    .filter((c) => matchTier(c, query) !== null)
    .map((c) => ({ name: c.name, email: c.email, score: contactScore(c, now) }))
    .sort(byTierThenScore(query))
    .slice(0, limit);
}

/**
 * Combines suggestions from several sources (history, address book), one
 * entry per address. An address in both keeps its history score and the
 * address book's name if history has none. Addresses already in the field
 * are left out.
 */
export function mergeSuggestions(sources: ContactSuggestion[][], query: string, options: { limit?: number; exclude?: string[] } = {}): ContactSuggestion[] {
  const exclude = new Set((options.exclude ?? []).map((e) => e.toLowerCase()));
  const merged = new Map<string, ContactSuggestion>();
  for (const source of sources) {
    for (const item of source) {
      const email = typeof item?.email === "string" ? item.email.trim() : "";
      if (!email || !email.includes("@") || exclude.has(email.toLowerCase())) continue;
      const key = email.toLowerCase();
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const score = typeof item.score === "number" && Number.isFinite(item.score) ? item.score : ADDRESS_BOOK_SCORE;
      const existing = merged.get(key);
      if (!existing) merged.set(key, { name, email, score });
      else merged.set(key, { email: existing.email, name: existing.name || name, score: Math.max(existing.score ?? 0, score) });
    }
  }
  return [...merged.values()]
    .filter((s) => matchTier(s, query) !== null)
    .sort(byTierThenScore(query))
    .slice(0, options.limit ?? 8);
}

/** Senders that cannot be written back to are not worth suggesting. */
export function isAutomatedAddress(email: string): boolean {
  const local = email.slice(0, email.lastIndexOf("@")).toLowerCase();
  return /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?-?noreply)([+._-]|$)/.test(local);
}

/** The recipient being typed: the text after the last comma or semicolon. */
export function currentToken(value: string): { start: number; token: string } {
  const cut = Math.max(value.lastIndexOf(","), value.lastIndexOf(";"));
  const start = cut + 1;
  return { start, token: value.slice(start).trim() };
}

/** Addresses already written in a recipient field, lower case. */
export function addressesIn(value: string): string[] {
  return [...value.matchAll(/[^\s<>,;"]+@[^\s<>,;"]+/g)].map((m) => m[0].toLowerCase());
}

/** Puts a chosen suggestion in place of the text being typed, ready for the next one. */
export function applySuggestion(value: string, suggestion: { name: string; email: string }): string {
  const { start } = currentToken(value);
  const before = value.slice(0, start).replace(/\s*$/, "");
  // formatAddress quotes a name with a comma or other punctuation, or it would read as two addresses.
  const label = formatAddress({ name: suggestion.name.replace(/[\r\n]+/g, " ").trim(), address: suggestion.email.trim() });
  return `${before ? `${before} ` : ""}${label}, `;
}
