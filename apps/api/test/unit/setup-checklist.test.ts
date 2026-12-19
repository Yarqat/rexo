import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanText, MAX_REPORT_BYTES, parseInstallReport, type ReportCheck } from '../../src/system/install-report';
import {
  certificateItem,
  firewallItem,
  hostnameItem,
  type LiveResults,
  noteItem,
  port25Item,
  reportChecks,
  reverseDnsItem,
} from '../../src/system/setup-checklist';
import { domainItem, mailboxItem, parseLive, testEmailItem } from '../../src/system/setup-checklist.service';
import { SetupProbes, splitHostPort } from '../../src/system/setup-probes';

const run = promisify(execFile);
const HOST = 'mail.example.org';
const SERVER = { hostname: HOST, ipv4: '203.0.113.10', ipv6: null };

/** What the installer writes (installer/install.sh, render_install_report). */
function installerReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    generatedAt: '2026-12-18T10:00:00Z',
    rexoVersion: 'v1.2.0',
    hostname: HOST,
    ipv4: '203.0.113.10',
    ipv6: null,
    checks: [
      { id: 'dns_a', status: 'ok', title: `${HOST} points to this server.`, detail: 'This server\'s public IPv4 address is 203.0.113.10.', fix: '' },
      { id: 'dns_aaaa', status: 'ok', title: `${HOST} has no AAAA (IPv6) record.`, detail: 'This release uses IPv4 for mail, so no AAAA record is wanted yet.', fix: '' },
      {
        id: 'reverse_dns',
        status: 'warn',
        title: 'Reverse DNS does not match.',
        detail: 'Reverse DNS (PTR) is set at your server provider, not in your DNS zone.',
        fix: 'Set it at your provider.',
        current: 'static.10.113.0.203.example.net',
        expected: HOST,
      },
      { id: 'port25_out', status: 'fail', title: 'Outgoing port 25 is blocked.', detail: 'Port 25 out is how this server delivers mail to other providers.', fix: 'Ask your provider.' },
      {
        id: 'firewall',
        status: 'warn',
        title: 'A host firewall is active (ufw). Rexo does not change firewall rules.',
        detail: 'Rexo needs TCP ports 25, 80, 443, 465, 587, 993, 4190 open to the internet.',
        fix: 'Run these yourself.',
        ports: [25, 80, 443, 465, 587, 993, 4190],
        commands: ['ufw allow 25/tcp', 'ufw allow 80/tcp'],
      },
      { id: 'time_sync', status: 'ok', title: 'The clock is in sync.', detail: '', fix: '' },
      { id: 'memory', status: 'warn', title: 'There is 1.9 GB of memory and no swap.', detail: '', fix: 'Add 2 GB of swap.' },
    ],
    ...overrides,
  };
}

function live(overrides: Partial<LiveResults> = {}): LiveResults {
  return {
    checkedAt: '2026-12-19T10:00:00.000Z',
    a: { found: ['203.0.113.10'], failed: false },
    aaaa: { found: [], failed: false },
    ptr4: { ip: '203.0.113.10', found: [HOST], failed: false },
    ptr6: null,
    smtp: { ok: true, greeting: '220 mx.google.com ESMTP ready', target: 'gmail-smtp-in.l.google.com:25' },
    tls: {
      ok: true,
      certificate: { trusted: true, trustError: null, matchesHost: true, validFrom: '2026-12-01T00:00:00.000Z', validTo: '2027-03-01T00:00:00.000Z', issuer: "Let's Encrypt", names: [HOST] },
    },
    ...overrides,
  };
}

