import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SETUP_LIVE_KEY } from '../../src/system/setup-checklist.service';
import { type Client, HOSTNAME, PUBLIC_IP, startApp, type TestApp } from './harness';

const run = promisify(execFile);

const ITEM = ['id', 'status', 'title', 'detail', 'fix', 'facts', 'records', 'ports', 'commands', 'source', 'checking'];
const CHECKLIST = [
  'hostname', 'ipv4', 'ipv6', 'report', 'items', 'notes', 'done', 'total', 'checkedAt', 'checking', 'recheckAfter', 'hidden', 'hiddenAt', 'domain', 'mailbox', 'testEmail',
];

function report(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    generatedAt: '2026-12-18T10:00:00Z',
    rexoVersion: 'v1.2.0',
    hostname: HOSTNAME,
    ipv4: PUBLIC_IP,
    ipv6: null,
    checks: [
      { id: 'dns_a', status: 'ok', title: `${HOSTNAME} points to this server.`, detail: '', fix: '' },
      { id: 'reverse_dns', status: 'warn', title: 'Reverse DNS is not set.', detail: '', fix: 'Set it at your provider.', current: null, expected: HOSTNAME },
      { id: 'port25_out', status: 'fail', title: 'Outgoing port 25 is blocked.', detail: '', fix: 'Ask your provider.' },
      { id: 'firewall', status: 'warn', title: 'A host firewall is active (ufw).', detail: '', fix: 'Run these yourself.', ports: [25, 80, 443], commands: ['ufw allow 25/tcp'] },
      { id: 'time_sync', status: 'ok', title: 'The clock is in sync.', detail: '', fix: '' },
      { id: 'memory', status: 'warn', title: 'There is 1.9 GB of memory and no swap.', detail: '', fix: 'Add 2 GB of swap.' },
    ],
    ...overrides,
  });
}

