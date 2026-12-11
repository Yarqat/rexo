import { createSocket, type Socket } from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  domainFromPolicyHost,
  mtaStsPolicyId,
  mtaStsPolicyText,
  mtaStsRecords,
  normalizeMxPattern,
  suggestedDmarcRecord,
  tlsRptRecord,
} from '../../../src/mail-ops/mta-sts';
import { digestMessage, parseQuarantineHeader, signLink, verifyLink } from '../../../src/mail-ops/quarantine';
import { isPublicIpv4, normalizeRelayHost, passwordHint } from '../../../src/mail-ops/relay';
import { classifyRblAnswer, resolverStatus } from '../../../src/mail-ops/resolver-check';

describe('MTA-STS policy', () => {
  it('lists this server and the extra MX hosts, with the max_age for the mode', () => {
    expect(mtaStsPolicyText('off', 'mail.example.org', [])).toBeNull();
    expect(mtaStsPolicyText('testing', 'Mail.Example.org', ['mx2.example.net', 'mail.example.org'])).toBe(
      'version: STSv1\r\nmode: testing\r\nmx: mail.example.org\r\nmx: mx2.example.net\r\nmax_age: 86400\r\n',
    );
    expect(mtaStsPolicyText('enforce', 'mail.example.org', [])).toContain('max_age: 604800');
    expect(mtaStsPolicyText('none', 'mail.example.org', [])).toContain('mode: none');
  });

  it('derives an id that changes exactly when the policy changes', () => {
    const testing = mtaStsPolicyText('testing', 'mail.example.org', []) as string;
    const enforce = mtaStsPolicyText('enforce', 'mail.example.org', []) as string;
    expect(mtaStsPolicyId(testing)).toMatch(/^[0-9a-f]{20}$/);
    expect(mtaStsPolicyId(testing)).toBe(mtaStsPolicyId(mtaStsPolicyText('testing', 'mail.example.org', []) as string));
    expect(mtaStsPolicyId(testing)).not.toBe(mtaStsPolicyId(enforce));
    expect(mtaStsPolicyId(testing)).not.toBe(mtaStsPolicyId(mtaStsPolicyText('testing', 'mx.example.org', []) as string));
  });

  it('suggests the DNS records', () => {
    const policy = mtaStsPolicyText('testing', 'mail.example.org', []);
    const records = mtaStsRecords('example.org', 'mail.example.org', policy);
    expect(records.txt).toEqual({ name: '_mta-sts.example.org', value: `v=STSv1; id=${mtaStsPolicyId(policy as string)}` });
    expect(records.host).toEqual({ name: 'mta-sts.example.org', type: 'CNAME', value: 'mail.example.org' });
    expect(records.tlsRpt.value).toBe('v=TLSRPTv1; rua=mailto:tls-reports@example.org');
    expect(tlsRptRecord('example.org')).toBe(records.tlsRpt.value);
    expect(suggestedDmarcRecord('example.org')).toBe('v=DMARC1; p=none; rua=mailto:dmarc-reports@example.org');
  });

  it('reads the domain from the policy host name and refuses anything else', () => {
    expect(domainFromPolicyHost('MTA-STS.Example.org:443')).toBe('example.org');
    expect(domainFromPolicyHost('mta-sts.example.org.')).toBe('example.org');
    expect(domainFromPolicyHost('mail.example.org')).toBeNull();
    expect(domainFromPolicyHost('mta-sts.')).toBeNull();
    expect(domainFromPolicyHost('mta-sts.localhost')).toBeNull();
    expect(domainFromPolicyHost('mta-sts.*.example.org')).toBeNull();
    expect(domainFromPolicyHost(undefined)).toBeNull();
  });

  it('accepts MX host names and *. patterns only', () => {
    expect(normalizeMxPattern(' MX2.Example.net. ')).toBe('mx2.example.net');
    expect(normalizeMxPattern('*.example.net')).toBe('*.example.net');
    expect(normalizeMxPattern('mx2.example.net\nmode: none')).toBeNull();
    expect(normalizeMxPattern('203.0.113.5')).toBeNull();
    expect(normalizeMxPattern('a.*.example.net')).toBeNull();
  });
});

describe('relay host checks', () => {
  it('accepts public names and addresses, refuses internal ones', () => {
    expect(normalizeRelayHost('SMTP.Example.NET.')).toBe('smtp.example.net');
    expect(normalizeRelayHost('203.0.113.10')).toBe('203.0.113.10');
    for (const bad of ['postgres', 'localhost', '10.0.0.5', '127.0.0.1', '192.168.1.1', '172.20.0.3', '169.254.169.254', '100.64.0.1', 'relay.local', 'relay.internal', 'smtp.example.net:587', 'smtp example.net']) {
      expect(normalizeRelayHost(bad), bad).toBeNull();
    }
    expect(isPublicIpv4('8.8.8.8')).toBe(true);
    expect(isPublicIpv4('224.0.0.1')).toBe(false);
    expect(isPublicIpv4('::1')).toBe(false);
  });

  it('shows only the last four characters of a password', () => {
    expect(passwordHint('sk-very-secret-9f3a')).toBe('9f3a');
    expect(passwordHint('abc')).toBe('•••');
    expect(passwordHint(null)).toBeNull();
  });
});

