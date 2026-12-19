import { verify as bcryptVerify } from '@node-rs/bcrypt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const TOKEN = 'internal-test-token-0123456789abcdef0123';
const PASSWORD = 'mailbox-password-123';
const FORMAT = /^[a-hj-km-np-z2-9]{4}(-[a-hj-km-np-z2-9]{4}){3}$/;

interface ViewRow {
  email: string;
  lookup: string;
  password: string;
}

/**
 * What Dovecot does with the second passdb in conf.d/40-identity.conf: look
 * the row up by address and the first four characters, as rexo_mail, and
 * verify the bcrypt hash.
 */
async function dovecotAccepts(t: TestApp, email: string, password: string): Promise<boolean> {
  const rows = await t.mailDb.$queryRaw<ViewRow[]>`
    SELECT email, lookup, password FROM mail_app_passwords WHERE email = ${email} AND lookup = ${password.slice(0, 4)}`;
  if (rows.length > 1) throw new Error('A passdb query must never return more than one row.');
  const row = rows[0];
  if (!row) return false;
  expect(row.password.startsWith('{BLF-CRYPT}$2b$')).toBe(true);
  return bcryptVerify(password, row.password.slice('{BLF-CRYPT}'.length));
}

async function mailboxPassword(t: TestApp, email: string): Promise<string | null> {
  const rows = await t.mailDb.$queryRaw<Array<{ password: string | null }>>`SELECT password FROM mail_mailboxes WHERE email = ${email}`;
  return rows[0]?.password ?? null;
}

