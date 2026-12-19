import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CampaignEngine } from '../../src/campaigns/engine.service';
import { addPendingDomain, PUBLIC_IP, QUEUE_AGENT_TOKEN, type Client, startApp, type TestApp, verifyDomain } from './harness';
import { decodeQp, headerOf, SmtpSink } from './smtp-sink';

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A stand-in for ZeroBounce's API: knows one key and answers by address. */
class FakeZeroBounce {
  server: Server;
  url = '';
  calls: string[] = [];
  credits = 1000;
  constructor() {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      this.calls.push(url.pathname);
      const send = (body: unknown): void => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const verdict = (email: string): { address: string; status: string; sub_status: string } => {
        if (email.startsWith('bad')) return { address: email, status: 'invalid', sub_status: 'mailbox_not_found' };
        if (email.startsWith('risky')) return { address: email, status: 'catch-all', sub_status: '' };
        return { address: email, status: 'valid', sub_status: '' };
      };
      if (url.pathname === '/v2/getcredits') return send({ Credits: url.searchParams.get('api_key') === 'zb-good-key-1234' ? String(this.credits) : '-1' });
      if (url.pathname === '/v2/validate') {
        if (url.searchParams.get('api_key') !== 'zb-good-key-1234') return send({ error: 'Invalid API key or your account ran out of credits' });
        return send(verdict(url.searchParams.get('email') ?? ''));
      }
      if (url.pathname === '/v2/validatebatch' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as { api_key: string; email_batch: Array<{ email_address: string }> };
          if (body.api_key !== 'zb-good-key-1234') return send({ error: 'Invalid API key or your account ran out of credits' });
          send({ email_batch: body.email_batch.map((e) => verdict(e.email_address)), errors: [] });
        });
        return;
      }
      res.writeHead(404).end();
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

function dsn(to: string, recipient: string, action: string, status: string, diagnostic: string, envid?: string): string {
  return [
    'From: MAILER-DAEMON@mail.example.org (Mail Delivery System)',
    `To: ${to}`,
    'Subject: Undelivered Mail Returned to Sender',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B-1"',
    '',
    '--B-1',
    'Content-Type: text/plain; charset=us-ascii',
    '',
    'This is the mail system at host mail.example.org.',
    '',
    '--B-1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mail.example.org',
    ...(envid ? [`Original-Envelope-Id: ${envid}`] : []),
    '',
    `Final-Recipient: rfc822; ${recipient}`,
    `Original-Recipient: rfc822;${recipient}`,
    `Action: ${action}`,
    `Status: ${status}`,
    `Diagnostic-Code: smtp; ${diagnostic}`,
    '',
    '--B-1',
    'Content-Type: text/rfc822-headers',
    '',
    `Return-Path: <${to}>`,
    'Subject: News',
    '',
    '--B-1--',
    '',
  ].join('\r\n');
}

function arf(to: string, originalRcpt: string, rexoMessage: string): string {
  return [
    'From: feedback@fbl.example.net',
    `To: ${to}`,
    'Subject: Abuse report',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=feedback-report; boundary="A-1"',
    '',
    '--A-1',
    'Content-Type: text/plain',
    '',
    'This is an email abuse report.',
    '--A-1',
    'Content-Type: message/feedback-report',
    '',
    'Feedback-Type: abuse',
    'User-Agent: ExampleFBL/1.0',
    'Version: 1',
    `Original-Rcpt-To: ${originalRcpt}`,
    '',
    '--A-1',
    'Content-Type: message/rfc822',
    '',
    `X-Rexo-Message: ${rexoMessage}`,
    `To: ${originalRcpt}`,
    'Subject: News',
    '',
    'Body',
    '--A-1--',
    '',
  ].join('\r\n');
}

