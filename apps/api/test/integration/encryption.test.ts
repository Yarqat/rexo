import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMigrationAgent, MIGRATION_AGENT_TOKEN, until } from './fake-agents';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';
const DOVECOT = path.resolve(__dirname, '../../../../deployment/dovecot');
const RECOVERY_FORMAT = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/;

/** A `key = value \` setting from a Dovecot configuration block, with its continuation lines joined. */
function setting(file: string, block: string, key: string): string {
  const text = readFileSync(path.join(DOVECOT, file), 'utf8');
  const start = text.indexOf(`${block} {`);
  if (start < 0) throw new Error(`${block} is not in ${file}`);
  const lines = text.slice(start).split('\n');
  const first = lines.findIndex((l) => l.trim().startsWith(`${key} =`));
  if (first < 0) throw new Error(`${key} is not in ${block} in ${file}`);
  let value = lines[first]!.trim().slice(`${key} =`.length).trim();
  let i = first;
  while (value.endsWith('\\')) {
    value = `${value.slice(0, -1).trim()} ${lines[++i]!.trim()}`;
  }
  return value;
}

const sqlString = (s: string) => s.replace(/'/g, "''");
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * Expands the variables the way Dovecot 2.4 does for these queries: values
 * are SQL-escaped, `%{password | sha256}` is the hex SHA-256 of the password,
 * `%{password | substr(0, 4)}` its first four characters.
 */
function expand(query: string, vars: { user: string; password?: string; protocol?: string }): string {
  const password = vars.password ?? '';
  const out = query
    .replaceAll('%{user}', sqlString(vars.user))
    .replaceAll('%{protocol}', sqlString(vars.protocol ?? 'imap'))
    .replaceAll('%{password | sha256}', sha256(password))
    .replaceAll('%{password | substr(0, 4)}', sqlString(password.slice(0, 4)));
  if (out.includes('%{')) throw new Error(`A variable was not expanded: ${out}`);
  return out;
}

const PASSDB = setting('dovecot.conf', 'passdb sql', 'query');
const USERDB = setting('dovecot.conf', 'userdb sql', 'query');
const APP_PASSDB = setting('conf.d/40-identity.conf', 'passdb app_passwords', 'sql_query');

describe('encrypted storage', () => {
  let t: TestApp;
  let agent: FakeMigrationAgent;
  let owner: Client;
  let orgA: string;
  let domainA: { id: string; name: string; verificationToken: string };
  let hana: { id: string };
  let ivan: { id: string };

  const internal = (mailbox: string) => ({ headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });
  const webmail = () => t.client();

  /** Dovecot's passdb lookup for the mailbox password, run as rexo_mail exactly as written in dovecot.conf. */
  const passdb = async (user: string, password: string, protocol = 'imap') => {
    const rows = await t.mailDb.$queryRawUnsafe<Array<Record<string, unknown>>>(expand(PASSDB, { user, password, protocol }));
    expect(rows.length).toBeLessThanOrEqual(1);
    return rows[0] ?? null;
  };
  const appPassdb = async (user: string, password: string, protocol = 'imap') => {
    const rows = await t.mailDb.$queryRawUnsafe<Array<Record<string, unknown>>>(expand(APP_PASSDB, { user, password, protocol }));
    expect(rows.length).toBeLessThanOrEqual(1);
    return rows[0] ?? null;
  };
  const userdb = async (user: string) => {
    const rows = await t.mailDb.$queryRawUnsafe<Array<Record<string, unknown>>>(expand(USERDB, { user }));
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  /** The fields Dovecot would set: NULL columns are skipped. */
  const fields = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));

  beforeAll(async () => {
    agent = new FakeMigrationAgent();
    await agent.start();
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN, REXO_MIGRATION_AGENT_URL: agent.url, REXO_MIGRATION_AGENT_TOKEN: MIGRATION_AGENT_TOKEN });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    hana = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'hana', password: PASSWORD })).body;
    ivan = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'ivan', password: PASSWORD })).body;
  });
  afterAll(async () => {
    await t.close();
    await agent.stop();
  });

  it('is off by default, and Dovecot gets exactly the fields it got before', async () => {
    const org = await owner.get(`/organizations/${orgA}/encryption`);
    expect(org.status).toBe(200);
    expect(org.body).toEqual({ organizationId: orgA, encryptedStorage: false, counts: { mailboxes: 2, on: 0, waiting: 0, locked: 0, off: 2 } });
    const list = await owner.get('/mailboxes');
    expect(list.body.items[0].encryption).toEqual({ state: 'off', choice: 'organization', keys: false, recoveryKeySaved: false });

    expect(fields(await userdb('hana@example.org'))).toEqual({
      home: expect.stringMatching(/^\/var\/vmail\/[0-9a-f-]+\/[0-9a-f-]+\/$/),
      quota_storage_size: expect.any(String),
      sieve_max_redirects: '0',
    });
    expect(fields((await passdb('hana@example.org', PASSWORD))!)).toEqual({ password: expect.stringMatching(/^\{BLF-CRYPT\}/) });
    // The sign-in is left to Dovecot's bcrypt check; nothing else depends on the password.
    expect(fields((await passdb('hana@example.org', 'wrong'))!)).toEqual({ password: expect.stringMatching(/^\{BLF-CRYPT\}/) });
    expect(await t.mailDb.$queryRawUnsafe('SELECT * FROM mail_crypt_users')).toEqual([]);
  });

  it('turns on per organisation; mailboxes wait for their next sign-in', async () => {
    const on = await owner.patch(`/organizations/${orgA}/encryption`, { encryptedStorage: true });
    expect(on.status).toBe(200);
    expect(on.body.counts).toMatchObject({ mailboxes: 2, waiting: 2, on: 0 });
    expect((await owner.get(`/mailboxes/${hana.id}`)).body.encryption).toMatchObject({ state: 'waiting', keys: false });
    // Nothing reaches Dovecot until there are keys: delivery keeps working unencrypted.
    expect(fields(await userdb('hana@example.org'))).not.toHaveProperty('crypt_write_algorithm');
    const audit = await t.db.auditEvent.findMany({ where: { action: 'organization.encrypted_storage_on' } });
    expect(audit).toHaveLength(1);
  });

  let hanaKey = '';
  let hanaRecovery = '';

  it('makes the keys at sign-in and gives Dovecot the key secret only for the right password over IMAP', async () => {
    const res = await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('hana@example.org'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ state: 'on', keys: true, enabled: true, locked: false, recoveryKeySaved: false });
    expect(res.body.recoveryKey).toMatch(RECOVERY_FORMAT);
    hanaRecovery = res.body.recoveryKey;
    hanaKey = agent.cryptKeys.get('hana@example.org') ?? '';
    expect(hanaKey).toMatch(/^[0-9a-f]{64}$/);
    // The agent got the key secret; the API never stores it as is.
    const row = await t.db.mailboxEncryption.findUniqueOrThrow({ where: { mailboxId: hana.id } });
    expect(Buffer.from(row.passwordWrap!).toString('latin1')).not.toContain(hanaKey);
    expect(JSON.stringify(row)).not.toContain(hanaKey);

    expect((await passdb('hana@example.org', PASSWORD))!.userdb_crypt_user_key_password).toBe(hanaKey);
    expect((await passdb('hana@example.org', 'not-the-password'))!.userdb_crypt_user_key_password).toBeNull();
    // SMTP sign-in (Postfix), Radicale and ManageSieve never open mail.
    expect((await passdb('hana@example.org', PASSWORD, 'smtp'))!.userdb_crypt_user_key_password).toBeNull();
    expect((await passdb('hana@example.org', PASSWORD, 'sieve'))!.userdb_crypt_user_key_password).toBeNull();

    expect(fields(await userdb('hana@example.org'))).toMatchObject({
      'mail_plugins/mail_crypt': 'yes',
      crypt_write_algorithm: 'aes-256-gcm-sha256',
      mail_cache_min_mail_count: '1000000000',
      imap_fetch_failure: 'no-after',
    });
    // ivan has not signed in yet: nothing changes for him.
    expect(fields(await userdb('ivan@example.org'))).not.toHaveProperty('mail_plugins/mail_crypt');
    expect((await owner.get(`/organizations/${orgA}/encryption`)).body.counts).toMatchObject({ on: 1, waiting: 1 });
  });

  it('keeps offering the recovery key until the person confirms it, and never shows an old one again', async () => {
    const again = await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('hana@example.org'));
    expect(again.body.recoveryKey).toMatch(RECOVERY_FORMAT);
    expect(again.body.recoveryKey).not.toBe(hanaRecovery);
    hanaRecovery = again.body.recoveryKey;
    const confirmed = await webmail().post('/internal/encryption/recovery-key/confirm', {}, internal('hana@example.org'));
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.recoveryKeySaved).toBe(true);
    const later = await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('hana@example.org'));
    expect(later.body.recoveryKey).toBeUndefined();
    expect((await owner.get(`/mailboxes/${hana.id}`)).body.encryption).toEqual({ state: 'on', choice: 'organization', keys: true, recoveryKeySaved: true });
    expect((await webmail().post('/internal/encryption/sign-in', { password: 'wrong-password-1' }, internal('hana@example.org'))).status).toBe(400);
  });

  it('makes keys straight away for a mailbox created while encryption is on', async () => {
    const res = await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'jun', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.encryption).toMatchObject({ state: 'on', keys: true, recoveryKeySaved: false });
    expect(agent.cryptKeys.has('jun@example.org')).toBe(true);
    // The recovery key is the person's: they get it at their own first sign-in.
    const first = await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('jun@example.org'));
    expect(first.body.recoveryKey).toMatch(RECOVERY_FORMAT);
  });

  it('leaves a new mailbox waiting when the mail server cannot make keys', async () => {
    agent.cryptDown = true;
    const res = await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'kai', password: PASSWORD });
    agent.cryptDown = false;
    expect(res.status).toBe(201);
    expect(res.body.encryption.state).toBe('waiting');
    const signIn = await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('kai@example.org'));
    expect(signIn.body.state).toBe('on');
  });

  it('gives each app password its own wrap, so mail apps can open the mail', async () => {
    const refused = await webmail().post('/internal/identity/app-passwords', { name: 'Phone' }, internal('hana@example.org'));
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('encryption_locked');
    expect(await t.db.mailboxAppPassword.count({ where: { mailboxId: hana.id } })).toBe(0);

    const made = await webmail().post('/internal/identity/app-passwords', { name: 'Phone', credential: PASSWORD }, internal('hana@example.org'));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const appPassword: string = made.body.password;
    expect((await appPassdb('hana@example.org', appPassword))!.userdb_crypt_user_key_password).toBe(hanaKey);
    expect((await appPassdb('hana@example.org', appPassword, 'smtp'))!.userdb_crypt_user_key_password).toBeNull();
    // An app password opens the key for a later one, too (minted webmail sessions use this).
    const second = await webmail().post('/internal/identity/app-passwords', { name: 'Laptop', credential: appPassword }, internal('hana@example.org'));
    expect((await appPassdb('hana@example.org', second.body.password))!.userdb_crypt_user_key_password).toBe(hanaKey);
  });

  it('wraps the key for webmail\'s own credential while app passwords are required', async () => {
    await owner.patch(`/organizations/${orgA}/identity`, { requireAppPasswords: true });
    const minted = await webmail().post('/internal/identity/webmail-credentials', { password: PASSWORD }, internal('hana@example.org'));
    expect(minted.status, JSON.stringify(minted.body)).toBe(201);
    expect((await appPassdb('hana@example.org', minted.body.secret))!.userdb_crypt_user_key_password).toBe(hanaKey);
    // The mailbox password itself is not accepted by Dovecot then (no password column).
    expect((await passdb('hana@example.org', PASSWORD))!.password).toBeNull();
    // Encrypting existing mail works with that credential too.
    const status = await webmail().get('/internal/encryption?counts=1', internal('hana@example.org'));
    expect(status.body).toMatchObject({ state: 'on', unencryptedMessages: 12, existingMail: null });
    agent.nextPolls = 3;
    const start = await webmail().post('/internal/encryption/existing-mail', { credential: minted.body.secret }, internal('hana@example.org'));
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    expect(start.body.existingMail).toMatchObject({ state: 'running' });
    await until(async () => (await webmail().get('/internal/encryption', internal('hana@example.org'))).body.existingMail?.state === 'finished', 'encrypting existing mail');
    expect(agent.bodyFor('POST /crypt/encrypt')).toMatchObject({ user: 'hana@example.org', key: hanaKey, maildir: expect.stringMatching(/\/$/) });
    agent.nextPolls = 1;
    await owner.patch(`/organizations/${orgA}/identity`, { requireAppPasswords: false });
  });

  it('refuses to encrypt existing mail with a wrong password', async () => {
    const res = await webmail().post('/internal/encryption/existing-mail', { credential: 'wrong-password-1' }, internal('hana@example.org'));
    expect(res.status).toBe(400);
    expect(res.body.error.fields.password).toBeTruthy();
  });

  const NEW_PASSWORD = 'a-brand-new-password-7';

  it('wraps the key again when the person changes their password', async () => {
    const wrong = await webmail().post('/internal/account/password', { currentPassword: 'nope-nope-nope', newPassword: NEW_PASSWORD }, internal('hana@example.org'));
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.fields.currentPassword).toBeTruthy();
    const weak = await webmail().post('/internal/account/password', { currentPassword: PASSWORD, newPassword: 'short' }, internal('hana@example.org'));
    expect(weak.body.error.fields.newPassword).toBeTruthy();

    const res = await webmail().post('/internal/account/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, internal('hana@example.org'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await passdb('hana@example.org', NEW_PASSWORD))!.userdb_crypt_user_key_password).toBe(hanaKey);
    expect((await passdb('hana@example.org', PASSWORD))!.userdb_crypt_user_key_password).toBeNull();
    // Older app passwords stopped with the old password, and their wraps are gone.
    expect(await t.mailDb.$queryRawUnsafe(`SELECT * FROM mail_app_passwords WHERE email = 'hana@example.org'`)).toEqual([]);
    expect(await t.db.mailboxAppPassword.count({ where: { mailboxId: hana.id, keyWrap: { not: null } } })).toBe(0);
  });

  const RESET_PASSWORD = 'set-by-the-admin-123';

  it('makes an administrator confirm a reset, which locks the encrypted mail', async () => {
    const plain = await owner.post(`/mailboxes/${hana.id}/password`, { password: RESET_PASSWORD });
    expect(plain.status).toBe(409);
    expect(plain.body.error.code).toBe('encrypted_storage_reset');
    expect(plain.body.error.message).toMatch(/recovery key/);
    const wrongAddress = await owner.post(`/mailboxes/${hana.id}/password`, { password: RESET_PASSWORD, confirmAddress: 'ivan@example.org' });
    expect(wrongAddress.status).toBe(409);
    // Nothing changed.
    expect((await passdb('hana@example.org', NEW_PASSWORD))!.userdb_crypt_user_key_password).toBe(hanaKey);

    const res = await owner.post(`/mailboxes/${hana.id}/password`, { password: RESET_PASSWORD, confirmAddress: 'Hana@Example.org' });
    expect(res.status).toBe(200);
    expect((await owner.get(`/mailboxes/${hana.id}`)).body.encryption).toMatchObject({ state: 'locked', keys: true });
    expect((await passdb('hana@example.org', RESET_PASSWORD))!.userdb_crypt_user_key_password).toBeNull();
    // Delivery still encrypts to the same keys, so the recovery key can open new mail too.
    expect(fields(await userdb('hana@example.org'))).toMatchObject({ crypt_write_algorithm: 'aes-256-gcm-sha256' });
    const audit = await t.db.auditEvent.findFirst({ where: { action: 'mailbox.password_reset', targetId: hana.id } });
    expect(audit?.details).toMatchObject({ encryptedMailLocked: true });

    const signIn = await webmail().post('/internal/encryption/sign-in', { password: RESET_PASSWORD }, internal('hana@example.org'));
    expect(signIn.body).toMatchObject({ state: 'locked', locked: true });
    expect(signIn.body.recoveryKey).toBeUndefined();
    // Nothing that needs the key works while locked.
    expect((await webmail().post('/internal/encryption/recovery-key', { password: RESET_PASSWORD }, internal('hana@example.org'))).status).toBe(409);
    expect((await webmail().post('/internal/encryption/existing-mail', { credential: RESET_PASSWORD }, internal('hana@example.org'))).status).toBe(409);
  });

  it('opens the mail again with the recovery key', async () => {
    const wrongKey = await webmail().post('/internal/encryption/recover', { recoveryKey: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', password: RESET_PASSWORD }, internal('hana@example.org'));
    expect(wrongKey.status).toBe(400);
    expect(wrongKey.body.error.fields.recoveryKey).toBeTruthy();
    const badShape = await webmail().post('/internal/encryption/recover', { recoveryKey: 'not a key', password: RESET_PASSWORD }, internal('hana@example.org'));
    expect(badShape.body.error.fields.recoveryKey).toMatch(/24 letters/);
    const wrongPassword = await webmail().post('/internal/encryption/recover', { recoveryKey: hanaRecovery, password: 'not-the-password' }, internal('hana@example.org'));
    expect(wrongPassword.body.error.fields.password).toBeTruthy();

    // Typed by hand: lower case, spaces, O for 0 and so on are all accepted.
    const typed = hanaRecovery.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
    const res = await webmail().post('/internal/encryption/recover', { recoveryKey: typed, password: RESET_PASSWORD }, internal('hana@example.org'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ state: 'on', locked: false });
    expect((await passdb('hana@example.org', RESET_PASSWORD))!.userdb_crypt_user_key_password).toBe(hanaKey);
  });

  it('starts over with new keys when the recovery key is lost', async () => {
    expect((await owner.post(`/mailboxes/${hana.id}/password`, { password: RESET_PASSWORD, confirmAddress: 'hana@example.org' })).status).toBe(200);
    const unconfirmed = await webmail().post('/internal/encryption/start-over', { password: RESET_PASSWORD, confirm: false }, internal('hana@example.org'));
    expect(unconfirmed.status).toBe(400);
    const res = await webmail().post('/internal/encryption/start-over', { password: RESET_PASSWORD, confirm: true }, internal('hana@example.org'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.recoveryKey).toMatch(RECOVERY_FORMAT);
    const newKey = agent.cryptKeys.get('hana@example.org');
    expect(newKey).not.toBe(hanaKey);
    expect((await passdb('hana@example.org', RESET_PASSWORD))!.userdb_crypt_user_key_password).toBe(newKey);
    expect(await t.db.mailboxEncryption.findUniqueOrThrow({ where: { mailboxId: hana.id } })).toMatchObject({ generation: 1, lockedAt: null });
    // Not locked any more: starting over again is refused.
    expect((await webmail().post('/internal/encryption/start-over', { password: RESET_PASSWORD, confirm: true }, internal('hana@example.org'))).status).toBe(409);
    hanaKey = newKey!;
  });

  it('keeps encrypted mail out of delegation, and gives encrypted members read-only access to shared mailboxes', async () => {
    const refused = await owner.post(`/mailboxes/${hana.id}/delegates`, { address: 'ivan@example.org', read: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('encrypted_storage');

    // A shared mailbox is never encrypted; hana (with keys) may read it but not write to it.
    const support = await owner.post('/shared-mailboxes', { domainId: domainA.id, localPart: 'support' });
    expect(support.status, JSON.stringify(support.body)).toBe(201);
    const member = await owner.post(`/shared-mailboxes/${support.body.id}/members`, { address: 'hana@example.org', read: true, write: true });
    expect(member.status, JSON.stringify(member.body)).toBeLessThan(300);
    const acl = await t.mailDb.$queryRawUnsafe<Array<{ owner: string; grantee: string; rights: string }>>(`SELECT * FROM mail_acl WHERE grantee = 'hana@example.org'`);
    expect(acl).toEqual([{ owner: 'support@example.org', grantee: 'hana@example.org', rights: 'lrws' }]);
    expect(fields(await userdb('support@example.org'))).not.toHaveProperty('crypt_write_algorithm');
  });

  it('refuses to copy mail in from another server or a backup into an encrypted mailbox', async () => {
    const res = await owner.post('/migrations', {
      mailboxId: hana.id,
      source: { provider: 'gmail', host: 'imap.gmail.com', port: 993, tls: 'imaps', username: 'hana@gmail.com', password: 'app-pass-123' },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('encrypted_storage');
  });

  it('stops encrypting new mail when turned off, but keeps the keys so earlier mail stays readable', async () => {
    const off = await owner.patch(`/organizations/${orgA}/encryption`, { encryptedStorage: false });
    expect(off.body.encryptedStorage).toBe(false);
    const u = fields(await userdb('hana@example.org'));
    expect(u).not.toHaveProperty('crypt_write_algorithm');
    expect(u).toMatchObject({ 'mail_plugins/mail_crypt': 'yes', mail_cache_min_mail_count: '1000000000' });
    expect((await passdb('hana@example.org', RESET_PASSWORD))!.userdb_crypt_user_key_password).toBe(hanaKey);
    expect((await owner.get(`/mailboxes/${hana.id}`)).body.encryption).toMatchObject({ state: 'off', keys: true });
    // ivan never signed in, so nothing exists for him.
    expect((await owner.get(`/mailboxes/${ivan.id}`)).body.encryption).toMatchObject({ state: 'off', keys: false });
    // Delegation stays refused: hana's earlier mail is still encrypted.
    expect((await owner.post(`/mailboxes/${hana.id}/delegates`, { address: 'ivan@example.org', read: true })).status).toBe(409);
  });

  it('lets one mailbox be switched on by itself', async () => {
    const res = await owner.patch(`/mailboxes/${ivan.id}/encryption`, { choice: 'on' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'waiting', choice: 'on' });
    await webmail().post('/internal/encryption/sign-in', { password: PASSWORD }, internal('ivan@example.org'));
    expect(fields(await userdb('ivan@example.org'))).toMatchObject({ crypt_write_algorithm: 'aes-256-gcm-sha256' });
    const back = await owner.patch(`/mailboxes/${ivan.id}/encryption`, { choice: 'organization' });
    expect(back.body).toMatchObject({ state: 'off', choice: 'organization', keys: true });
    expect(fields(await userdb('ivan@example.org'))).not.toHaveProperty('crypt_write_algorithm');
  });

  it('keeps another organisation\'s administrator out', async () => {
    const orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    await owner.post('/admins', { email: 'b@example.com', name: 'B', password: 'b-admin-password-1', roles: [{ role: 'org_admin', organizationId: orgB }] });
    const adminB = t.client();
    expect((await adminB.login('b@example.com', 'b-admin-password-1')).status).toBe(200);
    expect((await adminB.get(`/organizations/${orgA}/encryption`)).status).toBe(404);
    expect((await adminB.patch(`/organizations/${orgA}/encryption`, { encryptedStorage: true })).status).toBe(404);
    expect((await adminB.patch(`/mailboxes/${hana.id}/encryption`, { choice: 'off' })).status).toBe(404);
    expect((await adminB.post(`/mailboxes/${hana.id}/password`, { password: 'whatever-password-1', confirmAddress: 'hana@example.org' })).status).toBe(404);
  });

  it('never puts a wrap or a key secret in an API answer', async () => {
    const answers = [
      await owner.get('/mailboxes'),
      await owner.get(`/mailboxes/${hana.id}/encryption`),
      await webmail().get('/internal/encryption', internal('hana@example.org')),
    ];
    for (const a of answers) {
      expect(JSON.stringify(a.body)).not.toContain(hanaKey);
      expect(JSON.stringify(a.body)).not.toMatch(/wrap/i);
    }
  });
});
