import { execFileSync } from 'node:child_process';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CampaignEngine } from '../../src/campaigns/engine.service';
import { ProviderEventsService } from '../../src/campaigns/providers/provider-events.service';
import { type Client, PUBLIC_IP, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';
import { headerOf, SmtpSink } from './smtp-sink';

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The relay part of deployment/postfix/mailops-agent.py: GET/PUT /relay and POST /relay/test. */
class FakeRelayAgent {
  server: Server;
  url = '';
  relays: Array<Record<string, unknown>> = [];
  puts = 0;
  hash: string | null = null;
  failRelay = false;
  testResult: { ok: boolean; stage: string; message: string } = { ok: true, stage: 'done', message: 'The relay accepted the test message for x.' };
  lastTest: Record<string, unknown> | null = null;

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
    if (req.url === '/relay' && req.method === 'GET') return json(200, { hash: this.hash });
    if (req.url === '/relay' && req.method === 'PUT') {
      if (this.failRelay) return json(502, { error: { code: 'postfix_command_failed', message: 'reload failed' } });
      this.relays = ((await this.body(req)) as { relays: Array<Record<string, unknown>> }).relays;
      this.puts += 1;
      this.hash = `hash-${this.puts}`;
      return json(200, { ok: true, hash: this.hash });
    }
    if (req.url === '/relay/test' && req.method === 'POST') {
      this.lastTest = (await this.body(req)) as Record<string, unknown>;
      return json(200, this.testResult);
    }
    return json(404, { error: { code: 'not_found' } });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const MG_PASSWORD = 'mailgun-smtp-password-7781';
const MG_SIGNING = 'mailgun-signing-key-55aa66bb';

describe('campaigns: send through an outside provider', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let agent: FakeRelayAgent;
  let engine: CampaignEngine;
  let owner: Client;
  let adminB: Client;
  let manager: Client;
  let orgA: string;
  let orgB: string;
  let sendingId: string;
  let otherSendingId: string;
  let listId: string;
  let token: string;

  async function setupSending(organizationId: string, domainName: string, sub: string): Promise<string> {
    const domain = (await owner.post('/domains', { organizationId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const created = await owner.post('/sending-domains', { parentDomainId: domain.id, name: sub });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const full = `${sub}.${domainName}`;
    t.dns.mxRecords.set(full, [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set(full, ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
    t.dns.txtRecords.set(`_dmarc.${domainName}`, ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    const checked = await owner.post(`/sending-domains/${created.body.id}/check`);
    expect(checked.body.status, JSON.stringify(checked.body.dnsRecords)).toBe('verified');
    return created.body.id;
  }

  /** Posts raw bytes to an events URL, as a provider would. */
  async function postEvents(path: string, body: string | Buffer, headers: Record<string, string> = {}, ip = '198.51.100.7'): Promise<{ status: number; body: any }> {
    const res = await fetch(`${t.baseUrl}/api/v1/public/campaigns/provider-events/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...headers },
      body,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  function mailgunBody(eventData: Record<string, unknown>, key = MG_SIGNING): string {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const tok = `${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    return JSON.stringify({ signature: { timestamp, token: tok, signature: createHmac('sha256', key).update(timestamp + tok).digest('hex') }, 'event-data': eventData });
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    agent = new FakeRelayAgent();
    await agent.start();
    t = await startApp({ REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0', REXO_MAILOPS_AGENT_URL: agent.url });
    engine = t.app.get(CampaignEngine);
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    expect((await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
    adminB = t.client();
    expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);
    const access = await owner.post('/campaign-access', { organizationId: orgA, signIn: 'separate', email: 'carl@agency.example', name: 'Carl', password: 'carl-campaign-pass-1' });
    expect(access.status, JSON.stringify(access.body)).toBe(201);
    manager = t.client();
    expect((await manager.login('carl@agency.example', 'carl-campaign-pass-1')).status).toBe(200);
    sendingId = await setupSending(orgA, 'example.org', 'news');
    otherSendingId = await setupSending(orgA, 'example.net', 'mail');
    const list = await owner.post('/campaign-lists', { name: 'Newsletter', sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street, Example Town' });
    listId = list.body.id;
    for (const email of ['ana@example.com', 'ben@example.com']) {
      expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email, consentNote: 'Signed up at the shop', consentConfirmed: true })).status).toBe(201);
    }
  });
  afterAll(async () => {
    await t.close();
    await sink.stop();
    await agent.stop();
  });

  it('lists the providers with their presets', async () => {
    const res = await manager.get('/campaign-sending-providers');
    expect(res.status).toBe(200);
    expect(res.body.items.map((p: { kind: string }) => p.kind)).toEqual(['ses', 'mailgun', 'sendgrid', 'brevo', 'mailjet', 'sparkpost', 'postmark', 'elasticemail', 'smtp2go', 'mailersend', 'smtp']);
    expect(res.body.items[1]).toMatchObject({ label: 'Mailgun', webhookAuth: 'mailgun', spfInclude: 'mailgun.org' });
  });

  it('starts with this server sending', async () => {
    const res = await owner.get(`/sending-domains/${sendingId}/send-through`);
    expect(res.body).toEqual({ sendingDomainId: sendingId, name: 'news.example.org', provider: null });
    expect((await owner.get(`/sending-domains/${sendingId}`)).body.sendThrough).toBeNull();
  });

  it('refuses unsafe or incomplete settings', async () => {
    const put = (body: Record<string, unknown>) => owner.request('PUT', `/sending-domains/${sendingId}/send-through`, { body });
    expect((await put({ kind: 'mailgun', region: 'eu', username: 'postmaster@news.example.org' })).body.error.fields.password).toMatch(/password/i);
    expect((await put({ kind: 'mailgun', region: 'eu', port: 25, username: 'u', password: 'p' })).body.error.fields.port).toMatch(/587/);
    expect((await put({ kind: 'mailgun', region: 'mars', username: 'u', password: 'p' })).body.error.fields.region).toBeDefined();
    expect((await put({ kind: 'carrier-pigeon', username: 'u', password: 'p' })).status).toBe(400);
    t.dns.aRecords.set('smtp.internal.example.org', ['10.0.0.5']);
    expect((await put({ kind: 'smtp', host: 'smtp.internal.example.org', port: 587, username: 'u', password: 'p' })).body.error.fields.host).toMatch(/private/);
    expect((await put({ kind: 'mailgun', username: 'u', password: 'p', signingKey: 'x'.repeat(10), publicKey: 'abc' })).status).toBe(400);
  });

  it('saves Mailgun, seals the secrets, never returns them and writes the relay route', async () => {
    const res = await owner.request('PUT', `/sending-domains/${sendingId}/send-through`, {
      body: { kind: 'mailgun', region: 'eu', port: 587, username: 'postmaster@news.example.org', password: MG_PASSWORD, signingKey: MG_SIGNING },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MG_PASSWORD);
    expect(text).not.toContain(MG_SIGNING);
    expect(res.body.provider).toMatchObject({
      kind: 'mailgun',
      label: 'Mailgun',
      host: 'smtp.eu.mailgun.org',
      port: 587,
      tlsMode: 'starttls',
      passwordSet: true,
      passwordHint: '7781',
      routing: { applied: true, message: null },
      webhook: { auth: 'mailgun', signingKeySet: true, signingKeyHint: '66bb', password: null, urlWithPassword: null, eventCount: 0 },
    });
    token = /provider-events\/([0-9a-f]{48})$/.exec(res.body.provider.webhook.url)?.[1] ?? '';
    expect(token).toHaveLength(48);
    const row = await t.db.campaignSendingProvider.findUniqueOrThrow({ where: { sendingDomainId: sendingId } });
    expect(row.passwordEnc).not.toContain(MG_PASSWORD);
    expect(row.signingKeyEnc).not.toContain(MG_SIGNING);
    expect(agent.relays).toContainEqual({ match: 'news.example.org', host: 'smtp.eu.mailgun.org', port: 587, tls: 'starttls', username: 'postmaster@news.example.org', password: MG_PASSWORD });
    const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'campaigns.sending_provider.update' } });
    expect(JSON.stringify(audit)).not.toContain(MG_PASSWORD);
    expect((await owner.get(`/sending-domains/${sendingId}`)).body.sendThrough).toEqual({ kind: 'mailgun', label: 'Mailgun' });
  });

  it('checks DNS for what the provider needs: its SPF include, no PTR', async () => {
    const checked = await owner.post(`/sending-domains/${sendingId}/check`);
    const spf = checked.body.dnsRecords.find((r: { type: string }) => r.type === 'SPF');
    const ptr = checked.body.dnsRecords.find((r: { type: string }) => r.type === 'PTR');
    expect(spf).toMatchObject({ status: 'mismatch', expected: 'v=spf1 mx include:mailgun.org ~all' });
    expect(ptr.status).toBe('ok');
    t.dns.txtRecords.set('news.example.org', ['v=spf1 include:mailgun.org ~all']);
    const again = await owner.post(`/sending-domains/${sendingId}/check`);
    expect(again.body.dnsRecords.find((r: { type: string }) => r.type === 'SPF').status).toBe('ok');
    const hints = (await owner.get(`/sending-domains/${sendingId}/send-through`)).body.provider.dnsHints;
    expect(hints[0]).toMatchObject({ recordType: 'TXT', name: '<selector>._domainkey.news.example.org' });
  });

  it('keeps the domain to its organisation and the events URL to administrators', async () => {
    expect((await adminB.get(`/sending-domains/${sendingId}/send-through`)).status).toBe(404);
    expect((await adminB.request('PUT', `/sending-domains/${sendingId}/send-through`, { body: { kind: 'sendgrid', password: 'x' } })).status).toBe(404);
    const seen = await manager.get(`/sending-domains/${sendingId}/send-through`);
    expect(seen.status).toBe(200);
    expect(seen.body.provider).toMatchObject({ kind: 'mailgun', username: '', passwordHint: null, webhook: { url: null, password: null, signingKeyHint: null } });
    expect((await manager.request('PUT', `/sending-domains/${sendingId}/send-through`, { body: { kind: 'sendgrid', password: 'x' } })).status).toBe(403);
    expect((await manager.post(`/sending-domains/${sendingId}/send-through/test`, { to: 'x@example.com' })).status).toBe(403);
    expect((await manager.post(`/sending-domains/${sendingId}/send-through/webhook`)).status).toBe(403);
  });

  it('sends a test and reports the step that failed', async () => {
    agent.testResult = { ok: false, stage: 'auth', message: 'The relay refused the user name or password (535 Authentication failed).' };
    const res = await owner.post(`/sending-domains/${sendingId}/send-through/test`, { to: 'ops@example.com' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, stage: 'auth', message: 'The provider refused the user name or password (535 Authentication failed).' });
    expect(agent.lastTest).toMatchObject({ host: 'smtp.eu.mailgun.org', port: 587, tls: 'starttls', username: 'postmaster@news.example.org', password: MG_PASSWORD, from: 'postmaster@news.example.org', to: 'ops@example.com' });
    expect((await owner.post(`/sending-domains/${sendingId}/send-through/test`, { to: 'ops@example.com', from: 'x@example.org' })).status).toBe(400);
    const saved = (await owner.get(`/sending-domains/${sendingId}/send-through`)).body.provider.lastTest;
    expect(saved).toMatchObject({ ok: false, stage: 'auth' });
    agent.testResult = { ok: true, stage: 'done', message: 'The relay accepted the test message for ops@example.com.' };
  });

  let campaignId: string;
  it('sends campaign mail with the provider headers, skipping the IP pool', async () => {
    const created = await owner.post('/campaigns', {
      name: 'Provider news',
      listId,
      sendingDomainId: sendingId,
      subject: 'Through Mailgun',
      fromLocalPart: 'news',
      html: '<html><body><p>Hello, see <a href="https://example.com/offer">our offer</a>.</p></body></html>',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    campaignId = created.body.id;
    expect((await owner.post(`/campaigns/${campaignId}/schedule`, {})).status).toBe(200);
    await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status === 'sent', 'the campaign to finish');
    const ana = sink.messages.find((m) => m.to === 'ana@example.com' && /Subject: Through Mailgun/.test(m.data))!;
    const bounceToken = /^bounces\+([0-9a-f]{44})@news\.example\.org$/.exec(ana.from)?.[1];
    expect(bounceToken).toBeDefined();
    expect(JSON.parse(headerOf(ana.data, 'X-Mailgun-Variables') ?? '{}')).toEqual({ rexo: bounceToken });
    expect(headerOf(ana.data, 'X-Mailgun-Track')).toBe('no');
    const messages = await t.db.campaignMessage.findMany({ where: { campaignId } });
    expect(messages.every((m) => m.sendIp === null)).toBe(true);
  });

  it('takes a signed Mailgun hard bounce once, suppresses the address and counts it', async () => {
    const ana = sink.messages.find((m) => m.to === 'ana@example.com' && /Subject: Through Mailgun/.test(m.data))!;
    const bounceToken = /^bounces\+([0-9a-f]{44})@/.exec(ana.from)?.[1];
    const body = mailgunBody({
      id: 'G9Bn5sl1TC6nu79C8C0bwg',
      event: 'failed',
      severity: 'permanent',
      reason: 'bounce',
      recipient: 'ana@example.com',
      'user-variables': { rexo: bounceToken },
      'delivery-status': { code: 550, message: '5.1.1 The email account that you tried to reach does not exist' },
    });
    const first = await postEvents(token, body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ ok: true, accepted: 1, duplicates: 0, unmatched: 0 });
    const message = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId, email: 'ana@example.com' } });
    expect(message).toMatchObject({ delivery: 'bounced', bounceType: 'hard' });
    expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'ana@example.com' } })).toMatchObject({ reason: 'hard_bounce' });
    expect((await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'ana@example.com' } })).status).toBe('bounced');
    // Mailgun retries with a new signature but the same event id: nothing changes.
    const retry = await postEvents(token, body.replace(/"token":"[^"]+"/, '"token":"x"'));
    expect(retry.status).toBe(401);
    const again = await postEvents(token, mailgunBody(JSON.parse(body)['event-data']));
    expect(again.body).toMatchObject({ accepted: 0, duplicates: 1 });
    const day = await t.db.campaignDomainDay.findFirstOrThrow({ where: { sendingDomainId: sendingId, provider: 'all' } });
    expect(day.bounced).toBe(1);
    const shown = (await owner.get(`/sending-domains/${sendingId}/send-through`)).body.provider.webhook;
    expect(shown).toMatchObject({ eventCount: 1, lastEventType: 'hard_bounce' });
    expect(shown.lastEventAt).not.toBeNull();
  });

  it('matches by recipient when the provider echoes nothing, and takes complaints and unsubscribes', async () => {
    const complaint = await postEvents(token, mailgunBody({ id: 'evt-complaint', event: 'complained', recipient: 'ben@example.com' }));
    expect(complaint.body).toMatchObject({ accepted: 1, unmatched: 0 });
    const ben = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId, email: 'ben@example.com' } });
    expect(ben.complainedAt).not.toBeNull();
    expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'ben@example.com' } })).toMatchObject({ reason: 'complaint' });
    // An address with no message here is still kept off this organisation's lists.
    const stranger = await postEvents(token, mailgunBody({ id: 'evt-unsub', event: 'unsubscribed', recipient: 'zed@example.com' }));
    expect(stranger.body).toMatchObject({ accepted: 1, unmatched: 1 });
    expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'zed@example.com' } })).toMatchObject({ reason: 'unsubscribed' });
    expect(await t.db.campaignSuppression.count({ where: { organizationId: orgB } })).toBe(0);
  });

  it('refuses bad signatures and records why, without secrets', async () => {
    const bad = await postEvents(token, mailgunBody({ id: 'evt-x', event: 'delivered', recipient: 'ana@example.com' }, 'wrong-key-0000'));
    expect(bad.status).toBe(401);
    const shown = (await owner.get(`/sending-domains/${sendingId}/send-through`)).body.provider.webhook;
    expect(shown.lastRejectedReason).toMatch(/did not match/);
    expect(shown.lastRejectedReason).not.toContain(MG_SIGNING);
    expect((await postEvents(token, '{not json', {})).status).toBe(400);
  });

  it('answers 404 for unknown events URLs and rate limits guessing', async () => {
    expect((await postEvents('f'.repeat(48), '{}')).status).toBe(404);
    expect((await postEvents('not-a-token', '{}')).status).toBe(404);
    let limited = 0;
    for (let i = 0; i < 35; i += 1) if ((await postEvents('e'.repeat(48), '{}', {}, '198.51.100.99')).status === 429) limited += 1;
    expect(limited).toBeGreaterThan(0);
  });

  it('refuses bodies over the size cap', async () => {
    const res = await postEvents(token, Buffer.alloc(1024 * 1024 + 10, 0x61));
    expect(res.status).toBe(413);
  });

  it('checks basic-auth providers by password or secret header', async () => {
    const res = await owner.request('PUT', `/sending-domains/${otherSendingId}/send-through`, {
      body: { kind: 'postmark', username: 'pm-access-key', password: 'pm-secret-key-9911', messageStream: 'broadcast' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const webhook = res.body.provider.webhook;
    expect(webhook).toMatchObject({ auth: 'basic', username: 'rexo' });
    expect(webhook.password).toMatch(/^[0-9a-f]{36}$/);
    expect(webhook.urlWithPassword).toContain(`https://rexo:${webhook.password}@`);
    expect(res.body.provider.host).toBe('smtp-broadcasts.postmarkapp.com');
    const pmToken = /provider-events\/([0-9a-f]{48})$/.exec(webhook.url)?.[1] ?? '';
    const event = JSON.stringify({ RecordType: 'Bounce', ID: 42, Type: 'HardBounce', Email: 'nobody@example.com', Description: 'Unknown user' });
    expect((await postEvents(pmToken, event)).status).toBe(401);
    expect((await postEvents(pmToken, event, { Authorization: `Basic ${Buffer.from('rexo:wrong').toString('base64')}` })).status).toBe(401);
    const ok = await postEvents(pmToken, event, { Authorization: `Basic ${Buffer.from(`rexo:${webhook.password}`).toString('base64')}` });
    expect(ok.status).toBe(200);
    const header = await postEvents(pmToken, JSON.stringify({ RecordType: 'Bounce', ID: 43, Type: 'HardBounce', Email: 'nobody2@example.com' }), { 'X-Rexo-Webhook-Secret': webhook.password });
    expect(header.body).toMatchObject({ accepted: 1 });
    // A new URL: the old one stops at once.
    const rotated = await owner.post(`/sending-domains/${otherSendingId}/send-through/webhook`);
    expect(rotated.body.provider.webhook.url).not.toBe(webhook.url);
    expect((await postEvents(pmToken, event, { 'X-Rexo-Webhook-Secret': webhook.password })).status).toBe(404);
  });

  it('Amazon SES: confirms the SNS subscription only after checking it, then pins the topic', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rexo-sns-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=sns.amazonaws.com', '-days', '2', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
    const keyPem = readFileSync(path.join(dir, 'k.pem'), 'utf8');
    const certPem = readFileSync(path.join(dir, 'c.pem'), 'utf8');
    rmSync(dir, { recursive: true, force: true });
    const events = t.app.get(ProviderEventsService);
    events.useCertFetcher(async () => certPem);
    const confirmed: string[] = [];
    events.confirmSubscription = async (url) => {
      confirmed.push(url);
    };
    const setup = await setupSending(orgA, 'example.com', 'promo');
    const res = await owner.request('PUT', `/sending-domains/${setup}/send-through`, { body: { kind: 'ses', region: 'eu-west-1', username: 'AKIAEXAMPLE', password: 'ses-smtp-password-1234' } });
    expect(res.body.provider).toMatchObject({ host: 'email-smtp.eu-west-1.amazonaws.com', webhook: { auth: 'sns', topicArn: null } });
    const sesToken = /provider-events\/([0-9a-f]{48})$/.exec(res.body.provider.webhook.url)?.[1] ?? '';
    const certUrl = 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc.pem';
    const signed = (msg: Record<string, string>, key = keyPem): string => {
      const fields = msg.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
      const text = fields.filter((f) => msg[f] !== undefined).map((f) => `${f}\n${msg[f]}\n`).join('');
      return JSON.stringify({ ...msg, SignatureVersion: '2', SigningCertURL: certUrl, Signature: sign('sha256', Buffer.from(text), key).toString('base64') });
    };
    const topic = 'arn:aws:sns:eu-west-1:123456789012:rexo-promo';
    const confirmation = {
      Type: 'SubscriptionConfirmation',
      MessageId: 'c-1',
      Token: 'tok',
      TopicArn: topic,
      Message: 'You have chosen to subscribe',
      SubscribeURL: 'https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=tok',
      Timestamp: new Date().toISOString(),
    };
    // A forged confirmation (wrong key) is refused and nothing is fetched.
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect((await postEvents(sesToken, signed(confirmation, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()), { 'Content-Type': 'text/plain; charset=UTF-8' })).status).toBe(401);
    expect(confirmed).toEqual([]);
    expect((await postEvents(sesToken, signed({ ...confirmation, SubscribeURL: 'https://evil.test/confirm' }), { 'Content-Type': 'text/plain' })).status).toBe(401);
    const ok = await postEvents(sesToken, signed(confirmation), { 'Content-Type': 'text/plain; charset=UTF-8' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(confirmed).toEqual([confirmation.SubscribeURL]);
    expect((await owner.get(`/sending-domains/${setup}/send-through`)).body.provider.webhook.topicArn).toBe(topic);
    const bounce = {
      notificationType: 'Bounce',
      mail: { source: 'bounces+system@promo.example.com', messageId: 'ses-9' },
      bounce: { bounceType: 'Permanent', bounceSubType: 'General', feedbackId: 'fb-9', bouncedRecipients: [{ emailAddress: 'gone@example.com', status: '5.1.1' }] },
    };
    const note = { Type: 'Notification', MessageId: 'n-1', TopicArn: topic, Message: JSON.stringify(bounce), Timestamp: new Date().toISOString() };
    const taken = await postEvents(sesToken, signed(note), { 'Content-Type': 'text/plain' });
    expect(taken.body).toMatchObject({ accepted: 1 });
    expect(await t.db.campaignSuppression.findFirst({ where: { organizationId: orgA, email: 'gone@example.com' } })).toMatchObject({ reason: 'hard_bounce' });
    expect((await postEvents(sesToken, signed({ ...note, MessageId: 'n-2', TopicArn: 'arn:aws:sns:eu-west-1:999999999999:other' }), { 'Content-Type': 'text/plain' })).status).toBe(401);
  });

  it('holds campaign mail while the route is not in place, then sends', async () => {
    agent.failRelay = true;
    const changed = await owner.request('PUT', `/sending-domains/${sendingId}/send-through`, { body: { kind: 'mailgun', password: 'a-new-mailgun-password-0001' } });
    expect(changed.status).toBe(200);
    expect(changed.body.provider.routing.applied).toBe(false);
    expect((await owner.post(`/campaign-lists/${listId}/subscribers`, { email: 'cleo@example.com', consentNote: 'Signed up', consentConfirmed: true })).status).toBe(201);
    const created = await owner.post('/campaigns', { name: 'Held', listId, sendingDomainId: sendingId, subject: 'Held until routed', fromLocalPart: 'news', html: '<p>Hi</p>' });
    const id = created.body.id;
    await t.db.campaign.update({ where: { id }, data: { status: 'sending', startedAt: new Date() } });
    await t.db.campaignMessage.create({ data: { campaignId: id, organizationId: orgA, email: 'cleo@example.com', provider: 'other', subscriberId: (await t.db.campaignSubscriber.findFirstOrThrow({ where: { listId, email: 'cleo@example.com' } })).id } });
    await engine.tick(id);
    expect(sink.messages.filter((m) => /Subject: Held until routed/.test(m.data))).toHaveLength(0);
    expect((await t.db.campaign.findUniqueOrThrow({ where: { id } })).waitingReason).toMatch(/Waiting for the mail server to start sending news\.example\.org through Mailgun/);
    agent.failRelay = false;
    await engine.tick(id);
    expect(sink.messages.filter((m) => /Subject: Held until routed/.test(m.data))).toHaveLength(1);
  });

  it('goes back to this server and removes the route and credentials', async () => {
    const res = await owner.delete(`/sending-domains/${sendingId}/send-through`);
    expect(res.status).toBe(200);
    expect(res.body.provider).toBeNull();
    expect(agent.relays.find((r) => r.match === 'news.example.org')).toBeUndefined();
    expect(await t.db.campaignSendingProvider.count({ where: { sendingDomainId: sendingId } })).toBe(0);
    expect((await postEvents(token, mailgunBody({ id: 'late', event: 'delivered', recipient: 'ana@example.com' }))).status).toBe(404);
    expect(await t.db.auditEvent.count({ where: { action: 'campaigns.sending_provider.delete' } })).toBe(1);
  });
});
