import { clean, ReportFormatError } from './dmarc';

/** A TLS report (RFC 8460), reduced to totals and the kinds of failure seen. */
export interface TlsReportData {
  reporterOrg: string;
  reporterContact: string;
  reportId: string;
  start: Date;
  end: Date;
  success: number;
  failure: number;
  policies: TlsPolicySummary[];
}

export interface TlsPolicySummary {
  /** sts, tlsa or no-policy-found. */
  type: string;
  domain: string;
  mxHosts: string[];
  success: number;
  failure: number;
  failures: TlsFailureSummary[];
}

export interface TlsFailureSummary {
  resultType: string;
  count: number;
  receivingMx: string;
}

export const TLSRPT_LIMITS = {
  maxJsonChars: 5 * 1024 * 1024,
  maxPolicies: 100,
  maxFailureDetails: 1000,
  maxFailuresKept: 50,
  maxCount: 1_000_000_000,
};

type Json = Record<string, unknown>;

function obj(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

function str(value: unknown, max = 255): string {
  return typeof value === 'string' ? clean(value, max) : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= TLSRPT_LIMITS.maxCount ? value : 0;
}

function datetime(value: unknown, what: string, now: number): Date {
  const text = str(value, 40);
  const ms = Date.parse(text);
  if (!text || !Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms > now + 2 * 86400_000) {
    throw new ReportFormatError(`The report's ${what} is not a valid time.`);
  }
  return new Date(ms);
}

/** Reads the JSON of one TLS report. Throws ReportFormatError. */
export function parseTlsReportJson(text: string, now = Date.now()): TlsReportData {
  if (text.length > TLSRPT_LIMITS.maxJsonChars) throw new ReportFormatError('The TLS report is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ReportFormatError('The TLS report is not valid JSON.');
  }
  const root = obj(parsed);
  if (!root) throw new ReportFormatError('This is not a TLS report.');
  const reporterOrg = str(root['organization-name']);
  const reportId = str(root['report-id']);
  const range = obj(root['date-range']);
  if (!reporterOrg || !reportId || !range) {
    throw new ReportFormatError('The TLS report is missing its sender, its id or its time range.');
  }
  const start = datetime(range['start-datetime'], 'start', now);
  const end = datetime(range['end-datetime'], 'end', now);
  if (end < start) throw new ReportFormatError("The TLS report's time range ends before it starts.");

  const rawPolicies = Array.isArray(root.policies) ? root.policies : [];
  if (rawPolicies.length > TLSRPT_LIMITS.maxPolicies) throw new ReportFormatError('The TLS report lists too many policies.');
  let success = 0;
  let failure = 0;
  const policies: TlsPolicySummary[] = [];
  for (const raw of rawPolicies) {
    const item = obj(raw);
    if (!item) continue;
    const policy = obj(item.policy) ?? {};
    const summary = obj(item.summary) ?? {};
    const okCount = count(summary['total-successful-session-count']);
    const badCount = count(summary['total-failure-session-count']);
    success += okCount;
    failure += badCount;
    const details = Array.isArray(item['failure-details']) ? item['failure-details'] : [];
    if (details.length > TLSRPT_LIMITS.maxFailureDetails) {
      throw new ReportFormatError('The TLS report lists too many failures.');
    }
    // Same kind of failure at the same receiving server, added together.
    const grouped = new Map<string, TlsFailureSummary>();
    for (const rawDetail of details) {
      const detail = obj(rawDetail);
      if (!detail) continue;
      const resultType = str(detail['result-type'], 64).toLowerCase() || 'unknown';
      const receivingMx = str(detail['receiving-mx-hostname']).toLowerCase().replace(/\.$/, '');
      const key = `${resultType} ${receivingMx}`;
      const entry = grouped.get(key) ?? { resultType, receivingMx, count: 0 };
      entry.count = Math.min(TLSRPT_LIMITS.maxCount, entry.count + count(detail['failed-session-count']));
      grouped.set(key, entry);
    }
    const mxHosts = (Array.isArray(policy['mx-host']) ? policy['mx-host'] : [])
      .map((h) => str(h).toLowerCase())
      .filter(Boolean)
      .slice(0, 20);
    policies.push({
      type: str(policy['policy-type'], 32).toLowerCase() || 'unknown',
      domain: str(policy['policy-domain']).toLowerCase().replace(/\.$/, ''),
      mxHosts,
      success: okCount,
      failure: badCount,
      failures: [...grouped.values()].sort((a, b) => b.count - a.count).slice(0, TLSRPT_LIMITS.maxFailuresKept),
    });
  }
  return {
    reporterOrg,
    reporterContact: str(root['contact-info']),
    reportId,
    start,
    end,
    success: Math.min(success, TLSRPT_LIMITS.maxCount),
    failure: Math.min(failure, TLSRPT_LIMITS.maxCount),
    policies,
  };
}