describe('install report parsing', () => {
  it('reads what the installer writes', () => {
    const read = parseInstallReport(JSON.stringify(installerReport()));
    expect(read.state).toBe('ok');
    if (read.state !== 'ok') return;
    expect(read.report).toMatchObject({ generatedAt: '2026-12-18T10:00:00.000Z', rexoVersion: 'v1.2.0', hostname: HOST, ipv4: '203.0.113.10', ipv6: null });
    expect(read.report.checks.map((c) => c.id)).toEqual(['dns_a', 'dns_aaaa', 'reverse_dns', 'port25_out', 'firewall', 'time_sync', 'memory']);
    expect(read.report.checks.find((c) => c.id === 'reverse_dns')).toMatchObject({ current: 'static.10.113.0.203.example.net', expected: HOST });
    expect(read.report.checks.find((c) => c.id === 'firewall')).toMatchObject({ ports: [25, 80, 443, 465, 587, 993, 4190], commands: ['ufw allow 25/tcp', 'ufw allow 80/tcp'] });
  });

  it.each([
    ['not JSON', '{nope', /not valid JSON/],
    ['an array', '[]', /not a JSON object/],
    ['another version', JSON.stringify(installerReport({ version: 2 })), /version/],
    ['no time', JSON.stringify(installerReport({ generatedAt: 'yesterday' })), /generatedAt/],
    ['a bad host name', JSON.stringify(installerReport({ hostname: 'not a host' })), /host name/],
    ['a bad IPv4 address', JSON.stringify(installerReport({ ipv4: '999.1.1.1' })), /IPv4/],
    ['an IPv6 address given as IPv4', JSON.stringify(installerReport({ ipv4: '2001:db8::1' })), /IPv4/],
    ['a bad IPv6 address', JSON.stringify(installerReport({ ipv6: 'fe80::zz' })), /IPv6/],
    ['checks that are not a list', JSON.stringify(installerReport({ checks: {} })), /list of checks/],
  ])('sets aside a report with %s', (_what, text, problem) => {
    const read = parseInstallReport(text);
    expect(read.state).toBe('invalid');
    if (read.state === 'invalid') expect(read.problem).toMatch(problem);
  });

  it('refuses a report that is too large', () => {
    const read = parseInstallReport(JSON.stringify(installerReport({ padding: 'x'.repeat(MAX_REPORT_BYTES) })));
    expect(read).toMatchObject({ state: 'invalid', problem: expect.stringMatching(/too large/) });
  });

  it('accepts a report the installer wrote before it knew the host name', () => {
    const read = parseInstallReport(JSON.stringify(installerReport({ hostname: null, ipv4: null })));
    expect(read).toMatchObject({ state: 'ok', report: { hostname: null, ipv4: null } });
  });

  it('drops check entries that do not fit, keeps the rest, and keeps only the first of each id', () => {
    const read = parseInstallReport(
      JSON.stringify(
        installerReport({
          checks: [
            { id: 'dns_a', status: 'ok', title: 'First' },
            { id: 'dns_a', status: 'warn', title: 'Second' },
            { id: 'shell', status: 'ok', title: 'Unknown id' },
            { id: 'memory', status: 'broken', title: 'Unknown status' },
            { id: 'time_sync', status: 'ok' },
            'not an object',
            { id: 'firewall', status: 'warn', title: 'Ports', ports: [25, 0, 70000, '80', 25, 443.5, 443], commands: ['ok 1', 42, `bad\u001b[31m`, 'x'.repeat(301)] },
          ],
        }),
      ),
    );
    expect(read.state).toBe('ok');
    if (read.state !== 'ok') return;
    expect(read.report.checks.map((c) => `${c.id}:${c.title}`)).toEqual(['dns_a:First', 'firewall:Ports']);
    const firewall = read.report.checks[1] as ReportCheck;
    expect(firewall.ports).toEqual([25, 443]);
    // The escape character is stripped, never passed on to the page.
    expect(firewall.commands).toEqual(['ok 1', 'bad[31m']);
  });

  it('strips control and direction-changing characters from text', () => {
    expect(cleanText('a\u0000b‮c', 10)).toBe('abc');
    expect(cleanText('line one\nline two', 100, true)).toBe('line one\nline two');
    expect(cleanText('line one\nline two', 100)).toBe('line oneline two');
    expect(cleanText('   ', 10)).toBeNull();
    expect(cleanText('too long', 3)).toBeNull();
    expect(cleanText(7, 10)).toBeNull();
  });
});

