import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainsService } from '../../src/domains/domains.service';
import { type Client, OWNER, startApp, type TestApp, verifyDomain } from './harness';

interface Tenant {
  orgId: string;
  domain: { id: string; name: string; verificationToken: string };
  otherDomain: { id: string; name: string };
  mailbox: { id: string; address: string };
  alias: { id: string };
  adminId: string;
  admin: Client;
}

const NOT_FOUND_OR_FORBIDDEN = [403, 404];

/**
 * Two organisations on one server. Everything organisation A's administrator
 * tries against organisation B must be refused with 403 or 404, and must
 * leave B's data exactly as it was.
 */
describe('tenant isolation', () => {
  let t: TestApp;
  let owner: Client;
  let a: Tenant;
  let b: Tenant;
  let domainAdmin: Client;
  let domainAdminId: string;

  async function makeTenant(name: string, domainName: string, second: string, email: string): Promise<Tenant> {
    const orgId = (await owner.post('/organizations', { name })).body.id;
    const domain = (await owner.post('/domains', { organizationId: orgId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const otherDomain = (await owner.post('/domains', { organizationId: orgId, name: second })).body;
    const mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'team', displayName: `${name} team`, password: 'tenant-password-1' })).body;
    const alias = (await owner.post('/aliases', { domainId: domain.id, source: 'hello', destinations: [mailbox.address] })).body;
    const created = await owner.post('/admins', { email, name: `${name} admin`, password: 'tenant-admin-pass-1', roles: [{ role: 'org_admin', organizationId: orgId }] });
    expect(created.status).toBe(201);
    const admin = t.client();
    expect((await admin.login(email, 'tenant-admin-pass-1')).status).toBe(200);
    return { orgId, domain, otherDomain, mailbox, alias, adminId: created.body.id, admin };
  }

  /** A fingerprint of everything organisation B owns, to prove nothing changed. */
  async function snapshotB(): Promise<string> {
    const [org, domains, mailboxes, aliases, admins, roles, dkim] = await Promise.all([
      t.db.organization.findUniqueOrThrow({ where: { id: b.orgId } }),
      t.db.domain.findMany({ where: { organizationId: b.orgId }, orderBy: { name: 'asc' } }),
      t.db.mailbox.findMany({ where: { domain: { organizationId: b.orgId } }, orderBy: { address: 'asc' } }),
      t.db.alias.findMany({ where: { domain: { organizationId: b.orgId } }, orderBy: { source: 'asc' } }),
      t.db.admin.findMany({ where: { roles: { some: { organizationId: b.orgId } } }, orderBy: { email: 'asc' } }),
      t.db.adminRole.findMany({ where: { organizationId: b.orgId }, orderBy: { id: 'asc' } }),
      t.db.dkimKey.findMany({ where: { domain: { organizationId: b.orgId } }, orderBy: { selector: 'asc' } }),
    ]);
    return JSON.stringify([org, domains, mailboxes, aliases, admins, roles, dkim], (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  }

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    a = await makeTenant('Alpha', 'alpha.example.org', 'alpha2.example.org', 'admin@alpha.example.org');
    b = await makeTenant('Bravo', 'bravo.example.com', 'bravo2.example.com', 'admin@bravo.example.com');

    const created = await owner.post('/admins', {
      email: 'domainadmin@alpha.example.org',
      name: 'Alpha domain admin',
      password: 'domain-admin-pass-1',
      roles: [{ role: 'domain_admin', domainId: a.domain.id }],
    });
    expect(created.status).toBe(201);
    expect(created.body.roles).toEqual([{ role: 'domain_admin', organizationId: a.orgId, domainId: a.domain.id }]);
    domainAdminId = created.body.id;
    domainAdmin = t.client();
    expect((await domainAdmin.login('domainadmin@alpha.example.org', 'domain-admin-pass-1')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
  });

  describe('an organisation administrator sees only their own organisation', () => {
    it('in every list', async () => {
      const orgs = await a.admin.get('/organizations');
      expect(orgs.body.items.map((o: { id: string }) => o.id)).toEqual([a.orgId]);
      expect(orgs.body.total).toBe(1);

      const domains = await a.admin.get('/domains');
      expect(domains.body.items.map((d: { name: string }) => d.name)).toEqual(['alpha.example.org', 'alpha2.example.org']);

      const mailboxes = await a.admin.get('/mailboxes');
      expect(mailboxes.body.items.map((m: { address: string }) => m.address)).toEqual(['team@alpha.example.org']);

      const aliases = await a.admin.get('/aliases');
      expect(aliases.body.items.map((x: { source: string }) => x.source)).toEqual(['hello@alpha.example.org']);

      const admins = await a.admin.get('/admins');
      expect(admins.body.items.map((x: { email: string }) => x.email)).toEqual(['admin@alpha.example.org', 'domainadmin@alpha.example.org']);
    });

    it('even when filtering or searching for the other organisation', async () => {
      expect((await a.admin.get(`/domains?organizationId=${b.orgId}`)).body.total).toBe(0);
      expect((await a.admin.get(`/mailboxes?organizationId=${b.orgId}`)).body.total).toBe(0);
      expect((await a.admin.get(`/mailboxes?domainId=${b.domain.id}`)).body.total).toBe(0);
      expect((await a.admin.get(`/aliases?domainId=${b.domain.id}`)).body.total).toBe(0);
      expect((await a.admin.get('/domains?q=bravo')).body.total).toBe(0);
      expect((await a.admin.get('/mailboxes?q=bravo')).body.total).toBe(0);
      expect((await a.admin.get('/aliases?q=bravo')).body.total).toBe(0);
      expect((await a.admin.get('/admins?q=bravo')).body.total).toBe(0);
      expect((await a.admin.get('/organizations?q=bravo')).body.total).toBe(0);
    });

    it('in statistics', async () => {
      const mine = await a.admin.get('/stats/overview');
      expect(mine.body).toEqual({ organizationId: null, organizations: 1, domains: 2, mailboxes: 1, storageUsedMb: null, usageUpdatedAt: null, queueSize: null });
      const all = await owner.get('/stats/overview');
      expect(all.body).toMatchObject({ organizations: 3, domains: 4, mailboxes: 2 });

      // Storage is added up per tenant: A never learns how much B stores.
      await t.writeUsage({ 'team@alpha.example.org': 2048, 'team@bravo.example.com': 30720 });
      expect((await a.admin.get('/stats/overview')).body.storageUsedMb).toBe(2);
      expect((await b.admin.get('/stats/overview')).body.storageUsedMb).toBe(30);
      expect((await owner.get('/stats/overview')).body.storageUsedMb).toBe(32);
      expect((await a.admin.get('/mailboxes')).body.items.map((m: { usedMb: number }) => m.usedMb)).toEqual([2]);
    });

    it('in the audit log', async () => {
      const res = await a.admin.get('/audit?pageSize=100');
      expect(res.status).toBe(200);
      expect(res.body.total).toBeGreaterThan(0);
      for (const event of res.body.items) expect(event.organizationId).toBe(a.orgId);
      expect(JSON.stringify(res.body)).not.toContain('bravo');
      expect((await a.admin.get('/audit?q=bravo')).body.total).toBe(0);
    });
  });

  describe('reading another organisation by id', () => {
    it.each([
      ['organisation', () => `/organizations/${b.orgId}`],
      ['domain', () => `/domains/${b.domain.id}`],
      ['domain DNS', () => `/domains/${b.domain.id}/dns`],
      ['mailbox', () => `/mailboxes/${b.mailbox.id}`],
    ])('%s is refused', async (_name, route) => {
      const res = await a.admin.get(route());
      expect(NOT_FOUND_OR_FORBIDDEN).toContain(res.status);
      expect(JSON.stringify(res.body)).not.toContain('bravo');
    });

    it('looks exactly like an id that does not exist', async () => {
      const foreign = await a.admin.get(`/domains/${b.domain.id}`);
      const missing = await a.admin.get('/domains/00000000-0000-4000-8000-000000000000');
      expect(foreign.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(foreign.body.error.code).toBe(missing.body.error.code);
      expect(foreign.body.error.message).toBe(missing.body.error.message);
    });
  });

  describe('changing another organisation', () => {
    let before: string;
    beforeAll(async () => {
      before = await snapshotB();
    });

    const attempts: Array<[string, () => Promise<{ status: number }>]> = [
      ['rename the organisation', () => a.admin.patch(`/organizations/${b.orgId}`, { name: 'Taken over' })],
      ['suspend the organisation', () => a.admin.patch(`/organizations/${b.orgId}`, { suspended: true })],
      ['delete the organisation', () => a.admin.delete(`/organizations/${b.orgId}`)],
      ['add a domain to it', () => a.admin.post('/domains', { organizationId: b.orgId, name: 'intruder.example.net' })],
      ['change a domain', () => a.admin.patch(`/domains/${b.domain.id}`, { defaultQuotaMb: 1, catchAllEnabled: true })],
      ['suspend a domain', () => a.admin.patch(`/domains/${b.domain.id}`, { suspended: true })],
      ['delete a domain', () => a.admin.delete(`/domains/${b.otherDomain.id}`)],
      ['force-delete a domain', () => a.admin.delete(`/domains/${b.domain.id}?force=true`)],
      ['verify a domain', () => a.admin.post(`/domains/${b.otherDomain.id}/verify`)],
      ['rotate a DKIM key', () => a.admin.post(`/domains/${b.domain.id}/dkim/rotate`)],
      ['create a mailbox', () => a.admin.post('/mailboxes', { domainId: b.domain.id, localPart: 'spy', password: 'spy-password-12345' })],
      ['change a mailbox', () => a.admin.patch(`/mailboxes/${b.mailbox.id}`, { displayName: 'Owned', canLogin: false })],
      ['reset a mailbox password', () => a.admin.post(`/mailboxes/${b.mailbox.id}/password`, { password: 'new-password-12345' })],
      ['delete a mailbox', () => a.admin.delete(`/mailboxes/${b.mailbox.id}`)],
      ['create an alias', () => a.admin.post('/aliases', { domainId: b.domain.id, source: 'leak', destinations: ['team@alpha.example.org'] })],
      ['delete an alias', () => a.admin.delete(`/aliases/${b.alias.id}`)],
      ['change its administrator', () => a.admin.patch(`/admins/${b.adminId}`, { password: 'hijacked-password-1', disabled: true })],
      ['clear its administrator’s two-step sign-in', () => a.admin.patch(`/admins/${b.adminId}`, { resetMfa: true })],
      ['delete its administrator', () => a.admin.delete(`/admins/${b.adminId}`)],
      ['appoint an administrator for it', () => a.admin.post('/admins', { email: 'plant@example.net', name: 'Plant', password: 'plant-password-123', roles: [{ role: 'org_admin', organizationId: b.orgId }] })],
      ['appoint a domain administrator for it', () => a.admin.post('/admins', { email: 'plant2@example.net', name: 'Plant', password: 'plant-password-123', roles: [{ role: 'domain_admin', domainId: b.domain.id }] })],
    ];

    it.each(attempts)('cannot %s', async (_name, attempt) => {
      const res = await attempt();
      expect(NOT_FOUND_OR_FORBIDDEN).toContain(res.status);
    });

    it('left organisation B exactly as it was', async () => {
      expect(await snapshotB()).toBe(before);
      expect(await t.db.admin.count({ where: { email: { startsWith: 'plant' } } })).toBe(0);
      expect(await t.db.domain.count({ where: { name: 'intruder.example.net' } })).toBe(0);
      // B's administrator can still sign in with the original password.
      expect((await t.client().login('admin@bravo.example.com', 'tenant-admin-pass-1')).status).toBe(200);
    });

    it('cannot forward its own alias into organisation B, and is told nothing that an outside address would not tell it', async () => {
      const outside = await a.admin.post('/aliases', { domainId: a.domain.id, source: 'probe', destinations: ['someone@example.co.uk'] });
      expect(outside.status).toBe(422);
      for (const target of [b.mailbox.address, 'hello@bravo.example.com']) {
        const res = await a.admin.post('/aliases', { domainId: a.domain.id, source: 'probe', destinations: [target] });
        expect(res.status, target).toBe(422);
        expect(res.body.error.code).toBe(outside.body.error.code);
        expect(res.body.error.message.replaceAll(target, 'X')).toBe(outside.body.error.message.replaceAll('someone@example.co.uk', 'X'));
        expect(res.body.error.fields.destinations.replaceAll(target, 'X')).toBe(outside.body.error.fields.destinations.replaceAll('someone@example.co.uk', 'X'));
      }
      expect(await t.db.alias.count({ where: { source: 'probe@alpha.example.org' } })).toBe(0);
    });
  });

  describe('escalating privileges', () => {
    it('cannot make an owner, or promote themselves', async () => {
      const make = await a.admin.post('/admins', { email: 'boss@alpha.example.org', name: 'Boss', password: 'boss-password-123', roles: [{ role: 'owner' }] });
      expect(make.status).toBe(403);
      const self = await a.admin.patch(`/admins/${a.adminId}`, { roles: [{ role: 'owner' }] });
      expect(self.status).toBe(403);
      const other = await a.admin.patch(`/admins/${domainAdminId}`, { roles: [{ role: 'owner' }] });
      expect(other.status).toBe(403);
      const sideways = await a.admin.patch(`/admins/${domainAdminId}`, { roles: [{ role: 'org_admin', organizationId: b.orgId }] });
      expect(sideways.status).toBe(404);
      expect(await t.db.adminRole.count({ where: { role: 'owner' } })).toBe(1);
    });

    it('cannot see or touch the owner account', async () => {
      const ownerId = (await owner.get('/auth/me')).body.admin.id;
      expect((await a.admin.patch(`/admins/${ownerId}`, { name: 'Renamed' })).status).toBe(404);
      expect((await a.admin.patch(`/admins/${ownerId}`, { password: 'takeover-password-1' })).status).toBe(404);
      expect((await a.admin.delete(`/admins/${ownerId}`)).status).toBe(404);
    });

    it('cannot reach an administrator who also works for another organisation', async () => {
      const shared = await owner.post('/admins', {
        email: 'shared@example.net',
        name: 'Shared',
        password: 'shared-password-123',
        roles: [
          { role: 'org_admin', organizationId: a.orgId },
          { role: 'org_admin', organizationId: b.orgId },
        ],
      });
      expect(shared.status).toBe(201);
      expect((await a.admin.get('/admins')).body.items.map((x: { email: string }) => x.email)).not.toContain('shared@example.net');
      expect((await a.admin.patch(`/admins/${shared.body.id}`, { password: 'takeover-password-1' })).status).toBe(404);
      expect((await a.admin.delete(`/admins/${shared.body.id}`)).status).toBe(404);
      await owner.delete(`/admins/${shared.body.id}`);
    });

    it('cannot use owner-only areas', async () => {
      const agentCalls = t.queueAgent.calls.length;
      for (const res of [
        await a.admin.get('/queue'),
        await a.admin.post('/queue/flush'),
        await a.admin.delete('/queue/A1B2C3D4E5'),
        await a.admin.get('/services'),
        await a.admin.post('/organizations', { name: 'Another' }),
        await a.admin.delete(`/organizations/${a.orgId}`),
        await a.admin.patch(`/organizations/${a.orgId}`, { suspended: false }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('forbidden');
      }
      expect(t.queueAgent.calls.length).toBe(agentCalls);
    });

    it('cannot change someone else’s API tokens, and a token carries the same limits', async () => {
      const ownerToken = await owner.post('/api-tokens', { name: 'Owner token', currentPassword: OWNER.password }, { allowSecrets: true });
      expect((await a.admin.get('/api-tokens')).body.total).toBe(0);
      expect((await a.admin.delete(`/api-tokens/${ownerToken.body.id}`)).status).toBe(404);

      const mine = await a.admin.post('/api-tokens', { name: 'Alpha script', currentPassword: 'tenant-admin-pass-1' }, { allowSecrets: true });
      const script = t.client();
      script.bearer = mine.body.token;
      expect((await script.get('/domains')).body.items.map((d: { name: string }) => d.name)).toEqual(['alpha.example.org', 'alpha2.example.org']);
      expect((await script.get(`/mailboxes/${b.mailbox.id}`)).status).toBe(404);
      expect((await script.delete(`/mailboxes/${b.mailbox.id}`)).status).toBe(404);
      expect((await script.get('/queue')).status).toBe(403);
      expect(await t.db.mailbox.count({ where: { id: b.mailbox.id } })).toBe(1);
    });
  });

  describe('what an organisation administrator may do inside their own organisation', () => {
    it('manage domains, mailboxes, aliases and administrators', async () => {
      const renamed = await a.admin.patch(`/organizations/${a.orgId}`, { name: 'Alpha Ltd' });
      expect(renamed.status).toBe(200);
      const domain = await a.admin.post('/domains', { name: 'alpha3.example.org' });
      expect(domain.status).toBe(201);
      expect(domain.body.organizationId).toBe(a.orgId);
      // An organisation administrator still proves ownership with the TXT record.
      expect(domain.body).toMatchObject({ status: 'pending', verifiedAt: null });
      const mailbox = await a.admin.post('/mailboxes', { domainId: a.domain.id, localPart: 'new', password: 'new-password-12345' });
      expect(mailbox.status).toBe(201);
      const helper = await a.admin.post('/admins', { email: 'helper@alpha.example.org', name: 'Helper', password: 'helper-password-1', roles: [{ role: 'domain_admin', domainId: a.domain.id }] });
      expect(helper.status).toBe(201);
      expect((await a.admin.delete(`/admins/${helper.body.id}`)).status).toBe(200);
      expect((await a.admin.delete(`/mailboxes/${mailbox.body.id}`)).status).toBe(200);
      expect((await a.admin.delete(`/domains/${domain.body.id}`)).status).toBe(200);
      expect((await a.admin.post(`/domains/${a.domain.id}/dkim/rotate`)).status).toBe(200);
    });

    it('cannot claim a domain name another organisation has verified, and is not told that it is hosted here', async () => {
      const res = await a.admin.post('/domains', { name: 'bravo.example.com' });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({
        code: 'domain_unavailable',
        message: 'This domain cannot be added.',
        fields: { name: 'This domain cannot be added.' },
      });
      expect(JSON.stringify(res.body)).not.toMatch(/bravo|server|organi[sz]ation|already/i);
      // The owner, who sees every organisation anyway, is told the real reason.
      const asOwner = await owner.post('/domains', { organizationId: a.orgId, name: 'bravo.example.com' });
      expect(asOwner.status).toBe(409);
      expect(asOwner.body.error.code).toBe('domain_exists');
      expect(asOwner.body.error.message).toMatch(/another organisation/);
      // Its own domains get the plain answer.
      const own = await a.admin.post('/domains', { name: 'alpha.example.org' });
      expect(own.status).toBe(409);
      expect(own.body.error.code).toBe('domain_exists');
      expect(await t.db.domain.count({ where: { name: 'bravo.example.com', organizationId: b.orgId } })).toBe(1);
    });

    it('takes over a name another organisation has only added as pending, and tells that organisation without naming who', async () => {
      const squat = await b.admin.post('/domains', { name: 'squatted.example.net' });
      expect(squat.status).toBe(201);
      await b.admin.post('/mailboxes', { domainId: squat.body.id, localPart: 'early', password: 'early-password-123' });

      const claimed = await a.admin.post('/domains', { name: 'squatted.example.net' });
      expect(claimed.status).toBe(201);
      expect(claimed.body.organizationId).toBe(a.orgId);
      expect(claimed.body.status).toBe('pending');
      expect(claimed.body.verificationToken).not.toBe(squat.body.verificationToken);
      // Bravo's pending entry is gone, with what was in it.
      expect((await b.admin.get(`/domains/${squat.body.id}`)).status).toBe(404);
      expect(await t.db.mailbox.count({ where: { address: 'early@squatted.example.net' } })).toBe(0);

      const released = (await b.admin.get('/audit?action=domain.release')).body.items;
      expect(released).toHaveLength(1);
      expect(released[0]).toMatchObject({ actor: 'system', target: 'squatted.example.net', ip: null });
      expect(JSON.stringify(released[0])).not.toMatch(/alpha/i);
      const created = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.create', targetId: claimed.body.id } });
      expect(created).toMatchObject({ organizationId: a.orgId, details: { replacedPendingDomainId: squat.body.id } });

      // Once verified, it can no longer be taken.
      await verifyDomain(t, a.admin, claimed.body);
      expect((await b.admin.post('/domains', { name: 'squatted.example.net' })).status).toBe(409);
      await owner.delete(`/domains/${claimed.body.id}`);
    });

    it('lets the server owner add a domain verified at once, which replaces only a pending entry, never a verified one', async () => {
      const squat = await b.admin.post('/domains', { name: 'owner-claims.example.net' });
      expect(squat.body.status).toBe('pending');

      const added = await owner.post('/domains', { organizationId: a.orgId, name: 'owner-claims.example.net' });
      expect(added.status).toBe(201);
      expect(added.body).toMatchObject({ organizationId: a.orgId, status: 'verified', verifiedAt: expect.any(String) });
      expect((await b.admin.get(`/domains/${squat.body.id}`)).status).toBe(404);
      const created = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.create', targetId: added.body.id } });
      expect(created.details).toEqual({ replacedPendingDomainId: squat.body.id, verifiedBy: 'server owner' });
      // Verified, so nobody can take it now; the owner's own domains are never swept as pending.
      expect((await b.admin.post('/domains', { name: 'owner-claims.example.net' })).status).toBe(409);
      await t.db.domain.update({ where: { id: added.body.id }, data: { createdAt: new Date(Date.now() - 30 * 86400_000) } });
      await t.app.get(DomainsService).expirePending();
      expect((await owner.get(`/domains/${added.body.id}`)).status).toBe(200);

      // A name verified in another organisation still cannot be taken, by the owner either.
      const refused = await owner.post('/domains', { organizationId: b.orgId, name: 'owner-claims.example.net' });
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('domain_exists');
      expect(await t.db.domain.count({ where: { name: 'owner-claims.example.net' } })).toBe(1);
      await owner.delete(`/domains/${added.body.id}`);
    });
  });

  describe('other administrators’ API tokens', () => {
    it('an organisation administrator sees and revokes those of the administrators they manage', async () => {
      const made = await domainAdmin.post('/api-tokens', { name: 'Domain script', currentPassword: 'domain-admin-pass-1' }, { allowSecrets: true });
      expect(made.status).toBe(201);
      const list = await a.admin.get(`/admins/${domainAdminId}/api-tokens`);
      expect(list.status).toBe(200);
      expect(list.body.items.map((x: { name: string }) => x.name)).toEqual(['Domain script']);
      expect((await a.admin.delete(`/admins/${domainAdminId}/api-tokens/${made.body.id}`)).status).toBe(200);
      const script = t.client();
      script.bearer = made.body.token;
      expect((await script.get('/auth/me')).status).toBe(401);
    });

    it('but not those of another organisation’s administrators, or the owner’s', async () => {
      const bToken = await b.admin.post('/api-tokens', { name: 'Bravo script', currentPassword: 'tenant-admin-pass-1' }, { allowSecrets: true });
      const ownerId = (await owner.get('/auth/me')).body.admin.id;
      expect((await a.admin.get(`/admins/${b.adminId}/api-tokens`)).status).toBe(404);
      expect((await a.admin.delete(`/admins/${b.adminId}/api-tokens/${bToken.body.id}`)).status).toBe(404);
      expect((await a.admin.get(`/admins/${ownerId}/api-tokens`)).status).toBe(404);
      // A token id under an administrator one may manage does not reach someone else's token.
      expect((await a.admin.delete(`/admins/${domainAdminId}/api-tokens/${bToken.body.id}`)).status).toBe(404);
      // A domain administrator manages nobody's.
      expect((await domainAdmin.get(`/admins/${a.adminId}/api-tokens`)).status).toBe(403);
      expect(await t.db.apiToken.count({ where: { id: bToken.body.id } })).toBe(1);
      // The owner sees everyone's.
      expect((await owner.get(`/admins/${b.adminId}/api-tokens`)).body.total).toBe(1);
    });
  });

  describe('a domain administrator', () => {
    it('sees only their domain', async () => {
      expect((await domainAdmin.get('/domains')).body.items.map((d: { name: string }) => d.name)).toEqual(['alpha.example.org']);
      expect((await domainAdmin.get('/mailboxes')).body.items.map((m: { address: string }) => m.address)).toEqual(['team@alpha.example.org']);
      expect((await domainAdmin.get('/organizations')).body.total).toBe(0);
      expect((await domainAdmin.get(`/organizations/${a.orgId}`)).status).toBe(404);
      expect((await domainAdmin.get(`/domains/${a.otherDomain.id}`)).status).toBe(404);
      expect((await domainAdmin.get(`/domains/${b.domain.id}`)).status).toBe(404);
      expect((await domainAdmin.get('/stats/overview')).body).toEqual({
        organizationId: null,
        organizations: 0,
        domains: 1,
        mailboxes: 1,
        storageUsedMb: 2,
        usageUpdatedAt: expect.any(String),
        queueSize: null,
      });
    });

    it('manages mailboxes and aliases in that domain only', async () => {
      const mailbox = await domainAdmin.post('/mailboxes', { domainId: a.domain.id, localPart: 'intern', password: 'intern-password-1' });
      expect(mailbox.status).toBe(201);
      expect((await domainAdmin.patch(`/mailboxes/${mailbox.body.id}`, { quotaMb: 100 })).status).toBe(200);
      const alias = await domainAdmin.post('/aliases', { domainId: a.domain.id, source: 'interns', destinations: ['intern@alpha.example.org'] });
      expect(alias.status).toBe(201);
      expect((await domainAdmin.delete(`/aliases/${alias.body.id}`)).status).toBe(200);
      expect((await domainAdmin.delete(`/mailboxes/${mailbox.body.id}`)).status).toBe(200);

      // The same organisation's other domain is out of reach, and so is the other organisation.
      for (const domainId of [a.otherDomain.id, b.domain.id]) {
        expect((await domainAdmin.post('/mailboxes', { domainId, localPart: 'nope', password: 'nope-password-123' })).status).toBe(404);
        expect((await domainAdmin.post('/aliases', { domainId, source: 'nope', destinations: ['team@alpha.example.org'] })).status).toBe(404);
      }
      expect((await domainAdmin.delete(`/mailboxes/${b.mailbox.id}`)).status).toBe(404);
      expect((await domainAdmin.post(`/mailboxes/${b.mailbox.id}/password`, { password: 'new-password-12345' })).status).toBe(404);
    });

    it('cannot change domain settings, administrators, the audit log or owner areas', async () => {
      for (const res of [
        await domainAdmin.patch(`/domains/${a.domain.id}`, { catchAllEnabled: true }),
        await domainAdmin.delete(`/domains/${a.domain.id}`),
        await domainAdmin.post(`/domains/${a.domain.id}/dkim/rotate`),
        await domainAdmin.post('/domains', { name: 'mine.example.org' }),
        await domainAdmin.get('/admins'),
        await domainAdmin.post('/admins', { email: 'x@example.net', name: 'X', password: 'x-password-12345', roles: [{ role: 'domain_admin', domainId: a.domain.id }] }),
        await domainAdmin.delete(`/admins/${a.adminId}`),
        await domainAdmin.get('/audit'),
        await domainAdmin.get('/queue'),
        await domainAdmin.get('/services'),
        await domainAdmin.patch(`/organizations/${a.orgId}`, { name: 'Mine' }),
      ]) {
        expect(res.status).toBe(403);
      }
      expect((await domainAdmin.patch(`/admins/${a.adminId}`, { name: 'Renamed' })).status).toBe(404);
    });

    it('may change their own name and password, but not their roles', async () => {
      const renamed = await domainAdmin.patch(`/admins/${domainAdminId}`, { name: 'New Name' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.name).toBe('New Name');
      expect((await domainAdmin.patch(`/admins/${domainAdminId}`, { roles: [{ role: 'org_admin', organizationId: a.orgId }] })).status).toBe(403);
      expect((await domainAdmin.patch(`/admins/${domainAdminId}`, { disabled: true })).status).toBe(403);
    });
  });

  describe('when access is taken away', () => {
    it('an administrator left with no role can do nothing but see who they are', async () => {
      // Deleting the domain removes the domain administrator's only role.
      const lonely = await owner.post('/domains', { organizationId: a.orgId, name: 'lonely.example.org' });
      const created = await owner.post('/admins', { email: 'lonely@example.net', name: 'Lonely', password: 'lonely-password-1', roles: [{ role: 'domain_admin', domainId: lonely.body.id }] });
      const c = t.client();
      await c.login('lonely@example.net', 'lonely-password-1');
      expect((await c.get('/domains')).body.total).toBe(1);
      await owner.delete(`/domains/${lonely.body.id}`);

      const me = await c.get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.roles).toEqual([]);
      for (const route of ['/domains', '/mailboxes', '/aliases', '/organizations', '/stats/overview', '/admins', '/audit']) {
        expect((await c.get(route)).status, route).toBe(403);
      }
      await owner.delete(`/admins/${created.body.id}`);
    });

    it('a suspended organisation’s administrator keeps working only inside it', async () => {
      await owner.patch(`/organizations/${b.orgId}`, { suspended: true });
      expect((await b.admin.get('/domains')).body.total).toBe(2);
      expect((await b.admin.get(`/domains/${a.domain.id}`)).status).toBe(404);
      expect((await b.admin.patch(`/organizations/${b.orgId}`, { suspended: false })).status).toBe(403);
      await owner.patch(`/organizations/${b.orgId}`, { suspended: false });
    });
  });
});
