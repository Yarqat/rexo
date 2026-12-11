import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeliveryService } from '../../src/delivery/delivery.service';
import { type Client, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';

const INTERNAL = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';

const key = (line: string) => createHash('sha256').update(line).digest('hex');

interface AgentEvent {
  key: string;
  queueId: string;
  messageId?: string | null;
  sender?: string | null;
  login?: string | null;
  recipient?: string | null;
  origRecipient?: string | null;
  status: string;
  dsn?: string | null;
  detail?: string | null;
  relay?: string | null;
  delay?: number | null;
  at?: string | null;
}

function ev(line: string, fields: Omit<AgentEvent, 'key'>): AgentEvent {
  return { key: key(line), ...fields };
}

/** Delivery status: ingest from the Postfix agent, webmail lookups, read receipts and signals, admin trace, retention. */
describe('delivery status', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };
  let adminB: Client;
  let domainAdminA: Client;

  const ingest = (events: AgentEvent[], token: string | null = QUEUE_AGENT_TOKEN) =>
    t.client().post('/internal/delivery/ingest', { events }, { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });

  const asMailbox = (address: string) => ({ headers: { 'X-Rexo-Internal-Token': INTERNAL, 'X-Rexo-Mailbox': address } });
  const status = (address: string, messageIds: string[]) => t.client().post('/internal/delivery/status', { messageIds }, asMailbox(address));

  const now = Date.now();
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: INTERNAL });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    for (const localPart of ['hana', 'bob']) {
      expect((await owner.post('/mailboxes', { domainId: domainA.id, localPart, password: PASSWORD })).status).toBe(201);
    }
    expect((await owner.post('/aliases', { domainId: domainA.id, source: 'sales', destinations: ['hana@example.org'] })).status).toBe(201);
    expect((await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'omar', password: PASSWORD })).status).toBe(201);

    expect((await owner.post('/admins', { email: 'admin@example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
    adminB = t.client();
    expect((await adminB.login('admin@example.com', 'bravo-admin-pass-1')).status).toBe(200);
    expect((await owner.post('/admins', { email: 'dom@example.org', name: 'Domain admin', password: 'domain-admin-pass-1', roles: [{ role: 'domain_admin', domainId: domainA.id }] })).status).toBe(201);
    domainAdminA = t.client();
    expect((await domainAdminA.login('dom@example.org', 'domain-admin-pass-1')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
  });

  describe('ingest from the Postfix delivery agent', () => {
    it('refuses a request without the queue agent token, with a wrong one, or with an admin session', async () => {
      const event = ev('x', { queueId: 'ABCDEF0001', status: 'sent', recipient: 'a@example.net' });
      for (const token of [null, 'wrong-token', `${QUEUE_AGENT_TOKEN}x`, INTERNAL]) {
        const res = await ingest([event], token);
        expect(res.status, String(token)).toBe(401);
        expect(res.body.error.code).toBe('invalid_agent_token');
      }
      const res = await owner.post('/internal/delivery/ingest', { events: [event] });
      expect(res.status).toBe(401);
      expect(await t.db.deliveryEvent.count()).toBe(0);
    });

    it('refuses malformed events', async () => {
      expect((await ingest([])).status).toBe(400);
      expect((await ingest([{ key: 'not-hex', queueId: 'ABCDEF0001', status: 'sent' }])).status).toBe(400);
      expect((await ingest([ev('y', { queueId: 'abc', status: 'sent' })])).status).toBe(400);
      expect((await ingest([ev('y', { queueId: 'ABCDEF0001', status: 'delivered' })])).status).toBe(400);
      expect((await ingest([{ ...ev('y', { queueId: 'ABCDEF0001', status: 'sent' }), extra: 1 } as AgentEvent])).status).toBe(400);
    });

    it('stores results per recipient, resolves the organisation from the sender, ignores repeats and emits events', async () => {
      const seen = (await t.db.event.findMany({ select: { id: true } })).map((e) => e.id);
      const common = { queueId: '4F2A1B2C3D', messageId: '<k2Jd8s0@example.org>', sender: 'Hana@Example.org', login: 'hana@example.org' };
      const batch = [
        ev('1', { ...common, recipient: 'a@example.net', status: 'sent', dsn: '2.0.0', detail: '250 2.0.0 OK', relay: 'mx.example.net[203.0.113.25]:25', delay: 2.4, at: iso(30) }),
        ev('2', { ...common, recipient: 'b@example.net', status: 'bounced', dsn: '5.1.1', detail: 'host mx.example.net[203.0.113.25] said: 550 5.1.1 <b@example.net>: Recipient address rejected: User unknown (in reply to RCPT TO command)', relay: 'mx.example.net[203.0.113.25]:25', at: iso(30) }),
        ev('3', { ...common, recipient: 'c@example.net', status: 'deferred', dsn: '4.4.1', detail: 'connect to mx.example.net[203.0.113.25]:25: Connection timed out', relay: 'none', at: iso(29) }),
        ev('4', { ...common, recipient: 'c@example.net', status: 'deferred', dsn: '4.4.1', detail: 'connect to mx.example.net[203.0.113.25]:25: Connection timed out', relay: 'none', at: iso(20) }),
        ev('5', { ...common, recipient: 'bob@example.org', origRecipient: 'team@example.org', status: 'sent', dsn: '2.0.0', detail: '250 2.0.0 <bob@example.org> Saved', relay: 'dovecot-core[172.20.0.3]:24', at: iso(30) }),
      ];
      const res = await ingest(batch);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ accepted: 5, duplicates: 0 });
      // The agent may send the same lines again after a restart.
      expect((await ingest(batch)).body).toEqual({ accepted: 0, duplicates: 5 });

      const messages = await t.db.deliveryMessage.findMany();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ queueId: '4F2A1B2C3D', messageId: 'k2Jd8s0@example.org', sender: 'hana@example.org', login: 'hana@example.org', organizationId: orgA, domainId: domainA.id });
      expect(await t.db.deliveryEvent.count()).toBe(5);

      const events = await t.db.event.findMany({ where: { id: { notIn: seen } }, orderBy: { createdAt: 'asc' } });
      expect(events.map((e) => e.type).sort()).toEqual(['message.bounced', 'message.deferred', 'message.delivered', 'message.delivered']);
      expect(events.every((e) => e.organizationId === orgA && e.domainId === domainA.id)).toBe(true);
      const bounced = events.find((e) => e.type === 'message.bounced');
      expect(bounced?.data).toMatchObject({ recipient: 'b@example.net', dsn: '5.1.1', messageId: 'k2Jd8s0@example.org', expired: false });
      expect((bounced?.data as { reason: string }).reason).toMatch(/does not exist/);
    });

    it('fills in a message whose first lines arrive without the Message-ID, and expands "expired" to the recipients still waiting', async () => {
      // A deferred retry line arrives before anything else (the agent started late).
      await ingest([ev('e1', { queueId: '0A1B2C3D4E', recipient: 'slow@example.net', status: 'deferred', dsn: '4.4.1', detail: 'Connection timed out', relay: 'none', at: iso(50) })]);
      await ingest([ev('e2', { queueId: '0A1B2C3D4E', messageId: 'late@example.org', sender: 'hana@example.org', recipient: 'ok@example.net', status: 'sent', dsn: '2.0.0', relay: 'mx[203.0.113.1]:25', at: iso(49) })]);
      const expired = ev('e3', { queueId: '0A1B2C3D4E', sender: 'hana@example.org', recipient: null, status: 'expired', detail: 'returned to sender', at: iso(1) });
      expect((await ingest([expired])).body).toEqual({ accepted: 1, duplicates: 0 });
      expect((await ingest([expired])).body).toEqual({ accepted: 0, duplicates: 1 });

      const message = await t.db.deliveryMessage.findFirstOrThrow({ where: { queueId: '0A1B2C3D4E' }, include: { events: true } });
      expect(message).toMatchObject({ messageId: 'late@example.org', sender: 'hana@example.org', organizationId: orgA, login: null });
      const expiredRows = message.events.filter((e) => e.status === 'expired');
      expect(expiredRows.map((e) => e.recipient)).toEqual(['slow@example.net']);
    });

    it('scopes mail from outside to the local recipient’s organisation', async () => {
      await ingest([ev('in1', { queueId: '1234567ABC', messageId: 'outside@example.net', sender: 'someone@example.net', recipient: 'omar@example.com', status: 'sent', relay: 'dovecot-core[172.20.0.3]:24', at: iso(5) })]);
      const m = await t.db.deliveryMessage.findFirstOrThrow({ where: { queueId: '1234567ABC' } });
      expect(m).toMatchObject({ organizationId: orgB, domainId: domainB.id });
    });
  });

  describe('webmail lookups', () => {
    it('shows a mailbox the per-recipient state of its own messages', async () => {
      const res = await status('hana@example.org', ['<k2Jd8s0@example.org>', 'unknown@example.org']);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [item, unknown] = res.body.items;
      expect(unknown).toEqual({ messageId: 'unknown@example.org', recipients: [], receipts: [], readSignal: null });
      expect(item.messageId).toBe('k2Jd8s0@example.org');
      const byAddress = Object.fromEntries(item.recipients.map((r: { address: string }) => [r.address, r]));
      expect(Object.keys(byAddress).sort()).toEqual(['a@example.net', 'b@example.net', 'bob@example.org', 'c@example.net']);
      expect(byAddress['a@example.net']).toMatchObject({ state: 'delivered', local: false, reason: expect.stringMatching(/Accepted/) });
      expect(byAddress['bob@example.org']).toMatchObject({ state: 'delivered', local: true, origAddress: 'team@example.org' });
      expect(byAddress['b@example.net']).toMatchObject({ state: 'bounced', reason: expect.stringMatching(/does not exist/) });
      expect(byAddress['b@example.net'].detail).toMatch(/User unknown/);
      expect(byAddress['c@example.net']).toMatchObject({ state: 'deferred', reason: expect.stringMatching(/could not be reached/) });
      expect(byAddress['c@example.net'].events).toHaveLength(2);
    });

    it('never shows one mailbox another mailbox’s messages, in the same organisation or another', async () => {
      for (const address of ['bob@example.org', 'omar@example.com']) {
        const res = await status(address, ['k2Jd8s0@example.org', 'late@example.org']);
        expect(res.status).toBe(200);
        expect(res.body.items.every((i: { recipients: unknown[] }) => i.recipients.length === 0), address).toBe(true);
      }
    });

    it('goes by who signed in, not only the envelope sender', async () => {
      await ingest([
        // Hana sending as her alias: hers.
        ev('al1', { queueId: '5A5A5A5A5A', messageId: 'alias@example.org', sender: 'sales@example.org', login: 'hana@example.org', recipient: 'x@example.net', status: 'sent', at: iso(3) }),
        // Bob signed in with hana's address as the sender (were it allowed): not hers.
        ev('al2', { queueId: '6B6B6B6B6B', messageId: 'bobs@example.org', sender: 'hana@example.org', login: 'bob@example.org', recipient: 'x@example.net', status: 'sent', at: iso(3) }),
      ]);
      const hana = (await status('hana@example.org', ['alias@example.org', 'bobs@example.org'])).body.items;
      expect(hana[0].recipients).toHaveLength(1);
      expect(hana[1].recipients).toHaveLength(0);
      const bob = (await status('bob@example.org', ['bobs@example.org'])).body.items;
      expect(bob[0].recipients).toHaveLength(1);
    });

    it('refuses the webmail routes without the internal token', async () => {
      const res = await t.client().post('/internal/delivery/status', { messageIds: [] }, { headers: { 'X-Rexo-Mailbox': 'hana@example.org' } });
      expect(res.status).toBe(401);
      expect((await t.client().post('/internal/delivery/status', { messageIds: [] }, { headers: { Authorization: `Bearer ${QUEUE_AGENT_TOKEN}`, 'X-Rexo-Mailbox': 'hana@example.org' } })).status).toBe(401);
    });
  });

  describe('read receipts', () => {
    it('records a receipt for the mailbox, matches it to the message, and keeps the first one', async () => {
      const receipt = { messageId: '<k2Jd8s0@example.org>', recipient: 'A@example.net', disposition: 'displayed', at: iso(10) };
      let res = await t.client().post('/internal/delivery/receipts', { receipts: [receipt] }, asMailbox('hana@example.org'));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ recorded: 1 });
      res = await t.client().post('/internal/delivery/receipts', { receipts: [{ ...receipt, disposition: 'deleted', at: iso(1) }] }, asMailbox('hana@example.org'));
      expect(res.body).toEqual({ recorded: 0 });

      const item = (await status('hana@example.org', ['k2Jd8s0@example.org'])).body.items[0];
      expect(item.receipts).toEqual([{ recipient: 'a@example.net', disposition: 'displayed', at: iso(10) }]);
    });

    it('keeps receipts per mailbox: another mailbox neither sees nor overwrites them', async () => {
      const res = await t.client().post('/internal/delivery/receipts', { receipts: [{ messageId: 'k2Jd8s0@example.org', recipient: 'a@example.net', disposition: 'deleted', at: iso(2) }] }, asMailbox('omar@example.com'));
      expect(res.body).toEqual({ recorded: 1 });
      const hana = (await status('hana@example.org', ['k2Jd8s0@example.org'])).body.items[0];
      expect(hana.receipts).toEqual([{ recipient: 'a@example.net', disposition: 'displayed', at: iso(10) }]);
      const bob = (await status('bob@example.org', ['k2Jd8s0@example.org'])).body.items[0];
      expect(bob.receipts).toEqual([]);
    });

    it('refuses receipts that are not in the expected form', async () => {
      const res = await t.client().post('/internal/delivery/receipts', { receipts: [{ messageId: 'x@example.org', recipient: 'a@example.net', disposition: 'read', at: iso(1) }] }, asMailbox('hana@example.org'));
      expect(res.status).toBe(400);
    });
  });

  describe('the opt-in "opened" signal', () => {
    it('gives an image address whose first fetch is recorded, and answers every fetch with the same pixel', async () => {
      const res = await t.client().post('/internal/delivery/read-signals', { messageId: '<k2Jd8s0@example.org>' }, asMailbox('hana@example.org'));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.url).toMatch(/^https:\/\/mail\.example\.org\/api\/v1\/delivery\/open\/[A-Za-z0-9_-]{32}\.gif$/);
      const path = new URL(res.body.url).pathname;

      const before = (await status('hana@example.org', ['k2Jd8s0@example.org'])).body.items[0];
      expect(before.readSignal).toEqual({ firstOpenedAt: null, opens: 0 });

      const fetchPixel = (p: string) => fetch(`${t.baseUrl}${p}`);
      const first = await fetchPixel(path);
      expect(first.status).toBe(200);
      expect(first.headers.get('content-type')).toBe('image/gif');
      expect(first.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(first.headers.get('cache-control')).toMatch(/no-store/);
      const pixel = Buffer.from(await first.arrayBuffer());
      expect(pixel.subarray(0, 6).toString()).toBe('GIF89a');
      await fetchPixel(path);

      const after = (await status('hana@example.org', ['k2Jd8s0@example.org'])).body.items[0];
      expect(after.readSignal.opens).toBe(2);
      expect(new Date(after.readSignal.firstOpenedAt).getTime()).toBeGreaterThan(now - 60_000);

      const unknown = await fetchPixel('/api/v1/delivery/open/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.gif');
      expect(unknown.status).toBe(200);
      expect(Buffer.from(await unknown.arrayBuffer())).toEqual(pixel);
      expect((await fetchPixel('/api/v1/delivery/open/bad.gif')).status).toBe(200);

      // Another mailbox does not see it.
      expect((await status('bob@example.org', ['k2Jd8s0@example.org'])).body.items[0].readSignal).toBeNull();
    });

    it('can be switched off server-wide by the owner only', async () => {
      expect((await t.client().get('/internal/delivery/options', asMailbox('hana@example.org'))).body).toEqual({ readSignalAllowed: true });
      expect((await adminB.patch('/delivery/settings', { readSignalAllowed: false })).status).toBe(403);
      const off = await owner.patch('/delivery/settings', { readSignalAllowed: false });
      expect(off.status).toBe(200);
      expect(off.body).toEqual({ retentionDays: 30, readSignalAllowed: false, clickTrackingAllowed: true });
      expect((await t.client().get('/internal/delivery/options', asMailbox('hana@example.org'))).body).toEqual({ readSignalAllowed: false });
      const refused = await t.client().post('/internal/delivery/read-signals', { messageId: 'new@example.org' }, asMailbox('hana@example.org'));
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('read_signal_disabled');
      const audit = await t.db.auditEvent.findFirst({ where: { action: 'delivery.settings_update' } });
      expect(audit).not.toBeNull();
      expect((await owner.patch('/delivery/settings', { readSignalAllowed: true })).status).toBe(200);
      expect((await owner.patch('/delivery/settings', { retentionDays: 0 })).status).toBe(400);
      expect((await owner.patch('/delivery/settings', { retentionDays: 30, unknown: 1 })).status).toBe(400);
    });
  });

  describe('admin message trace', () => {
    it('lets the owner search by sender, recipient, Message-ID and queue id', async () => {
      const all = await owner.get('/delivery/messages');
      expect(all.status).toBe(200);
      expect(all.body.total).toBe(5);
      expect((await owner.get('/delivery/messages?queueId=4f2a1b2c3d')).body.items.map((m: { queueId: string }) => m.queueId)).toEqual(['4F2A1B2C3D']);
      expect((await owner.get(`/delivery/messages?messageId=${encodeURIComponent('<k2Jd8s0@example.org>')}`)).body.total).toBe(1);
      expect((await owner.get('/delivery/messages?recipient=slow@')).body.items.map((m: { queueId: string }) => m.queueId)).toEqual(['0A1B2C3D4E']);
      expect((await owner.get('/delivery/messages?recipient=team@example.org')).body.total).toBe(1);
      expect((await owner.get('/delivery/messages?sender=someone@')).body.total).toBe(1);
      expect((await owner.get('/delivery/messages?q=4F2A1B2C3D')).body.total).toBe(1);
      expect((await owner.get('/delivery/messages?queueId=xyz')).status).toBe(400);
      const summary = (await owner.get('/delivery/messages?queueId=4F2A1B2C3D')).body.items[0];
      expect(summary.recipients).toHaveLength(4);
      expect(summary.recipients[0]).not.toHaveProperty('events');
    });

    it('shows the full timeline per recipient', async () => {
      const id = (await owner.get('/delivery/messages?queueId=4F2A1B2C3D')).body.items[0].id;
      const res = await owner.get(`/delivery/messages/${id}`);
      expect(res.status).toBe(200);
      const c = res.body.recipients.find((r: { address: string }) => r.address === 'c@example.net');
      expect(c.events.map((e: { status: string }) => e.status)).toEqual(['deferred', 'deferred']);
      expect(c.events[0]).toMatchObject({ dsn: '4.4.1', relay: 'none', detail: expect.stringMatching(/timed out/) });
    });

    it('scopes the trace to the administrator’s organisations and domains', async () => {
      const b = await adminB.get('/delivery/messages');
      expect(b.status).toBe(200);
      expect(b.body.items.map((m: { queueId: string }) => m.queueId)).toEqual(['1234567ABC']);
      const idA = (await owner.get('/delivery/messages?queueId=4F2A1B2C3D')).body.items[0].id;
      expect((await adminB.get(`/delivery/messages/${idA}`)).status).toBe(404);
      expect((await adminB.get(`/delivery/messages?queueId=4F2A1B2C3D`)).body.total).toBe(0);
      expect((await adminB.get(`/delivery/messages?organizationId=${orgA}`)).body.total).toBe(0);

      const dom = await domainAdminA.get('/delivery/messages');
      expect(dom.body.items.map((m: { queueId: string }) => m.queueId).sort()).toEqual(['0A1B2C3D4E', '4F2A1B2C3D', '5A5A5A5A5A', '6B6B6B6B6B']);
      expect((await domainAdminA.get(`/delivery/messages/${idA}`)).status).toBe(200);
      expect((await t.client().get('/delivery/messages')).status).toBe(401);
      expect((await owner.get('/delivery/messages/not-a-uuid')).status).toBe(404);
    });
  });

  describe('retention', () => {
    it('deletes results, receipts and signals older than the retention period, and nothing newer', async () => {
      const old = new Date(now - 40 * 24 * 3600 * 1000);
      const m = await t.db.deliveryMessage.create({ data: { queueId: 'AAD0000001', sender: 'hana@example.org', firstAt: old, lastAt: old } });
      await t.db.deliveryEvent.create({ data: { deliveryMessageId: m.id, queueId: m.queueId, recipient: 'x@example.net', status: 'sent', at: old, dedupeKey: 'old-1' } });
      const hana = await t.db.mailbox.findUniqueOrThrow({ where: { address: 'hana@example.org' } });
      await t.db.deliveryReadReceipt.create({ data: { mailboxId: hana.id, messageId: 'old@example.org', recipient: 'x@example.net', disposition: 'displayed', at: old, createdAt: old } });
      await t.db.deliveryReadSignal.create({ data: { mailboxId: hana.id, messageId: 'old@example.org', tokenHash: 'old-hash', createdAt: old } });
      // A row for a mailbox that no longer exists goes whatever its age.
      await t.db.deliveryReadReceipt.create({ data: { mailboxId: '00000000-0000-4000-8000-000000000000', messageId: 'gone@example.org', recipient: 'x@example.net', disposition: 'displayed', at: new Date() } });

      const service = t.app.get(DeliveryService);
      expect((await owner.patch('/delivery/settings', { retentionDays: 50 })).status).toBe(200);
      expect(await service.prune()).toEqual({ messages: 0, receipts: 1, signals: 0 });
      expect(await t.db.deliveryMessage.count({ where: { id: m.id } })).toBe(1);

      expect((await owner.patch('/delivery/settings', { retentionDays: 30 })).status).toBe(200);
      expect(await service.prune()).toEqual({ messages: 1, receipts: 1, signals: 1 });
      expect(await t.db.deliveryMessage.count({ where: { id: m.id } })).toBe(0);
      expect(await t.db.deliveryEvent.count({ where: { dedupeKey: 'old-1' } })).toBe(0);
      // Recent rows are untouched, and running it again changes nothing.
      expect(await t.db.deliveryMessage.count()).toBe(5);
      expect(await service.prune()).toEqual({ messages: 0, receipts: 0, signals: 0 });
    });

    it('schedules the clean-up as a repeating background job', async () => {
      const keys = await t.redis.keys('rexo:jobs:delivery.prune:*');
      expect(keys.length).toBeGreaterThan(0);
    });
  });
});