describe('held mail helpers', () => {
  const secret = Buffer.alloc(32, 7);
  const org = '3f2b8a1e-1111-4222-8333-944455556666';

  it('reads the header Rspamd adds', () => {
    expect(parseQuarantineHeader(`score=17.25; org=${org}`)).toEqual({ score: 17.25, organizationId: org });
    expect(parseQuarantineHeader(`org=${org.toUpperCase()}`)).toEqual({ score: null, organizationId: org });
    expect(parseQuarantineHeader('score=20')).toBeNull();
    expect(parseQuarantineHeader(null)).toBeNull();
  });

  it('signs review links that cannot be changed or used after they expire', () => {
    const now = Date.UTC(2026, 11, 11);
    const token = signLink(secret, { m: 'id-1', r: 'hana@example.org', e: now / 1000 + 3600 });
    expect(verifyLink(secret, token, now)).toEqual({ m: 'id-1', r: 'hana@example.org', e: now / 1000 + 3600 });
    expect(verifyLink(secret, token, now + 7200_000)).toBeNull();
    expect(verifyLink(Buffer.alloc(32, 8), token, now)).toBeNull();
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ m: 'id-2', r: 'hana@example.org', e: now / 1000 + 3600 })).toString('base64url');
    expect(verifyLink(secret, `${forged}.${sig}`, now)).toBeNull();
    expect(verifyLink(secret, `${payload}.${sig}.x`, now)).toBeNull();
    expect(verifyLink(secret, 'garbage', now)).toBeNull();
  });

  it('writes a plain-text summary with one line per message and no header injection', () => {
    const text = digestMessage({
      from: 'postmaster@example.org',
      to: 'hana@example.org',
      hostname: 'mail.example.org',
      retentionDays: 14,
      canRelease: true,
      now: new Date(Date.UTC(2026, 11, 11, 8)),
      items: [{ receivedAt: new Date(Date.UTC(2026, 11, 10, 9, 30)), sender: 'x@example.net', subject: 'Win\r\nBcc: victim@example.com', link: 'https://mail.example.org/admin/held?token=t' }],
    });
    const head = text.slice(0, text.indexOf('\n\n'));
    const body = text.slice(text.indexOf('\n\n') + 2);
    expect(head).toMatch(/^From: Mail server <postmaster@example.org>$/m);
    expect(head).toMatch(/^Subject: One message is waiting for review$/m);
    expect(head).toMatch(/^Auto-Submitted: auto-generated$/m);
    expect(head).not.toContain('victim');
    expect(body).toContain('Subject: Win Bcc: victim@example.com');
    expect(text).toContain('Review:  https://mail.example.org/admin/held?token=t');
    expect(text).toContain('deleted after 14 days');
  });
});

describe('resolver check', () => {
  type Mode = 'answer' | 'refused-rbl' | 'silent';
  let server: Socket;
  let mode: Mode = 'answer';
  let addr = '';

  function reply(query: Buffer): Buffer | null {
    if (mode === 'silent') return null;
    let offset = 12;
    while (query[offset] !== 0) offset += (query[offset] ?? 0) + 1;
    const qtype = query.readUInt16BE(offset + 1);
    const end = offset + 5;
    const header = Buffer.from(query.subarray(0, 12));
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(1, 6);
    header.writeUInt16BE(0, 8);
    header.writeUInt16BE(0, 10);
    let rdata: Buffer;
    if (qtype === 12) {
      rdata = Buffer.from([9, ...Buffer.from('localhost'), 0]);
    } else {
      rdata = Buffer.from(mode === 'refused-rbl' ? [127, 255, 255, 254] : [127, 0, 0, 2]);
    }
    const answer = Buffer.concat([
      Buffer.from([0xc0, 0x0c, 0x00, qtype, 0x00, 0x01, 0, 0, 0, 60, rdata.length >> 8, rdata.length & 0xff]),
      rdata,
    ]);
    return Buffer.concat([header, query.subarray(12, end), answer]);
  }

  beforeAll(async () => {
    server = createSocket('udp4');
    server.on('message', (message, remote) => {
      const out = reply(message);
      if (out) server.send(out, remote.port, remote.address);
    });
    await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve));
    addr = `127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('classifies blocklist answers', () => {
    expect(classifyRblAnswer(['127.0.0.2'])).toBe('listed');
    expect(classifyRblAnswer(['127.255.255.254'])).toBe('refused');
    expect(classifyRblAnswer([])).toBe('empty');
  });

  it('reports a resolver that answers and a blocklist that works', async () => {
    mode = 'answer';
    expect(await resolverStatus(addr, 500)).toEqual({ problem: null, detail: expect.stringMatching(/blocklist checks work/) });
  });

  it('reports a blocklist that refuses the resolver', async () => {
    mode = 'refused-rbl';
    expect((await resolverStatus(addr, 500)).detail).toMatch(/refused/);
  });

  it('reports a resolver that does not answer as down', async () => {
    mode = 'silent';
    expect((await resolverStatus(addr, 200)).problem).toMatch(/did not answer/);
  });
});
