import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const DEPLOYMENT = path.resolve(__dirname, '../../../../deployment');

/** The sql_query of a named passdb block in a Dovecot config file, with its line continuations joined. */
async function passdbQuery(file: string, name: string): Promise<string> {
  const text = await readFile(path.join(DEPLOYMENT, file), 'utf8');
  const block = new RegExp(`^passdb ${name} \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(text)?.[1];
  if (!block) throw new Error(`passdb ${name} is missing from ${file}`);
  const joined = block.replace(/\\\n\s*/g, '');
  const query = /^\s*(?:sql_)?query = (.+)$/m.exec(joined)?.[1];
  if (!query) throw new Error(`passdb ${name} has no query`);
  return query.trim();
}

/** A write_map query from the Postfix entrypoint. */
async function postfixQuery(name: string): Promise<string> {
  const script = await readFile(path.join(DEPLOYMENT, 'postfix/entrypoint.sh'), 'utf8');
  const query = new RegExp(`write_map ${name} "(.+)"$`, 'm').exec(script)?.[1];
  if (!query) throw new Error(`the ${name} query is missing from entrypoint.sh`);
  return query;
}

/**
 * The mailbox access controls: the API's switches, and the exact SQL that
 * Dovecot's access_controls passdb and Postfix's receive-refused and aliases
 * maps run, read from deployment/ and run as rexo_mail the way the mail
 * services run them.
 */
describe('mailbox access controls', () => {
  let t: TestApp;
  let owner: Client;
  let org: string;
  let hana: { id: string };
  let omar: { id: string };
  let printer: { id: string };

  /** True when Dovecot's deny passdb refuses this sign-in (a row comes back). */
  const denied = async (user: string, protocol: string, localPort: number): Promise<boolean> => {
    const template = await passdbQuery('dovecot/dovecot.conf', 'access_controls');
    // Dovecot escapes the values for SQL; these need none.
    const query = template.replaceAll('%{user}', user).replaceAll('%{protocol}', protocol).replaceAll('%{local_port}', String(localPort));
    const rows = await t.mailDb.$queryRawUnsafe<Array<{ password: string | null; nopassword: string }>>(query);
    if (rows.length > 1) throw new Error('A passdb query must never return more than one row.');
    if (rows[0]) expect(rows[0]).toEqual({ password: null, nopassword: 'Y' });
    return rows.length === 1;
  };
  /** Every path a person can sign in by, and whether it is let through. */
  const paths = async (user: string) => ({
    webmailImap: !(await denied(user, 'imap', 143)),
    webmailSieve: !(await denied(user, 'sieve', 4191)),
    webmailSmtp: !(await denied(user, 'webmail', 0)),
    appImap: !(await denied(user, 'imap', 993)),
    appSieve: !(await denied(user, 'sieve', 4190)),
    appSmtp: !(await denied(user, 'smtp', 0)),
    calendars: !(await denied(user, 'radicale', 0)),
  });
  /** What Postfix answers for RCPT TO this address, or null for "carry on". */
  const rcpt = async (address: string): Promise<string | null> => {
    const query = (await postfixQuery('receive-refused')).replaceAll('%s', address);
    const rows = await t.mailDb.$queryRawUnsafe<Array<Record<string, string>>>(query);
    if (rows.length > 1) throw new Error('The receive map must return at most one row.');
    return rows[0] ? Object.values(rows[0])[0]! : null;
  };
  /** Where Postfix sends mail for this address after alias expansion. */
  const expand = async (address: string): Promise<string[]> => {
    const query = (await postfixQuery('aliases')).replaceAll('%s', address);
    return (await t.mailDb.$queryRawUnsafe<Array<{ destination: string }>>(query)).map((r) => r.destination).sort();
  };

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    hana = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', password: 'hana-password-123' })).body;
    omar = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'omar', password: 'omar-password-123' })).body;
    printer = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'printer', password: 'printer-password-123' })).body;
    expect((await owner.post('/aliases', { domainId: domain.id, source: 'sales', destinations: ['hana@example.org', 'omar@example.org'] })).status).toBe(201);
    expect((await owner.post('/aliases', { domainId: domain.id, source: 'desk', destinations: ['hana@example.org'] })).status).toBe(201);
  });
  afterAll(async () => {
    await t.close();
  });

  it('start with everything on, and show the switches on the mailbox', async () => {
    const res = await owner.get(`/mailboxes/${hana.id}`);
    expect(res.body).toMatchObject({ canLogin: true, canSend: true, loginWebmail: true, loginImap: true, loginSmtp: true, canReceive: true });
    expect(await paths('hana@example.org')).toEqual({
      webmailImap: true,
      webmailSieve: true,
      webmailSmtp: true,
      appImap: true,
      appSieve: true,
      appSmtp: true,
      calendars: true,
    });
    expect(await rcpt('hana@example.org')).toBeNull();
  });

  it('let each sign-in switch close only its own path', async () => {
    expect((await owner.patch(`/mailboxes/${hana.id}`, { loginWebmail: false })).body).toMatchObject({ canLogin: true, loginWebmail: false });
    expect(await paths('hana@example.org')).toEqual({
      webmailImap: false,
      webmailSieve: false,
      webmailSmtp: false,
      appImap: true,
      appSieve: true,
      appSmtp: true,
      calendars: true,
    });
    await owner.patch(`/mailboxes/${hana.id}`, { loginWebmail: true, loginImap: false });
    expect(await paths('hana@example.org')).toEqual({
      webmailImap: true,
      webmailSieve: true,
      webmailSmtp: true,
      appImap: false,
      appSieve: false,
      appSmtp: true,
      calendars: true,
    });
    await owner.patch(`/mailboxes/${hana.id}`, { loginImap: true, loginSmtp: false });
    expect(await paths('hana@example.org')).toEqual({
      webmailImap: true,
      webmailSieve: true,
      webmailSmtp: true,
      appImap: true,
      appSieve: true,
      appSmtp: false,
      calendars: true,
    });
    await owner.patch(`/mailboxes/${hana.id}`, { loginSmtp: true });
  });

  it('give an SMTP-only device nothing but sending from apps', async () => {
    const res = await owner.patch(`/mailboxes/${printer.id}`, { loginWebmail: false, loginImap: false, loginSmtp: true, canReceive: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ canLogin: true, loginWebmail: false, loginImap: false, loginSmtp: true, canReceive: false, canSend: true });
    expect(await paths('printer@example.org')).toEqual({
      webmailImap: false,
      webmailSieve: false,
      webmailSmtp: false,
      appImap: false,
      appSieve: false,
      appSmtp: true,
      calendars: false,
    });
    // It may still send as itself.
    const senders = await t.mailDb.$queryRaw<Array<{ login: string }>>`SELECT login FROM mail_sender_logins WHERE sender = 'printer@example.org'`;
    expect(senders.map((s) => s.login)).toEqual(['printer@example.org']);
    // And webmail's internal routes refuse it, like webmail's sign-in.
    const internal = await t.client().get('/internal/mail-rules', { headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': 'printer@example.org' } });
    expect(internal.status).toBe(403);
  });

  it('refuse mail for a mailbox that is not receiving, with a permanent 5.2.1 reply', async () => {
    expect(await rcpt('printer@example.org')).toBe('550 5.2.1 Mailbox is not accepting mail');
    // Postfix looks up the full address first, then the domain, then "user@"; only the first can match.
    expect(await rcpt('example.org')).toBeNull();
    expect(await rcpt('printer@')).toBeNull();
    expect(await rcpt('nobody@example.org')).toBeNull();
  });

  it('refuse an alias only when every destination refuses, and leave the refusing ones out otherwise', async () => {
    await owner.patch(`/mailboxes/${hana.id}`, { canReceive: false });
    expect(await rcpt('hana@example.org')).toBe('550 5.2.1 Mailbox is not accepting mail');
    // desk@ goes to hana only: refused like hana.
    expect(await rcpt('desk@example.org')).toBe('550 5.2.1 Mailbox is not accepting mail');
    // sales@ still reaches omar, and hana is left out.
    expect(await rcpt('sales@example.org')).toBeNull();
    expect(await expand('sales@example.org')).toEqual(['omar@example.org']);
    await owner.patch(`/mailboxes/${omar.id}`, { canReceive: false });
    expect(await rcpt('sales@example.org')).toBe('550 5.2.1 Mailbox is not accepting mail');
    await owner.patch(`/mailboxes/${omar.id}`, { canReceive: true });
    await owner.patch(`/mailboxes/${hana.id}`, { canReceive: true });
    expect(await rcpt('desk@example.org')).toBeNull();
    expect(await expand('sales@example.org')).toEqual(['hana@example.org', 'omar@example.org']);
  });

  it('keep the identity rows next to a catch-all, so a refusing mailbox is never swallowed by it', async () => {
    const domain = (await owner.get('/domains')).body.items.find((d: { name: string }) => d.name === 'example.org');
    await owner.patch(`/domains/${domain.id}`, { catchAllEnabled: true });
    expect((await owner.post('/aliases', { domainId: domain.id, source: '*', destinations: ['omar@example.org'] })).status).toBe(201);
    await owner.patch(`/mailboxes/${hana.id}`, { canReceive: false });
    expect(await expand('hana@example.org')).toEqual(['hana@example.org']);
    expect(await expand('@example.org')).toEqual(['omar@example.org']);
    // A catch-all whose only destination refuses expands to nothing: Postfix refuses the address as unknown.
    await owner.patch(`/mailboxes/${omar.id}`, { canReceive: false });
    expect(await expand('@example.org')).toEqual([]);
    expect(await rcpt('anything@example.org')).toBeNull();
    await owner.patch(`/mailboxes/${omar.id}`, { canReceive: true });
    await owner.patch(`/mailboxes/${hana.id}`, { canReceive: true });
    await owner.patch(`/domains/${domain.id}`, { catchAllEnabled: false });
  });

  it('keep canLogin working: false turns every sign-in off, true turns all of them back on', async () => {
    await owner.patch(`/mailboxes/${omar.id}`, { loginImap: false });
    const off = await owner.patch(`/mailboxes/${omar.id}`, { canLogin: false });
    expect(off.body).toMatchObject({ canLogin: false, loginWebmail: false, loginImap: false, loginSmtp: false });
    expect(Object.values(await paths('omar@example.org')).every((v) => v === false)).toBe(true);
    const on = await owner.patch(`/mailboxes/${omar.id}`, { canLogin: true });
    expect(on.body).toMatchObject({ canLogin: true, loginWebmail: true, loginImap: true, loginSmtp: true });
    // Turning the last switch off is the same as canLogin false.
    const none = await owner.patch(`/mailboxes/${omar.id}`, { loginWebmail: false, loginImap: false, loginSmtp: false });
    expect(none.body.canLogin).toBe(false);
    const row = await t.mailDb.$queryRaw<Array<{ can_login: boolean; can_send: boolean }>>`SELECT can_login, can_send FROM mail_mailboxes WHERE email = 'omar@example.org'`;
    expect(row[0]).toEqual({ can_login: false, can_send: false });
    await owner.patch(`/mailboxes/${omar.id}`, { canLogin: true });
  });

  it('treat a row an older version wrote with can_login = false as no sign-in at all', async () => {
    await t.db.mailbox.update({ where: { id: omar.id }, data: { canLogin: false } });
    expect((await owner.get(`/mailboxes/${omar.id}`)).body).toMatchObject({ canLogin: false, loginWebmail: false, loginImap: false, loginSmtp: false });
    expect(Object.values(await paths('omar@example.org')).every((v) => v === false)).toBe(true);
    // Switching one path on opens only that one.
    const res = await owner.patch(`/mailboxes/${omar.id}`, { loginImap: true });
    expect(res.body).toMatchObject({ canLogin: true, loginWebmail: false, loginImap: true, loginSmtp: false });
    expect(await paths('omar@example.org')).toMatchObject({ webmailImap: false, appImap: true, appSmtp: false });
    await owner.patch(`/mailboxes/${omar.id}`, { canLogin: true });
  });

  it('refuse canLogin together with the separate switches, and anything but booleans', async () => {
    const both = await owner.patch(`/mailboxes/${omar.id}`, { canLogin: false, loginImap: true });
    expect(both.status).toBe(400);
    expect(both.body.error.fields.canLogin).toMatch(/either canLogin or the separate sign-in switches/);
    expect((await owner.patch(`/mailboxes/${omar.id}`, { canReceive: 'no' })).status).toBe(400);
    expect((await owner.patch(`/mailboxes/${omar.id}`, { loginSmtp: 1 })).status).toBe(400);
    // Nothing was changed by the refused requests.
    expect((await owner.get(`/mailboxes/${omar.id}`)).body).toMatchObject({ canLogin: true, loginImap: true, canReceive: true });
  });

  it('write one audit entry for each switch that changes, and none for one that stays', async () => {
    await t.db.auditEvent.deleteMany({ where: { action: 'mailbox.access_update' } });
    await owner.patch(`/mailboxes/${omar.id}`, { loginWebmail: false, loginImap: false, loginSmtp: true, canReceive: false });
    const rows = await t.db.auditEvent.findMany({ where: { action: 'mailbox.access_update', targetId: omar.id } });
    const details = rows.map((r) => r.details as { setting: string }).sort((a, b) => a.setting.localeCompare(b.setting));
    expect(details).toEqual([
      { setting: 'canReceive', from: true, to: false },
      { setting: 'loginImap', from: true, to: false },
      { setting: 'loginWebmail', from: true, to: false },
    ]);
    expect(rows.every((r) => r.target === 'omar@example.org')).toBe(true);
    const update = await t.db.auditEvent.findFirst({ where: { action: 'mailbox.update', targetId: omar.id }, orderBy: { at: 'desc' } });
    expect((update?.details as { changed: string[] }).changed).toEqual(['loginWebmail', 'loginImap', 'canReceive']);
  });

  it('add the new columns to mail_mailboxes and grant rexo_mail the receive view only', async () => {
    const columns = await t.db.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'mail_mailboxes' ORDER BY ordinal_position`;
    expect(columns.map((c) => c.column_name)).toEqual([
      'email',
      'password',
      'quota_bytes',
      'maildir',
      'can_login',
      'can_send',
      'can_forward',
      'can_webmail',
      'can_imap',
      'can_smtp',
      'can_receive',
    ]);
    await expect(t.mailDb.$queryRawUnsafe('SELECT address FROM mail_receive_refused')).resolves.toBeDefined();
    await expect(t.mailDb.$queryRawUnsafe('SELECT login_imap FROM mailboxes')).rejects.toThrow(/permission denied/);
  });
});

