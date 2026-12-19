import { describe, expect, it } from 'vitest';
import { ArchiveError, gunzipLimited, unzipFirst } from '../../../src/mail-ops/parse/archive';
import { belongsToDomain, DMARC_LIMITS, parseDmarcXml, ReportFormatError } from '../../../src/mail-ops/parse/dmarc';
import { decodeEncodedWords, parseMessage, readableHeader, textPreview } from '../../../src/mail-ops/parse/mime';
import { extractDmarcReport, extractTlsReport, ReportRejected, REPORT_LIMITS } from '../../../src/mail-ops/parse/report-message';
import { parseTlsReportJson, TLSRPT_LIMITS } from '../../../src/mail-ops/parse/tlsrpt';
import { decodeXmlBytes, parseXml, XmlError } from '../../../src/mail-ops/parse/xml';
import { recipientDomain } from '../../../src/mail-ops/reports.service';
import { dmarcXml, gzipSync, reportMail, tlsReportJson, zipOf } from './fixtures';

const NOW = Date.UTC(2026, 11, 11);

describe('XML reader', () => {
  it('reads elements, text, CDATA, entities and namespaces', () => {
    const root = parseXml('<?xml version="1.0"?><!-- c --><a:feedback xmlns:a="x"><b k="v>w">1 &amp; 2 &#65;&#x42;</b><c><![CDATA[<raw>]]></c><d/></a:feedback>');
    expect(root.name).toBe('feedback');
    expect(root.children.map((c) => c.name)).toEqual(['b', 'c', 'd']);
    expect(root.children[0]?.text).toBe('1 & 2 AB');
    expect(root.children[1]?.text).toBe('<raw>');
  });

  it('refuses document type declarations, so no entity can be expanded or fetched', () => {
    const laughs = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><feedback>&lol2;</feedback>';
    expect(() => parseXml(laughs)).toThrow(XmlError);
    const external = '<?xml version="1.0"?><!DOCTYPE f [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><feedback>&xxe;</feedback>';
    expect(() => parseXml(external)).toThrow(/document type/);
    expect(() => parseXml('<feedback>&xxe;</feedback>')).toThrow(/not allowed/);
    expect(() => parseXml('<feedback><!ENTITY x "y"></feedback>')).toThrow(XmlError);
  });

  it('refuses malformed and oversized documents', () => {
    expect(() => parseXml('<a><b></a></b>')).toThrow(/does not match/);
    expect(() => parseXml('<a>')).toThrow(/ends before/);
    expect(() => parseXml('<a/><b/>')).toThrow(/More than one root/);
    expect(() => parseXml('<a>x & y</a>')).toThrow(/bare/);
    expect(() => parseXml('')).toThrow(/empty/);
    const deep = '<a>'.repeat(30) + '</a>'.repeat(30);
    expect(() => parseXml(deep)).toThrow(/nested too deeply/);
  });

  it('decodes the encoding named in the XML declaration', () => {
    const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf\xe9</a>', 'latin1');
    expect(parseXml(decodeXmlBytes(latin1)).text).toBe('café');
  });
});

