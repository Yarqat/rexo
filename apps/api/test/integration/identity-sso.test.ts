import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type CryptoKey, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LDAP_CONNECTOR, type LdapConnector, type LdapEntry } from '../../src/identity/sso/ldap.service';
import { type Client, OWNER, startApp, type TestApp } from './harness';

interface IssuedCode {
  nonce: string;
  challenge: string;
  claims: Record<string, unknown>;
  idTokenOverrides?: { issuer?: string; audience?: string; nonce?: string };
}

/** A minimal OpenID provider on 127.0.0.1: discovery, keys and the token endpoint. */
class StubIdp {
  server: Server;
  issuer = '';
  codes = new Map<string, IssuedCode>();
  tokenRequests: Array<{ auth: string | undefined; form: URLSearchParams }> = [];
  private key!: CryptoKey;
  private jwk!: JWK;

  constructor() {
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  async start(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    this.key = privateKey;
    this.jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /** What the provider does when the browser arrives at the authorization URL and the person signs in. */
  authorize(url: string, claims: Record<string, unknown>, idTokenOverrides?: IssuedCode['idTokenOverrides']): { code: string; state: string } {
    const u = new URL(url);
    expect(u.origin).toBe(this.issuer);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('https://mail.example.org/api/v1/auth/sso/oidc/callback');
    const code = randomBytes(16).toString('hex');
    this.codes.set(code, {
      nonce: u.searchParams.get('nonce') ?? '',
      challenge: u.searchParams.get('code_challenge') ?? '',
      claims,
      idTokenOverrides,
    });
    return { code, state: u.searchParams.get('state') ?? '' };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/.well-known/openid-configuration') {
      return send(200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
      });
    }
    if (req.url === '/jwks') return send(200, { keys: [this.jwk] });
    if (req.url === '/token' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      this.tokenRequests.push({ auth: req.headers.authorization, form });
      if (req.headers.authorization !== `Basic ${Buffer.from('rexo-admin:client-secret-value').toString('base64')}`) {
        return send(401, { error: 'invalid_client' });
      }
      const issued = this.codes.get(form.get('code') ?? '');
      this.codes.delete(form.get('code') ?? '');
      if (!issued) return send(400, { error: 'invalid_grant' });
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== issued.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE' });
      const o = issued.idTokenOverrides ?? {};
      const idToken = await new SignJWT({ ...issued.claims, nonce: o.nonce ?? issued.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(o.issuer ?? this.issuer)
        .setAudience(o.audience ?? 'rexo-admin')
        .setSubject('user-1')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(this.key);
      return send(200, { access_token: 'at', token_type: 'Bearer', id_token: idToken });
    }
    send(404, { error: 'not_found' });
  }
}

/** A directory in memory, behind the same interface the real LDAP connector has. */
class FakeDirectory implements LdapConnector {
  entries: Array<LdapEntry & { password: string }> = [];
  filters: string[] = [];
  binds: string[] = [];
  connects: Array<{ url: string; startTls: boolean }> = [];

  async connect(config: { url: string; startTls: boolean }) {
    this.connects.push({ url: config.url, startTls: config.startTls });
    return {
      bind: async (dn: string, password: string) => {
        this.binds.push(dn);
        if (dn === 'cn=service,dc=example,dc=com' && password === 'service-password') return;
        const e = this.entries.find((x) => x.dn === dn);
        if (!e || e.password !== password) throw new Error('Invalid credentials');
      },
      search: async (_base: string, filter: string) => {
        this.filters.push(filter);
        const m = /\(uid=([^)]*)\)/.exec(filter);
        const uid = m?.[1] ?? '';
        return this.entries.filter((e) => e.attributes.uid?.[0] === uid).map(({ dn, attributes }) => ({ dn, attributes }));
      },
      close: async () => undefined,
    };
  }
}

describe('single sign-on for administrators', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let ownerId: string;
  let providerId: string;
  const idp = new StubIdp();
  const directory = new FakeDirectory();

  const start = async (browser: Client) => {
    const res = await browser.post(`/auth/sso/oidc/${providerId}/start`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.setCookies.join(';')).toMatch(/rexo_sso=.*HttpOnly/i);
    return res.body.url as string;
  };
  const callback = async (browser: Client, code: string, state: string) => {
    const res = await browser.get(`/auth/sso/oidc/callback?code=${code}&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(idp.issuer)}&session_state=x`);
    expect(res.status).toBe(302);
    return res.headers.get('location');
  };

  beforeAll(async () => {
    await idp.start();
    t = await startApp({}, { providers: [{ provide: LDAP_CONNECTOR, useValue: directory }] });
    owner = await t.bootstrap();
    ownerId = (await owner.get('/auth/me')).body.admin.id;
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    await owner.post('/admins', { email: 'ada@example.org', name: 'Ada', password: 'ada-password-123', roles: [{ role: 'org_admin', organizationId: orgA }] });
  });
  afterAll(async () => {
    await t.close();
    await idp.stop();
  });

  describe('OpenID Connect', () => {
    it('is configured by the owner only, and never returns the client secret', async () => {
      const ada = t.client();
      await ada.login('ada@example.org', 'ada-password-123');
      expect((await ada.get('/sso/providers')).status).toBe(403);
      expect((await ada.post('/sso/providers', { kind: 'oidc', name: 'X' })).status).toBe(403);

      const bad = await owner.post('/sso/providers', { kind: 'oidc', name: 'Staff', oidc: { issuer: 'http://idp.example.com', clientId: 'x' } });
      expect(bad.status).toBe(400);
      expect(bad.body.error.fields['oidc.issuer']).toBeTruthy();

      const res = await owner.post('/sso/providers', {
        kind: 'oidc',
        name: 'Staff login',
        enabled: true,
        oidc: { issuer: idp.issuer, clientId: 'rexo-admin', clientSecret: 'client-secret-value' },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.oidc).toMatchObject({
        clientSecretSet: true,
        clientSecretLast4: 'alue',
        scopes: 'openid email profile',
        redirectUri: 'https://mail.example.org/api/v1/auth/sso/oidc/callback',
      });
      expect(JSON.stringify(res.body)).not.toContain('client-secret-value');
      const row = await t.db.ssoProvider.findUnique({ where: { id: res.body.id } });
      expect(row?.secretEnc).not.toContain('client-secret-value');
      providerId = res.body.id;

      const test = await owner.post(`/sso/providers/${providerId}/test`);
      expect(test.body.ok).toBe(true);
      const pub = await t.client().get('/auth/sso');
      expect(pub.body).toEqual({ providers: [{ id: providerId, kind: 'oidc', name: 'Staff login' }], requireSso: false });
    });

    it('signs an existing administrator in with code flow and PKCE', async () => {
      const browser = t.client();
      const url = await start(browser);
      const { code, state } = idp.authorize(url, { email: 'Ada@Example.org', email_verified: true, name: 'Ada' });
      expect(await callback(browser, code, state)).toBe('/admin/');
      const me = await browser.get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.admin.email).toBe('ada@example.org');
      const tokenReq = idp.tokenRequests.at(-1);
      expect(tokenReq?.form.get('grant_type')).toBe('authorization_code');
      expect(tokenReq?.form.get('code_verifier')).toBeTruthy();
      expect(tokenReq?.form.get('client_secret')).toBeNull();
      const audit = await owner.get('/audit?action=auth.login');
      expect(audit.body.items[0]).toMatchObject({ actor: 'ada@example.org' });
    });

    it('refuses a callback in another browser, a reused state, and a forged or mismatched token', async () => {
      const browser = t.client();
      const url = await start(browser);
      const { code, state } = idp.authorize(url, { email: 'ada@example.org', email_verified: true });
      const other = t.client();
      expect(await callback(other, code, state)).toBe('/admin/login?sso_error=sso_expired');
      expect((await other.get('/auth/me')).status).toBe(401);
      // The state was used up by the failed attempt.
      expect(await callback(browser, code, state)).toBe('/admin/login?sso_error=sso_expired');

      for (const overrides of [{ nonce: 'other-nonce' }, { audience: 'someone-else' }, { issuer: 'http://127.0.0.1:1' }]) {
        const b = t.client();
        const u = await start(b);
        const issued = idp.authorize(u, { email: 'ada@example.org', email_verified: true }, overrides);
        expect(await callback(b, issued.code, issued.state), JSON.stringify(overrides)).toBe('/admin/login?sso_error=sso_failed');
        expect((await b.get('/auth/me')).status).toBe(401);
      }

      // A provider error, or an unknown state, signs nobody in.
      const b = t.client();
      await start(b);
      const res = await b.get('/auth/sso/oidc/callback?error=access_denied&state=x');
      expect(res.headers.get('location')).toBe('/admin/login?sso_error=sso_failed');
    });

    it('needs a verified email address that belongs to an administrator', async () => {
      const b1 = t.client();
      const i1 = idp.authorize(await start(b1), { email: 'ada@example.org', email_verified: false });
      expect(await callback(b1, i1.code, i1.state)).toBe('/admin/login?sso_error=sso_email_unverified');
      const b2 = t.client();
      const i2 = idp.authorize(await start(b2), { email: 'newcomer@example.org', email_verified: true });
      expect(await callback(b2, i2.code, i2.state)).toBe('/admin/login?sso_error=sso_no_account');
      expect(await t.db.admin.count({ where: { email: 'newcomer@example.org' } })).toBe(0);
    });

    it('creates an organisation administrator when automatic accounts are on', async () => {
      const bad = await owner.patch(`/sso/providers/${providerId}`, { autoProvision: { enabled: true, organizationId: null } });
      expect(bad.status).toBe(400);
      const res = await owner.patch(`/sso/providers/${providerId}`, { autoProvision: { enabled: true, organizationId: orgB } });
      expect(res.status).toBe(200);
      const b = t.client();
      const i = idp.authorize(await start(b), { email: 'newcomer@example.org', email_verified: true, name: 'New Comer' });
      expect(await callback(b, i.code, i.state)).toBe('/admin/');
      const me = await b.get('/auth/me');
      expect(me.body.admin).toMatchObject({ email: 'newcomer@example.org', name: 'New Comer' });
      expect(me.body.roles).toEqual([{ role: 'org_admin', organizationId: orgB, domainId: null }]);
      // The made-up password signs nobody in.
      expect((await t.client().login('newcomer@example.org', '')).status).toBe(400);
    });

    it('refuses a turned-off administrator', async () => {
      const admins = (await owner.get('/admins?q=newcomer')).body.items;
      await owner.patch(`/admins/${admins[0].id}`, { disabled: true });
      const b = t.client();
      const i = idp.authorize(await start(b), { email: 'newcomer@example.org', email_verified: true });
      expect(await callback(b, i.code, i.state)).toBe('/admin/login?sso_error=sso_disabled_account');
    });
  });

  describe('require single sign-on', () => {
    it('needs an enabled provider and a break-glass owner', async () => {
      const none = await owner.patch('/sso/settings', { requireSso: true });
      expect(none.status).toBe(400);
      expect(none.body.error.fields.breakGlassAdminIds).toBeTruthy();
      const adaId = (await owner.get('/admins?q=ada')).body.items[0].id;
      const notOwner = await owner.patch('/sso/settings', { requireSso: true, breakGlassAdminIds: [adaId] });
      expect(notOwner.status).toBe(400);
      const ok = await owner.patch('/sso/settings', { requireSso: true, breakGlassAdminIds: [ownerId] });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ requireSso: true, breakGlassAdminIds: [ownerId] });
      expect((await t.client().get('/auth/sso')).body.requireSso).toBe(true);
    });

    it('refuses passwords except for the break-glass owner, whatever the password', async () => {
      const right = await t.client().login('ada@example.org', 'ada-password-123');
      expect(right.status).toBe(403);
      expect(right.body.error.code).toBe('sso_required');
      const wrong = await t.client().login('ada@example.org', 'not-the-password');
      expect(wrong.status).toBe(403);
      expect(wrong.body.error.code).toBe('sso_required');
      expect((await t.client().login(OWNER.email, OWNER.password)).status).toBe(200);
      // Single sign-on itself still works.
      const b = t.client();
      const i = idp.authorize(await start(b), { email: 'ada@example.org', email_verified: true });
      expect(await callback(b, i.code, i.state)).toBe('/admin/');
    });

    it('keeps the last provider while it is required', async () => {
      expect((await owner.patch(`/sso/providers/${providerId}`, { enabled: false })).status).toBe(409);
      expect((await owner.delete(`/sso/providers/${providerId}`)).status).toBe(409);
      expect((await owner.patch('/sso/settings', { requireSso: false })).status).toBe(200);
      expect((await t.client().login('ada@example.org', 'ada-password-123')).status).toBe(200);
    });
  });

  describe('LDAP', () => {
    let ldapId: string;

    beforeAll(() => {
      directory.entries = [
        {
          dn: 'uid=lena,ou=people,dc=example,dc=com',
          password: 'lena-directory-pw',
          attributes: { uid: ['lena'], mail: ['lena@example.com'], displayname: ['Lena Example'], memberof: ['cn=Mail Admins,ou=groups,dc=example,dc=com'] },
        },
        {
          dn: 'uid=sam,ou=people,dc=example,dc=com',
          password: 'sam-directory-pw',
          attributes: { uid: ['sam'], mail: ['sam@example.com'], memberof: ['cn=Sales,ou=groups,dc=example,dc=com'] },
        },
      ];
    });

    it('requires an encrypted connection', async () => {
      const plain = await owner.post('/sso/providers', { kind: 'ldap', name: 'Dir', ldap: { url: 'ldap://ldap.example.com', baseDn: 'dc=example,dc=com' } });
      expect(plain.status).toBe(400);
      expect(plain.body.error.fields['ldap.url']).toMatch(/STARTTLS/);
      const res = await owner.post('/sso/providers', {
        kind: 'ldap',
        name: 'Company directory',
        enabled: true,
        ldap: {
          url: 'ldap://ldap.example.com',
          startTls: true,
          bindDn: 'cn=service,dc=example,dc=com',
          bindPassword: 'service-password',
          baseDn: 'ou=people,dc=example,dc=com',
          userFilter: '(uid={username})',
          groupMappings: [{ group: 'cn=mail admins, ou=groups, dc=example, dc=com', organizationId: orgB }],
        },
        autoProvision: { enabled: true, organizationId: null },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.ldap).toMatchObject({ bindPasswordSet: true, bindPasswordLast4: 'word', emailAttribute: 'mail', groupAttribute: 'memberOf' });
      expect(JSON.stringify(res.body)).not.toContain('service-password');
      ldapId = res.body.id;
      expect((await owner.post(`/sso/providers/${ldapId}/test`)).body.ok).toBe(true);
    });

    it('binds as the person, maps groups to organisations, and creates the administrator', async () => {
      const browser = t.client();
      const res = await browser.post(`/auth/sso/ldap/${ldapId}/login`, { username: 'lena', password: 'lena-directory-pw' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.admin).toMatchObject({ email: 'lena@example.com', name: 'Lena Example' });
      expect(res.body.roles).toEqual([{ role: 'org_admin', organizationId: orgB, domainId: null }]);
      expect(directory.connects.at(-1)).toEqual({ url: 'ldap://ldap.example.com', startTls: true });
      expect(directory.binds.slice(-2)).toEqual(['cn=service,dc=example,dc=com', 'uid=lena,ou=people,dc=example,dc=com']);
      expect((await browser.get('/auth/me')).status).toBe(200);
    });

    it('refuses a wrong password, someone outside the mapped groups, and filter tricks', async () => {
      const wrong = await t.client().post(`/auth/sso/ldap/${ldapId}/login`, { username: 'lena', password: 'nope' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('invalid_credentials');
      const sam = await t.client().post(`/auth/sso/ldap/${ldapId}/login`, { username: 'sam', password: 'sam-directory-pw' });
      expect(sam.status).toBe(403);
      expect(sam.body.error.code).toBe('sso_not_allowed');
      const trick = await t.client().post(`/auth/sso/ldap/${ldapId}/login`, { username: '*)(uid=*', password: 'x' });
      expect(trick.status).toBe(401);
      expect(directory.filters.at(-1)).toBe('(uid=\\2a\\29\\28uid=\\2a)');
      const empty = await t.client().post(`/auth/sso/ldap/${ldapId}/login`, { username: 'lena', password: '' });
      expect(empty.status).toBe(400);
    });
  });
});
