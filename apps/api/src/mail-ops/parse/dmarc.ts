import { isIP } from 'node:net';
import { child, childrenNamed, parseXml, textAt, type XmlNode } from './xml';

/** A DMARC aggregate report (RFC 7489 appendix C), reduced to what Rexo stores. */
export interface DmarcReportData {
  reporterOrg: string;
  reporterEmail: string;
  reportId: string;
  begin: Date;
  end: Date;
  policy: { domain: string; p: string; sp: string; adkim: string; aspf: string; pct: number | null };
  records: DmarcRecordData[];
}

export interface DmarcRecordData {
  sourceIp: string;
  count: number;
  disposition: string;
  /** DMARC's own verdict on alignment (policy_evaluated), not the raw check results. */
  dkimAligned: boolean;
  spfAligned: boolean;
  headerFrom: string;
  envelopeFrom: string;
  dkimDomain: string;
  dkimResult: string;
  spfDomain: string;
  spfResult: string;
}

export class ReportFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportFormatError';
  }
}

export const DMARC_LIMITS = {
  maxRecords: 20_000,
  maxCount: 1_000_000_000,
};

/** Text safe to store: no control characters (PostgreSQL refuses NUL), bounded length. */
export function clean(value: string, max = 255): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

const EARLIEST = Date.UTC(2000, 0, 1);

function epoch(value: string, what: string, now: number): Date {
  if (!/^\d{1,12}$/.test(value)) throw new ReportFormatError(`The report's ${what} is not a valid time.`);
  const ms = Number(value) * 1000;
  // Two days of slack for clocks and time zones; nothing from the far future.
  if (ms < EARLIEST || ms > now + 2 * 86400_000) throw new ReportFormatError(`The report's ${what} is out of range.`);
  return new Date(ms);
}

function word(value: string): string {
  return clean(value, 32).toLowerCase();
}

function parseRecord(node: XmlNode): DmarcRecordData | null {
  const row = child(node, 'row');
  const sourceIp = textAt(row, 'source_ip');
  if (!isIP(sourceIp)) return null;
  const countText = textAt(row, 'count');
  if (!/^\d{1,10}$/.test(countText)) return null;
  const count = Number(countText);
  if (count > DMARC_LIMITS.maxCount) return null;
  const evaluated = child(row, 'policy_evaluated');
  const auth = child(node, 'auth_results');
  const dkim = childrenNamed(auth, 'dkim');
  // Prefer a passing signature: it is the one that explains a pass.
  const dkimShown = dkim.find((d) => textAt(d, 'result').toLowerCase() === 'pass') ?? dkim[0];
  const spf = childrenNamed(auth, 'spf')[0];
  return {
    sourceIp: sourceIp.toLowerCase(),
    count,
    disposition: word(textAt(evaluated, 'disposition')),
    dkimAligned: textAt(evaluated, 'dkim').toLowerCase() === 'pass',
    spfAligned: textAt(evaluated, 'spf').toLowerCase() === 'pass',
    headerFrom: clean(textAt(node, 'identifiers', 'header_from')).toLowerCase(),
    envelopeFrom: clean(textAt(node, 'identifiers', 'envelope_from')).toLowerCase(),
    dkimDomain: clean(textAt(dkimShown, 'domain')).toLowerCase(),
    dkimResult: word(textAt(dkimShown, 'result')),
    spfDomain: clean(textAt(spf, 'domain')).toLowerCase(),
    spfResult: word(textAt(spf, 'result')),
  };
}

/** Reads the XML of one aggregate report. Throws ReportFormatError or XmlError. */
export function parseDmarcXml(xml: string, now = Date.now()): DmarcReportData {
  const root = parseXml(xml);
  if (root.name !== 'feedback') throw new ReportFormatError('This is not a DMARC aggregate report.');
  const meta = child(root, 'report_metadata');
  const published = child(root, 'policy_published');
  const reporterOrg = clean(textAt(meta, 'org_name'));
  const reportId = clean(textAt(meta, 'report_id'));
  const domain = clean(textAt(published, 'domain')).toLowerCase().replace(/\.$/, '');
  if (!reporterOrg || !reportId || !domain) {
    throw new ReportFormatError('The report is missing its sender, its id or the domain it is about.');
  }
  const begin = epoch(textAt(meta, 'date_range', 'begin'), 'start', now);
  const end = epoch(textAt(meta, 'date_range', 'end'), 'end', now);
  if (end < begin) throw new ReportFormatError("The report's time range ends before it starts.");

  const recordNodes = childrenNamed(root, 'record');
  if (recordNodes.length > DMARC_LIMITS.maxRecords) {
    throw new ReportFormatError(`The report has more than ${DMARC_LIMITS.maxRecords} records.`);
  }
  const records = recordNodes.map(parseRecord).filter((r): r is DmarcRecordData => r !== null);
  const pctText = textAt(published, 'pct');
  const pct = /^\d{1,3}$/.test(pctText) && Number(pctText) <= 100 ? Number(pctText) : null;

  return {
    reporterOrg,
    reporterEmail: clean(textAt(meta, 'email')),
    reportId,
    begin,
    end,
    policy: {
      domain,
      p: word(textAt(published, 'p')),
      sp: word(textAt(published, 'sp')),
      adkim: word(textAt(published, 'adkim')),
      aspf: word(textAt(published, 'aspf')),
      pct,
    },
    records,
  };
}

/** True when `reported` is the domain itself or one of its subdomains. */
export function belongsToDomain(reported: string, domain: string): boolean {
  const r = reported.toLowerCase().replace(/\.$/, '');
  const d = domain.toLowerCase();
  return r === d || r.endsWith(`.${d}`);
}
