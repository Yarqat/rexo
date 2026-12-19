import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';

/**
 * Starts one throwaway PostgreSQL and one throwaway Redis for the whole test
 * run, on random local ports in a temp directory, and stops and deletes them
 * afterwards. Docker is not needed. Each integration file then creates its
 * own database inside this PostgreSQL (see harness.ts).
 */

const run = promisify(execFile);

export interface TestServices {
  pgBin: string;
  pgPort: number;
  redisPort: number;
}

declare module 'vitest' {
  export interface ProvidedContext {
    services: TestServices;
  }
}

function findPgBin(): string | null {
  const candidates = [
    process.env.REXO_TEST_PG_BIN,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/usr/local/opt/postgresql@17/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
  ].filter((c): c is string => Boolean(c));
  return candidates.find((dir) => existsSync(path.join(dir, 'initdb'))) ?? null;
}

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

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`${what} did not start within ${timeoutMs} ms.`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function stop(child: ChildProcess | null, signal: NodeJS.Signals): Promise<void> {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill(signal);
  });
}

/**
 * CI (.github/workflows/ci.yml) runs PostgreSQL and Redis as containers and
 * says where with REXO_TEST_PG_HOST/REXO_TEST_PG_PORT (trust authentication,
 * superuser "postgres") and REXO_TEST_REDIS_PORT (64 databases). Then only
 * psql is needed here, and nothing is started or stopped.
 */
async function useExternalServices(project: TestProject): Promise<(() => Promise<void>) | null> {
  const pgPort = Number(process.env.REXO_TEST_PG_PORT ?? '');
  const redisPort = Number(process.env.REXO_TEST_REDIS_PORT ?? '');
  if (!pgPort || !redisPort) return null;
  if ((process.env.REXO_TEST_PG_HOST ?? '127.0.0.1') !== '127.0.0.1') {
    throw new Error('REXO_TEST_PG_HOST must be 127.0.0.1: the tests connect to that address.');
  }
  const candidates = [process.env.REXO_TEST_PG_BIN, '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'].filter(
    (c): c is string => Boolean(c),
  );
  const pgBin = candidates.find((dir) => existsSync(path.join(dir, 'psql')));
  if (!pgBin) throw new Error('psql was not found. Install the PostgreSQL client or set REXO_TEST_PG_BIN.');
  const psql = (sql: string): Promise<unknown> =>
    run(path.join(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', sql]);
  await waitFor(async () => {
    await psql('SELECT 1');
    return true;
  }, 'PostgreSQL');
  await psql(
    "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_app') THEN CREATE ROLE rexo_app LOGIN PASSWORD 'app-test' CREATEDB; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') THEN CREATE ROLE rexo_mail LOGIN PASSWORD 'mail-test'; END IF; END $$",
  );
  project.provide('services', { pgBin, pgPort, redisPort });
  return async () => undefined;
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const external = await useExternalServices(project);
  if (external) return external;
  const pgBin = findPgBin();
  if (!pgBin) {
    throw new Error(
      'PostgreSQL binaries were not found. Install PostgreSQL 17 or set REXO_TEST_PG_BIN to the directory that holds initdb.',
    );
  }

  const root = await mkdtemp(path.join(tmpdir(), 'rexo-api-test-'));
  const pgData = path.join(root, 'pg');
  let postgres: ChildProcess | null = null;
  let redis: ChildProcess | null = null;

  const teardown = async (): Promise<void> => {
    // SIGINT is PostgreSQL's "fast shutdown": disconnect clients and stop.
    await Promise.all([stop(postgres, 'SIGINT'), stop(redis, 'SIGTERM')]);
    await rm(root, { recursive: true, force: true });
  };
  // If the runner dies without calling teardown, do not leave servers behind.
  const emergency = (): void => {
    postgres?.kill('SIGKILL');
    redis?.kill('SIGKILL');
  };
  process.once('exit', emergency);

  try {
    await run(path.join(pgBin, 'initdb'), ['-D', pgData, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    const pgPort = await freePort();
    postgres = spawn(
      path.join(pgBin, 'postgres'),
      [
        '-D', pgData,
        '-p', String(pgPort),
        '-c', 'listen_addresses=127.0.0.1',
        // No socket file: its path would be too long inside a temp directory.
        '-c', 'unix_socket_directories=',
        '-c', 'fsync=off',
        '-c', 'synchronous_commit=off',
        '-c', 'full_page_writes=off',
        '-c', 'max_connections=200',
      ],
      { stdio: 'ignore' },
    );
    const psql = (sql: string): Promise<unknown> =>
      run(path.join(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', sql]);
    await waitFor(async () => {
      await psql('SELECT 1');
      return true;
    }, 'PostgreSQL');

    // The same two roles the real deployment has: the API's, which owns the
    // schema, and the read-only one Postfix and Dovecot use.
    await psql("CREATE ROLE rexo_app LOGIN PASSWORD 'app-test' CREATEDB");
    await psql("CREATE ROLE rexo_mail LOGIN PASSWORD 'mail-test'");

    const redisPort = await freePort();
    redis = spawn(
      'redis-server',
      ['--port', String(redisPort), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--databases', '64', '--dir', root],
      { stdio: 'ignore' },
    );
    const redisProcess = redis;
    await waitFor(
      () =>
        new Promise<boolean>((resolve) => {
          if (redisProcess.exitCode !== null) return resolve(false);
          const socket = connect(redisPort, '127.0.0.1');
          socket.once('connect', () => {
            socket.destroy();
            resolve(true);
          });
          socket.once('error', () => resolve(false));
        }),
      'Redis',
    );

    project.provide('services', { pgBin, pgPort, redisPort });
  } catch (err) {
    await teardown();
    throw err;
  }

  return async () => {
    process.removeListener('exit', emergency);
    await teardown();
  };
}