describe('campaigns', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let zb: FakeZeroBounce;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let adminB: Client;
  let domainAdmin: Client;
  let engine: CampaignEngine;
  let sendingId: string;
  let listId: string;

  async function setupSending(client: Client, organizationId: string, domainName: string, sub: string): Promise<string> {
    const domain = (await owner.post('/domains', { organizationId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const created = await client.post('/sending-domains', { parentDomainId: domain.id, name: sub });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const full = `${sub}.${domainName}`;
    expect(created.body.name).toBe(full);
    expect(created.body.status).toBe('pending');
    t.dns.mxRecords.set(full, [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set(full, ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
    t.dns.txtRecords.set(`_dmarc.${domainName}`, ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    const checked = await client.post(`/sending-domains/${created.body.id}/check`);
    expect(checked.status).toBe(200);
    expect(checked.body.status, JSON.stringify(checked.body.dnsRecords)).toBe('verified');
    return created.body.id;
  }

  async function newList(client: Client, sendingDomainId: string, name = 'Newsletter'): Promise<string> {
    const res = await client.post('/campaign-lists', { name, sendingDomainId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function addSubscriber(client: Client, list: string, email: string, name = ''): Promise<string> {
    const res = await client.post(`/campaign-lists/${list}/subscribers`, { email, name, consentNote: 'Signed up at the shop', consentConfirmed: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function newCampaign(client: Client, list: string, sd: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await client.post('/campaigns', {
      name: 'Spring news',
      listId: list,
      sendingDomainId: sd,
      subject: 'Hello {{ name | there }}',
      fromLocalPart: 'news',
      html: '<html><body><p>Hi {{ name | there }}, see <a href="https://example.com/offer">our offer</a>.</p></body></html>',
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function campaignStatus(id: string): Promise<string> {
    return (await t.db.campaign.findUniqueOrThrow({ where: { id } })).status;
  }

  async function inbound(recipient: string, raw: string, token = QUEUE_AGENT_TOKEN) {
    return t.client().post('/internal/campaigns/inbound', { recipient, message: Buffer.from(raw).toString('base64') }, { headers: { Authorization: `Bearer ${token}` } });
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    zb = new FakeZeroBounce();
    await zb.start();
    t = await startApp({
      REXO_CAMPAIGNS_SMTP_ADDR: sink.addr,
      REXO_CAMPAIGNS_ENGINE_TIMER: '0',
      REXO_ZEROBOUNCE_URL: zb.url,
    });
    engine = t.app.get(CampaignEngine);
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    expect((await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
    adminB = t.client();
    expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);
    sendingId = await setupSending(owner, orgA, 'example.org', 'news');
    listId = await newList(owner, sendingId);
  });
  afterAll(async () => {
    await t.close();
    await sink.stop();
    await zb.stop();
  });

  describe('sending subdomains', () => {
    it('get their own DKIM key in the map files Rspamd reads', async () => {
      const selectors = await readFile(path.join(t.dkimDir, 'selectors.map'), 'utf8');
      const paths = await readFile(path.join(t.dkimDir, 'paths.map'), 'utf8');
      expect(selectors).toMatch(/^news\.example\.org rexo\d{6}$/m);
      expect(selectors).toMatch(/^example\.org rexo\d{6}$/m);
      expect(paths).toMatch(/^news\.example\.org \/var\/lib\/rexo\/dkim\/news\.example\.org\.rexo\d{6}\.key$/m);
    });

    it('are listed for Postfix only once verified', async () => {
      const rows = await t.mailDb.$queryRaw<Array<{ domain: string }>>`SELECT domain FROM mail_campaign_domains`;
      expect(rows.map((r) => r.domain)).toEqual(['news.example.org']);
    });

    it('must be a subdomain of a verified domain', async () => {
      const parent = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'example.org');
      expect((await owner.post('/sending-domains', { parentDomainId: parent.id, name: 'news.example.net' })).status).toBe(400);
      expect((await owner.post('/sending-domains', { parentDomainId: parent.id, name: 'news' })).status).toBe(409);
      const pending = await addPendingDomain(t, owner, { organizationId: orgA, name: 'pending.example.org' });
      expect((await owner.post('/sending-domains', { parentDomainId: pending.id, name: 'news' })).body.error.code).toBe('domain_not_verified');
    });

    it('refuse a warm-up until DNS passes, then compute a rising daily cap', async () => {
      const parent = (await owner.post('/domains', { organizationId: orgA, name: 'example.net' })).body;
      await verifyDomain(t, owner, parent);
      const sd = (await owner.post('/sending-domains', { parentDomainId: parent.id, name: 'mail' })).body;
      const refused = await owner.post(`/sending-domains/${sd.id}/warmup`, { target: 5000 });
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('dns_not_ready');
      expect(refused.body.error.message).toMatch(/MX.*SPF.*DKIM/);

      const started = await owner.post(`/sending-domains/${sendingId}/warmup`, { target: 5000 });
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.warmup).toMatchObject({ enabled: true, target: 5000, day: 1 });
      expect(started.body.todayCap).toBe(50);
      const health = await owner.get(`/sending-domains/${sendingId}/health?days=7`);
      expect(health.body.days).toHaveLength(7);
      expect(health.body.schedule[0]).toEqual({ day: 1, cap: 50 });
      expect(health.body.schedule[29].cap).toBe(5000);
      expect((await owner.delete(`/sending-domains/${sendingId}/warmup`)).body.warmup.enabled).toBe(false);
    });
  });

  describe('lists, consent and import', () => {
    it('records consent with who, when and how, and requires the confirmation', async () => {
      const refused = await owner.post(`/campaign-lists/${listId}/subscribers`, { email: 'ana@example.com', consentNote: 'Shop', consentConfirmed: false });
      expect(refused.status).toBe(400);
      expect(refused.body.error.fields.consentConfirmed).toMatch(/agreed/);
      const id = await addSubscriber(owner, listId, 'Ana@Example.com', 'Ana');
      const row = (await owner.get(`/campaign-subscribers/${id}`)).body;
      expect(row.email).toBe('ana@example.com');
      expect(row.status).toBe('subscribed');
      expect(row.consent).toMatchObject({ source: 'manual', by: 'owner@example.org', note: 'Signed up at the shop' });
      expect(new Date(row.consent.at).getTime()).toBeGreaterThan(Date.now() - 60000);
      expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email: 'ana@example.com', consentNote: 'again', consentConfirmed: true })).status).toBe(409);
      expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email: 'josé@example.com', consentNote: 'x x x', consentConfirmed: true })).status).toBe(400);
    });

    it('previews an import row by row and never adds suppressed addresses', async () => {
      expect((await owner.post('/campaign-suppressions', { email: 'gone@example.com' })).status).toBe(400);
      expect((await owner.post('/campaign-suppressions', { organizationId: orgA, email: 'gone@example.com' })).status).toBe(201);
      const rows = [
        { email: 'ben@example.com', name: 'Ben', fields: { company: 'Example Ltd' } },
        { email: 'not-an-address' },
        { email: 'BEN@example.com' },
        { email: 'gone@example.com' },
        { email: 'ana@example.com' },
        { email: 'cleo@gmail.com', fields: { 'bad key!': 'x' } },
        { email: 'dan@gmail.com' },
      ];
      const preview = await owner.post(`/campaign-lists/${listId}/imports/preview`, { rows });
      expect(preview.status).toBe(200);
      expect(preview.body.rows.map((r: { outcome: string }) => r.outcome)).toEqual(['add', 'skip', 'skip', 'skip', 'skip', 'skip', 'add']);
      expect(preview.body.rows[1].message).toMatch(/valid email/);
      expect(preview.body.rows[2].message).toMatch(/earlier in the file/);
      expect(preview.body.rows[3].message).toMatch(/suppression list/);
      expect(preview.body.rows[4].message).toMatch(/Already on this list/);
      expect(await t.db.campaignSubscriber.count({ where: { listId } })).toBe(1);

      expect((await owner.post(`/campaign-lists/${listId}/imports`, { consentStatement: 'They bought from us', consentConfirmed: false })).status).toBe(400);
      const created = await owner.post(`/campaign-lists/${listId}/imports`, { fileName: 'customers.csv', consentStatement: 'Customers who ticked the newsletter box at checkout', consentConfirmed: true });
      expect(created.status).toBe(201);
      expect(created.body.confirmedBy).toBe('owner@example.org');
      const result = await owner.post(`/campaign-imports/${created.body.id}/rows`, { rows });
      expect(result.body).toMatchObject({ added: 2, skipped: 5 });
      const ben = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ben@example.com' } });
      expect(ben.consentSource).toBe('import');
      expect(ben.consentNote).toMatch(/customers\.csv: Customers who ticked/);
      expect(ben.fields).toEqual({ company: 'Example Ltd' });
      expect(await t.db.campaignSubscriber.count({ where: { email: 'gone@example.com' } })).toBe(0);
      const record = await t.db.campaignImport.findUniqueOrThrow({ where: { id: created.body.id } });
      expect(record).toMatchObject({ added: 2, skipped: 5, confirmedBy: 'owner@example.org' });
    });

    it('keeps unsubscribes and complaints on the suppression list against the administrator', async () => {
      const sub = (await owner.get(`/campaign-lists/${listId}/subscribers?q=dan`)).body.items[0];
      expect((await owner.patch(`/campaign-subscribers/${sub.id}`, { status: 'unsubscribed' })).body.status).toBe('unsubscribed');
      const entry = (await owner.get('/campaign-suppressions?q=dan')).body.items[0];
      expect(entry).toMatchObject({ email: 'dan@gmail.com', reason: 'unsubscribed', removable: false });
      expect((await owner.delete(`/campaign-suppressions/${entry.id}`)).body.error.code).toBe('suppression_locked');
      const other = await newList(owner, sendingId, 'Second list');
      const again = await owner.post(`/campaign-lists/${other}/subscribers`, { email: 'dan@gmail.com', consentNote: 'Asked again', consentConfirmed: true });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('address_suppressed');
      const manual = (await owner.get('/campaign-suppressions?q=gone')).body.items[0];
      expect(manual.removable).toBe(true);
      expect((await owner.delete(`/campaign-suppressions/${manual.id}`)).status).toBe(200);
    });
  });

  describe('sending', () => {
    let campaignId: string;

    it('refuses to start without what the law and the providers need', async () => {
      const bare = (await owner.post('/campaign-lists', { name: 'No address', sendingDomainId: sendingId })).body.id;
      await addSubscriber(owner, bare, 'eve@example.com');
      const id = await newCampaign(owner, bare, sendingId);
      const res = await owner.post(`/campaigns/${id}/schedule`, {});
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('campaign_not_ready');
      expect(res.body.error.message).toMatch(/postal address/);
    });

    it('previews with merge fields and safe defaults', async () => {
      campaignId = await newCampaign(owner, listId, sendingId, { html: '<p>Hi {{ name | there }} from {{ company | your company }} {{ mystery }}</p>' });
      const preview = await owner.post(`/campaigns/${campaignId}/preview`, {});
      expect(preview.status).toBe(200);
      expect(preview.body.subject).toBe('Hello Ana');
      expect(preview.body.html).toContain('Hi Ana from your company');
      expect(preview.body.html).toContain('Unsubscribe');
      expect(preview.body.html).toContain('1 Example Street');
      expect(preview.body.unknownTags).toEqual(['mystery']);
      expect(preview.body.recipients).toBe(2); // ana, ben (dan unsubscribed)
    });

    it('sends each recipient one message with one-click unsubscribe and a bounce address, exactly once', async () => {
      await owner.patch(`/campaigns/${campaignId}`, { html: '<html><body><p>Hi {{ name | there }}, see <a href="https://example.com/offer">our offer</a>.</p></body></html>', trackClicks: true });
      const scheduled = await owner.post(`/campaigns/${campaignId}/schedule`, {});
      expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
      await until(async () => (await campaignStatus(campaignId)) === 'sent', 'the campaign to finish');
      // More ticks, also at the same time, must not send anything again.
      await Promise.all([engine.tick(campaignId), engine.tick(campaignId), engine.tick(campaignId)]);
      const mine = sink.messages.filter((m) => m.from.endsWith('@news.example.org') && /\r\nSubject: Hello/.test(m.data));
      expect(mine.map((m) => m.to).sort()).toEqual(['ana@example.com', 'ben@example.com']);
      const ana = mine.find((m) => m.to === 'ana@example.com')!;
      expect(ana.from).toMatch(/^bounces\+[0-9a-f]{44}@news\.example\.org$/);
      expect(ana.mailParams).toMatch(/RET=HDRS ENVID=[0-9a-f]{44}/);
      expect(ana.rcptParams).toBe('NOTIFY=SUCCESS,FAILURE,DELAY ORCPT=rfc822;ana@example.com');
      expect(headerOf(ana.data, 'From')).toBe('Example News <news@news.example.org>');
      expect(headerOf(ana.data, 'List-Unsubscribe-Post')).toBe('List-Unsubscribe=One-Click');
      expect(headerOf(ana.data, 'List-Unsubscribe')).toMatch(/^<https:\/\/mail\.example\.org\/api\/v1\/public\/campaigns\/unsubscribe\/[0-9a-f]+>$/);
      const body = decodeQp(ana.data);
      expect(body).toContain('Hi Ana');
      expect(body).toMatch(/https:\/\/mail\.example\.org\/api\/v1\/public\/campaigns\/c\/[0-9a-f]+\/0/);
      expect(body).not.toContain('href="https://example.com/offer"');
      const report = (await owner.get(`/campaigns/${campaignId}/report`)).body;
      expect(report).toMatchObject({ recipients: 2, sent: 2, failed: 0, opens: null });
      expect(report.clicks).toMatchObject({ unique: 0, total: 0 });
    });

    it('follows a tracked link through a signed redirect to the campaign’s own address only', async () => {
      const ana = sink.messages.find((m) => m.to === 'ana@example.com' && /Subject: Hello/.test(m.data))!;
      const link = /\/api\/v1\/public\/campaigns\/(c\/[0-9a-f]+\/0)/.exec(decodeQp(ana.data))![1]!;
      const res = await fetch(`${t.baseUrl}/api/v1/public/campaigns/${link}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://example.com/offer');
      const forgedLink = link.replace(/([0-9a-f])\/0$/, (_m, c: string) => `${c === '0' ? '1' : '0'}/0`);
      const forged = await fetch(`${t.baseUrl}/api/v1/public/campaigns/${forgedLink}`, { redirect: 'manual' });
      expect(forged.status).toBe(404);
      expect((await owner.get(`/campaigns/${campaignId}/report`)).body.clicks).toMatchObject({ unique: 1, total: 1, links: [{ url: 'https://example.com/offer', clicks: 1 }] });
    });

    it('unsubscribes with one click, without signing in, and suppresses the address', async () => {
      const ben = sink.messages.find((m) => m.to === 'ben@example.com' && /Subject: Hello/.test(m.data))!;
      const url = /<(https:[^>]+)>/.exec(headerOf(ben.data, 'List-Unsubscribe')!)![1]!.replace('https://mail.example.org', t.baseUrl);
      const page = await fetch(url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<form method="post"');
      const ben0 = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ben@example.com' } });
      expect(ben0.status).toBe('subscribed');
      const tampered = await fetch(url.slice(0, -1) + (url.endsWith('0') ? '1' : '0'), { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(tampered.status).toBe(404);
      const res = await fetch(url, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(res.status).toBe(200);
      const ben1 = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ben@example.com' } });
      expect(ben1.status).toBe('unsubscribed');
      expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'ben@example.com' } })).toMatchObject({ reason: 'unsubscribed' });
      expect((await owner.get(`/campaigns/${campaignId}/report`)).body.unsubscribed).toBe(1);
      // Doing it again changes nothing and still works.
      expect((await fetch(url, { method: 'POST' })).status).toBe(200);
    });

    it('reads delivery reports: delivered, hard bounce with suppression, and a complaint', async () => {
      const ana = sink.messages.find((m) => m.to === 'ana@example.com' && /Subject: Hello/.test(m.data))!;
      expect((await inbound(ana.from, dsn(ana.from, 'ana@example.com', 'relayed', '2.0.0', '250 ok'), 'wrong-token')).status).toBe(401);
      const delivered = await inbound(ana.from, dsn(ana.from, 'ana@example.com', 'relayed', '2.0.0', '250 2.0.0 ok'));
      expect(delivered.body).toMatchObject({ kind: 'delivery' });
      // The same report twice counts once.
      await inbound(ana.from, dsn(ana.from, 'ana@example.com', 'relayed', '2.0.0', '250 2.0.0 ok'));
      const token = headerOf(ana.data, 'X-Rexo-Message')!;
      const complaint = await inbound('fbl@news.example.org', arf('fbl@news.example.org', 'ana@example.com', token));
      expect(complaint.body).toMatchObject({ kind: 'complaint' });
      const anaRow = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ana@example.com' } });
      expect(anaRow.status).toBe('complained');
      expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'ana@example.com' } })).toMatchObject({ reason: 'complaint' });
      // A forged bounce address is ignored.
      const forged = ana.from.replace(/[0-9a-f]@/, (m) => (m[0] === '0' ? '1@' : '0@'));
      expect((await inbound(forged, dsn(forged, 'ana@example.com', 'failed', '5.1.1', '550 user unknown'))).body.kind).toBe('ignored');
      const report = (await owner.get(`/campaigns/${campaignId}/report`)).body;
      expect(report).toMatchObject({ delivered: 1, complained: 1 });
      const health = (await owner.get(`/sending-domains/${sendingId}/health?days=1`)).body.days[0];
      expect(health).toMatchObject({ sent: 2, delivered: 1, complained: 1 });
    });

    it('never goes past the domain’s daily cap, across retries', async () => {
      const list = await newList(owner, sendingId, 'Cap list');
      for (const n of [1, 2, 3, 4, 5]) await addSubscriber(owner, list, `cap${n}@example.com`);
      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 4 }); // 2 already sent today
      const id = await newCampaign(owner, list, sendingId, { subject: 'Cap test' });
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.includes('limit'), 'the daily limit to be reached');
      await engine.tick(id);
      expect(sink.messages.filter((m) => /Subject: Cap test/.test(m.data))).toHaveLength(2);
      expect(await campaignStatus(id)).toBe('sending');
      const day = await t.db.campaignDomainDay.findFirstOrThrow({ where: { sendingDomainId: sendingId, provider: 'all' } });
      expect(day.sent).toBe(4);
      expect((await owner.get(`/sending-domains/${sendingId}`)).body).toMatchObject({ todayCap: 4, sentToday: 4 });
      await owner.post(`/campaigns/${id}/cancel`);
      expect(await t.db.campaignMessage.count({ where: { campaignId: id, status: 'skipped' } })).toBe(3);
      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 500 });
    });

    it('stops sending while the organisation is suspended, and carries on afterwards', async () => {
      const list = await newList(owner, sendingId, 'Suspension list');
      await addSubscriber(owner, list, 'held1@example.com');
      const id = await newCampaign(owner, list, sendingId, { subject: 'Suspension test' });
      expect((await owner.patch(`/organizations/${orgA}`, { suspended: true })).status).toBe(200);
      try {
        // Nothing new can start, not even a test message.
        const scheduled = await owner.post(`/campaigns/${id}/schedule`, {});
        expect(scheduled.status).toBe(422);
        expect(scheduled.body.error.message).toMatch(/suspended/);
        expect((await owner.post(`/campaigns/${id}/test`, { to: ['me@example.com'] })).status).toBe(422);
        // A campaign already sending waits instead of sending.
        await t.db.campaign.update({ where: { id }, data: { status: 'scheduled' } });
        expect(await engine.start(id)).toBe(true);
        await engine.tick(id);
        expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason).toMatch(/suspended/);
        expect(sink.messages.filter((m) => /Subject: Suspension test/.test(m.data))).toHaveLength(0);
      } finally {
        expect((await owner.patch(`/organizations/${orgA}`, { suspended: false })).status).toBe(200);
      }
      await t.db.campaign.update({ where: { id }, data: { status: 'cancelled' } });
    });

    it('paces each mailbox provider separately', async () => {
      const list = await newList(owner, sendingId, 'Pace list');
      await addSubscriber(owner, list, 'p1@gmail.com');
      await addSubscriber(owner, list, 'p2@outlook.com');
      const minute = Math.floor(Date.now() / 60000);
      // Pretend Gmail has had its full minute from this domain already (both this minute and the next, in case it ticks over).
      for (const m of [minute, minute + 1]) await t.redis.set(`rexo:api:campaigns:pace:${sendingId}:gmail:${m}`, '60', 'EX', 120);
      const id = await newCampaign(owner, list, sendingId, { subject: 'Pace test' });
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(() => sink.messages.some((m) => m.to === 'p2@outlook.com'), 'the Outlook message');
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.startsWith('Pacing: Gmail'), 'the pacing note');
      expect(sink.messages.some((m) => m.to === 'p1@gmail.com')).toBe(false);
      await owner.post(`/campaigns/${id}/cancel`);
    });

    it('does not send again when the outcome of a hand-over is unknown, and retries a deferral', async () => {
      const list = await newList(owner, sendingId, 'Flaky list');
      await addSubscriber(owner, list, 'u1@example.com');
      await addSubscriber(owner, list, 'u2@example.com');
      sink.tempfail = true;
      const id = await newCampaign(owner, list, sendingId, { subject: 'Flaky test' });
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.includes('try again later'), 'the deferral note');
      expect(await t.db.campaignMessage.count({ where: { campaignId: id, status: 'queued' } })).toBe(2);
      sink.tempfail = false;
      sink.hangUpAfterData = 1;
      await engine.tick(id);
      await until(async () => (await campaignStatus(id)) === 'sent', 'the campaign to finish');
      const msgs = await t.db.campaignMessage.findMany({ where: { campaignId: id }, orderBy: { email: 'asc' } });
      expect(msgs.map((m) => m.status).sort()).toEqual(['failed', 'sent']);
      expect(msgs.find((m) => m.status === 'failed')!.detail).toMatch(/may have been sent/);
      expect(sink.messages.filter((m) => /Subject: Flaky test/.test(m.data))).toHaveLength(2);
    });

    it('pauses a campaign by itself when bounces pass the safe level', async () => {
      const list = await newList(owner, sendingId, 'Bouncy list');
      const created = await owner.post(`/campaign-lists/${list}/imports`, { consentStatement: 'Event attendees who asked for updates', consentConfirmed: true });
      const rows = Array.from({ length: 60 }, (_v, i) => ({ email: `b${i}@example.com` }));
      expect((await owner.post(`/campaign-imports/${created.body.id}/rows`, { rows })).body.added).toBe(60);
      const today = (await t.db.campaignDomainDay.findFirstOrThrow({ where: { sendingDomainId: sendingId, provider: 'all' } })).sent;
      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: today + 55 });
      const id = await newCampaign(owner, list, sendingId, { subject: 'Bounce test' });
      await owner.post(`/campaigns/${id}/schedule`, {});
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason.includes('limit'), 'the daily limit');
      const sent = sink.messages.filter((m) => /Subject: Bounce test/.test(m.data));
      expect(sent).toHaveLength(55);
      for (const m of sent.slice(0, 2)) await inbound(m.from, dsn(m.from, m.to, 'failed', '5.1.1', '550 5.1.1 <x>: Recipient address rejected: User unknown'));
      // 2 of 55 is under the safe level of 5 percent.
      expect(await campaignStatus(id)).toBe('sending');
      const soft = sent[2]!;
      await inbound(soft.from, dsn(soft.from, soft.to, 'failed', '5.2.2', '552 mailbox full'));
      expect((await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: id, email: soft.to } })).bounceType).toBe('soft');
      expect(await t.db.campaignSuppression.count({ where: { email: soft.to } })).toBe(0);
      // 3 of 55 is over it.
      const campaign = await t.db.campaign.findUniqueOrThrow({ where: { id } });
      expect(campaign.status).toBe('paused');
      expect(campaign.pausedReason).toMatch(/Paused automatically: 3 of 55 messages bounced/);
      await inbound(sent[3]!.from, dsn(sent[3]!.from, sent[3]!.to, 'failed', '5.1.1', '550 no such user'));
      expect(await t.db.campaignSuppression.count({ where: { organizationId: orgA, reason: 'hard_bounce' } })).toBe(3);
      expect(await t.db.event.count({ where: { type: 'campaign.paused' } })).toBe(1);
      await owner.post(`/campaigns/${id}/cancel`);
      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 500 });
    });
  });

  describe('the public sign-up form', () => {
    it('only sends a confirmation; the person is subscribed after confirming', async () => {
      const form = (await owner.get(`/campaign-lists/${listId}/form`)).body;
      expect(form.ready).toBe(true);
      expect(form.html).toContain('method="post"');
      expect(form.html).toContain('name="website"');
      const action = form.action.replace('https://mail.example.org', t.baseUrl);
      const res = await fetch(action, { method: 'POST', body: 'email=Fay%40example.com&name=Fay', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('check your inbox');
      const fay = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'fay@example.com' } });
      expect(fay).toMatchObject({ status: 'pending', consentSource: 'form' });
      await until(() => sink.to('fay@example.com').length === 1, 'the confirmation message');
      const mail = sink.to('fay@example.com')[0]!;
      expect(mail.from).toBe('bounces+system@news.example.org');
      const confirm = /(\/api\/v1\/public\/campaigns\/confirm\/[0-9a-f]+)/.exec(decodeQp(mail.data))![1]!;
      // Opening the link (as a link scanner would) does not confirm.
      expect((await fetch(`${t.baseUrl}${confirm}`)).status).toBe(200);
      expect((await t.db.campaignSubscriber.findUniqueOrThrow({ where: { id: fay.id } })).status).toBe('pending');
      expect((await fetch(`${t.baseUrl}${confirm}`, { method: 'POST' })).status).toBe(200);
      const confirmed = await t.db.campaignSubscriber.findUniqueOrThrow({ where: { id: fay.id } });
      expect(confirmed.status).toBe('subscribed');
      expect(confirmed.confirmedAt).not.toBeNull();
    });

    it('ignores the hidden trap field, rejects junk and accepts JSON', async () => {
      const form = (await owner.get(`/campaign-lists/${listId}/form`)).body;
      const action = form.action.replace('https://mail.example.org', t.baseUrl);
      const before = await t.db.campaignSubscriber.count();
      await fetch(action, { method: 'POST', body: 'email=bot%40example.com&website=spam', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      expect(await t.db.campaignSubscriber.count()).toBe(before);
      expect((await fetch(action, { method: 'POST', body: 'email=nope', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(400);
      const json = await fetch(action, { method: 'POST', body: JSON.stringify({ email: 'gil@example.com' }), headers: { 'Content-Type': 'application/json', Accept: 'application/json' } });
      expect(json.status).toBe(200);
      expect(await json.json()).toEqual({ ok: true });
      expect((await fetch(`${t.baseUrl}/api/v1/public/campaigns/subscribe/${'0'.repeat(32)}`, { method: 'POST', body: 'email=a%40example.com', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(404);
    });
  });

  describe('address verification', () => {
    it('stores the organisation’s own key encrypted and only after the provider accepts it', async () => {
      const bad = await owner.post('/campaign-verification', { organizationId: orgA, provider: 'zerobounce', apiKey: 'zb-wrong-key-0000' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields.apiKey).toMatch(/did not accept/);
      const saved = await owner.post('/campaign-verification', { organizationId: orgA, provider: 'zerobounce', apiKey: 'zb-good-key-1234' });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ provider: 'zerobounce', keySet: true, keyLast4: '1234' });
      expect(JSON.stringify(saved.body)).not.toContain('zb-good-key');
      const row = await t.db.campaignVerificationSetting.findUniqueOrThrow({ where: { organizationId: orgA } });
      expect(row.apiKeyEnc).not.toContain('zb-good-key');
      expect((await owner.get(`/campaign-verification/credits?organizationId=${orgA}`)).body).toMatchObject({ provider: 'zerobounce', credits: 1000 });
    });

    it('checks one address and whole lists, storing good, risky or bad per subscriber', async () => {
      expect((await owner.post('/campaign-verification/check', { organizationId: orgA, email: 'bad1@example.com' })).body).toMatchObject({ result: 'bad', detail: 'invalid (mailbox_not_found)' });
      const list = await newList(owner, sendingId, 'Verify list');
      for (const e of ['good1@example.com', 'risky1@example.com', 'bad2@example.com']) await addSubscriber(owner, list, e);
      const run = await owner.post(`/campaign-lists/${list}/verify`);
      expect(run.status).toBe(201);
      await until(async () => (await t.db.campaignVerificationRun.findUniqueOrThrow({ where: { id: run.body.id } })).status === 'done', 'the list check');
      const done = (await owner.get(`/campaign-lists/${list}/verify`)).body.items[0];
      expect(done).toMatchObject({ checked: 3, good: 1, risky: 1, bad: 1 });
      const subs = (await owner.get(`/campaign-lists/${list}/subscribers?verification=bad`)).body.items;
      expect(subs.map((s: { email: string }) => s.email)).toEqual(['bad2@example.com']);
      // Bad addresses are always left out of a campaign; risky ones when asked.
      const id = await newCampaign(owner, list, sendingId, { skipRisky: true });
      expect((await owner.post(`/campaigns/${id}/preview`, {})).body.recipients).toBe(1);
    });
  });

  describe('tenancy and roles', () => {
    it('keeps every campaign resource inside its organisation', async () => {
      const campaign = (await t.db.campaign.findFirstOrThrow({ where: { organizationId: orgA } })).id;
      const subscriber = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { organizationId: orgA } })).id;
      const suppression = (await t.db.campaignSuppression.findFirstOrThrow({ where: { organizationId: orgA, reason: 'hard_bounce' } })).id;
      const template = (await owner.post('/campaign-templates', { organizationId: orgA, name: 'Monthly', subject: 'Our month', html: '<p>Hi</p>' })).body.id;
      const before = await t.db.campaignSubscriber.count({ where: { organizationId: orgA } });
      for (const [method, route] of [
        ['GET', `/sending-domains/${sendingId}`],
        ['POST', `/sending-domains/${sendingId}/check`],
        ['GET', `/sending-domains/${sendingId}/health`],
        ['DELETE', `/sending-domains/${sendingId}`],
        ['GET', `/campaign-lists/${listId}`],
        ['GET', `/campaign-lists/${listId}/subscribers`],
        ['GET', `/campaign-lists/${listId}/form`],
        ['DELETE', `/campaign-lists/${listId}`],
        ['GET', `/campaign-subscribers/${subscriber}`],
        ['DELETE', `/campaign-subscribers/${subscriber}`],
        ['DELETE', `/campaign-suppressions/${suppression}`],
        ['GET', `/campaign-templates/${template}`],
        ['GET', `/campaigns/${campaign}`],
        ['GET', `/campaigns/${campaign}/report`],
        ['POST', `/campaigns/${campaign}/cancel`],
        ['DELETE', `/campaigns/${campaign}`],
      ] as const) {
        const res = await adminB.request(method, route, method === 'POST' ? { body: {} } : {});
        expect(res.status, `${method} ${route}`).toBe(404);
      }
      expect((await adminB.post(`/campaign-lists/${listId}/subscribers`, { email: 'x@example.com', consentNote: 'x x x', consentConfirmed: true })).status).toBe(404);
      expect((await adminB.post('/campaigns', { name: 'x', listId, sendingDomainId: sendingId, fromLocalPart: 'news' })).status).toBe(400);
      expect((await adminB.post('/campaign-lists', { name: 'x', organizationId: orgA })).status).toBe(404);
      for (const route of ['/sending-domains', '/campaign-lists', '/campaigns', '/campaign-templates', '/campaign-suppressions']) {
        expect((await adminB.get(route)).body.total, route).toBe(0);
        expect((await adminB.get(`${route}?organizationId=${orgA}`)).body.total, route).toBe(0);
      }
      expect(await t.db.campaignSubscriber.count({ where: { organizationId: orgA } })).toBe(before);
      // Their own organisation works as normal.
      const own = await adminB.post('/campaign-lists', { name: 'Bravo news' });
      expect(own.status).toBe(201);
      expect(own.body.organizationId).toBe(orgB);
    });

    it('is not open to domain administrators', async () => {
      const domain = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'example.org');
      await owner.post('/admins', { email: 'da@example.org', name: 'Domain admin', password: 'domain-admin-pass-1', roles: [{ role: 'domain_admin', domainId: domain.id }] });
      domainAdmin = t.client();
      await domainAdmin.login('da@example.org', 'domain-admin-pass-1');
      expect((await domainAdmin.get('/campaigns')).status).toBe(403);
      expect((await domainAdmin.get('/campaign-lists')).status).toBe(403);
      expect((await domainAdmin.get(`/campaign-lists/${listId}`)).status).toBe(403);
    });

    it('leaves the internal inbound endpoint and public pages out of the API description', async () => {
      const doc = (await owner.get('/openapi.json')).body;
      expect(Object.keys(doc.paths).some((p) => p.includes('/public/') || p.includes('/internal/'))).toBe(false);
      expect(doc.paths['/api/v1/campaigns']).toBeTruthy();
    });
  });
});
