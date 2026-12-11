import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Client, HOSTNAME, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-mail-rules-0123456789';
const PASSWORD = 'tenant-admin-pass-123';

interface AliasRow {
  source: string;
  destination: string;
}

/**
 * Forwarding to other servers: the organisation's switch, what aliases may
 * point at with it on or off, what Postfix sees, who may change it, and what
 * webmail is told for filters and automatic replies.
 */
describe('forwarding to other servers', () => {
  let t: TestApp;
  let owner: Client;
  let adminA: Client;
  let adminB: Client;
  let domainAdminA: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };

  const viewRows = async (): Promise<string[]> =>
    (await t.mailDb.$queryRaw<AliasRow[]>`SELECT source, destination FROM mail_aliases ORDER BY source, destination`).map(
      (r) => `${r.source} -> ${r.destination}`,
    );
  const settings = (client: Client, org: string) => client.get(`/organizations/${org}/mail-settings`);
  const setForwarding = (client: Client, org: string, allow: boolean) =>
    client.patch(`/organizations/${org}/mail-settings`, { allowExternalForwarding: allow });
  const internal = (mailbox: string) =>
    t.client().get('/internal/mail-rules', { headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });

  const signedIn = async (email: string): Promise<Client> => {
    const c = t.client();
    expect((await c.login(email, PASSWORD)).status).toBe(200);
    return c;
  };

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainA);
    await verifyDomain(t, owner, domainB);
    for (const [domainId, localPart] of [[domainA.id, 'hana'], [domainA.id, 'omar'], [domainB.id, 'zoe']] as const) {
      expect((await owner.post('/mailboxes', { domainId, localPart, password: 'a-long-password-1' })).status).toBe(201);
    }
    expect((await owner.post('/admins', { email: 'alpha@example.org', name: 'Alpha', password: PASSWORD, roles: [{ role: 'org_admin', organizationId: orgA }] })).status).toBe(201);
    expect((await owner.post('/admins', { email: 'bravo@example.com', name: 'Bravo', password: PASSWORD, roles: [{ role: 'org_admin', organizationId: orgB }] })).status).toBe(201);
    expect((await owner.post('/admins', { email: 'dom@example.org', name: 'Dom', password: PASSWORD, roles: [{ role: 'domain_admin', domainId: domainA.id }] })).status).toBe(201);
    adminA = await signedIn('alpha@example.org');
    adminB = await signedIn('bravo@example.com');
    domainAdminA = await signedIn('dom@example.org');
  });
  afterAll(async () => {
    await t.close();
  });

  it('is off by default for every organisation', async () => {
    for (const org of [orgA, orgB]) {
      const res = await settings(owner, org);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ organizationId: org, allowExternalForwarding: false, updatedAt: null });
    }
    expect((await internal('hana@example.org')).body.allowForwarding).toBe(false);
  });

  it('refuses unknown fields and values that are not true or false', async () => {
    expect((await setForwarding(owner, orgA, 'yes' as unknown as boolean)).status).toBe(400);
    const extra = await owner.patch(`/organizations/${orgA}/mail-settings`, { allowExternalForwarding: true, relay: 'smtp.example.net' });
    expect(extra.status).toBe(400);
    expect((await owner.patch(`/organizations/${orgA}/mail-settings`, {})).status).toBe(400);
    expect((await settings(owner, orgA)).body.allowExternalForwarding).toBe(false);
  });

  describe('who may see and change it', () => {
    it('lets an organisation administrator change only their own organisation', async () => {
      const own = await setForwarding(adminA, orgA, true);
      expect(own.status).toBe(200);
      expect(own.body).toMatchObject({ organizationId: orgA, allowExternalForwarding: true, updatedAt: expect.any(String) });
      expect((await setForwarding(adminA, orgA, false)).status).toBe(200);

      // Another organisation answers exactly like one that does not exist.
      for (const res of [await settings(adminA, orgB), await setForwarding(adminA, orgB, true)]) {
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('not_found');
      }
      const missing = await settings(adminA, '00000000-0000-4000-8000-000000000000');
      expect(missing.status).toBe(404);
      expect(missing.body.error.message).toBe((await settings(adminA, orgB)).body.error.message);
      expect((await settings(adminB, orgA)).status).toBe(404);
      expect((await settings(owner, orgB)).body.allowExternalForwarding).toBe(false);
    });

    it('lets a domain administrator read the setting of their domain’s organisation but not change it', async () => {
      const read = await settings(domainAdminA, orgA);
      expect(read.status).toBe(200);
      expect(read.body.allowExternalForwarding).toBe(false);
      const change = await setForwarding(domainAdminA, orgA, true);
      expect(change.status).toBe(403);
      expect((await settings(domainAdminA, orgB)).status).toBe(404);
      expect((await settings(owner, orgA)).body.allowExternalForwarding).toBe(false);
    });

    it('records each change in the audit log and as an event, and nothing when the value stays the same', async () => {
      const auditBefore = await t.db.auditEvent.count({ where: { action: { startsWith: 'organization.forwarding' }, organizationId: orgB } });
      expect((await setForwarding(adminB, orgB, true)).status).toBe(200);
      expect((await setForwarding(adminB, orgB, true)).status).toBe(200);
      expect((await setForwarding(adminB, orgB, false)).status).toBe(200);
      const audits = await t.db.auditEvent.findMany({ where: { action: { startsWith: 'organization.forwarding' }, organizationId: orgB }, orderBy: { at: 'asc' } });
      expect(audits.length - auditBefore).toBe(2);
      expect(audits.slice(-2).map((a) => a.action)).toEqual(['organization.forwarding_enable', 'organization.forwarding_disable']);
      const events = await t.db.event.findMany({ where: { organizationId: orgB, type: { startsWith: 'organization.forwarding' } }, orderBy: { createdAt: 'asc' } });
      expect(events.map((e) => e.type)).toEqual(['organization.forwarding_enabled', 'organization.forwarding_disabled']);
    });
  });

  describe('aliases', () => {
    it('refuse outside addresses while the switch is off', async () => {
      const res = await adminA.post('/aliases', { domainId: domainA.id, source: 'fwd', destinations: ['someone@example.net'] });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('forwarding_disabled');
    });

    it('accept outside addresses once it is on, and Postfix sees them', async () => {
      expect((await setForwarding(adminA, orgA, true)).status).toBe(200);
      const res = await adminA.post('/aliases', { domainId: domainA.id, source: 'fwd', destinations: ['Someone@Example.NET', 'hana@example.org'] });
      expect(res.status).toBe(201);
      expect(res.body.destinations).toEqual(['someone@example.net', 'hana@example.org']);
      expect(await viewRows()).toEqual(expect.arrayContaining(['fwd@example.org -> someone@example.net', 'fwd@example.org -> hana@example.org']));
    });

    it('still check addresses on the organisation’s own domains', async () => {
      const res = await adminA.post('/aliases', { domainId: domainA.id, source: 'ghost', destinations: ['nobody@example.org'] });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('destination_not_found');
    });

    it('treat an address of another organisation on this server like any outside address, without revealing whether it exists', async () => {
      const real = await adminA.post('/aliases', { domainId: domainA.id, source: 'partner', destinations: ['zoe@example.com'] });
      expect(real.status).toBe(201);
      const made = await adminA.post('/aliases', { domainId: domainA.id, source: 'partner2', destinations: ['nobody@example.com'] });
      expect(made.status).toBe(201);
      // Forwarding into organisation B never lets B's mailbox send as A's address.
      const senders = await t.mailDb.$queryRaw<Array<{ sender: string; login: string }>>`SELECT sender, login FROM mail_sender_logins WHERE sender LIKE 'partner%'`;
      expect(senders).toEqual([]);
    });

    it('keep a catch-all inside the organisation even with forwarding on', async () => {
      await adminA.patch(`/domains/${domainA.id}`, { catchAllEnabled: true });
      for (const target of ['someone@example.net', 'zoe@example.com']) {
        const res = await adminA.post('/aliases', { domainId: domainA.id, source: '*', destinations: [target] });
        expect(res.status, target).toBe(422);
        expect(res.body.error.code).toBe('destination_not_local');
      }
      await adminA.patch(`/domains/${domainA.id}`, { catchAllEnabled: false });
    });

    it('refuse the server’s own host name, which carries returned mail', async () => {
      const res = await adminA.post('/aliases', { domainId: domainA.id, source: 'loop', destinations: [`someone@${HOSTNAME}`] });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('destination_not_allowed');
    });

    it('refuse a loop through another organisation without naming its addresses', async () => {
      expect((await setForwarding(adminB, orgB, true)).status).toBe(200);
      // B forwards its secret alias to an address in A that does not exist yet.
      expect((await adminB.post('/aliases', { domainId: domainB.id, source: 'hidden-relay', destinations: ['circle@example.org'] })).status).toBe(201);
      const res = await adminA.post('/aliases', { domainId: domainA.id, source: 'circle', destinations: ['hidden-relay@example.com'] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('alias_loop');
      expect(JSON.stringify(res.body)).not.toContain('hidden-relay');
      // A loop inside the organisation is still explained step by step.
      expect((await adminA.post('/aliases', { domainId: domainA.id, source: 'one', destinations: ['hana@example.org'] })).status).toBe(201);
      const own = await adminA.post('/aliases', { domainId: domainA.id, source: 'two', destinations: ['one@example.org', 'two@example.org'] });
      expect(own.status).toBe(400);
      await setForwarding(adminB, orgB, false);
    });

    it('stop delivering outside the organisation as soon as the switch is turned off, and keep the aliases', async () => {
      expect((await setForwarding(adminA, orgA, false)).status).toBe(200);
      const rows = await viewRows();
      expect(rows).toContain('fwd@example.org -> hana@example.org');
      expect(rows).not.toContain('fwd@example.org -> someone@example.net');
      expect(rows.filter((r) => r.startsWith('partner'))).toEqual([]);
      const listed = await adminA.get(`/aliases?q=someone@example.net`);
      expect(listed.body.items.map((a: { source: string }) => a.source)).toEqual(['fwd@example.org']);
      // Other organisations are not affected by A's switch, and A's switch does not leak to B.
      expect((await settings(owner, orgB)).body.allowExternalForwarding).toBe(false);

      expect((await setForwarding(adminA, orgA, true)).status).toBe(200);
      expect(await viewRows()).toContain('fwd@example.org -> someone@example.net');
    });

    it('do not let one organisation’s administrator change aliases in another, whatever the switch says', async () => {
      const res = await adminB.post('/aliases', { domainId: domainA.id, source: 'sneaky', destinations: ['someone@example.net'] });
      expect(res.status).toBe(404);
      expect(await t.db.alias.count({ where: { source: 'sneaky@example.org' } })).toBe(0);
    });
  });

  describe('what webmail is told', () => {
    it('reports the switch and the aliases that deliver straight to the mailbox, from its own organisation only', async () => {
      expect((await owner.post('/aliases', { domainId: domainB.id, source: 'b-to-hana', destinations: ['hana@example.org'] })).status).toBe(422);
      await t.db.alias.create({ data: { domainId: domainB.id, localPart: 'b-to-hana', source: 'b-to-hana@example.com', destinations: ['hana@example.org'] } });
      const res = await internal('hana@example.org');
      expect(res.status).toBe(200);
      expect(res.body.address).toBe('hana@example.org');
      expect(res.body.allowForwarding).toBe(true);
      expect(res.body.aliases).toEqual(expect.arrayContaining(['fwd@example.org', 'one@example.org']));
      expect(res.body.aliases).not.toContain('b-to-hana@example.com');

      const zoe = await internal('zoe@example.com');
      expect(zoe.body.allowForwarding).toBe(false);
      expect(zoe.body.aliases).toEqual([]);
    });

    it('needs the internal token', async () => {
      const res = await t.client().get('/internal/mail-rules', { headers: { 'X-Rexo-Mailbox': 'hana@example.org' } });
      expect(res.status).toBe(401);
    });
  });

  /**
   * Postfix's srs-forward lookup (deployment/postfix/entrypoint.sh), run as
   * rexo_mail the way Postfix runs it. A row sends the mail through sender
   * rewriting when it leaves.
   */
  describe('sender rewriting for forwarded mail', () => {
    const rewritten = async (sender: string): Promise<boolean> => {
      const script = await readFile(path.join(__dirname, '../../../../deployment/postfix/entrypoint.sh'), 'utf8');
      const template = /write_map srs-forward "(.+)"$/m.exec(script)?.[1];
      if (!template) throw new Error('the srs-forward query is missing from entrypoint.sh');
      const at = sender.lastIndexOf('@');
      // Postfix quotes the values for SQL; these test addresses need none.
      const query = template
        .replaceAll('${srs_host}', HOSTNAME)
        .replaceAll('%u', sender.slice(0, at))
        .replaceAll('%d', sender.slice(at + 1))
        .replaceAll('%s', sender);
      return (await t.mailDb.$queryRawUnsafe<unknown[]>(query)).length > 0;
    };

    it('rewrites outside senders and made-up addresses on hosted domains, and nothing a mailbox here owns', async () => {
      expect(await rewritten('stranger@example.net')).toBe(true);
      // Only mail from outside can carry an address nobody here owns.
      expect(await rewritten('nobody@example.org')).toBe(true);
      expect(await rewritten('hana@example.org')).toBe(false);
      expect(await rewritten('hana+lists@example.org')).toBe(false);
      expect(await rewritten('zoe@example.com')).toBe(false);
      expect(await rewritten(`SRS0=abcd=xy=example.net=someone@${HOSTNAME}`)).toBe(false);
    });
  });
});

