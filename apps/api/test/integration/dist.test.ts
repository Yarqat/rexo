import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BOOTSTRAP_TOKEN, createDatabase, nextRedisUrl } from './harness';

/**
 * Runs the compiled program (`node dist/main.js`), which is what the
 * container starts, instead of the in-process app the other files use.
 * The `test` script builds first, so `dist` is always current.
 */
const API_ROOT = path.resolve(__dirname, '../..');
const MAIN = path.join(API_ROOT, 'dist', 'main.js');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function runToExit(env: Record<string, string>): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH ?? '', ...env }, cwd: API_ROOT });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const guard = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.once('exit', (code) => {
      clearTimeout(guard);
      resolve({ code, stderr, stdout });
    });
  });
}

describe('the compiled program', () => {
  const children: ChildProcess[] = [];
  const dirs: string[] = [];

  afterAll(async () => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('has been built', () => {
    expect(existsSync(MAIN), 'run "pnpm build" (the test script does) before these tests').toBe(true);
  });

  it('refuses to start without configuration, naming what is missing and showing no secrets or stack trace', async () => {
    const result = await runToExit({});
    expect(result.code).toBe(78);
    expect(result.stderr).toContain('Rexo API cannot start because its configuration is not valid');
    for (const name of ['REXO_HOSTNAME', 'DATABASE_URL', 'REDIS_URL', 'REXO_SECRET_KEY', 'REXO_QUEUE_AGENT_TOKEN']) {
      expect(result.stderr).toContain(`${name} is missing.`);
    }
    expect(result.stderr).not.toMatch(/\n\s+at /);
  });

  it('refuses a bad secret key without echoing it', async () => {
    const result = await runToExit({
      REXO_HOSTNAME: 'mail.example.org',
      DATABASE_URL: 'postgresql://rexo_app:database-password-value@127.0.0.1:1/rexo',
      REDIS_URL: 'redis://127.0.0.1:1',
      REXO_SECRET_KEY: 'not-hex-and-too-short',
      REXO_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
      REXO_QUEUE_AGENT_TOKEN: 'queue-token',
    });
    expect(result.code).toBe(78);
    expect(result.stderr).toContain('REXO_SECRET_KEY must be exactly 64 hexadecimal characters.');
    expect(result.stderr + result.stdout).not.toContain('not-hex-and-too-short');
    expect(result.stderr + result.stdout).not.toContain('database-password-value');
  });

  it('starts, serves health and the full OpenAPI document, and stops cleanly on SIGTERM', async () => {
    const { databaseUrl } = await createDatabase();
    const port = await freePort();
    const dkimDir = await mkdtemp(path.join(tmpdir(), 'rexo-dkim-dist-'));
    dirs.push(dkimDir);
    const child = spawn(process.execPath, [MAIN], {
      cwd: API_ROOT,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'production',
        PORT: String(port),
        REXO_HOSTNAME: 'mail.example.org',
        REXO_VERSION: 'dist-test',
        DATABASE_URL: databaseUrl,
        REDIS_URL: nextRedisUrl(),
        REXO_SECRET_KEY: 'cd'.repeat(32),
        REXO_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
        REXO_QUEUE_AGENT_TOKEN: 'queue-token',
        REXO_DKIM_DIR: dkimDir,
      },
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

    const base = `http://127.0.0.1:${port}/api/v1`;
    const deadline = Date.now() + 30000;
    let health: Response | null = null;
    while (Date.now() < deadline && child.exitCode === null) {
      health = await fetch(`${base}/health`).catch(() => null);
      if (health?.ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(health?.status, output).toBe(200);
    expect(await health?.json()).toEqual({ status: 'ok', commit: null, channel: 'branch', version: 'dist-test' });
    expect(output).toContain('Rexo API is listening.');

    const setup = (await (await fetch(`${base}/setup/status`)).json()) as { needsSetup: boolean };
    expect(setup).toEqual({ needsSetup: true });

    // In the compiled build the schemas come from the DTO classes themselves.
    const doc = (await (await fetch(`${base}/openapi.json`)).json()) as {
      openapi: string;
      paths: Record<string, Record<string, { requestBody?: unknown; responses: Record<string, { content?: Record<string, { schema: { $ref?: string } }> }> }>>;
      components: { schemas: Record<string, { properties?: Record<string, { type?: unknown }>; required?: string[] }> };
    };
    expect(doc.openapi).toBe('3.1.0');
    const schemas = doc.components.schemas;
    for (const name of ['OrganizationDto', 'DomainDto', 'MailboxDto', 'AliasDto', 'AdminDto', 'ApiTokenDto', 'DnsHealthDto', 'DnsRecordDto', 'AuditEventDto', 'StatsOverviewDto', 'ServiceStatusDto', 'MeDto', 'CreateMailboxDto', 'CreateDomainDto', 'BootstrapDto', 'LoginDto', 'Error']) {
      expect(Object.keys(schemas), `schema ${name}`).toContain(name);
    }
    expect(Object.keys(schemas.MailboxDto?.properties ?? {}).sort()).toEqual(
      [
        'address',
        'canLogin',
        'canReceive',
        'canSend',
        'createdAt',
        'displayName',
        'domainId',
        'encryption',
        'id',
        'localPart',
        'loginImap',
        'loginSmtp',
        'loginWebmail',
        'quotaMb',
        'usageUpdatedAt',
        'usedMb',
      ].sort(),
    );
    expect(schemas.CreateMailboxDto?.required?.sort()).toEqual(['domainId', 'localPart', 'password']);
    expect(schemas.StatsOverviewDto?.properties?.queueSize?.type).toEqual(['number', 'null']);
    // Usage can be unknown, and the document says so.
    expect(schemas.MailboxDto?.properties?.usedMb?.type).toEqual(['number', 'null']);
    expect(schemas.StatsOverviewDto?.properties?.storageUsedMb?.type).toEqual(['number', 'null']);
    expect(Object.keys(schemas.StatsOverviewDto?.properties ?? {})).toContain('usageUpdatedAt');

    // Deleting never removes mail, and the document says that too.
    for (const route of ['/api/v1/mailboxes/{id}', '/api/v1/domains/{id}']) {
      const operation = doc.paths[route]?.delete as { description?: string; summary?: string } | undefined;
      const text = `${operation?.summary ?? ''} ${operation?.description ?? ''}`.replace(/\s+/g, ' ');
      expect(text, route).toMatch(/stays on the server's disk/);
      expect(text, route).toContain('/var/vmail');
    }
    expect(Object.keys(schemas.DeletedMailboxDto?.properties ?? {}).sort()).toEqual(['mailKeptOnDisk', 'maildir', 'message', 'ok']);
    expect(Object.keys(schemas.DeletedDomainDto?.properties ?? {}).sort()).toEqual(['mailKeptOnDisk', 'mailboxesDeleted', 'maildir', 'message', 'ok']);
    // Forwarding to other servers follows the organisation's switch, and the document says so.
    const createAlias = doc.paths['/api/v1/aliases']?.post as { description?: string; summary?: string } | undefined;
    const aliasText = `${createAlias?.summary ?? ''} ${createAlias?.description ?? ''}`.replace(/\s+/g, ' ');
    expect(aliasText).toMatch(/Allow forwarding to other servers/);
    expect(aliasText).toContain('422 `forwarding_disabled`');
    const destinationsDoc = (schemas.CreateAliasDto?.properties?.destinations as { description?: string } | undefined)?.description ?? '';
    expect(destinationsDoc.replace(/\s+/g, ' ')).toMatch(/forwarding switch/);
    expect(doc.paths['/api/v1/organizations/{id}/mail-settings']?.patch).toBeTruthy();
    expect(JSON.stringify(doc.paths)).not.toContain('/internal/mail-rules');
    expect(doc.paths['/api/v1/mailboxes']?.post?.requestBody).toBeTruthy();
    expect(doc.paths['/api/v1/domains/{id}']?.get?.responses['200']?.content?.['application/json']?.schema.$ref).toBe('#/components/schemas/DomainDto');
    expect(JSON.stringify(doc)).not.toContain('"nullable"');

    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    child.kill('SIGTERM');
    const code = await Promise.race([exited, new Promise<string>((r) => setTimeout(() => r('still running'), 10000))]);
    expect(code).not.toBe('still running');
    // No password, token or key in anything the process wrote.
    for (const secret of [BOOTSTRAP_TOKEN, 'cd'.repeat(32), 'app-test', 'queue-token']) expect(output).not.toContain(secret);
  });
});
