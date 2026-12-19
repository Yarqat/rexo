import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CampaignEngine, SEND_QUEUE } from '../../src/campaigns/engine.service';
import { PublicCampaignsService } from '../../src/campaigns/public.service';
import { CampaignEvents } from '../../src/campaigns/sending/campaign-events.service';
import { LINK_CHECK_NETWORK, type LinkCheckNetwork } from '../../src/campaigns/sending/link-check';
import { CampaignsSupport } from '../../src/campaigns/support.service';
import { WEBHOOK_NETWORK, type WebhookNetworkPolicy } from '../../src/identity/webhooks/address-policy';
import { WebhooksDispatcher } from '../../src/identity/webhooks/webhooks.dispatcher';
import { JobsService } from '../../src/jobs/jobs.service';
import { type Client, PUBLIC_IP, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';
import { decodeQp, headerOf, SmtpSink } from './smtp-sink';

const run = promisify(execFile);
const DAY = 86_400_000;

/** A stand-in for Rspamd's controller: answers /checkv2 with whatever the test sets. */
class FakeRspamd {
  server: HttpServer;
  port = 0;
  answer: { status: number; body: unknown } = { status: 200, body: { score: 0, required_score: 15, action: 'no action', symbols: {} } };
  requests: Array<{ headers: IncomingHttpHeaders; body: string }> = [];

  constructor() {
    this.server = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.requests.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        if (req.url !== '/checkv2') {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(this.answer.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(this.answer.body));
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** A website for the link checker: /ok answers 200, anything else 404; every request is recorded. */
class FakeSite {
  server: HttpServer;
  port = 0;
  hits: string[] = [];

  constructor() {
    this.server = createHttpServer((req, res) => {
      this.hits.push(`${req.method} ${req.url}`);
      res.writeHead(req.url === '/ok' ? 200 : 404).end();
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** An HTTPS webhook receiver for receiver.example.com with a throwaway certificate. */
class Receiver {
  server!: HttpsServer;
  port = 0;
  cert = '';
  received: Array<{ headers: IncomingHttpHeaders; body: string; url: string }> = [];
  answers: number[] = [];
  private dir = '';

  async start(): Promise<void> {
    this.dir = await mkdtemp(path.join(tmpdir(), 'rexo-campaign-webhook-'));
    const key = path.join(this.dir, 'key.pem');
    const crt = path.join(this.dir, 'cert.pem');
    await run('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', key, '-out', crt, '-days', '1', '-subj', '/CN=receiver.example.com',
      '-addext', 'subjectAltName=DNS:receiver.example.com',
    ]);
    this.cert = await readFile(crt, 'utf8');
    this.server = createHttpsServer({ key: await readFile(key), cert: this.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), url: req.url ?? '' });
        res.writeHead(this.answers.shift() ?? 200).end('ok');
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  url(p: string): string {
    return `https://receiver.example.com:${this.port}${p}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }
}

function dsn(to: string, recipient: string, action: string, status: string, diagnostic: string): string {
  return [
    'From: MAILER-DAEMON@mail.example.org',
    `To: ${to}`,
    'Subject: Delivery report',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="B-1"',
    '',
    '--B-1',
    'Content-Type: text/plain',
    '',
    'Report.',
    '',
    '--B-1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mail.example.org',
    '',
    `Final-Recipient: rfc822; ${recipient}`,
    `Action: ${action}`,
    `Status: ${status}`,
    `Diagnostic-Code: smtp; ${diagnostic}`,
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
    'An abuse report.',
    '--A-1',
    'Content-Type: message/feedback-report',
    '',
    'Feedback-Type: abuse',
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

describe('campaign sending settings', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let rspamd: FakeRspamd;
  let site: FakeSite;
  const receiver = new Receiver();
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let engine: CampaignEngine;
  let sendingId: string;
  let listBId: string;

  const webhookPolicy: WebhookNetworkPolicy = {
    allowPrivateAddresses: true,
    ca: '',
    resolve: async (hostname) => {
      if (hostname === 'receiver.example.com') return ['127.0.0.1'];
      throw new Error('not found');
    },
  };
  // ok.example.com is the local test site, trusted on purpose; evil.example.com
  // resolves to a private address and must be refused like any other.
  const linkNetwork: LinkCheckNetwork = {
    trustedHosts: new Set(['ok.example.com']),
    timeoutMs: 2000,
    resolve: async (hostname) => {
      if (hostname === 'ok.example.com') return ['127.0.0.1'];
      if (hostname === 'evil.example.com') return ['10.1.2.3'];
      if (hostname === 'mixed.example.com') return ['93.184.216.34', '192.168.1.10'];
      throw new Error('not found');
    },
  };

  async function newList(name: string, postalAddress = '1 Example Street, Example Town', client: Client = owner, sd = sendingId): Promise<string> {
    const res = await client.post('/campaign-lists', { name, sendingDomainId: sd, fromName: 'Example News', postalAddress });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function addSubscriber(list: string, email: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await owner.post(`/campaign-lists/${list}/subscribers`, { email, consentNote: 'Signed up at the shop', consentConfirmed: true, ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function newCampaign(list: string, extra: Record<string, unknown> = {}): Promise<any> {
    const res = await owner.post('/campaigns', {
      name: 'Sending test',
      listId: list,
      sendingDomainId: sendingId,
      subject: 'Hello',
      fromLocalPart: 'news',
      frequencyCapHours: 0,
      html: '<p>Hi {{ name | there }}</p>',
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  }

  /** Runs ticks at the given moment until nothing more goes out. */
  async function tickAt(id: string, now: Date, rounds = 5): Promise<void> {
    for (let i = 0; i < rounds; i += 1) await engine.tick(id, now);
  }

  async function startNow(id: string): Promise<void> {
    const res = await owner.post(`/campaigns/${id}/schedule`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  function to(subject: string): string[] {
    return sink.messages.filter((m) => (headerOf(m.data, 'Subject') ?? '') === subject).map((m) => m.to).sort();
  }

  async function campaign(id: string): Promise<any> {
    return (await owner.get(`/campaigns/${id}`)).body;
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    rspamd = new FakeRspamd();
    await rspamd.start();
    site = new FakeSite();
    await site.start();
    await receiver.start();
    webhookPolicy.ca = receiver.cert;
    t = await startApp(
      { REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0', REXO_CAMPAIGNS_SPAMCHECK_URL: `http://127.0.0.1:${rspamd.port}` },
      {
        providers: [
          { provide: LINK_CHECK_NETWORK, useValue: linkNetwork },
          { provide: WEBHOOK_NETWORK, useValue: webhookPolicy },
        ],
      },
    );
    engine = t.app.get(CampaignEngine);
    // Only the ticks a test runs itself, at the moment it chooses.
    await t.app.get(JobsService).queue(SEND_QUEUE).pause();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    const created = (await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' })).body;
    t.dns.mxRecords.set('news.example.org', [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set('news.example.org', ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.dkimRecord.name, [created.dkimRecord.value]);
    t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    expect((await owner.post(`/sending-domains/${created.id}/check`)).body.status).toBe('verified');
    sendingId = created.id;
    await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 100000 });
    listBId = await newList('Bravo list in A');
    await t.app.get(WebhooksDispatcher).runOnce();
  });

  afterAll(async () => {
    await t.close();
    await sink.stop();
    await rspamd.stop();
    await site.stop();
    await receiver.stop();
  });

  beforeEach(() => {
    sink.messages = [];
  });

  describe('recipients', () => {
    let listA: string;
    let listC: string;
    let danSegment: string;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      listA = await newList('Customers');
      listC = await newList('Staff');
      ids.anaA = await addSubscriber(listA, 'ana@example.com');
      ids.benA = await addSubscriber(listA, 'ben@example.com');
      ids.cleoA = await addSubscriber(listA, 'cleo@example.com');
      ids.benB = await addSubscriber(listBId, 'ben@example.com');
      ids.danB = await addSubscriber(listBId, 'dan@example.com');
      ids.fayB = await addSubscriber(listBId, 'fay@example.com');
      await owner.post('/campaign-suppressions', { organizationId: orgA, email: 'fay@example.com' });
      ids.cleoC = await addSubscriber(listC, 'cleo@example.com');
      // Unsubscribed from the staff list: still left out, being on it is enough.
      await owner.patch(`/campaign-subscribers/${ids.cleoC}`, { status: 'unsubscribed' });
      await t.db.campaignSuppression.deleteMany({ where: { email: 'cleo@example.com' } });
      danSegment = (await owner.post(`/campaign-lists/${listBId}/segments`, { name: 'Dan', match: 'all', conditions: [{ field: 'email', op: 'is', value: 'dan@example.com' }] })).body.id;
    });

    it('send to several lists once per person, minus excluded lists and segments', async () => {
      const c = await newCampaign(listA, {
        includeTargets: [{ listId: listBId }],
        excludeTargets: [{ listId: listC }, { listId: listBId, segmentId: danSegment }],
      });
      expect(c.includeTargets).toEqual([{ listId: listBId, listName: 'Bravo list in A', segmentId: null, segmentName: null }]);
      expect(c.excludeTargets.map((x: any) => x.segmentName)).toEqual([null, 'Dan']);
      const estimate = await owner.post(`/campaigns/${c.id}/estimate`, {});
      expect(estimate.status, JSON.stringify(estimate.body)).toBe(200);
      // ana, ben, cleo, dan (fay is suppressed); cleo and dan excluded.
      expect(estimate.body.recipients).toEqual({ matched: 4, excluded: 2, capped: 0 });
      expect(estimate.body.total).toBe(2);
      expect((await owner.post(`/campaigns/${c.id}/preview`, {})).body.recipients).toBe(2);

      await startNow(c.id);
      await tickAt(c.id, new Date());
      expect(to('Hello')).toEqual(['ana@example.com', 'ben@example.com']);
      // Ben is on both lists: one message, tied to the first list's subscription.
      const ben = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: c.id, email: 'ben@example.com' } });
      expect(ben.subscriberId).toBe(ids.benA);
      const after = await campaign(c.id);
      expect(after.status).toBe('sent');
      expect(after.audience).toEqual({ matched: 4, excluded: 2, capped: 0 });
    });

    it('refuse lists and segments that do not belong, and keep targets of active campaigns', async () => {
      const other = await newList('Other org list', '1 Road', owner, sendingId);
      await t.db.campaignList.update({ where: { id: other }, data: { organizationId: orgB } });
      const bad = await owner.post('/campaigns', { name: 'X', listId: listA, sendingDomainId: sendingId, fromLocalPart: 'news', includeTargets: [{ listId: other }] });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields.includeTargets).toMatch(/organisation/);
      const wrongSegment = await owner.post('/campaigns', { name: 'X', listId: listA, sendingDomainId: sendingId, fromLocalPart: 'news', excludeTargets: [{ listId: listC, segmentId: danSegment }] });
      expect(wrongSegment.status).toBe(400);

      const c = await newCampaign(listA, { excludeTargets: [{ listId: listC }, { listId: listBId, segmentId: danSegment }] });
      const at = new Date(Date.now() + 3 * DAY).toISOString();
      expect((await owner.post(`/campaigns/${c.id}/schedule`, { at })).status).toBe(200);
      const delList = await owner.delete(`/campaign-lists/${listC}`);
      expect(delList.status).toBe(409);
      expect(delList.body.error.code).toBe('list_in_use');
      expect((await owner.delete(`/campaign-segments/${danSegment}`)).body.error.code).toBe('segment_in_use');
      expect((await owner.post(`/campaigns/${c.id}/cancel`)).status).toBe(200);
    });

    it('skip people who got another campaign lately (frequency cap), at the start and while sending', async () => {
      // The organisation's default is copied into new campaigns.
      expect((await owner.patch('/campaign-settings', { organizationId: orgA, frequencyCapHours: 24 })).status).toBe(200);
      const created = await owner.post('/campaigns', { name: 'Capped', listId: listA, sendingDomainId: sendingId, subject: 'Capped', html: '<p>x</p>' });
      expect(created.body.frequencyCapHours).toBe(24);
      expect(created.body.fromLocalPart).toBe('news');
      const est = await owner.post(`/campaigns/${created.body.id}/estimate`, {});
      // ana and ben got "Hello" a moment ago.
      expect(est.body.recipients).toEqual({ matched: 3, excluded: 0, capped: 2 });
      await startNow(created.body.id);
      await tickAt(created.body.id, new Date());
      expect(to('Capped')).toEqual(['cleo@example.com']);

      // While sending: someone who receives another campaign after the start is skipped.
      const next = await newCampaign(listA, { subject: 'Later', frequencyCapHours: 1 });
      const other = await newCampaign(listA, { subject: 'Other' });
      // ana, ben and cleo were all reached within the hour, so nobody would get it.
      const nobody = await owner.post(`/campaigns/${next.id}/schedule`, {});
      expect(nobody.body.error.code).toBe('no_recipients');
      expect(nobody.body.error.message).toMatch(/frequency cap/);
      // As if sending had started before ana got the other campaign.
      await t.db.campaign.update({ where: { id: next.id }, data: { status: 'sending', startedAt: new Date() } });
      await t.db.campaignMessage.create({ data: { campaignId: next.id, organizationId: orgA, subscriberId: ids.anaA, email: 'ana@example.com', provider: 'other' } });
      await t.db.campaignMessage.create({ data: { campaignId: other.id, organizationId: orgA, email: 'ana@example.com', provider: 'other', status: 'sent', sentAt: new Date() } });
      await tickAt(next.id, new Date());
      const skipped = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: next.id, email: 'ana@example.com' } });
      expect(skipped.status).toBe('skipped');
      expect(skipped.detail).toMatch(/frequency cap/);
      expect(to('Later')).toEqual([]);
      await owner.patch('/campaign-settings', { organizationId: orgA, frequencyCapHours: 0 });
    });

    it('count workflow emails toward the frequency cap, at the start and while sending', async () => {
      const list = await newList('Workflow cap');
      await addSubscriber(list, 'wcap-ida@example.com');
      await addSubscriber(list, 'wcap-jo@example.com');
      await addSubscriber(list, 'wcap-kai@example.com');
      // A workflow of the organisation, with emails sent outside any campaign.
      const wf = await t.db.campaignWorkflow.create({ data: { organizationId: orgA, listId: list, name: 'Welcome' } });
      const step = await t.db.campaignWorkflowStep.create({ data: { workflowId: wf.id, type: 'email' } });
      const workflowEmail = async (email: string, sentAt: Date, status = 'sent'): Promise<void> => {
        const run = await t.db.campaignWorkflowRun.upsert({
          where: { workflowId_email: { workflowId: wf.id, email } },
          create: { workflowId: wf.id, organizationId: orgA, email },
          update: { round: { increment: 1 } },
        });
        await t.db.campaignWorkflowMessage.create({
          data: { workflowId: wf.id, stepId: step.id, runId: run.id, round: run.round, organizationId: orgA, email, status, sentAt: status === 'sent' ? sentAt : null },
        });
      };
      await workflowEmail('wcap-ida@example.com', new Date(Date.now() - 2 * 3600_000));
      // Too long ago, and one that was never sent: neither counts.
      await workflowEmail('wcap-jo@example.com', new Date(Date.now() - 30 * 3600_000));
      await workflowEmail('wcap-kai@example.com', new Date(), 'queued');
      // The index the look-up relies on exists.
      const indexes = await t.db.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE tablename = 'campaign_workflow_messages'`;
      expect(indexes.some((i) => /\(organization_id, email, sent_at\)/.test(i.indexdef))).toBe(true);

      const c = await newCampaign(list, { subject: 'Capped by workflow', frequencyCapHours: 24 });
      expect((await owner.post(`/campaigns/${c.id}/estimate`, {})).body.recipients).toEqual({ matched: 3, excluded: 0, capped: 1 });
      await startNow(c.id);
      expect(await t.db.campaignMessage.count({ where: { campaignId: c.id, email: 'wcap-ida@example.com' } })).toBe(0);
      // While sending: jo gets a workflow email after the start and is skipped.
      await workflowEmail('wcap-jo@example.com', new Date());
      await tickAt(c.id, new Date());
      expect(to('Capped by workflow')).toEqual(['wcap-kai@example.com']);
      const skipped = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: c.id, email: 'wcap-jo@example.com' } });
      expect(skipped).toMatchObject({ status: 'skipped' });
      expect(skipped.detail).toMatch(/another campaign or a workflow email in the last 24 hours/);
      // Without a cap, workflow emails change nothing.
      const free = await newCampaign(list, { subject: 'Not capped' });
      expect((await owner.post(`/campaigns/${free.id}/estimate`, {})).body.recipients).toEqual({ matched: 3, excluded: 0, capped: 0 });
    });
  });

  describe('schedule and time zones', () => {
    let listTz: string;

    beforeAll(async () => {
      listTz = await newList('World');
      await addSubscriber(listTz, 'tokyo@example.com', { timeZone: 'Asia/Tokyo' });
      await addSubscriber(listTz, 'berlin@example.com', { timeZone: 'Europe/Berlin' });
      await addSubscriber(listTz, 'newyork@example.com', { timeZone: 'America/New_York' });
      await addSubscriber(listTz, 'nobody@example.com');
      const odd = await addSubscriber(listTz, 'mars@example.com');
      // Not a zone PostgreSQL knows (stored before validation, say): the campaign's zone is used.
      await t.db.campaignSubscriber.update({ where: { id: odd }, data: { timeZone: 'Mars/Olympus_Mons' } });
      // A time zone is checked when given through the API.
      const bad = await owner.post(`/campaign-lists/${listTz}/subscribers`, { email: 'x@example.com', consentNote: 'At the shop', consentConfirmed: true, timeZone: 'Moon/Base' });
      expect(bad.status).toBe(400);
    });

    it('schedule a wall-clock time in a chosen zone, across a clock change', async () => {
      const c = await newCampaign(listTz, { subject: 'Zoned' });
      const before = await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-27T09:00', timeZone: 'Europe/Berlin' });
      expect(before.status, JSON.stringify(before.body)).toBe(200);
      expect(before.body.scheduledAt).toBe('2027-03-27T08:00:00.000Z');
      expect(before.body.timeZone).toBe('Europe/Berlin');
      expect(before.body.sendAtLocal).toBe('2027-03-27T09:00');
      const after = await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-28T09:00', timeZone: 'Europe/Berlin' });
      expect(after.body.scheduledAt).toBe('2027-03-28T07:00:00.000Z');
      expect((await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-28T09:00', timeZone: 'Berlin' })).status).toBe(400);
      expect((await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2020-01-01T09:00', timeZone: 'UTC' })).status).toBe(400);
      expect((await owner.post(`/campaigns/${c.id}/cancel`)).status).toBe(200);
    });

    it("deliver at the same local time in each person's time zone", async () => {
      const c = await newCampaign(listTz, { subject: 'Local' });
      // US clocks go forward on 14 March 2027; Europe's on the 28th.
      const res = await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-14T09:00', timeZone: 'Europe/London', localDelivery: true });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.localDelivery).toBe(true);
      // Starts where 09:00 comes first (UTC+14).
      expect(res.body.scheduledAt).toBe('2027-03-13T19:00:00.000Z');
      await engine.sweep(new Date('2027-03-13T19:00:30Z'));
      expect((await campaign(c.id)).status).toBe('sending');
      const times = Object.fromEntries((await t.db.campaignMessage.findMany({ where: { campaignId: c.id } })).map((m) => [m.email, m.sendAfter?.toISOString()]));
      expect(times).toEqual({
        'tokyo@example.com': '2027-03-14T00:00:00.000Z',
        'berlin@example.com': '2027-03-14T08:00:00.000Z',
        'nobody@example.com': '2027-03-14T09:00:00.000Z',
        'mars@example.com': '2027-03-14T09:00:00.000Z',
        'newyork@example.com': '2027-03-14T13:00:00.000Z',
      });
      await tickAt(c.id, new Date('2027-03-13T23:30:00Z'));
      expect(to('Local')).toEqual([]);
      expect((await campaign(c.id)).waitingReason).toMatch(/each person's time zone/);
      await tickAt(c.id, new Date('2027-03-14T00:00:30Z'));
      expect(to('Local')).toEqual(['tokyo@example.com']);
      await tickAt(c.id, new Date('2027-03-14T08:00:30Z'));
      expect(to('Local')).toEqual(['berlin@example.com', 'tokyo@example.com']);
      await tickAt(c.id, new Date('2027-03-14T12:59:00Z'));
      expect(to('Local')).toHaveLength(4);
      expect((await campaign(c.id)).status).toBe('sending');
      await tickAt(c.id, new Date('2027-03-14T13:00:30Z'));
      expect(to('Local')).toHaveLength(5);
      expect((await campaign(c.id)).status).toBe('sent');
    });

    it("keep quiet hours where each person lives when delivering in their time zone", async () => {
      expect((await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: true, quietStart: '21:00', quietEnd: '08:00' })).status).toBe(200);
      const c = await newCampaign(listTz, { subject: 'Early bird' });
      // 07:00 is inside quiet hours (21:00 to 08:00) everywhere.
      expect((await owner.patch(`/campaigns/${c.id}`, { localDelivery: true, sendAtLocal: '2027-03-14T07:00', timeZone: 'Europe/London' })).status).toBe(200);
      const checks = (await owner.post(`/campaigns/${c.id}/checks`, {})).body;
      const quietItem = checks.items.find((i: any) => i.id === 'quiet_local');
      expect(quietItem).toMatchObject({ level: 'info' });
      expect(quietItem.detail).toMatch(/at 08:00 their time/);
      expect(checks.items.some((i: any) => i.level === 'warn' && /quiet hours/i.test(`${i.title} ${i.detail}`))).toBe(false);
      const estimate = (await owner.post(`/campaigns/${c.id}/estimate`, {})).body;
      expect(estimate.limits).toContain('quiet_hours');
      // The last of these people (New York) get it at 08:00 there.
      expect(estimate.finishAt >= '2027-03-14T12:00:00.000Z').toBe(true);

      const res = await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-14T07:00', timeZone: 'Europe/London', localDelivery: true });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      await engine.sweep(new Date(res.body.scheduledAt));
      expect((await campaign(c.id)).status).toBe('sending');
      const times = Object.fromEntries((await t.db.campaignMessage.findMany({ where: { campaignId: c.id } })).map((m) => [m.email, m.sendAfter?.toISOString()]));
      // 08:00 where each person lives, across the US clock change; unknown zones use the campaign's (London).
      expect(times).toEqual({
        'tokyo@example.com': '2027-03-13T23:00:00.000Z',
        'berlin@example.com': '2027-03-14T07:00:00.000Z',
        'nobody@example.com': '2027-03-14T08:00:00.000Z',
        'mars@example.com': '2027-03-14T08:00:00.000Z',
        'newyork@example.com': '2027-03-14T12:00:00.000Z',
      });
      // 23:00 in London is quiet in the campaign's zone, but 08:00 in Tokyo: Tokyo's message goes.
      await tickAt(c.id, new Date('2027-03-13T23:00:30Z'));
      expect(to('Early bird')).toEqual(['tokyo@example.com']);
      // A message that comes due late, at night where the person lives, waits for their morning.
      await t.db.campaignMessage.updateMany({ where: { campaignId: c.id, email: 'newyork@example.com' }, data: { sendAfter: new Date('2027-03-14T03:00:00Z') } });
      await tickAt(c.id, new Date('2027-03-14T03:00:30Z'));
      expect(to('Early bird')).toEqual(['tokyo@example.com']);
      const ny = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId: c.id, email: 'newyork@example.com' } });
      expect(ny).toMatchObject({ status: 'queued' });
      expect(ny.sendAfter?.toISOString()).toBe('2027-03-14T12:00:00.000Z');
      await tickAt(c.id, new Date('2027-03-14T08:00:30Z'));
      expect(to('Early bird')).toEqual(['berlin@example.com', 'mars@example.com', 'nobody@example.com', 'tokyo@example.com']);
      await tickAt(c.id, new Date('2027-03-14T12:00:30Z'));
      expect(to('Early bird')).toHaveLength(5);
      expect((await campaign(c.id)).status).toBe('sent');
      await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: false });
    });

    it('refuse a subject-line test with delivery in each person\'s time zone', async () => {
      const c = await newCampaign(listTz, { subject: 'AB', trackClicks: true, abTest: { variants: [{ subject: 'One' }, { subject: 'Two' }], winnerBy: 'clicks' } });
      const both = await owner.patch(`/campaigns/${c.id}`, { localDelivery: true, sendAtLocal: '2027-03-14T09:00' });
      expect(both.status).toBe(400);
      expect(both.body.error.fields.localDelivery).toMatch(/subject-line test/);
      const viaSchedule = await owner.post(`/campaigns/${c.id}/schedule`, { localTime: '2027-03-14T09:00', localDelivery: true });
      expect(viaSchedule.status).toBe(400);
    });

    it('hold sending during quiet hours, in the campaign\'s zone', async () => {
      expect((await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: true, quietStart: '21:00', quietEnd: '08:00' })).status).toBe(200);
      const c = await newCampaign(listTz, { subject: 'Quiet', timeZone: 'Europe/Berlin' });
      await startNow(c.id);
      // 21:30 in Berlin (UTC+1 in December).
      await tickAt(c.id, new Date('2026-12-21T20:30:00Z'));
      expect(to('Quiet')).toEqual([]);
      const waiting = (await campaign(c.id)).waitingReason;
      expect(waiting).toMatch(/Quiet hours/);
      expect(waiting).toMatch(/22 December 2026 at 08:00/);
      await tickAt(c.id, new Date('2026-12-22T06:59:00Z'));
      expect(to('Quiet')).toEqual([]);
      await tickAt(c.id, new Date('2026-12-22T07:00:30Z'));
      expect(to('Quiet')).toHaveLength(5);
      const bad = await owner.patch('/campaign-settings', { organizationId: orgA, quietStart: '08:00', quietEnd: '08:00' });
      expect(bad.status).toBe(400);
      await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: false });
    });

    it('send no faster than the speed setting, in any hour', async () => {
      const list = await newList('Speed');
      for (const n of [1, 2, 3, 4, 5]) await addSubscriber(list, `speed${n}@example.com`);
      const c = await newCampaign(list, { subject: 'Speed', maxPerHour: 2 });
      // Choosing the other speed replaces it; both at once is refused.
      expect((await owner.patch(`/campaigns/${c.id}`, { spreadHours: 5 })).body).toMatchObject({ spreadHours: 5, maxPerHour: null });
      expect((await owner.patch(`/campaigns/${c.id}`, { spreadHours: 5, maxPerHour: 3 })).status).toBe(400);
      expect((await owner.patch(`/campaigns/${c.id}`, { maxPerHour: 2 })).body).toMatchObject({ spreadHours: null, maxPerHour: 2 });
      const estimate = (await owner.post(`/campaigns/${c.id}/estimate`, {})).body;
      expect(estimate.limits).toContain('speed');
      await startNow(c.id);
      const t0 = new Date('2027-01-05T10:00:05Z');
      await tickAt(c.id, t0);
      expect(to('Speed')).toHaveLength(1);
      expect((await campaign(c.id)).waitingReason).toMatch(/at most 2 messages an hour/);
      await tickAt(c.id, new Date(t0.getTime() + 60_000));
      expect(to('Speed')).toHaveLength(2);
      await tickAt(c.id, new Date(t0.getTime() + 30 * 60_000));
      expect(to('Speed')).toHaveLength(2);
      await tickAt(c.id, new Date(t0.getTime() + 60 * 60_000));
      expect(to('Speed')).toHaveLength(3);
      await tickAt(c.id, new Date(t0.getTime() + 61 * 60_000));
      expect(to('Speed')).toHaveLength(4);
    });
  });

  describe('message and tracking', () => {
    let list: string;

    beforeAll(async () => {
      list = await newList('Readers');
      await addSubscriber(list, 'reader1@example.com', { name: 'Rae' });
      await addSubscriber(list, 'reader2@example.com');
      await addSubscriber(list, 'reader3@example.com');
    });

    it('add UTM tags only to chosen links, never to unsubscribe or Rexo links, with preview text and footer text', async () => {
      const html = [
        '<html><body>',
        '<p><a href="https://shop.example.com/a?x=1&amp;y=2#top">Shop</a></p>',
        '<p><a href="https://blog.shop.example.com/post">Blog</a></p>',
        '<p><a href="https://other.example.net/b">Elsewhere</a></p>',
        '<p><a href="https://shop.example.com/c?utm_source=mine">Mine</a></p>',
        '<p><a href="https://mail.example.org/api/v1/public/campaigns/w/abc">Web version</a></p>',
        '<p><a href="{{ unsubscribe_url }}">Leave</a> <a href="mailto:hi@example.com">Mail us</a></p>',
        '</body></html>',
      ].join('');
      const c = await newCampaign(list, {
        subject: 'Tagged',
        html,
        preheader: 'Spring deals for {{ name | you }}',
        footerText: 'You get this as a customer of Example Shop.',
        utm: { enabled: true, source: 'newsletter', medium: 'email', campaign: 'spring', domains: ['https://shop.example.com/'] },
      });
      expect(c.utm).toEqual({ enabled: true, source: 'newsletter', medium: 'email', campaign: 'spring', domains: ['shop.example.com'] });
      expect((await owner.patch(`/campaigns/${c.id}`, { utm: { enabled: true, domains: ['not a domain'] } })).status).toBe(400);
      const preview = (await owner.post(`/campaigns/${c.id}/preview`, {})).body;
      expect(preview.html).toContain('https://shop.example.com/a?x=1&amp;y=2&amp;utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=spring#top');
      expect(preview.html).toContain('https://blog.shop.example.com/post?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=spring');
      expect(preview.html).toContain('href="https://other.example.net/b"');
      expect(preview.html).toContain('https://shop.example.com/c?utm_source=mine&amp;utm_medium=email&amp;utm_campaign=spring');
      expect(preview.html).toContain('href="https://mail.example.org/api/v1/public/campaigns/w/abc"');
      expect(preview.html).not.toMatch(/unsubscribe\/test[^"]*utm_/);
      expect(preview.html).toMatch(/<body><div style="display:none[^"]*">Spring deals for Rae/);
      expect(preview.html).toContain('You get this as a customer of Example Shop.');
      // The plain-text version is made from the HTML, with the tags but without the hidden preview text.
      expect(preview.text).toContain('https://shop.example.com/a?x=1&y=2&utm_source=newsletter&utm_medium=email&utm_campaign=spring#top');
      expect(preview.text).not.toContain('Spring deals');

      // With click tracking the tagged address is what the redirect sends people to.
      await owner.patch(`/campaigns/${c.id}`, { trackClicks: true });
      await startNow(c.id);
      await tickAt(c.id, new Date());
      expect(to('Tagged')).toHaveLength(3);
      const links = (await t.db.campaignLink.findMany({ where: { campaignId: c.id }, orderBy: { idx: 'asc' } })).map((l) => l.url);
      expect(links).toContain('https://shop.example.com/a?x=1&y=2&utm_source=newsletter&utm_medium=email&utm_campaign=spring#top');
      expect(links).toContain('https://other.example.net/b');
      const body = decodeQp(sink.messages[0]!.data);
      expect(body).toContain('display:none');
      expect(body).not.toContain('other.example.net/b?utm');
    });

    it('use the organisation defaults for new campaigns, editable by administrators only', async () => {
      const saved = await owner.patch('/campaign-settings', {
        organizationId: orgA,
        fromName: 'Example Shop',
        fromLocalPart: 'hello',
        replyTo: 'Team@Example.org',
        postalAddress: '2 Default Road, Example Town',
        footerText: 'Thanks for reading.',
        timeZone: 'Europe/Paris',
        trackClicks: true,
        utm: { enabled: true, source: 'shop-news', medium: 'email' },
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body).toMatchObject({ replyTo: 'team@example.org', canEdit: true, quietStart: '21:00' });
      expect((await owner.patch('/campaign-settings', { organizationId: orgA, timeZone: 'Paris' })).status).toBe(400);
      const noPostal = await newList('No address', '');
      const created = await owner.post('/campaigns', { name: 'Defaults', listId: noPostal, sendingDomainId: sendingId, subject: 'Defaults', html: '<p>Hi, see <a href="https://shop.example.com/x">the shop</a></p>' });
      expect(created.body).toMatchObject({
        fromLocalPart: 'hello',
        fromName: 'Example News',
        replyTo: 'team@example.org',
        footerText: 'Thanks for reading.',
        timeZone: 'Europe/Paris',
        trackClicks: true,
        utm: { enabled: true, source: 'shop-news', medium: 'email', campaign: '' },
      });
      // The organisation's postal address stands in for the list's.
      await addSubscriber(noPostal, 'p@example.com');
      const preview = (await owner.post(`/campaigns/${created.body.id}/preview`, {})).body;
      expect(preview.html).toContain('2 Default Road');
      expect(preview.html).toContain('utm_campaign=defaults');

      // People with campaign access read the defaults but cannot change them.
      const grant = await owner.post('/campaign-access', { signIn: 'separate', organizationId: orgA, email: 'writer@example.net', name: 'Writer', password: 'writer-password-123' });
      expect(grant.status, JSON.stringify(grant.body)).toBe(201);
      const writer = t.client();
      expect((await writer.login('writer@example.net', 'writer-password-123')).status).toBe(200);
      const read = await writer.get('/campaign-settings');
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ canEdit: false, fromLocalPart: 'hello' });
      expect((await writer.patch('/campaign-settings', { fromName: 'Hijack' })).status).toBe(403);
      // Another organisation's administrator sees nothing of these.
      await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] });
      const adminB = t.client();
      await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1');
      expect((await adminB.get(`/campaign-settings?organizationId=${orgA}`)).status).toBe(404);
      expect((await adminB.patch('/campaign-settings', { organizationId: orgA, fromName: 'X' })).status).toBe(404);
      await owner.patch('/campaign-settings', { organizationId: orgA, postalAddress: '', footerText: '', trackClicks: false, utm: { enabled: false }, fromLocalPart: '', replyTo: '', timeZone: 'UTC' });
    });

    it('resend to people with no recorded open, with another subject, once', async () => {
      const refused = await newCampaign(list, { subject: 'Needs opens' });
      const noOpens = await owner.patch(`/campaigns/${refused.id}`, { resend: { enabled: true, afterDays: 2 } });
      expect(noOpens.status).toBe(400);
      expect(noOpens.body.error.fields.resend).toMatch(/open estimates/);

      const c = await newCampaign(list, { subject: 'Original', trackOpens: true, resend: { enabled: true, afterDays: 2, subject: 'Did you miss this?' } });
      expect(c.resend).toMatchObject({ enabled: true, afterDays: 2, subject: 'Did you miss this?', campaignId: null });
      await startNow(c.id);
      await tickAt(c.id, new Date());
      expect(to('Original')).toHaveLength(3);
      const messages = await t.db.campaignMessage.findMany({ where: { campaignId: c.id } });
      const byEmail = Object.fromEntries(messages.map((m) => [m.email, m]));
      // reader1 opened (a person); reader2 clicked, with its events already pruned; reader3's only
      // open was Apple Mail Privacy Protection loading the message, which is not engagement.
      const r1 = byEmail['reader1@example.com']!;
      const r3 = byEmail['reader3@example.com']!;
      await t.db.campaignMessage.update({ where: { id: r1.id }, data: { openedAt: new Date(), openCount: 1 } });
      await t.db.campaignEvent.create({ data: { campaignId: c.id, messageId: r1.id, organizationId: r1.organizationId, type: 'open', client: 'gmail' } });
      await t.db.campaignMessage.update({ where: { id: byEmail['reader2@example.com']!.id }, data: { clickedAt: new Date(), clickCount: 1 } });
      await t.db.campaignMessage.update({ where: { id: r3.id }, data: { openedAt: new Date(), openCount: 1 } });
      await t.db.campaignEvent.create({
        data: { campaignId: c.id, messageId: r3.id, organizationId: r3.organizationId, type: 'open', client: 'apple_mail', machine: true, machineReason: 'apple_privacy' },
      });
      const finished = (await campaign(c.id)).finishedAt as string;
      expect((await campaign(c.id)).resend.dueAt).toBe(new Date(Date.parse(finished) + 2 * DAY).toISOString());

      await engine.sweep(new Date(Date.parse(finished) + DAY));
      expect(await t.db.campaign.count({ where: { resendOfId: c.id } })).toBe(0);
      await engine.sweep(new Date(Date.parse(finished) + 2 * DAY + 60_000));
      const child = await t.db.campaign.findFirstOrThrow({ where: { resendOfId: c.id } });
      expect(child.status).toBe('sending');
      expect(child.subject).toBe('Did you miss this?');
      await tickAt(child.id, new Date());
      expect(to('Did you miss this?')).toEqual(['reader3@example.com']);
      expect((await campaign(child.id)).resendOf).toEqual({ id: c.id, name: 'Sending test' });
      const parent = await campaign(c.id);
      expect(parent.resend).toMatchObject({ campaignId: child.id, campaignStatus: 'sent', dueAt: null });
      // Never a second resend, and the resend is not resent.
      await engine.sweep(new Date(Date.parse(finished) + 5 * DAY));
      expect(await t.db.campaign.count({ where: { resendOfId: c.id } })).toBe(1);
      expect(await t.db.campaign.count({ where: { resendOfId: child.id } })).toBe(0);
    });
  });

  describe('pre-send check', () => {
    it('blocks and warns in plain words, with the spam score and safe link checks', async () => {
      const list = await newList('Checked', '');
      await addSubscriber(list, 'check@example.com');
      rspamd.answer = {
        status: 200,
        body: {
          score: 7.4,
          required_score: 15,
          action: 'add header',
          symbols: {
            SUBJ_ALL_CAPS: { name: 'SUBJ_ALL_CAPS', score: 3.1 },
            CUSTOM_RULE: { name: 'CUSTOM_RULE', score: 1.2, description: 'A rule of this server' },
            R_SPF_ALLOW: { name: 'R_SPF_ALLOW', score: -0.2 },
          },
        },
      };
      const port = site.port;
      const c = await newCampaign(list, {
        subject: 'BUY NOW AT OUR SHOP!!!',
        html: [
          `<p><a href="http://ok.example.com:${port}/ok">Fine</a> <a href="http://ok.example.com:${port}/gone">Gone</a></p>`,
          `<p><a href="http://127.0.0.1:${port}/private">Local</a> <a href="http://redis:6379/">Redis</a> <a href="http://evil.example.com:${port}/x">Evil</a>`,
          `<a href="http://mixed.example.com:${port}/x">Mixed</a> <a href="http://10.0.0.8/">Lan</a></p>`,
          '<p>{{ company }}</p><img src="https://cdn.example.com/a.png"><img src="https://cdn.example.com/b.png" alt="">',
        ].join(''),
      });
      site.hits = [];
      const res = await owner.post(`/campaigns/${c.id}/checks`, {});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const r = res.body;
      const item = (id: string) => r.items.find((i: any) => i.id === id);
      expect(r.ready).toBe(false);
      expect(item('postal')).toMatchObject({ level: 'block', section: 'sender' });
      expect(item('dns')).toMatchObject({ level: 'pass' });
      expect(item('subject_caps')).toMatchObject({ level: 'warn' });
      expect(item('subject_exclamation')).toMatchObject({ level: 'warn' });
      expect(item('alt').title).toMatch(/1 picture has no alternative text/);
      expect(item('merge_fields').detail).toContain('{{ company }}');
      expect(item('unsubscribe')).toMatchObject({ level: 'info' });
      expect(item('spam')).toMatchObject({ level: 'warn' });
      expect(r.spam).toMatchObject({ status: 'ok', score: 7.4, required: 15, action: 'add header' });
      expect(r.spam.symbols.map((s: any) => s.name)).toEqual(['SUBJ_ALL_CAPS', 'CUSTOM_RULE']);
      expect(r.spam.symbols[0].description).toBe('The subject is in capital letters.');
      expect(r.spam.symbols[1].description).toBe('A rule of this server');
      expect(rspamd.requests.at(-1)?.headers.password).toBe('rspamd-test');
      expect(rspamd.requests.at(-1)?.body).toContain('Subject: BUY NOW AT OUR SHOP!!!');
      const link = (part: string) => r.links.find((l: any) => l.url.includes(part));
      expect(link('/ok').status).toBe('ok');
      expect(link('/gone')).toMatchObject({ status: 'broken', code: 404 });
      expect(link('127.0.0.1').status).toBe('blocked');
      expect(link('redis').status).toBe('blocked');
      expect(link('evil').status).toBe('blocked');
      expect(link('mixed').status).toBe('blocked');
      expect(link('10.0.0.8').status).toBe('blocked');
      // The private and internal addresses were never contacted.
      expect(site.hits.sort()).toEqual(['HEAD /gone', 'HEAD /ok']);
      expect(item('links')).toMatchObject({ level: 'warn' });
      expect(r.summary).toMatchObject({ total: 1, sender: 'Example News <news@news.example.org>', subjects: ['BUY NOW AT OUR SHOP!!!'], schedule: 'Now' });
      // Sending is refused for the same reason.
      const refused = await owner.post(`/campaigns/${c.id}/schedule`, {});
      expect(refused.status).toBe(422);
      expect(refused.body.error.message).toMatch(/postal address/);

      // Rspamd's own verdict "reject" blocks; when it cannot be reached the check says so and does not block.
      await owner.patch(`/campaign-lists/${list}`, { postalAddress: '3 Checked Lane' });
      rspamd.answer = { status: 200, body: { score: 20, required_score: 15, action: 'reject', symbols: {} } };
      expect((await owner.post(`/campaigns/${c.id}/checks`, {})).body.ready).toBe(false);
      rspamd.answer = { status: 500, body: {} };
      const down = (await owner.post(`/campaigns/${c.id}/checks`, {})).body;
      expect(down.spam.status).toBe('unavailable');
      expect(down.items.find((i: any) => i.id === 'spam')).toMatchObject({ level: 'unknown', title: "Couldn't check the spam score" });
      expect(down.ready).toBe(true);
    });

    it('warn about Gmail clipping and say how long sending will take', async () => {
      const list = await newList('Big');
      await addSubscriber(list, 'big@example.com');
      const c = await newCampaign(list, { subject: 'Big one' });
      await t.db.campaign.update({ where: { id: c.id }, data: { html: `<p>${'Lorem ipsum dolor sit amet. '.repeat(4200)}</p>` } });
      rspamd.answer = { status: 200, body: { score: 0.5, required_score: 15, action: 'no action', symbols: {} } };
      const r = (await owner.post(`/campaigns/${c.id}/checks`, {})).body;
      expect(r.items.find((i: any) => i.id === 'size')).toMatchObject({ level: 'warn' });
      expect(r.items.find((i: any) => i.id === 'spam')).toMatchObject({ level: 'pass' });
      expect(r.items.find((i: any) => i.id === 'estimate').detail).toMatch(/should be done by/);
      expect(r.summary.finishAt).not.toBeNull();
    });
  });

  describe('webhooks', () => {
    it('send campaign message events to the organisation\'s webhooks, signed, with retries', async () => {
      const hookA = await owner.post('/webhooks', { organizationId: orgA, url: receiver.url('/a'), eventTypes: ['campaign.message.*'] }, { allowSecrets: true });
      expect(hookA.status, JSON.stringify(hookA.body)).toBe(201);
      const hookB = await owner.post('/webhooks', { organizationId: orgB, url: receiver.url('/b'), eventTypes: ['campaign.message.*'] }, { allowSecrets: true });
      expect(hookB.status).toBe(201);
      t.app.get(CampaignEvents).reset();
      const types = (await owner.get('/webhooks/event-types')).body.items.map((x: any) => x.type);
      expect(types).toEqual(expect.arrayContaining(['campaign.message.sent', 'campaign.message.clicked', 'campaign.message.complained']));

      const list = await newList('Hooked');
      for (const n of [1, 2, 3]) await addSubscriber(list, `hook${n}@example.com`);
      const c = await newCampaign(list, {
        subject: 'Hooked',
        trackOpens: true,
        trackClicks: true,
        utm: { enabled: false },
        html: '<p><a href="https://shop.example.com/">Shop</a></p>',
      });
      await startNow(c.id);
      await tickAt(c.id, new Date());
      const msgs = Object.fromEntries((await t.db.campaignMessage.findMany({ where: { campaignId: c.id } })).map((m) => [m.email, m]));
      const sunk = (email: string) => sink.messages.find((m) => m.to === email)!;
      const inbound = (recipient: string, raw: string) =>
        t.client().post('/internal/campaigns/inbound', { recipient, message: Buffer.from(raw).toString('base64') }, { headers: { Authorization: `Bearer ${QUEUE_AGENT_TOKEN}` } });
      await inbound(sunk('hook1@example.com').from, dsn(sunk('hook1@example.com').from, 'hook1@example.com', 'relayed', '2.0.0', '250 ok'));
      await inbound(sunk('hook2@example.com').from, dsn(sunk('hook2@example.com').from, 'hook2@example.com', 'failed', '5.1.1', '550 no such user'));
      const support = t.app.get(CampaignsSupport);
      const publicService = t.app.get(PublicCampaignsService);
      await publicService.open(support.tokens.sign('open', msgs['hook1@example.com']!.id));
      await publicService.open(support.tokens.sign('open', msgs['hook1@example.com']!.id));
      expect(await publicService.click(support.tokens.sign('click', msgs['hook1@example.com']!.id), 0)).toBe('https://shop.example.com/');
      await publicService.unsubscribe(support.tokens.sign('unsubscribe', msgs['hook3@example.com']!.subscriberId!, c.id), 'one-click');
      await inbound('fbl@news.example.org', arf('fbl@news.example.org', 'hook1@example.com', t.app.get(CampaignsSupport).tokens.sign('bounce', msgs['hook1@example.com']!.id)));

      receiver.received = [];
      receiver.answers = [500];
      const dispatcher = t.app.get(WebhooksDispatcher);
      await dispatcher.runOnce();
      // The first delivery failed and holds back the rest; once due again, everything goes in order.
      expect(receiver.received).toHaveLength(1);
      await t.db.webhookDelivery.updateMany({ where: { status: 'pending' }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      await dispatcher.runOnce();
      const toA = receiver.received.filter((r) => r.url === '/a');
      expect(receiver.received.some((r) => r.url === '/b')).toBe(false);
      const events = toA.slice(1).map((r) => JSON.parse(r.body));
      expect(events.map((e) => e.type)).toEqual([
        'campaign.message.sent',
        'campaign.message.sent',
        'campaign.message.sent',
        'campaign.message.delivered',
        'campaign.message.bounced',
        'campaign.message.opened',
        'campaign.message.clicked',
        'campaign.message.unsubscribed',
        'campaign.message.complained',
      ]);
      expect(toA[0]!.body).toBe(toA[1]!.body);
      const clicked = events.find((e) => e.type === 'campaign.message.clicked');
      expect(clicked).toMatchObject({ organizationId: orgA, data: { campaignId: c.id, email: 'hook1@example.com', url: 'https://shop.example.com/' } });
      expect(events.find((e) => e.type === 'campaign.message.bounced').data).toMatchObject({ email: 'hook2@example.com', bounceType: 'hard' });
      // Signed like every webhook: HMAC-SHA256 over "<timestamp>.<body>" with the endpoint's secret.
      const secret = hookA.body.secret as string;
      const last = toA.at(-1)!;
      const expected = `sha256=${createHmac('sha256', secret).update(`${String(last.headers['x-rexo-timestamp'])}.${last.body}`).digest('hex')}`;
      expect(last.headers['x-rexo-signature']).toBe(expected);
      const retried = await t.db.webhookDelivery.findFirstOrThrow({ where: { endpointId: hookA.body.id, eventId: events[0].id } });
      expect(retried).toMatchObject({ status: 'delivered', attempts: 2 });
    });
  });
});
