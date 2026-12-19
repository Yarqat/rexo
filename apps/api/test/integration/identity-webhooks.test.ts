import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WEBHOOK_NETWORK, type WebhookNetworkPolicy } from '../../src/identity/webhooks/address-policy';
import { WebhooksDispatcher } from '../../src/identity/webhooks/webhooks.dispatcher';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const run = promisify(execFile);

interface Received {
  headers: Record<string, string | string[] | undefined>;
  body: string;
  url: string;
}

/** An HTTPS endpoint on 127.0.0.1 with a throwaway certificate for receiver.example.com. */
class Receiver {
  server!: Server;
  port = 0;
  cert = '';
  received: Received[] = [];
  /** Status codes to answer with, in order; 200 once empty. */
  answers: number[] = [];
  private dir = '';

  async start(): Promise<void> {
    this.dir = await mkdtemp(path.join(tmpdir(), 'rexo-webhook-test-'));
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
        this.received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), url: req.url ?? '' });
        const status = this.answers.shift() ?? 200;
        if (status >= 300 && status < 400) res.writeHead(status, { Location: 'https://127.0.0.1:1/elsewhere' });
        else res.writeHead(status, { 'Content-Type': 'text/plain' });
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

describe('webhooks', () => {
  let t: TestApp;
  let owner: Client;
  let adminB: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };
  let dispatcher: WebhooksDispatcher;
  const receiver = new Receiver();
  // receiver.example.com is not a real name here: the policy points it at
  // the local receiver, which also proves the connection goes to the checked
  // address while TLS still checks the certificate against the name.
  const policy: WebhookNetworkPolicy = {
    allowPrivateAddresses: true,
    ca: '',
    resolve: async (hostname) => {
      if (hostname === 'receiver.example.com') return ['127.0.0.1'];
      throw new Error('not found');
    },
  };
  let mailboxCounter = 0;
  const newMailbox = async (client: Client, domainId: string) => {
    mailboxCounter += 1;
    const res = await client.post('/mailboxes', { domainId, localPart: `user${mailboxCounter}`, password: 'mailbox-password-123' });
    expect(res.status).toBe(201);
    return res.body as { id: string; address: string };
  };

  beforeAll(async () => {
    await receiver.start();
    policy.ca = receiver.cert;
    t = await startApp({}, { providers: [{ provide: WEBHOOK_NETWORK, useValue: policy }] });
    dispatcher = t.app.get(WebhooksDispatcher);
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    await owner.post('/admins', { email: 'bo@example.com', name: 'Bo', password: 'bo-password-1234', roles: [{ role: 'org_admin', organizationId: orgB }] });
    adminB = t.client();
    expect((await adminB.login('bo@example.com', 'bo-password-1234')).status).toBe(200);
    // Starts the event cursor, as the first scheduled run on a server does.
    await dispatcher.runOnce();
  });
  afterAll(async () => {
    await t.close();
    await receiver.stop();
  });
  beforeEach(() => {
    receiver.received = [];
    receiver.answers = [];
  });

  let hookA: { id: string; secret: string };

  it('creates an endpoint and shows the secret once', async () => {
    const res = await owner.post('/webhooks', { organizationId: orgA, url: receiver.url(), eventTypes: ['mailbox.*'], description: 'CRM' }, { allowSecrets: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.secret).toMatch(/^whsec_/);
    expect(res.body.secretLast4).toBe(res.body.secret.slice(-4));
    hookA = res.body;
    const get = await owner.get(`/webhooks/${hookA.id}`);
    expect(get.body.secret).toBeUndefined();
    expect(JSON.stringify(get.body)).not.toContain(hookA.secret);
    const stored = await t.db.webhookEndpoint.findUnique({ where: { id: hookA.id } });
    expect(stored?.secretEnc).not.toContain(hookA.secret.slice(6));
  });

  it('delivers a signed event to the endpoint of the right organisation only', async () => {
    const mailbox = await newMailbox(owner, domainA.id);
    await newMailbox(owner, domainB.id);
    await dispatcher.runOnce();
    expect(receiver.received).toHaveLength(1);
    const req = receiver.received[0] as Received;
    const body = JSON.parse(req.body);
    expect(body).toMatchObject({ type: 'mailbox.created', organizationId: orgA, data: expect.objectContaining({ address: mailbox.address }) });
    expect(req.headers['x-rexo-event']).toBe('mailbox.created');
    expect(req.headers['x-rexo-event-id']).toBe(body.id);
    expect(req.headers['user-agent']).toBe('Rexo-Webhooks/1');
    const ts = String(req.headers['x-rexo-timestamp']);
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(30);
    const expected = `sha256=${createHmac('sha256', hookA.secret).update(`${ts}.${req.body}`).digest('hex')}`;
    expect(req.headers['x-rexo-signature']).toBe(expected);

    const deliveries = await owner.get(`/webhooks/${hookA.id}/deliveries`);
    expect(deliveries.body.items[0]).toMatchObject({ eventType: 'mailbox.created', status: 'delivered', attempts: 1, lastStatusCode: 200 });
  });

  it('delivers each event once even when runs overlap or read the same window again', async () => {
    await newMailbox(owner, domainA.id);
    await Promise.all([dispatcher.runOnce(), dispatcher.runOnce(), dispatcher.runOnce()]);
    expect(receiver.received).toHaveLength(1);
  });

  it('retries with backoff and keeps events in order behind a failure', async () => {
    receiver.answers = [500];
    const first = await newMailbox(owner, domainA.id);
    await dispatcher.runOnce();
    const second = await newMailbox(owner, domainA.id);
    await dispatcher.runOnce();
    expect(receiver.received).toHaveLength(1);
    const pending = await t.db.webhookDelivery.findMany({ where: { endpointId: hookA.id, status: 'pending' }, orderBy: { eventCreatedAt: 'asc' } });
    expect(pending).toHaveLength(2);
    expect(pending[0]).toMatchObject({ attempts: 1, lastStatusCode: 500 });
    const wait = (pending[0]?.nextAttemptAt?.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThan(61_000);
    const endpoint = await t.db.webhookEndpoint.findUnique({ where: { id: hookA.id } });
    expect(endpoint?.consecutiveFailures).toBe(1);

    await t.db.webhookDelivery.updateMany({ where: { endpointId: hookA.id, status: 'pending' }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    receiver.received = [];
    await dispatcher.runOnce();
    expect(receiver.received.map((r) => JSON.parse(r.body).data.address)).toEqual([first.address, second.address]);
    const after = await t.db.webhookEndpoint.findUnique({ where: { id: hookA.id } });
    expect(after?.consecutiveFailures).toBe(0);
    expect(after?.failingSince).toBeNull();
  });

  it('does not follow redirects', async () => {
    receiver.answers = [302];
    await newMailbox(owner, domainA.id);
    await dispatcher.runOnce();
    expect(receiver.received).toHaveLength(1);
    const d = await t.db.webhookDelivery.findFirst({ where: { endpointId: hookA.id, status: 'pending' } });
    expect(d?.lastError).toMatch(/redirect/);
    await t.db.webhookDelivery.updateMany({ where: { endpointId: hookA.id, status: 'pending' }, data: { nextAttemptAt: new Date(0) } });
    await dispatcher.runOnce();
  });

  it('turns an endpoint off after sustained failure, records it, and can be turned back on and resent', async () => {
    await t.db.webhookEndpoint.update({
      where: { id: hookA.id },
      data: { consecutiveFailures: 7, failingSince: new Date(Date.now() - 4 * 24 * 3600 * 1000) },
    });
    receiver.answers = [503];
    await newMailbox(owner, domainA.id);
    await dispatcher.runOnce();
    const hook = (await owner.get(`/webhooks/${hookA.id}`)).body;
    expect(hook.enabled).toBe(false);
    expect(hook.disabledReason).toMatch(/three days.*status 503/);
    expect(await t.db.event.count({ where: { type: 'webhook.disabled', organizationId: orgA } })).toBe(1);
    expect((await owner.get('/audit?action=webhook.disabled')).body.items).toHaveLength(1);
    const failed = await owner.get(`/webhooks/${hookA.id}/deliveries?status=failed`);
    expect(failed.body.items).toHaveLength(1);

    // Nothing more goes out while it is off.
    receiver.received = [];
    await newMailbox(owner, domainA.id);
    await dispatcher.runOnce();
    expect(receiver.received).toHaveLength(0);

    const deliveryId = failed.body.items[0].id;
    const refused = await owner.post(`/webhooks/${hookA.id}/deliveries/${deliveryId}/resend`);
    expect(refused.status).toBe(409);
    const on = await owner.patch(`/webhooks/${hookA.id}`, { enabled: true });
    expect(on.body).toMatchObject({ enabled: true, disabledReason: null, consecutiveFailures: 0 });
    const resend = await owner.post(`/webhooks/${hookA.id}/deliveries/${deliveryId}/resend`);
    expect(resend.status).toBe(200);
    expect(resend.body.status).toBe('pending');
    await dispatcher.runOnce();
    expect(receiver.received.map((r) => r.headers['x-rexo-delivery'])).toContain(deliveryId);
  });

  it('sends a test ping and signs with a rotated secret', async () => {
    const rotated = await owner.post(`/webhooks/${hookA.id}/secret`, {}, { allowSecrets: true });
    expect(rotated.status).toBe(200);
    const test = await owner.post(`/webhooks/${hookA.id}/test`);
    expect(test.body).toEqual({ ok: true, statusCode: 200, error: null });
    const req = receiver.received.at(-1) as Received;
    expect(JSON.parse(req.body).type).toBe('webhook.test');
    const ts = String(req.headers['x-rexo-timestamp']);
    expect(req.headers['x-rexo-signature']).toBe(`sha256=${createHmac('sha256', rotated.body.secret).update(`${ts}.${req.body}`).digest('hex')}`);
  });

  it('gives a server-wide endpoint every event and keeps organisations apart', async () => {
    const all = await owner.post('/webhooks', { url: receiver.url('/all'), eventTypes: ['*'] }, { allowSecrets: true });
    expect(all.status).toBe(201);
    expect(all.body.organizationId).toBeNull();
    await newMailbox(adminB, domainB.id);
    await dispatcher.runOnce();
    expect(receiver.received.filter((r) => r.url === '/all').map((r) => JSON.parse(r.body).organizationId)).toEqual([orgB]);
    expect(receiver.received.filter((r) => r.url === '/hook')).toHaveLength(0);
  });

  it('keeps one organisation\'s administrators out of another\'s webhooks', async () => {
    expect((await adminB.get(`/webhooks/${hookA.id}`)).status).toBe(404);
    expect((await adminB.patch(`/webhooks/${hookA.id}`, { enabled: false })).status).toBe(404);
    expect((await adminB.delete(`/webhooks/${hookA.id}`)).status).toBe(404);
    expect((await adminB.post(`/webhooks/${hookA.id}/test`)).status).toBe(404);
    expect((await adminB.get(`/webhooks/${hookA.id}/deliveries`)).status).toBe(404);
    const serverWide = await adminB.post('/webhooks', { url: receiver.url(), eventTypes: ['*'] });
    expect(serverWide.status).toBe(403);
    const otherOrg = await adminB.post('/webhooks', { organizationId: orgA, url: receiver.url(), eventTypes: ['*'] });
    expect(otherOrg.status).toBe(400);
    const own = await adminB.post('/webhooks', { organizationId: orgB, url: receiver.url('/b'), eventTypes: ['domain.*'] }, { allowSecrets: true });
    expect(own.status).toBe(201);
    const list = await adminB.get('/webhooks');
    expect(list.body.items.map((w: { id: string }) => w.id)).toEqual([own.body.id]);
    const types = await adminB.get('/webhooks/event-types');
    expect(types.body.items.map((i: { type: string }) => i.type)).toContain('mailbox.*');
  });

  it('refuses bad event types', async () => {
    for (const eventTypes of [[], ['Domain.Created'], ['domain'], ['*.created'], ['domain.**']]) {
      const res = await owner.post('/webhooks', { organizationId: orgA, url: receiver.url(), eventTypes });
      expect(res.status, JSON.stringify(eventTypes)).toBe(400);
    }
  });
});

describe('webhook address checks (strict network policy)', () => {
  let t: TestApp;
  let owner: Client;
  const answers = new Map<string, string[]>([
    ['public.example.com', ['93.184.216.34']],
    ['rebind.example.com', ['93.184.216.34', '10.0.0.7']],
    ['inside.example.com', ['192.168.1.10']],
    ['v6inside.example.com', ['fd00:ec2::254']],
  ]);
  const strict: WebhookNetworkPolicy = {
    allowPrivateAddresses: false,
    resolve: async (hostname) => {
      const a = answers.get(hostname);
      if (!a) throw new Error('not found');
      return a;
    },
  };

  beforeAll(async () => {
    t = await startApp({}, { providers: [{ provide: WEBHOOK_NETWORK, useValue: strict }] });
    owner = await t.bootstrap();
  });
  afterAll(async () => {
    await t.close();
  });

  it('refuses private, loopback, link-local, metadata and mapped addresses, and plain http', async () => {
    const refused = [
      'http://public.example.com/hook',
      'https://127.0.0.1/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:a9fe:a9fe]/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.1.2.3/hook',
      'https://100.100.100.200/hook',
      'https://[fe80::1]/hook',
      'https://0.0.0.0/hook',
      'https://inside.example.com/hook',
      'https://v6inside.example.com/hook',
      'https://rebind.example.com/hook',
      'https://nowhere.example.com/hook',
      'https://user:pass@public.example.com/hook',
      'not a url',
    ];
    for (const url of refused) {
      const res = await owner.post('/webhooks', { url, eventTypes: ['*'] });
      expect(res.status, url).toBe(400);
      expect(res.body.error.fields?.url, url).toBeTruthy();
    }
  });

  it('accepts a public address, then refuses to send once the name points inside', async () => {
    const res = await owner.post('/webhooks', { url: 'https://public.example.com/hook', eventTypes: ['*'] }, { allowSecrets: true });
    expect(res.status).toBe(201);
    answers.set('public.example.com', ['10.0.0.9']);
    const test = await owner.post(`/webhooks/${res.body.id}/test`);
    expect(test.body.ok).toBe(false);
    expect(test.body.statusCode).toBeNull();
    expect(test.body.error).toMatch(/private or local network/);
    const update = await owner.patch(`/webhooks/${res.body.id}`, { url: 'https://inside.example.com/other' });
    expect(update.status).toBe(400);
  });
});
