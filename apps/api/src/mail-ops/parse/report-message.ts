import { ArchiveError, gunzipLimited, isGzip, isZip, unzipFirst } from './archive';
import { type DmarcReportData, parseDmarcXml, ReportFormatError } from './dmarc';
import { MimeError, type MimeLeaf, parseMessage } from './mime';
import { parseTlsReportJson, type TlsReportData } from './tlsrpt';
import { decodeXmlBytes, XmlError } from './xml';

/** Limits for one report mail. Generous for real reports, small enough for a small server. */
export const REPORT_LIMITS = {
  /** The spool refuses bigger messages already; checked again here. */
  maxMessageBytes: 10 * 1024 * 1024,
  /** A decoded attachment before unpacking. */
  maxAttachmentBytes: 8 * 1024 * 1024,
  maxXmlBytes: 25 * 1024 * 1024,
  maxJsonBytes: 5 * 1024 * 1024,
  /** Attachments tried before giving up. */
  maxCandidates: 5,
};

/** Why a report mail could not be read, in words for the log. Never thrown for a valid report. */
export class ReportRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportRejected';
  }
}

export type ReportKind = 'dmarc' | 'tlsrpt';

const DMARC_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'application/gzip',
  'application/x-gzip',
  'application/xml',
  'text/xml',
  'application/octet-stream',
]);

const TLSRPT_TYPES = new Set([
  'application/tlsrpt+gzip',
  'application/tlsrpt+json',
  'application/gzip',
  'application/x-gzip',
  'application/json',
  'application/octet-stream',
]);

function candidates(leaves: MimeLeaf[], types: Set<string>, names: RegExp): MimeLeaf[] {
  return leaves
    .filter((leaf) => types.has(leaf.contentType) || (leaf.filename !== null && names.test(leaf.filename)))
    .slice(0, REPORT_LIMITS.maxCandidates);
}

function explain(err: unknown): string {
  if (err instanceof ArchiveError || err instanceof XmlError || err instanceof ReportFormatError || err instanceof MimeError) {
    return err.message;
  }
  return 'The report could not be read.';
}

function readMessage(raw: Buffer): MimeLeaf[] {
  if (raw.length > REPORT_LIMITS.maxMessageBytes) throw new ReportRejected('The report mail is too large.');
  try {
    return parseMessage(raw).leaves;
  } catch (err) {
    throw new ReportRejected(explain(err));
  }
}

/** Finds and reads the DMARC aggregate report attached to a mail. */
export function extractDmarcReport(raw: Buffer, now = Date.now()): DmarcReportData {
  const leaves = readMessage(raw);
  let lastProblem = 'The mail has no DMARC report attached.';
  for (const leaf of candidates(leaves, DMARC_TYPES, /\.(zip|gz|xml)$/i)) {
    try {
      if (leaf.data.length > REPORT_LIMITS.maxAttachmentBytes) throw new ReportRejected('The attached report is too large.');
      let xml: Buffer;
      if (isZip(leaf.data)) xml = unzipFirst(leaf.data, ['.xml'], REPORT_LIMITS.maxXmlBytes).data;
      else if (isGzip(leaf.data)) xml = gunzipLimited(leaf.data, REPORT_LIMITS.maxXmlBytes);
      else xml = leaf.data;
      if (xml.length > REPORT_LIMITS.maxXmlBytes) throw new ReportRejected('The report is too large once unpacked.');
      return parseDmarcXml(decodeXmlBytes(xml), now);
    } catch (err) {
      lastProblem = err instanceof ReportRejected ? err.message : explain(err);
    }
  }
  throw new ReportRejected(lastProblem);
}

/** Finds and reads the TLS report attached to a mail. */
export function extractTlsReport(raw: Buffer, now = Date.now()): TlsReportData {
  const leaves = readMessage(raw);
  let lastProblem = 'The mail has no TLS report attached.';
  for (const leaf of candidates(leaves, TLSRPT_TYPES, /\.(json|gz)$/i)) {
    try {
      if (leaf.data.length > REPORT_LIMITS.maxAttachmentBytes) throw new ReportRejected('The attached report is too large.');
      const json = isGzip(leaf.data) ? gunzipLimited(leaf.data, REPORT_LIMITS.maxJsonBytes) : leaf.data;
      if (json.length > REPORT_LIMITS.maxJsonBytes) throw new ReportRejected('The report is too large once unpacked.');
      return parseTlsReportJson(new TextDecoder('utf-8', { fatal: false }).decode(json), now);
    } catch (err) {
      lastProblem = err instanceof ReportRejected ? err.message : explain(err);
    }
  }
  throw new ReportRejected(lastProblem);
}
