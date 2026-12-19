import { authenticator } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOOTSTRAP_TOKEN, type Client, OWNER, startApp, type TestApp } from './harness';

/** A valid code for the next 30-second step, so a test never reuses a code the server has already accepted. */
function nextCode(secret: string, stepsAhead = 1): string {
  const totp = authenticator.clone({ epoch: Date.now() + stepsAhead * 30000 });
  return totp.generate(secret);
}

// A short lockout so the test can watch it end. Long enough for a dozen
// sign-ins in a row: each one checks a password twice (Argon2id and bcrypt,
// see PasswordsService.verifyAccountPassword), about a quarter of a second.
const LOCKOUT_SECONDS = 5;
const waitOutLock = () => new Promise((r) => setTimeout(r, LOCKOUT_SECONDS * 1000 + 300));

describe('setup, sign-in, sessions, CSRF and two-step sign-in', () => {
  let t: TestApp;
  let owner: Client;

  beforeAll(async () => {
    t = await startApp({ REXO_LOGIN_MAX_FAILURES: '3', REXO_LOGIN_LOCKOUT_SECONDS: String(LOCKOUT_SECONDS), REXO_LOGIN_WINDOW_SECONDS: '60' });
  });
  afterAll(async () => {
    await t.close();
  });

  describe('bootstrap', () => {
    const details = { name: OWNER.name, email: OWNER.email, password: OWNER.password, organizationName: 'Example Org' };

    it('reports that setup is needed on a fresh server', async () => {
      const res = await t.client().get('/setup/status');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ needsSetup: true });
    });

    it('refuses a wrong token and creates nothing', async () => {
      const res = await t.client().post('/setup/bootstrap', { ...details, token: 'not-the-right-token-at-all' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('invalid_setup_token');
      expect(await t.db.admin.count()).toBe(0);
      expect((await t.client().get('/setup/status')).body.needsSetup).toBe(true);
    });

    it('validates the details before using up the token', async () => {
      const weak = await t.client().post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN, password: 'short' });
      expect(weak.status).toBe(400);
      expect(weak.body.error.code).toBe('validation_failed');
      expect(weak.body.error.fields.password).toBeTruthy();

      const badEmail = await t.client().post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN, email: 'nope' });
      expect(badEmail.status).toBe(400);
      expect(badEmail.body.error.fields.email).toBeTruthy();

      const extra = await t.client().post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN, role: 'owner' });
      expect(extra.status).toBe(400);
      expect(extra.body.error.fields.role).toBeTruthy();
      expect(await t.db.admin.count()).toBe(0);
    });

    it('creates the owner and first organisation, and signs the owner in', async () => {
      owner = t.client();
      const res = await owner.post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN });
      expect(res.status).toBe(201);
      expect(res.body.admin).toMatchObject({ email: OWNER.email, name: OWNER.name, mfaEnabled: false, disabled: false });
      expect(res.body.roles).toEqual([{ role: 'owner', organizationId: null, domainId: null }]);
      expect(res.body.organization).toMatchObject({ name: 'Example Org', slug: 'example-org' });

      const me = await owner.get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.admin.email).toBe(OWNER.email);
      expect(me.body.roles[0].role).toBe('owner');
    });

    it('stores the admin password as Argon2id', async () => {
      const admin = await t.db.admin.findUniqueOrThrow({ where: { email: OWNER.email } });
      expect(admin.passwordHash.startsWith('$argon2id$')).toBe(true);
    });

    it('is single use: the same token is refused afterwards', async () => {
      const again = await t.client().post('/setup/bootstrap', {
        ...details,
        token: BOOTSTRAP_TOKEN,
        email: 'second@example.org',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('setup_already_done');
      // A wrong token gets the same answer, so the endpoint no longer says anything about the token.
      const wrong = await t.client().post('/setup/bootstrap', { ...details, token: 'x'.repeat(40) });
      expect(wrong.status).toBe(409);
      expect(await t.db.admin.count()).toBe(1);
      expect(await t.db.bootstrap.count()).toBe(1);
      expect((await t.client().get('/setup/status')).body).toEqual({ needsSetup: false });
    });

    it('stays refused even if the bootstrap marker row were lost, because an owner exists', async () => {
      await t.db.bootstrap.deleteMany();
      const res = await t.client().post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN, email: 'third@example.org' });
      expect(res.status).toBe(409);
      expect(await t.db.admin.count()).toBe(1);
    });

    it('cannot be done from the browser when the server has no setup token', async () => {
      const fresh = await startApp({ REXO_BOOTSTRAP_TOKEN: '' });
      try {
        expect((await fresh.client().get('/setup/status')).body).toEqual({ needsSetup: true });
        for (const token of ['', ' ', 'anything-at-all-0123456789']) {
          const res = await fresh.client().post('/setup/bootstrap', { ...details, token });
          expect([400, 403]).toContain(res.status);
          if (res.status === 403) expect(res.body.error.code).toBe('setup_token_missing');
        }
        expect(await fresh.db.admin.count()).toBe(0);
      } finally {
        await fresh.close();
      }
    });

    it('lets only one of two simultaneous setups win', async () => {
      const fresh = await startApp();
      try {
        const attempt = (n: number) =>
          fresh.client().post('/setup/bootstrap', { ...details, token: BOOTSTRAP_TOKEN, email: `racer${n}@example.org` });
        const results = await Promise.all([attempt(1), attempt(2), attempt(3), attempt(4)]);
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409)).toHaveLength(3);
        expect(await fresh.db.admin.count()).toBe(1);
      } finally {
        await fresh.close();
      }
    });
  });

  describe('sessions and cookies', () => {
    it('sets an HttpOnly, Secure, SameSite=Lax session cookie and a readable CSRF cookie', async () => {
      const c = t.client();
      const res = await c.login(OWNER.email, OWNER.password);
      expect(res.status).toBe(200);
      expect(res.body.admin.email).toBe(OWNER.email);
      const session = res.setCookies.find((line) => line.startsWith('rexo_session='));
      const csrf = res.setCookies.find((line) => line.startsWith('rexo_csrf='));
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/Secure/i);
      expect(session).toMatch(/SameSite=Lax/i);
      expect(session).toMatch(/Path=\//);
      expect(csrf).not.toMatch(/HttpOnly/i);
      expect(csrf).toMatch(/Secure/i);
      expect(csrf).toMatch(/SameSite=Lax/i);
    });

    it('stores only a hash of the session token', async () => {
      const c = t.client();
      await c.login(OWNER.email, OWNER.password);
      const token = c.cookies.get('rexo_session') ?? '';
      expect(token.length).toBeGreaterThan(30);
      expect(await t.db.session.count({ where: { tokenHash: token } })).toBe(0);
    });

    it('answers 401 without a session and for a made-up cookie', async () => {
      const anonymous = await t.client().get('/auth/me');
      expect(anonymous.status).toBe(401);
      expect(anonymous.body.error.code).toBe('unauthorized');
      const forged = t.client();
      forged.cookies.set('rexo_session', 'made-up-value');
      const res = await forged.get('/organizations');
      expect(res.status).toBe(401);
    });

    it('accepts the email address in any letter case', async () => {
      const res = await t.client().login(OWNER.email.toUpperCase(), OWNER.password);
      expect(res.status).toBe(200);
    });

    it('ends the session on logout', async () => {
      const c = t.client();
      await c.login(OWNER.email, OWNER.password);
      const token = c.cookies.get('rexo_session') ?? '';
      const out = await c.post('/auth/logout');
      expect(out.status).toBe(200);
      expect(out.body).toEqual({ ok: true });
      expect(c.cookies.has('rexo_session')).toBe(false);
      // The old cookie value is dead on the server too, not just removed from the browser.
      c.cookies.set('rexo_session', token);
      expect((await c.get('/auth/me')).status).toBe(401);
    });

    it('ends an idle session', async () => {
      const c = t.client();
      await c.login(OWNER.email, OWNER.password);
      await t.db.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 9 * 3600 * 1000) } });
      const res = await c.get('/auth/me');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('session_expired');
    });
  });

  describe('CSRF', () => {
    let c: Client;
    beforeAll(async () => {
      c = t.client();
      await c.login(OWNER.email, OWNER.password);
    });

    it('rejects a state-changing request without the header', async () => {
      const res = await c.post('/organizations', { name: 'No Header' }, { csrf: false });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('csrf_failed');
      expect(await t.db.organization.count({ where: { name: 'No Header' } })).toBe(0);
    });

    it('rejects a header that does not match the cookie', async () => {
      const res = await c.post('/organizations', { name: 'Wrong Header' }, { csrf: 'something-else' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('csrf_failed');
    });

    it('rejects a matching header and cookie pair that was not issued with this session', async () => {
      const attacker = t.client();
      attacker.cookies.set('rexo_session', c.cookies.get('rexo_session') ?? '');
      attacker.cookies.set('rexo_csrf', 'attacker-chosen');
      const res = await attacker.post('/organizations', { name: 'Fixated' }, { csrf: 'attacker-chosen' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('csrf_failed');
    });

    it('applies to PATCH, DELETE and logout as well', async () => {
      const org = (await c.get('/organizations')).body.items[0];
      expect((await c.patch(`/organizations/${org.id}`, { name: 'X' }, { csrf: false })).status).toBe(403);
      expect((await c.delete(`/organizations/${org.id}`, { csrf: false })).status).toBe(403);
      expect((await c.post('/auth/logout', {}, { csrf: false })).status).toBe(403);
    });

    it('does not ask for the header on reads', async () => {
      expect((await c.get('/organizations', { csrf: false })).status).toBe(200);
    });

    it('accepts the request when the header matches', async () => {
      const res = await c.post('/organizations', { name: 'With Header' });
      expect(res.status).toBe(201);
    });
  });

  describe('sign-in throttling and lockout', () => {
    const ip = '198.51.100.7';

    it('gives the same answer for a wrong password and an unknown account', async () => {
      const wrong = await t.client('198.51.100.20').login(OWNER.email, 'wrong-password-1');
      const unknown = await t.client('198.51.100.21').login('nobody@example.org', 'wrong-password-1');
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.error.code).toBe('invalid_credentials');
      expect(unknown.body.error).toMatchObject({ code: wrong.body.error.code, message: wrong.body.error.message });
    });

    it('locks sign-in after repeated failures, even for the right password, then lets it back in', async () => {
      const c = t.client(ip);
      for (let i = 0; i < 3; i += 1) {
        const res = await c.login(OWNER.email, `wrong-password-${i}`);
        expect(res.status).toBe(401);
      }
      const locked = await c.login(OWNER.email, OWNER.password);
      expect(locked.status).toBe(429);
      expect(locked.body.error.code).toBe('too_many_attempts');
      expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(c.cookies.has('rexo_session')).toBe(false);

      // The lock is for that address; the owner at another address is not shut out.
      expect((await t.client('198.51.100.8').login(OWNER.email, OWNER.password)).status).toBe(200);

      // And it is temporary.
      await waitOutLock();
      const after = await c.login(OWNER.email, OWNER.password);
      expect(after.status).toBe(200);
    });

    it('records failed sign-ins and the lockout in the audit log', async () => {
      const actions = (await t.db.auditEvent.findMany({ where: { ip } })).map((e) => e.action);
      expect(actions.filter((a) => a === 'auth.login_failed')).toHaveLength(3);
      expect(actions).toContain('auth.lockout');
      expect(actions).toContain('auth.login');
    });

    it('counts an IPv6 client by its /64, so a new address in the same network is still locked', async () => {
      for (let i = 1; i <= 3; i += 1) {
        expect((await t.client(`2001:db8:77:1::${i}`).login(OWNER.email, `wrong-password-${i}`)).status).toBe(401);
      }
      const sameNetwork = await t.client('2001:db8:77:1:abcd:ef01:2345:6789').login(OWNER.email, OWNER.password);
      expect(sameNetwork.status).toBe(429);
      expect(sameNetwork.body.error.code).toBe('too_many_attempts');
      expect((await t.client('2001:db8:77:2::1').login(OWNER.email, OWNER.password)).status).toBe(200);
      await waitOutLock();
    });

    it('never lets failures from many addresses lock the owner out of the right password', async () => {
      // Four times the limit, each from a different address: enough for the
      // account-wide lock. Sent together, as a spread-out attack would be.
      const spread = await Promise.all(
        Array.from({ length: 12 }, (_, i) => t.client(`203.0.113.${100 + i}`).login(OWNER.email, `spread-guess-${i}`)),
      );
      expect(spread.map((res) => res.status)).toEqual(Array(12).fill(401));
      expect(await t.db.auditEvent.count({ where: { action: 'auth.lockout', ip: { startsWith: '203.0.113.1' } } })).toBeGreaterThan(0);
      // The owner, from an address of their own, still gets in.
      expect((await t.client('203.0.113.200').login(OWNER.email, OWNER.password)).status).toBe(200);
      // While the account is under attack, one more wrong guess locks that address out of it at once.
      const guesser = t.client('203.0.113.201');
      expect((await guesser.login(OWNER.email, 'one-more-guess')).status).toBe(401);
      expect((await guesser.login(OWNER.email, OWNER.password)).status).toBe(429);
      // Without the attack, one mistake does not lock anyone out.
      await waitOutLock();
      const typo = t.client('203.0.113.202');
      expect((await typo.login(OWNER.email, 'a-typo')).status).toBe(401);
      expect((await typo.login(OWNER.email, OWNER.password)).status).toBe(200);
    });
  });

  describe('two-step sign-in (TOTP)', () => {
    let c: Client;
    let secret: string;
    let recoveryCodes: string[];

    beforeAll(async () => {
      c = t.client('198.51.100.30');
      expect((await c.login(OWNER.email, OWNER.password)).status).toBe(200);
    });

    it('starts enrolment with a secret and an otpauth URL', async () => {
      const res = await c.post('/auth/mfa/enroll', undefined, { allowSecrets: true });
      expect(res.status).toBe(200);
      expect(res.body.secret).toMatch(/^[A-Z2-7]{16,}$/);
      expect(res.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(res.body.otpauthUrl).toContain(`secret=${res.body.secret}`);
      secret = res.body.secret;
      // Not on yet: a pending secret must not be asked for at sign-in.
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(false);
      expect((await t.client('198.51.100.31').login(OWNER.email, OWNER.password)).status).toBe(200);
    });

    it('stores the secret encrypted', async () => {
      const admin = await t.db.admin.findUniqueOrThrow({ where: { email: OWNER.email } });
      expect(admin.totpPendingSecretEnc).toBeTruthy();
      expect(admin.totpPendingSecretEnc).not.toContain(secret);
    });

    it('refuses a wrong code', async () => {
      const res = await c.post('/auth/mfa/confirm', { code: '000000' });
      expect(res.status).toBe(400);
      expect(res.body.error.fields.code).toBeTruthy();
    });

    it('turns on with a correct code and returns recovery codes once', async () => {
      const res = await c.post('/auth/mfa/confirm', { code: authenticator.generate(secret) });
      expect(res.status).toBe(200);
      expect(res.body.mfaEnabled).toBe(true);
      expect(res.body.recoveryCodes).toHaveLength(10);
      recoveryCodes = res.body.recoveryCodes;
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(true);
      const admin = await t.db.admin.findUniqueOrThrow({ where: { email: OWNER.email } });
      for (const code of recoveryCodes) expect(admin.recoveryCodeHashes).not.toContain(code);
    });

    it('then answers 401 with mfaRequired when only the password is sent', async () => {
      const res = await t.client('198.51.100.32').login(OWNER.email, OWNER.password);
      expect(res.status).toBe(401);
      expect(res.body.mfaRequired).toBe(true);
      expect(res.body.error.code).toBe('mfa_required');
      expect(res.setCookies).toHaveLength(0);
    });

    it('refuses a wrong code and accepts the right one', async () => {
      const browser = t.client('198.51.100.33');
      const wrong = await browser.login(OWNER.email, OWNER.password, '123456');
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('invalid_mfa_code');
      expect(wrong.body.mfaRequired).toBe(true);

      const code = nextCode(secret);
      const ok = await browser.login(OWNER.email, OWNER.password, code);
      expect(ok.status).toBe(200);
      expect((await browser.get('/auth/me')).status).toBe(200);

      // The same code cannot be used a second time.
      const replay = await t.client('198.51.100.34').login(OWNER.email, OWNER.password, code);
      expect(replay.status).toBe(401);
    });

    it('accepts a recovery code exactly once', async () => {
      const code = recoveryCodes[0] ?? '';
      const first = await t.client('198.51.100.35').login(OWNER.email, OWNER.password, code);
      expect(first.status).toBe(200);
      const second = await t.client('198.51.100.36').login(OWNER.email, OWNER.password, code);
      expect(second.status).toBe(401);
      const admin = await t.db.admin.findUniqueOrThrow({ where: { email: OWNER.email } });
      expect(admin.recoveryCodeHashes).toHaveLength(9);
    });

    it('cannot be enrolled or removed with an API token', async () => {
      const browser = t.client('198.51.100.37');
      await browser.login(OWNER.email, OWNER.password, recoveryCodes[1]);
      const created = await browser.post('/api-tokens', { name: 'script', currentPassword: OWNER.password }, { allowSecrets: true });
      expect(created.status).toBe(201);
      const script = t.client();
      script.bearer = created.body.token;
      const res = await script.delete('/auth/mfa');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('session_required');
      c = browser;
    });

    it('lets the right password and code in during an account-wide lock', async () => {
      const spread = await Promise.all(
        Array.from({ length: 12 }, (_, i) => t.client(`203.0.113.${20 + i}`).login(OWNER.email, `mfa-spread-guess-${i}`)),
      );
      expect(spread.map((res) => res.status)).toEqual(Array(12).fill(401));
      // The right password alone is still asked for the code, not refused.
      const asked = await t.client('203.0.113.60').login(OWNER.email, OWNER.password);
      expect(asked.status).toBe(401);
      expect(asked.body.error.code).toBe('mfa_required');
      // A wrong code from an address counts as that address's one failure.
      const guesser = t.client('203.0.113.61');
      expect((await guesser.login(OWNER.email, OWNER.password, '000000')).status).toBe(401);
      expect((await guesser.login(OWNER.email, OWNER.password, recoveryCodes[3])).status).toBe(429);
      // The right password and code from anywhere else sign in.
      expect((await t.client('203.0.113.62').login(OWNER.email, OWNER.password, recoveryCodes[3])).status).toBe(200);
      await waitOutLock();
    });

    it('cannot be turned off without the password or a current code', async () => {
      const nothing = await c.delete('/auth/mfa');
      expect(nothing.status).toBe(400);
      expect(nothing.body.error.code).toBe('validation_failed');
      expect(nothing.body.error.fields.currentPassword).toBeTruthy();
      const wrongPassword = await c.request('DELETE', '/auth/mfa', { body: { currentPassword: 'not-the-password' } });
      expect(wrongPassword.status).toBe(400);
      expect(wrongPassword.body.error.fields.currentPassword).toBeTruthy();
      const wrongCode = await c.request('DELETE', '/auth/mfa', { body: { code: '000000' } });
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.body.error.fields.code).toBeTruthy();
      const unknown = await c.request('DELETE', '/auth/mfa', { body: { password: OWNER.password } });
      expect(unknown.status).toBe(400);
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(true);
    });

    it('can be turned off with a current code instead of the password', async () => {
      const res = await c.request('DELETE', '/auth/mfa', { body: { code: recoveryCodes[2] } });
      expect(res.status).toBe(200);
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(false);
      // Set it up again for the next test.
      secret = (await c.post('/auth/mfa/enroll', undefined, { allowSecrets: true })).body.secret;
      const confirmed = await c.post('/auth/mfa/confirm', { code: authenticator.generate(secret) });
      expect(confirmed.status).toBe(200);
      // Confirming signs out other browsers; this one stays.
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(true);
    });

    it('can be removed with the current password, after which the password alone signs in again', async () => {
      const res = await c.request('DELETE', '/auth/mfa', { body: { currentPassword: OWNER.password } });
      expect(res.status).toBe(200);
      expect((await c.get('/auth/me')).body.admin.mfaEnabled).toBe(false);
      expect((await t.client('198.51.100.38').login(OWNER.email, OWNER.password)).status).toBe(200);
      const admin = await t.db.admin.findUniqueOrThrow({ where: { email: OWNER.email } });
      expect(admin.totpSecretEnc).toBeNull();
      expect(admin.recoveryCodeHashes).toHaveLength(0);
    });
  });
});
