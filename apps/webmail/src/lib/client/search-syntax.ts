/**
 * Search words shown as chips above the results. The server has the final
 * say on what a search means (`/mailapi/search/parse`); this reads the same
 * syntax in the browser so chips appear at once, and puts a query back
 * together when one chip is removed.
 */
import type { SearchTerm } from "./mail-types";

const FIELDS = new Set(["from", "to", "cc", "subject", "has", "is", "label", "before", "after", "larger"]);

/** Splits a query into terms: `from:x`, `"a phrase"`, `-word` and plain words. Unknown `x:` stays a plain word. */
export function parseSearch(query: string): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const pattern = /(-?)(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/gi;
  for (const m of query.matchAll(pattern)) {
    const negated = m[1] === "-";
    const field = m[2]?.toLowerCase();
    const quoted = m[3];
    const bare = m[4] ?? "";
    if (field && FIELDS.has(field)) {
      const value = quoted ?? bare;
      if (value) terms.push({ field, value, negated });
      continue;
    }
    const value = field ? `${m[2]}:${quoted ?? bare}` : (quoted ?? bare);
    if (!value) continue;
    terms.push({ field: quoted !== undefined && !field ? "phrase" : "text", value, negated });
  }
  return terms;
}

function quote(value: string): string {
  return /\s/.test(value) ? `"${value.replace(/"/g, "")}"` : value;
}

/** The query text for a list of terms. */
export function formatSearch(terms: SearchTerm[]): string {
  return terms
    .map((t) => {
      const sign = t.negated ? "-" : "";
      if (t.field === "text") return `${sign}${t.value}`;
      if (t.field === "phrase") return `${sign}"${t.value.replace(/"/g, "")}"`;
      return `${sign}${t.field}:${quote(t.value)}`;
    })
    .join(" ");
}

const IS_WORDS: Record<string, string> = { unread: "Unread", read: "Read", starred: "Starred", pinned: "Pinned" };

/** What a chip says: "From priya", "Has attachment", "Not: invoice". */
export function termLabel(term: SearchTerm): string {
  const not = term.negated ? "Not " : "";
  switch (term.field) {
    case "from":
      return `${not}From ${term.value}`;
    case "to":
      return `${not}To ${term.value}`;
    case "cc":
      return `${not}Copied ${term.value}`;
    case "subject":
      return `${not}Subject: ${term.value}`;
    case "has":
      return term.value.toLowerCase().startsWith("attach") ? (term.negated ? "No attachment" : "Has attachment") : `${not}Has ${term.value}`;
    case "is":
      return `${not}${IS_WORDS[term.value.toLowerCase()] ?? term.value}`;
    case "label":
      return `${not}Label: ${term.value}`;
    case "before":
      return `Before ${term.value}`;
    case "after":
      return `After ${term.value}`;
    case "larger":
      return `Larger than ${term.value}`;
    case "phrase":
      return term.negated ? `Without "${term.value}"` : `"${term.value}"`;
    default:
      return term.negated ? `Without ${term.value}` : term.value;
  }
}

/** Words worth marking with the highlighter: plain words and phrases, not filters. */
export function highlightWords(terms: SearchTerm[]): string[] {
  return terms.filter((t) => !t.negated && (t.field === "text" || t.field === "phrase" || t.field === "subject" || t.field === "from")).map((t) => t.value);
}

/** Hints shown under the search box while it is empty. */
export const SEARCH_HINTS: Array<{ example: string; does: string }> = [
  { example: "from:priya", does: "From someone" },
  { example: "has:attachment", does: "With files" },
  { example: "is:unread", does: "Not read yet" },
  { example: "after:2026-01-01", does: "Since a date" },
  { example: '"exact words"', does: "A phrase" },
  { example: "-word", does: "Leave out a word" },
];
