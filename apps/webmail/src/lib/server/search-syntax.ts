import type { SearchObject } from "imapflow";

/**
 * The search box's little language: `from:`, `to:`, `cc:`, `subject:`,
 * `has:attachment`, `is:unread|read|starred|pinned`, `label:<name>`,
 * `before:` and `after:` (YYYY-MM-DD), `larger:5M`, "exact phrases", `-word`
 * to leave out, and plain words (subject, sender or body).
 *
 * The text is turned into imapflow search objects only. Values are passed as
 * values, which imapflow sends as quoted strings or literals, so nothing a
 * person types can become IMAP syntax. Unknown `x:` tokens are plain words.
 */

export type SearchField = "text" | "phrase" | "from" | "to" | "cc" | "subject" | "has" | "is" | "label" | "before" | "after" | "larger";

export interface SearchTerm {
  field: SearchField;
  value: string;
  negated: boolean;
}

export const MAX_TERMS = 30;
export const MAX_TERM_LENGTH = 200;
export const PINNED_KEYWORD = "$RexoPinned";
/** No message carries this keyword: the search for a label that does not exist finds nothing. */
export const NO_SUCH_LABEL = "$RexoNoSuchLabel";

const KEYED = new Set<SearchField>(["from", "to", "cc", "subject", "has", "is", "label", "before", "after", "larger"]);
const IS_VALUES = new Set(["unread", "read", "starred", "pinned"]);

function clean(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TERM_LENGTH);
}

export function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
}

/** "5M", "500k", "2GB", "1024" in bytes, or null. */
export function parseSize(value: string): number | null {
  const m = /^(\d{1,7}(?:\.\d{1,3})?)(k|kb|m|mb|g|gb|b)?$/i.exec(value);
  if (!m) return null;
  const unit = (m[2] ?? "b").toLowerCase()[0];
  const bytes = Math.round(Number(m[1]) * (unit === "g" ? 1024 ** 3 : unit === "m" ? 1024 ** 2 : unit === "k" ? 1024 : 1));
  return bytes > 0 && bytes <= 2 ** 32 - 1 ? bytes : null;
}

function keyedValueOk(field: SearchField, value: string): string | null {
  switch (field) {
    case "has":
      return /^attachments?$/i.test(value) ? "attachment" : null;
    case "is":
      return IS_VALUES.has(value.toLowerCase()) ? value.toLowerCase() : null;
    case "before":
    case "after":
      return parseDay(value) ? value : null;
    case "larger":
      return parseSize(value) !== null ? value : null;
    default:
      return value;
  }
}

/** Splits the search text into terms. Never throws. */
export function parseSearch(input: string): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const text = String(input ?? "").slice(0, 1000);
  const re = /(-?)(?:([A-Za-z]{2,10}):)?(?:"([^"]*)"?|(\S+))/g;
  for (const m of text.matchAll(re)) {
    if (terms.length >= MAX_TERMS) break;
    const negated = m[1] === "-";
    const key = m[2]?.toLowerCase() as SearchField | undefined;
    const quoted = m[3];
    const bare = m[4];
    const raw = clean(quoted ?? bare ?? "");
    if (key && KEYED.has(key) && raw) {
      const value = keyedValueOk(key, raw);
      if (value !== null) {
        terms.push({ field: key, value, negated });
        continue;
      }
    }
    // An unknown key, or a known one with a value it cannot use, is just words.
    const whole = clean(key ? `${m[2]}:${quoted ?? bare ?? ""}` : raw);
    if (!whole || whole === "-") continue;
    terms.push({ field: quoted !== undefined && !key ? "phrase" : "text", value: whole, negated });
  }
  return terms;
}

/**
 * All of the parts must hold. Parts are merged into one object while no key
 * repeats; the ones that would repeat a key are added as NOT(OR(NOT a, NOT b)),
 * which is the same as "a and b" (imapflow has no AND key).
 */
export function allOf(parts: SearchObject[]): SearchObject {
  const useful = parts.filter((p) => Object.keys(p).length > 0);
  if (useful.length === 0) return {};
  if (useful.length === 1) return useful[0]!;
  const merged: SearchObject = {};
  const left: SearchObject[] = [];
  for (const part of useful) {
    if (Object.keys(part).some((key) => key in merged)) left.push(part);
    else Object.assign(merged, part);
  }
  if (left.length === 0) return merged;
  if ("not" in merged) return { not: { or: useful.map((p) => ({ not: p })) } };
  merged.not = left.length === 1 ? { not: left[0]! } : { or: left.map((p) => ({ not: p })) };
  return merged;
}

export interface CompileContext {
  /** The label id for a label name, or null when there is no such label. */
  labelId?: (name: string) => string | null;
}

export interface CompiledSearch {
  search: SearchObject;
  /** `has:attachment`: the results must still be checked against their structure. */
  attachments: "with" | "without" | null;
}

const ATTACHMENT_CANDIDATES: SearchObject = {
  or: [{ header: { "content-type": "multipart/mixed" } }, { header: { "content-type": "application/" } }, { header: { "content-type": "multipart/related" } }],
};

function termSearch(term: SearchTerm, ctx: CompileContext): SearchObject | null {
  const v = term.value;
  switch (term.field) {
    case "text":
    case "phrase":
      return { or: [{ subject: v }, { from: v }, { body: v }] };
    case "from":
      return { from: v };
    case "to":
      return { to: v };
    case "cc":
      return { cc: v };
    case "subject":
      return { subject: v };
    case "is":
      if (v === "unread") return { seen: false };
      if (v === "read") return { seen: true };
      if (v === "starred") return { flagged: true };
      return { keyword: PINNED_KEYWORD };
    case "label": {
      const id = ctx.labelId?.(v) ?? null;
      return { keyword: id ? `$rexo_${id}` : NO_SUCH_LABEL };
    }
    case "before":
      return { before: parseDay(v)! };
    case "after":
      return { since: parseDay(v)! };
    case "larger":
      return { larger: parseSize(v)! };
    case "has":
      return null;
  }
}

/** Turns terms into one imapflow search object (empty when there is nothing to search for). */
export function compileTerms(terms: SearchTerm[], ctx: CompileContext = {}): CompiledSearch {
  const positive: SearchObject[] = [];
  const negative: SearchObject[] = [];
  let attachments: CompiledSearch["attachments"] = null;
  for (const term of terms) {
    if (term.field === "has") {
      attachments = term.negated ? "without" : "with";
      if (!term.negated) positive.push(ATTACHMENT_CANDIDATES);
      continue;
    }
    const s = termSearch(term, ctx);
    if (!s) continue;
    (term.negated ? negative : positive).push(s);
  }
  if (negative.length > 0) positive.push({ not: negative.length === 1 ? negative[0]! : { or: negative } });
  return { search: allOf(positive), attachments };
}