describe('DMARC aggregate reports', () => {
  it('reads the report metadata, policy and records', () => {
    const report = parseDmarcXml(
      dmarcXml({
        records: [
          { ip: '203.0.113.25', count: 10, dkim: 'pass', spf: 'pass' },
          { ip: '198.51.100.9', count: 2, dkim: 'fail', spf: 'fail', headerFrom: 'Example.org' },
          { ip: 'not-an-ip', count: 5, dkim: 'pass', spf: 'pass' },
        ],
      }),
      NOW,
    );
    expect(report).toMatchObject({
      reporterOrg: 'Example Receiver',
      reportId: '1234567890',
      policy: { domain: 'example.org', p: 'none', sp: 'none', adkim: 'r', aspf: 'r', pct: 100 },
    });
    expect(report.begin.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    // The record with an invalid address is skipped.
    expect(report.records).toHaveLength(2);
    expect(report.records[1]).toMatchObject({ sourceIp: '198.51.100.9', count: 2, dkimAligned: false, spfAligned: false, headerFrom: 'example.org' });
  });

  it('refuses reports that are not reports, lack an id, or have impossible dates', () => {
    expect(() => parseDmarcXml('<html></html>', NOW)).toThrow(ReportFormatError);
    expect(() => parseDmarcXml(dmarcXml({ reportId: '' }), NOW)).toThrow(/missing/);
    expect(() => parseDmarcXml(dmarcXml({ begin: Math.floor(NOW / 1000) + 30 * 86400 }), NOW)).toThrow(/out of range/);
    expect(() => parseDmarcXml(dmarcXml({ begin: 2000000000, end: 1000000000 }), NOW + 10 ** 12)).toThrow(/ends before/);
  });

  it('refuses a report with more records than the limit', () => {
    const records = Array.from({ length: DMARC_LIMITS.maxRecords + 1 }, () => ({ ip: '198.51.100.1', count: 1, dkim: 'pass' as const, spf: 'pass' as const }));
    expect(() => parseDmarcXml(dmarcXml({ records }), NOW)).toThrow(/more than/);
  });

  it('strips control characters before storing text', () => {
    const report = parseDmarcXml(dmarcXml({ org: 'Bad&#0;Org&#10;Name' }), NOW);
    expect(report.reporterOrg).toBe('Bad Org Name');
  });

  it('tells whether a reported domain belongs to a hosted domain', () => {
    expect(belongsToDomain('example.org', 'example.org')).toBe(true);
    expect(belongsToDomain('news.example.org.', 'example.org')).toBe(true);
    expect(belongsToDomain('badexample.org', 'example.org')).toBe(false);
    expect(belongsToDomain('example.org.evil.example', 'example.org')).toBe(false);
  });
});

describe('report mails', () => {
  const xml = Buffer.from(dmarcXml({}));

  it('finds a zipped, gzipped or plain XML report in a mail', () => {
    for (const [attachment, type, name] of [
      [zipOf('receiver!example.org!1!2.xml', xml), 'application/zip', 'report.zip'],
      [gzipSync(xml), 'application/gzip', 'report.xml.gz'],
      [xml, 'text/xml', 'report.xml'],
      [zipOf('report.xml', xml), 'application/octet-stream', 'report.zip'],
    ] as const) {
      const report = extractDmarcReport(reportMail({ to: 'dmarc-reports@example.org', attachment, contentType: type, filename: name }), NOW);
      expect(report.reportId).toBe('1234567890');
    }
  });

  it('stops a zip bomb at the limit instead of filling memory', () => {
    const bomb = Buffer.alloc(REPORT_LIMITS.maxXmlBytes + 1024 * 1024, 0x20);
    expect(() => gunzipLimited(gzipSync(bomb), REPORT_LIMITS.maxXmlBytes)).toThrow(ArchiveError);
    expect(() => unzipFirst(zipOf('r.xml', bomb, { declaredSize: 100 }), ['.xml'], REPORT_LIMITS.maxXmlBytes)).toThrow(/larger than/);
    expect(() => unzipFirst(zipOf('r.xml', bomb), ['.xml'], REPORT_LIMITS.maxXmlBytes)).toThrow(/larger than/);
    const mail = reportMail({ to: 'dmarc-reports@example.org', attachment: gzipSync(bomb), contentType: 'application/gzip', filename: 'r.xml.gz' });
    expect(() => extractDmarcReport(mail, NOW)).toThrow(ReportRejected);
  });

  it('refuses encrypted zips, damaged zips and mails without a report', () => {
    expect(() => unzipFirst(zipOf('r.xml', xml, { encrypted: true }), ['.xml'], 1e6)).toThrow(/Encrypted/);
    expect(() => unzipFirst(Buffer.from('PK\x03\x04garbage'), ['.xml'], 1e6)).toThrow(ArchiveError);
    const plain = Buffer.from('Delivered-To: dmarc-reports@example.org\r\nSubject: hi\r\n\r\nhello\r\n');
    expect(() => extractDmarcReport(plain, NOW)).toThrow(/no DMARC report/);
    const huge = Buffer.alloc(REPORT_LIMITS.maxMessageBytes + 1, 0x41);
    expect(() => extractDmarcReport(huge, NOW)).toThrow(/too large/);
  });

  it('refuses a report with an external entity hidden in a zip', () => {
    const evil = Buffer.from(dmarcXml({ extraBeforeRoot: '<!DOCTYPE f [<!ENTITY x SYSTEM "file:///etc/passwd">]>' }));
    const mail = reportMail({ to: 'dmarc-reports@example.org', attachment: zipOf('r.xml', evil), contentType: 'application/zip', filename: 'r.zip' });
    expect(() => extractDmarcReport(mail, NOW)).toThrow(/document type/);
  });

  it('reads the recipient domain from the Delivered-To header the pipe adds', () => {
    const mail = reportMail({ to: 'someone@example.net', deliveredTo: 'dmarc-reports+x@Example.ORG', attachment: xml, contentType: 'text/xml', filename: 'r.xml' });
    expect(recipientDomain(mail, 'dmarc')).toBe('example.org');
    expect(recipientDomain(mail, 'tlsrpt')).toBeNull();
    const none = reportMail({ to: 'dmarc-reports@example.org', deliveredTo: null, attachment: xml, contentType: 'text/xml', filename: 'r.xml' });
    expect(recipientDomain(none, 'dmarc')).toBeNull();
    const sneaky = reportMail({ to: 'x', deliveredTo: 'evil-dmarc-reports@example.org', attachment: xml, contentType: 'text/xml', filename: 'r.xml' });
    expect(recipientDomain(sneaky, 'dmarc')).toBeNull();
  });
});

describe('TLS reports', () => {
  it('reads totals and groups failures by kind and receiving server', () => {
    const report = parseTlsReportJson(tlsReportJson(), NOW);
    expect(report).toMatchObject({ reporterOrg: 'Example Receiver', success: 120, failure: 4 });
    expect(report.policies[0]).toMatchObject({ type: 'sts', domain: 'example.org', mxHosts: ['mail.example.org'] });
    expect(report.policies[0]?.failures).toEqual([{ resultType: 'certificate-expired', receivingMx: 'mail.example.org', count: 4 }]);
  });

  it('reads gzipped and plain JSON attachments from a mail', () => {
    const json = Buffer.from(tlsReportJson());
    for (const [attachment, type] of [
      [gzipSync(json), 'application/tlsrpt+gzip'],
      [json, 'application/tlsrpt+json'],
    ] as const) {
      const report = extractTlsReport(reportMail({ to: 'tls-reports@example.org', attachment, contentType: type, filename: 'r.json.gz' }), NOW);
      expect(report.failure).toBe(4);
    }
  });

  it('refuses invalid, incomplete and oversized reports', () => {
    expect(() => parseTlsReportJson('{not json', NOW)).toThrow(/not valid JSON/);
    expect(() => parseTlsReportJson('[]', NOW)).toThrow(/not a TLS report/);
    expect(() => parseTlsReportJson(JSON.stringify({ 'organization-name': 'x' }), NOW)).toThrow(/missing/);
    const many = JSON.parse(tlsReportJson()) as { policies: unknown[] };
    many.policies = Array.from({ length: TLSRPT_LIMITS.maxPolicies + 1 }, () => many.policies[0]);
    expect(() => parseTlsReportJson(JSON.stringify(many), NOW)).toThrow(/too many policies/);
    expect(() => parseTlsReportJson('x'.repeat(TLSRPT_LIMITS.maxJsonChars + 1), NOW)).toThrow(/too large/);
    const bomb = gzipSync(Buffer.alloc(REPORT_LIMITS.maxJsonBytes + 1024, 0x20));
    const mail = reportMail({ to: 'tls-reports@example.org', attachment: bomb, contentType: 'application/tlsrpt+gzip', filename: 'r.json.gz' });
    expect(() => extractTlsReport(mail, NOW)).toThrow(ReportRejected);
  });

  it('ignores negative and non-integer counts', () => {
    const odd = JSON.parse(tlsReportJson()) as { policies: Array<{ summary: Record<string, unknown> }> };
    (odd.policies[0] as { summary: Record<string, unknown> }).summary = { 'total-successful-session-count': -5, 'total-failure-session-count': 1.5 };
    const report = parseTlsReportJson(JSON.stringify(odd), NOW);
    expect(report.success).toBe(0);
    expect(report.failure).toBe(0);
  });
});

describe('MIME reader', () => {
  it('decodes encoded words, quoted-printable bodies and HTML previews', () => {
    expect(decodeEncodedWords('=?utf-8?B?Q2Fmw6k=?= =?utf-8?Q?_ouvert?=')).toBe('Café ouvert');
    const raw = Buffer.from(
      [
        'From: =?utf-8?Q?J=C3=BCrgen?= <j@example.net>',
        'Subject: Hello',
        'Content-Type: multipart/alternative; boundary=x',
        '',
        '--x',
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        '<p>Win =E2=82=AC1000</p><script>alert(1)</script>',
        '--x--',
      ].join('\r\n'),
    );
    const message = parseMessage(raw);
    expect(readableHeader(message.headers, 'from')).toBe('Jürgen <j@example.net>');
    expect(textPreview(message)).toBe('Win €1000');
  });

  it('stops at the part limit', () => {
    const parts = Array.from({ length: 60 }, () => '--x\r\nContent-Type: text/plain\r\n\r\nhi').join('\r\n');
    const raw = Buffer.from(`Content-Type: multipart/mixed; boundary=x\r\n\r\n${parts}\r\n--x--\r\n`);
    expect(() => parseMessage(raw)).toThrow(/too many parts/);
  });
});