describe('server items', () => {
  const checks = (() => {
    const read = parseInstallReport(JSON.stringify(installerReport()));
    return reportChecks(read.state === 'ok' ? read.report : null);
  })();

  it("says the server's name points here when the A record is this server's address", () => {
    expect(hostnameItem(SERVER, live(), checks)).toMatchObject({ status: 'ok', source: 'live', records: [] });
  });

  it('gives the exact A record to add when it is missing, wrong or has extra addresses', () => {
    const missing = hostnameItem(SERVER, live({ a: { found: [], failed: false } }), checks);
    expect(missing).toMatchObject({ status: 'warn', records: [{ type: 'A', name: HOST, value: '203.0.113.10' }] });
    expect(missing.fix).toMatch(/add an A record for mail\.example\.org that points to 203\.0\.113\.10/);
    const wrong = hostnameItem(SERVER, live({ a: { found: ['198.51.100.7'], failed: false } }), checks);
    expect(wrong.detail).toMatch(/points to 198\.51\.100\.7, not to this server/);
    expect(wrong.fix).toMatch(/change the A record/);
    const extra = hostnameItem(SERVER, live({ a: { found: ['203.0.113.10', '198.51.100.7'], failed: false } }), checks);
    expect(extra.fix).toMatch(/keep only/);
  });

  it('asks for an AAAA record to be removed, because Rexo answers on IPv4 only', () => {
    const item = hostnameItem(SERVER, live({ aaaa: { found: ['2001:db8::1'], failed: false } }), checks);
    expect(item.status).toBe('warn');
    expect(item.fix).toMatch(/Remove the AAAA record/);
  });

  it("falls back to the report when DNS did not answer, and says so when there is no report", () => {
    const failed = live({ a: { found: [], failed: true } });
    expect(hostnameItem(SERVER, failed, checks)).toMatchObject({ status: 'ok', source: 'report' });
    expect(hostnameItem(SERVER, failed, new Map())).toMatchObject({ status: 'unknown', source: 'none' });
    expect(hostnameItem(SERVER, null, new Map())).toMatchObject({ status: 'unknown', detail: expect.stringMatching(/not been checked yet/) });
  });

  it('accepts any A record when this server\'s address is not known, and says to make sure', () => {
    const item = hostnameItem({ ...SERVER, ipv4: null }, live(), new Map());
    expect(item.status).toBe('ok');
    expect(item.detail).toMatch(/make sure/);
  });

  it('shows reverse DNS current against expected, with the record to set at the provider', () => {
    expect(reverseDnsItem(SERVER, live(), checks)).toMatchObject({ status: 'ok', source: 'live' });
    const wrong = reverseDnsItem(SERVER, live({ ptr4: { ip: '203.0.113.10', found: ['static.example.net'], failed: false } }), checks);
    expect(wrong).toMatchObject({ status: 'warn', records: [{ type: 'PTR', name: '203.0.113.10', value: HOST }] });
    expect(wrong.facts.map((f) => [f.label, f.value, f.ok])).toEqual([
      ['Now (203.0.113.10)', 'static.example.net', false],
      ['Expected', HOST, null],
    ]);
    expect(wrong.fix).toMatch(/find Reverse DNS or PTR for 203\.0\.113\.10 and set it to mail\.example\.org/);
    // A failed lookup shows the report's current and expected.
    const fallback = reverseDnsItem(SERVER, live({ ptr4: { ip: '203.0.113.10', found: [], failed: true } }), checks);
    expect(fallback).toMatchObject({ status: 'warn', source: 'report' });
    expect(fallback.facts.map((f) => f.value)).toEqual(['static.10.113.0.203.example.net', HOST]);
  });

  it('takes the firewall from the report, with generic commands when there is none', () => {
    expect(firewallItem(checks, true)).toMatchObject({ status: 'warn', source: 'report', commands: ['ufw allow 25/tcp', 'ufw allow 80/tcp'] });
    const none = firewallItem(new Map(), false);
    expect(none).toMatchObject({ status: 'unknown', source: 'none', ports: [25, 80, 443, 465, 587, 993, 4190] });
    expect(none.commands).toContain('sudo ufw allow 4190/tcp');
    expect(none.commands.at(-1)).toMatch(/^sudo firewall-cmd --permanent --add-port=25\/tcp .* && sudo firewall-cmd --reload$/);
  });

  it('reports outbound port 25 from the live test, and offers the relay when it is blocked', () => {
    expect(port25Item(live(), checks)).toMatchObject({ status: 'ok', source: 'live' });
    const blocked = port25Item(live({ smtp: { ok: false, reason: 'timeout', message: 'There was no answer within 5 seconds.', target: 'gmail-smtp-in.l.google.com:25' } }), checks);
    expect(blocked.status).toBe('warn');
    expect(blocked.detail).toMatch(/could not reach gmail-smtp-in\.l\.google\.com on port 25 \(there was no answer within 5 seconds\)/);
    expect(blocked.fix).toMatch(/Outbound relay/);
    // A name that could not be looked up says nothing about the port: the report's answer is shown.
    const unknown = port25Item(live({ smtp: { ok: false, reason: 'not_found', message: 'x', target: 'gmail-smtp-in.l.google.com:25' } }), checks);
    expect(unknown).toMatchObject({ status: 'warn', source: 'report' });
  });

  it('checks the certificate live: trusted, temporary, missing, expiring', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');
    expect(certificateItem(SERVER, live(), true, now)).toMatchObject({ status: 'ok' });
    const temporary = certificateItem(
      SERVER,
      live({ tls: { ok: true, certificate: { trusted: false, trustError: 'DEPTH_ZERO_SELF_SIGNED_CERT', matchesHost: true, validFrom: null, validTo: null, issuer: 'Caddy Local Authority', names: [HOST] } } }),
      false,
      now,
    );
    expect(temporary.status).toBe('warn');
    expect(temporary.fix).toMatch(/must point to this server first.*Port 80 must be open/);
    const none = certificateItem(SERVER, live({ tls: { ok: false, reason: 'handshake', message: 'x' } }), true, now);
    expect(none).toMatchObject({ status: 'warn', detail: expect.stringMatching(/no certificate/) });
    expect(none.fix).not.toMatch(/must point/);
    const expiring = certificateItem(
      SERVER,
      live({ tls: { ok: true, certificate: { trusted: true, trustError: null, matchesHost: true, validFrom: null, validTo: '2026-12-25T00:00:00.000Z', issuer: "Let's Encrypt", names: [HOST] } } }),
      true,
      now,
    );
    expect(expiring).toMatchObject({ status: 'warn', detail: expect.stringMatching(/runs out in 5 days/) });
    expect(certificateItem(SERVER, live({ tls: { ok: false, reason: 'refused', message: 'The connection was refused.' } }), true, now)).toMatchObject({ status: 'unknown' });
  });

  it('turns time sync and memory into notes', () => {
    expect(noteItem('time_sync', checks, true)).toMatchObject({ status: 'ok', title: 'Time sync' });
    expect(noteItem('memory', checks, true)).toMatchObject({ status: 'warn', fix: 'Add 2 GB of swap.' });
    expect(noteItem('memory', new Map(), false)).toMatchObject({ status: 'unknown', source: 'none' });
  });
});

