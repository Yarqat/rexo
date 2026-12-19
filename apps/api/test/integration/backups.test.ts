import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BackupsRunner } from '../../src/backups/backups.runner';
import { BACKUP_AGENT_TOKEN, FakeBackupAgent, FakeMigrationAgent, MIGRATION_AGENT_TOKEN, until } from './fake-agents';
import { type Client, startApp, type TestApp, verifyDomain } from './harness';

const SECRET = 'storage-secret-access-key-WXYZ';

const s3 = (over: Record<string, unknown> = {}) => ({
  storage: 's3',
  provider: 'aws',
  endpoint: 's3.eu-central-1.amazonaws.com',
  bucket: 'rexo-backups',
  prefix: 'server1',
  region: 'eu-central-1',
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: SECRET,
  ...over,
});

/** Remote backups: settings, secrets, runs, schedule, restore of one mailbox, with restic's agent replaced by a fake. */
describe('remote backups', () => {
  let t: TestApp;
  let backupAgent: FakeBackupAgent;
  let migrationAgent: FakeMigrationAgent;
  let owner: Client;
  let orgAdmin: Client;
  let mailbox: { id: string; address: string; domainId: string };
  let repositoryPassword: string;

  const put = (client: Client, body: unknown) => client.request('PUT', '/backups/config', { body });
  const run = async (id: string) => (await t.db.backupRun.findUniqueOrThrow({ where: { id } }));
  const settle = async (id: string) => {
    await until(async () => ['succeeded', 'failed'].includes((await run(id)).status), `backup run ${id}`);
    return (await owner.get('/backups/runs')).body.items.find((r: any) => r.id === id);
  };
  const latestRun = async (kind: string) => t.db.backupRun.findFirstOrThrow({ where: { kind }, orderBy: { createdAt: 'desc' } });

  beforeAll(async () => {
    BackupsRunner.pollMs = 20;
    BackupsRunner.busyWaitMs = 40;
    backupAgent = new FakeBackupAgent();
    migrationAgent = new FakeMigrationAgent();
    await Promise.all([backupAgent.start(), migrationAgent.start()]);
    t = await startApp({
      REXO_BACKUP_AGENT_URL: backupAgent.url,
      REXO_BACKUP_AGENT_TOKEN: BACKUP_AGENT_TOKEN,
      REXO_MIGRATION_AGENT_URL: migrationAgent.url,
      REXO_MIGRATION_AGENT_TOKEN: MIGRATION_AGENT_TOKEN,
    });
    owner = await t.bootstrap();
    const org = (await owner.get('/organizations')).body.items[0].id;
    const domain = (await owner.post('/domains', { organizationId: org, name: 'example.org' })).body;
    await verifyDomain(t, owner, domain);
    mailbox = (await owner.post('/mailboxes', { domainId: domain.id, localPart: 'hana', password: 'mailbox-password-1' })).body;
    await owner.post('/admins', { email: 'orgadmin@example.org', name: 'Org admin', password: 'org-admin-pass-1', roles: [{ role: 'org_admin', organizationId: org }] });
    orgAdmin = t.client();
    expect((await orgAdmin.login('orgadmin@example.org', 'org-admin-pass-1')).status).toBe(200);
  });
  afterAll(async () => {
    await t.close();
    await Promise.all([backupAgent.stop(), migrationAgent.stop()]);
  });

  it('is for the server owner only', async () => {
    for (const [method, path] of [['GET', '/backups'], ['GET', '/backups/runs'], ['GET', '/backups/snapshots'], ['POST', '/backups/run'], ['POST', '/backups/check'], ['DELETE', '/backups/config']]) {
      expect((await orgAdmin.request(method as string, path as string, method === 'POST' ? { body: {} } : {})).status, `${method} ${path}`).toBe(403);
    }
    expect((await put(orgAdmin, s3())).status).toBe(403);
    expect((await orgAdmin.post('/backups/restore-mailbox', { snapshotId: 'abcdef01', mailboxId: mailbox.id })).status).toBe(403);
  });

  it('starts out not set up', async () => {
    const res = await owner.get('/backups');
    expect(res.body).toMatchObject({ available: true, config: null, lastSuccessAt: null, nextRunAt: null, warning: null });
    expect((await owner.post('/backups/run')).status).toBe(404);
  });

  it('refuses storage details that could not work', async () => {
    const res = await put(owner, s3({ endpoint: 'http://s3.example.com', bucket: 'Bad_Bucket', prefix: '../x', accessKeyId: '' }));
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['accessKeyId', 'bucket', 'endpoint', 'prefix']);
    const sftp = await put(owner, { storage: 'sftp', provider: 'sftp', sftpHost: 'localhost', sftpUser: 'root;x', sftpPath: '../etc' });
    expect(Object.keys(sftp.body.error.fields).sort()).toEqual(['sftpHost', 'sftpPath', 'sftpUser']);
    const missing = await put(owner, s3({ secretAccessKey: undefined }));
    expect(missing.body.error.fields.secretAccessKey).toBeDefined();
    expect(await t.db.backupConfig.count()).toBe(0);
  });

  it('saves S3 settings, shows the repository password once and connects', async () => {
    const res = await put(owner, s3());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    repositoryPassword = res.body.repositoryPassword;
    expect(repositoryPassword).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(res.body.config).toMatchObject({
      storage: 's3',
      endpoint: 's3.eu-central-1.amazonaws.com',
      secretAccessKeySet: true,
      secretAccessKeyLast4: 'WXYZ',
      repositoryAddress: 's3:https://s3.eu-central-1.amazonaws.com/rexo-backups/server1',
      scheduleEnabled: true,
      keepDaily: 7,
    });
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    const stored = await t.db.backupConfig.findFirstOrThrow();
    expect(stored.secretAccessKeyEnc).toMatch(/^v1\./);
    expect(stored.repositoryPasswordEnc).not.toContain(repositoryPassword);

    const connect = await latestRun('connect');
    expect((await settle(connect.id)).status).toBe('succeeded');
    const sent = backupAgent.bodyFor('POST /jobs');
    expect(sent).toMatchObject({ kind: 'init', repository: { type: 's3', bucket: 'rexo-backups', secretAccessKey: SECRET, password: repositoryPassword } });

    // Never shown again, and nothing secret in the overview, audit log or events.
    const overview = await owner.get('/backups');
    expect(overview.body.config.connectedAt).not.toBeNull();
    for (const text of [JSON.stringify(overview.body), JSON.stringify(await t.db.auditEvent.findMany()), JSON.stringify(await t.db.event.findMany())]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(repositoryPassword);
    }
    expect(overview.body.nextRunAt).not.toBeNull();
  });

  it('keeps the saved secret when it is left out, and the repository password cannot be replaced', async () => {
    const res = await put(owner, s3({ secretAccessKey: undefined, keepDaily: 14, scheduleHour: 4 }));
    expect(res.status).toBe(200);
    expect(res.body.repositoryPassword).toBeNull();
    expect(res.body.config).toMatchObject({ secretAccessKeySet: true, keepDaily: 14, scheduleHour: 4 });
    const replace = await put(owner, s3({ repositoryPassword: 'another-password-123' }));
    expect(replace.status).toBe(400);
    expect(replace.body.error.fields.repositoryPassword).toBeDefined();
    await settle((await latestRun('connect')).id);
  });

  it('makes a backup on request and records it', async () => {
    const res = await owner.post('/backups/run');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'backup', trigger: 'manual', status: 'queued' });
    expect((await owner.post('/backups/run')).body.error?.code ?? 'ok').toMatch(/backup_running|ok/);
    const done = await settle(res.body.id);
    expect(done).toMatchObject({ status: 'succeeded', snapshotId: 'abcdef0123456789abcdef', filesNew: 12, bytesAdded: 4096, totalBytes: 99999 });
    expect(backupAgent.bodyFor('POST /jobs')).toMatchObject({ kind: 'backup', retention: { daily: 14, weekly: 4, monthly: 6 } });
    const overview = (await owner.get('/backups')).body;
    expect(overview.lastSuccessAt).not.toBeNull();
    expect(overview.warning).toBeNull();
    const completed = await t.db.event.findMany({ where: { type: 'backup.completed' } });
    expect(completed.length).toBe(1);
  });

  it('reports a failed backup with an event and a warning', async () => {
    backupAgent.nextOutcome = 'failed';
    backupAgent.nextDetail = 'The storage refused the access keys. Check the key ID, the secret and that the key may use this bucket.';
    const res = await owner.post('/backups/run');
    const done = await settle(res.body.id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/refused the access keys/);
    const failed = await t.db.event.findMany({ where: { type: 'backup.failed' } });
    expect(failed.at(-1)?.data).toMatchObject({ runId: res.body.id, kind: 'backup' });
    expect((await owner.get('/backups')).body.warning).toMatch(/The last backup failed/);
    backupAgent.nextOutcome = 'finished';
    backupAgent.nextDetail = '';
  });

  it('checks the repository', async () => {
    const res = await owner.post('/backups/check');
    expect((await settle(res.body.id)).status).toBe('succeeded');
    expect(backupAgent.bodyFor('POST /jobs')?.kind).toBe('check');
  });

  it('starts the daily backup once its time has come, and only once a day', async () => {
    const runner = t.app.get(BackupsRunner);
    const early = new Date();
    early.setUTCHours(4, 29, 0, 0);
    expect(await runner.tick(early)).toBeNull();
    const late = new Date(early);
    late.setUTCHours(4, 31, 0, 0);
    const first = await runner.tick(late);
    expect(first).toMatchObject({ kind: 'backup', trigger: 'schedule' });
    expect(await runner.tick(new Date(late.getTime() + 60_000))).toBeNull();
    expect((await settle(first?.id as string)).status).toBe('succeeded');
    await put(owner, s3({ secretAccessKey: undefined, scheduleEnabled: false }));
    await settle((await latestRun('connect')).id);
    const tomorrow = new Date(late.getTime() + 24 * 3600_000);
    expect(await runner.tick(tomorrow)).toBeNull();
    expect((await owner.get('/backups')).body).toMatchObject({ nextRunAt: null });
  });

  it('lists the snapshots in the storage', async () => {
    const res = await owner.get('/backups/snapshots');
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toEqual({ id: 'abcdef0123456789', shortId: 'abcdef01', time: '2026-12-10T02:30:00Z', totalBytes: 123456 });
  });

  it('restores one mailbox into a new folder without touching the rest', async () => {
    const bad = await owner.post('/backups/restore-mailbox', { snapshotId: 'latest;rm', mailboxId: mailbox.id });
    expect(bad.status).toBe(400);
    const res = await owner.post('/backups/restore-mailbox', { snapshotId: 'abcdef01', mailboxId: mailbox.id });
    expect(res.status).toBe(200);
    const done = await settle(res.body.id);
    expect(done).toMatchObject({ status: 'succeeded', mailboxAddress: 'hana@example.org' });
    expect(done.restoreFolder).toMatch(/^Restored \d{4}-\d{2}-\d{2} /);
    expect(backupAgent.bodyFor('POST /jobs')).toMatchObject({ kind: 'restore', snapshot: 'abcdef01', maildir: `${mailbox.domainId}/${mailbox.id}/` });
    expect(migrationAgent.bodyFor('POST /import')).toMatchObject({ id: res.body.id, user: 'hana@example.org', path: res.body.id, folder: done.restoreFolder });
    expect(backupAgent.deletedRestores).toContain(res.body.id);
    expect((await t.db.event.findMany({ where: { type: 'backup.restored' } })).length).toBe(1);
  });

  it('makes an SSH key for SFTP and remembers the server fingerprint after connecting', async () => {
    const res = await put(owner, { storage: 'sftp', provider: 'sftp', sftpHost: 'backup.example.com', sftpPort: 2222, sftpUser: 'rexo', sftpPath: '/srv/rexo' });
    expect(res.status).toBe(200);
    expect(res.body.repositoryPassword).toBeNull();
    expect(res.body.config).toMatchObject({
      storage: 'sftp',
      sshPublicKey: 'ssh-ed25519 AAAAC3NzaFAKE rexo-backup',
      sftpHostKnown: false,
      secretAccessKeySet: false,
      repositoryAddress: 'sftp:rexo@backup.example.com:/srv/rexo',
      connectedAt: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('OPENSSH PRIVATE KEY');
    await settle((await latestRun('connect')).id);
    expect(backupAgent.bodyFor('POST /jobs')).toMatchObject({ kind: 'init', repository: { type: 'sftp', port: 2222, knownHosts: '' } });
    expect(backupAgent.bodyFor('POST /jobs')?.repository.privateKey).toContain('OPENSSH PRIVATE KEY');
    const after = (await owner.get('/backups')).body.config;
    expect(after.sftpHostKnown).toBe(true);
    // The next run sends the saved fingerprint, so a changed server is noticed.
    const check = await owner.post('/backups/check');
    await settle(check.body.id);
    expect(backupAgent.bodyFor('POST /jobs')?.repository.knownHosts).toContain('ssh-ed25519');
    const calls = backupAgent.calls.filter((c) => c === 'POST /ssh-key').length;
    await put(owner, { storage: 'sftp', provider: 'sftp', sftpHost: 'backup.example.com', sftpPort: 2222, sftpUser: 'rexo', sftpPath: '/srv/rexo' });
    expect(backupAgent.calls.filter((c) => c === 'POST /ssh-key').length).toBe(calls);
    await settle((await latestRun('connect')).id);
  });

  it('stops remote backups without deleting anything from the storage', async () => {
    expect((await owner.delete('/backups/config')).status).toBe(200);
    expect((await owner.get('/backups')).body.config).toBeNull();
    expect(await t.db.backupRun.count()).toBeGreaterThan(0);
  });

  it('accepts an existing repository password when setting up again', async () => {
    const res = await put(owner, s3({ repositoryPassword }));
    expect(res.status).toBe(200);
    expect(res.body.repositoryPassword).toBeNull();
    await settle((await latestRun('connect')).id);
    expect(backupAgent.bodyFor('POST /jobs')?.repository.password).toBe(repositoryPassword);
  });
});
