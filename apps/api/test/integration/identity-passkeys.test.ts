import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, OWNER, startApp, type TestApp, verifyDomain } from './harness';
import { SoftAuthenticator } from './webauthn-authenticator';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';

describe('passkeys', () => {
  let t: TestApp;
  let owner: Client;

  const internal = (mailbox: string) => ({ headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    const org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    for (const localPart of ['hana', 'omar']) {
      expect((await owner.post('/mailboxes', { domainId: domain.id, localPart, password: PASSWORD })).status).toBe(201);
    }
  });
  afterAll(async () => {
    await t.close();
  });

  describe('for administrators', () => {
    const key = new SoftAuthenticator();
    let recoveryCodes: string[] = [];

    it('registers a passkey, returns recovery codes the first time and signs other sessions out', async () => {
      const other = t.client();
      expect((await other.login(OWNER.email, OWNER.password)).status).toBe(200);

      const options = await owner.post('/auth/passkeys/registration-options');
      expect(options.status).toBe(200);
      expect(options.body.rp.id).toBe('mail.example.org');
      expect(options.body.attestation).toBe('none');

      const res = await owner.post('/auth/passkeys', { name: 'Laptop', response: key.register(options.body) });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.passkey).toMatchObject({ name: 'Laptop', lastUsedAt: null });
      expect(res.body.recoveryCodes).toHaveLength(10);
      recoveryCodes = res.body.recoveryCodes;

      expect((await other.get('/auth/me')).status).toBe(401);
      expect((await owner.get('/auth/me')).status).toBe(200);
      const list = await owner.get('/auth/passkeys');
      expect(list.body.items.map((p: { name: string }) => p.name)).toEqual(['Laptop']);
    });

    it('refuses a registration answer for another site, a reused challenge or a token caller', async () => {
      const second = new SoftAuthenticator();
      const options = await owner.post('/auth/passkeys/registration-options');
      const wrongOrigin = await owner.post('/auth/passkeys', { name: 'Evil', response: second.register(options.body, { origin: 'https://evil.example.com' }) });
      expect(wrongOrigin.status).toBe(400);
      expect(wrongOrigin.body.error.code).toBe('passkey_not_accepted');
      // The challenge was used up by the failed attempt.
      const again = await owner.post('/auth/passkeys', { name: 'Evil', response: second.register(options.body) });
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('passkey_expired');
      expect((await owner.post('/auth/passkeys/registration-options', {}, { csrf: false })).status).toBe(403);
    });

    it('asks for the passkey after the password and signs in with it', async () => {
      const browser = t.client();
      const first = await browser.login(OWNER.email, OWNER.password);
      expect(first.status).toBe(401);
      expect(first.body.error.code).toBe('mfa_required');
      expect(first.body.mfaRequired).toBe(true);
      expect(first.body.mfaMethods).toEqual(['passkey']);
      expect(first.body.passkeyOptions.allowCredentials.map((c: { id: string }) => c.id)).toEqual([key.id]);

      const answer = key.authenticate(first.body.passkeyOptions);
      const ok = await browser.post('/auth/login', { email: OWNER.email, password: OWNER.password, passkey: answer });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.admin.email).toBe(OWNER.email);

      // The same answer cannot be replayed: its challenge is gone.
      const replay = await t.client().post('/auth/login', { email: OWNER.email, password: OWNER.password, passkey: answer });
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('invalid_passkey');
      expect(replay.body.passkeyOptions).toBeTruthy();
    });

    it('refuses another authenticator, a wrong password with a good passkey, and accepts a recovery code', async () => {
      const stranger = new SoftAuthenticator();
      const browser = t.client();
      const first = await browser.login(OWNER.email, OWNER.password);
      const bad = await browser.post('/auth/login', { email: OWNER.email, password: OWNER.password, passkey: stranger.authenticate(first.body.passkeyOptions) });
      expect(bad.status).toBe(401);
      expect(bad.body.error.code).toBe('invalid_passkey');

      const wrongPassword = await browser.post('/auth/login', {
        email: OWNER.email,
        password: 'not-the-password-1',
        passkey: key.authenticate(bad.body.passkeyOptions),
      });
      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body.error.code).toBe('invalid_credentials');

      const recovery = await browser.login(OWNER.email, OWNER.password, recoveryCodes[0]);
      expect(recovery.status).toBe(200);
      const reused = await t.client().login(OWNER.email, OWNER.password, recoveryCodes[0]);
      expect(reused.status).toBe(401);
    });

    it('signs in with the passkey alone when it verified the person', async () => {
      const browser = t.client();
      const options = await browser.post('/auth/passkey/options');
      expect(options.status).toBe(200);
      expect(options.body.options.userVerification).toBe('required');
      const res = await browser.post('/auth/passkey/login', { challengeId: options.body.challengeId, response: key.authenticate(options.body.options) });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.admin.email).toBe(OWNER.email);
      expect((await browser.get('/auth/me')).status).toBe(200);

      // Without user verification (PIN or biometrics) a passkey alone is not enough.
      const noUv = new SoftAuthenticator(undefined, undefined, false);
      const opts2 = await browser.post('/auth/passkey/options');
      const refused = await t.client().post('/auth/passkey/login', { challengeId: opts2.body.challengeId, response: noUv.authenticate(opts2.body.options) });
      expect(refused.status).toBe(401);
      const unknownChallenge = await t.client().post('/auth/passkey/login', { challengeId: 'nope', response: key.authenticate(opts2.body.options) });
      expect(unknownChallenge.status).toBe(401);
    });

    it('needs the password or a code to remove a passkey, then sign-in needs no second step', async () => {
      const id = (await owner.get('/auth/passkeys')).body.items[0].id;
      const none = await owner.delete(`/auth/passkeys/${id}`, { body: {} });
      expect(none.status).toBe(400);
      const wrong = await owner.delete(`/auth/passkeys/${id}`, { body: { currentPassword: 'wrong-password-12' } });
      expect(wrong.status).toBe(400);
      const ok = await owner.delete(`/auth/passkeys/${id}`, { body: { currentPassword: OWNER.password } });
      expect(ok.status).toBe(200);
      expect((await owner.get('/auth/passkeys')).body.items).toEqual([]);
      const plain = await t.client().login(OWNER.email, OWNER.password);
      expect(plain.status).toBe(200);
      // The recovery codes went with the last second step.
      const row = await t.db.admin.findUnique({ where: { email: OWNER.email } });
      expect(row?.recoveryCodeHashes).toEqual([]);
    });

    it("does not let one administrator remove another's passkey", async () => {
      const options = await owner.post('/auth/passkeys/registration-options');
      const reg = await owner.post('/auth/passkeys', { name: 'Desk', response: new SoftAuthenticator().register(options.body) });
      const passkeyId = reg.body.passkey.id;
      const org = (await owner.get('/organizations')).body.items[0].id;
      await owner.post('/admins', { email: 'ada@example.org', name: 'Ada', password: 'ada-password-123', roles: [{ role: 'org_admin', organizationId: org }] });
      const ada = t.client();
      expect((await ada.login('ada@example.org', 'ada-password-123')).status).toBe(200);
      expect((await ada.get('/auth/passkeys')).body.items).toEqual([]);
      const res = await ada.delete(`/auth/passkeys/${passkeyId}`, { body: { currentPassword: 'ada-password-123' } });
      expect(res.status).toBe(404);
    });
  });

  it('documents the identity endpoints in OpenAPI, but not the internal ones', async () => {
    const doc = (await t.client().get('/openapi.json')).body;
    const paths = Object.keys(doc.paths);
    for (const p of [
      '/api/v1/auth/passkeys',
      '/api/v1/auth/passkey/login',
      '/api/v1/mailboxes/{id}/app-passwords',
      '/api/v1/organizations/{id}/identity',
      '/api/v1/webhooks',
      '/api/v1/webhooks/{id}/deliveries/{deliveryId}/resend',
      '/api/v1/sso/providers',
      '/api/v1/auth/sso/ldap/{id}/login',
    ]) {
      expect(paths, p).toContain(p);
    }
    expect(paths.some((p) => p.startsWith('/api/v1/internal'))).toBe(false);
    expect(doc.paths['/api/v1/auth/passkey/login'].post.security).toEqual([]);
  });

  describe('for webmail (second step only)', () => {
    const hanaKey = new SoftAuthenticator();

    it('says no passkey is needed until one is added', async () => {
      const res = await t.client().post('/internal/identity/passkeys/authentication-options', {}, internal('hana@example.org'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ required: false });
    });

    it('adds a passkey and verifies the second step with it', async () => {
      const options = await t.client().post('/internal/identity/passkeys/registration-options', {}, internal('hana@example.org'));
      expect(options.status).toBe(200);
      expect(options.body.user.name).toBe('hana@example.org');
      const reg = await t.client().post('/internal/identity/passkeys', { name: 'Phone', response: hanaKey.register(options.body) }, internal('hana@example.org'));
      expect(reg.status, JSON.stringify(reg.body)).toBe(201);
      expect(reg.body.name).toBe('Phone');

      const auth = await t.client().post('/internal/identity/passkeys/authentication-options', {}, internal('hana@example.org'));
      expect(auth.body.required).toBe(true);
      const answer = hanaKey.authenticate(auth.body.options);
      const ok = await t.client().post('/internal/identity/passkeys/verify', { response: answer }, internal('hana@example.org'));
      expect(ok.status).toBe(200);
      const replay = await t.client().post('/internal/identity/passkeys/verify', { response: answer }, internal('hana@example.org'));
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('invalid_passkey');
    });

    it("does not accept one mailbox's passkey for another mailbox, nor a mailbox passkey for an administrator", async () => {
      const auth = await t.client().post('/internal/identity/passkeys/authentication-options', {}, internal('omar@example.org'));
      expect(auth.body).toEqual({ required: false });
      // Omar has no passkey: a challenge for Hana answered by Hana's key, sent as Omar, fails.
      const hanaOptions = await t.client().post('/internal/identity/passkeys/authentication-options', {}, internal('hana@example.org'));
      const asOmar = await t.client().post('/internal/identity/passkeys/verify', { response: hanaKey.authenticate(hanaOptions.body.options) }, internal('omar@example.org'));
      expect(asOmar.status).toBe(401);

      const options = await t.client().post('/auth/passkey/options');
      const res = await t.client().post('/auth/passkey/login', { challengeId: options.body.challengeId, response: hanaKey.authenticate(options.body.options) });
      expect(res.status).toBe(401);

      const hanaList = await t.client().get('/internal/identity/passkeys', internal('hana@example.org'));
      const id = hanaList.body.items[0].id;
      const del = await t.client().delete(`/internal/identity/passkeys/${id}`, internal('omar@example.org'));
      expect(del.status).toBe(404);
      const own = await t.client().delete(`/internal/identity/passkeys/${id}`, internal('hana@example.org'));
      expect(own.status).toBe(200);
    });
  });
});