describe('product items', () => {
  const domain = { id: 'd1', name: 'example.org', displayName: 'example.org', verified: true, dnsOk: true, failing: [], dnsCheckedAt: null };

  it('walks the first domain from added to verified to DNS right', () => {
    expect(domainItem(null).status).toBe('todo');
    expect(domainItem({ ...domain, verified: false }).status).toBe('warn');
    expect(domainItem({ ...domain, dnsOk: null }).status).toBe('unknown');
    const failing = domainItem({ ...domain, dnsOk: false, failing: ['MX', 'SPF'] });
    expect(failing).toMatchObject({ status: 'warn', detail: expect.stringMatching(/MX, SPF are not right yet/) });
    expect(domainItem(domain).status).toBe('ok');
  });

  it('counts the first mailbox', () => {
    expect(mailboxItem(null).status).toBe('todo');
    expect(mailboxItem({ id: 'm1', address: 'hana@example.org' })).toMatchObject({ status: 'ok', detail: expect.stringMatching(/hana@example\.org/) });
  });

  it('counts a test message seen in the trace, or one the owner noted', () => {
    const none = { source: null, at: null, from: null, to: null, status: null, detail: null };
    expect(testEmailItem(none, { id: 'm1', address: 'hana@example.org' })).toMatchObject({ status: 'todo', fix: expect.stringMatching(/Sign in to webmail as hana@example\.org.*Show original/) });
    const sent = { source: 'trace' as const, at: new Date('2026-12-19T09:30:00Z'), from: 'hana@example.org', to: 'x@gmail.com', status: 'sent', detail: '250 OK' };
    expect(testEmailItem(sent, null)).toMatchObject({ status: 'ok', detail: expect.stringMatching(/x@gmail\.com.*2026-12-19 09:30 UTC/) });
    expect(testEmailItem({ ...sent, status: 'bounced', detail: '550 5.7.26 unauthenticated' }, null)).toMatchObject({ status: 'warn', detail: expect.stringMatching(/bounced: 550/) });
    expect(testEmailItem({ ...none, source: 'owner', at: new Date() }, null).status).toBe('ok');
  });

  it('reads back only live results in the shape it stores', () => {
    expect(parseLive(live())).not.toBeNull();
    expect(parseLive(null)).toBeNull();
    expect(parseLive({ ...live(), a: { found: [1], failed: false } })).toBeNull();
    expect(parseLive({ ...live(), checkedAt: 'never' })).toBeNull();
  });
});

