import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TrackingService } from '../../src/tracking/tracking.service';
import { type Client, QUEUE_AGENT_TOKEN, startApp, type TestApp, verifyDomain } from './harness';

const INTERNAL = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';
const PIXEL_PREFIX = 'GIF89a';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const PROXY_UA = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via example.net ImageProxy)';

/** The service's own signing, to make tokens a test could not otherwise get (other kind, other position). */
interface Signer {
  keys: { sign: (kind: 'open' | 'click', publicId: string, index: number) => string };
}

async function waitFor<T>(check: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  const until = Date.now() + 5000;
  for (;;) {
    const value = await check();
    if (done(value)) return value;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Email tracking: registration at send time, the public pixel and click addresses, read routes, owner switches, admin counts. */
describe('email tracking', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;

  const asMailbox = (address: string) => ({ headers: { 'X-Rexo-Internal-Token': INTERNAL, 'X-Rexo-Mailbox': address } });
  const register = (address: string, body: Record<string, unknown>) => t.client().post('/internal/tracking/messages', body, asMailbox(address));
  const summaries = (address: string, ids: string[]) =>
    t.client().get(`/internal/tracking?messageIds=${encodeURIComponent(ids.join(','))}`, asMailbox(address));
  const detail = (address: string, id: string) => t.client().get(`/internal/tracking/message?messageId=${encodeURIComponent(id)}`, asMailbox(address));

  /** Fetches a public address the way Caddy passes it on: /t/... becomes /api/v1/t/... */
  const visit = (publicUrl: string, init: { ip?: string; ua?: string; method?: string; query?: string } = {}) => {
    const path = new URL(publicUrl).pathname;
    return fetch(`${t.baseUrl}/api/v1${path}${init.query ?? ''}`, {
      method: init.method ?? 'GET',
      redirect: 'manual',
      headers: { ...(init.ip ? { 'X-Forwarded-For': init.ip } : {}), ...(init.ua ? { 'User-Agent': init.ua } : {}) },
    });
  };

  const sign = (kind: 'open' | 'click', publicId: string, index: number) => t.app.get<unknown, Signer>(TrackingService).keys.sign(kind, publicId, index);

  const eventsOf = async (address: string, messageId: string) => {
    const mailbox = await t.db.mailbox.findUniqueOrThrow({ where: { address } });
    const message = await t.db.trackingMessage.findUniqueOrThrow({ where: { mailboxId_messageId: { mailboxId: mailbox.id, messageId } } });
    return t.db.trackingEvent.findMany({ where: { trackingMessageId: message.id }, orderBy: { at: 'asc' } });
  };

  /** Moves a message's send time back, so its events no longer count as "right after sending". */
  const age = async (messageId: string, minutes = 10) => {
    await t.db.trackingMessage.updateMany({ where: { messageId }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });
  };

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: INTERNAL });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    const orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    const domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    const domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    for (const localPart of ['hana', 'bob']) {
      expect((await owner.post('/mailboxes', { domainId: domainA.id, localPart, password: PASSWORD })).status).toBe(201);
    }
    expect((await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'omar', password: PASSWORD })).status).toBe(201);
  });
  afterAll(async () => {
    await t.close();
  });

  describe('registering a message at send time', () => {
    it('tells webmail what the owner allows', async () => {
      const res = await t.client().get('/internal/tracking/options', asMailbox('hana@example.org'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ opens: true, clicks: true });
      expect((await t.client().get('/internal/tracking/options')).status).toBe(401);
    });

    it('returns one pixel address and one address per link, signed and all the same length', async () => {
      const res = await register('hana@example.org', {
        messageId: '<first@example.org>',
        opens: true,
        clicks: true,
        links: ['https://example.net/offer?a=1&b=2', 'http://example.com/', 'https://example.net/offer?a=1&b=2'],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.messageId).toBe('first@example.org');
      expect(res.body.openUrl).toMatch(/^https:\/\/mail\.example\.org\/t\/o\/[A-Za-z0-9_-]{48}$/);
      expect(res.body.links).toHaveLength(3);
      for (const link of res.body.links) expect(link).toMatch(/^https:\/\/mail\.example\.org\/t\/c\/[A-Za-z0-9_-]{48}$/);
      expect(new Set(res.body.links).size).toBe(3);
      const stored = await t.db.trackingLink.findMany({ orderBy: { index: 'asc' } });
      expect(stored.map((l) => [l.index, l.url])).toEqual([
        [0, 'https://example.net/offer?a=1&b=2'],
        [1, 'http://example.com/'],
        [2, 'https://example.net/offer?a=1&b=2'],
      ]);
    });

    it('refuses links that are not complete http(s) addresses, and more than 200 of them', async () => {
      for (const bad of ['javascript:alert(1)', 'mailto:a@example.net', '/relative', 'https://exa mple.net/', 'data:text/html,hi', '']) {
        const res = await register('hana@example.org', { messageId: 'bad@example.org', opens: false, clicks: true, links: [bad] });
        expect(res.status, bad).toBe(400);
      }
      const many = Array.from({ length: 201 }, (_, i) => `https://example.net/${i}`);
      expect((await register('hana@example.org', { messageId: 'bad@example.org', opens: false, clicks: true, links: many })).status).toBe(400);
      expect((await register('hana@example.org', { messageId: 'not an id', opens: true, clicks: false })).status).toBe(400);
      expect((await register('hana@example.org', { messageId: 'x@example.org', opens: 'yes', clicks: false })).status).toBe(400);
      expect(await t.db.trackingMessage.count({ where: { messageId: 'bad@example.org' } })).toBe(0);
    });

    it('creates nothing when nothing is asked for', async () => {
      const res = await register('hana@example.org', { messageId: 'plain@example.org', opens: false, clicks: false, links: ['https://example.net/'] });
      expect(res.body).toEqual({ messageId: 'plain@example.org', openUrl: null, links: [] });
      expect(await t.db.trackingMessage.count({ where: { messageId: 'plain@example.org' } })).toBe(0);
    });

    it('keeps the addresses and history when the same message is registered again', async () => {
      const first = await register('hana@example.org', { messageId: 'again@example.org', opens: true, clicks: false });
      const second = await register('hana@example.org', { messageId: 'again@example.org', opens: true, clicks: false });
      expect(second.body.openUrl).toBe(first.body.openUrl);
      expect(await t.db.trackingMessage.count({ where: { messageId: 'again@example.org' } })).toBe(1);
    });
  });

  describe('link clicks', () => {
    let links: string[];
    beforeAll(async () => {
      links = (await register('hana@example.org', { messageId: 'clicks@example.org', opens: true, clicks: true, links: ['https://example.net/a', 'https://example.net/b?x=1#top'] })).body.links;
      await age('clicks@example.org');
    });

    it('redirects to the address recorded at send time and records the click in the background', async () => {
      const res = await visit(links[1]!, { ip: '203.0.113.25', ua: BROWSER_UA });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://example.net/b?x=1#top');
      expect(res.headers.get('cache-control')).toMatch(/no-store/);
      const events = await waitFor(() => eventsOf('hana@example.org', 'clicks@example.org'), (e) => e.length === 1, 'the click');
      expect(events[0]).toMatchObject({ kind: 'click', linkIndex: 1, client: 'webmail', likelyAutomatic: false });
    });

    it('never follows or reflects anything from the query string', async () => {
      const res = await visit(links[0]!, { query: '?url=https://evil.example.net/&next=https://evil.example.net/' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://example.net/a');
      const text = await res.text();
      expect(text).not.toContain('evil');
    });

    it('answers every token it did not issue with the same 404, whatever is wrong with it', async () => {
      const good = new URL(links[0]!).pathname.split('/').pop()!;
      const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
      const openToken = new URL((await register('hana@example.org', { messageId: 'clicks@example.org', opens: true, clicks: true, links: ['https://example.net/a', 'https://example.net/b?x=1#top'] })).body.openUrl).pathname.split('/').pop()!;
      const candidates = [
        flip(good, 0), // version byte
        flip(good, 5), // public id
        flip(good, 26), // link index
        flip(good, 40), // signature
        openToken, // a real open token is not a click token
        'A'.repeat(48),
        'short',
        `${good}x`,
        `${good}.gif`,
      ];
      const answers = new Set<string>();
      for (const token of candidates) {
        const res = await fetch(`${t.baseUrl}/api/v1/t/c/${encodeURIComponent(token)}`, { redirect: 'manual' });
        expect(res.status, token).toBe(404);
        expect(res.headers.get('location')).toBeNull();
        answers.add(`${res.headers.get('content-type')}|${res.headers.get('content-length')}|${await res.text()}`);
      }
      expect(answers.size).toBe(1);
      // A link position beyond the recorded ones, correctly signed, is still not found.
      const message = await t.db.trackingMessage.findFirstOrThrow({ where: { messageId: 'clicks@example.org' } });
      const beyond = sign('click', message.publicId, 7);
      expect((await fetch(`${t.baseUrl}/api/v1/t/c/${beyond}`, { redirect: 'manual' })).status).toBe(404);
    });

    it('does the same single lookup for a forged token as for a real one', async () => {
      const spy = vi.spyOn(t.app.get(TrackingService), 'findLink');
      try {
        await visit(links[0]!, { method: 'HEAD' });
        await fetch(`${t.baseUrl}/api/v1/t/c/${'B'.repeat(48)}`, { redirect: 'manual' });
        await fetch(`${t.baseUrl}/api/v1/t/c/nonsense`, { redirect: 'manual' });
        expect(spy).toHaveBeenCalledTimes(3);
      } finally {
        spy.mockRestore();
      }
    });

    it('does not count a HEAD request as a click', async () => {
      const before = (await eventsOf('hana@example.org', 'clicks@example.org')).length;
      expect((await visit(links[0]!, { method: 'HEAD' })).status).toBe(302);
      await new Promise((r) => setTimeout(r, 200));
      expect((await eventsOf('hana@example.org', 'clicks@example.org')).length).toBe(before);
    });
  });

  describe('opens', () => {
    let openUrl: string;
    beforeAll(async () => {
      openUrl = (await register('hana@example.org', { messageId: 'opens@example.org', opens: true, clicks: false })).body.openUrl;
    });

    it('always answers with the same pixel, for real, forged and malformed tokens', async () => {
      const real = await visit(openUrl, { ua: PROXY_UA });
      expect(real.status).toBe(200);
      expect(real.headers.get('content-type')).toBe('image/gif');
      expect(real.headers.get('cache-control')).toMatch(/no-store/);
      expect(real.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      const pixel = Buffer.from(await real.arrayBuffer());
      expect(pixel.subarray(0, 6).toString()).toBe(PIXEL_PREFIX);
      for (const token of ['A'.repeat(48), 'bad', `${new URL(openUrl).pathname.split('/').pop()!.slice(0, 47)}Z`]) {
        const res = await fetch(`${t.baseUrl}/api/v1/t/o/${token}`);
        expect(res.status).toBe(200);
        expect(Buffer.from(await res.arrayBuffer())).toEqual(pixel);
        expect(res.headers.get('content-length')).toBe(real.headers.get('content-length'));
      }
    });

    it('marks opens by image proxies and right after sending as possibly automatic', async () => {
      const events = await waitFor(() => eventsOf('hana@example.org', 'opens@example.org'), (e) => e.length >= 1, 'the open');
      expect(events[0]).toMatchObject({ kind: 'open', linkIndex: null, client: 'proxy', likelyAutomatic: true });
    });

    it('stores only a per-message hash of the network and a coarse client class', async () => {
      await age('opens@example.org');
      await visit(openUrl, { ip: '198.51.100.7', ua: PHONE_UA });
      await visit(openUrl, { ip: '198.51.100.200', ua: BROWSER_UA });
      await visit(openUrl, { ip: '2001:db8:1234:5678::1', ua: '' });
      const events = await waitFor(() => eventsOf('hana@example.org', 'opens@example.org'), (e) => e.length >= 4, 'the opens');
      const later = events.slice(1);
      expect(later.map((e) => e.client).sort()).toEqual(['mobile', 'unknown', 'webmail']);
      expect(later.every((e) => !e.likelyAutomatic)).toBe(true);
      // Same /24: same hash. Different network: different hash. Neither is a plain hash of the address or prefix.
      const v4 = later.filter((e) => e.client !== 'unknown');
      expect(v4[0]!.networkHash).toBe(v4[1]!.networkHash);
      expect(later.find((e) => e.client === 'unknown')!.networkHash).not.toBe(v4[0]!.networkHash);
      for (const plain of ['198.51.100.7', '198.51.100.0/24', '198.51.100.200']) {
        const sha = createHash('sha256').update(plain).digest('hex');
        expect(v4[0]!.networkHash).not.toContain(sha.slice(0, 32));
      }
      // The table has nowhere to put an address or a user agent.
      const columns = await t.db.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name FROM information_schema.columns WHERE table_name = 'tracking_events'`;
      expect(columns.map((c) => c.column_name).sort()).toEqual(['at', 'client', 'id', 'kind', 'likely_automatic', 'link_index', 'network_hash', 'tracking_message_id']);
      const dump = JSON.stringify(await t.db.trackingEvent.findMany());
      expect(dump).not.toContain('198.51.100');
      expect(dump).not.toContain('2001:db8');
      expect(dump).not.toContain('iPhone');
    });

    it('a message tracked for clicks only records no opens', async () => {
      const clicksOnly = await register('hana@example.org', { messageId: 'clicks-only@example.org', opens: false, clicks: true, links: ['https://example.net/'] });
      expect(clicksOnly.body.openUrl).toBeNull();
      const message = await t.db.trackingMessage.findFirstOrThrow({ where: { messageId: 'clicks-only@example.org' } });
      await fetch(`${t.baseUrl}/api/v1/t/o/${sign('open', message.publicId, 0)}`);
      await new Promise((r) => setTimeout(r, 200));
      expect(await t.db.trackingEvent.count({ where: { trackingMessageId: message.id } })).toBe(0);
    });
  });

  describe('reading tracking', () => {
    it('gives the sender counts for the Sent list and the full picture for one message', async () => {
      const list = await summaries('hana@example.org', ['<opens@example.org>', 'clicks@example.org', 'unknown@example.org', 'plain@example.org']);
      expect(list.status).toBe(200);
      expect(list.body.items.map((i: { messageId: string }) => i.messageId)).toEqual(['opens@example.org', 'clicks@example.org']);
      const opens = list.body.items[0];
      expect(opens).toMatchObject({ messageId: 'opens@example.org', opens: 4, uniqueOpens: 3, clicks: 0 });
      expect(opens.lastEventAt).toMatch(/^\d{4}-\d\d-\d\dT/);

      const one = await detail('hana@example.org', 'clicks@example.org');
      expect(one.status).toBe(200);
      expect(Object.keys(one.body).sort()).toEqual(['clicks', 'events', 'lastEventAt', 'links', 'messageId', 'opens', 'uniqueOpens']);
      expect(one.body).toMatchObject({ messageId: 'clicks@example.org', opens: 0, uniqueOpens: 0, clicks: 2 });
      expect(one.body.links).toEqual([
        { index: 0, url: 'https://example.net/a', clicks: 1 },
        { index: 1, url: 'https://example.net/b?x=1#top', clicks: 1 },
      ]);
      expect(one.body.events.map((e: { kind: string; link?: number }) => [e.kind, e.link])).toEqual([
        ['click', 1],
        ['click', 0],
      ]);
      for (const event of one.body.events) expect(Object.keys(event).sort()).toEqual(['at', 'client', 'kind', 'likelyAutomatic', 'link']);

      const openDetail = (await detail('hana@example.org', 'opens@example.org')).body;
      expect(openDetail.firstOpenAt).toMatch(/^\d{4}-/);
      expect(openDetail.events[0]).not.toHaveProperty('link');
    });

    it('shows a mailbox only the messages it sent itself, in its organisation or any other', async () => {
      for (const other of ['bob@example.org', 'omar@example.com']) {
        expect((await summaries(other, ['opens@example.org', 'clicks@example.org'])).body.items).toEqual([]);
        const res = await detail(other, 'opens@example.org');
        expect(res.status).toBe(404);
        expect((await t.client().get('/internal/tracking/ids', asMailbox(other))).body.messageIds).toEqual([]);
      }
      // The same Message-ID registered by another mailbox is a separate record.
      expect((await register('bob@example.org', { messageId: 'opens@example.org', opens: true, clicks: false })).status).toBe(201);
      expect((await summaries('bob@example.org', ['opens@example.org'])).body.items).toEqual([{ messageId: 'opens@example.org', opens: 0, uniqueOpens: 0, clicks: 0 }]);
      expect((await summaries('hana@example.org', ['opens@example.org'])).body.items[0].opens).toBe(4);
    });

    it('lists the mailbox’s tracked messages, newest first', async () => {
      const res = await t.client().get('/internal/tracking/ids?limit=2', asMailbox('hana@example.org'));
      expect(res.status).toBe(200);
      expect(res.body.messageIds).toHaveLength(2);
      expect((await t.client().get('/internal/tracking/ids?limit=0', asMailbox('hana@example.org'))).status).toBe(400);
    });

    it('refuses too many ids, and every route without the internal token', async () => {
      const many = Array.from({ length: 101 }, (_, i) => `m${i}@example.org`);
      expect((await summaries('hana@example.org', many)).status).toBe(400);
      expect((await t.client().get('/internal/tracking?messageIds=a@example.org')).status).toBe(401);
      expect((await owner.get('/internal/tracking/message?messageId=opens@example.org')).status).toBe(401);
      expect((await t.client().post('/internal/tracking/messages', { messageId: 'x@example.org', opens: true, clicks: true }, { headers: { 'X-Rexo-Internal-Token': 'wrong', 'X-Rexo-Mailbox': 'hana@example.org' } })).status).toBe(401);
    });

    it('emits no events: tracking stays private to the sender', async () => {
      const types = (await t.db.event.findMany({ select: { type: true } })).map((e) => e.type);
      expect(types.filter((type) => /track|open|click/i.test(type))).toEqual([]);
    });
  });

  describe('owner switches', () => {
    it('lets only the owner switch opens and clicks off, separately', async () => {
      const settings = await owner.get('/delivery/settings');
      expect(settings.body).toEqual({ retentionDays: 30, readSignalAllowed: true, clickTrackingAllowed: true });
      const off = await owner.patch('/delivery/settings', { clickTrackingAllowed: false });
      expect(off.body).toEqual({ retentionDays: 30, readSignalAllowed: true, clickTrackingAllowed: false });
      expect((await t.client().get('/internal/tracking/options', asMailbox('hana@example.org'))).body).toEqual({ opens: true, clicks: false });
      expect((await owner.patch('/delivery/settings', { clickTrackingAllowed: 'no' })).status).toBe(400);
    });

    it('with clicks off: nothing is rewritten for new mail, and old links still work but record nothing', async () => {
      const res = await register('hana@example.org', { messageId: 'off@example.org', opens: false, clicks: true, links: ['https://example.net/'] });
      expect(res.body).toEqual({ messageId: 'off@example.org', openUrl: null, links: [] });
      expect(await t.db.trackingMessage.count({ where: { messageId: 'off@example.org' } })).toBe(0);

      const old = await t.db.trackingMessage.findFirstOrThrow({ where: { messageId: 'clicks@example.org' } });
      const before = await t.db.trackingEvent.count({ where: { trackingMessageId: old.id } });
      const followed = await fetch(`${t.baseUrl}/api/v1/t/c/${sign('click', old.publicId, 0)}`, { redirect: 'manual' });
      expect(followed.status).toBe(302);
      await new Promise((r) => setTimeout(r, 200));
      expect(await t.db.trackingEvent.count({ where: { trackingMessageId: old.id } })).toBe(before);
    });

    it('with opens off: no pixel for new mail, and old pixels still answer but record nothing', async () => {
      expect((await owner.patch('/delivery/settings', { readSignalAllowed: false, clickTrackingAllowed: true })).status).toBe(200);
      const res = await register('hana@example.org', { messageId: 'nopixel@example.org', opens: true, clicks: true, links: ['https://example.net/'] });
      expect(res.body.openUrl).toBeNull();
      expect(res.body.links).toHaveLength(1);

      const old = await t.db.trackingMessage.findFirstOrThrow({ where: { messageId: 'opens@example.org', mailboxAddress: 'hana@example.org' } });
      const before = await t.db.trackingEvent.count({ where: { trackingMessageId: old.id } });
      const pixel = await fetch(`${t.baseUrl}/api/v1/t/o/${sign('open', old.publicId, 0)}`);
      expect(pixel.status).toBe(200);
      await new Promise((r) => setTimeout(r, 200));
      expect(await t.db.trackingEvent.count({ where: { trackingMessageId: old.id } })).toBe(before);
      expect((await owner.patch('/delivery/settings', { readSignalAllowed: true })).status).toBe(200);
    });
  });

  describe('admin message trace', () => {
    it('shows the tracking counts on the trace of a tracked message, and none on others', async () => {
      const at = new Date(Date.now() - 5 * 60_000).toISOString();
      const ingest = await t.client().post(
        '/internal/delivery/ingest',
        {
          events: [
            { key: 'a'.repeat(64), queueId: 'ABCDEF0001', messageId: '<opens@example.org>', sender: 'hana@example.org', login: 'hana@example.org', recipient: 'lukas@example.net', status: 'sent', at },
            { key: 'b'.repeat(64), queueId: 'ABCDEF0002', messageId: '<untracked@example.org>', sender: 'hana@example.org', login: 'hana@example.org', recipient: 'lukas@example.net', status: 'sent', at },
          ],
        },
        { headers: { Authorization: `Bearer ${QUEUE_AGENT_TOKEN}` } },
      );
      expect(ingest.status).toBe(200);
      const list = await owner.get('/delivery/messages');
      const tracked = list.body.items.find((m: { queueId: string }) => m.queueId === 'ABCDEF0001');
      const untracked = list.body.items.find((m: { queueId: string }) => m.queueId === 'ABCDEF0002');
      // Bob's record of the same Message-ID is not Hana's message.
      expect(tracked.tracking).toEqual({ opens: 4, uniqueOpens: 3, clicks: 0 });
      expect(untracked.tracking).toBeNull();
      expect((await owner.get(`/delivery/messages/${tracked.id}`)).body.tracking).toEqual({ opens: 4, uniqueOpens: 3, clicks: 0 });
    });

    it('marks an open just after delivery as possibly automatic', async () => {
      const openUrl = (await register('hana@example.org', { messageId: 'delivered@example.org', opens: true, clicks: false })).body.openUrl;
      await age('delivered@example.org');
      const res = await t.client().post(
        '/internal/delivery/ingest',
        { events: [{ key: 'c'.repeat(64), queueId: 'ABCDEF0003', messageId: '<delivered@example.org>', sender: 'hana@example.org', login: 'hana@example.org', recipient: 'lukas@example.net', status: 'sent', at: new Date(Date.now() - 5000).toISOString() }] },
        { headers: { Authorization: `Bearer ${QUEUE_AGENT_TOKEN}` } },
      );
      expect(res.status).toBe(200);
      await visit(openUrl, { ua: BROWSER_UA, ip: '192.0.2.10' });
      const events = await waitFor(() => eventsOf('hana@example.org', 'delivered@example.org'), (e) => e.length === 1, 'the open');
      expect(events[0]).toMatchObject({ client: 'webmail', likelyAutomatic: true });
    });

    it('reports opens to the delivery status as the "opened" signal', async () => {
      const res = await t.client().post('/internal/delivery/status', { messageIds: ['opens@example.org'] }, asMailbox('hana@example.org'));
      expect(res.body.items[0].readSignal.opens).toBe(4);
    });
  });

  describe('retention', () => {
    it('deletes tracking older than the delivery retention period, and that of deleted mailboxes', async () => {
      const service = t.app.get(TrackingService);
      await age('first@example.org', 40 * 24 * 60);
      const ghost = await t.db.trackingMessage.create({
        data: { publicId: 'ghostghostghostghost00', mailboxId: '00000000-0000-4000-8000-000000000000', mailboxAddress: 'gone@example.org', messageId: 'ghost@example.org', trackOpens: true },
      });
      const result = await service.prune();
      expect(result.messages).toBe(2);
      expect(await t.db.trackingMessage.count({ where: { id: ghost.id } })).toBe(0);
      expect(await t.db.trackingMessage.count({ where: { messageId: 'first@example.org' } })).toBe(0);
      expect(await t.db.trackingLink.count({ where: { url: 'http://example.com/' } })).toBe(0);
      expect(await t.db.trackingMessage.count({ where: { messageId: 'opens@example.org' } })).toBe(2);
      expect(await service.prune()).toEqual({ messages: 0, events: 0 });
      const keys = await t.redis.keys('rexo:jobs:tracking.prune:*');
      expect(keys.length).toBeGreaterThan(0);
    });
  });
});

/** The per-address rate limit on the public addresses: clicks get 429, the pixel is always the pixel. */
describe('email tracking rate limits', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: INTERNAL, REXO_RATE_LIMIT_IP_PER_MINUTE: '3' });
  });
  afterAll(async () => {
    await t.close();
  });

  it('limits both addresses per client, and still answers the pixel with the image', async () => {
    const ip = { 'X-Forwarded-For': '203.0.113.77' };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${t.baseUrl}/api/v1/t/c/${'A'.repeat(48)}`, { redirect: 'manual', headers: ip });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3)).toEqual([404, 404, 404]);
    expect(statuses.slice(3)).toEqual([429, 429]);
    const pixel = await fetch(`${t.baseUrl}/api/v1/t/o/${'A'.repeat(48)}`, { headers: ip });
    expect(pixel.status).toBe(200);
    expect(pixel.headers.get('content-type')).toBe('image/gif');
    expect(Buffer.from(await pixel.arrayBuffer()).subarray(0, 6).toString()).toBe(PIXEL_PREFIX);
  });
});