/** Upgrading a server whose mailboxes already have the old single switch. */
describe('the access controls migration', () => {
  const run = promisify(execFile);
  const migrations = path.resolve(__dirname, '../../prisma/migrations');

  it('turns every sign-in off for a mailbox that could not sign in, and leaves the others fully on', async () => {
    const services = inject('services');
    const psql = path.join(services.pgBin, 'psql');
    const base = ['-h', '127.0.0.1', '-p', String(services.pgPort), '-v', 'ON_ERROR_STOP=1', '-qAt'];
    const db = `rexo_acc_${randomBytes(6).toString('hex')}`;
    await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `CREATE DATABASE ${db} OWNER rexo_app`]);
    const sql = async (text: string, user = 'rexo_app'): Promise<string> => (await run(psql, [...base, '-U', user, '-d', db, '-c', text])).stdout.trim();
    const apply = (name: string): Promise<unknown> =>
      run(psql, [...base, '-U', 'rexo_app', '-d', db, '-f', path.join(migrations, name, 'migration.sql')]);
    try {
      const names = (await readdir(migrations)).filter((n) => /^\d+_/.test(n)).sort();
      const target = names.indexOf('20261219100100_mailbox_access');
      expect(target).toBeGreaterThan(0);
      for (const name of names.slice(0, target)) await apply(name);
      await sql(`
        INSERT INTO organizations (id, name, slug) VALUES ('11111111-1111-4111-8111-111111111111', 'Old', 'old');
        INSERT INTO domains (id, organization_id, name, verification_token, verified_at)
          VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'old.example', 't', now());
        INSERT INTO mailboxes (id, domain_id, local_part, address, password_hash, can_login) VALUES
          ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'ann', 'ann@old.example', 'x', true),
          ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', 'ben', 'ben@old.example', 'x', false);`);
      for (const name of names.slice(target)) await apply(name);
      expect(await sql(`SELECT address || ' ' || login_webmail || ' ' || login_imap || ' ' || login_smtp || ' ' || can_receive FROM mailboxes ORDER BY address`)).toBe(
        'ann@old.example true true true true\nben@old.example false false false true',
      );
      expect(
        await sql(`SELECT email || ' ' || can_login || ' ' || can_webmail || ' ' || can_imap || ' ' || can_smtp || ' ' || can_receive FROM mail_mailboxes ORDER BY email`, 'rexo_mail'),
      ).toBe('ann@old.example true true true true true\nben@old.example false false false false true');
    } finally {
      await run(psql, [...base, '-U', 'postgres', '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`]);
    }
  });
});
