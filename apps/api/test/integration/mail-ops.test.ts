import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, request as httpRequest, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MailOpsTasks } from '../../src/mail-ops/mail-ops.tasks';
import { QuarantineService } from '../../src/mail-ops/quarantine.service';
import { dmarcXml, gzipSync, reportMail, tlsReportJson, zipOf } from '../unit/mail-ops/fixtures';
import { addPendingDomain, type Client, PUBLIC_IP, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';

interface Held {
  entry: Record<string, unknown>;
  raw: string;
}

/** A stand-in for deployment/postfix/mailops-agent.py, following its HTTP contract. */
class FakeMailOpsAgent {
  server: Server;
  url = '';
  reports = new Map<string, { kind: string; data: Buffer }>();
  held = new Map<string, Held>();
  relays: unknown[] | null = null;
  relayPuts = 0;
  hash: string | null = null;
  failRelay = false;
  testResult = { ok: true, stage: 'done', message: 'The relay accepted the test message.' };
  lastTest: Record<string, unknown> | null = null;
  sent: Array<{ from: string; to: string[]; message: string }> = [];
  released: string[] = [];
  deleted: string[] = [];

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  private async body(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    return text ? JSON.parse(text) : null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${QUEUE_AGENT_TOKEN}`) return json(401, { error: { code: 'unauthorized' } });
    const url = req.url ?? '';
    const method = req.method ?? 'GET';
    if (method === 'GET' && url === '/reports') {
      return json(200, [...this.reports.entries()].map(([id, r]) => ({ id, kind: r.kind, size: r.data.length, receivedAt: Number(id.slice(0, 13)) })));
    }
    const report = /^\/reports\/(.+)$/.exec(url);
    if (report) {
      const id = decodeURIComponent(report[1] ?? '');
      if (method === 'DELETE') {
        this.reports.delete(id);
        return json(200, { ok: true });
      }
      const found = this.reports.get(id);
      if (!found) return json(404, { error: { code: 'report_not_found' } });
      res.writeHead(200, { 'Content-Type': 'message/rfc822' });
      return void res.end(found.data);
    }
    if (url === '/relay' && method === 'GET') return json(200, { hash: this.hash });
    if (url === '/relay' && method === 'PUT') {
      if (this.failRelay) return json(502, { error: { code: 'postfix_command_failed', message: 'reload failed' } });
      const body = (await this.body(req)) as { relays: unknown[] };
      this.relays = body.relays;
      this.relayPuts += 1;
      this.hash = `hash-${this.relayPuts}`;
      return json(200, { ok: true, hash: this.hash });
    }
    if (url === '/relay/test' && method === 'POST') {
      this.lastTest = (await this.body(req)) as Record<string, unknown>;
      return json(200, this.testResult);
    }
    if (url === '/send' && method === 'POST') {
      this.sent.push((await this.body(req)) as { from: string; to: string[]; message: string });
      return json(200, { ok: true });
    }
    if (url === '/hold' && method === 'GET') return json(200, [...this.held.values()].map((h) => h.entry));
    const hold = /^\/hold\/([A-F0-9]+)(\/release)?$/.exec(url);
    if (hold) {
      const id = hold[1] ?? '';
      const item = this.held.get(id);
      if (!item) return json(404, { error: { code: 'message_not_found' } });
      if (hold[2]) {
        this.held.delete(id);
        this.released.push(id);
        return json(200, { ok: true });
      }
      if (method === 'DELETE') {
        this.held.delete(id);
        this.deleted.push(id);
        return json(200, { ok: true });
      }
      res.writeHead(200, { 'Content-Type': 'message/rfc822' });
      return void res.end(item.raw);
    }
    return json(404, { error: { code: 'not_found' } });
  }

  addReport(kind: 'dmarc' | 'tlsrpt', data: Buffer): string {
    const id = `${String(Date.now() + this.reports.size).padStart(13, '0')}-${Math.random().toString(16).slice(2, 10).padEnd(16, '0')}.${kind}`;
    this.reports.set(id, { kind, data });
    return id;
  }

  hold(queueId: string, options: { org?: string; recipients: string[]; subject?: string; ageDays?: number; score?: string }): void {
    const headers = [
      ...(options.org ? [`X-Rexo-Quarantine: score=${options.score ?? '17.50'}; org=${options.org}`] : []),
      'From: Prize Desk <prize@example.net>',
      `To: ${options.recipients.join(', ')}`,
      `Subject: ${options.subject ?? 'You won'}`,
      'Content-Type: text/plain; charset=utf-8',
    ];
    this.held.set(queueId, {
      entry: {
        queue_name: 'hold',
        queue_id: queueId,
        arrival_time: Math.floor(Date.now() / 1000) - (options.ageDays ?? 0) * 86400,
        message_size: 900,
        sender: 'prize@example.net',
        recipients: options.recipients.map((address) => ({ address })),
      },
      raw: `${headers.join('\r\n')}\r\n\r\nClaim your prize now <b>today</b>.\r\n`,
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** A GET with a chosen Host header, as Caddy forwards it (fetch cannot set Host). */
function getWithHost(baseUrl: string, route: string, host: string): Promise<{ status: number; body: string; type: string }> {
  const url = new URL(`${baseUrl}/api/v1${route}`);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path: url.pathname + url.search, headers: { Host: host } }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, type: String(res.headers['content-type'] ?? '') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('mail-ops: relay, MTA-STS, reports and held mail', () => {
  let t: TestApp;
  let agent: FakeMailOpsAgent;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };
  let pendingA: { id: string; name: string };
  let adminA: Client;
  let adminB: Client;
  let domainAdmin: Client;
  let tasks: MailOpsTasks;

  async function admin(email: string, roles: unknown[]): Promise<Client> {
    const created = await owner.post('/admins', { email, name: email.split('@')[0], password: 'mail-ops-pass-123', roles });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const client = t.client();
    expect((await client.login(email, 'mail-ops-pass-123')).status).toBe(200);
    return client;
  }

  beforeAll(async () => {
    agent = new FakeMailOpsAgent();
    await agent.start();
    t = await startApp({ REXO_MAILOPS_AGENT_URL: agent.url });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Other Org' })).body.id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    domainB = (await owner.post('/domains', { organizationId: orgB, name: 'other.example.com' })).body;
    pendingA = await addPendingDomain(t, owner, { organizationId: orgA, name: 'pending.example.org' });
    await verifyDomain(t, owner, domainA);
    await verifyDomain(t, owner, domainB);
    adminA = await admin('admin-a@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    adminB = await admin('admin-b@example.com', [{ role: 'org_admin', organizationId: orgB }]);
    domainAdmin = await admin('domain-admin@example.org', [{ role: 'domain_admin', domainId: domainA.id }]);
    tasks = t.app.get(MailOpsTasks);
  });

  afterAll(async () => {
    await t.close();
    await agent.stop();
  });

  it('reserves the report addresses on every domain', async () => {
    const mailbox = await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'dmarc-reports', password: 'a-long-password-1' });
    expect(mailbox.status).toBe(400);
    const alias = await owner.post('/aliases', { domainId: domainA.id, source: 'tls-reports', destinations: ['x@example.net'] });
    expect(alias.status).toBe(400);
  });

  describe('outbound relay', () => {
    it('is owner-only server-wide', async () => {
      expect((await adminA.get('/relay')).status).toBe(403);
      expect((await adminA.request('PUT', '/relay', { body: { host: '203.0.113.10', port: 587, tlsMode: 'starttls' } })).status).toBe(403);
      expect((await domainAdmin.post('/relay/test', { to: 'x@example.net' })).status).toBe(403);
    });

    it('stores the password sealed, never returns it, and writes it into the maps', async () => {
      t.dns.aRecords.set('smtp.relay.example.net', ['203.0.113.80']);
      const res = await owner.request('PUT', '/relay', {
        body: { host: 'SMTP.Relay.example.net', port: 587, tlsMode: 'starttls', username: 'relay-user', password: 'super-secret-pass-1234' },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ scope: 'server', host: 'smtp.relay.example.net', username: 'relay-user', passwordSet: true, passwordHint: '1234', enabled: true });
      expect(JSON.stringify(res.body)).not.toContain('super-secret');
      const row = await t.db.relayHost.findFirstOrThrow({ where: { domainId: null } });
      expect(row.passwordEnc).toMatch(/^v1\./);
      expect(row.passwordEnc).not.toContain('super-secret');
      expect(agent.relays).toEqual([
        { match: '*', host: 'smtp.relay.example.net', port: 587, tls: 'starttls', username: 'relay-user', password: 'super-secret-pass-1234' },
      ]);
      const overview = await owner.get('/relay');
      expect(overview.body.sync).toMatchObject({ applied: true, message: null });
      expect(JSON.stringify(overview.body)).not.toContain('super-secret');
      expect(await t.db.auditEvent.count({ where: { action: 'relay.update' } })).toBe(1);
      const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'relay.update' } });
      expect(JSON.stringify(audit.details)).not.toContain('super-secret');
      expect(await t.db.event.count({ where: { type: 'relay.updated' } })).toBe(1);
    });

    it('keeps the stored password when none is sent, and does not rewrite unchanged maps', async () => {
      const puts = agent.relayPuts;
      const res = await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 587, tlsMode: 'starttls' } });
      expect(res.status).toBe(200);
      expect(res.body.passwordSet).toBe(true);
      expect(agent.relayPuts).toBe(puts);
      expect((await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 587, tlsMode: 'starttls', password: 'only-a-password' } })).status).toBe(200);
      const userless = await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 587, tlsMode: 'starttls', clearCredentials: true, username: 'x' } });
      expect(userless.status).toBe(400);
    });

    it('refuses relay hosts inside this server or that do not exist', async () => {
      t.dns.aRecords.set('internal.example.net', ['10.0.0.5']);
      for (const host of ['postgres', 'localhost', '192.168.1.10', 'internal.example.net', 'missing.example.net']) {
        const res = await owner.request('PUT', '/relay', { body: { host, port: 587, tlsMode: 'starttls' } });
        expect(res.status, host).toBe(400);
        expect(res.body.error.fields.host).toBeTruthy();
      }
      expect((await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 70000, tlsMode: 'starttls' } })).status).toBe(400);
      expect((await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 587, tlsMode: 'none' } })).status).toBe(400);
      expect((await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 587, tlsMode: 'tls', password: 'bad\npassword' } })).status).toBe(400);
    });

    it('sends a test message through the saved relay and remembers the result', async () => {
      const res = await owner.post('/relay/test', { to: 'Hana@Example.net' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, stage: 'done', message: 'The relay accepted the test message.' });
      expect(agent.lastTest).toMatchObject({ host: 'smtp.relay.example.net', port: 587, tls: 'starttls', from: 'postmaster@mail.example.org', to: 'hana@example.net', password: 'only-a-password' });
      const overview = await owner.get('/relay');
      expect(overview.body.server.lastTest).toMatchObject({ ok: true });
      agent.testResult = { ok: false, stage: 'auth', message: 'The relay refused the user name or password (535 nope).' };
      const failed = await owner.post('/relay/test', { to: 'hana@example.net', from: 'billing@example.org' });
      expect(failed.body).toMatchObject({ ok: false, stage: 'auth' });
      expect(agent.lastTest?.from).toBe('billing@example.org');
      expect(await t.db.auditEvent.count({ where: { action: 'relay.test' } })).toBe(2);
    });

    it('gives each domain its own relay, managed only within its organisation', async () => {
      const put = { host: '203.0.113.90', port: 465, tlsMode: 'tls', username: 'org-a', password: 'org-a-password' };
      expect((await adminB.request('PUT', `/domains/${domainA.id}/relay`, { body: put })).status).toBe(404);
      expect((await adminB.get(`/domains/${domainA.id}/relay`)).status).toBe(404);
      expect((await domainAdmin.request('PUT', `/domains/${domainA.id}/relay`, { body: put })).status).toBe(403);
      const res = await adminA.request('PUT', `/domains/${domainA.id}/relay`, { body: put });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ scope: 'domain', domainId: domainA.id, domainName: 'example.org', tlsMode: 'tls', passwordHint: 'word' });
      // A relay on a domain that is not verified yet is kept but not used.
      expect((await adminA.request('PUT', `/domains/${pendingA.id}/relay`, { body: { host: '203.0.113.91', port: 587, tlsMode: 'starttls' } })).status).toBe(200);
      expect(agent.relays).toEqual([
        { match: 'example.org', host: '203.0.113.90', port: 465, tls: 'tls', username: 'org-a', password: 'org-a-password' },
        expect.objectContaining({ match: '*' }),
      ]);
      const seen = await domainAdmin.get(`/domains/${domainA.id}/relay`);
      expect(seen.status).toBe(200);
      expect(seen.body.relay.host).toBe('203.0.113.90');
      expect(seen.body.server).toEqual({ host: 'smtp.relay.example.net', port: 587 });
      expect((await adminB.post(`/domains/${domainA.id}/relay/test`, { to: 'x@example.net' })).status).toBe(404);
      const overview = await owner.get('/relay');
      expect(overview.body.domains.map((d: { domainName: string }) => d.domainName)).toEqual(['example.org', 'pending.example.org']);
    });

    it('records when Postfix could not take the settings', async () => {
      agent.failRelay = true;
      await owner.request('PUT', '/relay', { body: { host: 'smtp.relay.example.net', port: 2525, tlsMode: 'starttls' } });
      const overview = await owner.get('/relay');
      expect(overview.body.sync.applied).toBe(false);
      expect(overview.body.sync.message).toMatch(/could not be reached|refused/);
      agent.failRelay = false;
      await tasks.run('relay');
      expect((await owner.get('/relay')).body.sync.applied).toBe(true);
    });

    it('removes relays', async () => {
      expect((await adminA.delete(`/domains/${domainA.id}/relay`)).status).toBe(200);
      expect((await adminA.delete(`/domains/${domainA.id}/relay`)).status).toBe(404);
      expect((await owner.delete('/relay')).status).toBe(200);
      expect(agent.relays).toEqual([]);
      expect(await t.db.event.count({ where: { type: 'relay.removed' } })).toBe(2);
    });
  });

  describe('MTA-STS', () => {
    it('is off until an organisation administrator switches it on', async () => {
      const res = await domainAdmin.get(`/domains/${domainA.id}/mta-sts`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ mode: 'off', policy: null, policyId: null, policyUrl: 'https://mta-sts.example.org/.well-known/mta-sts.txt' });
      expect(res.body.records.tlsRpt).toEqual({ name: '_smtp._tls.example.org', type: 'TXT', value: 'v=TLSRPTv1; rua=mailto:tls-reports@example.org' });
      expect((await domainAdmin.request('PUT', `/domains/${domainA.id}/mta-sts`, { body: { mode: 'testing' } })).status).toBe(403);
      expect((await adminB.get(`/domains/${domainA.id}/mta-sts`)).status).toBe(404);
      expect((await adminB.request('PUT', `/domains/${domainA.id}/mta-sts`, { body: { mode: 'enforce' } })).status).toBe(404);
      expect((await getWithHost(t.baseUrl, '/mta-sts/policy', 'mta-sts.example.org')).status).toBe(404);
    });

    it('serves the policy for the domain named in the Host header', async () => {
      const bad = await adminA.request('PUT', `/domains/${domainA.id}/mta-sts`, { body: { mode: 'testing', extraMx: ['mx2.example.net\nmode: none'] } });
      expect(bad.status).toBe(400);
      const res = await adminA.request('PUT', `/domains/${domainA.id}/mta-sts`, { body: { mode: 'testing', extraMx: ['MX2.example.net', 'mail.example.org'] } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.extraMx).toEqual(['mx2.example.net']);
      expect(res.body.policy).toBe('version: STSv1\r\nmode: testing\r\nmx: mail.example.org\r\nmx: mx2.example.net\r\nmax_age: 86400\r\n');
      expect(res.body.records.txt.value).toBe(`v=STSv1; id=${res.body.policyId}`);
      const served = await getWithHost(t.baseUrl, '/mta-sts/policy', 'MTA-STS.example.org');
      expect(served).toMatchObject({ status: 200, body: res.body.policy });
      expect(served.type).toMatch(/^text\/plain/);
      expect((await getWithHost(t.baseUrl, '/mta-sts/policy', 'mta-sts.other.example.com')).status).toBe(404);
      expect((await getWithHost(t.baseUrl, '/mta-sts/policy', 'example.org')).status).toBe(404);
      expect(await t.db.event.count({ where: { type: 'mta_sts.updated' } })).toBe(1);
    });

    it("approves a certificate only for an enabled domain's mta-sts name that points here", async () => {
      expect((await t.client().get('/mta-sts/allow?domain=mta-sts.example.org')).status).toBe(404);
      t.dns.aRecords.set('mta-sts.example.org', [PUBLIC_IP]);
      expect((await t.client().get('/mta-sts/allow?domain=mta-sts.example.org')).status).toBe(200);
      t.dns.aRecords.set('mta-sts.other.example.com', [PUBLIC_IP]);
      expect((await t.client().get('/mta-sts/allow?domain=mta-sts.other.example.com')).status).toBe(404);
      for (const name of ['example.org', 'mail.example.org', 'anything.example.net', 'mta-sts.pending.example.org']) {
        expect((await t.client().get(`/mta-sts/allow?domain=${name}`)).status, name).toBe(404);
      }
    });

    it('adds the MTA-STS rows to the DNS check while it is on', async () => {
      const current = (await owner.get(`/domains/${domainA.id}/mta-sts`)).body;
      let dns = await owner.get(`/domains/${domainA.id}/dns`);
      type Row = { type: string; status: string };
      const byType = (records: Row[]): Record<string, Row> => Object.fromEntries(records.map((r) => [r.type, r]));
      expect(byType(dns.body.records)['MTA-STS']).toMatchObject({ status: 'missing', expected: current.records.txt.value, recordType: 'TXT' });
      expect(byType(dns.body.records)['MTA-STS host']).toMatchObject({ status: 'ok', recordType: 'CNAME', expected: 'mail.example.org' });
      t.dns.txtRecords.set('_mta-sts.example.org', ['v=STSv1; id=old']);
      dns = await owner.get(`/domains/${domainA.id}/dns`);
      expect(byType(dns.body.records)['MTA-STS']?.status).toBe('mismatch');
      t.dns.txtRecords.set('_mta-sts.example.org', [current.records.txt.value]);
      dns = await owner.get(`/domains/${domainA.id}/dns`);
      expect(byType(dns.body.records)['MTA-STS']?.status).toBe('ok');
      await owner.request('PUT', `/domains/${domainA.id}/mta-sts`, { body: { mode: 'off' } });
      dns = await owner.get(`/domains/${domainA.id}/dns`);
      expect(byType(dns.body.records)['MTA-STS']).toBeUndefined();
      expect((await getWithHost(t.baseUrl, '/mta-sts/policy', 'mta-sts.example.org')).status).toBe(404);
    });
  });

  describe('DMARC and TLS reports', () => {
    const zipped = (xml: string, to = 'dmarc-reports@example.org') =>
      reportMail({ to, attachment: zipOf('receiver!example.org!1!2.xml', Buffer.from(xml)), contentType: 'application/zip', filename: 'report.zip' });

    it('collects reports from the spool, once each, and drops what does not belong', async () => {
      agent.addReport(
        'dmarc',
        zipped(
          dmarcXml({
            reportId: 'r-1',
            records: [
              { ip: PUBLIC_IP, count: 40, dkim: 'pass', spf: 'pass' },
              { ip: '198.51.100.9', count: 5, dkim: 'fail', spf: 'fail' },
              { ip: '198.51.100.20', count: 7, dkim: 'pass', spf: 'fail' },
            ],
          }),
        ),
      );
      agent.addReport('dmarc', zipped(dmarcXml({ reportId: 'r-1' })));
      agent.addReport('dmarc', zipped(dmarcXml({ reportId: 'r-2', domain: 'other.example.com' })));
      agent.addReport('dmarc', zipped(dmarcXml({ reportId: 'r-3' }), 'dmarc-reports@unknown.example.net'));
      agent.addReport('dmarc', Buffer.from('Delivered-To: dmarc-reports@example.org\r\nSubject: hi\r\n\r\nnot a report\r\n'));
      agent.addReport('tlsrpt', reportMail({ to: 'tls-reports@example.org', attachment: gzipSync(Buffer.from(tlsReportJson())), contentType: 'application/tlsrpt+gzip', filename: 'r.json.gz' }));
      await tasks.run('reports');
      expect(agent.reports.size).toBe(0);
      expect(await t.db.dmarcReport.count()).toBe(1);
      expect(await t.db.tlsReport.count()).toBe(1);
      expect(await t.db.event.count({ where: { type: 'dmarc.report_received' } })).toBe(1);
      expect(await t.db.event.count({ where: { type: 'tls_report.received' } })).toBe(1);
    });

    it('summarises DMARC results per domain, with unknown senders', async () => {
      const res = await domainAdmin.get(`/domains/${domainA.id}/dmarc?days=90`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        reportAddress: 'dmarc-reports@example.org',
        suggestedRecord: 'v=DMARC1; p=none; rua=mailto:dmarc-reports@example.org',
        days: 90,
        totals: { messages: 52, passed: 47, failed: 5, dkimAligned: 47, spfAligned: 40 },
      });
      expect(res.body.sources[0]).toMatchObject({ sourceIp: PUBLIC_IP, messages: 40, thisServer: true, reporters: ['Example Receiver'] });
      expect(res.body.unknownSenders).toEqual([expect.objectContaining({ sourceIp: '198.51.100.9', failed: 5, thisServer: false })]);
      expect(res.body.daily).toEqual([{ date: '2026-12-01', messages: 52, passed: 47, failed: 5 }]);
      expect(res.body.reporters).toEqual([{ org: 'Example Receiver', reports: 1, messages: 52 }]);
      const list = await owner.get(`/domains/${domainA.id}/dmarc/reports?pageSize=10`);
      expect(list.body).toMatchObject({ total: 1, items: [{ reportId: 'r-1', reporter: 'Example Receiver', messages: 52, passed: 47, failed: 5 }] });
      expect((await t.client().get(`/domains/${domainA.id}/dmarc`)).status).toBe(401);
      expect((await owner.get(`/domains/${domainA.id}/dmarc?days=12`)).status).toBe(400);
    });

    it('keeps each organisation to its own reports', async () => {
      expect((await adminB.get(`/domains/${domainA.id}/dmarc`)).status).toBe(404);
      expect((await adminB.get(`/domains/${domainA.id}/dmarc/reports`)).status).toBe(404);
      expect((await adminB.get(`/domains/${domainA.id}/tls-reports`)).status).toBe(404);
      const own = await adminB.get(`/domains/${domainB.id}/dmarc`);
      expect(own.body.totals.messages).toBe(0);
    });

    it('summarises TLS reports', async () => {
      const res = await owner.get(`/domains/${domainA.id}/tls-reports?days=90`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        reportAddress: 'tls-reports@example.org',
        totals: { sessions: 124, success: 120, failure: 4 },
        failures: [{ resultType: 'certificate-expired', sessions: 4, receivingMx: 'mail.example.org', reporters: ['Example Receiver'] }],
      });
      expect(res.body.reports[0]).toMatchObject({ reporter: 'Example Receiver', success: 120, failure: 4, policyTypes: ['sts'] });
    });

    it('deletes reports after the retention period', async () => {
      const later = new Date(Date.now() + 181 * 86400_000);
      await tasks.run('hourly', later);
      expect(await t.db.dmarcReport.count()).toBe(0);
      expect(await t.db.dmarcReportRecord.count()).toBe(0);
      expect(await t.db.tlsReport.count()).toBe(0);
    });
  });

  describe('held mail', () => {
    it('lets organisation administrators choose to hold spam, and tells Rspamd', async () => {
      expect((await domainAdmin.get(`/domains/${domainA.id}/quarantine-policy`)).body).toMatchObject({ mode: 'refuse', retentionDays: 14 });
      const policy = { mode: 'hold', userRelease: false, digest: false, retentionDays: 10 };
      expect((await domainAdmin.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: policy })).status).toBe(403);
      expect((await adminB.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: policy })).status).toBe(404);
      expect((await adminA.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: { ...policy, retentionDays: 31 } })).status).toBe(400);
      const res = await adminA.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: policy });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject(policy);
      // The pending domain holds too, but is left out of the map until it is verified.
      await adminA.request('PUT', `/domains/${pendingA.id}/quarantine-policy`, { body: policy });
      const map = await readFile(path.join(t.mailOpsDir, 'quarantine-domains.map'), 'utf8');
      expect(map.split('\n').filter((l) => l && !l.startsWith('#'))).toEqual([`example.org ${orgA}`]);
      expect(await t.db.auditEvent.count({ where: { action: 'quarantine.policy_update' } })).toBe(2);
    });

    it("adopts only messages Rspamd held for one organisation's domains", async () => {
      agent.hold('A1B2C3D4E5', { org: orgA, recipients: ['hana@example.org'], subject: '=?utf-8?Q?Gro=C3=9Fer_Preis?=' });
      agent.hold('A1B2C3D4E6', { recipients: ['hana@example.org'] });
      agent.hold('A1B2C3D4E7', { org: orgB, recipients: ['hana@example.org'] });
      agent.hold('A1B2C3D4E8', { org: orgA, recipients: ['hana@example.org', 'team@other.example.com'] });
      await tasks.run('quarantine');
      const rows = await t.db.quarantineMessage.findMany();
      expect(rows.map((r) => r.queueId)).toEqual(['A1B2C3D4E5']);
      expect(rows[0]).toMatchObject({ domainId: domainA.id, organizationId: orgA, subject: 'Großer Preis', score: 17.5, sender: 'prize@example.net', recipients: ['hana@example.org'] });
      expect(await t.db.event.count({ where: { type: 'quarantine.held' } })).toBe(1);
    });

    it("shows held mail to the domain's administrators only", async () => {
      const list = await domainAdmin.get('/quarantine');
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ total: 1, items: [{ subject: 'Großer Preis', domainName: 'example.org', status: 'held' }] });
      expect(new Date(list.body.items[0].expiresAt).getTime()).toBeGreaterThan(Date.now() + 9 * 86400_000);
      expect((await adminB.get('/quarantine')).body.total).toBe(0);
      const id = list.body.items[0].id as string;
      expect((await adminB.get(`/quarantine/${id}`)).status).toBe(404);
      expect((await adminB.post(`/quarantine/${id}/release`)).status).toBe(404);
      expect((await adminB.delete(`/quarantine/${id}`)).status).toBe(404);
      const detail = await adminA.get(`/quarantine/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.preview).toBe('Claim your prize now <b>today</b>.');
      expect(detail.body.headers).toEqual(expect.arrayContaining([{ name: 'from', value: 'Prize Desk <prize@example.net>' }]));
    });

    it('releases and deletes held mail through Postfix, once', async () => {
      const id = (await adminA.get('/quarantine')).body.items[0].id as string;
      const released = await domainAdmin.post(`/quarantine/${id}/release`);
      expect(released.status, JSON.stringify(released.body)).toBe(200);
      expect(released.body).toMatchObject({ status: 'released', decidedBy: 'domain-admin@example.org' });
      expect(agent.released).toEqual(['A1B2C3D4E5']);
      expect((await domainAdmin.post(`/quarantine/${id}/release`)).status).toBe(409);
      expect((await adminA.get('/quarantine?status=released')).body.total).toBe(1);

      agent.hold('B1B2C3D4E5', { org: orgA, recipients: ['hana@example.org'] });
      await tasks.run('quarantine');
      const second = (await adminA.get('/quarantine')).body.items[0].id as string;
      expect((await adminA.delete(`/quarantine/${second}`)).status).toBe(200);
      expect(agent.deleted).toEqual(['B1B2C3D4E5']);
      expect((await adminA.get('/quarantine?status=deleted')).body.total).toBe(1);
      expect(await t.db.auditEvent.count({ where: { action: { in: ['quarantine.release', 'quarantine.delete'] } } })).toBe(2);
    });

    it('marks messages that left the hold queue some other way', async () => {
      agent.hold('C1B2C3D4E5', { org: orgA, recipients: ['hana@example.org'] });
      await tasks.run('quarantine');
      const row = await t.db.quarantineMessage.findFirstOrThrow({ where: { queueId: 'C1B2C3D4E5' } });
      agent.held.delete('C1B2C3D4E5');
      const res = await adminA.post(`/quarantine/${row.id}/release`);
      expect(res.status).toBe(409);
      expect((await t.db.quarantineMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('gone');
    });

    it('deletes held mail after the retention period', async () => {
      agent.hold('D1B2C3D4E5', { org: orgA, recipients: ['hana@example.org'], ageDays: 11 });
      agent.hold('D1B2C3D4E6', { org: orgA, recipients: ['hana@example.org'], ageDays: 2 });
      await tasks.run('quarantine');
      await tasks.run('hourly', new Date());
      expect(await t.db.quarantineMessage.findFirstOrThrow({ where: { queueId: 'D1B2C3D4E5' } })).toMatchObject({ status: 'expired' });
      expect(await t.db.quarantineMessage.findFirstOrThrow({ where: { queueId: 'D1B2C3D4E6', status: 'held' } })).toBeTruthy();
      expect(agent.held.has('D1B2C3D4E5')).toBe(false);
      expect(await t.db.event.count({ where: { type: 'quarantine.expired' } })).toBe(1);
    });

    it('sends recipients a daily summary with review links when allowed', async () => {
      const quarantine = t.app.get(QuarantineService);
      await adminA.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: { mode: 'hold', userRelease: true, digest: true, retentionDays: 10 } });
      const sent = await quarantine.sendDigests(new Date(), true);
      expect(sent).toBe(1);
      const mail = agent.sent.at(-1);
      expect(mail).toMatchObject({ from: 'postmaster@example.org', to: ['hana@example.org'] });
      expect(mail?.message).toMatch(/^Subject: One message is waiting for review$/m);
      const token = decodeURIComponent(/held\?token=([^\s]+)/.exec(mail?.message ?? '')?.[1] ?? '');
      expect(token).not.toBe('');
      // Already summarised: nothing new to send.
      expect(await quarantine.sendDigests(new Date(), true)).toBe(0);

      const info = await t.client().get(`/quarantine/link/${encodeURIComponent(token)}`);
      expect(info.status).toBe(200);
      expect(info.body).toMatchObject({ recipient: 'hana@example.org', status: 'held', canRelease: true });
      const released = await t.client().post(`/quarantine/link/${encodeURIComponent(token)}/release`);
      expect(released.body).toMatchObject({ ok: true, status: 'released' });
      expect(agent.released.at(-1)).toBe('D1B2C3D4E6');
      const again = await t.client().post(`/quarantine/link/${encodeURIComponent(token)}/release`);
      expect(again.body).toMatchObject({ ok: false, status: 'released' });
      const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'quarantine.release' }, orderBy: { at: 'desc' } });
      expect(audit.actor).toBe('hana@example.org (review link)');
    });

    it('refuses review links that are forged, or no longer allowed', async () => {
      expect((await t.client().get('/quarantine/link/not-a-token')).status).toBe(404);
      agent.hold('E1B2C3D4E5', { org: orgA, recipients: ['hana@example.org'] });
      await tasks.run('quarantine');
      const row = await t.db.quarantineMessage.findFirstOrThrow({ where: { queueId: 'E1B2C3D4E5' } });
      const quarantine = t.app.get(QuarantineService);
      const forOther = quarantine.linkFor(row.id, 'someone@example.org', new Date(Date.now() + 86400_000));
      expect((await t.client().get(`/quarantine/link/${encodeURIComponent(forOther)}`)).status).toBe(404);
      const token = quarantine.linkFor(row.id, 'hana@example.org', new Date(Date.now() + 86400_000));
      await adminA.request('PUT', `/domains/${domainA.id}/quarantine-policy`, { body: { mode: 'hold', userRelease: false, digest: true, retentionDays: 10 } });
      const refused = await t.client().post(`/quarantine/link/${encodeURIComponent(token)}/delete`);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('release_not_allowed');
      expect(agent.held.has('E1B2C3D4E5')).toBe(true);
    });
  });
});
