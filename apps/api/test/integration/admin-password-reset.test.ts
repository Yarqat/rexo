import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/common/crypto';
import { type Client, HOSTNAME, OWNER, startApp, type TestApp } from './harness';

const PASSWORD = 'first-good-password-1';
const NEW_PASSWORD = 'chosen-by-them-password-2';

/**
 * Helping an administrator who is locked out, from Access, Administrators:
 * a one-time reset link, signing them out everywhere, and removing their
 * second factor. Owners may help anyone but themselves; an organisation's
 * administrator only the administrators they manage.
 */
describe('helping a locked-out administrator', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;

  const addAdmin = async (email: string, roles: unknown[]): Promise<{ id: string; client: Client }> => {
    const res = await owner.post('/admins', { email, name: email.split('@')[0], password: PASSWORD, roles });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = t.client();
    expect((await client.login(email, PASSWORD)).status).toBe(200);
    return { id: res.body.id, client };
  };

  const linkFor = async (by: Client, id: string): Promise<{ status: number; body: any }> =>
    by.post(`/admins/${id}/password-reset-link`, {});

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
  });
  afterAll(async () => {
    await t.close();
  });

  describe('reset links', () => {
    it('makes a link that is stored only as a hash, and records who made it', async () => {
      const ada = await addAdmin('ada@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const res = await linkFor(owner, ada.id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'token', 'url']);
      expect(res.body.url).toBe(`https://${HOSTNAME}/admin/reset-password#${res.body.token}`);
      expect(res.body.token.length).toBeGreaterThanOrEqual(40);
      const hours = (new Date(res.body.expiresAt).getTime() - Date.now()) / 3600000;
      expect(hours).toBeGreaterThan(23.9);
      expect(hours).toBeLessThanOrEqual(24);

      const rows = await t.db.adminPasswordReset.findMany({ where: { adminId: ada.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tokenHash).toBe(sha256(res.body.token));
      expect(JSON.stringify(rows)).not.toContain(res.body.token);

      const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.password_reset_link', targetId: ada.id } });
      expect(audit).toMatchObject({ actor: OWNER.email, target: 'ada@example.org', organizationId: orgA });
      expect(JSON.stringify(audit)).not.toContain(res.body.token);

      // Making the link changes nothing yet: the old password still works.
      expect((await t.client().login('ada@example.org', PASSWORD)).status).toBe(200);
    });

    it('lets the person choose a new password once, signing them out everywhere', async () => {
      const bea = await addAdmin('bea@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const { token } = (await linkFor(owner, bea.id)).body;
      const visitor = t.client();

      const info = await visitor.post('/auth/password-reset/check', { token });
      expect(info.status).toBe(200);
      expect(info.body).toEqual({ email: 'bea@example.org', name: 'bea', expiresAt: expect.any(String) });

      // A password that breaks the rules is refused and does not use up the link.
      const weak = await visitor.post('/auth/password-reset', { token, password: 'short' });
      expect(weak.status).toBe(400);
      expect(weak.body.error.fields.password).toMatch(/at least 10/);
      expect((await visitor.post('/auth/password-reset/check', { token })).status).toBe(200);

      const done = await visitor.post('/auth/password-reset', { token, password: NEW_PASSWORD });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect(done.body).toEqual({ email: 'bea@example.org' });
      // The reset itself does not sign the visitor in.
      expect(done.setCookies.filter((c) => c.startsWith('rexo_session='))).toEqual([]);

      expect((await bea.client.get('/auth/me')).status).toBe(401);
      expect((await t.client().login('bea@example.org', PASSWORD)).status).toBe(401);
      expect((await t.client().login('bea@example.org', NEW_PASSWORD)).status).toBe(200);

      // Once only.
      const again = await visitor.post('/auth/password-reset', { token, password: 'yet-another-password-3' });
      expect(again.status).toBe(410);
      expect(again.body.error.code).toBe('reset_link_invalid');
      expect((await visitor.post('/auth/password-reset/check', { token })).status).toBe(410);
      expect((await t.client().login('bea@example.org', NEW_PASSWORD)).status).toBe(200);

      const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.password_reset', targetId: bea.id } });
      expect(audit).toMatchObject({ actor: 'bea@example.org', actorId: bea.id, organizationId: orgA });
      expect(audit?.details).toMatchObject({ via: 'reset_link', signedOut: 1 });
    });

    it('lets only one of two requests with the same link through', async () => {
      const cy = await addAdmin('cy@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const { token } = (await linkFor(owner, cy.id)).body;
      const results = await Promise.all([
        t.client().post('/auth/password-reset', { token, password: 'racing-password-one-1' }),
        t.client().post('/auth/password-reset', { token, password: 'racing-password-two-2' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    });

    it('stops working after 24 hours', async () => {
      const dee = await addAdmin('dee@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const { token } = (await linkFor(owner, dee.id)).body;
      await t.db.adminPasswordReset.updateMany({ where: { adminId: dee.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await t.client().post('/auth/password-reset/check', { token })).status).toBe(410);
      const res = await t.client().post('/auth/password-reset', { token, password: NEW_PASSWORD });
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('reset_link_invalid');
      expect((await t.client().login('dee@example.org', PASSWORD)).status).toBe(200);
    });

    it('replaces an unused earlier link with the new one, and refuses made-up tokens', async () => {
      const eve = await addAdmin('eve@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const first = (await linkFor(owner, eve.id)).body.token;
      const second = (await linkFor(owner, eve.id)).body.token;
      expect((await t.client().post('/auth/password-reset/check', { token: first })).status).toBe(410);
      expect((await t.client().post('/auth/password-reset/check', { token: second })).status).toBe(200);
      expect((await t.client().post('/auth/password-reset/check', { token: 'not-a-real-token' })).status).toBe(410);
      expect((await t.client().post('/auth/password-reset', { token: 'x'.repeat(201), password: NEW_PASSWORD })).status).toBe(400);
    });

    it('stops working when the account is turned off, or its password is set another way', async () => {
      const fay = await addAdmin('fay@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const { token } = (await linkFor(owner, fay.id)).body;
      await owner.patch(`/admins/${fay.id}`, { disabled: true });
      expect((await t.client().post('/auth/password-reset/check', { token })).status).toBe(410);
      const refused = await linkFor(owner, fay.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('account_disabled');

      await owner.patch(`/admins/${fay.id}`, { disabled: false });
      const fresh = (await linkFor(owner, fay.id)).body.token;
      await owner.patch(`/admins/${fay.id}`, { password: 'set-by-the-owner-4' });
      expect((await t.client().post('/auth/password-reset/check', { token: fresh })).status).toBe(410);
    });

    it('is only made from a browser session, not with an API token', async () => {
      const gil = await addAdmin('gil@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const token = (await owner.post('/api-tokens', { name: 'script', currentPassword: OWNER.password }, { allowSecrets: true })).body
        .token as string;
      const script = t.client();
      script.bearer = token;
      const res = await script.post(`/admins/${gil.id}/password-reset-link`, {});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('session_required');
    });
  });

  describe('who may help whom', () => {
    let orgAdminA: { id: string; client: Client };
    let inA: { id: string; client: Client };
    let inB: { id: string; client: Client };
    let ownerId: string;

    beforeAll(async () => {
      orgAdminA = await addAdmin('lead-a@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      inA = await addAdmin('member-a@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      inB = await addAdmin('member-b@example.org', [{ role: 'org_admin', organizationId: orgB }]);
      ownerId = (await owner.get('/auth/me')).body.admin.id;
    });

    it('lets an organisation administrator help the administrators of their organisation', async () => {
      const res = await linkFor(orgAdminA.client, inA.id);
      expect(res.status).toBe(200);
      const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.password_reset_link', targetId: inA.id } });
      expect(audit?.actor).toBe('lead-a@example.org');
      expect((await orgAdminA.client.post(`/admins/${inA.id}/sign-out`, {})).status).toBe(200);
    });

    it("never lets an organisation administrator act on an owner or another organisation's administrator", async () => {
      for (const id of [ownerId, inB.id]) {
        expect((await linkFor(orgAdminA.client, id)).status).toBe(404);
        expect((await orgAdminA.client.post(`/admins/${id}/sign-out`, {})).status).toBe(404);
        expect((await orgAdminA.client.patch(`/admins/${id}`, { resetMfa: true })).status).toBe(404);
      }
      expect(await t.db.adminPasswordReset.count({ where: { adminId: { in: [ownerId, inB.id] } } })).toBe(0);
    });

    it('refuses these actions on your own account, so nobody locks themselves (or the last owner) out', async () => {
      const link = await linkFor(owner, ownerId);
      expect(link.status).toBe(403);
      expect(link.body.error.code).toBe('cannot_change_self');
      const out = await owner.post(`/admins/${ownerId}/sign-out`, {});
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe('cannot_change_self');
      expect((await owner.patch(`/admins/${ownerId}`, { resetMfa: true })).status).toBe(403);
      expect((await owner.get('/auth/me')).status).toBe(200);
    });

    it('lets an owner help another owner', async () => {
      const second = await addAdmin('second-owner@example.org', [{ role: 'owner' }]);
      expect((await linkFor(owner, second.id)).status).toBe(200);
    });
  });

  describe('signing out everywhere', () => {
    it('ends every session but keeps API tokens, with an audit entry', async () => {
      const hal = await addAdmin('hal@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      const second = t.client();
      await second.login('hal@example.org', PASSWORD);
      const apiToken = (await hal.client.post('/api-tokens', { name: 'script', currentPassword: PASSWORD }, { allowSecrets: true })).body
        .token as string;

      const res = await owner.post(`/admins/${hal.id}/sign-out`, {});
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ signedOut: 2 });
      expect((await hal.client.get('/auth/me')).status).toBe(401);
      expect((await second.get('/auth/me')).status).toBe(401);
      const script = t.client();
      script.bearer = apiToken;
      expect((await script.get('/auth/me')).status).toBe(200);

      const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.sign_out_everywhere', targetId: hal.id } });
      expect(audit).toMatchObject({ actor: OWNER.email, target: 'hal@example.org' });
      expect(audit?.details).toMatchObject({ sessions: 2 });
      // They can sign in again at once.
      expect((await t.client().login('hal@example.org', PASSWORD)).status).toBe(200);
    });
  });

  describe('a lost phone', () => {
    it('shows passkeys in the list, and removing two-step sign-in removes them too', async () => {
      const ivy = await addAdmin('ivy@example.org', [{ role: 'org_admin', organizationId: orgA }]);
      await t.db.webauthnCredential.create({
        data: { adminId: ivy.id, credentialId: 'cred-ivy-1', publicKey: Buffer.from('key'), deviceType: 'singleDevice', name: 'Phone' },
      });
      const listed = (await owner.get('/admins?q=ivy')).body.items[0];
      expect(listed.passkeys).toBe(1);
      expect(listed.mfaEnabled).toBe(false);

      const res = await owner.patch(`/admins/${ivy.id}`, { resetMfa: true });
      expect(res.status).toBe(200);
      expect(res.body.passkeys).toBe(0);
      expect(await t.db.webauthnCredential.count({ where: { adminId: ivy.id } })).toBe(0);
      expect((await ivy.client.get('/auth/me')).status).toBe(401);
      const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.update', targetId: ivy.id }, orderBy: { at: 'desc' } });
      expect(audit?.details).toMatchObject({ changed: ['mfa'], signedOut: true });
    });
  });
});
