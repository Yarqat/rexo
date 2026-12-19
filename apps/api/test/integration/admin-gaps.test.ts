import { authenticator } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, OWNER, startApp, type TestApp, verifyDomain } from './harness';

const PASSWORD = 'another-good-password-1';

/** A valid code for a later 30-second step, so the server never sees the same code twice. */
function code(secret: string, stepsAhead: number): string {
  return authenticator.clone({ epoch: Date.now() + stepsAhead * 30000 }).generate(secret);
}

describe('administrator email changes', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;

  const addAdmin = async (email: string, roles: unknown[]): Promise<{ id: string; client: Client }> => {
    const res = await owner.post('/admins', { email, name: email.split('@')[0], password: PASSWORD, roles });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = t.client();
    expect((await client.login(email, PASSWORD)).status).toBe(200);
    return { id: res.body.id, client };
  };

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
  });
  afterAll(async () => {
    await t.close();
  });

  it('lets an administrator change their own email with their current password, keeping their session', async () => {
    const ada = await addAdmin('ada@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    const missing = await ada.client.patch(`/admins/${ada.id}`, { email: 'ada.new@example.org' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.fields.currentPassword).toBeTruthy();
    const wrong = await ada.client.patch(`/admins/${ada.id}`, { email: 'ada.new@example.org', currentPassword: 'nope' });
    expect(wrong.status).toBe(400);

    const res = await ada.client.patch(`/admins/${ada.id}`, { email: 'Ada.New@Example.org', currentPassword: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.email).toBe('ada.new@example.org');
    expect((await ada.client.get('/auth/me')).body.admin.email).toBe('ada.new@example.org');
    expect((await t.client().login('ada.new@example.org', PASSWORD)).status).toBe(200);
    expect((await t.client().login('ada@example.org', PASSWORD)).status).toBe(401);

    const audit = await t.db.auditEvent.findFirst({ where: { action: 'admin.update', targetId: ada.id }, orderBy: { at: 'desc' } });
    expect(audit?.details).toMatchObject({ changed: ['email'], previousEmail: 'ada@example.org' });
  });

  it('lets an owner change anyone’s email, ending their sessions and API tokens', async () => {
    const bea = await addAdmin('bea@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    const token = await bea.client.post('/api-tokens', { name: 'script', currentPassword: PASSWORD }, { allowSecrets: true });
    expect(token.status).toBe(201);

    const res = await owner.patch(`/admins/${bea.id}`, { email: 'bea.new@example.org' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.email).toBe('bea.new@example.org');
    expect((await bea.client.get('/auth/me')).status).toBe(401);
    expect(await t.db.apiToken.count({ where: { adminId: bea.id } })).toBe(0);
  });

  it('refuses an org admin changing someone else’s email', async () => {
    const cal = await addAdmin('cal@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    const dee = await addAdmin('dee@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    const res = await cal.client.patch(`/admins/${dee.id}`, { email: 'dee.new@example.org' });
    expect(res.status).toBe(403);
    // The same address is not a change, so it is allowed along with other edits.
    expect((await cal.client.patch(`/admins/${dee.id}`, { email: 'dee@example.org', name: 'Dee' })).status).toBe(200);
  });

  it('refuses an address another administrator already uses', async () => {
    const eve = await addAdmin('eve@example.org', [{ role: 'org_admin', organizationId: orgA }]);
    const res = await owner.patch(`/admins/${eve.id}`, { email: OWNER.email });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('email_taken');
    expect((await owner.patch(`/admins/${eve.id}`, { email: 'not-an-email' })).status).toBe(400);
  });
});

describe('recovery codes', () => {
  let t: TestApp;
  let owner: Client;
  let secret: string;

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
  });
  afterAll(async () => {
    await t.close();
  });

  it('refuses while two-step sign-in is off', async () => {
    const res = await owner.post('/auth/mfa/recovery-codes', { currentPassword: OWNER.password });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mfa_not_enabled');
  });

  it('makes a new set with the current password; the old codes stop working', async () => {
    secret = (await owner.post('/auth/mfa/enroll')).body.secret;
    const confirmed = await owner.post('/auth/mfa/confirm', { code: code(secret, 1) });
    expect(confirmed.status).toBe(200);
    const oldCodes: string[] = confirmed.body.recoveryCodes;

    expect((await owner.post('/auth/mfa/recovery-codes', {})).status).toBe(400);
    expect((await owner.post('/auth/mfa/recovery-codes', { currentPassword: 'wrong' })).status).toBe(400);
    const res = await owner.post('/auth/mfa/recovery-codes', { currentPassword: OWNER.password });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const newCodes: string[] = res.body.recoveryCodes;
    expect(newCodes).toHaveLength(oldCodes.length);
    expect(newCodes.some((c) => oldCodes.includes(c))).toBe(false);

    expect((await t.client().login(OWNER.email, OWNER.password, oldCodes[0])).status).toBe(401);
    expect((await t.client().login(OWNER.email, OWNER.password, newCodes[0])).status).toBe(200);
    // Shown once: nothing else returns them.
    expect(JSON.stringify((await owner.get('/auth/me')).body)).not.toContain(newCodes[1]);
  });

  it('accepts a current authenticator code but not a recovery code', async () => {
    const fresh = (await owner.post('/auth/mfa/recovery-codes', { currentPassword: OWNER.password })).body.recoveryCodes as string[];
    const byRecovery = await owner.post('/auth/mfa/recovery-codes', { code: fresh[0] });
    expect(byRecovery.status).toBe(400);
    // The previous step is still accepted and differs from the one used to confirm.
    const byTotp = await owner.post('/auth/mfa/recovery-codes', { code: code(secret, -1) });
    expect(byTotp.status, JSON.stringify(byTotp.body)).toBe(200);
    expect(byTotp.body.recoveryCodes).toHaveLength(fresh.length);
  });

  it('cannot be done with an API token', async () => {
    const token = (await owner.post('/api-tokens', { name: 'script', currentPassword: OWNER.password }, { allowSecrets: true })).body.token as string;
    const script = t.client();
    script.bearer = token;
    expect((await script.post('/auth/mfa/recovery-codes', { currentPassword: OWNER.password })).status).toBe(403);
  });
});

describe('dashboard figures for one organisation', () => {
  let t: TestApp;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let orgAdminA: Client;
  let domainAdmin: Client;

  beforeAll(async () => {
    t = await startApp();
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Second Org' })).body.id;
    const domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    const domainA2 = (await owner.post('/domains', { organizationId: orgA, name: 'two.example.org' })).body;
    const domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainA);
    await verifyDomain(t, owner, domainB);
    for (const [domainId, localPart] of [
      [domainA.id, 'hana'],
      [domainA.id, 'ivo'],
      [domainA2.id, 'jo'],
      [domainB.id, 'omar'],
    ]) {
      await owner.post('/mailboxes', { domainId, localPart, password: 'mailbox-password-123' });
    }
    await t.writeUsage({ 'hana@example.org': 1024, 'ivo@example.org': 2048, 'jo@two.example.org': 512, 'omar@example.com': 10240 });
    t.queueAgent.messages = [{ queue_id: 'ABC123', sender: 'a@example.com', recipients: [] }];

    await owner.post('/admins', { email: 'orga@example.org', name: 'Org A', password: PASSWORD, roles: [{ role: 'org_admin', organizationId: orgA }] });
    orgAdminA = t.client();
    await orgAdminA.login('orga@example.org', PASSWORD);
    await owner.post('/admins', { email: 'dom@example.org', name: 'Dom', password: PASSWORD, roles: [{ role: 'domain_admin', domainId: domainA2.id }] });
    domainAdmin = t.client();
    await domainAdmin.login('dom@example.org', PASSWORD);
  });
  afterAll(async () => {
    await t.close();
  });

  it('gives an owner every organisation, or just one, with the server-wide queue either way', async () => {
    const all = (await owner.get('/stats/overview')).body;
    expect(all).toMatchObject({ organizationId: null, organizations: 2, domains: 3, mailboxes: 4, storageUsedMb: 13.5, queueSize: 1 });
    const one = (await owner.get(`/stats/overview?organizationId=${orgA}`)).body;
    expect(one).toMatchObject({ organizationId: orgA, organizations: 1, domains: 2, mailboxes: 3, storageUsedMb: 3.5, queueSize: 1 });
  });

  it('lets an org admin filter to their own organisation only, without the queue', async () => {
    const own = await orgAdminA.get(`/stats/overview?organizationId=${orgA}`);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ organizations: 1, domains: 2, mailboxes: 3, storageUsedMb: 3.5, queueSize: null });
    const other = await orgAdminA.get(`/stats/overview?organizationId=${orgB}`);
    expect(other.status).toBe(404);
  });

  it('keeps a domain admin inside their domains even with the filter', async () => {
    const res = await domainAdmin.get(`/stats/overview?organizationId=${orgA}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ domains: 1, mailboxes: 1, storageUsedMb: 0.5, queueSize: null });
    expect((await domainAdmin.get(`/stats/overview?organizationId=${orgB}`)).status).toBe(404);
  });

  it('refuses an id that is not a UUID and treats an unknown one as missing', async () => {
    expect((await owner.get('/stats/overview?organizationId=nope')).status).toBe(400);
    expect((await owner.get('/stats/overview?organizationId=00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});

describe('services list', () => {
  let t: TestApp;
  let owner: Client;

  afterAll(async () => {
    await t.close();
  });

  it('tells a switched-off virus scanner apart from one that is down', async () => {
    t = await startApp({ REXO_ANTIVIRUS: '0' });
    owner = await t.bootstrap();
    const off = (await owner.get('/services')).body as Array<{ name: string; status: string; state: string }>;
    expect(off.find((s) => s.name === 'clamav')).toMatchObject({ status: 'down', state: 'disabled' });
    expect(off.find((s) => s.name === 'postgres')).toMatchObject({ status: 'up', state: 'up' });
    expect(off.find((s) => s.name === 'postfix')).toMatchObject({ status: 'down', state: 'down' });
    await t.close();

    // Turned on, but nothing listens on the test address.
    t = await startApp({ REXO_ANTIVIRUS: '1' });
    owner = await t.bootstrap();
    const down = (await owner.get('/services')).body as Array<{ name: string; status: string; state: string }>;
    expect(down.find((s) => s.name === 'clamav')).toMatchObject({ status: 'down', state: 'down' });
  });
});