describe('app passwords', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let hana: { id: string };
  let omar: { id: string };
  let adminB: Client;

  const internal = (mailbox: string) => ({ headers: { 'X-Rexo-Internal-Token': TOKEN, 'X-Rexo-Mailbox': mailbox } });

  beforeAll(async () => {
    t = await startApp({ REXO_INTERNAL_TOKEN: TOKEN });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    const domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    const domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    hana = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'hana', password: PASSWORD })).body;
    omar = (await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'omar', password: PASSWORD })).body;
    await owner.post('/admins', { email: 'bo@example.com', name: 'Bo', password: 'bo-password-1234', roles: [{ role: 'org_admin', organizationId: orgB }] });
    adminB = t.client();
    expect((await adminB.login('bo@example.com', 'bo-password-1234')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
  });

  let first: { id: string; password: string };

  it('creates an app password, shows it once, and Dovecot accepts it through the view', async () => {
    const res = await t.client().post('/internal/identity/app-passwords', { name: 'Phone' }, internal('hana@example.org'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.password).toMatch(FORMAT);
    expect(res.body).toMatchObject({ name: 'Phone', stoppedReason: null });
    first = res.body;

    const list = await t.client().get('/internal/identity/app-passwords', internal('hana@example.org'));
    expect(list.body).toMatchObject({ requireAppPasswords: false, limit: 20 });
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(first.password);

    expect(await dovecotAccepts(t, 'hana@example.org', first.password)).toBe(true);
    expect(await dovecotAccepts(t, 'hana@example.org', `${first.password.slice(0, 5)}aaaa-aaaa-aaaa`)).toBe(false);
    // Another mailbox cannot use it.
    expect(await dovecotAccepts(t, 'omar@example.com', first.password)).toBe(false);
    // The mailbox password still works alongside it.
    expect(await mailboxPassword(t, 'hana@example.org')).toMatch(/^\{BLF-CRYPT\}/);
  });

  it('keeps the lookup prefix unique per mailbox, so the passdb query returns at most one row', async () => {
    for (let i = 0; i < 6; i += 1) {
      expect((await t.client().post('/internal/identity/app-passwords', { name: `App ${i}` }, internal('hana@example.org'))).status).toBe(201);
    }
    const dupes = await t.db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM (SELECT mailbox_id, lookup FROM mailbox_app_passwords GROUP BY 1, 2 HAVING count(*) > 1) d`;
    expect(Number(dupes[0]?.n)).toBe(0);
  });

  it('validates the name and stops at the limit', async () => {
    const bad = await t.client().post('/internal/identity/app-passwords', { name: '' }, internal('hana@example.org'));
    expect(bad.status).toBe(400);
    const extra = await t.client().post('/internal/identity/app-passwords', { name: 'x', kind: 'webmail' }, internal('hana@example.org'));
    expect(extra.status).toBe(400);
    const count = (await t.client().get('/internal/identity/app-passwords', internal('hana@example.org'))).body.items.length;
    for (let i = count; i < 20; i += 1) {
      await t.client().post('/internal/identity/app-passwords', { name: `Fill ${i}` }, internal('hana@example.org'));
    }
    const over = await t.client().post('/internal/identity/app-passwords', { name: 'One more' }, internal('hana@example.org'));
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('app_password_limit');
  });

  it('revokes from webmail, but not another mailbox\'s', async () => {
    const asOmar = await t.client().delete(`/internal/identity/app-passwords/${first.id}`, internal('omar@example.com'));
    expect(asOmar.status).toBe(404);
    const ok = await t.client().delete(`/internal/identity/app-passwords/${first.id}`, internal('hana@example.org'));
    expect(ok.status).toBe(200);
    expect(await dovecotAccepts(t, 'hana@example.org', first.password)).toBe(false);
  });

  it('lets an administrator list and revoke, within their scope only', async () => {
    const made = (await t.client().post('/internal/identity/app-passwords', { name: 'Tablet' }, internal('omar@example.com'))).body;
    const list = await adminB.get(`/mailboxes/${omar.id}/app-passwords`);
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([expect.objectContaining({ id: made.id, name: 'Tablet', kind: 'app', stoppedReason: null })]);
    expect(JSON.stringify(list.body)).not.toMatch(/lookup|secret|\$2b\$/);

    // Org B's administrator cannot see or touch org A's mailbox.
    expect((await adminB.get(`/mailboxes/${hana.id}/app-passwords`)).status).toBe(404);
    const hanaItem = (await owner.get(`/mailboxes/${hana.id}/app-passwords`)).body.items[0];
    expect((await adminB.delete(`/mailboxes/${hana.id}/app-passwords/${hanaItem.id}`)).status).toBe(404);
    expect((await adminB.delete(`/mailboxes/${omar.id}/app-passwords/${hanaItem.id}`)).status).toBe(404);

    const del = await adminB.delete(`/mailboxes/${omar.id}/app-passwords/${made.id}`);
    expect(del.status).toBe(200);
    expect(await dovecotAccepts(t, 'omar@example.com', made.password)).toBe(false);
    const audit = await owner.get('/audit?action=mailbox.app_password_revoke');
    expect(audit.body.items.length).toBeGreaterThan(0);
  });

  it('stops every app password when the mailbox password changes', async () => {
    const made = (await t.client().post('/internal/identity/app-passwords', { name: 'Laptop' }, internal('omar@example.com'))).body;
    expect(await dovecotAccepts(t, 'omar@example.com', made.password)).toBe(true);
    expect((await owner.post(`/mailboxes/${omar.id}/password`, { password: 'a-new-password-456' })).status).toBe(200);
    expect(await dovecotAccepts(t, 'omar@example.com', made.password)).toBe(false);
    const list = await t.client().get('/internal/identity/app-passwords', internal('omar@example.com'));
    expect(list.body.items.find((i: { id: string }) => i.id === made.id).stoppedReason).toBe('password_changed');
  });

  it('stops app passwords while the mailbox cannot sign in', async () => {
    const made = (await t.client().post('/internal/identity/app-passwords', { name: 'Car' }, internal('omar@example.com'))).body;
    expect((await owner.patch(`/mailboxes/${omar.id}`, { canLogin: false })).status).toBe(200);
    expect(await dovecotAccepts(t, 'omar@example.com', made.password)).toBe(false);
    expect((await owner.patch(`/mailboxes/${omar.id}`, { canLogin: true })).status).toBe(200);
    expect(await dovecotAccepts(t, 'omar@example.com', made.password)).toBe(true);
  });

  describe('require app passwords for mail apps', () => {
    it('is changed only by the organisation\'s administrators', async () => {
      expect((await adminB.get(`/organizations/${orgA}/identity`)).status).toBe(404);
      expect((await adminB.patch(`/organizations/${orgA}/identity`, { requireAppPasswords: true })).status).toBe(404);
      const own = await adminB.get(`/organizations/${orgB}/identity`);
      expect(own.body).toEqual({ organizationId: orgB, requireAppPasswords: false });
      expect((await adminB.patch(`/organizations/${orgB}/identity`, { requireAppPasswords: 'yes' })).status).toBe(400);
    });

    it('takes the mailbox password out of the view and keeps app passwords working', async () => {
      const app = (await t.client().post('/internal/identity/app-passwords', { name: 'Desk' }, internal('omar@example.com'))).body;
      const res = await adminB.patch(`/organizations/${orgB}/identity`, { requireAppPasswords: true });
      expect(res.status).toBe(200);
      expect(res.body.requireAppPasswords).toBe(true);
      expect(await mailboxPassword(t, 'omar@example.com')).toBeNull();
      // Other organisations are not affected.
      expect(await mailboxPassword(t, 'hana@example.org')).toMatch(/^\{BLF-CRYPT\}/);
      expect(await dovecotAccepts(t, 'omar@example.com', app.password)).toBe(true);
      const list = await t.client().get('/internal/identity/app-passwords', internal('omar@example.com'));
      expect(list.body.requireAppPasswords).toBe(true);
      const events = await t.db.event.findMany({ where: { type: 'organization.app_passwords_policy_changed' } });
      expect(events).toHaveLength(1);
    });

    it('keeps a shared mailbox closed to sign-in while app passwords are required', async () => {
      const domainB = await t.db.domain.findFirstOrThrow({ where: { name: 'example.com' } });
      const shared = await owner.post('/shared-mailboxes', { domainId: domainB.id, localPart: 'desk' });
      expect(shared.status, JSON.stringify(shared.body)).toBe(201);
      const rows = await t.mailDb.$queryRaw<Array<{ password: string | null; can_login: boolean; can_send: boolean }>>`
        SELECT password, can_login, can_send FROM mail_mailboxes WHERE email = 'desk@example.com'`;
      expect(rows).toEqual([{ password: null, can_login: false, can_send: false }]);
      // Even a stored app password cannot open a mailbox nobody signs in to.
      const mailbox = await t.db.mailbox.findUniqueOrThrow({ where: { address: 'desk@example.com' } });
      await t.db.$executeRaw`
        INSERT INTO mailbox_app_passwords (mailbox_id, kind, name, lookup, secret_hash, password_fingerprint)
        VALUES (${mailbox.id}::uuid, 'app', 'Test', 'abcd', '$2b$12$abcdefghijklmnopqrstuu', encode(sha256(convert_to(${mailbox.passwordHash}, 'UTF8')), 'hex'))`;
      expect(await t.mailDb.$queryRaw`SELECT email FROM mail_app_passwords WHERE email = 'desk@example.com'`).toEqual([]);
    });

    it('gives webmail its own expiring credential after checking the mailbox password', async () => {
      const wrong = await t.client().post('/internal/identity/webmail-credentials', { password: 'not-it-at-all' }, internal('omar@example.com'));
      expect(wrong.status).toBe(401);
      const res = await t.client().post('/internal/identity/webmail-credentials', { password: 'a-new-password-456' }, internal('omar@example.com'));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.secret).toMatch(FORMAT);
      expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
      expect(await dovecotAccepts(t, 'omar@example.com', res.body.secret)).toBe(true);

      // Not listed with the person's own app passwords, but visible to administrators.
      const mine = await t.client().get('/internal/identity/app-passwords', internal('omar@example.com'));
      expect(mine.body.items.some((i: { id: string }) => i.id === res.body.id)).toBe(false);
      const admin = await adminB.get(`/mailboxes/${omar.id}/app-passwords`);
      expect(admin.body.items.find((i: { id: string }) => i.id === res.body.id)?.kind).toBe('webmail');

      // Signing out removes it; another mailbox cannot remove it.
      expect((await t.client().delete(`/internal/identity/webmail-credentials/${res.body.id}`, internal('hana@example.org'))).status).toBe(200);
      expect(await dovecotAccepts(t, 'omar@example.com', res.body.secret)).toBe(true);
      expect((await t.client().delete(`/internal/identity/webmail-credentials/${res.body.id}`, internal('omar@example.com'))).status).toBe(200);
      expect(await dovecotAccepts(t, 'omar@example.com', res.body.secret)).toBe(false);
    });

    it('expires webmail credentials in the view itself', async () => {
      const res = await t.client().post('/internal/identity/webmail-credentials', { password: 'a-new-password-456' }, internal('omar@example.com'));
      await t.db.mailboxAppPassword.update({ where: { id: res.body.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect(await dovecotAccepts(t, 'omar@example.com', res.body.secret)).toBe(false);
    });

    it('refuses a webmail credential where the mailbox password still works', async () => {
      const res = await t.client().post('/internal/identity/webmail-credentials', { password: PASSWORD }, internal('hana@example.org'));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('not_needed');
    });

    it('turns back off', async () => {
      expect((await owner.patch(`/organizations/${orgB}/identity`, { requireAppPasswords: false })).status).toBe(200);
      expect(await mailboxPassword(t, 'omar@example.com')).toMatch(/^\{BLF-CRYPT\}/);
    });
  });

  it('checks the mailbox password and refuses for a while after many failures', async () => {
    const ok = await t.client().post('/internal/identity/password-check', { password: PASSWORD }, internal('hana@example.org'));
    expect(ok.body).toEqual({ valid: true, requireAppPasswords: false });
    // An app password is not the mailbox password.
    let last;
    for (let i = 0; i < 20; i += 1) {
      last = await t.client().post('/internal/identity/password-check', { password: `wrong-${i}` }, internal('hana@example.org'));
      expect(last.body.valid).toBe(false);
    }
    const blocked = await t.client().post('/internal/identity/password-check', { password: PASSWORD }, internal('hana@example.org'));
    expect(blocked.status).toBe(429);
  });

  it('refuses the internal routes without the token', async () => {
    const res = await t.client().get('/internal/identity/app-passwords', { headers: { 'X-Rexo-Mailbox': 'hana@example.org' } });
    expect(res.status).toBe(401);
  });

  it('deletes app passwords with their mailbox', async () => {
    expect((await owner.delete(`/mailboxes/${hana.id}`)).status).toBe(200);
    expect(await t.db.mailboxAppPassword.count({ where: { mailboxId: hana.id } })).toBe(0);
  });
});
