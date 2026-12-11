import { mergeSuggestions } from "@/lib/shared/suggest";
import { accountHeaders } from "./api";
import type { ContactSuggestion } from "@/lib/shared/types";

/**
 * Where address suggestions come from. Each source is asked in parallel and
 * the answers are merged; a source that fails or is slow simply contributes
 * nothing. New sources (such as the address book) are added to SOURCES.
 */
export interface SuggestionSource {
  id: string;
  /** Resolves to the source's matches, or null when it has nothing to say this time. */
  fetch: (query: string, signal: AbortSignal) => Promise<ContactSuggestion[] | null>;
}

/** Keeps only well-formed entries; a source's answer is not trusted to have the right shape. */
export function cleanEntries(value: unknown): ContactSuggestion[] {
  const list = Array.isArray(value) ? value : typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : [];
  return list
    .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
    .map((x) => ({
      name: typeof x.name === "string" ? x.name.slice(0, 200) : "",
      email: typeof x.email === "string" ? x.email.trim().slice(0, 254) : "",
      ...(typeof x.score === "number" && Number.isFinite(x.score) ? { score: x.score } : {}),
    }))
    .filter((x) => /^[^\s@<>,;"]+@[^\s@<>,;"]+$/.test(x.email))
    .slice(0, 50);
}

async function getJson(url: string, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { headers: { accept: "application/json", ...accountHeaders() }, credentials: "same-origin", cache: "no-store", signal });
  if (!response.ok) return { status: response.status, body: null };
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** People you have written to and heard from, from this mailbox's own history. */
export const historySource: SuggestionSource = {
  id: "history",
  async fetch(query, signal) {
    const { body } = await getJson(`/mailapi/suggest?q=${encodeURIComponent(query)}`, signal);
    return body ? cleanEntries(body) : null;
  },
};

/** Statuses meaning "this server has no address book": stop asking until the page is reloaded. */
const ABSENT = new Set([404, 405, 501]);
let addressBookMissing = false;

/** The address book, when this server has one. Absent servers answer 404 and are not asked again. */
export const addressBookSource: SuggestionSource = {
  id: "address-book",
  async fetch(query, signal) {
    if (addressBookMissing) return null;
    const { status, body } = await getJson(`/mailapi/workspace/contacts/suggest?q=${encodeURIComponent(query)}`, signal);
    if (ABSENT.has(status)) {
      addressBookMissing = true;
      return null;
    }
    // Its own scores, if any, are on another scale; address-book entries share one fixed rank instead.
    return body ? cleanEntries(body).map(({ name, email }) => ({ name, email })) : null;
  },
};

export const SOURCES: SuggestionSource[] = [historySource, addressBookSource];

/** Asks every source and merges what comes back. Never rejects, except when aborted. */
export async function fetchSuggestions(query: string, signal: AbortSignal, exclude: string[], sources: SuggestionSource[] = SOURCES): Promise<ContactSuggestion[]> {
  const answers = await Promise.all(sources.map((s) => s.fetch(query, signal).catch(() => null)));
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  return mergeSuggestions(
    answers.filter((a): a is ContactSuggestion[] => a !== null),
    query,
    { limit: 8, exclude },
  );
}

/** Asks the history index to bring itself up to date, so the first letters typed get answers quickly. */
export function warmSuggestions(): void {
  void fetch("/mailapi/suggest?q=", { headers: accountHeaders(), credentials: "same-origin", cache: "no-store" }).catch(() => {});
}
