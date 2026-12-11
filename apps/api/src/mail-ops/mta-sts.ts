import { createHash } from 'node:crypto';

/**
 * MTA-STS (RFC 8461) and TLS reporting (RFC 8460): the policy file Rexo
 * serves for a domain, the DNS records that go with it, and the report
 * addresses every hosted domain has.
 */

export type MtaStsMode = 'off' | 'testing' | 'enforce' | 'none';
export const MTA_STS_MODES: MtaStsMode[] = ['off', 'testing', 'enforce', 'none'];

/**
 * How long senders may cache the policy. Short while testing, so mistakes
 * are forgotten quickly; a week once enforcing (RFC 8461 suggests weeks; a
 * week keeps a later change from taking too long to reach everyone).
 */
export const MTA_STS_MAX_AGE: Record<Exclude<MtaStsMode, 'off'>, number> = {
  testing: 86400,
  enforce: 604800,
  none: 86400,
};

export const MAX_EXTRA_MX = 10;

/** Local parts reserved on every domain for incoming reports (see postfix/rexo-mailops). */
export const DMARC_REPORT_LOCAL_PART = 'dmarc-reports';
export const TLS_REPORT_LOCAL_PART = 'tls-reports';

export const dmarcReportAddress = (domain: string): string => `${DMARC_REPORT_LOCAL_PART}@${domain}`;
export const tlsReportAddress = (domain: string): string => `${TLS_REPORT_LOCAL_PART}@${domain}`;

/** The DMARC record Rexo suggests: watch only, with reports sent here. */
export const suggestedDmarcRecord = (domain: string): string =>
  `v=DMARC1; p=none; rua=mailto:${dmarcReportAddress(domain)}`;

export const tlsRptRecord = (domain: string): string => `v=TLSRPTv1; rua=mailto:${tlsReportAddress(domain)}`;

const HOST_RE = /^(?=.{1,253}$)(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** An MX host name or a `*.example.net` pattern, lowercase, or null when it is not one. */
export function normalizeMxPattern(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  return HOST_RE.test(host) ? host : null;
}

/** The policy file's text, or null when MTA-STS is off for the domain. */
export function mtaStsPolicyText(mode: MtaStsMode, hostname: string, extraMx: string[]): string | null {
  if (mode === 'off') return null;
  const mx = [...new Set([hostname.toLowerCase(), ...extraMx.map((m) => m.toLowerCase())])];
  // CRLF line endings, as in the RFC's examples; senders accept LF too.
  return [
    'version: STSv1',
    `mode: ${mode}`,
    ...mx.map((host) => `mx: ${host}`),
    `max_age: ${MTA_STS_MAX_AGE[mode]}`,
    '',
  ].join('\r\n');
}

/**
 * The `id=` of the _mta-sts record: derived from the policy text, so it
 * changes exactly when the policy does (including when this server's host
 * name changes) and needs no stored counter. 1 to 32 letters and digits.
 */
export function mtaStsPolicyId(policy: string): string {
  return createHash('sha256').update(policy, 'utf8').digest('hex').slice(0, 20);
}

export interface MtaStsRecords {
  txt: { name: string; value: string };
  host: { name: string; type: 'CNAME'; value: string };
  tlsRpt: { name: string; value: string };
}

export function mtaStsRecords(domain: string, hostname: string, policy: string | null): MtaStsRecords {
  return {
    txt: { name: `_mta-sts.${domain}`, value: policy ? `v=STSv1; id=${mtaStsPolicyId(policy)}` : '' },
    host: { name: `mta-sts.${domain}`, type: 'CNAME', value: hostname },
    tlsRpt: { name: `_smtp._tls.${domain}`, value: tlsRptRecord(domain) },
  };
}

/** `mta-sts.example.org` (any case, optional port or trailing dot) → `example.org`, or null. */
export function domainFromPolicyHost(host: string | undefined | null): string | null {
  if (!host) return null;
  const name = host.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (!name.startsWith('mta-sts.')) return null;
  const domain = name.slice('mta-sts.'.length);
  return domain.includes('.') && HOST_RE.test(domain) && !domain.startsWith('*.') ? domain : null;
}
