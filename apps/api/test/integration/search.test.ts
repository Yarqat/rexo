import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, HOSTNAME, OWNER, startApp, type TestApp, verifyDomain } from './harness';

interface Hit {
  type: string;
  id: string;
  title: string;
  subtitle: string;
  status: string | null;
  organizationId: string | null;
  organizationName: string | null;
  parentId: string | null;
}

interface Tenant {
  orgId: string;
  domain: { id: string; name: string };
  second: { id: string; name: string };
  mailboxId: string;
  secondMailboxId: string;
  listId: string;
}

const CAMPAIGN_TYPES = new Set(['campaign', 'campaign_list', 'workflow', 'template', 'sending_domain', 'subscriber']);

/**
 * The admin panel's search box. Every result must be something the same
 * person could find in the matching list: tenants, domains and campaign-only
 * access are checked one by one.
 */
describe('search', () => {
  let t: TestApp;
  let owner: Client;
  let a: Tenant;
  let b: Tenant;
  let orgAdminA: Client;
  let domainAdminA: Client;
  let campaignOnlyA: Client;

  async function signIn(email: string, password: string): Promise<Client> {
    const c = t.client();
    const res = await c.login(email, password);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return c;
  }

  async function search(client: Client, q: string, extra = ''): Promise<Hit[]> {
    const res = await client.get(`/search?q=${encodeURIComponent(q)}${extra}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.items as Hit[];
  }

  /** One organisation with two domains, mail of every kind, and campaign items, all named "findme". */
  async function makeTenant(name: string, domainName: string, secondName: string): Promise<Tenant> {
    const orgId = (await owner.post('/organizations', { name })).body.id as string;
    const domain = (await owner.post('/domains', { organizationId: orgId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const second = (await owner.post('/domains', { organizationId: orgId, name: secondName })).body;
    await verifyDomain(t, owner, second);
    const mailbox = await owner.post('/mailboxes', { domainId: domain.id, localPart: 'findme', displayName: `${name} Findme`, password: 'search-password-1' });
    expect(mailbox.status, JSON.stringify(mailbox.body)).toBe(201);
    const other = await owner.post('/mailboxes', { domainId: second.id, localPart: 'findme', password: 'search-password-1' });
    expect(other.status).toBe(201);
    expect((await owner.post('/aliases', { domainId: domain.id, source: 'findme-alias', destinations: [mailbox.body.address] })).status).toBe(201);
    expect((await owner.post('/groups', { domainId: domain.id, localPart: 'findme-team', name: `${name} team` })).status).toBe(201);
    expect((await owner.post('/shared-mailboxes', { domainId: domain.id, localPart: 'findme-help', displayName: `${name} help` })).status).toBe(201);

    // Campaign items straight into the database: the scope is what is tested here, not campaign creation.
    const sending = await t.db.campaignSendingDomain.create({ data: { organizationId: orgId, parentDomainId: domain.id, name: `findme-news.${domainName}` } });
    const list = await t.db.campaignList.create({ data: { organizationId: orgId, name: `Findme newsletter ${name}`, formKey: `form-${name}` } });
    await t.db.campaign.create({
      data: { organizationId: orgId, listId: list.id, sendingDomainId: sending.id, name: `Findme launch ${name}`, subject: 'Hello', fromLocalPart: 'news' },
    });
    await t.db.campaignWorkflow.create({ data: { organizationId: orgId, listId: list.id, name: `Findme welcome ${name}` } });
    await t.db.campaignTemplate.create({ data: { organizationId: orgId, name: `Findme template ${name}`, subject: 'Monthly' } });
    await t.db.campaignSubscriber.create({
      data: { organizationId: orgId, listId: list.id, email: `findme-reader@${name.toLowerCase()}.example.net`, consentSource: 'import', consentAt: new Date() },
    });
    return { orgId, domain, second, mailboxId: mailbox.body.id, secondMailboxId: other.body.id, listId: list.id };
  }

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    a = await makeTenant('Alpha', 'alpha.example.org', 'alpha2.example.org');
    b = await makeTenant('Bravo', 'bravo.example.com', 'bravo2.example.com');

    const admins: Array<[string, unknown[]]> = [
      ['findme-orgadmin@alpha.example.org', [{ role: 'org_admin', organizationId: a.orgId }]],
      ['findme-orgadmin@bravo.example.com', [{ role: 'org_admin', organizationId: b.orgId }]],
      ['findme-domainadmin@alpha.example.org', [{ role: 'domain_admin', domainId: a.domain.id }]],
    ];
    for (const [email, roles] of admins) {
      const res = await owner.post('/admins', { email, name: 'Findme admin', password: 'search-admin-pass-1', roles });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    orgAdminA = await signIn('findme-orgadmin@alpha.example.org', 'search-admin-pass-1');
    domainAdminA = await signIn('findme-domainadmin@alpha.example.org', 'search-admin-pass-1');

    const person = await orgAdminA.post('/campaign-access', {
      signIn: 'separate',
      email: 'findme-agency@agency.example',
      name: 'Agency Findme',
      password: 'search-agency-pass-1',
      organizationId: a.orgId,
    });
    expect(person.status, JSON.stringify(person.body)).toBe(201);
    campaignOnlyA = await signIn('findme-agency@agency.example', 'search-agency-pass-1');
  });
  afterAll(async () => {
    await t.close();
  });

  it('needs a signed-in browser session', async () => {
    expect((await t.client().get('/search?q=findme')).status).toBe(401);
    const token = await owner.post('/api-tokens', { name: 'search', currentPassword: OWNER.password }, { allowSecrets: true });
    expect(token.status).toBe(201);
    const script = t.client();
    script.bearer = token.body.token;
    const res = await script.get('/search?q=findme');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('session_required');
  });

  it('gives the owner every kind of result, at most 5 of a kind and 25 in all', async () => {
    const items = await search(owner, 'findme');
    expect(items.length).toBeLessThanOrEqual(25);
    const types = new Set(items.map((h) => h.type));
    for (const type of ['mailbox', 'shared_mailbox', 'alias', 'group', 'admin', 'person', 'campaign', 'campaign_list', 'workflow', 'template', 'sending_domain', 'subscriber']) {
      expect(types, type).toContain(type);
    }
    for (const type of types) expect(items.filter((h) => h.type === type).length, type).toBeLessThanOrEqual(5);
    const domains = (await search(owner, 'example')).filter((h) => h.type === 'domain').map((h) => h.title);
    expect(domains).toEqual(expect.arrayContaining(['alpha.example.org', 'bravo.example.com']));
    // Both tenants show up.
    expect(items.some((h) => h.organizationId === a.orgId)).toBe(true);
    expect(items.some((h) => h.organizationId === b.orgId)).toBe(true);
    // Results are grouped: each kind appears in one run.
    const runs = items.map((h) => h.type).filter((type, i, all) => i === 0 || all[i - 1] !== type);
    expect(new Set(runs).size).toBe(runs.length);

    const orgs = await search(owner, 'bravo');
    expect(orgs.find((h) => h.type === 'organization')).toMatchObject({ id: b.orgId, title: 'Bravo', organizationName: 'Bravo' });
  });

  it('describes each result', async () => {
    const items = await search(owner, 'findme@alpha.example.org');
    expect(items[0]).toEqual({
      type: 'mailbox',
      id: a.mailboxId,
      title: 'findme@alpha.example.org',
      subtitle: 'Alpha Findme',
      status: null,
      organizationId: a.orgId,
      organizationName: 'Alpha',
      parentId: null,
    });
    const reader = (await search(owner, 'findme-reader@alpha')).find((h) => h.type === 'subscriber');
    expect(reader).toMatchObject({ subtitle: 'List: Findme newsletter Alpha', status: 'Subscribed', parentId: a.listId, organizationName: 'Alpha' });
    const alias = (await search(owner, 'findme-alias@alpha')).find((h) => h.type === 'alias');
    expect(alias?.subtitle).toBe('Delivers to findme@alpha.example.org');
  });

  it('puts titles that start with the query first, and matches regardless of case', async () => {
    const items = await search(owner, 'ALPHA.EXAMPLE.ORG');
    const domains = items.filter((h) => h.type === 'domain').map((h) => h.title);
    expect(domains[0]).toBe('alpha.example.org');
    const mailboxes = await search(owner, 'FINDME@');
    expect(mailboxes.filter((h) => h.type === 'mailbox').every((h) => h.title.startsWith('findme@'))).toBe(true);
  });

  it('never shows an organisation administrator another organisation', async () => {
    for (const q of ['findme', 'bravo', 'example', 'Findme newsletter']) {
      const items = await search(orgAdminA, q);
      const leaked = items.filter((h) => h.organizationId === b.orgId || /bravo/i.test(`${h.title} ${h.subtitle} ${h.organizationName ?? ''}`));
      expect(leaked, q).toEqual([]);
    }
    const items = await search(orgAdminA, 'findme');
    const types = new Set(items.map((h) => h.type));
    for (const type of ['mailbox', 'shared_mailbox', 'alias', 'group', 'admin', 'person', 'campaign', 'campaign_list', 'workflow', 'subscriber']) {
      expect(types, type).toContain(type);
    }
    expect(types).not.toContain('organization');
    const domains = (await search(orgAdminA, 'example')).filter((h) => h.type === 'domain').map((h) => h.id);
    expect(domains.sort()).toEqual([a.domain.id, a.second.id].sort());
    expect((await search(orgAdminA, 'alpha')).filter((h) => h.type === 'organization')).toEqual([]);
    expect(items.filter((h) => h.type === 'mailbox').map((h) => h.id).sort()).toEqual([a.mailboxId, a.secondMailboxId].sort());
    // Searching straight for the other tenant's mailbox finds nothing.
    expect(await search(orgAdminA, 'findme@bravo.example.com')).toEqual([]);
  });

  it('shows a domain administrator their domains only, and no administrators or campaigns', async () => {
    const items = await search(domainAdminA, 'findme');
    expect(items.length).toBeGreaterThan(0);
    for (const hit of items) {
      expect(['domain', 'mailbox', 'shared_mailbox', 'alias', 'group'], hit.type).toContain(hit.type);
      expect(hit.title.endsWith('@alpha.example.org') || hit.title === 'alpha.example.org', hit.title).toBe(true);
    }
    expect(items.map((h) => h.id)).not.toContain(a.secondMailboxId);
    expect(await search(domainAdminA, 'alpha2')).toEqual([]);
    expect(await search(domainAdminA, 'Findme newsletter')).toEqual([]);
  });

  it('shows a campaign-only account campaign items of its organisation only', async () => {
    const items = await search(campaignOnlyA, 'findme');
    expect(items.length).toBeGreaterThan(0);
    for (const hit of items) {
      expect(CAMPAIGN_TYPES.has(hit.type), hit.type).toBe(true);
      expect(hit.organizationId).toBe(a.orgId);
    }
    expect(new Set(items.map((h) => h.type))).toEqual(CAMPAIGN_TYPES);
    expect(await search(campaignOnlyA, 'findme@alpha.example.org')).toEqual([]);
    expect(await search(campaignOnlyA, 'Bravo')).toEqual([]);
  });

  it('keeps to the limits', async () => {
    for (let i = 0; i < 7; i++) {
      expect((await owner.post('/mailboxes', { domainId: a.domain.id, localPart: `bulk${i}`, password: 'search-password-1' })).status).toBe(201);
    }
    expect((await search(owner, 'bulk')).filter((h) => h.type === 'mailbox')).toHaveLength(5);
    expect(await search(owner, 'findme', '&limit=3')).toHaveLength(3);
    // Fewer than two characters is not searched.
    expect(await search(owner, 'f')).toEqual([]);
    expect(await search(owner, '  f  ')).toEqual([]);

    expect((await owner.get(`/search?q=${'x'.repeat(101)}`)).status).toBe(400);
    expect((await owner.get(`/search?q=${'x'.repeat(100)}`)).status).toBe(200);
    expect((await owner.get('/search')).status).toBe(400);
    expect((await owner.get('/search?q=findme&limit=26')).status).toBe(400);
    expect((await owner.get('/search?q=findme&limit=0')).status).toBe(400);
    expect((await owner.get('/search?q=findme&other=1')).status).toBe(400);
  });

  it('treats % and _ as ordinary characters', async () => {
    expect(await search(owner, '%%')).toEqual([]);
    expect(await search(owner, '__')).toEqual([]);
    expect((await owner.post('/mailboxes', { domainId: b.domain.id, localPart: 'under_score', password: 'search-password-1' })).status).toBe(201);
    expect((await search(owner, 'r_s')).map((h) => h.title)).toEqual(['under_score@bravo.example.com']);
  });

  it('tells the panel the server host name', async () => {
    const res = await campaignOnlyA.get('/search/context');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hostname: HOSTNAME });
  });

  it('allows 60 searches a minute per administrator', async () => {
    const res = await owner.post('/admins', {
      email: 'findme-busy@alpha.example.org',
      name: 'Busy',
      password: 'search-admin-pass-1',
      roles: [{ role: 'org_admin', organizationId: a.orgId }],
    });
    expect(res.status).toBe(201);
    const busy = await signIn('findme-busy@alpha.example.org', 'search-admin-pass-1');
    for (let i = 0; i < 60; i++) expect((await busy.get(`/search?q=findme${i}`)).status).toBe(200);
    const limited = await busy.get('/search?q=findme');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another administrator is not affected.
    expect((await orgAdminA.get('/search?q=findme')).status).toBe(200);
  });
});
