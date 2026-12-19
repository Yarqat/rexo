import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CampaignActivity } from '../../src/campaigns/activity.service';
import { PUBLIC_IP, type Client, startApp, type TestApp, verifyDomain } from './harness';
import { decodeQp, headerOf, SmtpSink } from './smtp-sink';

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const APPLE_MAIL = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const GMAIL_PROXY = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
const SCANNER = 'Mozilla/5.0 (compatible; Barracuda Sentinel link protection)';
const HOUR = 3_600_000;

describe('campaign reports and analytics', () => {
  let t: TestApp;
  let sink: SmtpSink;
  let owner: Client;
  let adminB: Client;
  let manager: Client;
  let orgA: string;
  let sendingId: string;
  let listId: string;
  let campaignId: string;
  const people: Record<string, string> = {};
  /** Public paths in each person's message. */
  const urls: Record<string, { open: string; clicks: string[]; web: string; body: string; unsubscribe: string }> = {};

  const publicUrl = (path: string): string => `${t.baseUrl}/api/v1/public/campaigns/${path}`;
  const hit = (path: string, init: { ua?: string; ip?: string; method?: string } = {}) =>
    fetch(publicUrl(path), {
      method: init.method ?? 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': init.ua ?? CHROME, ...(init.ip ? { 'X-Forwarded-For': init.ip } : {}) },
    });
  const filterTotal = async (filter: string, client: Client = owner): Promise<number> => {
    const res = await client.get(`/campaigns/${campaignId}/activity?filter=${filter}&pageSize=100`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.total;
  };
  async function csv(client: Client, query = ''): Promise<{ status: number; text: string; type: string | null }> {
    const res = await fetch(`${t.baseUrl}/api/v1/campaigns/${campaignId}/activity/export${query}`, {
      headers: { Cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    return { status: res.status, text: await res.text(), type: res.headers.get('content-type') };
  }

  beforeAll(async () => {
    sink = new SmtpSink();
    await sink.start();
    t = await startApp({ REXO_CAMPAIGNS_SMTP_ADDR: sink.addr, REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    const orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    await owner.post('/admins', { email: 'admin@bravo.example.com', name: 'Bravo admin', password: 'bravo-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgB }] });
    adminB = t.client();
    expect((await adminB.login('admin@bravo.example.com', 'bravo-admin-pass-1')).status).toBe(200);
    const access = await owner.post('/campaign-access', { signIn: 'separate', email: 'carl@agency.example', name: 'Carl Agency', password: 'carl-password-1', organizationId: orgA });
    expect(access.status, JSON.stringify(access.body)).toBe(201);
    manager = t.client();
    expect((await manager.login('carl@agency.example', 'carl-password-1')).status).toBe(200);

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

    listId = (await owner.post('/campaign-lists', { name: 'Newsletter', sendingDomainId: sendingId, fromName: 'Example News', postalAddress: '1 Example Street' })).body.id;
    for (const [key, email, name] of [
      ['ana', 'ana@example.com', 'Ana'],
      ['ben', 'ben@gmail.com', 'Ben'],
      ['cleo', 'cleo@icloud.com', 'Cleo'],
      ['dan', 'dan@outlook.com', 'Dan'],
      ['eve', 'eve@example.net', 'Eve'],
      ['fay', 'fay@example.org', 'Fay'],
    ] as const) {
      const res = await owner.post(`/campaign-lists/${listId}/subscribers`, { email, name, consentNote: 'Signed up at the shop', consentConfirmed: true });
      expect(res.status).toBe(201);
      people[key] = res.body.id;
    }

    const campaign = await owner.post('/campaigns', {
      name: 'December news',
      listId,
      sendingDomainId: sendingId,
      subject: 'News for {{ first_name | you }}',
      fromLocalPart: 'news',
      trackOpens: true,
      trackClicks: true,
      html: '<html><body><p>Hi {{ first_name | there }},</p><p><a href="https://example.com/a">A</a> <a href="https://example.com/b">B</a> <a href="https://example.com/c">C</a></p></body></html>',
    });
    expect(campaign.status, JSON.stringify(campaign.body)).toBe(201);
    expect(campaign.body.webVersionLink).toBe(true);
    campaignId = campaign.body.id;
    expect((await owner.post(`/campaigns/${campaignId}/schedule`, {})).status).toBe(200);
    await until(async () => (await t.db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status === 'sent', 'the campaign to be sent');
    // Sent an hour ago, so nothing below counts as "too soon" unless a test says so.
    await t.db.campaignMessage.updateMany({ where: { campaignId }, data: { sentAt: new Date(Date.now() - HOUR) } });

    for (const m of sink.messages) {
      const body = decodeQp(m.data);
      const key = Object.keys(people).find((k) => m.to.startsWith(`${k}@`));
      if (!key) continue;
      urls[key] = {
        body,
        open: /\/api\/v1\/public\/campaigns\/(o\/[0-9a-f]+\.gif)/.exec(body)![1]!,
        clicks: [...body.matchAll(/\/api\/v1\/public\/campaigns\/(c\/[0-9a-f]+\/\d+)/g)].map((x) => x[1]!).filter((v, i, a) => a.indexOf(v) === i),
        web: /\/api\/v1\/public\/campaigns\/(v\/[0-9a-f]+)/.exec(body)![1]!,
        unsubscribe: /<(https:[^>]+)>/.exec(headerOf(m.data, 'List-Unsubscribe')!)![1]!.replace('https://mail.example.org', t.baseUrl),
      };
    }
  });

  afterAll(async () => {
    await t.close();
    await sink.stop();
  });

  describe('recording opens and clicks', () => {
    it('puts a personal "View in browser" link at the top of each message', () => {
      expect(Object.keys(urls).sort()).toEqual(['ana', 'ben', 'cleo', 'dan', 'eve', 'fay']);
      const ana = urls.ana!;
      expect(ana.body.indexOf('View in browser')).toBeLessThan(ana.body.indexOf('Hi Ana'));
      expect(ana.web).not.toBe(urls.ben!.web);
      expect(ana.clicks).toHaveLength(3);
    });

    it('records events and flags machine opens and clicks', async () => {
      // Ana opens in Apple Mail and clicks two links like a person.
      expect((await hit(urls.ana!.open, { ua: APPLE_MAIL })).status).toBe(200);
      expect((await hit(urls.ana!.clicks[0]!)).status).toBe(302);
      expect((await hit(urls.ana!.clicks[1]!)).status).toBe(302);
      // Ben reads in Gmail: the image proxy fetches when he opens, an hour after sending.
      await hit(urls.ben!.open, { ua: GMAIL_PROXY });
      // Cleo's Apple Mail Privacy Protection fetches the image from Apple's network.
      await hit(urls.cleo!.open, { ua: 'Mozilla/5.0', ip: '17.58.1.20' });
      // Dan's company scanner opens and clicks every link at once.
      await hit(urls.dan!.open, { ua: SCANNER });
      await Promise.all(urls.dan!.clicks.map((c) => hit(c, { ua: CHROME })));
      // Eve: the image is fetched seconds after delivery, and a link checker sends HEAD.
      await t.db.campaignMessage.updateMany({ where: { campaignId, email: 'eve@example.net' }, data: { sentAt: new Date() } });
      await hit(urls.eve!.open, { ua: CHROME });
      await t.db.campaignMessage.updateMany({ where: { campaignId, email: 'eve@example.net' }, data: { sentAt: new Date(Date.now() - HOUR) } });
      expect((await hit(urls.eve!.clicks[2]!, { method: 'HEAD' })).status).toBe(302);

      const events = await t.db.campaignEvent.findMany({ where: { campaignId }, include: { message: { select: { email: true } } } });
      expect(events).toHaveLength(11);
      const of = (email: string, type: string) => events.filter((e) => e.message.email === email && e.type === type);
      expect(of('ana@example.com', 'open')[0]).toMatchObject({ client: 'apple_mail', os: 'macos', machine: false });
      expect(of('ana@example.com', 'click').map((e) => e.machine)).toEqual([false, false]);
      expect(of('ana@example.com', 'click')[0]).toMatchObject({ client: 'browser', os: 'windows' });
      expect(of('ben@gmail.com', 'open')[0]).toMatchObject({ client: 'gmail', machine: false });
      expect(of('cleo@icloud.com', 'open')[0]).toMatchObject({ client: 'apple_mail', machine: true, machineReason: 'apple_privacy' });
      expect(of('dan@outlook.com', 'open')[0]).toMatchObject({ machine: true, machineReason: 'scanner' });
      expect(of('dan@outlook.com', 'click').map((e) => e.machineReason)).toEqual(['burst', 'burst', 'burst']);
      expect(of('eve@example.net', 'open')[0]).toMatchObject({ machine: true, machineReason: 'too_soon' });
      expect(of('eve@example.net', 'click')[0]).toMatchObject({ machine: true, machineReason: 'scanner' });
      // Nothing about the address or user agent itself is stored.
      expect(JSON.stringify(events, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toMatch(/17\.58|Barracuda|Mozilla/);
      const ana = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId, email: 'ana@example.com' } });
      expect(ana).toMatchObject({ openCount: 1, clickCount: 2 });
      expect(ana.lastOpenedAt).not.toBeNull();
    });
  });

  describe('the report', () => {
    it('separates likely human opens and clicks from machines', async () => {
      const res = await owner.get(`/campaigns/${campaignId}/analytics`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const r = res.body;
      expect(r.summary).toMatchObject({ recipients: 6, sent: 6, failed: 0, unsubscribed: 0 });
      expect(r.summary.opens).toEqual({ unique: 5, total: 5, likelyHuman: 2, machine: 3, machineByReason: { apple_privacy: 1, scanner: 1, too_soon: 1 } });
      expect(r.summary.clicks).toEqual({ unique: 3, total: 6, likelyHuman: 1, machine: 4, machineByReason: { burst: 3, scanner: 1 } });
      expect(r.hourly).toHaveLength(48);
      expect(r.hourly.reduce((n: number, p: { opens: number }) => n + p.opens, 0)).toBe(2);
      expect(r.hourly.reduce((n: number, p: { clicks: number }) => n + p.clicks, 0)).toBe(2);
      expect(r.daily.length).toBeGreaterThanOrEqual(1);
      expect(r.links.map((l: { url: string; clicks: number; humanClicks: number; uniqueClickers: number }) => [l.url, l.clicks, l.humanClicks, l.uniqueClickers])).toEqual([
        ['https://example.com/a', 2, 1, 1],
        ['https://example.com/b', 2, 1, 1],
        ['https://example.com/c', 2, 0, 0],
      ]);
      const clients = Object.fromEntries(r.clients.map((c: { key: string; people: number }) => [c.key, c.people]));
      expect(clients).toMatchObject({ apple_mail: 2, gmail: 1 });
      expect(clients.unknown ?? 0).toBe(0);
      const providers = Object.fromEntries(r.providers.map((p: { provider: string; sent: number }) => [p.provider, p.sent]));
      expect(providers).toEqual({ gmail: 1, outlook: 1, yahoo: 0, icloud: 1, other: 3 });
      expect(r.retentionDays).toBe(30);
    });

    it('labels each link with its share of clicks on the click map', async () => {
      const res = await owner.get(`/campaigns/${campaignId}/click-map`);
      expect(res.status).toBe(200);
      expect(res.body.html).toContain('33%');
      expect(res.body.html).toContain('href="https://example.com/a"');
      expect(res.body.html).not.toContain('/o/');
    });
  });

  describe('web version', () => {
    it('shows the person their own copy, without tracking, and counts the view', async () => {
      const res = await hit(urls.ana!.web, { ua: CHROME });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-security-policy')).toMatch(/sandbox/);
      expect(res.headers.get('content-security-policy')).not.toMatch(/script-src/);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const html = await res.text();
      expect(html).toContain('Hi Ana');
      expect(html).toContain('/public/campaigns/unsubscribe/');
      expect(html).not.toMatch(/\/public\/campaigns\/o\//);
      expect(html).not.toMatch(/\/public\/campaigns\/c\//);
      expect(html).toContain('href="https://example.com/a"');
      // A link checker's HEAD is kept as an event but not counted as a view.
      await hit(urls.ana!.web, { method: 'HEAD' });
      const ana = await t.db.campaignMessage.findFirstOrThrow({ where: { campaignId, email: 'ana@example.com' } });
      expect(ana.webViews).toBe(1);
      expect(await t.db.campaignEvent.count({ where: { messageId: ana.id, type: 'web_view' } })).toBe(2);
      expect(await filterTotal('web_viewed')).toBe(1);
    });

    it('refuses made-up addresses and explains the test link', async () => {
      const forged = urls.ana!.web.slice(0, -1) + (urls.ana!.web.endsWith('0') ? '1' : '0');
      expect((await hit(forged)).status).toBe(404);
      expect((await hit('v/test')).status).toBe(200);
      expect((await hit('v/not-a-token!')).status).toBe(404);
    });

    it('shows the generic version once the address is suppressed or the person deleted', async () => {
      await owner.post('/campaign-suppressions', { organizationId: orgA, email: 'fay@example.org' });
      const fay = await (await hit(urls.fay!.web)).text();
      expect(fay).toContain('Hi there');
      expect(fay).not.toContain('Fay');
      expect((await owner.delete(`/campaign-subscribers/${people.eve}`)).status).toBe(200);
      const eve = await hit(urls.eve!.web);
      expect(eve.status).toBe(200);
      const text = await eve.text();
      expect(text).toContain('Hi there');
      expect(text).not.toContain('Eve');
    });
  });

  describe('recipients', () => {
    beforeAll(async () => {
      // Ben unsubscribes; Dan reports spam; Cleo's address bounces; one message failed.
      expect((await fetch(urls.ben!.unsubscribe, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(200);
      await t.db.campaignMessage.updateMany({ where: { campaignId, email: 'dan@outlook.com' }, data: { complainedAt: new Date() } });
      await t.db.campaignSubscriber.update({ where: { id: people.dan }, data: { name: '=HYPERLINK("http://x.example")' } });
      await t.db.campaignMessage.updateMany({ where: { campaignId, email: 'cleo@icloud.com' }, data: { delivery: 'bounced', bounceType: 'hard', bouncedAt: new Date() } });
      await t.db.campaignMessage.create({ data: { campaignId, organizationId: orgA, email: 'zed@example.com', provider: 'other', status: 'failed', detail: 'Refused' } });
    });

    it('filters by what people did', async () => {
      const expected: Record<string, number> = {
        opened: 5,
        not_opened: 1,
        clicked: 3,
        not_clicked: 3,
        bounced: 1,
        hard_bounced: 1,
        soft_bounced: 0,
        unsubscribed: 1,
        complained: 1,
        failed: 1,
        sent: 6,
        delivered: 0,
        queued: 0,
        held: 0,
        skipped: 0,
      };
      for (const [filter, total] of Object.entries(expected)) expect(await filterTotal(filter), filter).toBe(total);
      expect((await owner.get(`/campaigns/${campaignId}/activity?filter=everything`)).status).toBe(400);
    });

    it('lists what each person did, with search and paging', async () => {
      const all = await owner.get(`/campaigns/${campaignId}/activity?pageSize=2&page=1`);
      expect(all.body).toMatchObject({ total: 7, page: 1, pageSize: 2 });
      expect(all.body.items).toHaveLength(2);
      const search = (await owner.get(`/campaigns/${campaignId}/activity?q=gmail`)).body;
      expect(search.items.map((r: { email: string }) => r.email)).toEqual(['ben@gmail.com']);
      expect(search.items[0]).toMatchObject({ state: 'unsubscribed', name: 'Ben', subscriberId: people.ben });
      const rows = (await owner.get(`/campaigns/${campaignId}/activity?pageSize=100`)).body.items as Array<Record<string, any>>;
      const by = (email: string) => rows.find((r) => r.email === email)!;
      expect(by('ana@example.com')).toMatchObject({ state: 'clicked', opens: 1, clicks: 2, webViews: 1, machineOpensOnly: false });
      expect(by('ana@example.com').links.sort()).toEqual(['https://example.com/a', 'https://example.com/b']);
      expect(by('cleo@icloud.com')).toMatchObject({ state: 'bounced_hard', machineOpensOnly: true });
      expect(by('dan@outlook.com')).toMatchObject({ state: 'complained', links: [], machineClicksOnly: true });
      expect(by('ana@example.com').machineClicksOnly).toBe(false);
      expect(by('eve@example.net')).toMatchObject({ subscriberId: null, name: '' });
      expect(by('zed@example.com')).toMatchObject({ state: 'failed' });
    });

    it('exports a CSV that a spreadsheet cannot run, and records the export', async () => {
      const all = await csv(owner);
      expect(all.status).toBe(200);
      expect(all.type).toMatch(/text\/csv/);
      const lines = all.text.trim().split('\r\n');
      expect(lines[0]).toMatch(/^email,name,status,/);
      expect(lines).toHaveLength(8);
      expect(all.text).toContain(`dan@outlook.com,"'=HYPERLINK(""http://x.example"")"`);
      const opened = await csv(owner, '?filter=opened');
      expect(opened.text.trim().split('\r\n')).toHaveLength(6);
      const search = await csv(owner, '?q=ana');
      expect(search.text.trim().split('\r\n')[1]).toMatch(/^ana@example\.com,Ana,clicked,/);
      expect(await t.db.auditEvent.count({ where: { action: 'campaigns.campaign.export', targetId: campaignId } })).toBe(3);
    });
  });

  describe('segments from the report', () => {
    it('saves who did not click as a segment of the list', async () => {
      const res = await owner.post(`/campaigns/${campaignId}/report-segments`, { name: 'Did not click December', activity: 'not_clicked' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.conditions).toEqual([{ field: 'campaign', op: 'not_clicked', value: campaignId }]);
      // Ben unsubscribed and Fay is suppressed; Cleo is still subscribed.
      expect(res.body.count).toBe(1);
      const opened = await owner.post(`/campaigns/${campaignId}/report-segments`, { name: 'Opened December', activity: 'opened' });
      expect(opened.body.count).toBe(3); // Ana, Cleo, Dan (Ben unsubscribed, Eve deleted)
    });

    it('checks the campaign condition like any other', async () => {
      const bad = await owner.post(`/campaign-lists/${listId}/segments/count`, { match: 'all', conditions: [{ field: 'campaign', op: 'opened', value: '00000000-0000-4000-8000-000000000000' }] });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields.conditions).toMatch(/campaign/);
      expect((await owner.post(`/campaign-lists/${listId}/segments/count`, { match: 'all', conditions: [{ field: 'campaign', op: 'opened', value: 'nope' }] })).status).toBe(400);
      expect((await owner.post(`/campaigns/${campaignId}/report-segments`, { name: 'X', activity: 'loved' })).status).toBe(400);
    });
  });

  describe('overview and profile', () => {
    it('adds up the last 30 days', async () => {
      const res = await owner.get(`/campaign-analytics?organizationId=${orgA}&days=30`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const o = res.body;
      expect(o.totals).toEqual({ campaigns: 1, sent: 6, delivered: 0, openTracked: 6, opened: 5, clickTracked: 6, clicked: 3, unsubscribed: 1, bounced: 1, complained: 1 });
      expect(o.daily).toHaveLength(30);
      expect(o.daily.reduce((n: number, d: { sent: number }) => n + d.sent, 0)).toBe(6);
      expect(o.daily.reduce((n: number, d: { opened: number }) => n + d.opened, 0)).toBe(5);
      const list = o.lists.find((l: { listId: string }) => l.listId === listId);
      expect(list).toMatchObject({ joined: 5, unsubscribed: 1, subscribed: 4 });
      expect(list.days).toHaveLength(30);
      expect(o.providers.find((p: { provider: string }) => p.provider === 'icloud')).toMatchObject({ sent: 1 });
      expect(o.campaigns.map((c: { id: string }) => c.id)).toEqual([campaignId]);
      expect((await owner.get('/campaign-analytics?days=2')).status).toBe(400);
    });

    it('shows one person with consent, lists, segments and every event', async () => {
      const res = await owner.get(`/campaign-subscribers/${people.ana}/profile`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ email: 'ana@example.com', name: 'Ana', suppression: null, totals: { campaigns: 1, opened: 1, clicked: 1, workflowMessages: 0 } });
      expect(res.body.consent).toMatchObject({ listName: 'Newsletter', source: 'manual', note: 'Signed up at the shop' });
      expect(res.body.lists).toEqual([expect.objectContaining({ listId, status: 'subscribed' })]);
      expect(res.body.segments.map((s: { name: string }) => s.name)).toEqual(['Opened December']);
      const activity = (await owner.get(`/campaign-subscribers/${people.ana}/activity`)).body;
      const types = activity.items.map((i: { type: string }) => i.type);
      expect(types).toEqual(expect.arrayContaining(['sent', 'opened', 'clicked', 'web_view']));
      expect(activity.items.find((i: { type: string; detail: string }) => i.type === 'clicked' && i.detail === 'https://example.com/a')).toMatchObject({ source: 'campaign', sourceId: campaignId, sourceName: 'December news' });
      const times = activity.items.map((i: { at: string }) => new Date(i.at).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      const ben = (await owner.get(`/campaign-subscribers/${people.ben}/profile`)).body;
      expect(ben.suppression).toMatchObject({ reason: 'unsubscribed' });
      expect(ben.lists[0].status).toBe('unsubscribed');
    });
  });

  describe('who may see it', () => {
    it('keeps other organisations out, everywhere', async () => {
      expect((await adminB.get(`/campaigns/${campaignId}/analytics`)).status).toBe(404);
      expect((await adminB.get(`/campaigns/${campaignId}/activity`)).status).toBe(404);
      expect((await adminB.get(`/campaigns/${campaignId}/click-map`)).status).toBe(404);
      expect((await csv(adminB)).status).toBe(404);
      expect((await adminB.post(`/campaigns/${campaignId}/report-segments`, { name: 'X', activity: 'opened' })).status).toBe(404);
      expect((await adminB.get(`/campaign-subscribers/${people.ana}/profile`)).status).toBe(404);
      expect((await adminB.get(`/campaign-subscribers/${people.ana}/activity`)).status).toBe(404);
      const theirs = (await adminB.get('/campaign-analytics')).body;
      expect(theirs.totals.campaigns).toBe(0);
      expect(theirs.lists).toEqual([]);
      expect((await adminB.get(`/campaign-analytics?organizationId=${orgA}`)).body.totals.campaigns).toBe(0);
    });

    it('gives campaign managers the reports of their organisation', async () => {
      expect((await manager.get(`/campaigns/${campaignId}/analytics`)).status).toBe(200);
      expect(await filterTotal('opened', manager)).toBe(5);
      expect((await csv(manager)).status).toBe(200);
      expect((await manager.get('/campaign-analytics')).body.totals.campaigns).toBe(1);
      expect((await manager.get(`/campaign-subscribers/${people.ana}/profile`)).status).toBe(200);
      expect((await manager.post(`/campaigns/${campaignId}/report-segments`, { name: 'Clicked December', activity: 'clicked' })).status).toBe(201);
    });
  });

  describe('retention', () => {
    it('deletes old detail but keeps the totals', async () => {
      const activity = t.app.get(CampaignActivity);
      expect(await activity.prune(new Date(Date.now() + 400 * 86_400_000))).toBeGreaterThan(0);
      expect(await t.db.campaignEvent.count({ where: { campaignId } })).toBe(0);
      const r = (await owner.get(`/campaigns/${campaignId}/analytics`)).body;
      expect(r.summary.opens).toMatchObject({ unique: 5, total: 5, likelyHuman: 5, machine: 0 });
      const anaActivity = (await owner.get(`/campaign-subscribers/${people.ana}/activity`)).body.items.map((i: { type: string }) => i.type);
      expect(anaActivity).toEqual(expect.arrayContaining(['opened', 'clicked']));
    });
  });
});
