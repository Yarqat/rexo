import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECK_CACHE_KEY, UpdateCheckService, USER_AGENT } from '../../src/system/update-check.service';
import { type Client, OWNER, startApp, type TestApp } from './harness';

const SHA_OLD = '1'.repeat(40);
const SHA_NEW = '2'.repeat(40);

/**
 * Stands in for api.github.com and raw.githubusercontent.com. Tests set what
 * each path answers (a string body is sent as plain text); every request is kept.
 */
class FakeGitHub {
  server: Server;
  url = '';
  requests: Array<{ method: string; path: string; headers: IncomingMessage['headers'] }> = [];
  routes = new Map<string, { status: number; body: unknown; headers?: Record<string, string> }>();

  constructor() {
    this.server = createServer((req: IncomingMessage, res: ServerResponse) => {
      this.requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers });
      const route = this.routes.get(req.url ?? '') ?? { status: 404, body: { message: 'Not Found' } };
      const text = typeof route.body === 'string';
      res.writeHead(route.status, { 'Content-Type': text ? 'text/plain' : 'application/json', ...(route.headers ?? {}) });
      res.end(text ? route.body : JSON.stringify(route.body));
    });
  }

  release(tag: string): void {
    this.routes.set('/repos/Yarqat/rexo/releases/latest', {
      status: 200,
      body: { tag_name: tag, name: `Rexo ${tag}`, html_url: `https://github.com/Yarqat/rexo/releases/tag/${tag}`, published_at: '2026-12-18T09:00:00Z' },
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

async function waitFor<T>(what: string, check: () => Promise<T | undefined | null | false>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function versionJson(fields: Record<string, unknown>): string {
  return JSON.stringify({ version: '1.2.0', commit: null, ref: 'v1.2.0', source: 'release', signed: true, branch: 'main', repository: 'Yarqat/rexo', updater: 'systemd', ...fields });
}

describe('update checks and updates from the admin panel', () => {
  let t: TestApp;
  let github: FakeGitHub;
  let owner: Client;
  let hostDir: string;
  let requestDir: string;

  beforeAll(async () => {
    github = new FakeGitHub();
    github.release('v1.3.0');
    await github.start();
    hostDir = await mkdtemp(path.join(tmpdir(), 'rexo-host-test-'));
    requestDir = await mkdtemp(path.join(tmpdir(), 'rexo-host-request-test-'));
    await writeFile(path.join(hostDir, 'version.json'), versionJson({}));
    t = await startApp({
      REXO_UPDATE_CHECK: 'on',
      REXO_UPDATE_CHECK_URL: github.url,
      REXO_UPDATE_RAW_URL: github.url,
      REXO_HOST_DIR: hostDir,
      REXO_HOST_REQUEST_DIR: requestDir,
    });
    owner = await t.bootstrap();
  });

  afterAll(async () => {
    await t.close();
    await github.stop();
    await rm(hostDir, { recursive: true, force: true });
    await rm(requestDir, { recursive: true, force: true });
  });

  it('asks GitHub at start with one plain GET and nothing about this server', async () => {
    const version = await waitFor('the first check', async () => {
      const res = await owner.get('/system/version');
      return res.body.checkedAt ? res.body : null;
    });
    expect(version).toMatchObject({
      installed: '1.2.0',
      installedCommit: null,
      installedRef: 'v1.2.0',
      installedSigned: true,
      channel: 'release',
      latest: 'v1.3.0',
      latestVersion: '1.3.0',
      latestCommit: null,
      updateAvailable: true,
      releaseName: 'Rexo v1.3.0',
      releaseUrl: 'https://github.com/Yarqat/rexo/releases/tag/v1.3.0',
      publishedAt: '2026-12-18T09:00:00Z',
      checkError: null,
      automaticCheck: true,
      checksOffOnServer: false,
      oneClickAvailable: true,
      oneClickReason: null,
      oneClickMode: 'systemd',
    });
    expect(github.requests).toHaveLength(1);
    const req = github.requests[0]!;
    expect(req.method).toBe('GET');
    expect(req.path).toBe('/repos/Yarqat/rexo/releases/latest');
    expect(req.headers['user-agent']).toBe(USER_AGENT);
    expect(req.headers.authorization).toBeUndefined();
    expect(req.headers.cookie).toBeUndefined();
    expect(JSON.stringify(req.headers)).not.toContain('mail.example.org');
    expect(JSON.stringify(req.headers)).not.toContain('1.2.0');
  });

  it('reports the running version, commit and channel on /health', async () => {
    const res = await t.client().get('/health');
    expect(res.status).toBe(200);
    // REXO_VERSION from the harness; the channel from version.json (a signed release).
    expect(res.body).toEqual({ status: 'ok', version: 'test-1.2.3', commit: null, channel: 'release' });
  });

  it('never asks again within 6 hours, even when the API restarts', async () => {
    const checks = t.app.get(UpdateCheckService);
    const before = github.requests.length;
    // What a restart does: one look at whether a check is due.
    expect(await checks.tick()).toBeNull();
    expect(github.requests.length).toBe(before);
    expect(await checks.tick(Date.now() + 6 * 60 * 60 * 1000 + 1000)).not.toBeNull();
    expect(github.requests.length).toBe(before + 1);
  });

  it('limits Check now to once a minute', async () => {
    const res = await owner.post('/system/version/check');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(res.body.error.message).toContain('less than a minute ago');
    // A minute later it asks.
    await t.db.$executeRaw`UPDATE settings SET value = jsonb_set(value, '{attemptedAt}', to_jsonb(${new Date(Date.now() - 61_000).toISOString()}::text)) WHERE key = ${CHECK_CACHE_KEY}`;
    github.release('v1.4.0');
    const ok = await owner.post('/system/version/check');
    expect(ok.status).toBe(200);
    expect(ok.body.latest).toBe('v1.4.0');
  });

  it('keeps the last good answer when GitHub asks it to wait or is down', async () => {
    github.routes.set('/repos/Yarqat/rexo/releases/latest', { status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0' } });
    await t.app.get(UpdateCheckService).check();
    let version = (await owner.get('/system/version')).body;
    expect(version.latest).toBe('v1.4.0');
    expect(version.updateAvailable).toBe(true);
    expect(version.checkError).toContain('asked Rexo to wait');
    github.routes.set('/repos/Yarqat/rexo/releases/latest', { status: 502, body: {} });
    await t.app.get(UpdateCheckService).check();
    version = (await owner.get('/system/version')).body;
    expect(version.latest).toBe('v1.4.0');
    expect(version.checkError).toContain('status 502');
    github.release('v1.4.0');
    await t.app.get(UpdateCheckService).check();
    expect((await owner.get('/system/version')).body.checkError).toBeNull();
  });

  it('compares commits on the branch while no release is published, and reads the branch’s VERSION', async () => {
    await writeFile(path.join(hostDir, 'version.json'), versionJson({ version: '1.0.0', commit: SHA_OLD, ref: 'main', source: 'remote', signed: false }));
    github.routes.delete('/repos/Yarqat/rexo/releases/latest');
    github.routes.set('/repos/Yarqat/rexo/commits/main', {
      status: 200,
      body: { sha: SHA_NEW, html_url: `https://github.com/Yarqat/rexo/commit/${SHA_NEW}`, commit: { committer: { date: '2026-12-19T08:00:00Z' } } },
    });
    github.routes.set(`/repos/Yarqat/rexo/compare/${SHA_OLD}...${SHA_NEW}`, {
      status: 200,
      body: { ahead_by: 3, status: 'ahead', html_url: `https://github.com/Yarqat/rexo/compare/${SHA_OLD}...${SHA_NEW}` },
    });
    github.routes.set('/Yarqat/rexo/main/VERSION', { status: 200, body: '1.1.0\n' });
    const before = github.requests.length;
    await t.app.get(UpdateCheckService).check();
    let version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({
      installed: '1.0.0',
      installedCommit: { full: SHA_OLD, short: SHA_OLD.slice(0, 7) },
      installedRef: 'main',
      channel: 'branch',
      latest: SHA_NEW,
      latestCommit: { full: SHA_NEW, short: SHA_NEW.slice(0, 7) },
      latestVersion: '1.1.0',
      updateAvailable: true,
      newChanges: 3,
      releaseUrl: `https://github.com/Yarqat/rexo/compare/${SHA_OLD}...${SHA_NEW}`,
      publishedAt: '2026-12-19T08:00:00Z',
    });
    // The VERSION file: one more plain GET, with the same generic User-Agent and nothing else.
    const raw = github.requests.slice(before).find((r) => r.path === '/Yarqat/rexo/main/VERSION');
    expect(raw?.method).toBe('GET');
    expect(raw?.headers['user-agent']).toBe(USER_AGENT);
    expect(raw?.headers.authorization).toBeUndefined();

    // A server installed before the VERSION file: version.json has only the commit, in "version".
    await writeFile(path.join(hostDir, 'version.json'), versionJson({ version: SHA_OLD, commit: undefined, ref: 'main', source: 'remote', signed: false }));
    version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ installed: null, installedCommit: { full: SHA_OLD }, updateAvailable: true, newChanges: 3, latestVersion: '1.1.0' });

    // At the head of the branch: up to date, even with a higher VERSION there.
    await writeFile(path.join(hostDir, 'version.json'), versionJson({ version: '1.0.0', commit: SHA_NEW, ref: 'main', source: 'remote', signed: false }));
    await t.app.get(UpdateCheckService).check();
    version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ installed: '1.0.0', latest: SHA_NEW, updateAvailable: false, newChanges: 0 });
    expect((await owner.get('/system/update/status')).body.installed).toBe(`1.0.0+${SHA_NEW.slice(0, 7)}`);

    // The VERSION file cannot be read: only the version shown is lost, never the check.
    github.routes.delete('/Yarqat/rexo/main/VERSION');
    await t.app.get(UpdateCheckService).check();
    version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ checkError: null, latestVersion: null, latest: SHA_NEW });

    await writeFile(path.join(hostDir, 'version.json'), versionJson({}));
    github.release('v1.4.0');
  });

  it('lets the owner turn the automatic check off', async () => {
    const res = await owner.request('PUT', '/system/version/settings', { body: { automaticCheck: false } });
    expect(res.status).toBe(200);
    expect(res.body.automaticCheck).toBe(false);
    expect(res.body.nextCheckAt).toBeNull();
    const before = github.requests.length;
    expect(await t.app.get(UpdateCheckService).tick(Date.now() + 7 * 60 * 60 * 1000)).toBeNull();
    expect(github.requests.length).toBe(before);
    const on = await owner.request('PUT', '/system/version/settings', { body: { automaticCheck: true } });
    expect(on.body.automaticCheck).toBe(true);
    const bad = await owner.request('PUT', '/system/version/settings', { body: { automaticCheck: 'yes' } });
    expect(bad.status).toBe(400);
  });

  it('shows the version to organisation administrators, but only the owner updates', async () => {
    const org = (await owner.get('/organizations')).body.items[0];
    const created = await owner.post('/admins', { email: 'ada@example.org', name: 'Ada', password: 'org-admin-password-1', roles: [{ role: 'org_admin', organizationId: org.id }] });
    expect(created.status).toBe(201);
    const ada = t.client();
    expect((await ada.login('ada@example.org', 'org-admin-password-1')).status).toBe(200);
    expect((await ada.get('/system/version')).status).toBe(200);
    expect((await ada.get('/system/update/status')).status).toBe(403);
    expect((await ada.post('/system/update', { currentPassword: 'org-admin-password-1' })).status).toBe(403);
    expect((await ada.post('/system/version/check')).status).toBe(403);
    expect((await t.client().get('/system/version')).status).toBe(401);
  });

  it('starts an update only with the password, from a browser session, and only one at a time', async () => {
    expect((await owner.get('/system/update/status')).body).toMatchObject({ state: 'idle', log: [], installed: '1.2.0' });

    const noPassword = await owner.post('/system/update', {});
    expect(noPassword.status).toBe(400);
    const wrong = await owner.post('/system/update', { currentPassword: 'not-the-password' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.fields.currentPassword).toBeTruthy();
    const noCsrf = await owner.post('/system/update', { currentPassword: OWNER.password }, { csrf: false });
    expect(noCsrf.status).toBe(403);
    // Nothing more than the password is accepted: no version, no ref.
    const extra = await owner.post('/system/update', { currentPassword: OWNER.password, ref: 'evil' });
    expect(extra.status).toBe(400);
    const token = (await owner.post('/api-tokens', { name: 'script', currentPassword: OWNER.password }, { allowSecrets: true })).body.token;
    const script = t.client();
    script.bearer = token;
    const byToken = await script.post('/system/update', { currentPassword: OWNER.password });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.code).toBe('session_required');
    expect(await readdir(requestDir)).toEqual([]);

    const started = await owner.post('/system/update', { currentPassword: OWNER.password });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(started.body).toMatchObject({ state: 'requested', requestedBy: OWNER.email });
    expect(await readdir(requestDir)).toEqual(['update-request']);
    const request = JSON.parse(await readFile(path.join(requestDir, 'update-request'), 'utf8'));
    expect(Object.keys(request).sort()).toEqual(['request', 'requestedAt', 'requestedBy']);
    expect(request).toMatchObject({ request: 'update', requestedBy: OWNER.email });

    const again = await owner.post('/system/update', { currentPassword: OWNER.password });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('update_running');

    const audit = await t.db.auditEvent.findFirst({ where: { action: 'system.update_requested' } });
    expect(audit).toMatchObject({ actor: OWNER.email, details: { from: '1.2.0' } });
    const event = await t.db.event.findFirst({ where: { type: 'system.update_requested' } });
    expect(event?.data).toMatchObject({ from: '1.2.0', requestedBy: OWNER.email });
  });

  it('follows the host through running to the outcome, with the end of the log', async () => {
    // The host picks the request up: removes it and says it is running.
    await unlink(path.join(requestDir, 'update-request'));
    const startedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    await writeFile(
      path.join(hostDir, 'update-status.json'),
      JSON.stringify({ state: 'running', from: 'v1.2.0', to: null, startedAt, finishedAt: null, message: 'Updating.' }),
    );
    const lines = Array.from({ length: 260 }, (_, i) => `step ${i}`);
    await writeFile(path.join(hostDir, 'update.log'), `${lines.join('\n')}\n`);
    let status = (await owner.get('/system/update/status')).body;
    expect(status).toMatchObject({ state: 'running', from: 'v1.2.0', startedAt });
    expect(status.log).toHaveLength(200);
    expect(status.log[199]).toBe('step 259');
    expect((await owner.post('/system/update', { currentPassword: OWNER.password })).status).toBe(409);

    await writeFile(
      path.join(hostDir, 'update-status.json'),
      JSON.stringify({ state: 'rolled-back', from: 'v1.2.0', to: 'v1.4.0', startedAt, finishedAt: startedAt, message: 'Went back to v1.2.0.' }),
    );
    status = (await owner.get('/system/update/status')).body;
    expect(status).toMatchObject({ state: 'rolled-back', to: 'v1.4.0', message: 'Went back to v1.2.0.' });

    // A "running" that stopped reporting hours ago is not running any more.
    const old = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    await t.db.setting.update({ where: { key: 'system.update_request' }, data: { value: { requestedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(), requestedBy: OWNER.email } } });
    await writeFile(path.join(hostDir, 'update-status.json'), JSON.stringify({ state: 'running', from: 'v1.2.0', startedAt: old }));
    status = (await owner.get('/system/update/status')).body;
    expect(status.state).toBe('failed');
    expect(status.message).toContain('stopped reporting');
  });

  it('says how to turn it on where the host side is missing', async () => {
    await writeFile(path.join(hostDir, 'version.json'), versionJson({ updater: 'none' }));
    let version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ oneClickAvailable: false, oneClickReason: 'no_scheduler' });
    let res = await owner.post('/system/update', { currentPassword: OWNER.password });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('neither systemd');

    await unlink(path.join(hostDir, 'version.json'));
    version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ installed: 'test-1.2.3', installedRef: null, oneClickAvailable: false, oneClickReason: 'not_installed' });
    res = await owner.post('/system/update', { currentPassword: OWNER.password });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('updates_unavailable');
    expect(res.body.error.message).toContain('Run sudo rexo update on the server once');
  });
});

describe('with REXO_UPDATE_CHECK=off', () => {
  let t: TestApp;
  let github: FakeGitHub;
  let owner: Client;

  beforeAll(async () => {
    github = new FakeGitHub();
    github.release('v9.9.9');
    await github.start();
    t = await startApp({ REXO_UPDATE_CHECK: 'off', REXO_UPDATE_CHECK_URL: github.url });
    owner = await t.bootstrap();
  });

  afterAll(async () => {
    await t.close();
    await github.stop();
  });

  it('never asks GitHub, and the panel cannot turn it on', async () => {
    const version = (await owner.get('/system/version')).body;
    expect(version).toMatchObject({ checksOffOnServer: true, automaticCheck: false, nextCheckAt: null, latest: null, updateAvailable: false });
    expect((await owner.post('/system/version/check')).status).toBe(409);
    expect((await owner.request('PUT', '/system/version/settings', { body: { automaticCheck: true } })).status).toBe(409);
    expect(await t.app.get(UpdateCheckService).tick(Date.now() + 24 * 60 * 60 * 1000)).toBeNull();
    expect(github.requests).toHaveLength(0);
  });
});
