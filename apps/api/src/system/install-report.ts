import { isIP } from 'node:net';

/**
 * install-report.json: what the installer found about this server, written
 * to its run folder (/opt/rexo/run, mounted read-only at REXO_HOST_DIR)
 * after every install, re-run and update. It is display data only: every
 * field is checked against a strict shape, anything that does not fit is
 * left out, and nothing in it is used for a security decision. The checks
 * the API can make itself (DNS, reverse DNS, port 25, the certificate) are
 * made again live and win over the report.
 *
 * Kept free of I/O so it can be tested on its own.
 */

export const INSTALL_REPORT_FILE = 'install-report.json';
/** A report larger than this is not read at all. */
export const MAX_REPORT_BYTES = 64 * 1024;

export const REPORT_CHECK_IDS = ['dns_a', 'dns_aaaa', 'reverse_dns', 'port25_out', 'certificate', 'firewall', 'time_sync', 'memory'] as const;
export type ReportCheckId = (typeof REPORT_CHECK_IDS)[number];
export type ReportStatus = 'ok' | 'warn' | 'fail' | 'unknown';

export interface ReportCheck {
  id: ReportCheckId;
  status: ReportStatus;
  title: string;
  detail: string;
  fix: string;
  current: string | null;
  expected: string | null;
  ports: number[];
  commands: string[];
}

export interface InstallReport {
  generatedAt: string;
  rexoVersion: string | null;
  hostname: string | null;
  ipv4: string | null;
  ipv6: string | null;
  /** At most one per id, in the installer's order. */
  checks: ReportCheck[];
}

export type ReportRead =
  | { state: 'missing' }
  | { state: 'invalid'; problem: string }
  | { state: 'ok'; report: InstallReport };

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9._+/-]{1,100}$/;
const STATUSES: ReadonlySet<string> = new Set(['ok', 'warn', 'fail', 'unknown']);
const IDS: ReadonlySet<string> = new Set(REPORT_CHECK_IDS);
const MAX_CHECKS = 32;
const MAX_PORTS = 20;
const MAX_COMMANDS = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Plain text of at most `max` characters: no control characters other than
 * newlines (a terminal escape sequence or a NUL has no business here), and
 * trimmed. Null when it is not a string or is empty.
 */
export function cleanText(value: unknown, max: number, multiline = false): string | null {
  if (typeof value !== 'string') return null;
  const stripped = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[‪-‮⁦-⁩]/g, '')
    .trim();
  if (!stripped || stripped.length > max) return null;
  return stripped;
}

function cleanIp(value: unknown, family: 4 | 6): string | null {
  return typeof value === 'string' && value.length <= 45 && isIP(value) === family ? value.toLowerCase() : null;
}

function cleanPorts(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ports = value.filter((p): p is number => Number.isInteger(p) && p >= 1 && p <= 65535);
  return [...new Set(ports)].slice(0, MAX_PORTS);
}

function cleanCommands(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((c) => cleanText(c, 300))
    .filter((c): c is string => c !== null)
    .slice(0, MAX_COMMANDS);
}

function parseCheck(raw: unknown): ReportCheck | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !IDS.has(raw.id)) return null;
  if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) return null;
  const title = cleanText(raw.title, 200);
  if (!title) return null;
  return {
    id: raw.id as ReportCheckId,
    status: raw.status as ReportStatus,
    title,
    detail: cleanText(raw.detail, 2000, true) ?? '',
    fix: cleanText(raw.fix, 2000, true) ?? '',
    current: cleanText(raw.current, 500),
    expected: cleanText(raw.expected, 500),
    ports: cleanPorts(raw.ports),
    commands: cleanCommands(raw.commands),
  };
}

/**
 * Reads the report. The envelope (version, time, host name, addresses) must
 * be right or the whole file is set aside as invalid; a check entry that
 * does not fit is dropped on its own, so one odd entry from a newer
 * installer does not hide the rest.
 */
export function parseInstallReport(text: string): ReportRead {
  if (Buffer.byteLength(text, 'utf8') > MAX_REPORT_BYTES) return { state: 'invalid', problem: 'The install report is too large to read.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { state: 'invalid', problem: 'The install report is not valid JSON.' };
  }
  if (!isRecord(raw)) return { state: 'invalid', problem: 'The install report is not a JSON object.' };
  if (raw.version !== 1) return { state: 'invalid', problem: 'The install report has a version this Rexo does not know.' };
  const generatedAt = typeof raw.generatedAt === 'string' && raw.generatedAt.length <= 40 ? new Date(raw.generatedAt) : null;
  if (!generatedAt || Number.isNaN(generatedAt.getTime())) return { state: 'invalid', problem: 'The install report has no valid generatedAt time.' };
  // Null when the installer did not know it yet; otherwise it must be a real host name.
  const hostname = typeof raw.hostname === 'string' ? raw.hostname.trim().toLowerCase().replace(/\.$/, '') : null;
  if (raw.hostname !== null && raw.hostname !== undefined && (hostname === null || !HOSTNAME_RE.test(hostname))) {
    return { state: 'invalid', problem: 'The install report has a host name that is not valid.' };
  }
  if (raw.ipv4 !== null && raw.ipv4 !== undefined && cleanIp(raw.ipv4, 4) === null) {
    return { state: 'invalid', problem: 'The install report has an IPv4 address that is not valid.' };
  }
  if (raw.ipv6 !== null && raw.ipv6 !== undefined && cleanIp(raw.ipv6, 6) === null) {
    return { state: 'invalid', problem: 'The install report has an IPv6 address that is not valid.' };
  }
  if (raw.checks !== undefined && !Array.isArray(raw.checks)) return { state: 'invalid', problem: 'The install report has no list of checks.' };

  const checks: ReportCheck[] = [];
  const seen = new Set<string>();
  for (const entry of ((raw.checks as unknown[] | undefined) ?? []).slice(0, MAX_CHECKS)) {
    const check = parseCheck(entry);
    if (!check || seen.has(check.id)) continue;
    seen.add(check.id);
    checks.push(check);
  }
  return {
    state: 'ok',
    report: {
      generatedAt: generatedAt.toISOString(),
      rexoVersion: typeof raw.rexoVersion === 'string' && VERSION_RE.test(raw.rexoVersion) ? raw.rexoVersion : null,
      hostname: hostname || null,
      ipv4: cleanIp(raw.ipv4, 4),
      ipv6: cleanIp(raw.ipv6, 6),
      checks,
    },
  };
}
