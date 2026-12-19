import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPendingDomain, type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';

/** Webmail's calls to /api/v1/internal/* (see InternalGuard). */
describe('internal API for webmail', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let hana: { id: string; domainId: string };

  const call = (mailbox: string | null, token: string | null = TOKEN, extra: Record<string, string> = {}) =>
    t.client().get('/internal/me', {
      headers: {
        ...(token !== null ? { 'X-Rexo-Internal-Token': token } : {}),
        ...(mailbox !== null ? { 'X-Rexo-Mailbox': mailbox } : {}),
        ...extra,
      },
    });

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;

    const domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    hana = (
      await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'hana', displayName: 'Hana Example', password: PASSWORD, quotaMb: 2048 })
    ).body;
    const off = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'off', password: PASSWORD })).body;
    expect((await owner.patch(`/mailboxes/${off.id}`, { canLogin: false })).status).toBe(200);
    // Sending switched off still lets the mailbox sign in, so webmail keeps working.
    const quiet = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'quiet', password: PASSWORD })).body;
    expect((await owner.patch(`/mailboxes/${quiet.id}`, { canSend: false })).status).toBe(200);

    const pending = await addPendingDomain(t, owner, { organizationId: orgA, name: 'pending.example.org' });
    await owner.post('/mailboxes', { domainId: pending.id, localPart: 'early', password: PASSWORD });

    const domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'omar', password: PASSWORD });
    expect((await owner.patch(`/organizations/${orgB}`, { suspended: true })).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
  });

  it('refuses a request without the token', async () => {
    const res = await call('hana@example.org', null);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_internal_token');
  });

  it('refuses a wrong token, including one that differs only at the end', async () => {
    for (const token of ['wrong', `${TOKEN.slice(0, -1)}x`, `${TOKEN}x`, '']) {
      const res = await call('hana@example.org', token);
      expect(res.status, token).toBe(401);
      expect(res.body.error.code).toBe('invalid_internal_token');
    }
  });

  it('refuses a request that does not name a mailbox', async () => {
    for (const mailbox of [null, '', 'not-an-address', 'a b@example.org']) {
      const res = await call(mailbox);
      expect(res.status, String(mailbox)).toBe(401);
      expect(res.body.error.code).toBe('mailbox_required');
    }
  });

  it('refuses a mailbox that does not exist', async () => {
    const res = await call('nobody@example.org');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('mailbox_unavailable');
  });

  it('refuses a mailbox whose sign-in is switched off', async () => {
    const res = await call('off@example.org');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('mailbox_unavailable');
  });

  it('refuses a mailbox on a domain that is not verified yet', async () => {
    const res = await call('early@pending.example.org');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('mailbox_unavailable');
  });

  it('refuses a mailbox in a suspended organisation, and admits it again once restored', async () => {
    expect((await call('omar@example.com')).status).toBe(403);
    expect((await owner.patch(`/organizations/${orgB}`, { suspended: false })).status).toBe(200);
    expect((await call('omar@example.com')).status).toBe(200);
    expect((await owner.patch(`/organizations/${orgB}`, { suspended: true })).status).toBe(200);
  });

  it('returns the mailbox actor with display name and quota', async () => {
    const res = await call('Hana@Example.org');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      address: 'hana@example.org',
      mailboxId: hana.id,
      domainId: hana.domainId,
      organizationId: orgA,
      displayName: 'Hana Example',
      quotaMb: 2048,
      usedMb: null,
      usageUpdatedAt: null,
    });
  });

  it('admits a mailbox whose sending is switched off', async () => {
    expect((await call('quiet@example.org')).status).toBe(200);
  });

  it('ignores an admin session: the token is the only way in', async () => {
    const res = await owner.get('/internal/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_internal_token');
    // And the token does not open admin routes.
    const admin = await t.client().get('/organizations', { headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': 'hana@example.org' } });
    expect(admin.status).toBe(401);
  });

  it('is left out of the public OpenAPI document', async () => {
    const res = await t.client().get('/openapi.json');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.paths).filter((p) => p.includes('internal'))).toEqual([]);
  });
});

describe('internal API without a configured token', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: '' });
    await t.bootstrap();
  });
  afterAll(async () => {
    await t.close();
  });

  it('refuses every call, whatever token is sent', async () => {
    for (const token of ['', TOKEN]) {
      const res = await t.client().get('/internal/me', { headers: { 'X-Rexo-Internal-Token': token, 'X-Rexo-Mailbox': 'hana@example.org' } });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('internal_api_unavailable');
    }
  });
});

describe('internal API rate limit', () => {
  let t: TestApp;

  beforeAll(async () => {
    // Setup below makes 7 requests from the owner's address, within its per-IP budget of 8.
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN, REXO_RATE_LIMIT_TOKEN_PER_MINUTE: '3', REXO_RATE_LIMIT_IP_PER_MINUTE: '8' });
    const owner = await t.bootstrap();
    const org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.net' })).body;
    await verifyDomain(t, owner, domain);
    for (const localPart of ['one', 'two', 'three']) {
      expect((await owner.post('/mailboxes', { domainId: domain.id, localPart, password: PASSWORD })).status).toBe(201);
    }
  });
  afterAll(async () => {
    await t.close();
  });

  it('limits per mailbox, not per address, since every webmail user shares one', async () => {
    const as = (mailbox: string) =>
      t.client('203.0.113.25').get('/internal/me', { headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });
    for (let i = 0; i < 3; i++) expect((await as('one@example.net')).status).toBe(200);
    const limited = await as('one@example.net');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    // Ten calls from one address in all, past its per-IP budget of 8: other mailboxes are unaffected.
    for (const mailbox of ['two@example.net', 'three@example.net']) {
      for (let i = 0; i < 3; i++) expect((await as(mailbox)).status).toBe(200);
    }
  });
});
