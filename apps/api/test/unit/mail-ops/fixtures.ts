import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

/** Test helpers that build report mails the way receiving providers send them. */

export interface RecordSpec {
  ip: string;
  count: number;
  dkim: 'pass' | 'fail';
  spf: 'pass' | 'fail';
  headerFrom?: string;
}

export function dmarcXml(options: {
  domain?: string;
  reportId?: string;
  org?: string;
  begin?: number;
  end?: number;
  records?: RecordSpec[];
  extraBeforeRoot?: string;
}): string {
  const domain = options.domain ?? 'example.org';
  const begin = options.begin ?? Math.floor(Date.UTC(2026, 11, 1) / 1000);
  const end = options.end ?? begin + 86399;
  const records = (options.records ?? [{ ip: '203.0.113.25', count: 3, dkim: 'pass', spf: 'pass' }])
    .map(
      (r) => `
  <record>
    <row>
      <source_ip>${r.ip}</source_ip>
      <count>${r.count}</count>
      <policy_evaluated><disposition>none</disposition><dkim>${r.dkim}</dkim><spf>${r.spf}</spf></policy_evaluated>
    </row>
    <identifiers><header_from>${r.headerFrom ?? domain}</header_from></identifiers>
    <auth_results>
      <dkim><domain>${domain}</domain><selector>rexo202612</selector><result>${r.dkim}</result></dkim>
      <spf><domain>${domain}</domain><result>${r.spf}</result></spf>
    </auth_results>
  </record>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" ?>${options.extraBeforeRoot ?? ''}
<feedback>
  <version>1.0</version>
  <report_metadata>
    <org_name>${options.org ?? 'Example Receiver'}</org_name>
    <email>noreply-dmarc@receiver.example.net</email>
    <report_id>${options.reportId ?? '1234567890'}</report_id>
    <date_range><begin>${begin}</begin><end>${end}</end></date_range>
  </report_metadata>
  <policy_published>
    <domain>${domain}</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><sp>none</sp><pct>100</pct>
  </policy_published>${records}
</feedback>
`;
}

/** A zip with one stored-or-deflated file, written by hand (no library needed). */
export function zipOf(name: string, data: Buffer, options: { encrypted?: boolean; declaredSize?: number } = {}): Buffer {
  const compressed = deflateRawSync(data);
  const nameBuf = Buffer.from(name);
  const crc = crc32(data);
  const flags = options.encrypted ? 0x1 : 0;
  const size = options.declaredSize ?? data.length;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, nameBuf, compressed]);
  const cd = Buffer.concat([central, nameBuf]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cd, end]);
}

export { gzipSync };

/** A report mail with one base64 attachment, as Postfix's pipe hands it over (Delivered-To on top). */
export function reportMail(options: {
  to: string;
  attachment: Buffer;
  contentType: string;
  filename: string;
  deliveredTo?: string | null;
}): Buffer {
  const boundary = 'b1_test_boundary';
  const base64 = options.attachment.toString('base64').replace(/(.{76})/g, '$1\r\n');
  const lines = [
    ...(options.deliveredTo === null ? [] : [`Delivered-To: ${options.deliveredTo ?? options.to}`]),
    'From: noreply-dmarc@receiver.example.net',
    `To: ${options.to}`,
    'Subject: Report domain: example.org',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=us-ascii',
    '',
    'This is an aggregate report.',
    `--${boundary}`,
    `Content-Type: ${options.contentType}; name="${options.filename}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${options.filename}"`,
    '',
    base64,
    `--${boundary}--`,
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'latin1');
}

export function tlsReportJson(options: { domain?: string; reportId?: string; failures?: number } = {}): string {
  const domain = options.domain ?? 'example.org';
  return JSON.stringify({
    'organization-name': 'Example Receiver',
    'date-range': { 'start-datetime': '2026-12-01T00:00:00Z', 'end-datetime': '2026-12-01T23:59:59Z' },
    'contact-info': 'tls-reports@receiver.example.net',
    'report-id': options.reportId ?? '2026-12-01T00:00:00Z_example.org',
    policies: [
      {
        policy: { 'policy-type': 'sts', 'policy-string': ['version: STSv1', 'mode: testing'], 'policy-domain': domain, 'mx-host': ['mail.example.org'] },
        summary: { 'total-successful-session-count': 120, 'total-failure-session-count': options.failures ?? 4 },
        'failure-details': [
          { 'result-type': 'certificate-expired', 'sending-mta-ip': '198.51.100.7', 'receiving-mx-hostname': 'mail.example.org', 'failed-session-count': 3 },
          { 'result-type': 'certificate-expired', 'sending-mta-ip': '198.51.100.8', 'receiving-mx-hostname': 'mail.example.org.', 'failed-session-count': 1 },
        ],
      },
    ],
  });
}