/** Upgrading a server whose aliases already forward outside the organisation. */
describe('the forwarding migration', () => {
  const run = promisify(execFile);
  const migrations = path.resolve(__dirname, '../../prisma/migrations');

  it('turns the switch on where aliases already forward outside, and leaves it off elsewhere', async () => {
    const services = inject('services');
    const psql = path.join(services.pgBin, 'psql');
    const base = ['-h', '127.0.0.1', '-p', String(services.pgPort), '-v', 'ON_ERROR_STOP=1', '-qAt'];
    const db = `rexo_fw_${randomBytes(6).toString('hex')}`;
    await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `CREATE DATABASE ${db} OWNER rexo_app`]);
    const sql = async (text: string, user = 'rexo_app'): Promise<string> => (await run(psql, [...base, '-U', user, '-d', db, '-c', text])).stdout.trim();
    const apply = (name: string): Promise<unknown> =>
      run(psql, [...base, '-U', 'rexo_app', '-d', db, '-f', path.join(migrations, name, 'migration.sql')]);
    try {
      const names = (await readdir(migrations)).filter((n) => /^\d+_/.test(n)).sort();
      const target = names.indexOf('20261212200100_mail_rules');
      expect(target).toBeGreaterThan(0);
      for (const name of names.slice(0, target)) await apply(name);
      await sql(`
        INSERT INTO organizations (id, name, slug) VALUES
          ('11111111-1111-4111-8111-111111111111', 'Forwards', 'forwards'),
          ('55555555-5555-4555-8555-555555555555', 'Stays home', 'home');
        INSERT INTO domains (id, organization_id, name, verification_token, verified_at) VALUES
          ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'old.example', 't', now()),
          ('66666666-6666-4666-8666-666666666666', '55555555-5555-4555-8555-555555555555', 'home.example', 't', now());
        INSERT INTO mailboxes (id, domain_id, local_part, address, password_hash) VALUES
          ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'ann', 'ann@old.example', 'x'),
          ('77777777-7777-4777-8777-777777777777', '66666666-6666-4666-8666-666666666666', 'bo', 'bo@home.example', 'x');
        INSERT INTO aliases (domain_id, local_part, source, destinations) VALUES
          ('22222222-2222-4222-8222-222222222222', 'out', 'out@old.example', ARRAY['ann@old.example', 'someone@example.net']),
          ('66666666-6666-4666-8666-666666666666', 'team', 'team@home.example', ARRAY['bo@home.example']);`);
      const before = await sql(`SELECT count(*) FROM mail_aliases WHERE destination = 'someone@example.net'`, 'rexo_mail');
      expect(before).toBe('1');

      for (const name of names.slice(target)) await apply(name);
      expect(await sql(`SELECT organization_id || ' ' || allow_external_forwarding FROM organization_mail_settings ORDER BY organization_id`)).toBe(
        '11111111-1111-4111-8111-111111111111 true',
      );
      // The forward that worked before the upgrade still works after it.
      expect(await sql(`SELECT count(*) FROM mail_aliases WHERE destination = 'someone@example.net'`, 'rexo_mail')).toBe('1');
      expect(await sql(`SELECT email || ' ' || can_forward FROM mail_mailboxes ORDER BY email`, 'rexo_mail')).toBe(
        'ann@old.example true\nbo@home.example false',
      );
      await expect(sql(`SELECT * FROM organization_mail_settings`, 'rexo_mail')).rejects.toThrow(/permission denied/);
    } finally {
      await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`]);
    }
  });
});
