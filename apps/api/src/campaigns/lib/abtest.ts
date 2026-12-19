/**
 * Subject-line tests: pure rules for the variants, the size of the test
 * group and picking the winner. The engine and the service do the I/O.
 */

export const WINNER_BY = ['clicks', 'opens', 'manual', 'split'] as const;
export type WinnerBy = (typeof WINNER_BY)[number];
export const AB_PHASES = ['', 'testing', 'waiting', 'winner', 'split'] as const;
export type AbPhase = (typeof AB_PHASES)[number];

export const MIN_VARIANTS = 2;
export const MAX_VARIANTS = 4;
export const MIN_TEST_PERCENT = 10;
export const MAX_TEST_PERCENT = 50;
export const MIN_WAIT_HOURS = 1;
export const MAX_WAIT_HOURS = 72;
export const DEFAULT_TEST_PERCENT = 20;
export const DEFAULT_WAIT_HOURS = 4;
/** "I'll choose": hours Rexo waits for a choice before sending the subject that is ahead. Null keeps waiting. */
export const MIN_CHOOSE_HOURS = 1;
export const MAX_CHOOSE_HOURS = 168;
export const DEFAULT_CHOOSE_HOURS = 24;
/** Who decided the winner: automatic (by clicks or opens), admin (chosen on the report), deadline (nobody chose in time). */
export const DECIDED_BY = ['', 'automatic', 'admin', 'deadline'] as const;
export type DecidedBy = (typeof DECIDED_BY)[number];

export interface Variant {
  subject: string;
  /** Empty: the campaign's own sender name. */
  fromName: string;
}

/** A, B, C, D. */
export function variantLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

/** Variants as stored; anything malformed is dropped. */
export function storedVariants(value: unknown): Variant[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object')
    .map((v) => ({ subject: typeof v.subject === 'string' ? v.subject : '', fromName: typeof v.fromName === 'string' ? v.fromName : '' }))
    .slice(0, MAX_VARIANTS);
}

/** Checks the variants a person entered. Returns them tidied, or a message. */
export function cleanVariants(input: ReadonlyArray<{ subject?: unknown; fromName?: unknown }>): { ok: true; value: Variant[] } | { ok: false; message: string } {
  if (input.length < MIN_VARIANTS || input.length > MAX_VARIANTS) return { ok: false, message: `Test ${MIN_VARIANTS} to ${MAX_VARIANTS} subject lines.` };
  const out: Variant[] = [];
  for (const [index, v] of input.entries()) {
    const subject = typeof v.subject === 'string' ? v.subject.trim() : '';
    const fromName = typeof v.fromName === 'string' ? v.fromName.trim() : '';
    if (!subject) return { ok: false, message: `Write subject ${variantLetter(index)}.` };
    out.push({ subject, fromName });
  }
  const seen = new Set<string>();
  for (const [index, v] of out.entries()) {
    const key = `${v.subject}\u0000${v.fromName}`;
    if (seen.has(key)) return { ok: false, message: `Subject ${variantLetter(index)} is the same as an earlier one. Make each one different.` };
    seen.add(key);
  }
  return { ok: true, value: out };
}

/** What has to be switched on for a way of picking the winner, or null. */
export function trackingProblem(winnerBy: string, trackClicks: boolean, trackOpens: boolean): string | null {
  if (winnerBy === 'clicks' && !trackClicks) return 'Picking the winner by clicks needs click counting. Turn on "Count link clicks", or choose another way to pick the winner.';
  if (winnerBy === 'opens' && !trackOpens) return 'Picking the winner by opens needs open estimates. Turn on "Estimate opens", or choose another way to pick the winner.';
  return null;
}

/**
 * How many recipients are in the test group: the chosen share of the
 * total, rounded, but at least one per variant where the list allows. An
 * even split puts everyone in it.
 */
export function testGroupSize(total: number, percent: number, variants: number, winnerBy: string): number {
  if (total <= 0) return 0;
  if (winnerBy === 'split') return total;
  const size = Math.round((total * percent) / 100);
  return Math.min(total, Math.max(size, variants));
}

/** How many of a test group of `size` get each variant (as even as possible, earlier variants first). */
export function splitSizes(size: number, variants: number): number[] {
  return Array.from({ length: variants }, (_v, i) => Math.floor(size / variants) + (i < size % variants ? 1 : 0));
}

export interface VariantResult {
  index: number;
  sent: number;
  /** People who clicked, or opened, depending on the metric. */
  engaged: number;
  bounced: number;
  complained: number;
}

