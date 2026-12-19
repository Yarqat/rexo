import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setLogSilent } from '../../src/common/logger';
import { BOOTSTRAP_TOKEN, type Client, OWNER, startApp, type TestApp } from './harness';

describe('rate limits', () => {
  let t: TestApp;
  let owner: Client;
  let token: string;

  beforeAll(async () => {
    t = await startApp({
      REXO_RATE_LIMIT_IP_PER_MINUTE: '12',
      REXO_RATE_LIMIT_TOKEN_PER_MINUTE: '3',
      REXO_RATE_LIMIT_AUTH_PER_MINUTE: '2',
    });
    owner = await t.bootstrap();
    token = (await owner.post('/api-tokens', { name: 'limited', currentPassword: OWNER.password }, { allowSecrets: true })).body.token;
  });
  afterAll(async () => {
    await t.close();
  });

  it('limits requests per IP address and says when to retry', async () => {
    const c = t.client('198.51.100.50');
    const first = await c.get('/health');
    expect(first.status).toBe(200);
    expect(first.headers.get('ratelimit-limit')).toBe('12');
    expect(first.headers.get('ratelimit-remaining')).toBe('11');
    for (let i = 0; i < 11; i += 1) expect((await c.get('/health')).status).toBe(200);
    const limited = await c.get('/health');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(limited.body.error.requestId).toBeTruthy();
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another address is not affected.
    expect((await t.client('198.51.100.51').get('/health')).status).toBe(200);
  });

  it('counts IPv6 clients by their /64, so changing address inside it does not reset the limit', async () => {
    for (let i = 1; i <= 12; i += 1) {
      expect((await t.client(`2001:db8:5:7::${i.toString(16)}`).get('/health')).status).toBe(200);
    }
    const limited = await t.client('2001:db8:5:7:ffff:1:2:3').get('/health');
    expect(limited.status).toBe(429);
    // The neighbouring /64 is someone else.
    expect((await t.client('2001:db8:5:8::1').get('/health')).status).toBe(200);
  });

  it('limits sign-in and setup attempts more tightly', async () => {
    const c = t.client('198.51.100.52');
    expect((await c.login('nobody@example.org', 'wrong-password-1')).status).toBe(401);
    expect((await c.post('/setup/bootstrap', { token: 'x', name: 'x', email: 'x@example.org', password: 'x', organizationName: 'x' })).status).toBe(409);
    const third = await c.login(OWNER.email, OWNER.password);
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('rate_limited');
    // Other endpoints from the same address still work.
    expect((await c.get('/health')).status).toBe(200);
  });

  it('limits requests per API token, whatever address they come from', async () => {
    for (let i = 0; i < 3; i += 1) {
      const script = t.client(`198.51.100.${60 + i}`);
      script.bearer = token;
      expect((await script.get('/auth/me')).status).toBe(200);
    }
    const script = t.client('198.51.100.70');
    script.bearer = token;
    const limited = await script.get('/auth/me');
    expect(limited.status).toBe(429);
    expect(limited.body.error.message).toMatch(/API token/);
    // The same administrator's browser session is not held back by the token's limit.
    const browser = t.client('198.51.100.71');
    browser.cookies = new Map(owner.cookies);
    expect((await browser.get('/auth/me')).status).toBe(200);
  });
});

describe('logs and oversized input', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(async () => {
    setLogSilent(true);
    await t.close();
  });

  it('writes a JSON access line with the request id and never a password, token or cookie', async () => {
    const lines: string[] = [];
    const capture = (chunk: unknown): boolean => {
      lines.push(String(chunk));
      return true;
    };
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    setLogSilent(false);
    const seen = { sessionCookie: '', apiToken: '', requestId: null as string | null };
    try {
      const owner = t.client();
      const boot = await owner.post('/setup/bootstrap', {
        token: BOOTSTRAP_TOKEN,
        name: OWNER.name,
        email: OWNER.email,
        password: OWNER.password,
        organizationName: 'Example Org',
      });
      seen.requestId = boot.headers.get('x-request-id');
      seen.sessionCookie = owner.cookies.get('rexo_session') ?? '';
      await t.client().login(OWNER.email, 'a-wrong-password-77');
      await owner.get('/organizations?q=a-secret-search-term');
      const orgId = (await owner.get('/organizations')).body.items[0].id;
      const domain = await owner.post('/domains', { organizationId: orgId, name: 'example.org' });
      await owner.post('/mailboxes', { domainId: domain.body.id, localPart: 'hana', password: 'mailbox-password-55' });
      seen.apiToken = (await owner.post('/api-tokens', { name: 'logged', currentPassword: OWNER.password }, { allowSecrets: true })).body.token;
      const script = t.client();
      script.bearer = seen.apiToken;
      await script.get('/auth/me');
      // Give the 'finish' handlers a moment to write.
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      setLogSilent(true);
      out.mockRestore();
      err.mockRestore();
    }

    const all = lines.join('');
    expect(lines.length).toBeGreaterThan(5);
    const access = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'request');
    expect(access.find((l) => l.requestId === seen.requestId)).toMatchObject({ method: 'POST', path: '/api/v1/setup/bootstrap', status: 201 });
    for (const secret of [OWNER.password, 'a-wrong-password-77', 'mailbox-password-55', BOOTSTRAP_TOKEN, seen.sessionCookie, seen.apiToken, 'a-secret-search-term', '$argon2', '$2b$']) {
      expect(secret.length).toBeGreaterThan(3);
      expect(all).not.toContain(secret);
    }
  });

  it('refuses a body larger than 100 kB with the standard error shape', async () => {
    const res = await t.client().post('/auth/login', { email: 'a@example.org', password: 'x'.repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });

  it('ignores a form post, so a cross-site form cannot sign anyone in', async () => {
    const res = await fetch(`${t.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `email=${encodeURIComponent(OWNER.email)}&password=${encodeURIComponent(OWNER.password)}`,
    });
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unsupported_media_type');
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});
