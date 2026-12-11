import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json, openAiStream, ProviderStub, sse } from '../unit/ai-stub';
import { type ApiResponse, type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const SERVER_KEY = 'sk-server-key-0123456789-WXYZ';
const ORG_KEY = 'sk-ant-org-key-0123456789-ABCD';

interface Tenant {
  orgId: string;
  domain: { id: string; name: string; verificationToken: string };
  mailbox: string;
  admin: Client;
}

/** The harness has no PUT shortcut. */
const put = (client: Client, route: string, body: unknown) => client.request('PUT', route, { body });

/** Splits a streamed draft into its events. */
function events(res: ApiResponse): Array<Record<string, unknown>> {
  const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/**
 * AI drafting end to end: settings in the admin API, scoping between
 * organisations, the internal route webmail uses, limits and usage. The
 * provider is a local stub speaking the OpenAI-compatible protocol; no real
 * provider is ever called.
 */
describe('AI drafting', () => {
  let t: TestApp;
  let owner: Client;
  let a: Tenant;
  let b: Tenant;
  let domainAdmin: Client;
  let stub: ProviderStub;
  let serverProviderId: string;
  let orgProviderId: string;
  let stubAnswer: 'ok' | 'bad_key' = 'ok';

  const internal = (mailbox: string, token: string | null = TOKEN) => ({
    headers: { ...(token ? { 'X-Rexo-Internal-Token': token } : {}), 'X-Rexo-Mailbox': mailbox },
  });
  const status = (mailbox: string) => t.client().get('/internal/ai/status', internal(mailbox));
  const draft = (mailbox: string, body: Record<string, unknown>) => t.client().post('/internal/ai/draft', body, internal(mailbox));

  async function tenant(name: string, domainName: string, adminEmail: string): Promise<Tenant> {
    const orgId = (await owner.post('/organizations', { name })).body.id;
    const domain = (await owner.post('/domains', { organizationId: orgId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', displayName: 'Hana Example', password: 'mailbox-password-123' })).body;
    expect((await owner.post('/admins', { email: adminEmail, name: `${name} admin`, password: 'org-admin-pass-123', roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(201);
    const admin = t.client();
    expect((await admin.login(adminEmail, 'org-admin-pass-123')).status).toBe(200);
    return { orgId, domain, mailbox: mailbox.address, admin };
  }

  beforeAll(async () => {
    stub = new ProviderStub();
    await stub.start();
    stub.reply = (req, res) => {
      if (stubAnswer === 'bad_key' || req.headers.authorization !== `Bearer ${SERVER_KEY}`) {
        return json(res, 401, { error: { message: `Incorrect API key provided: ${SERVER_KEY}`, code: 'invalid_api_key' } });
      }
      if (req.method === 'GET' && req.url === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'llama3.1:8b' }, { id: 'qwen3:8b' }] });
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        return sse(res, openAiStream(['Hi Omar, ', 'Tuesday works.'], { usage: { prompt_tokens: 400, completion_tokens: 25 } }));
      }
      return json(res, 404, { error: { message: 'no route' } });
    };

    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    a = await tenant('Alpha', 'alpha.example.org', 'admin@alpha.example.org');
    b = await tenant('Bravo', 'bravo.example.com', 'admin@bravo.example.com');
    expect(
      (await owner.post('/admins', { email: 'dee@alpha.example.org', name: 'Dee', password: 'domain-admin-pass-1', roles: [{ role: 'domain_admin', domainId: a.domain.id }] })).status,
    ).toBe(201);
    domainAdmin = t.client();
    expect((await domainAdmin.login('dee@alpha.example.org', 'domain-admin-pass-1')).status).toBe(200);
  });

  afterAll(async () => {
    await t?.close();
    await stub?.stop();
  });

  it('is off by default: webmail sees it disabled and drafting is refused', async () => {
    const res = await status(a.mailbox);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false, provider: null, model: null, learnFromSent: 0, savedAnswers: [], notice: null });
    const refused = await draft(a.mailbox, { action: 'draft', instruction: 'Say yes' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('ai_disabled');
    const domains = await owner.get('/ai/domains');
    expect(domains.body.items.map((d: { enabled: boolean }) => d.enabled)).toEqual([false, false]);
  });

  it('needs the internal token on the webmail routes', async () => {
    expect((await t.client().get('/internal/ai/status', internal(a.mailbox, null))).status).toBe(401);
    expect((await t.client().post('/internal/ai/draft', { action: 'draft' }, internal(a.mailbox, 'wrong'))).status).toBe(401);
    // And an admin session does not open them.
    expect((await owner.get('/internal/ai/status')).status).toBe(401);
  });

  it('lists the supported providers for every role', async () => {
    const res = await domainAdmin.get('/ai/catalog');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { kind: string }) => i.kind)).toContain('openai_compatible');
    expect(res.body.items.find((i: { kind: string }) => i.kind === 'anthropic').suggestions[0]).toBe('claude-opus-5-5');
  });

  it('stores a server-wide key encrypted and never returns it', async () => {
    const res = await owner.post('/ai/providers', { kind: 'openai_compatible', name: 'Office server', apiKey: SERVER_KEY, baseUrl: `${stub.url}/v1` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    serverProviderId = res.body.id;
    expect(res.body).toMatchObject({ organizationId: null, kind: 'openai_compatible', keySet: true, keyLast4: 'WXYZ', canManage: true, selfHosted: true });
    expect(JSON.stringify(res.body)).not.toContain(SERVER_KEY);
    const row = await t.db.aiProvider.findUniqueOrThrow({ where: { id: serverProviderId } });
    expect(row.apiKeyEnc).toMatch(/^v1\./);
    expect(row.apiKeyEnc).not.toContain(SERVER_KEY);
    expect(JSON.stringify((await owner.get('/ai/providers')).body)).not.toContain(SERVER_KEY);
  });

  it('lets an organisation administrator add their own provider, but only on public addresses', async () => {
    const created = await a.admin.post('/ai/providers', { kind: 'anthropic', name: 'Our Claude', apiKey: ORG_KEY });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    orgProviderId = created.body.id;
    expect(created.body).toMatchObject({ organizationId: a.orgId, keyLast4: 'ABCD' });

    const plain = await a.admin.post('/ai/providers', { kind: 'openai_compatible', name: 'Sneaky', baseUrl: `${stub.url}/v1` });
    expect(plain.status).toBe(400);
    expect(plain.body.error.fields.baseUrl).toMatch(/https/);
    const priv = await a.admin.post('/ai/providers', { kind: 'openai_compatible', name: 'Sneaky', baseUrl: 'https://10.0.0.5/v1' });
    expect(priv.status).toBe(400);
    expect(priv.body.error.fields.baseUrl).toMatch(/private network/);
    const fixed = await a.admin.post('/ai/providers', { kind: 'openai', name: 'x', apiKey: 'sk-1234567890', baseUrl: 'https://example.com/v1' });
    expect(fixed.status).toBe(400);
    expect(fixed.body.error.fields.baseUrl).toMatch(/fixed address/);
    const noKey = await a.admin.post('/ai/providers', { kind: 'openai', name: 'x' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.fields.apiKey).toBeTruthy();
    const otherOrg = await a.admin.post('/ai/providers', { organizationId: b.orgId, kind: 'anthropic', name: 'x', apiKey: ORG_KEY });
    expect(otherOrg.status).toBe(400);
    expect((await domainAdmin.post('/ai/providers', { kind: 'anthropic', name: 'x', apiKey: ORG_KEY })).status).toBe(403);
  });

  it('keeps providers within their organisation, and hides server key details from organisation administrators', async () => {
    const seenByA = (await a.admin.get('/ai/providers')).body.items as Array<Record<string, unknown>>;
    expect(seenByA.map((p) => p.id).sort()).toEqual([serverProviderId, orgProviderId].sort());
    const server = seenByA.find((p) => p.id === serverProviderId)!;
    expect(server).toMatchObject({ canManage: false, keyLast4: null, baseUrl: null, keySet: true });

    const seenByB = (await b.admin.get('/ai/providers')).body.items as Array<{ id: string }>;
    expect(seenByB.map((p) => p.id)).toEqual([serverProviderId]);
    expect((await b.admin.patch(`/ai/providers/${orgProviderId}`, { name: 'Taken' })).status).toBe(404);
    expect((await b.admin.delete(`/ai/providers/${orgProviderId}`)).status).toBe(404);
    expect((await b.admin.post(`/ai/providers/${orgProviderId}/test`, {})).status).toBe(404);
    expect((await a.admin.patch(`/ai/providers/${serverProviderId}`, { name: 'Mine now' })).status).toBe(404);
    expect((await t.db.aiProvider.findUniqueOrThrow({ where: { id: orgProviderId } })).name).toBe('Our Claude');
  });

  it('asks for the key again when the address of a provider changes', async () => {
    const moved = await owner.patch(`/ai/providers/${serverProviderId}`, { baseUrl: 'https://ai.example.com/v1' });
    expect(moved.status).toBe(400);
    expect(moved.body.error.fields.apiKey).toMatch(/key again/);
    const row = await t.db.aiProvider.findUniqueOrThrow({ where: { id: serverProviderId } });
    expect(row.baseUrl).toBe(`${stub.url}/v1`);
    // The same address, as the form always sends it, is not a change.
    const same = await owner.patch(`/ai/providers/${serverProviderId}`, { name: 'Office server', baseUrl: `${stub.url}/v1` });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
  });

  it('tests the connection and lists models from the provider', async () => {
    const ok = await owner.post(`/ai/providers/${serverProviderId}/test`, {});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, code: null, models: ['llama3.1:8b', 'qwen3:8b'] });
    const models = await owner.get(`/ai/providers/${serverProviderId}/models`);
    expect(models.body).toMatchObject({ live: true, models: ['llama3.1:8b', 'qwen3:8b'] });

    stubAnswer = 'bad_key';
    const bad = await owner.post(`/ai/providers/${serverProviderId}/test`, {});
    stubAnswer = 'ok';
    expect(bad.body).toMatchObject({ ok: false, code: 'bad_key' });
    // The provider's own error text (which echoed the key) never comes back.
    expect(JSON.stringify(bad.body)).not.toContain(SERVER_KEY);
  });

  it('switches a domain on only for the owner or its organisation administrator, with an allowed provider', async () => {
    const mismatched = await b.admin.patch(`/ai/domains/${b.domain.id}`, { providerId: orgProviderId, model: 'claude-opus-5-5', enabled: true });
    expect(mismatched.status).toBe(400);
    expect(mismatched.body.error.fields.providerId).toBeTruthy();
    expect((await b.admin.patch(`/ai/domains/${a.domain.id}`, { enabled: true })).status).toBe(404);
    expect((await b.admin.get(`/ai/domains/${a.domain.id}`)).status).toBe(404);

    const noModel = await a.admin.patch(`/ai/domains/${a.domain.id}`, { providerId: serverProviderId, enabled: true });
    expect(noModel.status).toBe(400);
    expect(noModel.body.error.fields.model).toBeTruthy();

    expect((await domainAdmin.patch(`/ai/domains/${a.domain.id}`, { enabled: true, providerId: serverProviderId, model: 'llama3.1:8b' })).status).toBe(403);
    const tone = await domainAdmin.patch(`/ai/domains/${a.domain.id}`, { tone: 'Warm and brief. Use first names.', signature: 'Best,\nThe Alpha team' });
    expect(tone.status, JSON.stringify(tone.body)).toBe(200);
    expect(tone.body).toMatchObject({ enabled: false, canManage: false, tone: 'Warm and brief. Use first names.' });

    const on = await a.admin.patch(`/ai/domains/${a.domain.id}`, { providerId: serverProviderId, model: 'llama3.1:8b', enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, model: 'llama3.1:8b', learnFromSent: false, provider: { id: serverProviderId, kind: 'openai_compatible', selfHosted: true } });
  });

  it('keeps saved answers and examples within their domain', async () => {
    const answer = await domainAdmin.post(`/ai/domains/${a.domain.id}/saved-answers`, { title: 'Opening hours', body: 'We are open 9 to 5, Monday to Friday.' });
    expect(answer.status).toBe(201);
    const example = await a.admin.post(`/ai/domains/${a.domain.id}/examples`, { incoming: 'Do you ship abroad?', reply: 'Yes, to most countries.' });
    expect(example.status).toBe(201);

    expect((await b.admin.get(`/ai/domains/${a.domain.id}/saved-answers`)).status).toBe(404);
    expect((await b.admin.post(`/ai/domains/${a.domain.id}/saved-answers`, { title: 'x', body: 'y' })).status).toBe(404);
    expect((await b.admin.patch(`/ai/saved-answers/${answer.body.id}`, { title: 'Hijacked' })).status).toBe(404);
    expect((await b.admin.delete(`/ai/examples/${example.body.id}`)).status).toBe(404);
    expect((await a.admin.patch(`/ai/saved-answers/${answer.body.id}`, { body: 'We are open 9 to 5, Monday to Friday. Closed on public holidays.' })).status).toBe(200);
    const list = (await a.admin.get(`/ai/domains/${a.domain.id}/saved-answers`)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Opening hours');
    expect((await a.admin.get(`/ai/domains/${a.domain.id}`)).body.counts).toEqual({ savedAnswers: 1, examples: 1 });
  });

  it('tells webmail it is on, with the provider for the privacy notice, only for that domain', async () => {
    const on = await status(a.mailbox);
    expect(on.body).toMatchObject({
      enabled: true,
      model: 'llama3.1:8b',
      learnFromSent: 0,
      provider: { name: 'Office server', kind: 'openai_compatible', selfHosted: true },
      savedAnswers: [{ title: 'Opening hours', body: 'We are open 9 to 5, Monday to Friday. Closed on public holidays.' }],
    });
    expect(on.body.notice).toMatch(/server they chose/);
    expect(JSON.stringify(on.body)).not.toContain(SERVER_KEY);
    expect((await status(b.mailbox)).body.enabled).toBe(false);
    expect((await draft(b.mailbox, { action: 'draft', instruction: 'x' })).status).toBe(403);
  });

  it('streams a draft built from the domain training, and ignores sent replies unless allowed', async () => {
    stub.reset();
    const res = await draft(a.mailbox, {
      action: 'draft',
      instruction: 'accept politely, ask for Tuesday',
      subject: 'Re: Meeting',
      original: { from: 'Omar <omar@example.com>', subject: 'Meeting', text: 'Can we meet next week?' },
      sentExamples: ['My own earlier reply.'],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = events(res);
    expect(lines.filter((e) => e.type === 'text').map((e) => e.text)).toEqual(['Hi Omar, ', 'Tuesday works.']);
    expect(lines.at(-1)).toMatchObject({ type: 'done', stopReason: 'end', message: null, usage: { inputTokens: 400, outputTokens: 25 } });

    const sent = stub.seen.find((s) => s.url === '/v1/chat/completions')!;
    expect(sent.body!.model).toBe('llama3.1:8b');
    const [system, user] = sent.body!.messages as Array<{ role: string; content: string }>;
    expect(system!.content).toContain('You write for people at alpha.example.org.');
    expect(system!.content).toContain('Warm and brief. Use first names.');
    expect(system!.content).toContain('Opening hours');
    expect(system!.content).toContain('Yes, to most countries.');
    expect(system!.content).not.toContain('My own earlier reply.');
    expect(user!.content).toContain('accept politely, ask for Tuesday');
    expect(user!.content).toContain('Can we meet next week?');
    expect(user!.content).toContain('Hana Example <hana@alpha.example.org>');

    expect((await a.admin.patch(`/ai/domains/${a.domain.id}`, { learnFromSent: true, learnFromSentCount: 1 })).status).toBe(200);
    expect((await status(a.mailbox)).body.learnFromSent).toBe(1);
    stub.reset();
    await draft(a.mailbox, { action: 'improve', draft: 'hi omar tuesday fine', sentExamples: ['First of mine.', 'Second of mine.'] });
    const second = stub.seen.find((s) => s.url === '/v1/chat/completions')!;
    const systemText = (second.body!.messages as Array<{ content: string }>)[0]!.content;
    expect(systemText).toContain('First of mine.');
    expect(systemText).not.toContain('Second of mine.');
  });

  it('refuses a rewrite with nothing to rewrite, and checks the request', async () => {
    const empty = await draft(a.mailbox, { action: 'shorter', draft: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('draft_required');
    const bad = await draft(a.mailbox, { action: 'translate', draft: 'x' });
    expect(bad.status).toBe(400);
    const long = await draft(a.mailbox, { action: 'improve', draft: 'x'.repeat(12001) });
    expect(long.status).toBe(400);
  });

  it('streams a provider failure as an error event in plain words, and counts it as failed', async () => {
    const before = await t.db.aiUsage.findFirstOrThrow({ where: { domainId: a.domain.id } });
    stubAnswer = 'bad_key';
    const res = await draft(a.mailbox, { action: 'draft', instruction: 'Say thanks' });
    stubAnswer = 'ok';
    expect(res.status).toBe(200);
    const last = events(res).at(-1)!;
    expect(last).toMatchObject({ type: 'error', code: 'bad_key' });
    expect(String(last.message)).toMatch(/did not accept the API key/);
    expect(JSON.stringify(res.body)).not.toContain(SERVER_KEY);
    const after = await t.db.aiUsage.findFirstOrThrow({ where: { domainId: a.domain.id } });
    expect(after.requests).toBe(before.requests);
    expect(after.failedRequests).toBe(before.failedRequests + 1);
  });

  it('records usage as counts and tokens, scoped to who may see it', async () => {
    const report = await owner.get('/ai/usage');
    expect(report.status).toBe(200);
    expect(report.body.month).toMatch(/^\d{4}-\d{2}$/);
    const alpha = report.body.organizations.find((o: { organizationId: string }) => o.organizationId === a.orgId);
    expect(alpha.totals).toEqual({ requests: 2, failedRequests: 1, inputTokens: 800, outputTokens: 50 });
    expect(alpha.domains).toEqual([{ domainId: a.domain.id, domainName: 'alpha.example.org', requests: 2, failedRequests: 1, inputTokens: 800, outputTokens: 50 }]);
    expect(alpha.limits).toEqual({ monthlyRequests: 1000, monthlyTokens: 2000000 });

    const byB = (await b.admin.get('/ai/usage')).body.organizations as Array<{ organizationId: string; totals: { requests: number } }>;
    expect(byB.map((o) => o.organizationId)).toEqual([b.orgId]);
    expect(byB[0]!.totals.requests).toBe(0);
    expect((await domainAdmin.get('/ai/usage')).body.organizations[0].totals.requests).toBe(2);
    // No message content is kept anywhere.
    const stored = JSON.stringify(await t.db.aiUsage.findMany(), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(stored).not.toMatch(/Omar|Tuesday|meet/);
  });

  it('enforces monthly request and token limits on the server', async () => {
    expect((await put(a.admin, `/ai/limits/organizations/${a.orgId}`, { monthlyRequests: 1 })).status).toBe(403);
    expect((await put(owner, `/ai/limits/organizations/${a.orgId}`, { monthlyRequests: 3, monthlyTokens: null })).status).toBe(200);
    const allowed = await draft(a.mailbox, { action: 'draft', instruction: 'One more' });
    expect(allowed.status).toBe(200);
    const blocked = await draft(a.mailbox, { action: 'draft', instruction: 'Too many' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('ai_limit_reached');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    // The refused request is not counted.
    expect((await t.db.aiUsage.findFirstOrThrow({ where: { domainId: a.domain.id } })).requests).toBe(3);

    expect((await put(owner, `/ai/limits/organizations/${a.orgId}`, { monthlyRequests: null, monthlyTokens: 900 })).status).toBe(200);
    const overTokens = await draft(a.mailbox, { action: 'draft', instruction: 'Tokens' });
    expect(overTokens.status).toBe(429);
    expect(overTokens.body.error.code).toBe('ai_limit_reached');

    const limits = await put(owner, `/ai/limits/organizations/${a.orgId}`, { useDefault: true });
    expect(limits.body.organizations.find((o: { organizationId: string }) => o.organizationId === a.orgId)).toMatchObject({ usesDefault: true, monthlyRequests: 1000 });
    expect((await put(owner, '/ai/limits/default', { monthlyRequests: 5000 })).body.default).toEqual({ monthlyRequests: 5000, monthlyTokens: 2000000 });
    expect((await put(a.admin, '/ai/limits/default', { monthlyRequests: 1 })).status).toBe(403);
    const seenByB = (await b.admin.get('/ai/limits')).body.organizations as Array<{ organizationId: string }>;
    expect(seenByB.map((o) => o.organizationId)).toEqual([b.orgId]);
  });

  it('turns AI off on every domain that used a deleted provider, and audits every change without secrets', async () => {
    expect((await owner.delete(`/ai/providers/${serverProviderId}`)).status).toBe(200);
    expect((await status(a.mailbox)).body.enabled).toBe(false);
    expect((await owner.get(`/ai/domains/${a.domain.id}`)).body).toMatchObject({ enabled: false, providerId: null });

    const audit = (await owner.get('/audit', { headers: {} })).body.items as Array<{ action: string }>;
    const actions = new Set(audit.map((e) => e.action));
    for (const action of ['ai.provider.create', 'ai.provider.delete', 'ai.domain.update', 'ai.saved_answer.create', 'ai.saved_answer.update', 'ai.example.create', 'ai.limits.update']) {
      expect(actions, action).toContain(action);
    }
    const eventTypes = new Set((await t.db.event.findMany({ where: { type: { startsWith: 'ai.' } } })).map((e) => e.type));
    for (const type of ['ai.provider_added', 'ai.provider_removed', 'ai.domain_enabled', 'ai.domain_disabled', 'ai.training_changed', 'ai.limits_changed']) {
      expect(eventTypes, type).toContain(type);
    }
    const everything = JSON.stringify([await t.db.auditEvent.findMany(), await t.db.event.findMany()]);
    expect(everything).not.toContain(SERVER_KEY);
    expect(everything).not.toContain(ORG_KEY);
  });
});
