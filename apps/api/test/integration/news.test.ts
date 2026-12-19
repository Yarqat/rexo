import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOOTSTRAP_TOKEN, type Client, OWNER, startApp, type TestApp } from './harness';

/** Stands in for rexo.email/api/installs. Keeps every request. */
class FakeNews {
  server: Server;
  url = '';
  requests: Array<{ path: string; headers: IncomingMessage['headers']; body: string }> = [];
  status = 204;

  constructor() {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        this.requests.push({ path: req.url ?? '', headers: req.headers, body });
        res.writeHead(this.status);
        res.end();
      });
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

async function waitFor<T>(what: string, check: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function setup(client: Client, releaseNews?: boolean) {
  return client.post('/setup/bootstrap', {
    token: BOOTSTRAP_TOKEN,
    name: OWNER.name,
    email: OWNER.email,
    password: OWNER.password,
    organizationName: 'Example Org',
    ...(releaseNews === undefined ? {} : { releaseNews }),
  });
}

describe('release news sign-up', () => {
  const apps: TestApp[] = [];
  let news: FakeNews;

  beforeAll(async () => {
    news = new FakeNews();
    await news.start();
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    await news.stop();
  });

  it('sends the address and version once when the setup box is ticked, and nothing else', async () => {
    const t = await startApp({ REXO_NEWS_URL: news.url });
    apps.push(t);
    const owner = t.client();
    const res = await setup(owner, true);
    expect(res.status).toBe(201);
    const req = await waitFor('the sign-up', async () => news.requests[0]);
    expect(req.path).toBe('/signup');
    expect(JSON.parse(req.body)).toEqual({ email: OWNER.email, version: 'test-1.2.3' });
    expect(req.headers.cookie).toBeUndefined();
    const state = await waitFor('the stored state', async () => {
      const r = await owner.get('/system/news');
      return r.body.status ? r.body : null;
    });
    expect(state).toMatchObject({ email: OWNER.email, status: 'sent' });
    expect(await t.db.event.findFirst({ where: { type: 'system.release_news_signed_up' } })).toBeTruthy();
    expect(news.requests).toHaveLength(1);
  });

  it('sends nothing when the box is unticked or left out', async () => {
    news.requests = [];
    for (const choice of [false, undefined]) {
      const t = await startApp({ REXO_NEWS_URL: news.url });
      apps.push(t);
      const owner = t.client();
      expect((await setup(owner, choice)).status).toBe(201);
      await new Promise((r) => setTimeout(r, 300));
      expect((await owner.get('/system/news')).body).toEqual({ email: null, at: null, status: null });
    }
    expect(news.requests).toHaveLength(0);
  });

  it('never holds up setup when rexo.email cannot be reached, and tries only once', async () => {
    // The harness points sign-ups at a closed port.
    const t = await startApp();
    apps.push(t);
    const owner = t.client();
    expect((await setup(owner, true)).status).toBe(201);
    const event = await waitFor('the event', async () => t.db.event.findFirst({ where: { type: 'system.release_news_failed' } }));
    expect(event.data).toMatchObject({ email: OWNER.email, reason: 'rexo.email could not be reached.' });
    expect((await owner.get('/system/news')).body).toMatchObject({ email: OWNER.email, status: 'failed' });
    await new Promise((r) => setTimeout(r, 300));
    expect(await t.db.event.count({ where: { type: { startsWith: 'system.release_news' } } })).toBe(1);
  });

  it('lets the owner sign up later from the admin panel', async () => {
    news.requests = [];
    news.status = 204;
    const t = await startApp({ REXO_NEWS_URL: news.url });
    apps.push(t);
    const owner = await t.bootstrap();
    const res = await owner.post('/system/news');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: OWNER.email, status: 'sent' });
    expect(JSON.parse(news.requests[0]!.body)).toEqual({ email: OWNER.email, version: 'test-1.2.3' });
    // rexo.email refusing it is reported, not thrown.
    news.status = 500;
    expect((await owner.post('/system/news')).body.status).toBe('failed');
    expect(await t.db.auditEvent.count({ where: { action: 'system.release_news_signup' } })).toBe(2);

    const org = (await owner.get('/organizations')).body.items[0];
    await owner.post('/admins', { email: 'ada@example.org', name: 'Ada', password: 'org-admin-password-1', roles: [{ role: 'org_admin', organizationId: org.id }] });
    const ada = t.client();
    await ada.login('ada@example.org', 'org-admin-password-1');
    expect((await ada.get('/system/news')).status).toBe(403);
    expect((await ada.post('/system/news')).status).toBe(403);
  });
});
