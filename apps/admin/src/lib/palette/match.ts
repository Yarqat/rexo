/**
 * Fuzzy-ish matching for pages and actions, done in the browser on every key
 * press, so it is plain string work with no library. Records are matched by
 * the API; their titles are only highlighted here.
 */

/** [start, end) character ranges of the title to highlight. */
export type Ranges = Array<[number, number]>;

export interface Match {
  /** Higher is better. */
  score: number;
  /** Highlight ranges in the first field (the title); empty when only another field matched. */
  ranges: Ranges;
}

const WORD_BREAK = /[\s.@_\-+/:,()]/;

function wordStartIndex(text: string, token: string): number {
  let at = text.indexOf(token);
  while (at > 0) {
    if (WORD_BREAK.test(text[at - 1] ?? "")) return at;
    at = text.indexOf(token, at + 1);
  }
  return -1;
}

/** Each character of `token` in order, preferring word starts. Null when they are not all there. */
function subsequence(text: string, token: string): { ranges: Ranges; gaps: number } | null {
  const ranges: Ranges = [];
  let from = 0;
  let gaps = 0;
  for (const ch of token) {
    const at = text.indexOf(ch, from);
    if (at === -1) return null;
    if (at > from) gaps += at - from;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === at) last[1] = at + 1;
    else ranges.push([at, at + 1]);
    from = at + 1;
  }
  return { ranges, gaps };
}

function tokenMatch(text: string, token: string, loose: boolean): { score: number; ranges: Ranges } | null {
  if (text.startsWith(token)) return { score: 100, ranges: [[0, token.length]] };
  const word = wordStartIndex(text, token);
  if (word !== -1) return { score: 80, ranges: [[word, word + token.length]] };
  const inside = text.indexOf(token);
  if (inside !== -1) return { score: 60, ranges: [[inside, inside + token.length]] };
  // Fuzzy only for two or more letters, in few runs, and fairly close together.
  if (!loose || token.length < 2) return null;
  const letters = subsequence(text, token);
  if (!letters || letters.ranges.length > Math.max(2, Math.ceil(token.length * 0.75)) || letters.gaps > token.length * 2) return null;
  return { score: Math.max(10, 40 - letters.gaps), ranges: letters.ranges };
}

function mergeRanges(ranges: Ranges): Ranges {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Ranges = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else out.push([range[0], range[1]]);
  }
  return out;
}

/**
 * How well one text matches the query. Every word of the query must match.
 * `loose` also accepts the letters in order with small gaps ("mbx" for
 * "Mailboxes"); off for keywords, where it finds too much.
 */
export function matchText(text: string, query: string, loose = true): Match | null {
  const t = text.toLowerCase();
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { score: 0, ranges: [] };
  let total = 0;
  const ranges: Ranges = [];
  for (const token of tokens) {
    const found = tokenMatch(t, token, loose);
    if (!found) return null;
    total += found.score;
    ranges.push(...found.ranges);
  }
  let score = total / tokens.length;
  if (t === query.toLowerCase().trim()) score += 50;
  // Among equal matches, shorter texts are closer to what was typed.
  score -= Math.min(10, t.length / 10);
  return { score, ranges: mergeRanges(ranges) };
}

/** Best match over several texts; the first is the title and only it gets highlights. Others count a little less. */
export function matchFields(fields: string[], query: string): Match | null {
  let best: Match | null = null;
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index];
    if (!field) continue;
    const found = matchText(field, query, index === 0);
    if (!found) continue;
    // Another field (a section name, a keyword) never outranks a title that starts with the query.
    const candidate: Match = index === 0 ? found : { score: Math.min(found.score, 100) * 0.8, ranges: [] };
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best;
}

/** Items that match, best first, each with its highlight ranges. Keeps the given order for an empty query. */
export function rankItems<T>(items: T[], query: string, fields: (item: T) => string[]): Array<{ item: T; ranges: Ranges }> {
  if (!query.trim()) return items.map((item) => ({ item, ranges: [] }));
  return items
    .map((item, index) => ({ item, index, match: matchFields(fields(item), query) }))
    .filter((entry): entry is { item: T; index: number; match: Match } => entry.match !== null)
    .sort((a, b) => b.match.score - a.match.score || a.index - b.index)
    .map(({ item, match }) => ({ item, ranges: match.ranges }));
}

/** Splits a title into plain and highlighted parts. */
export function highlightParts(text: string, ranges: Ranges): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [start, end] of mergeRanges(ranges)) {
    if (start >= text.length) break;
    if (start > at) parts.push({ text: text.slice(at, start), hit: false });
    parts.push({ text: text.slice(start, Math.min(end, text.length)), hit: true });
    at = Math.min(end, text.length);
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}
