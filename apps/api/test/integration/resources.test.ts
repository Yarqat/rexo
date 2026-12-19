import { createPublicKey, createSign, createVerify } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainsService } from '../../src/domains/domains.service';
import { addPendingDomain, type Client, HOSTNAME, OWNER, PUBLIC_IP, startApp, type TestApp } from './harness';

describe('resources: organisations, domains, mailboxes, aliases, administrators, tokens', () => {
  let t: TestApp;
  let owner: Client;
  let orgId: string;

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgId = (await owner.get('/organizations')).body.items[0].id;
  });
  afterAll(async () => {
    await t.close();
  });

  describe('public endpoints and the error format', () => {
    it('GET /health answers without signing in', async () => {
      const res = await t.client().get('/health');
      expect(res.status).toBe(200);
      // No version.json in the test host folder and no commit: a name that is not a version reads as a branch install.
      expect(res.body).toEqual({ status: 'ok', version: 'test-1.2.3', commit: null, channel: 'branch' });
    });

    it('sends security headers and a request id on every response', async () => {
      const res = await t.client().get('/health');
      expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('strict-transport-security')).toContain('max-age=');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-powered-by')).toBeNull();
    });

    it('uses the contract error shape, with the request id, for unknown routes and bad JSON', async () => {
      const missing = await t.client().get('/no-such-thing', { headers: { 'X-Request-Id': 'client-chosen-id-1' } });
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({
        error: { code: 'not_found', message: expect.any(String), requestId: 'client-chosen-id-1' },
      });
      expect(missing.headers.get('x-request-id')).toBe('client-chosen-id-1');

      const raw = await fetch(`${t.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
      });
      expect(raw.status).toBe(400);
      const body = (await raw.json()) as { error: { code: string; requestId: string } };
      expect(body.error.code).toBe('invalid_json');
      expect(body.error.requestId).toBe(raw.headers.get('x-request-id'));
    });

    it('answers 404, not 500, for an id that is not a UUID', async () => {
      const res = await owner.get('/domains/not-a-uuid');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });

    it('serves an OpenAPI 3.1 document built from the real controllers', async () => {
      const res = await t.client().get('/openapi.json');
      expect(res.status).toBe(200);
      expect(res.body.openapi).toBe('3.1.0');
      expect(res.body.info.title).toBe('Rexo.email API');
      const paths = Object.keys(res.body.paths);
      for (const expected of [
        '/api/v1/health',
        '/api/v1/openapi.json',
        '/api/v1/setup/status',
        '/api/v1/setup/bootstrap',
        '/api/v1/auth/login',
        '/api/v1/auth/logout',
        '/api/v1/auth/me',
        '/api/v1/auth/mfa/enroll',
        '/api/v1/auth/mfa/confirm',
        '/api/v1/auth/mfa',
        '/api/v1/auth/mfa/recovery-codes',
        '/api/v1/organizations',
        '/api/v1/organizations/{id}',
        '/api/v1/domains',
        '/api/v1/domains/{id}',
        '/api/v1/domains/{id}/verify',
        '/api/v1/domains/{id}/dns',
        '/api/v1/domains/{id}/dkim/rotate',
        '/api/v1/mailboxes',
        '/api/v1/mailboxes/{id}',
        '/api/v1/mailboxes/{id}/password',
        '/api/v1/aliases',
        '/api/v1/aliases/{id}',
        '/api/v1/admins',
        '/api/v1/admins/{id}',
        '/api/v1/admins/{id}/api-tokens',
        '/api/v1/admins/{id}/api-tokens/{tokenId}',
        '/api/v1/admins/{id}/password-reset-link',
        '/api/v1/admins/{id}/sign-out',
        '/api/v1/auth/password-reset',
        '/api/v1/auth/password-reset/check',
        '/api/v1/api-tokens',
        '/api/v1/api-tokens/{id}',
        '/api/v1/queue',
        '/api/v1/queue/flush',
        '/api/v1/queue/{id}/retry',
        '/api/v1/queue/{id}',
        '/api/v1/services',
        '/api/v1/audit',
        '/api/v1/stats/overview',
      ]) {
        expect(paths, `missing ${expected}`).toContain(expected);
      }
      expect(Object.keys(res.body.paths['/api/v1/domains/{id}'])).toEqual(expect.arrayContaining(['get', 'patch', 'delete']));
      expect(res.body.paths['/api/v1/health'].get.security).toEqual([]);
      expect(JSON.stringify(res.body)).not.toContain('"nullable"');
      // Webmail's internal API is private.
      expect(paths.filter((p) => p.startsWith('/api/v1/internal'))).toEqual([]);
    });
  });

  describe('organisations', () => {
    let secondId: string;

    it('lists with the contract shape and pagination envelope', async () => {
      const res = await owner.get('/organizations');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 1, page: 1, pageSize: 25 });
      expect(res.body.items[0]).toEqual({
        id: orgId,
        name: 'Example Org',
        slug: 'example-org',
        suspended: false,
        createdAt: expect.any(String),
        counts: { domains: 0, mailboxes: 0 },
      });
    });

    it('creates, with a slug made from the name and kept unique', async () => {
      const a = await owner.post('/organizations', { name: 'Blue Café & Sons' });
      expect(a.status).toBe(201);
      expect(a.body.slug).toBe('blue-cafe-sons');
      secondId = a.body.id;
      const b = await owner.post('/organizations', { name: 'Blue Cafe Sons' });
      expect(b.body.slug).toBe('blue-cafe-sons-2');
      const taken = await owner.post('/organizations', { name: 'Other', slug: 'blue-cafe-sons' });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe('slug_taken');
      await owner.delete(`/organizations/${b.body.id}`);
    });

    it('validates input and rejects unknown fields', async () => {
      const empty = await owner.post('/organizations', { name: '' });
      expect(empty.status).toBe(400);
      expect(empty.body.error.code).toBe('validation_failed');
      expect(empty.body.error.fields.name).toBe('This field is required.');
      const unknown = await owner.post('/organizations', { name: 'Fine', suspended: true });
      expect(unknown.status).toBe(400);
      expect(unknown.body.error.fields.suspended).toBeTruthy();
    });

    it('gets, renames, suspends and restores', async () => {
      expect((await owner.get(`/organizations/${secondId}`)).body.name).toBe('Blue Café & Sons');
      const renamed = await owner.patch(`/organizations/${secondId}`, { name: 'Blue Cafe' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.name).toBe('Blue Cafe');
      expect((await owner.patch(`/organizations/${secondId}`, { suspended: true })).body.suspended).toBe(true);
      expect((await owner.patch(`/organizations/${secondId}`, { suspended: false })).body.suspended).toBe(false);
    });

    it('searches and pages', async () => {
      const found = await owner.get('/organizations?q=blue');
      expect(found.body.items.map((o: { name: string }) => o.name)).toEqual(['Blue Cafe']);
      const paged = await owner.get('/organizations?page=2&pageSize=1');
      expect(paged.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
      expect(paged.body.items).toHaveLength(1);
      const tooBig = await owner.get('/organizations?pageSize=1000');
      expect(tooBig.status).toBe(400);
      expect(tooBig.body.error.fields.pageSize).toBeTruthy();
    });

    it('refuses to delete an organisation that still has domains, then deletes an empty one', async () => {
      const domain = await owner.post('/domains', { organizationId: secondId, name: 'blue.example.com' });
      expect(domain.status).toBe(201);
      const refused = await owner.delete(`/organizations/${secondId}`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('organization_not_empty');
      expect((await owner.delete(`/domains/${domain.body.id}`)).status).toBe(200);
      const gone = await owner.delete(`/organizations/${secondId}`);
      expect(gone.status).toBe(200);
      expect(gone.body).toEqual({ ok: true });
      expect((await owner.get(`/organizations/${secondId}`)).status).toBe(404);
    });
  });

  describe('domains', () => {
    let domain: { id: string; name: string; verificationToken: string; dkimSelector: string };

    it('verifies a domain the server owner adds at once, and still gives it a verification token and a DKIM key', async () => {
      const res = await owner.post('/domains', { organizationId: orgId, name: 'Example.ORG.' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        organizationId: orgId,
        name: 'example.org',
        displayName: 'example.org',
        status: 'verified',
        verificationToken: expect.stringMatching(/^[0-9a-f]{32}$/),
        verification: { name: '_rexo-verify.example.org', value: `rexo-verify=${res.body.verificationToken}` },
        verifiedAt: expect.any(String),
        defaultQuotaMb: 1024,
        catchAllEnabled: false,
        dkimSelector: expect.stringMatching(/^rexo\d{6}$/),
        createdAt: expect.any(String),
        counts: { mailboxes: 0, aliases: 0 },
      });
      const now = new Date();
      expect(res.body.dkimSelector).toBe(`rexo${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`);
      // Recorded as verified by the server owner, with the usual event.
      const created = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.create', targetId: res.body.id } });
      expect(created.details).toEqual({ verifiedBy: 'server owner' });
      const verified = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.verify', targetId: res.body.id } });
      expect(verified).toMatchObject({ actor: OWNER.email, organizationId: orgId, details: { method: 'verified by the server owner' } });
      const event = await t.db.event.findFirstOrThrow({ where: { type: 'domain.verified', domainId: res.body.id } });
      expect(event.data).toMatchObject({ domainId: res.body.id, name: 'example.org', verifiedBy: 'server_owner' });
      // The proof steps below are those of an organisation administrator's
      // domain (or one added before owners skipped them): back to pending.
      await t.db.domain.update({ where: { id: res.body.id }, data: { verifiedAt: null } });
      domain = res.body;
    });

    it('rejects duplicates, in any spelling', async () => {
      const res = await owner.post('/domains', { organizationId: orgId, name: 'EXAMPLE.org' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('domain_exists');
      expect(res.body.error.fields.name).toBeTruthy();
    });

    it('stores international names as punycode and shows them readable', async () => {
      const res = await owner.post('/domains', { organizationId: orgId, name: 'Bücher.example' });
      expect(res.status).toBe(201);
      expect(res.body.name).toBe('xn--bcher-kva.example');
      expect(res.body.displayName).toBe('bücher.example');
      const dup = await owner.post('/domains', { organizationId: orgId, name: 'xn--bcher-kva.example' });
      expect(dup.status).toBe(409);
      expect((await owner.delete(`/domains/${res.body.id}`)).status).toBe(200);
    });

    it.each([
      ['localhost'],
      ['no-dots'],
      ['203.0.113.25'],
      ['bad_name.example.org'],
      ['-leading.example.org'],
      ['spaces in.example.org'],
      ['user@example.org'],
      ['example.local'],
      ['a..b.example.org'],
      [`${'a'.repeat(64)}.example.org`],
    ])('rejects the invalid name %s', async (name) => {
      const res = await owner.post('/domains', { organizationId: orgId, name });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_failed');
      expect(res.body.error.fields.name).toBeTruthy();
    });

    it('uses the only organisation when none is given, and 404s an unknown one', async () => {
      const implied = await owner.post('/domains', { name: 'implied.example.com' });
      expect(implied.status).toBe(201);
      expect(implied.body.organizationId).toBe(orgId);
      await owner.delete(`/domains/${implied.body.id}`);
      const unknown = await owner.post('/domains', { organizationId: '00000000-0000-4000-8000-000000000000', name: 'x.example.com' });
      expect(unknown.status).toBe(404);
    });

    it('removes domains still unverified after 7 days, with an audit event, and keeps verified ones', async () => {
      const make = async (name: string, ageDays: number): Promise<string> => {
        const created = await addPendingDomain(t, owner, { organizationId: orgId, name });
        await t.db.domain.update({ where: { id: created.id }, data: { createdAt: new Date(Date.now() - ageDays * 24 * 3600 * 1000) } });
        return created.id;
      };
      const stale = await make('stale.example.com', 8);
      await owner.post('/mailboxes', { domainId: stale, localPart: 'early', password: 'early-password-123' });
      const staleSuspended = await make('stale-suspended.example.com', 30);
      await owner.patch(`/domains/${staleSuspended}`, { suspended: true });
      const recent = await make('recent.example.com', 6);
      const oldVerified = await make('old-verified.example.com', 30);
      await t.db.domain.update({ where: { id: oldVerified }, data: { verifiedAt: new Date() } });

      const removed = await t.app.get(DomainsService).expirePending();
      expect(removed).toBe(2);
      expect(await t.db.domain.count({ where: { id: { in: [stale, staleSuspended] } } })).toBe(0);
      expect(await t.db.mailbox.count({ where: { address: 'early@stale.example.com' } })).toBe(0);
      expect(await t.db.domain.count({ where: { id: { in: [recent, oldVerified] } } })).toBe(2);
      const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.expire', targetId: stale } });
      expect(audit).toMatchObject({ actor: 'system', actorId: null, target: 'stale.example.com', organizationId: orgId, details: { mailboxes: 1 } });
      // The name is free again.
      const again = await owner.post('/domains', { organizationId: orgId, name: 'stale.example.com' });
      expect(again.status).toBe(201);
      for (const id of [again.body.id, recent, oldVerified]) await owner.delete(`/domains/${id}`);
    });

    it('does not verify until the TXT record is published', async () => {
      const none = await owner.post(`/domains/${domain.id}/verify`);
      expect(none.status).toBe(200);
      expect(none.body).toMatchObject({ verified: false, status: 'pending', found: [] });
      expect(none.body.message).toContain('_rexo-verify.example.org');

      t.dns.txtRecords.set('_rexo-verify.example.org', ['rexo-verify=somebody-elses-token']);
      const wrong = await owner.post(`/domains/${domain.id}/verify`);
      expect(wrong.body).toMatchObject({ verified: false, status: 'pending', found: ['rexo-verify=somebody-elses-token'] });

      t.dns.failing.add('_rexo-verify.example.org');
      const failed = await owner.post(`/domains/${domain.id}/verify`);
      expect(failed.body.verified).toBe(false);
      expect(failed.body.message).toMatch(/DNS did not answer/);
      t.dns.failing.clear();
      expect((await owner.get(`/domains/${domain.id}`)).body.status).toBe('pending');
    });

    it('verifies once the right record is there', async () => {
      t.dns.txtRecords.set('_rexo-verify.example.org', ['v=other', `rexo-verify=${domain.verificationToken}`]);
      const res = await owner.post(`/domains/${domain.id}/verify`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ verified: true, status: 'verified', id: domain.id });
      expect(res.body.verifiedAt).toBeTruthy();
      // Asking again is harmless.
      expect((await owner.post(`/domains/${domain.id}/verify`)).body.verified).toBe(true);
    });

    it('filters the list by status and search', async () => {
      await addPendingDomain(t, owner, { organizationId: orgId, name: 'pending.example.com' });
      const verified = await owner.get('/domains?status=verified');
      expect(verified.body.items.map((d: { name: string }) => d.name)).toEqual(['example.org']);
      const pending = await owner.get('/domains?status=pending');
      expect(pending.body.items.map((d: { name: string }) => d.name)).toEqual(['pending.example.com']);
      const search = await owner.get('/domains?q=pend');
      expect(search.body.total).toBe(1);
      const byOrg = await owner.get(`/domains?organizationId=${orgId}`);
      expect(byOrg.body.total).toBe(2);
    });

    it('updates quota and catch-all, and suspends and restores by either field', async () => {
      const quota = await owner.patch(`/domains/${domain.id}`, { defaultQuotaMb: 2048 });
      expect(quota.body.defaultQuotaMb).toBe(2048);
      expect((await owner.patch(`/domains/${domain.id}`, { suspended: true })).body.status).toBe('suspended');
      expect((await owner.patch(`/domains/${domain.id}`, { suspended: false })).body.status).toBe('verified');
      expect((await owner.patch(`/domains/${domain.id}`, { status: 'suspended' })).body.status).toBe('suspended');
      // "verified" in a PATCH only lifts the suspension; it cannot verify a pending domain.
      expect((await owner.patch(`/domains/${domain.id}`, { status: 'verified' })).body.status).toBe('verified');
      const pending = (await owner.get('/domains?status=pending')).body.items[0];
      expect((await owner.patch(`/domains/${pending.id}`, { status: 'verified' })).body.status).toBe('pending');
      const bad = await owner.patch(`/domains/${domain.id}`, { defaultQuotaMb: -5 });
      expect(bad.status).toBe(400);
      const rename = await owner.patch(`/domains/${domain.id}`, { name: 'other.example.org' });
      expect(rename.status).toBe(400);
    });

    describe('DNS health', () => {
      it('reports every record as missing, with help, before anything is published', async () => {
        const res = await owner.get(`/domains/${domain.id}/dns`);
        expect(res.status).toBe(200);
        expect(res.body.checkedAt).toEqual(expect.any(String));
        expect(res.body.records.map((r: { type: string }) => r.type)).toEqual(['MX', 'SPF', 'DKIM', 'DMARC', 'PTR', 'TLS-RPT']);
        for (const record of res.body.records) {
          expect(record).toEqual({
            type: expect.any(String),
            recordType: expect.stringMatching(/^(MX|TXT|PTR)$/),
            name: expect.any(String),
            expected: expect.any(String),
            found: [],
            status: 'missing',
            help: expect.any(String),
            lookupFailed: false,
          });
          expect(record.help.length).toBeGreaterThan(30);
        }
        const byType = Object.fromEntries(res.body.records.map((r: { type: string }) => [r.type, r]));
        expect(byType.MX).toMatchObject({ name: 'example.org', expected: `10 ${HOSTNAME}` });
        expect(byType.SPF).toMatchObject({ name: 'example.org', expected: 'v=spf1 mx ~all' });
        expect(byType.DKIM.name).toBe(`${domain.dkimSelector}._domainkey.example.org`);
        expect(byType.DKIM.expected).toMatch(/^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/);
        expect(byType.DMARC).toMatchObject({ name: '_dmarc.example.org', expected: 'v=DMARC1; p=none; rua=mailto:dmarc-reports@example.org' });
        expect(byType['TLS-RPT']).toMatchObject({ name: '_smtp._tls.example.org', expected: 'v=TLSRPTv1; rua=mailto:tls-reports@example.org' });
        expect(byType.PTR).toMatchObject({ name: '25.113.0.203.in-addr.arpa', expected: HOSTNAME });
        expect(byType.PTR.help).toContain(PUBLIC_IP);
      });

      it('reports mismatches when records point elsewhere', async () => {
        t.dns.mxRecords.set('example.org', [{ exchange: 'mx.other.example.net', priority: 5 }]);
        t.dns.txtRecords.set('example.org', ['v=spf1 include:_spf.other.example.net -all', 'some-site-verification=abc']);
        t.dns.txtRecords.set(`${domain.dkimSelector}._domainkey.example.org`, ['v=DKIM1; k=rsa; p=AAAAB3wrongkey']);
        t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; rua=mailto:postmaster@example.org']);
        t.dns.ptrRecords.set(PUBLIC_IP, ['static.203-0-113-25.provider.example.net']);
        const res = await owner.get(`/domains/${domain.id}/dns`);
        const byType = Object.fromEntries(res.body.records.map((r: { type: string }) => [r.type, r]));
        expect(byType.MX).toMatchObject({ status: 'mismatch', found: ['5 mx.other.example.net'] });
        expect(byType.SPF).toMatchObject({ status: 'mismatch', found: ['v=spf1 include:_spf.other.example.net -all'] });
        expect(byType.DKIM.status).toBe('mismatch');
        expect(byType.DMARC.status).toBe('mismatch');
        expect(byType.PTR).toMatchObject({ status: 'mismatch', found: ['static.203-0-113-25.provider.example.net'] });
      });

      it('flags two SPF records as a mismatch', async () => {
        t.dns.txtRecords.set('example.org', ['v=spf1 mx ~all', 'v=spf1 include:other.example.net ~all']);
        const res = await owner.get(`/domains/${domain.id}/dns`);
        const spf = res.body.records.find((r: { type: string }) => r.type === 'SPF');
        expect(spf.status).toBe('mismatch');
        expect(spf.help).toMatch(/more than one SPF record/);
      });

      it('reports everything ok when the records are right, including a DKIM key split into chunks', async () => {
        const expected = (await owner.get(`/domains/${domain.id}/dns`)).body.records.find((r: { type: string }) => r.type === 'DKIM').expected as string;
        t.dns.mxRecords.set('example.org', [{ exchange: HOSTNAME, priority: 10 }]);
        t.dns.txtRecords.set('example.org', ['v=spf1 mx include:_spf.other.example.net ~all']);
        // DNS panels often add spaces inside long values.
        t.dns.txtRecords.set(`${domain.dkimSelector}._domainkey.example.org`, [expected.replace(/(.{120})/g, '$1 ')]);
        t.dns.txtRecords.set('_dmarc.example.org', ['v=DMARC1; p=quarantine; rua=mailto:postmaster@example.org']);
        t.dns.ptrRecords.set(PUBLIC_IP, [HOSTNAME]);
        t.dns.txtRecords.set('_smtp._tls.example.org', ['v=TLSRPTv1; rua=mailto:tls-reports@example.org']);
        const res = await owner.get(`/domains/${domain.id}/dns`);
        expect(res.body.records.map((r: { status: string }) => r.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
      });

      it('keeps the other results when one lookup fails', async () => {
        t.dns.failing.add('_dmarc.example.org');
        const res = await owner.get(`/domains/${domain.id}/dns`);
        const dmarc = res.body.records.find((r: { type: string }) => r.type === 'DMARC');
        expect(dmarc).toMatchObject({ status: 'missing', lookupFailed: true });
        expect(res.body.records.filter((r: { status: string }) => r.status === 'ok')).toHaveLength(5);
        t.dns.failing.clear();
      });

      it('saves the latest check', async () => {
        const saved = await t.db.dnsCheck.findUniqueOrThrow({ where: { domainId: domain.id } });
        expect(Array.isArray(saved.records)).toBe(true);
        expect(await t.db.dnsCheck.count({ where: { domainId: domain.id } })).toBe(1);
      });
    });

    describe('DKIM keys and map files', () => {
      const read = (name: string) => readFile(path.join(t.dkimDir, name), 'utf8');

      it('wrote the private key (mode 640) and both maps when the domain was created', async () => {
        const keyFile = `example.org.${domain.dkimSelector}.key`;
        const pem = await read(keyFile);
        expect(pem).toMatch(/^-----BEGIN PRIVATE KEY-----/);
        const keyStat = await stat(path.join(t.dkimDir, keyFile));
        expect(keyStat.mode & 0o777).toBe(0o640);
        // Owned by the API's own user and group; in the image that is 10001:10001, the group Rspamd joins.
        expect(keyStat.uid).toBe(process.getuid?.());
        for (const map of ['selectors.map', 'paths.map']) {
          expect((await stat(path.join(t.dkimDir, map))).mode & 0o777, map).toBe(0o644);
        }
        expect(await read('selectors.map')).toContain(`example.org ${domain.dkimSelector}\n`);
        // The map names the path Rspamd sees inside its own container.
        expect(await read('paths.map')).toContain(`example.org /var/lib/rexo/dkim/${keyFile}\n`);
        expect((await readdir(t.dkimDir)).filter((f) => f.includes('.tmp-'))).toEqual([]);
      });

      it('published a 2048-bit RSA public key that matches the private key on disk', async () => {
        const dns = await owner.get(`/domains/${domain.id}/dns`);
        const expected = dns.body.records.find((r: { type: string }) => r.type === 'DKIM').expected as string;
        const p = expected.split('p=')[1] ?? '';
        const publicKey = createPublicKey({ key: Buffer.from(p, 'base64'), format: 'der', type: 'spki' });
        expect(publicKey.asymmetricKeyType).toBe('rsa');
        expect(publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
        const pem = await read(`example.org.${domain.dkimSelector}.key`);
        const signature = createSign('sha256').update('hello').sign(pem);
        expect(createVerify('sha256').update('hello').verify(publicKey, signature)).toBe(true);
      });

      it('never stores the private key in clear text in the database', async () => {
        const key = await t.db.dkimKey.findFirstOrThrow({ where: { domainId: domain.id } });
        expect(key.privateKeyEnc).not.toContain('PRIVATE KEY');
        expect(key.privateKeyEnc.startsWith('v1.')).toBe(true);
      });

      it('rotates to a new selector and keeps signing with the old key until the new record is in DNS', async () => {
        const oldSelector = domain.dkimSelector;
        const res = await owner.post(`/domains/${domain.id}/dkim/rotate`);
        expect(res.status).toBe(200);
        expect(res.body.selector).toBe(`${oldSelector}b`);
        expect(res.body.previousSelector).toBe(oldSelector);
        expect(res.body.record.name).toBe(`${oldSelector}b._domainkey.example.org`);
        expect(res.body.record.value).toMatch(/^v=DKIM1; k=rsa; p=/);
        const days = (new Date(res.body.previousExpiresAt).getTime() - Date.now()) / 86400000;
        expect(days).toBeGreaterThan(6.99);
        expect(days).toBeLessThan(7.01);

        const files = await readdir(t.dkimDir);
        expect(files).toContain(`example.org.${oldSelector}.key`);
        expect(files).toContain(`example.org.${oldSelector}b.key`);
        // The old key was confirmed in DNS above, the new one has not been published yet.
        expect(await read('selectors.map')).toContain(`example.org ${oldSelector}\n`);
        expect((await owner.get(`/domains/${domain.id}`)).body.dkimSelector).toBe(`${oldSelector}b`);

        // The DNS screen now asks for the new record; publishing it switches signing over.
        const before = await owner.get(`/domains/${domain.id}/dns`);
        const dkim = before.body.records.find((r: { type: string }) => r.type === 'DKIM');
        expect(dkim).toMatchObject({ name: `${oldSelector}b._domainkey.example.org`, status: 'missing' });
        t.dns.txtRecords.set(dkim.name, [dkim.expected]);
        const after = await owner.get(`/domains/${domain.id}/dns`);
        expect(after.body.records.find((r: { type: string }) => r.type === 'DKIM').status).toBe('ok');
        expect(await read('selectors.map')).toContain(`example.org ${oldSelector}b\n`);
        expect(await read('paths.map')).toContain(`example.org /var/lib/rexo/dkim/example.org.${oldSelector}b.key\n`);
        domain.dkimSelector = `${oldSelector}b`;
      });

      it('deletes the old key and its file once the 7 days have passed', async () => {
        const { DkimService } = await import('../../src/domains/dkim.service');
        const dkim = t.app.get(DkimService);
        expect(await dkim.purgeExpired(new Date(Date.now() + 6 * 86400000))).toBe(0);
        expect(await dkim.purgeExpired(new Date(Date.now() + 8 * 86400000))).toBe(1);
        await dkim.syncFiles();
        const files = (await readdir(t.dkimDir)).filter((f) => f.startsWith('example.org.'));
        expect(files).toEqual([`example.org.${domain.dkimSelector}.key`]);
      });

      it('rebuilds missing files from the database', async () => {
        const { rm } = await import('node:fs/promises');
        const { DkimService } = await import('../../src/domains/dkim.service');
        await rm(path.join(t.dkimDir, 'selectors.map'));
        await rm(path.join(t.dkimDir, `example.org.${domain.dkimSelector}.key`));
        await t.app.get(DkimService).syncFiles();
        expect(await read('selectors.map')).toContain(`example.org ${domain.dkimSelector}\n`);
        expect(await read(`example.org.${domain.dkimSelector}.key`)).toMatch(/BEGIN PRIVATE KEY/);
      });
    });

    describe('mailboxes', () => {
      let mailboxId: string;

      it('creates a mailbox with the contract shape and the domain default quota', async () => {
        const res = await owner.post('/mailboxes', { domainId: domain.id, localPart: 'Hana', displayName: 'Hana Sato', password: 'a-long-password-1' });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({
          id: expect.any(String),
          domainId: domain.id,
          address: 'hana@example.org',
          localPart: 'hana',
          displayName: 'Hana Sato',
          quotaMb: 2048,
          usedMb: null,
          usageUpdatedAt: null,
          canLogin: true,
          canSend: true,
          loginWebmail: true,
          loginImap: true,
          loginSmtp: true,
          canReceive: true,
          // encrypted-storage: off unless the organisation or the mailbox turns it on.
          encryption: { state: 'off', choice: 'organization', keys: false, recoveryKeySaved: false },
          createdAt: expect.any(String),
        });
        mailboxId = res.body.id;
      });

      it('stores the password as bcrypt cost 12 that verifies', async () => {
        const row = await t.db.mailbox.findUniqueOrThrow({ where: { id: mailboxId } });
        expect(row.passwordHash).toMatch(/^\$2b\$12\$[./A-Za-z0-9]{53}$/);
        const { verify } = await import('@node-rs/bcrypt');
        expect(await verify('a-long-password-1', row.passwordHash)).toBe(true);
        expect(await verify('another-password', row.passwordHash)).toBe(false);
      });

      it('rejects duplicates, reserved names, bad characters and weak passwords', async () => {
        const base = { domainId: domain.id, password: 'a-long-password-1' };
        const dup = await owner.post('/mailboxes', { ...base, localPart: 'HANA' });
        expect(dup.status).toBe(409);
        expect(dup.body.error.code).toBe('address_taken');

        for (const localPart of ['postmaster', 'abuse', 'root', 'mailer-daemon', 'has space', 'a..b', '.dot', 'plus+tag', 'ünï', 'a@b']) {
          const res = await owner.post('/mailboxes', { ...base, localPart });
          expect(res.status, localPart).toBe(400);
          expect(res.body.error.fields.localPart, localPart).toBeTruthy();
        }
        const weak = await owner.post('/mailboxes', { ...base, localPart: 'weak', password: 'short' });
        expect(weak.status).toBe(400);
        expect(weak.body.error.fields.password).toBeTruthy();
        const tooLong = await owner.post('/mailboxes', { ...base, localPart: 'long', password: 'x1y2'.repeat(19) });
        expect(tooLong.status).toBe(400);
        const noDomain = await owner.post('/mailboxes', { ...base, domainId: '00000000-0000-4000-8000-000000000000', localPart: 'x' });
        expect(noDomain.status).toBe(404);
        expect(await t.db.mailbox.count()).toBe(1);
      });

      it('lists, filters, searches and gets', async () => {
        await owner.post('/mailboxes', { domainId: domain.id, localPart: 'omar', password: 'a-long-password-2', quotaMb: 0 });
        const all = await owner.get('/mailboxes');
        expect(all.body.total).toBe(2);
        expect(all.body.items.map((m: { address: string }) => m.address)).toEqual(['hana@example.org', 'omar@example.org']);
        expect((await owner.get(`/mailboxes?domainId=${domain.id}`)).body.total).toBe(2);
        expect((await owner.get('/mailboxes?q=sato')).body.items[0].address).toBe('hana@example.org');
        expect((await owner.get('/mailboxes?q=omar')).body.total).toBe(1);
        expect((await owner.get(`/mailboxes/${mailboxId}`)).body.address).toBe('hana@example.org');
        expect((await owner.get('/domains/' + domain.id)).body.counts.mailboxes).toBe(2);
      });

      it('updates name, quota and the sign-in and sending switches', async () => {
        const res = await owner.patch(`/mailboxes/${mailboxId}`, { displayName: 'Hana S.', quotaMb: 500, canSend: false });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ displayName: 'Hana S.', quotaMb: 500, canSend: false, canLogin: true });
        const back = await owner.patch(`/mailboxes/${mailboxId}`, { canSend: true });
        expect(back.body.canSend).toBe(true);
        // The address itself cannot be changed.
        expect((await owner.patch(`/mailboxes/${mailboxId}`, { localPart: 'other' })).status).toBe(400);
        expect((await owner.patch(`/mailboxes/${mailboxId}`, { password: 'sneaky-password-1' })).status).toBe(400);
      });

      it('changes the password', async () => {
        const before = (await t.db.mailbox.findUniqueOrThrow({ where: { id: mailboxId } })).passwordHash;
        const weak = await owner.post(`/mailboxes/${mailboxId}/password`, { password: 'tiny' });
        expect(weak.status).toBe(400);
        const res = await owner.post(`/mailboxes/${mailboxId}/password`, { password: 'a-new-password-99' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
        const after = (await t.db.mailbox.findUniqueOrThrow({ where: { id: mailboxId } })).passwordHash;
        expect(after).not.toBe(before);
        const { verify } = await import('@node-rs/bcrypt');
        expect(await verify('a-new-password-99', after)).toBe(true);
      });
    });

    describe('storage usage from Dovecot\u2019s quota figures', () => {
      const usageOf = async (q: string) => {
        const item = (await owner.get(`/mailboxes?q=${q}`)).body.items[0];
        return { usedMb: item.usedMb, usageUpdatedAt: item.usageUpdatedAt };
      };

      it('is unknown, not zero, while there is no usage file', async () => {
        expect(await usageOf('hana')).toEqual({ usedMb: null, usageUpdatedAt: null });
        const stats = await owner.get('/stats/overview');
        expect(stats.body).toMatchObject({ storageUsedMb: null, usageUpdatedAt: null, mailboxes: 2 });
      });

      it('reports each mailbox\u2019s usage in MB to one decimal, with the time of the count', async () => {
        const before = Date.now();
        await t.writeUsage({ 'hana@example.org': 1536, 'omar@example.org': 51, 'stranger@example.net': 999999 });
        const hana = await usageOf('hana');
        expect(hana.usedMb).toBe(1.5);
        expect(Math.abs(new Date(hana.usageUpdatedAt).getTime() - before)).toBeLessThan(5000);
        // 51 KiB is 0.0498 MB: shown as 0, which here really means "almost nothing".
        expect((await usageOf('omar')).usedMb).toBe(0);
        const hanaId = (await owner.get('/mailboxes?q=hana')).body.items[0].id;
        expect((await owner.get(`/mailboxes/${hanaId}`)).body.usedMb).toBe(1.5);
        expect((await owner.patch(`/mailboxes/${hanaId}`, { displayName: 'Hana S.' })).body.usedMb).toBe(1.5);

        // The total counts only mailboxes that exist here, not everything in the file.
        const stats = await owner.get('/stats/overview');
        expect(stats.body.storageUsedMb).toBe(1.5);
        expect(stats.body.usageUpdatedAt).toBe(hana.usageUpdatedAt);
      });

      it('picks up a rewritten file', async () => {
        await t.writeUsage({ 'hana@example.org': 4096, 'omar@example.org': 10240 });
        expect((await usageOf('hana')).usedMb).toBe(4);
        expect((await usageOf('omar')).usedMb).toBe(10);
        expect((await owner.get('/stats/overview')).body.storageUsedMb).toBe(14);
      });

      it('is unknown for a mailbox the last count does not mention', async () => {
        await t.writeUsage({ 'hana@example.org': 2048 });
        expect((await usageOf('hana')).usedMb).toBe(2);
        const omar = await usageOf('omar');
        expect(omar.usedMb).toBeNull();
        expect(omar.usageUpdatedAt).toEqual(expect.any(String));
        expect((await owner.get('/stats/overview')).body.storageUsedMb).toBe(2);
      });

      it('is unknown when the figures are more than 30 minutes old, but still says how old', async () => {
        await t.writeUsage({ 'hana@example.org': 2048 }, { ageMinutes: 29 });
        expect((await usageOf('hana')).usedMb).toBe(2);
        await t.writeUsage({ 'hana@example.org': 2048 }, { ageMinutes: 31 });
        const stale = await usageOf('hana');
        expect(stale.usedMb).toBeNull();
        const age = Date.now() - new Date(stale.usageUpdatedAt).getTime();
        expect(age).toBeGreaterThan(30 * 60 * 1000);
        expect(age).toBeLessThan(32 * 60 * 1000);
        const stats = await owner.get('/stats/overview');
        expect(stats.body.storageUsedMb).toBeNull();
        expect(stats.body.usageUpdatedAt).toBe(stale.usageUpdatedAt);
      });

      it('is unknown when the file is not valid, and recovers when it is again', async () => {
        for (const broken of ['', '{not json', '{"username":"hana@example.org"}', '"text"', '[{"username":"hana@example.org","type":"STORAGE","value":"lots"}]']) {
          await writeFile(t.usageFile, broken);
          const usage = await usageOf('hana');
          expect(usage.usedMb, JSON.stringify(broken)).toBeNull();
        }
        await writeFile(t.usageFile, 'garbage');
        expect(await usageOf('hana')).toEqual({ usedMb: null, usageUpdatedAt: null });
        expect((await owner.get('/stats/overview')).body).toMatchObject({ storageUsedMb: null, usageUpdatedAt: null });

        await t.writeUsage({ 'hana@example.org': 3072 }, { extraRows: [null, 'junk', { username: 7 }, { username: 'omar@example.org', type: 'STORAGE', value: '-5' }] });
        expect((await usageOf('hana')).usedMb).toBe(3);
        expect((await usageOf('omar')).usedMb).toBeNull();
      });

      it('matches addresses whatever their letter case in the file', async () => {
        await t.writeUsage({ 'HANA@Example.ORG': 5120 });
        expect((await usageOf('hana')).usedMb).toBe(5);
      });
    });

    describe('aliases', () => {
      let salesId: string;

      it('creates an alias from a local part or a full address', async () => {
        const res = await owner.post('/aliases', { domainId: domain.id, source: 'Sales', destinations: ['Hana@Example.org', 'omar@example.org', 'hana@example.org'] });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({
          id: expect.any(String),
          domainId: domain.id,
          source: 'sales@example.org',
          destinations: ['hana@example.org', 'omar@example.org'],
          catchAll: false,
          createdAt: expect.any(String),
        });
        salesId = res.body.id;
        const full = await owner.post('/aliases', { domainId: domain.id, source: 'postmaster@example.org', destinations: ['hana@example.org'] });
        expect(full.status).toBe(201);
        expect(full.body.source).toBe('postmaster@example.org');
        const byLocal = await owner.post('/aliases', { domainId: domain.id, localPart: 'info', destinations: ['hana@example.org'] });
        expect(byLocal.status).toBe(201);
        expect(byLocal.body.source).toBe('info@example.org');
      });

      it('rejects duplicates, addresses that are mailboxes, other domains and bad destinations', async () => {
        const dup = await owner.post('/aliases', { domainId: domain.id, source: 'SALES', destinations: ['hana@example.org'] });
        expect(dup.status).toBe(409);
        expect(dup.body.error.code).toBe('address_taken');
        const isMailbox = await owner.post('/aliases', { domainId: domain.id, source: 'hana', destinations: ['omar@example.org'] });
        expect(isMailbox.status).toBe(409);
        const otherDomain = await owner.post('/aliases', { domainId: domain.id, source: 'x@example.net', destinations: ['hana@example.org'] });
        expect(otherDomain.status).toBe(400);
        expect(otherDomain.body.error.fields.source).toBeTruthy();
        for (const destinations of [[], ['not-an-address'], ['a@b'], ['x@'], ['@example.org']]) {
          const res = await owner.post('/aliases', { domainId: domain.id, source: 'broken', destinations });
          expect(res.status, JSON.stringify(destinations)).toBe(400);
          expect(res.body.error.fields.destinations).toBeTruthy();
        }
        const reserved = await owner.post('/aliases', { domainId: domain.id, source: 'root', destinations: ['hana@example.org'] });
        expect(reserved.status).toBe(400);
        // And the reverse: a mailbox cannot take an alias's address.
        const taken = await owner.post('/mailboxes', { domainId: domain.id, localPart: 'sales', password: 'a-long-password-1' });
        expect(taken.status).toBe(409);
      });

      it('detects loops: to itself, two-step and longer chains', async () => {
        const self = await owner.post('/aliases', { domainId: domain.id, source: 'loop', destinations: ['loop@example.org'] });
        expect(self.status).toBe(400);

        // Destinations must exist, so a loop can only close through an alias
        // that was deleted while something still pointed at it.
        const first = await owner.post('/aliases', { domainId: domain.id, source: 'c', destinations: ['omar@example.org'] });
        expect(first.status).toBe(201);
        expect((await owner.post('/aliases', { domainId: domain.id, source: 'b', destinations: ['c@example.org'] })).status).toBe(201);
        expect((await owner.post('/aliases', { domainId: domain.id, source: 'a', destinations: ['hana@example.org', 'b@example.org'] })).status).toBe(201);
        expect((await owner.delete(`/aliases/${first.body.id}`)).status).toBe(200);
        const closing = await owner.post('/aliases', { domainId: domain.id, source: 'c', destinations: ['a@example.org'] });
        expect(closing.status).toBe(400);
        expect(closing.body.error.code).toBe('alias_loop');
        expect(closing.body.error.message).toContain('c@example.org → a@example.org → b@example.org → c@example.org');
        expect(closing.body.error.fields.destinations).toBeTruthy();
        // A chain that ends at a mailbox is fine.
        const fine = await owner.post('/aliases', { domainId: domain.id, source: 'c', destinations: ['omar@example.org'] });
        expect(fine.status).toBe(201);
      });

      it('rejects a catch-all unless the domain allows it', async () => {
        for (const source of ['*', '@example.org', '*@example.org']) {
          const res = await owner.post('/aliases', { domainId: domain.id, source, destinations: ['hana@example.org'] });
          expect(res.status, source).toBe(400);
          expect(res.body.error.code).toBe('catch_all_disabled');
          expect(res.body.error.message).toMatch(/spam/);
        }
        expect((await owner.patch(`/domains/${domain.id}`, { catchAllEnabled: true })).body.catchAllEnabled).toBe(true);

        // A catch-all that forwards to an address nobody owns would feed itself; it must name a real mailbox.
        const ghost = await owner.post('/aliases', { domainId: domain.id, source: '*', destinations: ['ghost@example.org'] });
        expect(ghost.status).toBe(422);
        expect(ghost.body.error.code).toBe('destination_not_found');
        expect(ghost.body.error.fields.destinations).toContain('ghost@example.org');
        // ...and not an alias, nor anything outside this organisation.
        const toAlias = await owner.post('/aliases', { domainId: domain.id, source: '*', destinations: ['sales@example.org'] });
        expect(toAlias.status).toBe(422);
        expect(toAlias.body.error.code).toBe('catch_all_needs_mailbox');
        const outside = await owner.post('/aliases', { domainId: domain.id, source: '*', destinations: ['someone@example.net'] });
        expect(outside.status).toBe(422);
        expect(outside.body.error.code).toBe('destination_not_local');

        const ok = await owner.post('/aliases', { domainId: domain.id, source: '*', destinations: ['hana@example.org'] });
        expect(ok.status).toBe(201);
        expect(ok.body).toMatchObject({ source: '@example.org', catchAll: true });
        const second = await owner.post('/aliases', { domainId: domain.id, source: '@example.org', destinations: ['omar@example.org'] });
        expect(second.status).toBe(409);

        // Even with a catch-all in place, an alias must name an address that exists.
        const viaCatchAll = await owner.post('/aliases', { domainId: domain.id, source: 'viacatch', destinations: ['nobody-here@example.org'] });
        expect(viaCatchAll.status).toBe(422);
        expect(viaCatchAll.body.error.code).toBe('destination_not_found');
      });

      it('lists, filters and deletes', async () => {
        const all = await owner.get(`/aliases?domainId=${domain.id}`);
        expect(all.body.total).toBe(7);
        expect((await owner.get('/aliases?q=sales')).body.items.map((a: { source: string }) => a.source)).toEqual(['sales@example.org']);
        expect((await owner.get('/aliases?q=omar@example.org')).body.total).toBe(2);
        const gone = await owner.delete(`/aliases/${salesId}`);
        expect(gone.status).toBe(200);
        expect((await owner.delete(`/aliases/${salesId}`)).status).toBe(404);
        expect((await owner.get(`/aliases?domainId=${domain.id}`)).body.total).toBe(6);
      });

      it('removes a deleted mailbox from aliases and drops aliases left empty', async () => {
        const omar = (await owner.get('/mailboxes?q=omar')).body.items[0];
        const deleted = await owner.delete(`/mailboxes/${omar.id}`);
        expect(deleted.status).toBe(200);
        // The mail is not touched, and the response says where it is.
        // Folders are named by id, never by address, so the same address added again starts empty.
        const maildir = `${domain.id}/${omar.id}/`;
        expect(deleted.body).toEqual({
          ok: true,
          mailKeptOnDisk: true,
          maildir,
          message: expect.stringContaining(`/var/vmail/${maildir}`),
        });
        expect(deleted.body.message).toMatch(/still on the server/);
        expect(deleted.body.message).toMatch(/starts empty/);
        const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'mailbox.delete', targetId: omar.id } });
        expect(audit.details).toMatchObject({ maildir, mailKeptOnDisk: true });
        expect((await owner.get(`/mailboxes/${omar.id}`)).status).toBe(404);
        // "c" pointed only at omar and is gone; nothing else mentions omar any more.
        const sources = (await owner.get('/aliases?pageSize=100')).body.items as Array<{ source: string; destinations: string[] }>;
        expect(sources.map((a) => a.source)).not.toContain('c@example.org');
        expect(sources.flatMap((a) => a.destinations)).not.toContain('omar@example.org');
      });
    });

    describe('deleting a domain', () => {
      it('is refused while it has mailboxes or aliases, unless forced', async () => {
        const refused = await owner.delete(`/domains/${domain.id}`);
        expect(refused.status).toBe(409);
        expect(refused.body.error.code).toBe('domain_not_empty');
        const hanaId = (await owner.get('/mailboxes?q=hana')).body.items[0].id;
        const forced = await owner.delete(`/domains/${domain.id}?force=true`);
        expect(forced.status).toBe(200);
        expect(forced.body).toEqual({
          ok: true,
          mailKeptOnDisk: true,
          maildir: `${domain.id}/`,
          mailboxesDeleted: 1,
          message: expect.stringContaining(`/var/vmail/${domain.id}/`),
        });
        expect(forced.body.message).not.toContain('/var/vmail/example.org/');
        const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'domain.delete', targetId: domain.id } });
        expect(audit.details).toMatchObject({ maildir: `${domain.id}/`, mailKeptOnDisk: true, mailboxMaildirs: [`${domain.id}/${hanaId}/`], forced: true });
        expect(audit.details).not.toHaveProperty('legacyMaildir');
        expect(await t.db.mailbox.count({ where: { domainId: domain.id } })).toBe(0);
        expect(await t.db.alias.count({ where: { domainId: domain.id } })).toBe(0);
        expect(await t.db.dkimKey.count({ where: { domainId: domain.id } })).toBe(0);
        // Its key file and map lines are gone too.
        expect((await readdir(t.dkimDir)).filter((f) => f.startsWith('example.org.'))).toEqual([]);
        expect(await readFile(path.join(t.dkimDir, 'selectors.map'), 'utf8')).not.toContain('example.org ');
      });
    });
  });

  describe('administrators', () => {
    let adminId: string;
    const person = { email: 'Ada@Example.org', name: 'Ada Admin', password: 'ada-password-123' };

    it('creates an administrator with a role and lists them without any secret', async () => {
      const res = await owner.post('/admins', { ...person, roles: [{ role: 'org_admin', organizationId: orgId }] });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        email: 'ada@example.org',
        name: 'Ada Admin',
        disabled: false,
        mfaEnabled: false,
        passkeys: 0,
        createdAt: expect.any(String),
        lastLoginAt: null,
        mailboxSignIn: false,
        roles: [{ role: 'org_admin', organizationId: orgId, domainId: null }],
      });
      adminId = res.body.id;
      const list = await owner.get('/admins');
      expect(list.body.total).toBe(2);
      expect(list.body.items.map((a: { email: string }) => a.email)).toEqual(['ada@example.org', OWNER.email]);
    });

    it('validates roles and rejects duplicates', async () => {
      const dup = await owner.post('/admins', { ...person, roles: [{ role: 'owner' }] });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('email_taken');
      const base = { email: 'new@example.org', name: 'New', password: 'new-password-123' };
      expect((await owner.post('/admins', { ...base, roles: [] })).status).toBe(400);
      expect((await owner.post('/admins', { ...base, roles: [{ role: 'superuser' }] })).status).toBe(400);
      const noOrg = await owner.post('/admins', { ...base, roles: [{ role: 'org_admin' }] });
      expect(noOrg.status).toBe(400);
      expect(noOrg.body.error.fields.roles).toBeTruthy();
      expect((await owner.post('/admins', { ...base, roles: [{ role: 'domain_admin' }] })).status).toBe(400);
      expect((await owner.post('/admins', { ...base, password: 'short', roles: [{ role: 'owner' }] })).status).toBe(400);
      expect(await t.db.admin.count()).toBe(2);
    });

    it('lets the new administrator sign in, and a disabled one not', async () => {
      const ada = t.client();
      expect((await ada.login(person.email, person.password)).status).toBe(200);
      expect((await owner.patch(`/admins/${adminId}`, { disabled: true })).body.disabled).toBe(true);
      // Their existing session ends at once.
      expect((await ada.get('/auth/me')).status).toBe(401);
      const refused = await t.client().login(person.email, person.password);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('account_disabled');
      expect((await owner.patch(`/admins/${adminId}`, { disabled: false })).body.disabled).toBe(false);
      expect((await t.client().login(person.email, person.password)).status).toBe(200);
    });

    it('changes roles and resets a password, ending that administrator’s sessions', async () => {
      const ada = t.client();
      await ada.login(person.email, person.password);
      const promoted = await owner.patch(`/admins/${adminId}`, { roles: [{ role: 'owner' }] });
      expect(promoted.body.roles).toEqual([{ role: 'owner', organizationId: null, domainId: null }]);
      expect((await ada.get('/auth/me')).status).toBe(401);
      const reset = await owner.patch(`/admins/${adminId}`, { password: 'ada-new-password-9', name: 'Ada A.' });
      expect(reset.status).toBe(200);
      expect((await t.client().login(person.email, person.password)).status).toBe(401);
      expect((await t.client().login(person.email, 'ada-new-password-9')).status).toBe(200);
    });

    it('needs the current password to change your own, and protects you from yourself', async () => {
      const me = (await owner.get('/auth/me')).body.admin;
      const without = await owner.patch(`/admins/${me.id}`, { password: 'brand-new-password-1' });
      expect(without.status).toBe(400);
      expect(without.body.error.fields.currentPassword).toBeTruthy();
      const wrong = await owner.patch(`/admins/${me.id}`, { password: 'brand-new-password-1', currentPassword: 'guess' });
      expect(wrong.status).toBe(400);
      const ok = await owner.patch(`/admins/${me.id}`, { password: 'brand-new-password-1', currentPassword: OWNER.password });
      expect(ok.status).toBe(200);
      // This browser stays signed in; put the password back for later tests.
      expect((await owner.get('/auth/me')).status).toBe(200);
      await owner.patch(`/admins/${me.id}`, { password: OWNER.password, currentPassword: 'brand-new-password-1' });

      expect((await owner.patch(`/admins/${me.id}`, { disabled: true })).status).toBe(403);
      expect((await owner.patch(`/admins/${me.id}`, { roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(403);
      expect((await owner.delete(`/admins/${me.id}`)).status).toBe(403);
    });

    it('keeps at least one active owner', async () => {
      const me = (await owner.get('/auth/me')).body.admin;
      // Ada is an owner now; demote her, then she is the one who cannot remove the last owner.
      const ada = t.client();
      await ada.login(person.email, 'ada-new-password-9');
      expect((await ada.patch(`/admins/${me.id}`, { roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(200);
      const self = (await ada.get('/auth/me')).body.admin;
      // Only Ada is an owner. The former owner (now org_admin) cannot touch her at all.
      const former = t.client();
      await former.login(OWNER.email, OWNER.password);
      expect((await former.delete(`/admins/${self.id}`)).status).toBe(404);
      // Restore the original owner so later tests keep working.
      expect((await ada.patch(`/admins/${me.id}`, { roles: [{ role: 'owner' }] })).status).toBe(200);
      await owner.login(OWNER.email, OWNER.password);
      expect((await owner.patch(`/admins/${self.id}`, { roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(200);
      const lastOwner = await t.db.adminRole.count({ where: { role: 'owner' } });
      expect(lastOwner).toBe(1);
    });

    /** Signs Ada in and makes an API token as her. */
    async function adaToken(name: string): Promise<{ id: string; token: string; ada: Client }> {
      const ada = t.client();
      expect((await ada.login(person.email, 'ada-new-password-9')).status).toBe(200);
      const res = await ada.post('/api-tokens', { name, currentPassword: 'ada-new-password-9' }, { allowSecrets: true });
      expect(res.status).toBe(201);
      return { id: res.body.id, token: res.body.token, ada };
    }
    async function works(token: string): Promise<boolean> {
      const script = t.client();
      script.bearer = token;
      return (await script.get('/auth/me')).status === 200;
    }

    it('an owner sees another administrator’s API tokens, without their values, and revokes one', async () => {
      const first = await adaToken('Ada report');
      const second = await adaToken('Ada backup');
      const list = await owner.get(`/admins/${adminId}/api-tokens`);
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ total: 2, page: 1 });
      expect(list.body.items.map((x: { name: string }) => x.name).sort()).toEqual(['Ada backup', 'Ada report']);
      expect(list.body.items[0]).not.toHaveProperty('token');
      expect(JSON.stringify(list.body)).not.toContain(first.token);
      // The owner's own list is unaffected; Ada's tokens are hers.
      expect((await owner.get('/api-tokens')).body.items.map((x: { name: string }) => x.name)).not.toContain('Ada report');

      // A token id only works together with the administrator it belongs to.
      const me = (await owner.get('/auth/me')).body.admin;
      expect((await owner.delete(`/admins/${me.id}/api-tokens/${first.id}`)).status).toBe(404);
      expect((await owner.delete(`/api-tokens/${first.id}`)).status).toBe(404);
      const revoked = await owner.delete(`/admins/${adminId}/api-tokens/${first.id}`);
      expect(revoked.status).toBe(200);
      expect(await works(first.token)).toBe(false);
      expect(await works(second.token)).toBe(true);
      expect((await owner.delete(`/admins/${adminId}/api-tokens/${first.id}`)).status).toBe(404);
      const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'api_token.delete', targetId: first.id } });
      expect(audit).toMatchObject({ actor: OWNER.email, organizationId: orgId, details: { adminId, admin: 'ada@example.org' } });
      // Ada, an organisation administrator, cannot list the owner's tokens, with her token or otherwise.
      const script = t.client();
      script.bearer = second.token;
      expect((await script.get(`/admins/${me.id}/api-tokens`)).status).toBe(404);
      await second.ada.delete(`/api-tokens/${second.id}`);
    });

    it('deletes an administrator’s API tokens when someone else resets their password or changes their roles', async () => {
      const before = await adaToken('Before reset');
      // Changing your own password keeps your tokens.
      const own = await before.ada.patch(`/admins/${adminId}`, { password: 'ada-third-password-1', currentPassword: 'ada-new-password-9' });
      expect(own.status).toBe(200);
      expect(await works(before.token)).toBe(true);
      // Someone else setting it does not.
      expect((await owner.patch(`/admins/${adminId}`, { password: 'ada-new-password-9' })).status).toBe(200);
      expect(await works(before.token)).toBe(false);
      expect(await t.db.apiToken.count({ where: { adminId } })).toBe(0);
      const audit = await t.db.auditEvent.findFirstOrThrow({ where: { action: 'admin.update', targetId: adminId }, orderBy: { at: 'desc' } });
      expect(audit.details).toMatchObject({ changed: ['password'], signedOut: true, apiAccessRevoked: 1 });

      const roles = await adaToken('Before roles');
      expect((await owner.patch(`/admins/${adminId}`, { roles: [{ role: 'org_admin', organizationId: orgId }] })).status).toBe(200);
      expect(await works(roles.token)).toBe(false);

      const disabled = await adaToken('Before disable');
      expect((await owner.patch(`/admins/${adminId}`, { disabled: true })).status).toBe(200);
      expect((await owner.patch(`/admins/${adminId}`, { disabled: false })).status).toBe(200);
      // Turning the account back on does not bring the token back.
      expect(await works(disabled.token)).toBe(false);

      // A harmless change such as the name leaves tokens alone.
      const kept = await adaToken('Kept');
      expect((await owner.patch(`/admins/${adminId}`, { name: 'Ada B.' })).status).toBe(200);
      expect(await works(kept.token)).toBe(true);
    });

    it('an owner can clear another administrator’s two-step sign-in, which also deletes their API tokens', async () => {
      const kept = await adaToken('Before 2FA reset');
      await t.db.admin.update({ where: { id: adminId }, data: { totpEnabledAt: new Date(), totpSecretEnc: 'v1.x.y.z', recoveryCodeHashes: ['h'] } });
      expect((await owner.get('/admins?q=ada')).body.items[0].mfaEnabled).toBe(true);
      const res = await owner.patch(`/admins/${adminId}`, { resetMfa: true });
      expect(res.body.mfaEnabled).toBe(false);
      const row = await t.db.admin.findUniqueOrThrow({ where: { id: adminId } });
      expect(row.totpSecretEnc).toBeNull();
      expect(row.recoveryCodeHashes).toEqual([]);
      expect(await works(kept.token)).toBe(false);
      expect((await owner.get(`/admins/${adminId}/api-tokens`)).body.total).toBe(0);
    });

    it('deletes an administrator', async () => {
      const res = await owner.delete(`/admins/${adminId}`);
      expect(res.status).toBe(200);
      expect((await owner.get('/admins')).body.total).toBe(1);
      expect((await t.client().login(person.email, 'ada-new-password-9')).status).toBe(401);
    });
  });

  describe('API tokens', () => {
    let token: string;
    let tokenId: string;

    it('needs the current password to create one', async () => {
      const without = await owner.post('/api-tokens', { name: 'No password' });
      expect(without.status).toBe(400);
      expect(without.body.error.fields.currentPassword).toBeTruthy();
      const wrong = await owner.post('/api-tokens', { name: 'Wrong password', currentPassword: 'not-my-password-1' });
      expect(wrong.status).toBe(400);
      expect(wrong.body.error.code).toBe('validation_failed');
      expect(wrong.body.error.fields.currentPassword).toBeTruthy();
      expect(await t.db.apiToken.count()).toBe(0);
    });

    it('shows the token once and stores only its hash', async () => {
      const res = await owner.post('/api-tokens', { name: 'Backup script', currentPassword: OWNER.password }, { allowSecrets: true });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        name: 'Backup script',
        prefix: expect.stringMatching(/^rexo_.{6}$/),
        createdAt: expect.any(String),
        lastUsedAt: null,
        expiresAt: null,
        token: expect.stringMatching(/^rexo_[A-Za-z0-9_-]{40,}$/),
      });
      token = res.body.token;
      tokenId = res.body.id;
      const row = await t.db.apiToken.findUniqueOrThrow({ where: { id: tokenId } });
      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);

      const list = await owner.get('/api-tokens');
      expect(list.body.total).toBe(1);
      expect(list.body.items[0]).not.toHaveProperty('token');
      expect(JSON.stringify(list.body)).not.toContain(token);
    });

    it('authenticates with Bearer, without cookies or a CSRF header', async () => {
      const script = t.client();
      script.bearer = token;
      const me = await script.get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.admin.email).toBe(OWNER.email);
      const created = await script.post('/organizations', { name: 'Made By Script' });
      expect(created.status).toBe(201);
      expect((await script.delete(`/organizations/${created.body.id}`)).status).toBe(200);
      expect((await owner.get('/api-tokens')).body.items[0].lastUsedAt).toBeTruthy();
    });

    it('rejects wrong, malformed and expired tokens', async () => {
      const script = t.client();
      script.bearer = `${token.slice(0, -4)}AAAA`;
      const wrong = await script.get('/auth/me');
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('invalid_token');
      script.bearer = 'not-a-rexo-token';
      expect((await script.get('/auth/me')).status).toBe(401);

      const past = await owner.post('/api-tokens', { name: 'Old', expiresAt: '2020-01-01T00:00:00Z', currentPassword: OWNER.password });
      expect(past.status).toBe(400);
      const soon = await owner.post('/api-tokens', { name: 'Short lived', expiresAt: new Date(Date.now() + 3600000).toISOString(), currentPassword: OWNER.password }, { allowSecrets: true });
      expect(soon.status).toBe(201);
      await t.db.apiToken.update({ where: { id: soon.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      script.bearer = soon.body.token;
      const expired = await script.get('/auth/me');
      expect(expired.status).toBe(401);
      expect(expired.body.error.code).toBe('token_expired');
      await owner.delete(`/api-tokens/${soon.body.id}`);
    });

    it('cannot create further tokens with a token', async () => {
      const script = t.client();
      script.bearer = token;
      const res = await script.post('/api-tokens', { name: 'Child', currentPassword: OWNER.password });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('session_required');
    });

    it('stops working when deleted', async () => {
      expect((await owner.delete(`/api-tokens/${tokenId}`)).status).toBe(200);
      const script = t.client();
      script.bearer = token;
      expect((await script.get('/auth/me')).status).toBe(401);
      expect((await owner.delete(`/api-tokens/${tokenId}`)).status).toBe(404);
    });
  });

  describe('queue, services and statistics', () => {
    it('lists the Postfix queue through the agent', async () => {
      t.queueAgent.messages = [
        { queue_name: 'deferred', queue_id: 'A1B2C3D4E5', arrival_time: 1765400000, message_size: 2048, sender: 'hana@example.org', recipients: [{ address: 'someone@example.net', delay_reason: 'connect to mx.example.net: Connection timed out' }] },
        { queue_name: 'active', queue_id: 'F6A7B8C9D0', arrival_time: 1765300000, message_size: 512, sender: 'omar@example.org', recipients: [{ address: 'other@example.com' }] },
      ];
      const res = await owner.get('/queue');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 2, page: 1, pageSize: 25 });
      expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(['F6A7B8C9D0', 'A1B2C3D4E5']);
      expect(res.body.items[1]).toEqual({
        id: 'A1B2C3D4E5',
        queueName: 'deferred',
        sender: 'hana@example.org',
        recipients: [{ address: 'someone@example.net', delayReason: 'connect to mx.example.net: Connection timed out' }],
        size: 2048,
        arrivedAt: new Date(1765400000 * 1000).toISOString(),
        reason: 'connect to mx.example.net: Connection timed out',
      });
      expect((await owner.get('/queue?q=other@example.com')).body.total).toBe(1);
    });

    it('flushes, retries and deletes, and audits each', async () => {
      expect((await owner.post('/queue/flush')).body).toEqual({ ok: true });
      expect(t.queueAgent.flushed).toBe(1);
      expect((await owner.post('/queue/A1B2C3D4E5/retry')).status).toBe(200);
      expect((await owner.delete('/queue/A1B2C3D4E5')).status).toBe(200);
      expect(t.queueAgent.messages).toHaveLength(1);
      expect(t.queueAgent.calls).toEqual(expect.arrayContaining(['POST /queue/flush', 'POST /queue/A1B2C3D4E5/retry', 'DELETE /queue/A1B2C3D4E5']));
      const actions = (await t.db.auditEvent.findMany({ where: { action: { startsWith: 'queue.' } } })).map((e) => e.action);
      expect(actions.sort()).toEqual(['queue.delete', 'queue.flush', 'queue.retry']);
    });

    it('never forwards an id that is not a Postfix queue id', async () => {
      const before = t.queueAgent.calls.length;
      for (const id of ['abc', 'a1b2c3d4e5', 'A1B2C3;rm', 'ZZZZZZZZ', '..%2F..%2Fflush']) {
        expect((await owner.delete(`/queue/${id}`)).status, id).toBe(404);
        expect((await owner.post(`/queue/${id}/retry`)).status, id).toBe(404);
      }
      expect(t.queueAgent.calls.length).toBe(before);
      expect((await owner.delete('/queue/ABCDEF123456')).status).toBe(404);
    });

    it('answers 502 with a clear message when the agent is down', async () => {
      await t.queueAgent.stop();
      const res = await owner.get('/queue');
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('queue_unavailable');
      const stats = await owner.get('/stats/overview');
      expect(stats.status).toBe(200);
      expect(stats.body.queueSize).toBeNull();
      await t.queueAgent.start();
    });

    it('reports each service as up or down', async () => {
      const res = await owner.get('/services');
      expect(res.status).toBe(200);
      expect(res.body.map((s: { name: string }) => s.name)).toEqual(['postgres', 'redis', 'postfix', 'dovecot', 'rspamd', 'clamav']);
      for (const service of res.body) {
        expect(service).toEqual({ name: expect.any(String), status: expect.stringMatching(/^(up|down)$/), state: expect.stringMatching(/^(up|down|disabled)$/), detail: expect.any(String), checkedAt: expect.any(String) });
      }
      const status = Object.fromEntries(res.body.map((s: { name: string; status: string }) => [s.name, s.status]));
      expect(status).toEqual({ postgres: 'up', redis: 'up', postfix: 'down', dovecot: 'down', rspamd: 'down', clamav: 'down' });
      expect(res.body[5].detail).toMatch(/turned off/);
    });

    it('sees a listening port as up', async () => {
      const { tcpProbe } = await import('../../src/services/services.controller');
      const port = new URL(t.baseUrl).port;
      expect(await tcpProbe(`127.0.0.1:${port}`)).toBeNull();
      expect(await tcpProbe('127.0.0.1:1')).toBe('connection refused');
    });

    it('returns overview statistics', async () => {
      const res = await owner.get('/stats/overview');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ organizationId: null, organizations: 1, domains: 1, mailboxes: 0, storageUsedMb: 0, usageUpdatedAt: expect.any(String), queueSize: 1 });
    });
  });

  describe('audit log', () => {
    it('recorded every kind of state change made above', async () => {
      const actions = new Set((await t.db.auditEvent.findMany()).map((e) => e.action));
      for (const action of [
        'setup.bootstrap',
        'auth.login',
        'organization.create', 'organization.update', 'organization.suspend', 'organization.restore', 'organization.delete',
        'domain.create', 'domain.verify', 'domain.update', 'domain.suspend', 'domain.restore', 'domain.dkim_rotate', 'domain.delete',
        'mailbox.create', 'mailbox.update', 'mailbox.password_reset', 'mailbox.delete',
        'alias.create', 'alias.delete',
        'admin.create', 'admin.update', 'admin.roles_change', 'admin.delete',
        'api_token.create', 'api_token.delete',
        'queue.flush', 'queue.retry', 'queue.delete',
      ]) {
        expect(actions, `no audit event for ${action}`).toContain(action);
      }
    });

    it('lists newest first with the contract fields and no secrets', async () => {
      const res = await owner.get('/audit?pageSize=100');
      expect(res.status).toBe(200);
      expect(res.body.total).toBeGreaterThan(40);
      const first = res.body.items[0];
      expect(first).toEqual({
        id: expect.any(String),
        at: expect.any(String),
        actor: expect.any(String),
        actorId: expect.anything(),
        action: expect.any(String),
        target: expect.any(String),
        targetType: expect.anything(),
        targetId: expect.anything(),
        organizationId: expect.toBeOneOf([null, expect.any(String)]),
        ip: expect.any(String),
      });
      const times = res.body.items.map((e: { at: string }) => new Date(e.at).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      const dump = JSON.stringify(await t.db.auditEvent.findMany());
      for (const secret of [OWNER.password, 'a-long-password-1', 'a-new-password-99', 'ada-password-123', 'ada-new-password-9']) {
        expect(dump).not.toContain(secret);
      }
    });

    it('filters by action, prefix, date range and text', async () => {
      const exact = await owner.get('/audit?action=mailbox.create');
      // hana, omar, and early@ on the domain that expired.
      expect(exact.body.total).toBe(3);
      expect(exact.body.items.every((e: { action: string }) => e.action === 'mailbox.create')).toBe(true);
      const prefix = await owner.get('/audit?action=mailbox.*&pageSize=100');
      expect(prefix.body.items.every((e: { action: string }) => e.action.startsWith('mailbox.'))).toBe(true);
      expect(prefix.body.total).toBeGreaterThan(2);
      const future = await owner.get(`/audit?from=${encodeURIComponent(new Date(Date.now() + 60000).toISOString())}`);
      expect(future.body.total).toBe(0);
      const past = await owner.get(`/audit?to=${encodeURIComponent(new Date(Date.now() - 86400000).toISOString())}`);
      expect(past.body.total).toBe(0);
      const all = await owner.get(`/audit?from=${encodeURIComponent(new Date(Date.now() - 3600000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 60000).toISOString())}`);
      expect(all.body.total).toBeGreaterThan(40);
      const text = await owner.get('/audit?q=hana@example.org');
      expect(text.body.total).toBeGreaterThan(0);
      expect((await owner.get('/audit?from=yesterday')).status).toBe(400);
      expect((await owner.get('/audit?action=DROP%20TABLE')).status).toBe(400);
    });
  });
});
