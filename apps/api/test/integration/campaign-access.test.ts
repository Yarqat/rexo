import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { authenticator } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_KEY } from '../../src/auth/decorators';
import { INTERNAL_KEY } from '../../src/internal/internal.guard';
import { type Client, OWNER, PUBLIC_IP, startApp, type TestApp, verifyDomain } from './harness';

interface Route {
  method: string;
  /** Without the /api/v1 prefix, with `:params` as Nest declares them. */
  path: string;
  open: boolean;
}

/** Every route the application serves, read from the controllers Nest registered. */
function allRoutes(t: TestApp): Route[] {
  const routes: Route[] = [];
  const join = (...parts: string[]) =>
    `/${parts
      .flatMap((p) => p.split('/'))
      .filter(Boolean)
      .join('/')}`;
  for (const mod of t.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!type?.prototype) continue;
      const base = Reflect.getMetadata(PATH_METADATA, type) as string | string[] | undefined;
      const classOpen = Boolean(Reflect.getMetadata(PUBLIC_KEY, type) || Reflect.getMetadata(INTERNAL_KEY, type));
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        if (name === 'constructor') continue;
        const handler = (type.prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (path === undefined || method === undefined) continue;
        const open = classOpen || Boolean(Reflect.getMetadata(PUBLIC_KEY, handler) || Reflect.getMetadata(INTERNAL_KEY, handler));
        for (const b of [base ?? ''].flat()) {
          for (const p of [path].flat()) routes.push({ method: RequestMethod[method], path: join(b, p), open });
        }
      }
    }
  }
  return routes;
}

/** Routes a campaign-only account may use: its own account, and campaigns. */
const OWN_ACCOUNT = new Set([
  'POST /auth/logout',
  'GET /auth/me',
  'POST /auth/mfa/enroll',
  'POST /auth/mfa/confirm',
  'POST /auth/mfa/recovery-codes',
  'DELETE /auth/mfa',
  'GET /auth/passkeys',
  'POST /auth/passkeys/registration-options',
  'POST /auth/passkeys',
  'DELETE /auth/passkeys/:id',
  'PATCH /admins/:id',
  // The panel's search box: campaign items only, for this account (see search.test.ts).
  'GET /search',
  'GET /search/context',
]);
const CAMPAIGN_PATH = /^\/(campaigns|campaign-(?!access)[a-z-]+|sending-domains)(\/|$)/;
/** Campaign routes that stay with the owner and organisation administrators. */
const CAMPAIGN_ADMIN_ONLY = new Set([
  'POST /sending-domains',
  'PATCH /sending-domains/:id',
  'DELETE /sending-domains/:id',
  'POST /sending-domains/:id/warmup',
  'DELETE /sending-domains/:id/warmup',
  // Send through: choosing the provider, its credentials, tests and the events URL.
  'PUT /sending-domains/:id/send-through',
  'DELETE /sending-domains/:id/send-through',
  'POST /sending-domains/:id/send-through/test',
  'POST /sending-domains/:id/send-through/webhook',
  'POST /campaign-verification',
  'DELETE /campaign-verification',
  // Letting workflow webhooks reach internal addresses, and their signing secret.
  'PUT /campaign-workflow-settings',
  'POST /campaign-workflow-settings/secret',
  // Organisation defaults (Campaigns -> Settings): readable, not changeable.
  'PATCH /campaign-settings',
]);

function allowedForCampaignManager(route: Route): boolean {
  const key = `${route.method} ${route.path}`;
  if (OWN_ACCOUNT.has(key)) return true;
  return CAMPAIGN_PATH.test(route.path) && !CAMPAIGN_ADMIN_ONLY.has(key);
}

