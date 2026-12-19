/**
 * Pure helpers for search: how well a text matches, and how many results of
 * each kind make it into one answer. No database here, so they are unit-tested.
 */

/** Shortest query that is searched at all; anything shorter answers nothing. */
export const MIN_QUERY_LENGTH = 2;
/** Longest query accepted (longer is refused by validation). */
export const MAX_QUERY_LENGTH = 100;
/** At most this many results of one kind. */
export const PER_TYPE = 5;
/** At most this many results in one answer. */
export const MAX_RESULTS = 25;

/**
 * How well `text` matches `query`, lower is better: 0 exact, 1 starts with
 * it, 2 a word inside starts with it (after a space, dot, @, dash or
 * underscore), 3 contains it anywhere, 4 no match.
 */
export function matchRank(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 4;
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  let at = t.indexOf(q);
  while (at > 0) {
    if (/[\s.@_\-+/]/.test(t[at - 1] ?? '')) return 2;
    at = t.indexOf(q, at + 1);
  }
  return t.includes(q) ? 3 : 4;
}

/** Best rank over several fields; the first field (the title) wins ties. */
export function bestRank(fields: string[], query: string): number {
  let best = 4;
  fields.forEach((field, index) => {
    // A match only in a secondary field ranks after any title match of the same kind.
    const rank = matchRank(field, query) + (index === 0 ? 0 : 0.5);
    if (rank < best) best = rank;
  });
  return best;
}

/** Sorts by rank, then shorter titles first, then alphabetically. */
export function sortByRank<T>(items: T[], query: string, fields: (item: T) => string[]): T[] {
  return items
    .map((item) => ({ item, rank: bestRank(fields(item), query), title: fields(item)[0] ?? '' }))
    .sort((a, b) => a.rank - b.rank || a.title.length - b.title.length || a.title.localeCompare(b.title))
    .map((entry) => entry.item);
}

/**
 * Keeps at most `limit` results across all groups while giving every group a
 * fair share: one from each group in turn, then the second from each, and so
 * on. The answer keeps the groups' order.
 */
export function capGroups<T>(groups: T[][], limit: number): T[][] {
  const kept = groups.map(() => 0);
  let total = 0;
  const longest = Math.max(0, ...groups.map((g) => g.length));
  for (let round = 0; round < longest && total < limit; round++) {
    for (let g = 0; g < groups.length && total < limit; g++) {
      if ((groups[g]?.length ?? 0) > round) {
        kept[g] = (kept[g] ?? 0) + 1;
        total++;
      }
    }
  }
  return groups.map((group, g) => group.slice(0, kept[g]));
}

/** Makes %, _ and \ match themselves in a LIKE pattern (PostgreSQL's default escape is \). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** The query as searched: trimmed, inner runs of spaces made one. */
export function normalizeQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}