describe('network probes', () => {
  const probes = new SetupProbes();
  let smtp: Server;
  let greeting = '220 mx.example.net ESMTP\r\n';
  let received = '';
  let tls: TlsServer;
  let dir = '';

  beforeAll(async () => {
    smtp = createServer((socket: Socket) => {
      socket.setEncoding('latin1');
      socket.on('data', (chunk: string) => (received += chunk));
      if (greeting) socket.write(greeting);
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));

    dir = await mkdtemp(path.join(tmpdir(), 'rexo-setup-probe-'));
    const key = path.join(dir, 'key.pem');
    const crt = path.join(dir, 'cert.pem');
    await run('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', key, '-out', crt, '-days', '30', '-subj', `/CN=${HOST}/O=Test Issuer`,
      '-addext', `subjectAltName=DNS:${HOST}`,
    ]);
    tls = createTlsServer({ key: await readFile(key), cert: await readFile(crt) }, (socket) => socket.end());
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    await new Promise((resolve) => smtp.close(resolve));
    await new Promise((resolve) => tls.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const addr = (server: Server) => `127.0.0.1:${(server.address() as AddressInfo).port}`;

  it('reads a greeting, then says QUIT and nothing else', async () => {
    received = '';
    expect(await probes.smtpGreeting(addr(smtp), 2000)).toEqual({ ok: true, greeting: '220 mx.example.net ESMTP' });
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toBe('QUIT\r\n');
  });

  it('waits for the last line of a greeting over several lines', async () => {
    greeting = '220-mx.example.net first\r\n220 mx.example.net ready\r\n';
    expect(await probes.smtpGreeting(addr(smtp), 2000)).toEqual({ ok: true, greeting: '220 mx.example.net ready' });
  });

  it('calls a refusal to talk a protocol problem', async () => {
    greeting = '554 no service here\r\n';
    expect(await probes.smtpGreeting(addr(smtp), 2000)).toMatchObject({ ok: false, reason: 'protocol' });
  });

  it('gives up after the timeout when no greeting comes, as when port 25 is blocked', async () => {
    greeting = '';
    const started = Date.now();
    expect(await probes.smtpGreeting(addr(smtp), 300)).toMatchObject({ ok: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
    greeting = '220 mx.example.net ESMTP\r\n';
  });

  it('reports a closed port as refused', async () => {
    expect(await probes.smtpGreeting('127.0.0.1:1', 2000)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await probes.certificate('127.0.0.1:1', HOST, 2000)).toMatchObject({ ok: false, reason: 'refused' });
  });

  it('reads the certificate offered for the host name without trusting it', async () => {
    const result = await probes.certificate(addr(tls), HOST, 2000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.certificate).toMatchObject({ trusted: false, matchesHost: true, issuer: 'Test Issuer', names: [HOST] });
    expect(result.certificate.trustError).toMatch(/SELF_SIGNED/);
    expect(Date.parse(result.certificate.validTo ?? '')).toBeGreaterThan(Date.now());
    const other = await probes.certificate(addr(tls), 'other.example.net', 2000);
    expect(other.ok && other.certificate.matchesHost).toBe(false);
  });

  it('calls a server that does not speak TLS a handshake failure', async () => {
    expect(await probes.certificate(addr(smtp), HOST, 2000)).toMatchObject({ ok: false, reason: 'handshake' });
  });

  it('splits host and port, with brackets around IPv6', () => {
    expect(splitHostPort('caddy:443')).toEqual({ host: 'caddy', port: 443 });
    expect(splitHostPort('[2001:db8::1]:25')).toEqual({ host: '2001:db8::1', port: 25 });
  });
});