describe('campaign access', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let adminA: Client;
  let adminB: Client;
  let domainA: { id: string; name: string; verificationToken: string };
  let sara: { id: string; address: string };
  let sendingId: string;
  let sara$: Client;
  let saraAdminId: string;
  const SARA_PASSWORD = 'sara-mailbox-pass-1';

  async function setupSending(organizationId: string, domainName: string): Promise<string> {
    const domain = (await owner.post('/domains', { organizationId, name: domainName })).body;
    await verifyDomain(t, owner, domain);
    const created = await owner.post('/sending-domains', { parentDomainId: domain.id, name: 'news' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const full = `news.${domainName}`;
    t.dns.mxRecords.set(full, [{ priority: 10, exchange: 'mail.example.org' }]);
    t.dns.txtRecords.set(full, ['v=spf1 mx ~all']);
    t.dns.txtRecords.set(created.body.dkimRecord.name, [created.body.dkimRecord.value]);
    t.dns.txtRecords.set(`_dmarc.${domainName}`, ['v=DMARC1; p=none']);
    t.dns.ptrRecords.set(PUBLIC_IP, ['mail.example.org']);
    expect((await owner.post(`/sending-domains/${created.body.id}/check`)).body.status).toBe('verified');
    return created.body.id;
  }

  async function signIn(email: string, password: string): Promise<Client> {
    const c = t.client();
    const res = await c.login(email, password);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return c;
  }

  beforeAll(async () => {
    t = await startApp({ REXO_CAMPAIGNS_ENGINE_TIMER: '0' });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    for (const [email, org] of [
      ['admin@alpha.example.org', orgA],
      ['admin@bravo.example.com', orgB],
    ] as const) {
      const res = await owner.post('/admins', { email, name: 'Org admin', password: 'org-admin-pass-1', roles: [{ role: 'org_admin', organizationId: org }] });
      expect(res.status).toBe(201);
    }
    adminA = await signIn('admin@alpha.example.org', 'org-admin-pass-1');
    adminB = await signIn('admin@bravo.example.com', 'org-admin-pass-1');

    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    sara = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'sara', displayName: 'Sara Example', password: SARA_PASSWORD })).body;
    sendingId = await setupSending(orgA, 'alpha.example.net');
  });
  afterAll(async () => {
    await t.close();
  });

  describe('giving a mailbox user access', () => {
    it('is refused to another organisation and to someone without an administrator role', async () => {
      expect((await adminB.post('/campaign-access', { signIn: 'mailbox', mailboxId: sara.id })).status).toBe(404);
      expect((await adminB.get('/campaign-access')).body.items).toEqual([]);
    });

    it('creates a sign-in that uses the mailbox address and password', async () => {
      const res = await adminA.post('/campaign-access', { signIn: 'mailbox', mailboxId: sara.id });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ email: sara.address, name: 'Sara Example', signIn: 'mailbox', organizationId: orgA, organizationName: 'Example Org', otherAccess: false });
      saraAdminId = res.body.adminId;

      const list = await adminA.get('/campaign-access');
      expect(list.body.items.map((p: { email: string }) => p.email)).toEqual([sara.address]);
      expect((await adminA.post('/campaign-access', { signIn: 'mailbox', mailboxId: sara.id })).body.error.code).toBe('already_has_access');

      const audit = await owner.get('/audit?action=campaigns.access.*');
      expect(audit.body.items[0]).toMatchObject({ action: 'campaigns.access.grant', target: sara.address, organizationId: orgA });
    });

    it('signs in with the mailbox password only', async () => {
      const wrong = await t.client().login(sara.address, 'not-the-password-1');
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('invalid_credentials');
      // bcrypt reads 72 bytes; a longer password that starts with the right one is still wrong.
      expect((await t.client().login(sara.address, SARA_PASSWORD + 'x'.repeat(80))).status).toBe(401);

      sara$ = await signIn(sara.address, SARA_PASSWORD);
      const me = await sara$.get('/auth/me');
      expect(me.body.roles).toEqual([{ role: 'campaign_manager', organizationId: orgA, domainId: null }]);
      expect(me.body.admin.mailboxSignIn).toBe(true);
      expect(me.body.organizations).toEqual([{ id: orgA, name: 'Example Org' }]);
    });

    it('cannot change the password or address from the admin panel', async () => {
      const own = await sara$.patch(`/admins/${saraAdminId}`, { password: 'another-password-1', currentPassword: SARA_PASSWORD });
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe('mailbox_sign_in');
      expect((await owner.patch(`/admins/${saraAdminId}`, { password: 'another-password-1' })).body.error.code).toBe('mailbox_sign_in');
      expect((await owner.patch(`/admins/${saraAdminId}`, { email: 'other@example.org' })).body.error.code).toBe('mailbox_sign_in');
      expect((await owner.patch(`/admins/${saraAdminId}`, { roles: [{ role: 'org_admin', organizationId: orgA }] })).body.error.code).toBe('mailbox_sign_in');
      const renamed = await sara$.patch(`/admins/${saraAdminId}`, { name: 'Sara E.' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.name).toBe('Sara E.');
    });
  });

  describe('a campaign-only account', () => {
    it('does campaign work in its organisation', async () => {
      expect((await sara$.get('/sending-domains')).body.items.map((d: { id: string }) => d.id)).toEqual([sendingId]);
      expect((await sara$.post(`/sending-domains/${sendingId}/check`)).status).toBe(200);
      expect((await sara$.get(`/sending-domains/${sendingId}/health`)).status).toBe(200);

      const list = await sara$.post('/campaign-lists', { name: 'News', sendingDomainId: sendingId, fromName: 'Alpha', postalAddress: '1 Example Street' });
      expect(list.status, JSON.stringify(list.body)).toBe(201);
      expect(list.body.organizationId).toBe(orgA);
      const sub = await sara$.post(`/campaign-lists/${list.body.id}/subscribers`, { email: 'reader@example.net', consentNote: 'Shop', consentConfirmed: true });
      expect(sub.status).toBe(201);
      expect((await sara$.get(`/campaign-lists/${list.body.id}/form`)).status).toBe(200);
      expect((await sara$.post('/campaign-templates', { name: 'Plain', html: '<p>Hi</p>' })).status).toBe(201);

      const campaign = await sara$.post('/campaigns', {
        name: 'Spring',
        listId: list.body.id,
        sendingDomainId: sendingId,
        subject: 'Hello',
        fromLocalPart: 'news',
        html: '<html><body><p>Hi</p></body></html>',
      });
      expect(campaign.status, JSON.stringify(campaign.body)).toBe(201);
      expect((await sara$.post(`/campaigns/${campaign.body.id}/preview`, {})).status).toBe(200);
      const scheduled = await sara$.post(`/campaigns/${campaign.body.id}/schedule`, { at: new Date(Date.now() + 86400000).toISOString() });
      expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
      expect((await sara$.post(`/campaigns/${campaign.body.id}/cancel`)).status).toBe(200);
      expect((await sara$.get(`/campaigns/${campaign.body.id}/report`)).status).toBe(200);

      const suppression = await sara$.post('/campaign-suppressions', { email: 'nobody@example.net' });
      expect(suppression.status, JSON.stringify(suppression.body)).toBe(201);
      expect((await sara$.delete(`/campaign-suppressions/${suppression.body.id}`)).status).toBe(200);
      expect((await sara$.get('/campaign-verification')).body).toMatchObject({ organizationId: orgA, keySet: false });
      expect((await sara$.post('/campaign-verification/check', { email: 'reader@example.net' })).body.error.code).toBe('verification_not_set_up');
    });

    it('sees nothing of another organisation', async () => {
      const sdB = await setupSending(orgB, 'bravo.example.net');
      const listB = (await owner.post('/campaign-lists', { name: 'B', sendingDomainId: sdB, fromName: 'B', postalAddress: '1 B Street' })).body;
      expect((await sara$.get(`/campaign-lists/${listB.id}`)).status).toBe(404);
      expect((await sara$.get(`/sending-domains/${sdB}`)).status).toBe(404);
      expect((await sara$.get(`/campaign-lists?organizationId=${orgB}`)).body.items).toEqual([]);
      expect((await sara$.post('/campaign-templates', { name: 'X', html: '<p>x</p>', organizationId: orgB })).status).toBe(404);
    });

    it('cannot change sending domains, warm-up or the verification account, or give access', async () => {
      const parent = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'alpha.example.net');
      expect((await sara$.post('/sending-domains', { parentDomainId: parent.id, name: 'mail' })).status).toBe(403);
      expect((await sara$.patch(`/sending-domains/${sendingId}`, { dailyCap: 10 })).status).toBe(403);
      expect((await sara$.post(`/sending-domains/${sendingId}/warmup`, { target: 5000 })).status).toBe(403);
      expect((await sara$.delete(`/sending-domains/${sendingId}/warmup`)).status).toBe(403);
      expect((await sara$.delete(`/sending-domains/${sendingId}`)).status).toBe(403);
      expect((await sara$.post('/campaign-verification', { provider: 'zerobounce', apiKey: 'zb-key-12345678' })).status).toBe(403);
      expect((await sara$.delete('/campaign-verification')).status).toBe(403);
      expect((await sara$.get('/campaign-access')).status).toBe(403);
      expect((await sara$.post('/campaign-access', { signIn: 'separate', email: 'x@example.net', name: 'X', password: 'some-password-1' })).status).toBe(403);
      expect((await sara$.post('/api-tokens', { name: 'Script', currentPassword: SARA_PASSWORD })).status).toBe(403);
      expect((await sara$.get('/api-tokens')).status).toBe(403);
    });

    it('is refused on every route that is not campaigns or its own account', async () => {
      const routes = allRoutes(t);
      // A sanity check that the list really is every route.
      expect(routes.length).toBeGreaterThan(200);
      expect(routes.some((r) => r.method === 'GET' && r.path === '/mailboxes')).toBe(true);
      const checked: string[] = [];
      const wrong: string[] = [];
      for (const route of routes) {
        // Public routes need no sign-in; internal ones only take webmail's token.
        if (route.open) continue;
        const key = `${route.method} ${route.path}`;
        if (key === 'POST /auth/logout') continue; // tried last, below
        const url = route.path.replace(/:[A-Za-z]+/g, randomUUID()).replace(/\*[A-Za-z]*/g, 'x');
        const res = await sara$.request(route.method, url, route.method === 'GET' || route.method === 'DELETE' ? {} : { body: {} });
        checked.push(key);
        const allowed = allowedForCampaignManager(route);
        if (allowed && (res.status === 401 || res.status === 403)) wrong.push(`${key} answered ${res.status}, should be allowed`);
        if (!allowed && res.status !== 403 && res.status !== 404) wrong.push(`${key} answered ${res.status}, should be refused`);
      }
      expect(wrong).toEqual([]);
      expect(checked.filter((k) => allowedForCampaignManager({ method: k.split(' ')[0] as string, path: k.split(' ')[1] as string, open: false })).length).toBeGreaterThan(40);
      // Still signed in after all that.
      expect((await sara$.get('/auth/me')).status).toBe(200);
    });

    it('can turn on two-step sign-in like any account, confirming with the mailbox password', async () => {
      const enroll = await sara$.post('/auth/mfa/enroll');
      expect(enroll.status).toBe(200);
      const confirm = await sara$.post('/auth/mfa/confirm', { code: authenticator.generate(enroll.body.secret) });
      expect(confirm.status).toBe(200);
      const needs = await t.client().login(sara.address, SARA_PASSWORD);
      expect(needs.status).toBe(401);
      expect(needs.body.error.code).toBe('mfa_required');
      const off = await sara$.request('DELETE', '/auth/mfa', { body: { currentPassword: SARA_PASSWORD } });
      expect(off.status, JSON.stringify(off.body)).toBe(200);
    });
  });

  describe('the mailbox decides', () => {
    it('a mailbox that cannot sign in closes the admin panel at once', async () => {
      expect((await owner.patch(`/mailboxes/${sara.id}`, { canLogin: false })).status).toBe(200);
      expect((await sara$.get('/campaigns')).status).toBe(401);
      const refused = await t.client().login(sara.address, SARA_PASSWORD);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('mailbox_unavailable');
      // Without the right password, the same answer as for anyone else.
      expect((await t.client().login(sara.address, 'wrong-password-12')).body.error.code).toBe('invalid_credentials');
      await owner.patch(`/mailboxes/${sara.id}`, { canLogin: true });
      sara$ = await signIn(sara.address, SARA_PASSWORD);
    });

    it('a suspended organisation closes it too', async () => {
      await owner.patch(`/organizations/${orgA}`, { suspended: true });
      expect((await sara$.get('/campaigns')).status).toBe(401);
      await owner.patch(`/organizations/${orgA}`, { suspended: false });
      sara$ = await signIn(sara.address, SARA_PASSWORD);
    });

    it('a new mailbox password ends the sessions and becomes the sign-in password', async () => {
      expect((await owner.post(`/mailboxes/${sara.id}/password`, { password: 'sara-new-pass-22' })).status).toBeLessThan(300);
      expect((await sara$.get('/campaigns')).status).toBe(401);
      expect((await t.client().login(sara.address, SARA_PASSWORD)).status).toBe(401);
      sara$ = await signIn(sara.address, 'sara-new-pass-22');
    });

    it('a shared mailbox cannot be given access', async () => {
      const team = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'team', password: 'team-mailbox-pass-1' })).body;
      await t.db.mailbox.update({ where: { id: team.id }, data: { shared: true } });
      expect((await adminA.post('/campaign-access', { signIn: 'mailbox', mailboxId: team.id })).status).toBe(404);
    });
  });

  describe('a separate sign-in', () => {
    let carlId: string;

    it('is created with a name, email address and password, in the caller organisation', async () => {
      const short = await adminA.post('/campaign-access', { signIn: 'separate', email: 'carl@agency.example', name: 'Carl', password: 'short' });
      expect(short.status).toBe(400);
      const res = await adminA.post('/campaign-access', { signIn: 'separate', email: 'Carl@Agency.example', name: 'Carl Agency', password: 'carl-password-1' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ email: 'carl@agency.example', signIn: 'separate', organizationId: orgA });
      carlId = res.body.adminId;
      // An organisation administrator cannot give access in another organisation.
      expect((await adminA.post('/campaign-access', { signIn: 'separate', email: 'd@agency.example', name: 'D', password: 'dee-password-1', organizationId: orgB })).status).toBe(404);
    });

    it('signs in to campaigns only, and API tokens never carry campaign access', async () => {
      const carl = await signIn('carl@agency.example', 'carl-password-1');
      expect((await carl.get('/campaigns')).status).toBe(200);
      expect((await carl.get('/domains')).status).toBe(403);
      expect((await carl.get('/organizations')).status).toBe(403);
      expect((await carl.get('/stats/overview')).status).toBe(403);
      const changed = await carl.patch(`/admins/${carlId}`, { password: 'carl-password-2', currentPassword: 'carl-password-1' });
      expect(changed.status).toBe(200);
    });

    it('cannot be added to an administrator who already has access, or to someone else outside the organisation', async () => {
      const self = await adminA.post('/campaign-access', { signIn: 'separate', email: 'admin@alpha.example.org', name: 'X' });
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('cannot_change_self');
      const res = await owner.post('/campaign-access', { signIn: 'separate', email: 'admin@alpha.example.org', name: 'X', organizationId: orgA });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_has_access');
      const other = await adminA.post('/campaign-access', { signIn: 'separate', email: 'admin@bravo.example.com', name: 'X' });
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('email_taken');
      expect((await adminA.post('/campaign-access', { signIn: 'separate', email: OWNER.email, name: 'X' })).body.error.code).toBe('already_has_access');
    });

    it('is kept, signed out and without access, when its access is removed', async () => {
      const carl = await signIn('carl@agency.example', 'carl-password-2');
      expect((await adminB.delete(`/campaign-access/${carlId}`)).status).toBe(404);
      const res = await adminA.delete(`/campaign-access/${carlId}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, accountDeleted: false });
      expect((await carl.get('/campaigns')).status).toBe(401);
      expect(await t.db.adminRole.count({ where: { adminId: carlId } })).toBe(0);
      const audit = await owner.get('/audit?action=campaigns.access.revoke');
      expect(audit.body.items[0]).toMatchObject({ target: 'carl@agency.example', organizationId: orgA });
    });

    it('can be given access again, and deleted with its access', async () => {
      const again = await adminA.post('/campaign-access', { signIn: 'separate', email: 'carl@agency.example', name: 'Carl' });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      expect(again.body.adminId).toBe(carlId);
      const res = await adminA.delete(`/campaign-access/${carlId}?deleteAccount=true`);
      expect(res.body).toEqual({ ok: true, accountDeleted: true });
      expect(await t.db.admin.count({ where: { id: carlId } })).toBe(0);
    });

    it('added to an organisation administrator elsewhere, gives campaign access there without changing anything else', async () => {
      const both = await owner.post('/campaign-access', { signIn: 'separate', email: 'admin@bravo.example.com', organizationId: orgA });
      expect(both.status, JSON.stringify(both.body)).toBe(201);
      expect(both.body.otherAccess).toBe(true);
      const bravo = await signIn('admin@bravo.example.com', 'org-admin-pass-1');
      expect((await bravo.get(`/campaign-lists?organizationId=${orgA}`)).body.items.length).toBeGreaterThan(0);
      // Campaign access does not reach the rest of organisation A.
      expect((await bravo.get(`/domains?organizationId=${orgA}`)).body.items).toEqual([]);
      expect((await bravo.post('/sending-domains', { parentDomainId: domainA.id, name: 'promo' })).status).toBe(404);
      expect((await bravo.patch(`/sending-domains/${sendingId}`, { dailyCap: 10 })).status).toBe(404);
      expect((await bravo.post('/campaign-verification', { provider: 'zerobounce', apiKey: 'zb-key-12345678', organizationId: orgA })).status).toBe(404);
      // Editing roles on the Administrators page keeps campaign access.
      const admin = (await owner.get('/admins?q=admin@bravo')).body.items[0];
      await owner.patch(`/admins/${admin.id}`, { roles: [{ role: 'org_admin', organizationId: orgB }] });
      expect(await t.db.adminRole.count({ where: { adminId: admin.id, role: 'campaign_manager' } })).toBe(1);
      // A token made by this account acts without the campaign role.
      const signedIn = await signIn('admin@bravo.example.com', 'org-admin-pass-1');
      const token = await signedIn.post('/api-tokens', { name: 'Script', currentPassword: 'org-admin-pass-1' }, { allowSecrets: true });
      expect(token.status).toBe(201);
      const script = t.client();
      script.bearer = token.body.token;
      expect((await script.get(`/campaign-lists?organizationId=${orgA}`)).body.items).toEqual([]);
      expect((await script.get(`/campaign-lists?organizationId=${orgB}`)).status).toBe(200);
    });
  });

  describe('removing access from a mailbox user', () => {
    it('deletes their admin-panel account and ends the session at once; the mailbox stays', async () => {
      const res = await adminA.delete(`/campaign-access/${saraAdminId}`);
      expect(res.body).toEqual({ ok: true, accountDeleted: true });
      expect((await sara$.get('/campaigns')).status).toBe(401);
      expect(await t.db.admin.count({ where: { id: saraAdminId } })).toBe(0);
      expect(await t.db.mailbox.count({ where: { id: sara.id } })).toBe(1);
      expect((await t.client().login(sara.address, 'sara-new-pass-22')).status).toBe(401);
    });

    it('goes with the mailbox when the mailbox is deleted', async () => {
      const granted = await owner.post('/campaign-access', { signIn: 'mailbox', mailboxId: sara.id });
      expect(granted.status).toBe(201);
      const s = await signIn(sara.address, 'sara-new-pass-22');
      expect((await s.post('/auth/logout')).status).toBe(200);
      expect((await owner.delete(`/mailboxes/${sara.id}`)).status).toBe(200);
      expect(await t.db.admin.count({ where: { id: granted.body.adminId } })).toBe(0);
    });
  });
});
