/**
 * Small pure helpers for campaign reports: where one recipient got to, CSV
 * cells, and day labels.
 */

export interface StateInput {
  status: string;
  delivery: string;
  bounceType: string | null;
  openCount: number;
  clickCount: number;
  unsubscribedAt: Date | null;
  complainedAt: Date | null;
}

/** The furthest point a recipient reached, most telling first: a spam report outweighs an unsubscribe, which outweighs a click. */
export function recipientState(m: StateInput): string {
  if (m.complainedAt) return 'complained';
  if (m.unsubscribedAt) return 'unsubscribed';
  if (m.delivery === 'bounced') return m.bounceType === 'hard' ? 'bounced_hard' : 'bounced_soft';
  if (m.status === 'failed') return 'failed';
  if (m.status === 'skipped') return 'skipped';
  if (m.status === 'held') return 'held';
  if (m.status === 'queued' || m.status === 'sending') return m.status === 'sending' ? 'sending' : 'queued';
  if (m.clickCount > 0) return 'clicked';
  if (m.openCount > 0) return 'opened';
  if (m.delivery === 'delivered') return 'delivered';
  if (m.delivery === 'deferred') return 'deferred';
  return 'sent';
}

/**
 * One CSV cell. Quoted when needed; a cell that a spreadsheet would read as
 * a formula (=, +, -, @, tab, carriage return) is prefixed with an
 * apostrophe so opening the file cannot run anything.
 */
export function csvCell(value: string | number | boolean | Date | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvLine(values: ReadonlyArray<string | number | boolean | Date | null | undefined>): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

const DAY_MS = 86_400_000;

/** "YYYY-MM-DD" (UTC) for every day from `from` to `to`, both included. */
export function dayKeys(from: Date, to: Date): string[] {
  const out: string[] = [];
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  for (let t = start; t <= to.getTime() && out.length < 400; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** A file name made only of safe characters. */
export function exportFileName(name: string, filter: string | undefined): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'campaign';
  return `${base}-recipients${filter ? `-${filter.replace(/_/g, '-')}` : ''}.csv`;
}
