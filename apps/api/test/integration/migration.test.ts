import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MigrationRunner } from '../../src/migration/migration.runner';
import { FakeMigrationAgent, MIGRATION_AGENT_TOKEN, until } from './fake-agents';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const INTERNAL_TOKEN = 'internal-test-token-0123456789abcdef0123';
const SOURCE_PASSWORD = 'gmail-app-password-xyz';

const gmail = (over: Record<string, unknown> = {}) => ({
  provider: 'gmail',
  host: 'imap.gmail.com',
  port: 993,
  tls: 'imaps',
  username: 'hana.example@gmail.com',
  password: SOURCE_PASSWORD,
  ...over,
});

/** Moving mail in: lifecycle, credentials, tenancy, bulk and webmail self-service, with the Dovecot agent replaced by a fake. */
describe('moving mail in from other providers', () => {
  let t: TestApp;
  let agent: FakeMigrationAgent;
  let owner: Client;
  let orgA: string;
  let orgB: string;
  let hana: { id: string; address: string };
  let omar: { id: string; address: string };
  let bob: { id: string; address: string };
  let adminB: Client;
  let domainAdminA: Client;

  const internal = (mailbox: string) => ({ headers: { 'X-Rexo-Internal-Token': INTERNAL_TOKEN, 'X-Rexo-Mailbox': mailbox } });
  const state = async (id: string) => (await owner.get(`/migrations/${id}`)).body;
  const settle = async (id: string, statuses = ['synced', 'failed', 'cancelled', 'finished']) => {
    await until(async () => statuses.includes((await state(id)).status), `migration ${id} to settle`);
    return state(id);
  };
  const events = async (type: string) => (await t.db.event.findMany({ where: { type }, orderBy: { createdAt: 'asc' } })).map((e) => e.data as any);

  beforeAll(async () => {
    MigrationRunner.pollMs = 20;
    MigrationRunner.busyWaitMs = 40;
    agent = new FakeMigrationAgent();
    await agent.start();
    t = await startApp({ REXO_INTERNAL_TOKEN: INTERNAL_TOKEN, REXO_MIGRATION_AGENT_URL: agent.url, REXO_MIGRATION_AGENT_TOKEN: MIGRATION_AGENT_TOKEN });
    owner = await t.bootstrap();
    orgA = (await owner.get('/organizations')).body.items[0].id;
    orgB = (await owner.post('/organizations', { name: 'Bravo' })).body.id;
    const domainA = (await owner.post('/domains', { organizationId: orgA, name: 'example.org' })).body;
    await verifyDomain(t, owner, domainA);
    const domainA2 = (await owner.post('/domains', { organizationId: orgA, name: 'second.example.org' })).body;
    await verifyDomain(t, owner, domainA2);
    const domainB = (await owner.post('/domains', { organizationId: orgB, name: 'example.com' })).body;
    await verifyDomain(t, owner, domainB);
    hana = (await owner.post('/mailboxes', { domainId: domainA.id, localPart: 'hana', password: 'mailbox-password-1' })).body;
    bob = (await owner.post('/mailboxes', { domainId: domainA2.id, localPart: 'bob', password: 'mailbox-password-1' })).body;
    omar = (await owner.post('/mailboxes', { domainId: domainB.id, localPart: 'omar', password: 'mailbox-password-1' })).body;
    await owner.post('/admins', { email: 'admin@example.com', name: 'B admin', password: 'admin-password-b1', roles: [{ role: 'org_admin', organizationId: orgB }] });
    adminB = t.client();
    expect((await adminB.login('admin@example.com', 'admin-password-b1')).status).toBe(200);
    await owner.post('/admins', { email: 'domains@example.org', name: 'A domain admin', password: 'admin-password-a1', roles: [{ role: 'domain_admin', domainId: domainA2.id }] });
    domainAdminA = t.client();
    expect((await domainAdminA.login('domains@example.org', 'admin-password-a1')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
    await agent.stop();
  });

  it('offers presets for the common providers', async () => {
    const res = await domainAdminA.get('/migrations/providers');
    expect(res.status).toBe(200);
    const ids = res.body.map((p: any) => p.id);
    expect(ids).toEqual(['gmail', 'microsoft', 'yahoo', 'icloud', 'zoho', 'other']);
    const g = res.body[0];
    expect(g).toMatchObject({ host: 'imap.gmail.com', port: 993, tls: 'imaps' });
    expect(g.notes.join(' ')).toMatch(/app password/i);
    expect(g.folderMap).toContainEqual({ from: '[Gmail]/Sent Mail', to: 'Sent' });
    expect(g.exclude).toContain('\\All');
    expect(res.body[1].notes.join(' ')).toMatch(/OAuth/);
  });

  it('tests the sign-in to the old server and lists its folders', async () => {
    const ok = await owner.post('/migrations/test', { mailboxId: hana.id, source: gmail() });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, message: null, folders: [{ name: 'INBOX', messages: 40 }, { name: '[Gmail]/Sent Mail', messages: 10 }] });
    expect(agent.bodyFor('POST /test')).toMatchObject({ user: 'hana@example.org', source: { host: 'imap.gmail.com', password: SOURCE_PASSWORD } });
    const refused = await owner.post('/migrations/test', { mailboxId: hana.id, source: gmail({ password: 'wrong-password' }) });
    expect(refused.body).toMatchObject({ ok: false });
    expect(refused.body.message).toMatch(/app password/);
    const privateHost = await owner.post('/migrations/test', { mailboxId: hana.id, source: gmail({ host: 'private.example.net' }) });
    expect(privateHost.status).toBe(400);
    expect(privateHost.body.error.fields['source.host']).toMatch(/private/);
  });

  it('refuses details that are not valid before anything is stored', async () => {
    for (const [change, field] of [
      [{ host: 'localhost' }, 'source.host'],
      [{ host: '10.0.0.5' }, 'source.host'],
      [{ port: 25 }, 'source.port'],
      [{ tls: 'none' }, 'source.tls'],
      [{ password: '' }, 'source.password'],
      [{ provider: 'aol' }, 'source.provider'],
    ] as const) {
      const res = await owner.post('/migrations', { mailboxId: hana.id, source: gmail(change) });
      expect(res.status, JSON.stringify(change)).toBe(400);
      expect(Object.keys(res.body.error.fields)).toContain(field);
    }
    const badMap = await owner.post('/migrations', { mailboxId: hana.id, source: gmail(), folderMap: [{ from: 'A*', to: 'Sent' }] });
    expect(badMap.status).toBe(400);
    expect(badMap.body.error.fields['folderMap.0.from']).toBeDefined();
    expect(await t.db.mailMigration.count()).toBe(0);
  });

  let migrationId: string;

  it('creates a migration, stores the password encrypted, and runs the first copy', async () => {
    const res = await owner.post('/migrations', { mailboxId: hana.id, source: gmail() });
    expect(res.status).toBe(201);
    migrationId = res.body.id;
    expect(res.body).toMatchObject({ mailboxAddress: 'hana@example.org', provider: 'gmail', passwordSet: true, status: 'queued', runs: 1 });
    expect(JSON.stringify(res.body)).not.toContain(SOURCE_PASSWORD);
    expect(res.body.folderMap).toContainEqual({ from: '[Gmail]/Sent Mail', to: 'Sent' });
    const row = await t.db.mailMigration.findUniqueOrThrow({ where: { id: migrationId } });
    expect(row.passwordEnc).toMatch(/^v1\./);
    expect(row.passwordEnc).not.toContain(SOURCE_PASSWORD);

    const done = await settle(migrationId);
    expect(done).toMatchObject({ status: 'synced', copiedMessages: 25, totalCopied: 25, sourceMessages: 50, passwordSet: true, lastError: null });
    // The agent got the real password, the mailbox, and the folder rules.
    const sync = agent.bodyFor('POST /sync');
    expect(sync).toMatchObject({ id: row.currentRunId, user: 'hana@example.org', source: { host: 'imap.gmail.com', port: 993, tls: 'imaps', password: SOURCE_PASSWORD } });
    expect(sync?.exclude).toContain('\\All');
    expect(sync?.map).toContainEqual({ from: '[Gmail]/Sent Mail', to: 'Sent' });
    expect((await events('migration.created')).at(-1)).toMatchObject({ migrationId, mailbox: 'hana@example.org' });
    expect((await events('migration.completed')).at(-1)).toMatchObject({ migrationId, copiedMessages: 25 });
    for (const e of await t.db.event.findMany()) expect(JSON.stringify(e.data)).not.toContain(SOURCE_PASSWORD);
    const audit = await t.db.auditEvent.findMany({ where: { action: 'migration.create' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(SOURCE_PASSWORD);
  });

  it('allows only one unfinished migration per mailbox', async () => {
    const res = await owner.post('/migrations', { mailboxId: hana.id, source: gmail() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('migration_exists');
  });

  it('copies again to catch up, waiting while the agent is busy', async () => {
    agent.busy = 2;
    const res = await owner.post(`/migrations/${migrationId}/run`, {});
    expect(res.status).toBe(200);
    expect(res.body.runs).toBe(2);
    const again = await owner.post(`/migrations/${migrationId}/run`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('migration_running');
    const done = await settle(migrationId);
    expect(done).toMatchObject({ status: 'synced', runs: 2, totalCopied: 50 });
  });

  it('records a failed copy and keeps the password for another try', async () => {
    agent.nextOutcome = 'failed';
    agent.nextDetail = 'The old server refused the user name or password. Many providers need an app password here.';
    await owner.post(`/migrations/${migrationId}/run`, {});
    const done = await settle(migrationId);
    expect(done).toMatchObject({ status: 'failed', passwordSet: true });
    expect(done.lastError).toMatch(/app password/);
    expect((await events('migration.failed')).at(-1)).toMatchObject({ migrationId });
    agent.nextOutcome = 'finished';
    agent.nextDetail = '';
    // A new password can be given; it replaces the stored one.
    const updated = await owner.patch(`/migrations/${migrationId}`, { password: 'new-app-password-1' });
    expect(updated.status).toBe(200);
    expect(JSON.stringify(updated.body)).not.toContain('new-app-password-1');
  });

  it('stops a running copy on request', async () => {
    agent.nextPolls = 1000;
    await owner.post(`/migrations/${migrationId}/run`, {});
    await until(async () => (await state(migrationId)).status === 'running', 'the copy to run');
    const res = await owner.post(`/migrations/${migrationId}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.cancelRequested).toBe(true);
    const done = await settle(migrationId);
    expect(done.status).toBe('cancelled');
    expect(agent.calls.filter((c) => c.startsWith('DELETE /jobs/')).length).toBeGreaterThan(0);
    expect((await events('migration.cancelled')).at(-1)).toMatchObject({ migrationId });
    agent.nextPolls = 1;
    expect((await owner.post(`/migrations/${migrationId}/cancel`)).body.error.code).toBe('migration_not_running');
  });

  it('runs a final copy that deletes the old server password when it finishes', async () => {
    const res = await owner.post(`/migrations/${migrationId}/run`, { final: true });
    expect(res.body.finishAfterRun).toBe(true);
    expect(agent.bodyFor('POST /sync')).toBeDefined();
    const done = await settle(migrationId, ['finished', 'failed']);
    expect(done).toMatchObject({ status: 'finished', passwordSet: false });
    expect(done.credentialsDeletedAt).not.toBeNull();
    const row = await t.db.mailMigration.findUniqueOrThrow({ where: { id: migrationId } });
    expect(row.passwordEnc).toBeNull();
    expect((await events('migration.finished')).at(-1)).toMatchObject({ migrationId, credentialsDeleted: true });
    const again = await owner.post(`/migrations/${migrationId}/run`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('migration_finished');
    // A finished migration no longer blocks a new one for the same mailbox.
    const next = await owner.post('/migrations', { mailboxId: hana.id, source: gmail(), startNow: false });
    expect(next.status).toBe(201);
    expect(next.body.status).toBe('ready');
    const finished = await owner.post(`/migrations/${next.body.id}/finish`);
    expect(finished.body).toMatchObject({ status: 'finished', passwordSet: false });
    expect((await owner.delete(`/migrations/${next.body.id}`)).status).toBe(200);
    expect((await owner.get(`/migrations/${next.body.id}`)).status).toBe(404);
  });

  it('keeps each administrator to their own mailboxes', async () => {
    const created = await adminB.post('/migrations', { mailboxId: omar.id, source: gmail({ username: 'omar@gmail.com' }), startNow: false });
    expect(created.status).toBe(201);
    const omarMigration = created.body.id;
    // B cannot see, run, change, stop, finish or delete A's migration, nor start one for an A mailbox.
    expect((await adminB.get(`/migrations/${migrationId}`)).status).toBe(404);
    expect((await adminB.post(`/migrations/${migrationId}/run`, {})).status).toBe(404);
    expect((await adminB.patch(`/migrations/${migrationId}`, { password: 'x-password-1' })).status).toBe(404);
    expect((await adminB.post(`/migrations/${migrationId}/finish`)).status).toBe(404);
    expect((await adminB.delete(`/migrations/${migrationId}`)).status).toBe(404);
    expect((await adminB.post('/migrations', { mailboxId: hana.id, source: gmail() })).status).toBe(404);
    expect((await adminB.post('/migrations/test', { mailboxId: hana.id, source: gmail() })).status).toBe(404);
    const listB = (await adminB.get('/migrations')).body;
    expect(listB.items.map((m: any) => m.id)).toEqual([omarMigration]);
    // A domain administrator sees only their domain's mailboxes.
    expect((await domainAdminA.get('/migrations')).body.total).toBe(0);
    expect((await domainAdminA.get(`/migrations/${migrationId}`)).status).toBe(404);
    expect((await domainAdminA.post('/migrations', { mailboxId: hana.id, source: gmail() })).status).toBe(404);
    expect((await domainAdminA.post('/migrations', { mailboxId: bob.id, source: gmail(), startNow: false })).status).toBe(201);
    // Settings: an organisation administrator manages only their organisation.
    expect((await adminB.request('PUT', `/migrations/settings/${orgA}`, { body: { allowSelfService: true } })).status).toBe(404);
    expect((await domainAdminA.get('/migrations/settings')).status).toBe(403);
    expect((await owner.get('/migrations', { headers: {} })).body.total).toBeGreaterThanOrEqual(3);
  });

  it('imports many mailboxes from CSV, all or nothing', async () => {
    const bad = await owner.post('/migrations/bulk', {
      provider: 'other',
      host: 'mail.example.net',
      csv: 'mailbox,username,password\nhana@example.org,hana@example.net,pw-one-123\nnobody@example.org,x,pw\nomar@example.com,omar@example.net,pw\nomar@example.com,dup,pw\n',
    });
    expect(bad.status).toBe(200);
    expect(bad.body.dryRun).toBe(true);
    expect(bad.body.created).toBe(0);
    expect(bad.body.rows.map((r: any) => [r.line, r.ok])).toEqual([[2, true], [3, false], [4, false], [5, false]]);
    expect(bad.body.rows[1].error).toMatch(/no mailbox/);
    expect(bad.body.rows[2].error).toMatch(/not finished/);
    expect(bad.body.rows[3].error).toMatch(/more than once/);
    // An administrator cannot reach other organisations' mailboxes through a file either.
    const cross = await adminB.post('/migrations/bulk', { provider: 'other', host: 'mail.example.net', csv: 'hana@example.org,a,b\n', dryRun: true });
    expect(cross.body.rows[0].error).toMatch(/no mailbox/);

    const before = await t.db.mailMigration.count();
    const good = await owner.post('/migrations/bulk', {
      provider: 'other',
      host: 'mail.example.net',
      startNow: false,
      csv: 'hana@example.org,"hana@example.net","pw ""quoted"" 1"\n',
    });
    expect(good.body).toMatchObject({ dryRun: false, created: 1 });
    expect(await t.db.mailMigration.count()).toBe(before + 1);
    const row = await t.db.mailMigration.findUniqueOrThrow({ where: { id: good.body.rows[0].migrationId } });
    expect(row).toMatchObject({ host: 'mail.example.net', username: 'hana@example.net', port: 993, tls: 'imaps' });
    await owner.delete(`/migrations/${row.id}`);
  });

  it('lets mailbox users move their own mail from webmail only when their organisation allows it', async () => {
    const off = await t.client().post('/internal/migrations', { source: gmail() }, internal('hana@example.org'));
    expect(off.status).toBe(403);
    expect(off.body.error.code).toBe('self_service_off');
    expect((await t.client().get('/internal/migrations', internal('hana@example.org'))).body).toEqual({ allowed: false, providers: [], items: [] });

    const settings = await owner.request('PUT', `/migrations/settings/${orgA}`, { body: { allowSelfService: true } });
    expect(settings.body).toMatchObject({ organizationId: orgA, allowSelfService: true });
    const list = await owner.get('/migrations/settings');
    expect(list.body.find((s: any) => s.organizationId === orgA).allowSelfService).toBe(true);
    expect(list.body.find((s: any) => s.organizationId === orgB).allowSelfService).toBe(false);

    const test = await t.client().post('/internal/migrations/test', { source: gmail() }, internal('hana@example.org'));
    expect(test.body.ok).toBe(true);
    const created = await t.client().post('/internal/migrations', { source: gmail() }, internal('hana@example.org'));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ mailboxAddress: 'hana@example.org', selfService: true, createdBy: 'hana@example.org' });
    const own = (await t.client().get('/internal/migrations', internal('hana@example.org'))).body;
    expect(own.allowed).toBe(true);
    expect(own.items.map((m: any) => m.id)).toContain(created.body.id);
    expect(own.items.every((m: any) => m.mailboxAddress === 'hana@example.org')).toBe(true);
    await until(async () => (await state(created.body.id)).status === 'synced', 'the self-service copy');

    // Another mailbox of the same organisation cannot see or touch it.
    const enabledBob = await t.client().get('/internal/migrations', internal('bob@second.example.org'));
    expect(enabledBob.body.items.map((m: any) => m.id)).not.toContain(created.body.id);
    for (const [method, path] of [['post', 'run'], ['post', 'cancel'], ['post', 'finish']] as const) {
      expect((await t.client()[method](`/internal/migrations/${created.body.id}/${path}`, {}, internal('bob@second.example.org'))).status).toBe(404);
    }
    expect((await t.client().delete(`/internal/migrations/${created.body.id}`, internal('bob@second.example.org'))).status).toBe(404);
    // Organisation B has not allowed it.
    expect((await t.client().post('/internal/migrations', { source: gmail() }, internal('omar@example.com'))).status).toBe(403);

    const finished = await t.client().post(`/internal/migrations/${created.body.id}/finish`, {}, internal('hana@example.org'));
    expect(finished.body).toMatchObject({ status: 'finished', passwordSet: false });
    const audit = await t.db.auditEvent.findFirst({ where: { action: 'migration.finish', targetId: created.body.id } });
    expect(audit?.actor).toBe('mailbox:hana@example.org');
  });

  it('forgets passwords after 30 idle days and picks up runs whose job was lost', async () => {
    // bob's migration, made by the domain administrator above and never run.
    const open = await t.db.mailMigration.findFirstOrThrow({ where: { mailboxId: bob.id, status: { not: 'finished' } } });
    const old = new Date(Date.now() - 31 * 24 * 3600_000);
    await t.db.mailMigration.update({ where: { id: open.id }, data: { createdAt: old } });
    const runner = t.app.get(MigrationRunner);
    const swept = await runner.sweep();
    expect(swept.forgotten).toBe(1);
    const forgotten = await t.db.mailMigration.findUniqueOrThrow({ where: { id: open.id } });
    expect(forgotten).toMatchObject({ status: 'finished', passwordEnc: null });
    expect(forgotten.lastNote).toMatch(/30 days/);

    const lost = (await owner.post('/migrations', { mailboxId: bob.id, source: gmail(), startNow: false })).body;
    const runId = '99999999-2222-4333-8444-555555555555';
    await t.db.mailMigration.update({ where: { id: lost.id }, data: { status: 'running', currentRunId: runId } });
    await t.db.$executeRaw`UPDATE mail_migrations SET updated_at = now() - interval '1 hour' WHERE id = ${lost.id}::uuid`;
    expect((await runner.sweep()).resumed).toBe(1);
    const resumed = await settle(lost.id);
    expect(resumed.status).toBe('synced');
    expect(agent.bodyFor('POST /sync')?.id).toBe(runId);
  });

  it('removes migrations with their mailbox', async () => {
    const before = await t.db.mailMigration.count({ where: { mailboxId: omar.id } });
    expect(before).toBeGreaterThan(0);
    expect((await owner.delete(`/mailboxes/${omar.id}`)).status).toBe(200);
    expect(await t.db.mailMigration.count({ where: { mailboxId: omar.id } })).toBe(0);
  });
});

describe('moving mail in without the migration agent', () => {
  let t: TestApp;
  afterAll(async () => {
    await t.close();
  });

  it('says it is unavailable instead of failing later', async () => {
    t = await startApp({ REXO_MIGRATION_AGENT_TOKEN: '' });
    const owner = await t.bootstrap();
    const org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.org' })).body;
    const mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', password: 'mailbox-password-1' })).body;
    const res = await owner.post('/migrations/test', { mailboxId: mailbox.id, source: gmail() });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('migration_unavailable');
  });
});
