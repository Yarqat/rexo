import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { verify as bcryptVerify } from '@node-rs/bcrypt';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAIL_VIEWS } from '../../src/infra/prisma.service';
import { addPendingDomain, type Client, startApp, type TestApp, verifyDomain } from './harness';

interface MailboxRow {
  email: string;
  password: string;
  quota_bytes: bigint;
  maildir: string;
  can_login: boolean;
  can_send: boolean;
  can_forward: boolean;
  can_webmail: boolean;
  can_imap: boolean;
  can_smtp: boolean;
  can_receive: boolean;
}
interface AliasRow {
  source: string;
  destination: string;
}
interface SenderRow {
  sender: string;
  login: string;
}

/**
 * What Postfix and Dovecot see. Every query here runs as the read-only
 * `rexo_mail` role, the same way the mail services connect.
 */
describe('the four mail views', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let domainB: { id: string; name: string; verificationToken: string };
  let pending: { id: string; name: string; verificationToken: string };
  let hana: { id: string };
  let omar: { id: string };

  const domains = async (): Promise<string[]> =>
    (await t.mailDb.$queryRaw<Array<{ domain: string }>>`SELECT domain FROM mail_domains ORDER BY domain`).map((r) => r.domain);
  const mailboxes = (): Promise<MailboxRow[]> => t.mailDb.$queryRaw<MailboxRow[]>`SELECT * FROM mail_mailboxes ORDER BY email`;
  const mailbox = async (email: string): Promise<MailboxRow> => {
    const row = (await mailboxes()).find((m) => m.email === email);
    if (!row) throw new Error(`${email} is not in mail_mailboxes`);
    return row;
  };
  const aliases = async (): Promise<string[]> =>
    (await t.mailDb.$queryRaw<AliasRow[]>`SELECT source, destination FROM mail_aliases ORDER BY source, destination`).map((r) => `${r.source} -> ${r.destination}`);
  const senders = async (): Promise<string[]> =>
    (await t.mailDb.$queryRaw<SenderRow[]>`SELECT sender, login FROM mail_sender_logins ORDER BY sender, login`).map((r) => `${r.sender} as ${r.login}`);

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    domainA = await addPendingDomain(t, owner, { organizationId: orgA, name: 'example.org' });
    domainB = await addPendingDomain(t, owner, { organizationId: orgB, name: 'example.com' });
    pending = await addPendingDomain(t, owner, { organizationId: orgA, name: 'pending.example.org' });
  });
  afterAll(async () => {
    await t.close();
  });

  it('have exactly the columns the contract names', async () => {
    const columns = await t.db.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('mail_domains', 'mail_mailboxes', 'mail_aliases', 'mail_sender_logins', 'mail_app_passwords', 'mail_crypt_users')
      ORDER BY table_name, ordinal_position`;
    const views = await t.db.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.views WHERE table_schema = 'public' ORDER BY table_name`;
    expect(views.map((v) => v.table_name)).toEqual([
      // sharing: Dovecot ACL sync and shared-mailbox list, Postfix group policy
      'mail_acl',
      'mail_aliases',
      // identity: app passwords (second Dovecot passdb)
      'mail_app_passwords',
      // campaigns: sending subdomains Postfix takes bounce reports for
      'mail_campaign_domains',
      // encrypted-storage: mailboxes with mail_crypt keys (Dovecot passdb and userdb)
      'mail_crypt_users',
      'mail_domains',
      'mail_group_moderators',
      'mail_group_policies',
      'mail_group_senders',
      'mail_mailboxes',
      // access controls: addresses Postfix refuses incoming mail for
      'mail_receive_refused',
      'mail_sender_logins',
      'mail_shared_anyone',
      'mail_shared_boxes',
    ]);
    const shape: Record<string, string[]> = {};
    for (const c of columns) (shape[c.table_name] ??= []).push(`${c.column_name}:${c.data_type}`);
    expect(shape).toEqual({
      mail_aliases: ['source:text', 'destination:text'],
      // key_wrap: encrypted-storage, the key secret wrapped with this app password.
      mail_app_passwords: ['email:text', 'lookup:text', 'password:text', 'key_wrap:bytea'],
      mail_crypt_users: ['email:text', 'password_wrap:bytea', 'write_algorithm:text'],
      mail_domains: ['domain:text'],
      // can_forward: added by the mail-rules migration for Dovecot's filters (Sieve redirect).
      // can_webmail, can_imap, can_smtp, can_receive: added by the access controls migration.
      mail_mailboxes: [
        'email:text',
        'password:text',
        'quota_bytes:bigint',
        'maildir:text',
        'can_login:boolean',
        'can_send:boolean',
        'can_forward:boolean',
        'can_webmail:boolean',
        'can_imap:boolean',
        'can_smtp:boolean',
        'can_receive:boolean',
      ],
      mail_sender_logins: ['sender:text', 'login:text'],
    });
  });

  it('let rexo_mail read the views and nothing else', async () => {
    await expect(domains()).resolves.toEqual([]);
    for (const table of ['mailboxes', 'domains', 'aliases', 'admins', 'sessions', 'api_tokens', 'dkim_keys', 'organizations', 'audit_events', 'mailbox_app_passwords', 'webauthn_credentials', 'webhook_endpoints', 'sso_providers', 'organization_identity_settings', 'organization_mail_settings', 'mailbox_encryption', 'organization_encryption_settings']) {
      await expect(t.mailDb.$queryRawUnsafe(`SELECT * FROM ${table} LIMIT 1`), table).rejects.toThrow(/permission denied/);
    }
    // Writing through a view fails one way or another: no privilege, or the view is not writable at all.
    await expect(t.mailDb.$executeRawUnsafe(`UPDATE mail_domains SET domain = 'evil.example.net'`)).rejects.toThrow();
    await expect(t.mailDb.$executeRawUnsafe(`DELETE FROM mail_domains`)).rejects.toThrow();
    await expect(t.mailDb.$executeRawUnsafe(`INSERT INTO mail_domains VALUES ('evil.example.net')`)).rejects.toThrow();
    await expect(t.mailDb.$executeRawUnsafe(`UPDATE mail_mailboxes SET can_login = true`)).rejects.toThrow();
    await expect(t.mailDb.$executeRawUnsafe(`DELETE FROM mail_aliases`)).rejects.toThrow();
    await expect(t.mailDb.$executeRawUnsafe(`CREATE TABLE mail_scratch (id int)`)).rejects.toThrow(/permission denied/);
    const grants = await t.db.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'rexo_mail' ORDER BY table_name`;
    // The grants repeated at start cover exactly the views the migrations grant.
    expect([...MAIL_VIEWS].sort()).toEqual(grants.map((g) => g.table_name));
    expect(grants.map((g) => `${g.table_name}:${g.privilege_type}`)).toEqual([
      'mail_acl:SELECT',
      'mail_aliases:SELECT',
      'mail_app_passwords:SELECT',
      'mail_campaign_domains:SELECT',
      'mail_crypt_users:SELECT',
      'mail_domains:SELECT',
      'mail_group_moderators:SELECT',
      'mail_group_policies:SELECT',
      'mail_group_senders:SELECT',
      'mail_mailboxes:SELECT',
      'mail_receive_refused:SELECT',
      'mail_sender_logins:SELECT',
      'mail_shared_anyone:SELECT',
      'mail_shared_boxes:SELECT',
    ]);
  });

  it('list only verified domains in mail_domains', async () => {
    expect(await domains()).toEqual([]);
    await verifyDomain(t, owner, domainA);
    expect(await domains()).toEqual(['example.org']);
    await verifyDomain(t, owner, domainB);
    expect(await domains()).toEqual(['example.com', 'example.org']);
  });

  it('show a mailbox with a Dovecot BLF-CRYPT password, quota in bytes and its maildir', async () => {
    hana = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'hana', password: 'hana-password-123', quotaMb: 250 })).body;
    omar = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'Omar.K', password: 'omar-password-123', quotaMb: 0 })).body;
    const row = await mailbox('hana@example.org');
    expect(row).toEqual({
      email: 'hana@example.org',
      password: expect.stringMatching(/^\{BLF-CRYPT\}\$2b\$12\$[./A-Za-z0-9]{53}$/),
      quota_bytes: 250n * 1024n * 1024n,
      // Named by ids, which are never reused, not by address.
      maildir: `${domainA.id}/${hana.id}/`,
      can_login: true,
      can_send: true,
      can_forward: false,
      can_webmail: true,
      can_imap: true,
      can_smtp: true,
      can_receive: true,
    });
    // Dovecot strips the scheme prefix and checks the rest as bcrypt.
    const hash = row.password.replace('{BLF-CRYPT}', '');
    expect(await bcryptVerify('hana-password-123', hash)).toBe(true);
    expect(await bcryptVerify('wrong-password-123', hash)).toBe(false);

    const second = await mailbox('omar.k@example.org');
    expect(second.quota_bytes).toBe(0n);
    expect(second.maildir).toBe(`${domainA.id}/${omar.id}/`);
  });

  it('follow a password change', async () => {
    await owner.post(`/mailboxes/${hana.id}/password`, { password: 'hana-second-password-9' });
    const hash = (await mailbox('hana@example.org')).password.replace('{BLF-CRYPT}', '');
    expect(await bcryptVerify('hana-second-password-9', hash)).toBe(true);
    expect(await bcryptVerify('hana-password-123', hash)).toBe(false);
  });

  it('let a mailbox on an unverified domain neither sign in nor send, and keep the domain out of mail_domains', async () => {
    await owner.post('/mailboxes', { domainId: pending.id, localPart: 'early', password: 'early-password-123' });
    // Nobody has shown they own the name yet, so nothing on it is usable.
    expect(await mailbox('early@pending.example.org')).toMatchObject({ can_login: false, can_send: false });
    expect(await domains()).not.toContain('pending.example.org');
    expect(await senders()).not.toContain('early@pending.example.org as early@pending.example.org');
  });

  it('list each mailbox as allowed to send as itself', async () => {
    expect(await senders()).toEqual(['hana@example.org as hana@example.org', 'omar.k@example.org as omar.k@example.org']);
  });

  it('expand aliases to one row per destination and grant send-as only to local mailboxes of the same organisation', async () => {
    expect((await owner.post('/aliases', { domainId: domainA.id, source: 'sales', destinations: ['hana@example.org', 'omar.k@example.org'] })).status).toBe(201);
    // An outside destination delivers only while the organisation allows
    // forwarding to other servers; the alias keeps it either way.
    await t.db.alias.update({ where: { source: 'sales@example.org' }, data: { destinations: ['hana@example.org', 'omar.k@example.org', 'outside@example.net'] } });
    expect(await aliases()).toEqual([
      'sales@example.org -> hana@example.org',
      'sales@example.org -> omar.k@example.org',
    ]);
    expect((await owner.patch(`/organizations/${orgA}/mail-settings`, { allowExternalForwarding: true })).status).toBe(200);
    expect(await aliases()).toEqual([
      'sales@example.org -> hana@example.org',
      'sales@example.org -> omar.k@example.org',
      'sales@example.org -> outside@example.net',
    ]);
    expect(await mailbox('hana@example.org')).toMatchObject({ can_forward: true });
    expect((await owner.patch(`/organizations/${orgA}/mail-settings`, { allowExternalForwarding: false })).status).toBe(200);
    expect(await aliases()).not.toContain('sales@example.org -> outside@example.net');
    expect(await mailbox('hana@example.org')).toMatchObject({ can_forward: false });
    await t.db.alias.update({ where: { source: 'sales@example.org' }, data: { destinations: ['hana@example.org', 'omar.k@example.org'] } });
    expect(await senders()).toEqual([
      'hana@example.org as hana@example.org',
      'omar.k@example.org as omar.k@example.org',
      'sales@example.org as hana@example.org',
      'sales@example.org as omar.k@example.org',
    ]);
  });

  it('never let an alias in one organisation grant send-as to a mailbox in another', async () => {
    await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'zoe', password: 'zoe-password-12345' });
    // Organisation A forwards to a mailbox in organisation B. That is
    // forwarding outside the organisation, so it needs A's switch; B's
    // mailbox must still never send as A's address.
    expect((await owner.post('/aliases', { domainId: domainA.id, source: 'partner', destinations: ['zoe@example.com'] })).status).toBe(422);
    expect((await owner.patch(`/organizations/${orgA}/mail-settings`, { allowExternalForwarding: true })).status).toBe(200);
    expect((await owner.post('/aliases', { domainId: domainA.id, source: 'partner', destinations: ['zoe@example.com'] })).status).toBe(201);
    expect(await aliases()).toContain('partner@example.org -> zoe@example.com');
    const rows = await senders();
    expect(rows).toContain('zoe@example.com as zoe@example.com');
    expect(rows).not.toContain('partner@example.org as zoe@example.com');
  });

  it('block sending only when can_send is switched off', async () => {
    await owner.patch(`/mailboxes/${hana.id}`, { canSend: false });
    expect(await mailbox('hana@example.org')).toMatchObject({ can_login: true, can_send: false });
    const rows = await senders();
    expect(rows).not.toContain('hana@example.org as hana@example.org');
    expect(rows).not.toContain('sales@example.org as hana@example.org');
    expect(rows).toContain('sales@example.org as omar.k@example.org');
    // Mail to her is still delivered.
    expect(await aliases()).toContain('sales@example.org -> hana@example.org');
    await owner.patch(`/mailboxes/${hana.id}`, { canSend: true });
    expect(await mailbox('hana@example.org')).toMatchObject({ can_login: true, can_send: true });
  });

  it('block sign-in and sending when can_login is switched off', async () => {
    await owner.patch(`/mailboxes/${omar.id}`, { canLogin: false });
    expect(await mailbox('omar.k@example.org')).toMatchObject({ can_login: false, can_send: false });
    expect(await senders()).not.toContain('omar.k@example.org as omar.k@example.org');
    // The row stays, so Dovecot can tell "disabled" from "no such user".
    expect((await mailboxes()).map((m) => m.email)).toContain('omar.k@example.org');
    await owner.patch(`/mailboxes/${omar.id}`, { canLogin: true });
    expect(await mailbox('omar.k@example.org')).toMatchObject({ can_login: true, can_send: true });
  });

  it('take a suspended domain out of every view, and put it back when restored', async () => {
    await owner.patch(`/domains/${domainA.id}`, { suspended: true });
    expect(await domains()).toEqual(['example.com']);
    expect(await mailbox('hana@example.org')).toMatchObject({ can_login: false, can_send: false });
    expect(await mailbox('omar.k@example.org')).toMatchObject({ can_login: false, can_send: false });
    expect(await aliases()).toEqual([]);
    expect(await senders()).toEqual(['zoe@example.com as zoe@example.com']);
    // The other organisation is not affected.
    expect(await mailbox('zoe@example.com')).toMatchObject({ can_login: true, can_send: true });

    await owner.patch(`/domains/${domainA.id}`, { suspended: false });
    expect(await domains()).toEqual(['example.com', 'example.org']);
    expect(await mailbox('hana@example.org')).toMatchObject({ can_login: true, can_send: true });
    expect(await aliases()).toHaveLength(3);
  });

  it('do the same for a suspended organisation, across all of its domains', async () => {
    await owner.patch(`/organizations/${orgA}`, { suspended: true });
    expect(await domains()).toEqual(['example.com']);
    for (const email of ['hana@example.org', 'omar.k@example.org', 'early@pending.example.org']) {
      expect(await mailbox(email), email).toMatchObject({ can_login: false, can_send: false });
    }
    expect(await aliases()).toEqual([]);
    expect(await senders()).toEqual(['zoe@example.com as zoe@example.com']);

    await owner.patch(`/organizations/${orgA}`, { suspended: false });
    expect(await domains()).toEqual(['example.com', 'example.org']);
    expect(await mailbox('hana@example.org')).toMatchObject({ can_login: true, can_send: true });
  });

  it('list a catch-all only while the domain allows it, with identity rows so real mailboxes still get their mail', async () => {
    await owner.patch(`/domains/${domainA.id}`, { catchAllEnabled: true });
    expect((await owner.post('/aliases', { domainId: domainA.id, source: '*', destinations: ['hana@example.org'] })).status).toBe(201);
    const rows = await aliases();
    expect(rows).toContain('@example.org -> hana@example.org');
    expect(rows).toContain('hana@example.org -> hana@example.org');
    expect(rows).toContain('omar.k@example.org -> omar.k@example.org');
    // A catch-all never lets anyone send as any address.
    expect((await senders()).filter((s) => s.startsWith('@'))).toEqual([]);

    // A catch-all only ever delivers to mailboxes of its own organisation, even
    // if a row written outside the API (or by an earlier version) says otherwise.
    await t.db.alias.update({ where: { source: '@example.org' }, data: { destinations: ['hana@example.org', 'zoe@example.com', 'outside@example.net', 'sales@example.org'] } });
    const guarded = (await aliases()).filter((r) => r.startsWith('@'));
    expect(guarded).toEqual(['@example.org -> hana@example.org']);
    await t.db.alias.update({ where: { source: '@example.org' }, data: { destinations: ['zoe@example.com'] } });
    expect((await aliases()).filter((r) => r.startsWith('@'))).toEqual([]);
    // Mail for the real mailboxes still arrives.
    expect(await aliases()).toContain('hana@example.org -> hana@example.org');
    await t.db.alias.update({ where: { source: '@example.org' }, data: { destinations: ['hana@example.org'] } });

    await owner.patch(`/domains/${domainA.id}`, { catchAllEnabled: false });
    const after = await aliases();
    expect(after).not.toContain('@example.org -> hana@example.org');
    expect(after).not.toContain('hana@example.org -> hana@example.org');
    expect(after).toContain('sales@example.org -> hana@example.org');
  });

  it('drop a deleted mailbox, alias and domain', async () => {
    const sales = (await owner.get('/aliases?q=sales')).body.items[0];
    await owner.delete(`/aliases/${sales.id}`);
    expect((await aliases()).filter((a) => a.startsWith('sales@'))).toEqual([]);
    expect((await senders()).filter((s) => s.startsWith('sales@'))).toEqual([]);

    await owner.delete(`/mailboxes/${omar.id}`);
    expect((await mailboxes()).map((m) => m.email)).not.toContain('omar.k@example.org');
    expect(await senders()).not.toContain('omar.k@example.org as omar.k@example.org');

    await owner.delete(`/domains/${domainA.id}?force=true`);
    expect(await domains()).toEqual(['example.com']);
    expect((await mailboxes()).map((m) => m.email).sort()).toEqual(['early@pending.example.org', 'zoe@example.com']);
    expect(await aliases()).toEqual([]);
  });

  it('give a mailbox re-created on a deleted and re-added domain a new, empty folder, even in another organisation', async () => {
    const before = await mailbox('zoe@example.com');
    expect(before.maildir).toMatch(new RegExp(`^${domainB.id}/[0-9a-f-]{36}/$`));
    await owner.delete(`/domains/${domainB.id}?force=true`);
    // Someone else adds the same name and the same address. Even once
    // verified, it must not open the mail the old mailbox left on disk.
    const again = await addPendingDomain(t, owner, { organizationId: orgA, name: 'example.com' });
    await owner.post('/mailboxes', { domainId: again.id, localPart: 'zoe', password: 'new-zoe-password-1' });
    expect(await mailbox('zoe@example.com')).toMatchObject({ can_login: false });
    await verifyDomain(t, owner, again);
    const after = await mailbox('zoe@example.com');
    expect(after.can_login).toBe(true);
    expect(after.maildir).not.toBe(before.maildir);
    expect(after.maildir.startsWith(`${domainB.id}/`)).toBe(false);
    expect(after.maildir.startsWith(`${again.id}/`)).toBe(true);
  });

  it('keep the folder of a mailbox made before folders were named by id', async () => {
    const zoe = await t.db.mailbox.findUniqueOrThrow({ where: { address: 'zoe@example.com' } });
    await t.db.mailbox.update({ where: { id: zoe.id }, data: { legacyMaildir: 'example.com/zoe/' } });
    expect((await mailbox('zoe@example.com')).maildir).toBe('example.com/zoe/');
    const deleted = await owner.delete(`/mailboxes/${zoe.id}`);
    expect(deleted.body.maildir).toBe('example.com/zoe/');
    // Created again, the address gets a fresh folder.
    await owner.post('/mailboxes', { domainId: zoe.domainId, localPart: 'zoe', password: 'newer-zoe-password-1' });
    const fresh = await t.db.mailbox.findUniqueOrThrow({ where: { address: 'zoe@example.com' } });
    expect(fresh.legacyMaildir).toBeNull();
    expect((await mailbox('zoe@example.com')).maildir).toBe(`${zoe.domainId}/${fresh.id}/`);
  });

  it('refuse mixed-case or empty data even if something bypassed the API', async () => {
    await expect(t.db.$executeRawUnsafe(`UPDATE domains SET name = 'Example.COM' WHERE name = 'example.com'`)).rejects.toThrow(/domains_name_lowercase/);
    await expect(t.db.$executeRawUnsafe(`UPDATE mailboxes SET address = 'Zoe@example.com' WHERE address = 'zoe@example.com'`)).rejects.toThrow(/mailboxes_address_lowercase/);
    await expect(t.db.$executeRawUnsafe(`UPDATE mailboxes SET quota_mb = -1`)).rejects.toThrow(/mailboxes_quota_not_negative/);
  });
});

/**
 * Upgrading a server that already has mailboxes: their mail is in
 * <domain>/<local part>/, and it must stay reachable after the migration
 * that names new folders by id.
 */
describe('the migration to folders named by id', () => {
  const run = promisify(execFile);
  const migrations = path.resolve(__dirname, '../../prisma/migrations');

  it('keeps existing mailboxes in their old folder and gives new ones an id folder', async () => {
    const services = inject('services');
    const psql = path.join(services.pgBin, 'psql');
    const base = ['-h', '127.0.0.1', '-p', String(services.pgPort), '-v', 'ON_ERROR_STOP=1', '-qAt'];
    const db = `rexo_up_${randomBytes(6).toString('hex')}`;
    await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `CREATE DATABASE ${db} OWNER rexo_app`]);
    const sql = async (text: string, user = 'rexo_app'): Promise<string> =>
      (await run(psql, [...base, '-U', user, '-d', db, '-c', text])).stdout.trim();
    const apply = (name: string): Promise<unknown> =>
      run(psql, [...base, '-U', 'rexo_app', '-d', db, '-f', path.join(migrations, name, 'migration.sql')]);
    try {
      const names = (await readdir(migrations)).filter((n) => /^\d+_/.test(n)).sort();
      const target = names.indexOf('20261211000400_maildir_by_id');
      expect(target).toBeGreaterThan(0);
      for (const name of names.slice(0, target)) await apply(name);

      await sql(`
        INSERT INTO organizations (id, name, slug) VALUES ('11111111-1111-4111-8111-111111111111', 'Old', 'old');
        INSERT INTO domains (id, organization_id, name, verification_token, verified_at)
          VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'old.example', 't', now());
        INSERT INTO mailboxes (id, domain_id, local_part, address, password_hash)
          VALUES ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'ann', 'ann@old.example', 'x');`);
      expect(await sql(`SELECT maildir FROM mail_mailboxes`, 'rexo_mail')).toBe('old.example/ann/');

      for (const name of names.slice(target)) await apply(name);
      expect(await sql(`SELECT maildir || ' ' || can_login FROM mail_mailboxes`, 'rexo_mail')).toBe('old.example/ann/ true');

      await sql(`
        INSERT INTO mailboxes (id, domain_id, local_part, address, password_hash)
          VALUES ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', 'ben', 'ben@old.example', 'x');`);
      expect(await sql(`SELECT maildir FROM mail_mailboxes WHERE email = 'ben@old.example'`, 'rexo_mail')).toBe(
        '22222222-2222-4222-8222-222222222222/44444444-4444-4444-8444-444444444444/',
      );
      // The mail role still reads the views, and only the views.
      expect(await sql(`SELECT count(*) FROM mail_domains`, 'rexo_mail')).toBe('1');
      await expect(sql(`SELECT legacy_maildir FROM mailboxes`, 'rexo_mail')).rejects.toThrow(/permission denied/);
    } finally {
      await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`]);
    }
  });
});