describe('setup checklist', () => {
  let t: TestApp;
  let owner: Client;
  let hostDir: string;
  let smtp: Server;
  let smtpGreets = true;
  let tls: TlsServer;
  let certDir: string;

  /** Asks until the background live checks have finished. */
  async function settled(client: Client = owner) {
    for (let i = 0; i < 100; i += 1) {
      const res = await client.get('/system/setup-checklist');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      if (!res.body.checking && res.body.checkedAt) return res.body;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('The live checks did not finish.');
  }

  /** Makes the last live run look older than 30 seconds. */
  async function age(): Promise<void> {
    const row = await t.db.setting.findUniqueOrThrow({ where: { key: SETUP_LIVE_KEY } });
    const value = { ...(row.value as Record<string, unknown>), checkedAt: new Date(Date.now() - 60_000).toISOString() };
    await t.db.setting.update({ where: { key: SETUP_LIVE_KEY }, data: { value } });
  }

  const item = (body: { items: Array<{ id: string }> }, id: string) => body.items.find((i) => i.id === id) as Record<string, any>;

  beforeAll(async () => {
    hostDir = await mkdtemp(path.join(tmpdir(), 'rexo-setup-host-'));
    smtp = createServer((socket) => {
      if (smtpGreets) socket.write('220 mx.test ESMTP\r\n');
      socket.on('data', () => socket.end());
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    certDir = await mkdtemp(path.join(tmpdir(), 'rexo-setup-cert-'));
    await run('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem'), '-days', '30', '-subj', `/CN=${HOSTNAME}`,
      '-addext', `subjectAltName=DNS:${HOSTNAME}`,
    ]);
    tls = createTlsServer({ key: await readFile(path.join(certDir, 'key.pem')), cert: await readFile(path.join(certDir, 'cert.pem')) }, (s) => s.end());
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));

    t = await startApp({
      REXO_HOST_DIR: hostDir,
      REXO_SETUP_SMTP_PROBE: `127.0.0.1:${(smtp.address() as AddressInfo).port}`,
      REXO_SETUP_TLS_ADDR: `127.0.0.1:${(tls.address() as AddressInfo).port}`,
    });
    owner = await t.bootstrap();
  });
  afterAll(async () => {
    await t.close();
    await new Promise((resolve) => smtp.close(resolve));
    await new Promise((resolve) => tls.close(resolve));
    await rm(hostDir, { recursive: true, force: true });
    await rm(certDir, { recursive: true, force: true });
  });

  describe('who may use it', () => {
    it('is for the server owner only', async () => {
      const orgId = (await owner.get('/organizations')).body.items[0].id;
      expect((await owner.post('/admins', { email: 'org@example.net', name: 'Org', password: 'org-admin-password-1', roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(201);
      const orgAdmin = t.client();
      expect((await orgAdmin.login('org@example.net', 'org-admin-password-1')).status).toBe(200);
      expect((await orgAdmin.get('/system/setup-checklist')).status).toBe(403);
      expect((await orgAdmin.post('/system/setup-checklist/recheck')).status).toBe(403);
      expect((await orgAdmin.post('/system/setup-checklist/test-email')).status).toBe(403);
      expect((await orgAdmin.request('PUT', '/system/setup-checklist/hidden', { body: { hidden: true } })).status).toBe(403);
      expect((await t.client().get('/system/setup-checklist')).status).toBe(401);
    });

    it('needs the CSRF header on every change from a browser', async () => {
      for (const res of [
        await owner.post('/system/setup-checklist/recheck', {}, { csrf: false }),
        await owner.post('/system/setup-checklist/test-email', {}, { csrf: false }),
        await owner.request('PUT', '/system/setup-checklist/hidden', { body: { hidden: true }, csrf: false }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('csrf_failed');
      }
    });

    it('is in the OpenAPI document', async () => {
      const paths = Object.keys((await t.client().get('/openapi.json')).body.paths);
      for (const p of ['', '/recheck', '/hidden', '/test-email']) expect(paths).toContain(`/api/v1/system/setup-checklist${p}`);
    });
  });

  describe('without an install report (installed before it existed)', () => {
    it('falls back to the live checks and says the report is missing', async () => {
      const first = await owner.get('/system/setup-checklist');
      expect(first.status).toBe(200);
      expect(Object.keys(first.body).sort()).toEqual([...CHECKLIST].sort());
      expect(first.body.report).toEqual({ state: 'missing', problem: null, generatedAt: null, rexoVersion: null });

      const body = await settled();
      expect(body).toMatchObject({ hostname: HOSTNAME, ipv4: PUBLIC_IP, ipv6: null, total: 8, hidden: false, domain: null, mailbox: null });
      expect(body.items.map((i: { id: string }) => i.id)).toEqual(['hostname', 'reverse_dns', 'firewall', 'port25_out', 'certificate', 'domain', 'mailbox', 'test_email']);
      for (const i of [...body.items, ...body.notes]) expect(Object.keys(i).sort()).toEqual([...ITEM].sort());
      // Nothing published in DNS yet: the exact A record to add.
      expect(item(body, 'hostname')).toMatchObject({ status: 'warn', source: 'live', records: [{ type: 'A', name: HOSTNAME, value: PUBLIC_IP }] });
      expect(item(body, 'reverse_dns')).toMatchObject({ status: 'warn', source: 'live', records: [{ type: 'PTR', name: PUBLIC_IP, value: HOSTNAME }] });
      expect(item(body, 'firewall')).toMatchObject({ status: 'unknown', source: 'none' });
      expect(item(body, 'port25_out')).toMatchObject({ status: 'ok', source: 'live' });
      // A self-signed certificate: not issued by Let's Encrypt yet.
      expect(item(body, 'certificate')).toMatchObject({ status: 'warn', source: 'live' });
      expect(item(body, 'domain').status).toBe('todo');
      expect(body.notes.map((n: { status: string }) => n.status)).toEqual(['unknown', 'unknown']);
      expect(body.done).toBe(1);
    });
  });

  describe('with an install report', () => {
    it('sets aside a report that does not fit, and one for another host name', async () => {
      await writeFile(path.join(hostDir, 'install-report.json'), '{"version": 1');
      expect((await owner.get('/system/setup-checklist')).body.report).toMatchObject({ state: 'invalid', problem: expect.stringMatching(/not valid JSON/) });
      await writeFile(path.join(hostDir, 'install-report.json'), report({ hostname: 'other.example.net' }));
      expect((await owner.get('/system/setup-checklist')).body.report).toMatchObject({ state: 'invalid', problem: expect.stringMatching(/other\.example\.net/) });
    });

    it('uses the report for what the API cannot see and the live checks for the rest', async () => {
      await writeFile(path.join(hostDir, 'install-report.json'), report());
      t.dns.aRecords.set(HOSTNAME, [PUBLIC_IP]);
      t.dns.ptrRecords.set(PUBLIC_IP, [HOSTNAME]);
      await age();
      await owner.get('/system/setup-checklist');
      const body = await settled();
      expect(body.report).toEqual({ state: 'ok', problem: null, generatedAt: '2026-12-18T10:00:00.000Z', rexoVersion: 'v1.2.0' });
      expect(item(body, 'hostname')).toMatchObject({ status: 'ok', source: 'live' });
      // Live reverse DNS is right now, whatever the (older) report said.
      expect(item(body, 'reverse_dns')).toMatchObject({ status: 'ok', source: 'live' });
      expect(item(body, 'firewall')).toMatchObject({ status: 'warn', source: 'report', ports: [25, 80, 443], commands: ['ufw allow 25/tcp'] });
      // The live port 25 test wins over the report's "blocked".
      expect(item(body, 'port25_out')).toMatchObject({ status: 'ok', source: 'live' });
      expect(body.notes.map((n: { id: string; status: string }) => `${n.id}:${n.status}`)).toEqual(['time_sync:ok', 'memory:warn']);
    });

    it('shows the report when a live check cannot be made', async () => {
      t.dns.failing.add(HOSTNAME);
      t.dns.failing.add(PUBLIC_IP);
      smtpGreets = false;
      await age();
      const body = await (await owner.post('/system/setup-checklist/recheck')).body;
      expect(item(body, 'hostname')).toMatchObject({ status: 'ok', source: 'report' });
      expect(item(body, 'reverse_dns')).toMatchObject({ status: 'warn', source: 'report' });
      // No greeting within the timeout: a definite live answer.
      expect(item(body, 'port25_out')).toMatchObject({ status: 'warn', source: 'live', fix: expect.stringMatching(/Outbound relay/) });
      t.dns.failing.clear();
      smtpGreets = true;
    });
  });

  describe('re-checks', () => {
    it('run at most once every 30 seconds', async () => {
      await age();
      const first = await owner.post('/system/setup-checklist/recheck');
      expect(first.status).toBe(200);
      expect(first.body.checking).toBe(false);
      const again = await owner.post('/system/setup-checklist/recheck');
      expect(again.status).toBe(429);
      expect(Number(again.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(again.body.error.message).toMatch(/less than 30 seconds ago/);
      // Reading the checklist meanwhile shows the cached results and starts nothing.
      const read = await owner.get('/system/setup-checklist');
      expect(read.body).toMatchObject({ checking: false, checkedAt: first.body.checkedAt });
    });
  });

  describe('domains, mailboxes and a test message', () => {
    it("follows the first domain's DNS records with the domain DNS check", async () => {
      const orgId = (await owner.get('/organizations')).body.items[0].id;
      const domain = (await owner.post('/domains', { organizationId: orgId, name: 'example.org' })).body;
      await age();
      let body = (await owner.post('/system/setup-checklist/recheck')).body;
      expect(body.domain).toMatchObject({ id: domain.id, name: 'example.org', verified: true, dnsOk: false });
      expect(body.domain.failing).toEqual(expect.arrayContaining(['MX', 'SPF', 'DKIM', 'DMARC']));
      expect(item(body, 'domain').status).toBe('warn');

      const dns = (await owner.get(`/domains/${domain.id}/dns`)).body.records as Array<{ type: string; name: string; expected: string }>;
      for (const r of dns) {
        if (r.type === 'MX') t.dns.mxRecords.set('example.org', [{ exchange: HOSTNAME, priority: 10 }]);
        else if (r.type !== 'PTR') t.dns.txtRecords.set(r.name, [...(t.dns.txtRecords.get(r.name) ?? []), r.expected]);
      }
      await age();
      body = (await owner.post('/system/setup-checklist/recheck')).body;
      expect(body.domain).toMatchObject({ dnsOk: true, failing: [] });
      expect(item(body, 'domain').status).toBe('ok');
    });

    it('counts the first mailbox, but not a shared one', async () => {
      const domainId = (await owner.get('/domains')).body.items[0].id;
      await t.db.mailbox.create({ data: { domainId, localPart: 'support', address: 'support@example.org', passwordHash: 'x', shared: true } });
      expect((await owner.get('/system/setup-checklist')).body.mailbox).toBeNull();
      const hana = (await owner.post('/mailboxes', { domainId, localPart: 'hana', password: 'hana-password-123' })).body;
      const body = (await owner.get('/system/setup-checklist')).body;
      expect(body.mailbox).toEqual({ id: hana.id, address: 'hana@example.org' });
      expect(item(body, 'mailbox').status).toBe('ok');
      expect(item(body, 'test_email')).toMatchObject({ status: 'todo', fix: expect.stringMatching(/webmail as hana@example\.org/) });
    });

    it('sees a message a mailbox sent to another provider in the message trace', async () => {
      const at = new Date();
      // Mail between hosted domains does not count.
      const local = await t.db.deliveryMessage.create({ data: { queueId: 'AB0000001', sender: 'hana@example.org', login: 'hana@example.org', firstAt: at, lastAt: at } });
      await t.db.deliveryEvent.create({ data: { deliveryMessageId: local.id, queueId: local.queueId, recipient: 'other@example.org', status: 'sent', at, dedupeKey: 'setup-1' } });
      expect((await owner.get('/system/setup-checklist')).body.testEmail.source).toBeNull();

      const out = await t.db.deliveryMessage.create({ data: { queueId: 'AB0000002', sender: 'hana@example.org', login: 'hana@example.org', firstAt: at, lastAt: at } });
      await t.db.deliveryEvent.create({ data: { deliveryMessageId: out.id, queueId: out.queueId, recipient: 'friend@gmail.example', status: 'bounced', detail: '550 5.7.26 unauthenticated', at, dedupeKey: 'setup-2' } });
      let body = (await owner.get('/system/setup-checklist')).body;
      expect(body.testEmail).toMatchObject({ source: 'trace', status: 'bounced', from: 'hana@example.org', to: 'friend@gmail.example', detail: '550 5.7.26 unauthenticated' });
      expect(item(body, 'test_email').status).toBe('warn');

      await t.db.deliveryEvent.create({ data: { deliveryMessageId: out.id, queueId: out.queueId, recipient: 'friend@gmail.example', status: 'sent', detail: '250 OK', at: new Date(), dedupeKey: 'setup-3' } });
      body = (await owner.get('/system/setup-checklist')).body;
      expect(body.testEmail).toMatchObject({ source: 'trace', status: 'sent' });
      expect(item(body, 'test_email').status).toBe('ok');
      await t.db.deliveryEvent.deleteMany({ where: { dedupeKey: { startsWith: 'setup-' } } });
    });

    it('lets the owner note a test message, 5 times an hour', async () => {
      for (let i = 0; i < 5; i += 1) {
        const res = await owner.post('/system/setup-checklist/test-email');
        expect(res.status).toBe(200);
        expect(res.body.testEmail).toMatchObject({ source: 'owner', at: expect.any(String) });
      }
      const sixth = await owner.post('/system/setup-checklist/test-email');
      expect(sixth.status).toBe(429);
      expect(sixth.body.error.message).toMatch(/5 times an hour/);
      expect(await t.db.auditEvent.count({ where: { action: 'system.setup_test_email_recorded' } })).toBe(5);
    });
  });

  describe('hiding', () => {
    it('is stored, recorded, and can be undone', async () => {
      const hidden = await owner.request('PUT', '/system/setup-checklist/hidden', { body: { hidden: true } });
      expect(hidden.status).toBe(200);
      expect(hidden.body).toMatchObject({ hidden: true, hiddenAt: expect.any(String) });
      expect((await owner.get('/system/setup-checklist')).body.hidden).toBe(true);
      expect((await owner.request('PUT', '/system/setup-checklist/hidden', { body: { hidden: 'yes' } })).status).toBe(400);
      const shown = await owner.request('PUT', '/system/setup-checklist/hidden', { body: { hidden: false } });
      expect(shown.body).toMatchObject({ hidden: false, hiddenAt: null });
      expect(await t.db.auditEvent.count({ where: { action: { in: ['system.setup_checklist_hidden', 'system.setup_checklist_shown'] } } })).toBe(2);
    });
  });
});