/** a/b compared with c/d without floating point: negative when a/b < c/d. A share of nothing counts as 0. */
export function compareRates(a: number, b: number, c: number, d: number): number {
  const [x, y] = b > 0 ? [a, b] : [0, 1];
  const [z, w] = d > 0 ? [c, d] : [0, 1];
  return x * w - z * y;
}

function pct(part: number, whole: number): string {
  if (!whole) return '0%';
  const value = (part / whole) * 100;
  return `${value > 0 && value < 10 ? value.toFixed(1) : Math.round(value)}%`;
}

/** What decides which subject is ahead: clicks, opens, or neither (only bounces and spam reports). */
export type WinnerMetric = 'clicks' | 'opens' | 'none';

/**
 * What an "I'll choose" test compares when nobody chose in time: likely-human
 * clicks when clicks are counted, else opens when they are estimated, else
 * only bounces and spam reports.
 */
export function aheadMetric(trackClicks: boolean, trackOpens: boolean): WinnerMetric {
  if (trackClicks) return 'clicks';
  if (trackOpens) return 'opens';
  return 'none';
}

/**
 * Picks the winner: the highest share of people who clicked (or opened);
 * on a tie, the fewest bounces and spam reports for the number sent; then
 * the earliest variant. With neither clicks nor opens counted, only the
 * bounces and spam reports (then the earliest variant) decide. Returns the
 * winning index and why, in plain words. `humanClicks` says the click
 * counts leave out clicks that looked automatic (link scanners).
 */
export function pickWinner(results: VariantResult[], metric: WinnerMetric, options: { humanClicks?: boolean } = {}): { winner: number; reason: string } {
  if (results.length === 0) return { winner: 0, reason: 'No results to compare, so subject A was used.' };
  if (metric === 'none') return pickByTrouble(results);
  const what = metric === 'clicks' ? (options.humanClicks ? 'clicked (link scanners left out)' : 'clicked') : 'opened (estimated)';
  const ranked = [...results].sort(
    (x, y) =>
      -compareRates(x.engaged, x.sent, y.engaged, y.sent) ||
      compareRates(x.bounced + x.complained, x.sent, y.bounced + y.complained, y.sent) ||
      x.index - y.index,
  );
  const best = ranked[0] as VariantResult;
  const runnerUp = ranked[1];
  const line = (r: VariantResult): string => `${variantLetter(r.index)}: ${r.engaged} of ${r.sent} ${what} (${pct(r.engaged, r.sent)})`;
  const summary = [...results].sort((a, b) => a.index - b.index).map(line).join('; ');
  const letter = variantLetter(best.index);
  if (!runnerUp || compareRates(best.engaged, best.sent, runnerUp.engaged, runnerUp.sent) > 0) {
    return { winner: best.index, reason: `Subject ${letter} had the highest share of people who ${what}. ${summary}.` };
  }
  const tiedOnTrouble = compareRates(best.bounced + best.complained, best.sent, runnerUp.bounced + runnerUp.complained, runnerUp.sent) === 0;
  if (!tiedOnTrouble) {
    return { winner: best.index, reason: `Tied on people who ${what}; subject ${letter} had fewer bounces and spam reports. ${summary}.` };
  }
  return { winner: best.index, reason: `Tied on people who ${what} and on bounces and spam reports, so subject ${letter} was used. ${summary}.` };
}

/** Without clicks or opens: the fewest bounces and spam reports for the number sent, then the earliest variant. */
function pickByTrouble(results: VariantResult[]): { winner: number; reason: string } {
  const trouble = (r: VariantResult): number => r.bounced + r.complained;
  const ranked = [...results].sort((x, y) => compareRates(trouble(x), x.sent, trouble(y), y.sent) || x.index - y.index);
  const best = ranked[0] as VariantResult;
  const runnerUp = ranked[1];
  const line = (r: VariantResult): string => `${variantLetter(r.index)}: ${trouble(r)} of ${r.sent} bounced or reported as spam (${pct(trouble(r), r.sent)})`;
  const summary = [...results].sort((a, b) => a.index - b.index).map(line).join('; ');
  const letter = variantLetter(best.index);
  if (runnerUp && compareRates(trouble(best), best.sent, trouble(runnerUp), runnerUp.sent) < 0) {
    return { winner: best.index, reason: `Clicks and opens are not counted for this campaign; subject ${letter} had the fewest bounces and spam reports. ${summary}.` };
  }
  return { winner: best.index, reason: `Clicks and opens are not counted for this campaign and the subjects tied on bounces and spam reports, so subject ${letter} was used. ${summary}.` };
}
