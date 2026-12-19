import { execFile } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkflowEngine } from '../../src/campaigns/workflows.engine';
import { WorkflowOutbox } from '../../src/campaigns/workflows.outbox';
import { WEBHOOK_NETWORK, type WebhookNetworkPolicy } from '../../src/identity/webhooks/address-policy';
import { type Client, OWNER, PUBLIC_IP, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';
import { decodeQp, headerOf, SmtpSink, type SunkMessage } from './smtp-sink';

/**
 * Workflows against a real database, Redis and BullMQ, with campaign mail
 * and team notifications handed to the SMTP sink and webhooks to a local
 * HTTPS receiver. The engine's sweep timer is off; tests drive ticks
 * themselves and pass their own clock where timing matters. The first
 * groups are the sequence tests carried over (a sequence is now a linear
 * workflow); the rest cover triggers, steps, safety and access.
 */

const run = promisify(execFile);

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function dsn(to: string, recipient: string, action: string, status: string, diagnostic: string): string {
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
    'This is an email abuse report.',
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

interface Received {
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** An HTTPS endpoint on 127.0.0.1 with a throwaway certificate for receiver.example.com. */
class Receiver {
  server!: Server;
  port = 0;
  cert = '';
  received: Received[] = [];
  answers: number[] = [];
  private dir = '';

  async start(): Promise<void> {
    this.dir = await mkdtemp(path.join(tmpdir(), 'rexo-workflow-hook-'));
    const key = path.join(this.dir, 'key.pem');
    const crt = path.join(this.dir, 'cert.pem');
    await run('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', key, '-out', crt, '-days', '1', '-subj', '/CN=receiver.example.com',
      '-addext', 'subjectAltName=DNS:receiver.example.com',
    ]);
    this.cert = await readFile(crt, 'utf8');
    this.server = createServer({ key: await readFile(key), cert: this.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        this.received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(this.answers.shift() ?? 200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  url(p = '/hook'): string {
    return `https://receiver.example.com:${this.port}${p}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }
}

interface Step {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  next: Record<string, string | null>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function step(type: string, config: Record<string, unknown>, next: Record<string, string | null> = {}): Step {
  return { id: randomUUID(), type, name: '', config, next };
}
const email = (subject: string, html?: string): Step => step('email', { subject, preheader: '', html: html ?? `<p>Hi {{ name | there }}, this is ${subject}.</p>`, text: '' });
const wait = (amount: number, unit: string): Step => step('wait', { kind: 'duration', amount, unit });
const tag = (name: string, action = 'add'): Step => step('tag', { action, tag: name });
/** Links each step's "next" to the following one. */
function chain(...steps: Step[]): Step[] {
  steps.forEach((s, i) => {
    if (!('next' in s.next) || s.next.next === undefined) s.next.next = steps[i + 1]?.id ?? null;
  });
  return steps;
}

describe('campaign workflows', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let owner: Client;
  let orgA: string;
  let engine: WorkflowEngine;
  let outbox: WorkflowOutbox;
  let sendingId: string;
  let ipCounter = 10;
  const receiver = new Receiver();
  const policy: WebhookNetworkPolicy = {
    allowPrivateAddresses: false,
    ca: '',
    resolve: async (hostname) => {
      if (hostname === 'receiver.example.com') return ['127.0.0.1'];
      throw new Error('not found');
    },
  };

  async function newList(name: string): Promise<string> {
    const res = await owner.post('/campaign-lists', { name, sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function addSubscriber(list: string, email: string, name = '', extra: Record<string, unknown> = {}): Promise<string> {
    const res = await owner.post(`/campaign-lists/${list}/subscribers`, { email, name, consentNote: 'Signed up at the shop', consentConfirmed: true, ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  async function importRows(list: string, rows: Array<string | { email: string; tags?: string[] }>): Promise<void> {
    const created = await owner.post(`/campaign-lists/${list}/imports`, { consentStatement: 'Customers who ticked the newsletter box', consentConfirmed: true });
    expect(created.status).toBe(201);
    const result = await owner.post(`/campaign-imports/${created.body.id}/rows`, { rows: rows.map((r) => (typeof r === 'string' ? { email: r } : r)) });
    expect(result.body.added, JSON.stringify(result.body)).toBe(rows.length);
  }

  /** A workflow with these steps (the first is the root), saved through the API. */
  async function newWorkflow(list: string, extra: Record<string, unknown>, steps: Step[], trigger: Record<string, unknown> = { type: 'list_join' }): Promise<{ id: string; steps: Step[] }> {
    const res = await owner.post('/campaign-workflows', { name: 'Welcome series', listId: list, sendingDomainId: sendingId, fromLocalPart: 'hello', template: 'blank', ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    if (steps.length || trigger.type !== 'list_join') await save(res.body.id, steps, trigger);
    return { id: res.body.id, steps };
  }

  async function save(id: string, steps: Step[], trigger?: Record<string, unknown>, expectStatus = 200) {
    const current = (await owner.get(`/campaign-workflows/${id}`)).body;
    const res = await owner.request('PUT', `/campaign-workflows/${id}/graph`, { body: { version: current.version, trigger: trigger ?? current.trigger, rootId: steps[0]?.id ?? null, steps } });
    expect(res.status, JSON.stringify(res.body)).toBe(expectStatus);
    return res;
  }

  /** The old sequence shape: each message after a delay. */
  async function linear(list: string, extra: Record<string, unknown>, items: Array<{ subject: string; html?: string; delayAmount?: number; delayUnit?: string }>, trigger: Record<string, unknown> = { type: 'list_join' }) {
    const steps: Step[] = [];
    const emails: Step[] = [];
    for (const item of items) {
      if (item.delayAmount) steps.push(wait(item.delayAmount, item.delayUnit ?? 'minutes'));
      const e = email(item.subject, item.html);
      emails.push(e);
      steps.push(e);
    }
    const wf = await newWorkflow(list, extra, chain(...steps), trigger);
    return { ...wf, emails };
  }

  async function activate(id: string, audience: 'new' | 'everyone' = 'new'): Promise<Date> {
    const res = await owner.post(`/campaign-workflows/${id}/activate`, { audience });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('active');
    return new Date(res.body.activatedAt);
  }

  /** Runs one tick, waiting for a background tick that holds the workflow to finish first. */
  async function tick(id: string, now?: Date): Promise<void> {
    await until(() => engine.tick(id, now), 'a tick to run');
  }

  async function people(workflowId: string): Promise<string[]> {
    return (await t.db.campaignWorkflowRun.findMany({ where: { workflowId }, orderBy: { email: 'asc' } })).map((e) => e.email);
  }

  async function runOf(workflowId: string, email: string) {
    return t.db.campaignWorkflowRun.findUniqueOrThrow({ where: { workflowId_email: { workflowId, email } } });
  }

  async function tagsOf(subscriberId: string): Promise<string[]> {
    return (await owner.get(`/campaign-subscribers/${subscriberId}`)).body.tags;
  }

  function mails(subject: string, to?: string): SunkMessage[] {
    return sink.messages.filter((m) => headerOf(m.data, 'Subject') === subject && (!to || m.to === to));
  }

  async function inbound(recipient: string, raw: string) {
    return t.client().post('/internal/campaigns/inbound', { recipient, message: Buffer.from(raw).toString('base64') }, { headers: { Authorization: `Bearer ${QUEUE_AGENT_TOKEN}` } });
  }

  async function signUpAndConfirm(list: string, address: string): Promise<void> {
    const form = (await owner.get(`/campaign-lists/${list}/form`)).body;
    ipCounter += 1;
    const before = sink.to(address).length;
    const res = await fetch(form.action.replace('https://mail.example.org', t.baseUrl), {
      method: 'POST',
      body: `email=${encodeURIComponent(address)}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': `198.51.100.${ipCounter}` },
    });
    expect(res.status).toBe(200);
    await until(() => sink.to(address).length > before, 'the confirmation message');
    const confirmation = sink.to(address).at(-1) as SunkMessage;
    const confirm = /(\/api\/v1\/public\/campaigns\/confirm\/[0-9a-f]+)/.exec(decodeQp(confirmation.data))?.[1] as string;
    expect((await fetch(`${t.baseUrl}${confirm}`, { method: 'POST' })).status).toBe(200);
  }

  function clickPath(message: SunkMessage, index = 0): string {
    const re = new RegExp(`/api/v1/public/campaigns/(c/[0-9a-f]+/${index})`);
    return re.exec(decodeQp(message.data))?.[1] as string;
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    await receiver.start();
    policy.ca = receiver.cert;
    t = await startApp(
      { REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_POSTFIX_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' },
      { providers: [{ provide: WEBHOOK_NETWORK, useValue: policy }] },
    );
    engine = t.app.get(WorkflowEngine);
    outbox = t.app.get(WorkflowOutbox);
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    const created = await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' });
    expect(created.status).toBe(201);
    t.dns.mxRecords.set('news.example.org', [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set('news.example.org', ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
    t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    expect((await owner.post(`/sending-domains/${created.body.id}/check`)).body.status).toBe('verified');
    sendingId = created.body.id;
    await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 5000 });
  });

  afterAll(async () => {
    await t.close();
    await sink.stop();
    await receiver.stop();
  });

  beforeEach(() => {
    receiver.received = [];
    receiver.answers = [];
  });

  describe('setting up', () => {
    it('refuses to turn on without steps that can be sent and a postal address, and says what to fix', async () => {
      const bare = (await owner.post('/campaign-lists', { name: 'No address', sendingDomainId: sendingId })).body.id;
      const wf = await newWorkflow(bare, {}, []);
      const res = await owner.post(`/campaign-workflows/${wf.id}/activate`, {});
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('workflow_not_ready');
      expect(res.body.error.message).toMatch(/Add at least one step/);
      const blank = email('');
      blank.config.html = '';
      await save(wf.id, [blank]);
      const again = await owner.post(`/campaign-workflows/${wf.id}/activate`, {});
      expect(again.body.error.message).toMatch(/This email has no subject. This email has no message/);
      expect(again.body.error.message).toMatch(/postal address/);
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      expect(view.problems).toEqual([
        { stepId: blank.id, message: 'This email has no subject.' },
        { stepId: blank.id, message: 'This email has no message.' },
      ]);
    });

    it('refuses graphs that are not one tree, whatever the state', async () => {
      const list = await newList('Shape list');
      const wf = await newWorkflow(list, {}, []);
      const a = tag('a');
      const b = tag('b');
      a.next.next = b.id;
      b.next.next = a.id;
      const circle = await save(wf.id, [a, b], undefined, 400);
      expect(circle.body.error.code).toBe('invalid_graph');
      const lone = tag('c');
      const orphan = await save(wf.id, [tag('d'), lone], undefined, 400);
      expect(orphan.body.error.message).toMatch(/not connected/);
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      const stale = await owner.request('PUT', `/campaign-workflows/${wf.id}/graph`, { body: { version: view.version + 5, trigger: view.trigger, rootId: null, steps: [] } });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('workflow_changed');
    });

    it('checks the sending window and keeps it with the workflow', async () => {
      const list = await newList('Window list');
      const bad = await owner.post('/campaign-workflows', { name: 'x', listId: list, sendingDomainId: sendingId, fromLocalPart: 'hello', window: { start: '09:00', end: '17:00', days: [1], timeZone: 'Mars/Base' } });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields.window).toMatch(/time zone/);
      const backwards = await owner.post('/campaign-workflows', { name: 'x', listId: list, sendingDomainId: sendingId, fromLocalPart: 'hello', window: { start: '17:00', end: '09:00', days: [], timeZone: 'UTC' } });
      expect(backwards.status).toBe(400);
      const ok = await owner.post('/campaign-workflows', {
        name: 'Office hours',
        listId: list,
        sendingDomainId: sendingId,
        fromLocalPart: 'hello',
        window: { start: '09:00', end: '17:30', days: [5, 1, 2, 3, 4], timeZone: 'Europe/London' },
      });
      expect(ok.status).toBe(201);
      expect(ok.body.window).toEqual({ start: '09:00', end: '17:30', days: [1, 2, 3, 4, 5], timeZone: 'Europe/London', description: 'Monday to Friday, 09:00 to 17:30 (Europe/London)' });
      expect(ok.body).toMatchObject({ status: 'draft', allowReentry: false, trackOpens: false, trackClicks: false, audience: null, fromAddress: 'hello@news.example.org', timeZone: 'Europe/London', maxVisits: 1 });
      const cleared = await owner.patch(`/campaign-workflows/${ok.body.id}`, { window: null });
      expect(cleared.body.window).toBeNull();
    });

    it('creates workflows from templates with fresh step ids and no problems but the sender', async () => {
      const list = await newList('Template list');
      const templates = (await owner.get('/campaign-workflows/templates')).body as Array<{ key: string; steps: Step[] }>;
      expect(templates.map((x) => x.key)).toEqual(['blank', 'welcome', 'reengage', 'birthday', 'onboarding', 'tag_followup']);
      for (const key of ['welcome', 'reengage', 'birthday', 'onboarding', 'tag_followup']) {
        const res = await owner.post('/campaign-workflows', { name: key, listId: list, sendingDomainId: sendingId, fromLocalPart: 'hello', template: key });
        expect(res.status).toBe(201);
        expect(res.body.problems, key).toEqual([]);
        const original = templates.find((x) => x.key === key)?.steps.map((s) => s.id) ?? [];
        expect(res.body.steps.some((s: Step) => original.includes(s.id))).toBe(false);
      }
    });
  });

  describe('who starts on joining a list', () => {
    it('starts people who become subscribed by hand, through the API or by confirming the form; imports only when asked', async () => {
      const list = await newList('Welcome list');
      await addSubscriber(list, 'before@example.com');
      const plain = await linear(list, { name: 'Welcome' }, [{ subject: 'Welcome A', delayAmount: 1, delayUnit: 'hours' }]);
      const withImports = await linear(list, { name: 'Welcome with imports' }, [{ subject: 'Welcome B', delayAmount: 1, delayUnit: 'hours' }], { type: 'list_join', includeImports: true });
      await tick(plain.id);
      expect(await people(plain.id)).toEqual([]);
      await activate(plain.id);
      await activate(withImports.id);

      await addSubscriber(list, 'hand@example.com');
      const token = (await owner.post('/api-tokens', { name: 'shop script', currentPassword: OWNER.password }, { allowSecrets: true })).body.token as string;
      const script = t.client();
      script.bearer = token;
      expect((await script.post(`/campaign-lists/${list}/subscribers`, { email: 'api@example.com', consentNote: 'Signed up in the app', consentConfirmed: true })).status).toBe(201);
      await importRows(list, ['imported@example.com']);
      await tick(plain.id);
      await tick(withImports.id);
      expect(await people(plain.id)).toEqual(['api@example.com', 'hand@example.com']);
      expect(await people(withImports.id)).toEqual(['api@example.com', 'hand@example.com', 'imported@example.com']);

      const form = (await owner.get(`/campaign-lists/${list}/form`)).body;
      await fetch(form.action.replace('https://mail.example.org', t.baseUrl), {
        method: 'POST',
        body: 'email=pending%40example.com',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '198.51.100.2' },
      });
      await signUpAndConfirm(list, 'form@example.com');
      await tick(plain.id);
      expect(await people(plain.id)).toEqual(['api@example.com', 'form@example.com', 'hand@example.com']);
      expect((await owner.get(`/campaign-workflows/${plain.id}`)).body).toMatchObject({ audience: 'new', people: { active: 3, finished: 0, stopped: 0 } });
      expect(mails('Welcome A')).toHaveLength(0);
    });

    it('also starts everyone already subscribed when asked, counting their wait from that moment', async () => {
      const list = await newList('Backfill list');
      await addSubscriber(list, 'old1@example.com', 'Olga');
      await addSubscriber(list, 'old2@example.com');
      const gone = await addSubscriber(list, 'old3@example.com');
      await owner.patch(`/campaign-subscribers/${gone}`, { status: 'unsubscribed' });
      await importRows(list, ['old-import@example.com']);
      const wf = await linear(list, {}, [{ subject: 'Backfill one', delayAmount: 2, delayUnit: 'hours' }]);
      const on = await activate(wf.id, 'everyone');
      await tick(wf.id, on);
      expect(await people(wf.id)).toEqual(['old1@example.com', 'old2@example.com']);
      expect((await runOf(wf.id, 'old1@example.com')).arrivedAt?.getTime()).toBe(on.getTime());
      await tick(wf.id, new Date(on.getTime() + HOUR));
      expect(mails('Backfill one')).toHaveLength(0);
      await tick(wf.id, new Date(on.getTime() + 2 * HOUR + 1000));
      expect(mails('Backfill one').map((m) => m.to).sort()).toEqual(['old1@example.com', 'old2@example.com']);
      expect(decodeQp(mails('Backfill one', 'old1@example.com')[0]!.data)).toContain('Hi Olga');
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      expect(view.people).toEqual({ active: 0, finished: 2, stopped: 0 });
      expect(view.audience).toBe('everyone');
      expect(view.stats[wf.emails[0]!.id]).toMatchObject({ sent: 2, entered: 2, waiting: 0, opened: null, clicked: null });
    });
  });

  describe('timing', () => {
    it('waits after joining and after the previous email, and sends only inside the window', async () => {
      const list = await newList('Clock list');
      const sub = await addSubscriber(list, 'clock@example.com');
      await t.db.campaignSubscriber.update({ where: { id: sub }, data: { consentAt: new Date('2030-01-07T07:00:00Z') } });
      const wf = await linear(list, { window: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5], timeZone: 'Europe/London' } }, [
        { subject: 'Clock one', delayAmount: 1, delayUnit: 'hours' },
        { subject: 'Clock two', delayAmount: 2, delayUnit: 'days' },
        { subject: 'Clock three', delayAmount: 4, delayUnit: 'days' },
      ]);
      await activate(wf.id, 'everyone');
      const at = (iso: string): Date => new Date(iso);

      await tick(wf.id, at('2030-01-07T07:30:00Z'));
      expect(mails('Clock one')).toHaveLength(0);
      await tick(wf.id, at('2030-01-07T08:30:00Z'));
      expect(mails('Clock one')).toHaveLength(0);
      expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.waitingReason).toMatch(/Outside the sending window \(Monday to Friday, 09:00 to 17:00/);
      await tick(wf.id, at('2030-01-07T09:00:00Z'));
      expect(mails('Clock one')).toHaveLength(1);

      await tick(wf.id, at('2030-01-09T08:59:00Z'));
      expect(mails('Clock two')).toHaveLength(0);
      await tick(wf.id, at('2030-01-09T09:00:00Z'));
      expect(mails('Clock two')).toHaveLength(1);

      // Four days later is a Sunday: it waits for Monday morning.
      await tick(wf.id, at('2030-01-13T09:00:00Z'));
      expect(mails('Clock three')).toHaveLength(0);
      await tick(wf.id, at('2030-01-14T09:00:00Z'));
      expect(mails('Clock three')).toHaveLength(1);

      await tick(wf.id, at('2030-01-20T10:00:00Z'));
      expect(sink.to('clock@example.com')).toHaveLength(3);
      expect((await runOf(wf.id, 'clock@example.com')).status).toBe('finished');
      const list$ = (await owner.get(`/campaign-workflows/${wf.id}/people`)).body;
      expect(list$.items[0]).toMatchObject({ email: 'clock@example.com', status: 'finished', exitReason: 'ended', stepId: null });
    });

    it('keeps the organisation’s quiet hours when it has no sending window of its own', async () => {
      const list = await newList('Quiet list');
      await addSubscriber(list, 'quiet@example.com');
      // Quiet all day but one minute, so a background tick on the real clock cannot send either.
      const quiet = await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: true, quietStart: '08:01', quietEnd: '08:00' });
      expect(quiet.status, JSON.stringify(quiet.body)).toBe(200);
      try {
        const wf = await linear(list, { timeZone: 'Europe/London' }, [{ subject: 'Quiet one' }]);
        await activate(wf.id, 'everyone');
        await tick(wf.id, new Date('2030-01-08T22:00:00Z'));
        expect(mails('Quiet one')).toHaveLength(0);
        expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.waitingReason).toMatch(/^Quiet hours: no campaign or workflow mail between 08:01 and 08:00 \(Europe\/London\)/);
        await tick(wf.id, new Date('2030-01-09T08:00:30Z'));
        expect(mails('Quiet one')).toHaveLength(1);
      } finally {
        await owner.patch('/campaign-settings', { organizationId: orgA, quietHoursEnabled: false });
      }
    });

    it('waits until a weekday and time, and until a date in a field', async () => {
      const list = await newList('Weekday list');
      await addSubscriber(list, 'weekday@example.com', '', { fields: { renewal: '2030-02-20' } });
      await addSubscriber(list, 'nodate@example.com');
      const untilMonday = step('wait', { kind: 'weekday', days: [1], time: '10:00' });
      const before = step('wait', { kind: 'date', field: 'renewal', offsetDays: -3, time: '08:00' });
      const wf = await newWorkflow(list, { timeZone: 'Europe/London' }, chain(untilMonday, tag('monday'), before, tag('renewal-soon')));
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      // As if they had started on Wednesday 6 February 2030.
      const started = new Date('2030-02-06T11:00:00Z');
      await t.db.campaignWorkflowRun.updateMany({ where: { workflowId: wf.id }, data: { arrivedAt: started, dueAt: started } });
      await tick(wf.id, new Date('2030-02-06T12:00:00Z'));
      expect((await runOf(wf.id, 'weekday@example.com')).dueAt?.toISOString()).toBe('2030-02-11T10:00:00.000Z');
      await tick(wf.id, new Date('2030-02-11T10:00:30Z'));
      const sub = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'weekday@example.com' } })).id;
      expect(await tagsOf(sub)).toEqual(['monday']);
      // Three days before 20 February, at 08:00 London time.
      expect((await runOf(wf.id, 'weekday@example.com')).dueAt?.toISOString()).toBe('2030-02-17T08:00:00.000Z');
      // Without a date there is nothing to wait for.
      const nodate = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'nodate@example.com' } })).id;
      expect(await tagsOf(nodate)).toEqual(['monday', 'renewal-soon']);
      await tick(wf.id, new Date('2030-02-17T08:00:01Z'));
      expect(await tagsOf(sub)).toEqual(['monday', 'renewal-soon']);
    });
  });

  describe('leaving', () => {
    it('stops people who unsubscribe, bounce, report spam, are suppressed or removed', async () => {
      const list = await newList('Stop list');
      const ids: Record<string, string> = {};
      for (const who of ['keep', 'unsub', 'bounce', 'spam', 'suppr', 'removed']) ids[who] = await addSubscriber(list, `stop-${who}@example.com`);
      const wf = await linear(list, {}, [{ subject: 'Stops one' }, { subject: 'Stops two', delayAmount: 1, delayUnit: 'days' }]);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await until(() => mails('Stops one').length === 6, 'the first email to go to everyone');
      const msg = (who: string): SunkMessage => mails('Stops one', `stop-${who}@example.com`)[0]!;

      const unsubscribe = /<(https:[^>]+)>/.exec(headerOf(msg('unsub').data, 'List-Unsubscribe')!)![1]!.replace('https://mail.example.org', t.baseUrl);
      expect((await fetch(unsubscribe, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(200);
      expect((await inbound(msg('bounce').from, dsn(msg('bounce').from, 'stop-bounce@example.com', 'failed', '5.1.1', '550 5.1.1 User unknown'))).body.kind).toBe('bounce');
      expect((await inbound('fbl@news.example.org', arf('fbl@news.example.org', 'stop-spam@example.com', headerOf(msg('spam').data, 'X-Rexo-Message')!))).body.kind).toBe('complaint');
      expect((await owner.post('/campaign-suppressions', { organizationId: orgA, email: 'stop-suppr@example.com' })).status).toBe(201);
      expect((await owner.delete(`/campaign-subscribers/${ids.removed}`)).status).toBe(200);
      expect((await inbound(msg('keep').from, dsn(msg('keep').from, 'stop-keep@example.com', 'relayed', '2.0.0', '250 ok'))).body.kind).toBe('delivery');

      await tick(wf.id, new Date(Date.now() + DAY + MINUTE));
      expect(mails('Stops two').map((m) => m.to)).toEqual(['stop-keep@example.com']);
      const status = async (who: string) => {
        const e = await runOf(wf.id, `stop-${who}@example.com`);
        return `${e.status}:${e.stopReason}`;
      };
      expect(await status('keep')).toBe('finished:ended');
      expect(await status('unsub')).toBe('stopped:unsubscribed');
      expect(await status('bounce')).toBe('stopped:bounced');
      expect(await status('spam')).toBe('stopped:complained');
      expect(await status('suppr')).toBe('stopped:suppressed');
      expect(await status('removed')).toBe('stopped:removed');

      const report = (await owner.get(`/campaign-workflows/${wf.id}/report`)).body;
      expect(report.people).toMatchObject({ active: 0, finished: 1, stopped: 5 });
      expect(report.people.exitedBy).toMatchObject({ ended: 1, unsubscribed: 1, bounced: 1, complained: 1, suppressed: 1, removed: 1, turned_off: 0 });
      const first = report.steps.find((s: { stepId: string }) => s.stepId === wf.emails[0]!.id);
      expect(first.email).toMatchObject({ sent: 6, delivered: 1, bounced: 1, complained: 1, unsubscribed: 1, opens: null, clicks: null });
      expect(report.steps.find((s: { stepId: string }) => s.stepId === wf.emails[1]!.id).email.sent).toBe(1);
      const stopped = (await owner.get(`/campaign-workflows/${wf.id}/people?status=stopped&q=stop-un`)).body;
      expect(stopped.items).toHaveLength(1);
      expect(stopped.items[0]).toMatchObject({ email: 'stop-unsub@example.com', exitReason: 'unsubscribed' });
      const path$ = (await owner.get(`/campaign-workflows/${wf.id}/people/${stopped.items[0].id}`)).body;
      expect(path$.activity.at(-1)).toMatchObject({ outcome: 'exit', detail: 'Unsubscribed' });
    });

    it('stops everyone when turned off; turning on again for everyone carries on where they were', async () => {
      const list = await newList('Off list');
      await addSubscriber(list, 'off@example.com');
      const wf = await linear(list, {}, [{ subject: 'Off one' }, { subject: 'Off two', delayAmount: 1, delayUnit: 'hours' }]);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await until(() => mails('Off one').length === 1, 'the first email');
      const off = await owner.post(`/campaign-workflows/${wf.id}/deactivate`);
      expect(off.body.status).toBe('draft');
      expect(await runOf(wf.id, 'off@example.com')).toMatchObject({ status: 'stopped', stopReason: 'turned_off' });
      await tick(wf.id, new Date(Date.now() + 2 * HOUR));
      expect(mails('Off two')).toHaveLength(0);
      const on = await activate(wf.id, 'everyone');
      await tick(wf.id, new Date(on.getTime() + HOUR + MINUTE));
      expect(mails('Off two')).toHaveLength(1);
      expect(mails('Off one')).toHaveLength(1);
    });

    it('lets people leave when they stop matching the segment, and only starts people in it', async () => {
      const list = await newList('Segment exit list');
      const vip = await addSubscriber(list, 'seg-vip@example.com', '', { tags: ['vip'] });
      await addSubscriber(list, 'seg-plain@example.com');
      const segment = await owner.post(`/campaign-lists/${list}/segments`, { name: 'VIPs', match: 'all', conditions: [{ field: 'tag', op: 'has', value: 'VIP' }] });
      expect(segment.status, JSON.stringify(segment.body)).toBe(201);
      const wf = await newWorkflow(list, { segmentId: segment.body.id, exitOnSegmentLeave: true }, chain(wait(2, 'days'), tag('done')));
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      expect(await people(wf.id)).toEqual(['seg-vip@example.com']);
      expect((await owner.post(`/campaign-subscribers/${vip}/tags`, { remove: ['vip'] })).status).toBe(200);
      await tick(wf.id, new Date(Date.now() + 6 * MINUTE));
      expect(await runOf(wf.id, 'seg-vip@example.com')).toMatchObject({ status: 'stopped', stopReason: 'left_segment' });
    });
  });

  describe('limits and safety', () => {
    it('shares the sending domain’s daily limit with campaigns', async () => {
      const day = new Date().toISOString().slice(0, 10);
      const before = (await t.db.campaignDomainDay.findUnique({ where: { sendingDomainId_day_provider: { sendingDomainId: sendingId, day, provider: 'all' } } }))?.sent ?? 0;
      const campaignList = await newList('Shared cap campaign');
      const workflowList = await newList('Shared cap workflow');
      for (const n of [1, 2, 3]) await addSubscriber(campaignList, `capc${n}@example.com`);
      for (const n of [1, 2, 3]) await addSubscriber(workflowList, `capw${n}@example.com`);
      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: before + 4 });

      const campaign = await owner.post('/campaigns', { name: 'Cap', listId: campaignList, sendingDomainId: sendingId, subject: 'Shared cap campaign', fromLocalPart: 'news', html: '<p>Hi</p>' });
      expect((await owner.post(`/campaigns/${campaign.body.id}/schedule`, {})).status).toBe(200);
      await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: campaign.body.id } })).status === 'sent', 'the campaign to finish');

      const wf = await linear(workflowList, {}, [{ subject: 'Shared cap workflow' }]);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await until(async () => (await owner.get(`/campaign-workflows/${wf.id}`)).body.waitingReason.includes('limit'), 'the shared limit');
      expect(mails('Shared cap campaign')).toHaveLength(3);
      expect(mails('Shared cap workflow')).toHaveLength(1);
      const row = await t.db.campaignDomainDay.findUniqueOrThrow({ where: { sendingDomainId_day_provider: { sendingDomainId: sendingId, day, provider: 'all' } } });
      expect(row.sent).toBe(before + 4);
      expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.waitingReason).toMatch(/campaigns and workflows share it/);

      await owner.patch(`/sending-domains/${sendingId}`, { dailyCap: 5000 });
      await tick(wf.id);
      await until(() => mails('Shared cap workflow').length === 3, 'the rest after the limit was raised');
    });

    it('skips an email when the person got other marketing mail lately, only when the workflow asks', async () => {
      const list = await newList('Frequency workflow');
      for (const n of [1, 2, 3]) await addSubscriber(list, `freq${n}@example.com`);
      // freq1 got a campaign an hour ago, freq2 an email of another workflow; freq3 nothing lately.
      const campaign = await owner.post('/campaigns', { name: 'Recent', listId: list, sendingDomainId: sendingId, subject: 'Recent campaign', fromLocalPart: 'news', html: '<p>Hi</p>' });
      expect(campaign.status).toBe(201);
      const anHourAgo = new Date(Date.now() - HOUR);
      await t.db.campaignMessage.create({ data: { campaignId: campaign.body.id, organizationId: orgA, email: 'freq1@example.com', provider: 'other', status: 'sent', sentAt: anHourAgo } });
      const other = await newWorkflow(list, { name: 'Other workflow' }, [email('Other workflow email')]);
      const otherStep = other.steps[0]!.id;
      const otherRun = await t.db.campaignWorkflowRun.create({ data: { workflowId: other.id, organizationId: orgA, email: 'freq2@example.com', status: 'finished' } });
      await t.db.campaignWorkflowMessage.create({ data: { workflowId: other.id, stepId: otherStep, runId: otherRun.id, organizationId: orgA, email: 'freq2@example.com', status: 'sent', sentAt: anHourAgo } });

      expect((await owner.post('/campaign-workflows', { name: 'Bad', listId: list, frequencyCapHours: -1 })).status).toBe(400);

      // With the limit on: freq1 and freq2 are skipped and move on; freq3 gets both emails, as the workflow's own emails do not count.
      const capped = await linear(list, { frequencyCapHours: 24 }, [{ subject: 'Freq one' }, { subject: 'Freq two', delayAmount: 1, delayUnit: 'minutes' }]);
      expect((await owner.get(`/campaign-workflows/${capped.id}`)).body.frequencyCapHours).toBe(24);
      const on = await activate(capped.id, 'everyone');
      await tick(capped.id, on);
      await tick(capped.id, on);
      expect(mails('Freq one').map((m) => m.to)).toEqual(['freq3@example.com']);
      const first = await t.db.campaignWorkflowMessage.findMany({ where: { workflowId: capped.id, stepId: capped.emails[0]!.id }, orderBy: { email: 'asc' } });
      expect(first.map((m) => [m.email, m.status])).toEqual([
        ['freq1@example.com', 'skipped'],
        ['freq2@example.com', 'skipped'],
        ['freq3@example.com', 'sent'],
      ]);
      expect(first[0]!.detail).toMatch(/frequency limit: the address got a campaign or another workflow's email in the last 24 hours/);
      const later = new Date(on.getTime() + 2 * MINUTE);
      await tick(capped.id, later);
      await tick(capped.id, later);
      expect(mails('Freq two').map((m) => m.to)).toEqual(['freq3@example.com']);
      expect(await t.db.campaignWorkflowMessage.count({ where: { workflowId: capped.id, stepId: capped.emails[1]!.id, status: 'skipped' } })).toBe(2);

      // Off by default: welcome mail arrives whatever else people got.
      const open = await linear(list, {}, [{ subject: 'Freq welcome' }]);
      expect((await owner.get(`/campaign-workflows/${open.id}`)).body.frequencyCapHours).toBe(0);
      await tick(open.id, await activate(open.id, 'everyone'));
      await until(() => mails('Freq welcome').length === 3, 'the welcome email to everyone');
    });

    it('sends each email once, even when ticks overlap or a send was cut off by a restart', async () => {
      const list = await newList('Once list');
      for (const n of [1, 2, 3]) await addSubscriber(list, `once${n}@example.com`);
      const wf = await linear(list, {}, [
        { subject: 'Once one', delayAmount: 1, delayUnit: 'hours' },
        { subject: 'Once two', delayAmount: 1, delayUnit: 'hours' },
      ]);
      const on = await activate(wf.id, 'everyone');
      await tick(wf.id, on);
      const t1 = new Date(on.getTime() + HOUR + MINUTE);

      sink.tempfail = true;
      await tick(wf.id, t1);
      sink.tempfail = false;
      expect(await t.db.campaignWorkflowMessage.count({ where: { workflowId: wf.id, status: 'queued' } })).toBe(3);
      const lost = await t.db.campaignWorkflowMessage.findFirstOrThrow({ where: { workflowId: wf.id, email: 'once1@example.com' } });
      await t.db.campaignWorkflowMessage.update({ where: { id: lost.id }, data: { status: 'sending', claimedAt: t1 } });

      // After the restart: the unknown one is marked failed, never sent again; overlapping ticks change nothing.
      const t2 = new Date(t1.getTime() + 11 * MINUTE);
      expect(await engine.recoverStuck(t2)).toBe(1);
      await Promise.all([engine.tick(wf.id, t2), engine.tick(wf.id, t2), engine.tick(wf.id, t2)]);
      await tick(wf.id, t2);
      expect(mails('Once one').map((m) => m.to).sort()).toEqual(['once2@example.com', 'once3@example.com']);
      expect((await t.db.campaignWorkflowMessage.findUniqueOrThrow({ where: { id: lost.id } })).detail).toMatch(/not known whether this message left/);

      await tick(wf.id, new Date(t2.getTime() + HOUR + MINUTE));
      await tick(wf.id, new Date(t2.getTime() + HOUR + 2 * MINUTE));
      expect(mails('Once two').map((m) => m.to).sort()).toEqual(['once1@example.com', 'once2@example.com', 'once3@example.com']);
      expect(await t.db.campaignWorkflowMessage.count({ where: { workflowId: wf.id } })).toBe(6);
      // One visit per person per step, however many ticks ran.
      const visits = await t.db.campaignWorkflowVisit.groupBy({ by: ['runId', 'stepId'], where: { workflowId: wf.id }, _count: { _all: true } });
      expect(visits.every((v) => v._count._all === 1)).toBe(true);
      const report = (await owner.get(`/campaign-workflows/${wf.id}/report`)).body;
      const sent = wf.emails.map((e) => report.steps.find((s: { stepId: string }) => s.stepId === e.id).email);
      expect(sent.map((s: { sent: number; failed: number }) => [s.sent, s.failed])).toEqual([
        [2, 1],
        [3, 0],
      ]);
    });

    it('pauses itself when its recent sends bounce too much, and says why', async () => {
      const list = await newList('Bouncy workflow list');
      await importRows(list, Array.from({ length: 60 }, (_v, i) => `wfb${i}@example.com`));
      const wf = await linear(list, {}, [{ subject: 'Bouncy one' }], { type: 'list_join', includeImports: true });
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await until(() => mails('Bouncy one').length === 60, 'the email to go to all 60');
      const sent = mails('Bouncy one');
      for (const m of sent.slice(0, 3)) await inbound(m.from, dsn(m.from, m.to, 'failed', '5.1.1', '550 5.1.1 User unknown'));
      expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.status).toBe('active');
      await inbound(sent[3]!.from, dsn(sent[3]!.from, sent[3]!.to, 'failed', '5.1.1', '550 5.1.1 User unknown'));
      const paused = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      expect(paused.status).toBe('paused');
      expect(paused.pausedReason).toMatch(/^Paused automatically: 4 of the 60 messages sent in the last 30 days bounced/);
      expect(await t.db.event.count({ where: { type: 'campaign_workflow.paused' } })).toBe(1);
      expect((await owner.post(`/campaign-workflows/${wf.id}/resume`)).body.status).toBe('active');
    });

    it('limits visits to the same step (the loop guard) and lets people through again when allowed', async () => {
      const list = await newList('Loop list');
      await addSubscriber(list, 'loop@example.com');
      const first = tag('looped');
      const back = step('goto', { stepId: first.id });
      const once = await newWorkflow(list, { name: 'Loop once' }, chain(first, back));
      await activate(once.id, 'everyone');
      await tick(once.id);
      expect(await runOf(once.id, 'loop@example.com')).toMatchObject({ status: 'stopped', stopReason: 'loop_limit' });

      const again = tag('looped-thrice');
      const back2 = step('goto', { stepId: again.id });
      const thrice = await newWorkflow(list, { name: 'Loop three times', maxVisits: 3 }, chain(again, back2));
      await activate(thrice.id, 'everyone');
      await tick(thrice.id);
      const runRow = await runOf(thrice.id, 'loop@example.com');
      expect(runRow).toMatchObject({ status: 'stopped', stopReason: 'loop_limit' });
      expect(await t.db.campaignWorkflowVisit.count({ where: { runId: runRow.id, stepId: again.id } })).toBe(3);
    });
  });

  describe('coming back', () => {
    it('does not start again for someone who rejoins, unless the workflow allows it', async () => {
      const list = await newList('Rejoin list');
      const once = await linear(list, { name: 'Once only' }, [{ subject: 'Rejoin once' }]);
      const again = await linear(list, { name: 'Again', allowReentry: true }, [{ subject: 'Rejoin again' }]);
      await activate(once.id);
      await activate(again.id);
      const sub = await addSubscriber(list, 'back@example.com');
      await tick(once.id);
      await tick(again.id);
      await until(() => mails('Rejoin once').length === 1 && mails('Rejoin again').length === 1, 'the first messages');
      expect((await owner.patch(`/campaign-subscribers/${sub}`, { status: 'unsubscribed' })).status).toBe(200);

      await signUpAndConfirm(list, 'back@example.com');
      await tick(once.id);
      await tick(again.id);
      await until(() => mails('Rejoin again').length === 2, 'the second start');
      await tick(again.id);
      expect(mails('Rejoin once')).toHaveLength(1);
      expect(await runOf(once.id, 'back@example.com')).toMatchObject({ status: 'finished', round: 1 });
      expect(await runOf(again.id, 'back@example.com')).toMatchObject({ status: 'finished', round: 2 });
    });
  });

  describe('editing while on', () => {
    it('applies changes to emails not sent yet and moves people on when their step is deleted', async () => {
      const list = await newList('Edit list');
      await addSubscriber(list, 'edit@example.com');
      const w1 = wait(1, 'hours');
      const e1 = email('Edit one');
      const w2 = wait(1, 'days');
      const e2 = email('Edit two');
      const w3 = wait(1, 'days');
      const e3 = email('Edit three');
      const steps = chain(w1, e1, w2, e2, w3, e3);
      const wf = await newWorkflow(list, {}, steps);
      const on = await activate(wf.id, 'everyone');
      await tick(wf.id, on);
      const sentAt = new Date(on.getTime() + HOUR + MINUTE);
      await tick(wf.id, sentAt);
      expect(mails('Edit one')).toHaveLength(1);
      expect((await runOf(wf.id, 'edit@example.com')).stepId).toBe(w2.id);

      // While on, a save with problems is refused.
      const empty = { ...e3, config: { ...e3.config, subject: ' ' } };
      const refused = await save(wf.id, [w1, e1, w2, e2, w3, empty], undefined, 422);
      expect(refused.body.error.code).toBe('workflow_has_problems');
      // Without the wait and the second email; the third is improved.
      const better = { ...e3, config: { ...e3.config, subject: 'Edit three, improved' } };
      await save(wf.id, [w1, { ...e1, next: { next: w3.id } }, w3, better]);
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      expect(view.steps.map((s: Step) => s.id)).toEqual(expect.arrayContaining([w1.id, e1.id, w3.id, e3.id]));
      expect(view.steps).toHaveLength(4);

      // The wait still counts from when the first email went.
      await tick(wf.id, new Date(sentAt.getTime() + DAY + MINUTE));
      expect(mails('Edit two')).toHaveLength(0);
      expect(mails('Edit three, improved')).toHaveLength(1);
      const run$ = await runOf(wf.id, 'edit@example.com');
      const detail = (await owner.get(`/campaign-workflows/${wf.id}/people/${run$.id}`)).body;
      // (The test clock runs ahead of the real one, so the order by time is not checked here.)
      expect(detail.activity.map((v: { stepLabel: string }) => v.stepLabel).sort()).toEqual(['Edit one', 'Edit three, improved', 'Wait 1 day', 'Wait 1 day (step deleted)', 'Wait 1 hour']);
      expect(detail.activity.find((v: { stepId: string }) => v.stepId === w2.id)).toMatchObject({ outcome: 'edited', detail: 'Moved on: the step was changed' });

      const other = await newList('Other list');
      expect((await owner.patch(`/campaign-workflows/${wf.id}`, { listId: other })).body.error.code).toBe('workflow_list_locked');
    });
  });

  describe('previews, tests and tracking', () => {
    it('previews an email with the first subscriber’s data and sends tests marked [Test]', async () => {
      const list = await newList('Preview list');
      await addSubscriber(list, 'first@example.com', 'Fiona');
      await addSubscriber(list, 'second@example.com', 'Sam');
      const e = email('Hello {{ first_name | there }}', '<html><body><p>Hi {{ name }} from {{ company | us }} {{ mystery }}</p></body></html>');
      e.config.preheader = 'A quick hello';
      const wf = await newWorkflow(list, {}, [e]);
      const preview = await owner.post(`/campaign-workflows/${wf.id}/steps/${e.id}/preview`, {});
      expect(preview.status).toBe(200);
      expect(preview.body.subject).toBe('Hello Fiona');
      expect(preview.body.html).toContain('Hi Fiona from us');
      expect(preview.body.html).toContain('A quick hello');
      expect(preview.body.html).toContain('Unsubscribe');
      expect(preview.body.unknownTags).toEqual(['company', 'mystery']);

      expect((await owner.post(`/campaign-workflows/${wf.id}/steps/${e.id}/test`, { to: ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com'] })).status).toBe(400);
      const test = await owner.post(`/campaign-workflows/${wf.id}/steps/${e.id}/test`, { to: ['tester@example.com'] });
      expect(test.body).toEqual({ sent: ['tester@example.com'], failed: [] });
      const mail = sink.to('tester@example.com')[0]!;
      expect(headerOf(mail.data, 'Subject')).toBe('[Test] Hello there');
      expect(mail.from).toBe('bounces+system@news.example.org');
    });

    it('renders email made with the designer on save, ignoring HTML sent with it', async () => {
      const list = await newList('Designer list');
      await addSubscriber(list, 'designed@example.com');
      const e = email('Designed');
      e.config.html = '<p>sent by the browser</p>';
      e.config.design = { version: 1, blocks: [{ id: 'b1', type: 'text', html: '<p>Made in the designer</p>' }] };
      const wf = await newWorkflow(list, {}, [e]);
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      const stored = view.steps[0].config;
      expect(stored.design).toMatchObject({ version: 1 });
      expect(stored.html).toContain('Made in the designer');
      expect(stored.html).not.toContain('sent by the browser');
    });

    it('counts clicks and estimated opens per email when turned on, and waits for a click with yes and no paths', async () => {
      const list = await newList('Tracking list');
      await addSubscriber(list, 'clicker@example.com');
      await addSubscriber(list, 'idle@example.com');
      const e = email('Tracked one', '<html><body><p>See <a href="https://example.com/guide">the guide</a> and <a href="https://example.com/pricing">prices</a>.</p></body></html>');
      const waitClick = step('wait', { kind: 'activity', activity: 'click', stepId: e.id, maxDays: 2 });
      const yes = tag('clicked');
      const no = tag('did-not-click');
      waitClick.next = { yes: yes.id, no: no.id };
      e.next = { next: waitClick.id };
      yes.next = { next: null };
      // Then a branch on which link: the pricing link.
      const branch = step('branch', { match: 'all', conditions: [{ field: 'activity', op: 'clicked', stepId: e.id, value: 'pricing' }] });
      no.next = { next: null };
      yes.next = { next: branch.id };
      const pricing = tag('saw-prices');
      branch.next = { yes: pricing.id, no: null };
      pricing.next = { next: null };
      const wf = await newWorkflow(list, { trackClicks: true, trackOpens: true }, [e, waitClick, yes, no, branch, pricing]);
      expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.problems).toEqual([]);
      const start = await activate(wf.id, 'everyone');
      await tick(wf.id, start);
      await until(() => mails('Tracked one').length === 2, 'the tracked emails');
      const message = mails('Tracked one', 'clicker@example.com')[0]!;
      const body = decodeQp(message.data);
      expect(body).not.toContain('href="https://example.com/guide"');
      const res = await fetch(`${t.baseUrl}/api/v1/public/campaigns/${clickPath(message, 1)}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://example.com/pricing');
      const pixel = /\/api\/v1\/public\/campaigns\/(o\/[0-9a-f]+\.gif)/.exec(body)![1]!;
      expect((await fetch(`${t.baseUrl}/api/v1/public/campaigns/${pixel}`)).status).toBe(200);
      // The click wakes the person up: they take the yes path right away.
      await tick(wf.id);
      const clicker = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'clicker@example.com' } })).id;
      expect(await tagsOf(clicker)).toEqual(['clicked', 'saw-prices']);
      const idle = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'idle@example.com' } })).id;
      expect(await tagsOf(idle)).toEqual([]);
      await tick(wf.id, new Date(Date.now() + 2 * DAY + MINUTE));
      expect(await tagsOf(idle)).toEqual(['did-not-click']);

      const report = (await owner.get(`/campaign-workflows/${wf.id}/report`)).body;
      const tracked = report.steps.find((s: { stepId: string }) => s.stepId === e.id);
      expect(tracked.email.clicks).toEqual({ unique: 1, total: 1, links: [{ url: 'https://example.com/pricing', clicks: 1 }, { url: 'https://example.com/guide', clicks: 0 }] });
      expect(tracked.email.opens).toEqual({ unique: 1, total: 1, estimate: true });
      expect(report.steps.find((s: { stepId: string }) => s.stepId === waitClick.id).paths).toEqual({ yes: 1, no: 1 });
      const view = (await owner.get(`/campaign-workflows/${wf.id}`)).body;
      expect(view.stats[e.id]).toMatchObject({ sent: 2, opened: 1, clicked: 1 });
      expect(headerOf(message.data, 'Feedback-ID')).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}:workflows:rexo$/);
      expect(headerOf(message.data, 'List-Unsubscribe-Post')).toBe('List-Unsubscribe=One-Click');
      expect(message.from).toMatch(/^bounces\+[0-9a-f]{44}@news\.example\.org$/);
    });
  });

  describe('triggers', () => {
    it('starts when someone gets a tag, through the API, the subscriber form or an import', async () => {
      const list = await newList('Tag trigger list');
      const sub = await addSubscriber(list, 'tagged@example.com');
      await addSubscriber(list, 'untagged@example.com');
      const wf = await newWorkflow(list, {}, [tag('welcomed-customer')], { type: 'tag_added', tag: 'Customer' });
      await activate(wf.id);
      expect((await owner.post(`/campaign-subscribers/${sub}/tags`, { add: ['customer'] })).body.tags).toEqual(['customer']);
      await addSubscriber(list, 'born-tagged@example.com', '', { tags: ['Customer', 'shop'] });
      await importRows(list, [{ email: 'imported-tagged@example.com', tags: ['customer'] }]);
      await tick(wf.id);
      expect(await people(wf.id)).toEqual(['born-tagged@example.com', 'imported-tagged@example.com', 'tagged@example.com']);
      expect(await tagsOf(sub)).toEqual(['customer', 'welcomed-customer']);
      const tags = (await owner.get('/campaign-tags')).body as Array<{ name: string; subscribers: number }>;
      expect(tags.find((x) => x.name === 'customer')?.subscribers).toBe(3);
    });

    it('starts when a field changes, or becomes a chosen value', async () => {
      const list = await newList('Field trigger list');
      const a = await addSubscriber(list, 'plan-a@example.com', '', { fields: { plan: 'free' } });
      const b = await addSubscriber(list, 'plan-b@example.com', '', { fields: { plan: 'free' } });
      const pro = await newWorkflow(list, { name: 'Became pro' }, [tag('pro-welcome')], { type: 'field_changed', field: 'plan', value: 'Pro' });
      const any = await newWorkflow(list, { name: 'Any change' }, [tag('plan-changed')], { type: 'field_changed', field: 'plan' });
      await activate(pro.id);
      await activate(any.id);
      await owner.patch(`/campaign-subscribers/${a}`, { fields: { plan: 'pro' } });
      await owner.patch(`/campaign-subscribers/${b}`, { fields: { plan: 'basic' } });
      await tick(pro.id);
      await tick(any.id);
      expect(await people(pro.id)).toEqual(['plan-a@example.com']);
      expect(await people(any.id)).toEqual(['plan-a@example.com', 'plan-b@example.com']);
    });

    it('starts when someone clicks a link in a chosen campaign, or opens it', async () => {
      const list = await newList('Campaign trigger list');
      await addSubscriber(list, 'reader@example.com');
      await addSubscriber(list, 'skimmer@example.com');
      const campaign = await owner.post('/campaigns', {
        name: 'Launch',
        listId: list,
        sendingDomainId: sendingId,
        subject: 'Launch news',
        fromLocalPart: 'news',
        html: '<html><body><p><a href="https://example.com/pricing">Prices</a></p></body></html>',
        trackClicks: true,
        trackOpens: true,
      });
      expect(campaign.status, JSON.stringify(campaign.body)).toBe(201);
      const clicked = await newWorkflow(list, { name: 'Clicked pricing' }, [tag('clicked-launch')], { type: 'link_clicked', campaignId: campaign.body.id, url: 'pricing' });
      const opened = await newWorkflow(list, { name: 'Opened launch' }, [tag('opened-launch')], { type: 'campaign_opened', campaignId: null });
      expect((await owner.get(`/campaign-workflows/${clicked.id}`)).body.triggerLabel).toBe('Clicks a link in Launch');
      await activate(clicked.id);
      await activate(opened.id);
      expect((await owner.post(`/campaigns/${campaign.body.id}/schedule`, {})).status).toBe(200);
      await until(() => mails('Launch news').length === 2, 'the campaign');
      const reader = mails('Launch news', 'reader@example.com')[0]!;
      expect((await fetch(`${t.baseUrl}/api/v1/public/campaigns/${clickPath(reader)}`, { redirect: 'manual' })).status).toBe(302);
      const skimmer = decodeQp(mails('Launch news', 'skimmer@example.com')[0]!.data);
      const pixel = /\/api\/v1\/public\/campaigns\/(o\/[0-9a-f]+\.gif)/.exec(skimmer)![1]!;
      await fetch(`${t.baseUrl}/api/v1/public/campaigns/${pixel}`);
      await tick(clicked.id);
      await tick(opened.id);
      expect(await people(clicked.id)).toEqual(['reader@example.com']);
      expect(await people(opened.id)).toEqual(['skimmer@example.com']);
    });

    it('starts on a date in a field: every year at the chosen local time, and days before', async () => {
      const list = await newList('Birthday list');
      await addSubscriber(list, 'bday-full@example.com', '', { fields: { birthday: '1990-03-14' } });
      await addSubscriber(list, 'bday-short@example.com', '', { fields: { birthday: '03-15' } });
      await addSubscriber(list, 'bday-leap@example.com', '', { fields: { birthday: '2000-02-29' } });
      await addSubscriber(list, 'bday-none@example.com', '', { fields: { birthday: 'soon' } });
      const wf = await newWorkflow(list, { timeZone: 'Europe/London' }, [tag('birthday-greeted')], { type: 'date', dateField: 'birthday', offsetDays: 0, repeat: 'yearly', time: '09:00' });
      const early = await newWorkflow(list, { name: 'Three days before', timeZone: 'Europe/London' }, [tag('birthday-soon')], { type: 'date', dateField: 'birthday', offsetDays: -3, repeat: 'yearly', time: '09:00' });
      await activate(wf.id);
      await activate(early.id);
      await tick(wf.id, new Date('2030-03-14T08:30:00Z'));
      expect(await people(wf.id)).toEqual([]);
      await tick(wf.id, new Date('2030-03-14T09:05:00Z'));
      expect(await people(wf.id)).toEqual(['bday-full@example.com']);
      await tick(wf.id, new Date('2030-03-14T15:00:00Z'));
      expect((await runOf(wf.id, 'bday-full@example.com')).round).toBe(1);
      await tick(wf.id, new Date('2030-03-15T09:05:00Z'));
      expect(await people(wf.id)).toEqual(['bday-full@example.com', 'bday-short@example.com']);
      // 2031 is not a leap year: 29 February birthdays are on the 28th.
      await tick(wf.id, new Date('2031-02-28T09:05:00Z'));
      expect(await people(wf.id)).toContain('bday-leap@example.com');
      await tick(wf.id, new Date('2031-03-14T09:05:00Z'));
      expect((await runOf(wf.id, 'bday-full@example.com')).round).toBe(2);
      await tick(early.id, new Date('2030-03-11T09:05:00Z'));
      expect(await people(early.id)).toEqual(['bday-full@example.com']);
    });

    it('starts on an event posted with an API token, with its properties in conditions and merge fields', async () => {
      const list = await newList('Event list');
      await addSubscriber(list, 'pro@example.com', 'Pat');
      await addSubscriber(list, 'free@example.com', 'Fran');
      const branch = step('branch', { match: 'all', conditions: [{ field: 'event', op: 'is', key: 'plan', value: 'pro' }] });
      const proMail = email('Welcome to {{ event.plan }}', '<p>Hi {{ name }}, enjoy {{ event.plan }} ({{ event.seats | 1 }} seats).</p>');
      const freeMail = email('Welcome aboard');
      branch.next = { yes: proMail.id, no: freeMail.id };
      proMail.next = { next: null };
      freeMail.next = { next: null };
      const wf = await newWorkflow(list, {}, [branch, proMail, freeMail], { type: 'event', eventName: 'signed_up' });
      await activate(wf.id);
      const token = (await owner.post('/api-tokens', { name: 'app events', currentPassword: OWNER.password }, { allowSecrets: true })).body.token as string;
      const app = t.client();
      app.bearer = token;
      expect((await app.post('/campaign-events', { email: 'pro@example.com', name: 'signed_up', properties: { plan: 'pro', seats: 5 } })).body).toEqual({ accepted: true, subscribers: 1 });
      expect((await app.post('/campaign-events', { email: 'FREE@example.com', name: 'signed_up', properties: { plan: 'free' } })).status).toBe(202);
      expect((await app.post('/campaign-events', { email: 'free@example.com', name: 'bad name!' })).status).toBe(400);
      expect((await app.post('/campaign-events', { email: 'free@example.com', name: 'other_event' })).status).toBe(202);
      await tick(wf.id);
      await until(() => mails('Welcome to pro').length === 1 && mails('Welcome aboard').length === 1, 'the event emails');
      expect(decodeQp(mails('Welcome to pro')[0]!.data)).toContain('enjoy pro (5 seats)');
      const run$ = await runOf(wf.id, 'pro@example.com');
      const detail = (await owner.get(`/campaign-workflows/${wf.id}/people/${run$.id}`)).body;
      expect(detail.context).toEqual({ event: { name: 'signed_up', properties: { plan: 'pro', seats: 5 } } });
    });

    it('starts people added by hand, one by one or a whole segment', async () => {
      const list = await newList('Manual list');
      const one = await addSubscriber(list, 'manual-one@example.com');
      await addSubscriber(list, 'manual-two@example.com', '', { tags: ['inactive'] });
      await addSubscriber(list, 'manual-three@example.com', '', { tags: ['inactive'] });
      const wf = await newWorkflow(list, {}, [tag('reached')], { type: 'manual' });
      expect((await owner.post(`/campaign-workflows/${wf.id}/people`, { subscriberIds: [one] })).body.error.code).toBe('workflow_not_active');
      await activate(wf.id);
      expect((await owner.post(`/campaign-workflows/${wf.id}/people`, { subscriberIds: [one] })).body).toEqual({ added: 1, skipped: 0 });
      const segment = await owner.post(`/campaign-lists/${list}/segments`, { name: 'Inactive', match: 'all', conditions: [{ field: 'tag', op: 'has', value: 'inactive' }] });
      expect((await owner.post(`/campaign-lists/${list}/segments/count`, { match: 'all', conditions: [{ field: 'tag', op: 'has_not', value: 'inactive' }] })).body.count).toBe(1);
      expect((await owner.post(`/campaign-workflows/${wf.id}/people`, { segmentId: segment.body.id, subscriberIds: [one] })).body).toEqual({ added: 2, skipped: 1 });
      await tick(wf.id);
      expect(await people(wf.id)).toEqual(['manual-one@example.com', 'manual-three@example.com', 'manual-two@example.com']);
      expect((await owner.get(`/campaign-workflows/${wf.id}`)).body.people).toEqual({ active: 0, finished: 3, stopped: 0 });
    });
  });

  describe('steps', () => {
    it('splits people at random by percentage', async () => {
      const list = await newList('Split list');
      await importRows(list, Array.from({ length: 120 }, (_v, i) => `split${i}@example.com`));
      const split = step('split', { paths: [{ label: 'Short', percent: 50 }, { label: 'Long', percent: 50 }] });
      const a = tag('path-a');
      const b = tag('path-b');
      split.next = { a: a.id, b: b.id };
      a.next = { next: null };
      b.next = { next: null };
      const wf = await newWorkflow(list, {}, [split, a, b], { type: 'list_join', includeImports: true });
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await tick(wf.id);
      const counts = await t.db.campaignWorkflowVisit.groupBy({ by: ['stepId'], where: { workflowId: wf.id, stepId: { in: [a.id, b.id] } }, _count: { _all: true } });
      const of = (id: string) => counts.find((c) => c.stepId === id)?._count._all ?? 0;
      expect(of(a.id) + of(b.id)).toBe(120);
      expect(of(a.id)).toBeGreaterThan(35);
      expect(of(b.id)).toBeGreaterThan(35);
    });

    it('adds to and unsubscribes from other lists within the consent rules, updates fields and ends', async () => {
      const list = await newList('Action list');
      const extra = await newList('Partner offers');
      const trial = await newList('Trial tips');
      await addSubscriber(list, 'act-new@example.com', 'Nia');
      await addSubscriber(list, 'act-left@example.com', 'Leo');
      const left = await addSubscriber(extra, 'act-left@example.com');
      // Unsubscribed from that list only (as a workflow would do), so the address is not suppressed.
      await t.db.campaignSubscriber.update({ where: { id: left }, data: { status: 'unsubscribed', unsubscribedAt: new Date() } });
      await addSubscriber(trial, 'act-new@example.com');
      const leads = await newList('Leads');
      await addSubscriber(leads, 'act-new@example.com');
      const nia$ = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'act-new@example.com' } })).id;
      await owner.post(`/campaign-subscribers/${nia$}/tags`, { add: ['lead'] });
      const steps = chain(
        step('list', { action: 'add', listId: extra }),
        step('list', { action: 'unsubscribe', listId: trial }),
        step('list', { action: 'remove', listId: leads }),
        tag('lead', 'remove'),
        step('field', { key: 'stage', value: 'customer-{{ first_name }}' }),
        step('end', {}),
      );
      const wf = await newWorkflow(list, { name: 'Becomes customer' }, steps);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      const added = await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: extra, email: 'act-new@example.com' } });
      expect(added).toMatchObject({ status: 'subscribed', consentSource: 'workflow', consentBy: 'Workflow: Becomes customer' });
      expect(added.consentNote).toMatch(/^Added by the workflow "Becomes customer" while subscribed to "Action list"/);
      // Someone who left the other list is never put back.
      expect((await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: extra, email: 'act-left@example.com' } })).status).toBe('unsubscribed');
      // Unsubscribing from a list is for that list only: no suppression for the organisation.
      expect((await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: trial, email: 'act-new@example.com' } })).status).toBe('unsubscribed');
      expect(await t.db.campaignSuppression.count({ where: { email: 'act-new@example.com' } })).toBe(0);
      expect((await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'act-new@example.com' } })).fields).toEqual({ stage: 'customer-Nia' });
      const nia = await runOf(wf.id, 'act-new@example.com');
      expect(nia).toMatchObject({ status: 'finished', stopReason: 'ended' });
      const log = (await owner.get(`/campaign-workflows/${wf.id}/people/${nia.id}`)).body.activity.map((v: { detail: string }) => v.detail);
      expect(log).toEqual(['Added to "Partner offers"', 'Unsubscribed from "Trial tips"', 'Removed from "Leads"', 'Tag lead removed', 'stage set to customer-Nia', 'Ended']);
      expect(await t.db.campaignSubscriber.count({ where: { listId: leads } })).toBe(0);
      expect(await tagsOf(nia$)).toEqual([]);
      const leo = await runOf(wf.id, 'act-left@example.com');
      expect((await owner.get(`/campaign-workflows/${wf.id}/people/${leo.id}`)).body.activity[0].detail).toBe('Not added to "Partner offers": they left that list before (unsubscribed)');
      // A list action that points at the workflow's own list is a problem.
      const own = await save(wf.id, [step('list', { action: 'add', listId: list })], undefined, 422);
      expect(own.body.error.message).toMatch(/already on its list/);
    });

    it('moves people out early when they meet a goal', async () => {
      const list = await newList('Goal list');
      const buyer = await addSubscriber(list, 'goal-buyer@example.com');
      await addSubscriber(list, 'goal-browser@example.com');
      const goal = step('goal', { match: 'all', conditions: [{ field: 'tag', op: 'has', value: 'customer' }], ifNotMet: 'continue' });
      const steps = chain(email('Goal one'), wait(3, 'days'), email('Goal two'), goal);
      const wf = await newWorkflow(list, {}, steps);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      await until(() => mails('Goal one').length === 2, 'the first emails');
      await owner.post(`/campaign-subscribers/${buyer}/tags`, { add: ['customer'] });
      await tick(wf.id, new Date(Date.now() + 6 * MINUTE));
      expect(await runOf(wf.id, 'goal-buyer@example.com')).toMatchObject({ status: 'finished', stopReason: 'goal' });
      await tick(wf.id, new Date(Date.now() + 3 * DAY + 10 * MINUTE));
      expect(mails('Goal two').map((m) => m.to)).toEqual(['goal-browser@example.com']);
      expect(await runOf(wf.id, 'goal-browser@example.com')).toMatchObject({ status: 'finished', stopReason: 'ended' });
      const report = (await owner.get(`/campaign-workflows/${wf.id}/report`)).body;
      expect(report.people.exitedBy).toMatchObject({ goal: 1, ended: 1 });
    });

    it('starts or moves people to another workflow, as subscribers of that workflow’s list', async () => {
      const list = await newList('Chain list');
      await addSubscriber(list, 'chain@example.com');
      const target = await newWorkflow(list, { name: 'Target' }, [tag('in-target')], { type: 'manual' });
      const side = await newWorkflow(list, { name: 'Side' }, [tag('in-side')], { type: 'manual' });
      await activate(target.id);
      await activate(side.id);
      const mover = await newWorkflow(list, { name: 'Mover' }, chain(tag('in-mover'), step('workflow', { workflowId: side.id, mode: 'start' }), step('workflow', { workflowId: target.id, mode: 'move' })));
      await activate(mover.id, 'everyone');
      await tick(mover.id);
      expect(await runOf(mover.id, 'chain@example.com')).toMatchObject({ status: 'finished', stopReason: 'moved' });
      await tick(target.id);
      await tick(side.id);
      expect(await runOf(target.id, 'chain@example.com')).toMatchObject({ status: 'finished', context: { hops: 1 } });
      expect(await runOf(side.id, 'chain@example.com')).toMatchObject({ status: 'finished' });
      const sub = (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId: list, email: 'chain@example.com' } })).id;
      expect(await tagsOf(sub)).toEqual(['in-mover', 'in-side', 'in-target']);
    });

    it('notifies a team member at an address on the organisation’s own domains, through the normal mail path', async () => {
      const list = await newList('Notify list');
      await addSubscriber(list, 'lead@example.com', 'Lee', { fields: { company: 'Acme' } });
      const wf = await newWorkflow(list, {}, [step('notify', { to: 'Sales@Example.org', subject: 'New lead: {{ email }}', message: 'Call {{ name }} at {{ company }}.' })]);
      await activate(wf.id, 'everyone');
      await tick(wf.id);
      // The tick wakes the outbox; running it here too changes nothing (one claim per notification).
      await until(async () => (await outbox.run()) >= 0 && sink.to('sales@example.org').length > 0, 'the notification');
      await outbox.run();
      expect(sink.to('sales@example.org')).toHaveLength(1);
      const note = sink.to('sales@example.org')[0]!;
      expect(headerOf(note.data, 'Subject')).toBe('New lead: lead@example.com');
      expect(note.from).toBe('');
      expect(decodeQp(note.data)).toContain('Call Lee at Acme.');
      const run$ = await runOf(wf.id, 'lead@example.com');
      expect((await owner.get(`/campaign-workflows/${wf.id}/people/${run$.id}`)).body.activity[0].detail).toBe('Notification sent to sales@example.org');
      const elsewhere = await newWorkflow(list, { name: 'Elsewhere' }, [step('notify', { to: 'boss@other.example.net', subject: 'Hi', message: '' })]);
      expect((await owner.get(`/campaign-workflows/${elsewhere.id}`)).body.problems).toEqual([
        { stepId: expect.any(String), message: 'Notifications only go to addresses on this organisation’s own domains.' },
      ]);
    });
  });

  describe('webhooks', () => {
    it('signs webhooks, retries failures, and keeps private addresses out unless an administrator allows them', async () => {
      const list = await newList('Webhook list');
      await addSubscriber(list, 'hooked@example.com', 'Hal', { tags: ['vip'] });
      const blocked = await newWorkflow(list, { name: 'Blocked hook' }, [step('webhook', { url: receiver.url(), allowInternal: false })]);
      await activate(blocked.id, 'everyone');
      await tick(blocked.id);
      const actionOf = (workflowId: string) => t.db.campaignWorkflowAction.findFirstOrThrow({ where: { workflowId } });
      await until(async () => (await outbox.run()) >= 0 && (await actionOf(blocked.id)).status === 'failed', 'the blocked webhook');
      expect(receiver.received).toHaveLength(0);
      const failed = await actionOf(blocked.id);
      expect(failed).toMatchObject({ status: 'failed', attempts: 1 });
      expect(failed.error).toMatch(/private or local network/);

      // The organisation setting and the step both have to allow it.
      const settings = await owner.request('PUT', '/campaign-workflow-settings', { body: { organizationId: orgA, allowInternalWebhooks: true } });
      expect(settings.body).toMatchObject({ allowInternalWebhooks: true });
      const secret = (await owner.post('/campaign-workflow-settings/secret', { organizationId: orgA }, { allowSecrets: true })).body.secret as string;
      expect((await owner.get(`/campaign-workflow-settings?organizationId=${orgA}`)).body.secretLast4).toBe(secret.slice(-4));
      const hook = step('webhook', { url: receiver.url('/crm'), allowInternal: true });
      const allowed = await newWorkflow(list, { name: 'Allowed hook' }, [hook]);
      await activate(allowed.id, 'everyone');
      receiver.answers = [500];
      await tick(allowed.id);
      await until(async () => (await outbox.run()) >= 0 && (await actionOf(allowed.id)).attempts === 1, 'the first try');
      expect(receiver.received).toHaveLength(1);
      const retry = await actionOf(allowed.id);
      expect(retry).toMatchObject({ status: 'queued', statusCode: 500 });
      // The second try waits a minute.
      expect(retry.nextAttemptAt.getTime() - (retry.claimedAt ?? retry.createdAt).getTime()).toBeLessThanOrEqual(61_000);
      await outbox.run(new Date(retry.nextAttemptAt.getTime() - 5_000));
      expect(receiver.received).toHaveLength(1);
      await outbox.run(new Date(retry.nextAttemptAt.getTime() + 1_000));
      expect(receiver.received).toHaveLength(2);
      const action = await actionOf(allowed.id);
      expect(action).toMatchObject({ status: 'delivered', attempts: 2, statusCode: 200 });

      const got = receiver.received[1]!;
      const timestamp = String(got.headers['x-rexo-timestamp']);
      expect(got.headers['x-rexo-signature']).toBe(`sha256=${createHmac('sha256', secret).update(`${timestamp}.${got.body}`).digest('hex')}`);
      expect(got.headers['x-rexo-delivery']).toBe(action.id);
      const payload = JSON.parse(got.body);
      expect(payload).toMatchObject({ type: 'workflow.webhook', workflow: { id: allowed.id, name: 'Allowed hook' }, person: { email: 'hooked@example.com', name: 'Hal', tags: ['vip'] } });
      const run$ = await runOf(allowed.id, 'hooked@example.com');
      expect((await owner.get(`/campaign-workflows/${allowed.id}/people/${run$.id}`)).body.activity[0].detail).toBe('Webhook delivered (200)');
    });

    it('gives up after the last retry', async () => {
      const list = await newList('Failing hook list');
      await addSubscriber(list, 'fails@example.com');
      const wf = await newWorkflow(list, { name: 'Failing hook' }, [step('webhook', { url: receiver.url('/down'), allowInternal: true })]);
      await activate(wf.id, 'everyone');
      receiver.answers = [503, 503, 503, 503, 503, 503];
      await tick(wf.id);
      const actionOf = () => t.db.campaignWorkflowAction.findFirstOrThrow({ where: { workflowId: wf.id } });
      await until(async () => (await outbox.run()) >= 0 && (await actionOf()).attempts >= 1, 'the first try');
      for (let i = 0; i < 10 && (await actionOf()).status === 'queued'; i += 1) {
        await outbox.run(new Date((await actionOf()).nextAttemptAt.getTime() + 1_000));
      }
      const action = await actionOf();
      expect(action).toMatchObject({ status: 'failed', attempts: 6, statusCode: 503 });
      expect(action.error).toMatch(/tried 6 times/);
      expect(receiver.received).toHaveLength(6);
    });
  });

  describe('tenancy and roles', () => {
    it('keeps workflows inside their organisation and away from domain administrators', async () => {
      const list = await newList('Tenancy list');
      const e = email('Tenancy one');
      const wf = await newWorkflow(list, {}, [e]);
      const orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
      expect((await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
      const adminB = t.client();
      expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);
      for (const [method, route] of [
        ['GET', `/campaign-workflows/${wf.id}`],
        ['PATCH', `/campaign-workflows/${wf.id}`],
        ['PUT', `/campaign-workflows/${wf.id}/graph`],
        ['DELETE', `/campaign-workflows/${wf.id}`],
        ['POST', `/campaign-workflows/${wf.id}/activate`],
        ['GET', `/campaign-workflows/${wf.id}/report`],
        ['GET', `/campaign-workflows/${wf.id}/people`],
        ['POST', `/campaign-workflows/${wf.id}/people`],
        ['POST', `/campaign-workflows/${wf.id}/duplicate`],
        ['POST', `/campaign-workflows/${wf.id}/steps/${e.id}/test`],
      ] as const) {
        const body = method === 'PUT' ? { version: 1, trigger: { type: 'manual' }, rootId: null, steps: [] } : route.endsWith('/test') ? { to: ['x@example.com'] } : route.endsWith('/people') && method === 'POST' ? { subscriberIds: [randomUUID()] } : {};
        const res = await adminB.request(method, route, method === 'GET' || method === 'DELETE' ? {} : { body });
        expect(res.status, `${method} ${route}`).toBe(404);
      }
      expect((await adminB.get('/campaign-workflows')).body.total).toBe(0);
      expect((await adminB.post('/campaign-workflows', { name: 'x', listId: list })).status).toBe(400);
      expect((await adminB.get('/campaign-tags')).body).toEqual([]);

      const domain = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'example.org');
      await owner.post('/admins', { email: 'da@example.org', name: 'Domain admin', password: 'domain-admin-pass-1', roles: [{ role: 'domain_admin', domainId: domain.id }] });
      const domainAdmin = t.client();
      await domainAdmin.login('da@example.org', 'domain-admin-pass-1');
      expect((await domainAdmin.get('/campaign-workflows')).status).toBe(403);

      const del = await owner.delete(`/campaign-lists/${list}`);
      expect(del.status).toBe(409);
      expect(del.body.error.message).toMatch(/Workflows use this list/);
      expect((await owner.delete(`/campaign-workflows/${wf.id}`)).status).toBe(200);
      expect((await owner.delete(`/campaign-lists/${list}`)).status).toBe(200);
    });

    it('lets campaign managers build workflows, but not reach internal addresses or change the organisation setting', async () => {
      const res = await owner.post('/campaign-access', { organizationId: orgA, signIn: 'separate', email: 'cm@agency.example', name: 'Cam Manager', password: 'cam-password-12' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const cm = t.client();
      expect((await cm.login('cm@agency.example', 'cam-password-12')).status).toBe(200);
      const list = await newList('Manager list');
      const created = await cm.post('/campaign-workflows', { name: 'Manager workflow', listId: list, sendingDomainId: sendingId, fromLocalPart: 'hello', template: 'welcome' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const hook = step('webhook', { url: receiver.url('/internal'), allowInternal: true });
      const refused = await cm.request('PUT', `/campaign-workflows/${created.body.id}/graph`, { body: { version: created.body.version, trigger: { type: 'list_join' }, rootId: hook.id, steps: [hook] } });
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('internal_webhook_admin_only');
      const publicHook = { ...hook, config: { url: 'https://hooks.example.net/in', allowInternal: false } };
      expect((await cm.request('PUT', `/campaign-workflows/${created.body.id}/graph`, { body: { version: created.body.version, trigger: { type: 'list_join' }, rootId: hook.id, steps: [publicHook] } })).status).toBe(200);
      // An administrator allows it; the manager may keep the step but not point it elsewhere.
      const view = (await owner.get(`/campaign-workflows/${created.body.id}`)).body;
      await owner.request('PUT', `/campaign-workflows/${created.body.id}/graph`, { body: { version: view.version, trigger: view.trigger, rootId: hook.id, steps: [hook] } });
      const after = (await cm.get(`/campaign-workflows/${created.body.id}`)).body;
      expect((await cm.request('PUT', `/campaign-workflows/${created.body.id}/graph`, { body: { version: after.version, trigger: after.trigger, rootId: hook.id, steps: [{ ...hook, name: 'CRM' }] } })).status).toBe(200);
      const moved = { ...hook, config: { url: receiver.url('/elsewhere'), allowInternal: true } };
      expect((await cm.request('PUT', `/campaign-workflows/${created.body.id}/graph`, { body: { version: after.version + 1, trigger: after.trigger, rootId: hook.id, steps: [moved] } })).status).toBe(403);
      expect((await cm.request('PUT', '/campaign-workflow-settings', { body: { organizationId: orgA, allowInternalWebhooks: false } })).status).toBe(403);
      expect((await cm.post('/campaign-workflow-settings/secret', { organizationId: orgA })).status).toBe(403);
      expect((await cm.get(`/campaign-workflow-settings?organizationId=${orgA}`)).status).toBe(200);
      // Campaign-only accounts cannot have API tokens, so events come from administrators' scripts.
      expect((await cm.post('/campaign-events', { organizationId: orgA, email: 'x@example.com', name: 'ping' })).status).toBe(202);
    });
  });
});

describe('moving sequences into workflows (migration 20261218700100)', () => {
  it('turns each sequence into a linear workflow with the same ids, people, messages and links', async () => {
    const { inject } = await import('vitest');
    const services = inject('services');
    const API_ROOT = path.resolve(__dirname, '../..');
    const dbName = `rexo_m_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const psql = (sql: string, db = 'postgres') =>
      run(path.join(services.pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(services.pgPort), '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-qAtc', sql]);
    await psql(`CREATE DATABASE ${dbName} OWNER rexo_app`);
    const databaseUrl = `postgresql://rexo_app:app-test@127.0.0.1:${services.pgPort}/${dbName}`;
    // The database as it was before: every migration up to the sequences and the designer.
    const dir = await mkdtemp(path.join(tmpdir(), 'rexo-migrate-'));
    const prismaDir = path.join(dir, 'prisma');
    await run('cp', ['-R', path.join(API_ROOT, 'prisma'), prismaDir]);
    // The workflow migration and any after it wait until the old data is in place.
    const held = (await readdir(path.join(prismaDir, 'migrations'))).filter((name) => /^\d{14}_/.test(name) && name >= '20261218700100').sort();
    await mkdir(path.join(dir, 'held'));
    for (const name of held) await run('mv', [path.join(prismaDir, 'migrations', name), path.join(dir, 'held', name)]);
    const prismaBin = path.join(API_ROOT, 'node_modules', '.bin', 'prisma');
    const env = { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' };
    await run(prismaBin, ['migrate', 'deploy', '--schema', path.join(prismaDir, 'schema.prisma')], { cwd: dir, env });

    const ids = { org: randomUUID(), list: randomUUID(), sd: randomUUID(), seq: randomUUID(), s1: randomUUID(), s2: randomUUID(), s3: randomUUID(), sub: randomUUID(), sub2: randomUUID(), e1: randomUUID(), e2: randomUUID(), m1: randomUUID(), m2: randomUUID() };
    const db = (sql: string) => psql(sql, dbName);
    const domain = randomUUID();
    await db(`INSERT INTO organizations (id, name, slug) VALUES ('${ids.org}', 'Org', 'org-${ids.org.slice(0, 8)}')`);
    await db(`INSERT INTO domains (id, organization_id, name, verification_token) VALUES ('${domain}', '${ids.org}', 'm${ids.org.slice(0, 6)}.example', 'tok')`);
    await db(`INSERT INTO campaign_sending_domains (id, organization_id, parent_domain_id, name) VALUES ('${ids.sd}', '${ids.org}', '${domain}', 'news.m${ids.org.slice(0, 6)}.example')`);
    await db(`INSERT INTO campaign_lists (id, organization_id, name, form_key) VALUES ('${ids.list}', '${ids.org}', 'List', '${ids.list.replace(/-/g, '')}')`);
    await db(`INSERT INTO campaign_subscribers (id, organization_id, list_id, email, consent_source, consent_at) VALUES
      ('${ids.sub}', '${ids.org}', '${ids.list}', 'waiting@example.com', 'manual', now()),
      ('${ids.sub2}', '${ids.org}', '${ids.list}', 'sending@example.com', 'manual', now())`);
    await db(`INSERT INTO campaign_sequences (id, organization_id, list_id, sending_domain_id, name, from_local_part, status, include_imports, allow_restart, track_clicks, activated_at)
      VALUES ('${ids.seq}', '${ids.org}', '${ids.list}', '${ids.sd}', 'Old welcome', 'hello', 'active', true, true, true, now() - interval '2 days')`);
    await db(`INSERT INTO campaign_sequence_steps (id, sequence_id, position, subject, html, delay_minutes, delay_unit) VALUES
      ('${ids.s1}', '${ids.seq}', 1, 'First', '<p>1 <a href="https://example.com/a">a</a></p>', 0, 'minutes'),
      ('${ids.s2}', '${ids.seq}', 2, 'Second', '<p>2</p>', 2880, 'days'),
      ('${ids.s3}', '${ids.seq}', 3, 'Third', '<p>3</p>', 90, 'hours')`);
    await db(`INSERT INTO campaign_sequence_links (step_id, idx, url, clicks) VALUES ('${ids.s1}', 0, 'https://example.com/a', 4)`);
    await db(`INSERT INTO campaign_sequence_enrollments (id, sequence_id, organization_id, subscriber_id, email, status, next_step_id, anchor_at) VALUES
      ('${ids.e1}', '${ids.seq}', '${ids.org}', '${ids.sub}', 'waiting@example.com', 'active', '${ids.s2}', now() - interval '1 day'),
      ('${ids.e2}', '${ids.seq}', '${ids.org}', '${ids.sub2}', 'sending@example.com', 'active', '${ids.s3}', NULL)`);
    await db(`INSERT INTO campaign_sequence_messages (id, sequence_id, step_id, enrollment_id, organization_id, subscriber_id, email, status, sent_at, click_count, clicked_at) VALUES
      ('${ids.m1}', '${ids.seq}', '${ids.s1}', '${ids.e1}', '${ids.org}', '${ids.sub}', 'waiting@example.com', 'sent', now() - interval '1 day', 2, now()),
      ('${ids.m2}', '${ids.seq}', '${ids.s2}', '${ids.e2}', '${ids.org}', '${ids.sub2}', 'sending@example.com', 'queued', NULL, 0, NULL)`);

    // Now the workflow migration itself.
    for (const name of held) await run('mv', [path.join(dir, 'held', name), path.join(prismaDir, 'migrations', name)]);
    await run(prismaBin, ['migrate', 'deploy', '--schema', path.join(prismaDir, 'schema.prisma')], { cwd: dir, env });

    const { PrismaClient } = await import('@prisma/client');
    const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      const wf = await client.campaignWorkflow.findUniqueOrThrow({ where: { id: ids.seq } });
      expect(wf).toMatchObject({ name: 'Old welcome', status: 'active', triggerType: 'list_join', trigger: { type: 'list_join', includeImports: true }, allowReentry: true, trackClicks: true, sendingDomainId: ids.sd });
      const steps = await client.campaignWorkflowStep.findMany({ where: { workflowId: ids.seq } });
      const byId = new Map(steps.map((s) => [s.id, s]));
      // First (no delay) -> wait 2 days -> Second -> wait 90 minutes -> Third.
      expect(wf.rootStepId).toBe(ids.s1);
      const first = byId.get(ids.s1)!;
      expect(first).toMatchObject({ type: 'email', config: { subject: 'First', html: '<p>1 <a href="https://example.com/a">a</a></p>' } });
      const w2 = byId.get((first.next as { next: string }).next)!;
      expect(w2).toMatchObject({ type: 'wait', config: { kind: 'duration', amount: 2, unit: 'days' }, next: { next: ids.s2 } });
      const w3 = byId.get((byId.get(ids.s2)!.next as { next: string }).next)!;
      expect(w3).toMatchObject({ type: 'wait', config: { kind: 'duration', amount: 90, unit: 'minutes' }, next: { next: ids.s3 } });
      expect(byId.get(ids.s3)!.next).toEqual({ next: null });
      expect(steps).toHaveLength(5);
      const { readGraph } = await import('../../src/campaigns/lib/workflow-graph');
      const { stepOf } = await import('../../src/campaigns/workflows.engine');
      expect(readGraph(wf.rootStepId, steps.map(stepOf)).ok).toBe(true);

      // Waiting for the second message: at its wait, from the same moment.
      const waiting = await client.campaignWorkflowRun.findUniqueOrThrow({ where: { id: ids.e1 } });
      expect(waiting).toMatchObject({ status: 'active', stepId: w2.id, visit: 1 });
      expect(waiting.arrivedAt?.getTime()).toBe(waiting.dueAt?.getTime());
      // A message still on its way: at that email step until it is settled.
      const sending = await client.campaignWorkflowRun.findUniqueOrThrow({ where: { id: ids.e2 } });
      expect(sending).toMatchObject({ status: 'active', stepId: ids.s2, dueAt: null });
      const messages = await client.campaignWorkflowMessage.findMany({ where: { workflowId: ids.seq }, orderBy: { status: 'asc' } });
      expect(messages.map((m) => [m.id, m.runId, m.status, m.sendingDomainId])).toEqual([
        [ids.m2, ids.e2, 'queued', ids.sd],
        [ids.m1, ids.e1, 'sent', ids.sd],
      ]);
      expect(await client.campaignWorkflowLink.findMany()).toEqual([{ stepId: ids.s1, idx: 0, url: 'https://example.com/a', clicks: 4 }]);
      const visits = await client.campaignWorkflowVisit.findMany({ where: { workflowId: ids.seq } });
      expect(visits.map((v) => `${v.runId === ids.e1 ? 'waiting' : 'sending'}:${byId.get(v.stepId)?.type}:${v.outcome}`).sort()).toEqual([
        'sending:email:',
        'waiting:email:next',
        'waiting:wait:',
      ]);
      expect(await client.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name LIKE 'campaign_sequence%'`).toEqual([{ n: 0 }]);
    } finally {
      await client.$disconnect();
      await rm(dir, { recursive: true, force: true });
      await psql(`DROP DATABASE ${dbName} WITH (FORCE)`).catch(() => undefined);
    }
  });
});
