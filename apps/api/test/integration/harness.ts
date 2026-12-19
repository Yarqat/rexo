import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { expect, inject } from 'vitest';
import { AppModule } from '../../src/app.module';
import { APP_OPTIONS, configureApp } from '../../src/app.setup';
import { setLogSilent } from '../../src/common/logger';
import { type AppConfig, loadConfig } from '../../src/config/config';
import { DnsLookupError, DnsResolver, type MxAnswer } from '../../src/domains/dns-resolver';

const run = promisify(execFile);
const API_ROOT = path.resolve(__dirname, '../..');

export const BOOTSTRAP_TOKEN = 'test-bootstrap-token-0123456789abcdef';
export const QUEUE_AGENT_TOKEN = 'test-queue-agent-token';
export const HOSTNAME = 'mail.example.org';
export const PUBLIC_IP = '203.0.113.25';
export const OWNER = { name: 'Olive Owner', email: 'owner@example.org', password: 'correct-horse-battery-1' };

/** Stands in for DNS. Tests publish records here; nothing leaves the machine. */
export class FakeDns {
  txtRecords = new Map<string, string[]>();
  mxRecords = new Map<string, MxAnswer[]>();
  aRecords = new Map<string, string[]>();
  aaaaRecords = new Map<string, string[]>();
  ptrRecords = new Map<string, string[]>();
  /** Names whose lookup should fail as if DNS timed out. */
  failing = new Set<string>();

  private check(name: string): void {
    if (this.failing.has(name)) throw new DnsLookupError(name, 'ETIMEOUT');
  }
  async txt(name: string): Promise<string[]> {
    this.check(name);
    return this.txtRecords.get(name) ?? [];
  }
  async mx(name: string): Promise<MxAnswer[]> {
    this.check(name);
    return this.mxRecords.get(name) ?? [];
  }
  async a(name: string): Promise<string[]> {
    this.check(name);
    return this.aRecords.get(name) ?? [];
  }
  async aaaa(name: string): Promise<string[]> {
    this.check(name);
    return this.aaaaRecords.get(name) ?? [];
  }
  async ptr(ip: string): Promise<string[]> {
    this.check(ip);
    return this.ptrRecords.get(ip) ?? [];
  }
}

/** A stand-in for the Postfix queue agent that follows CONTRACTS.md section 6. */
export class FakeQueueAgent {
  server: Server;
  url = '';
  messages: Array<Record<string, unknown>> = [];
  calls: string[] = [];
  flushed = 0;

  constructor() {
    this.server = createServer((req, res) => this.handle(req, res));
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${QUEUE_AGENT_TOKEN}`) return send(401, { error: 'unauthorized' });
    const url = req.url ?? '';
    this.calls.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url === '/queue') return send(200, this.messages);
    if (req.method === 'POST' && url === '/queue/flush') {
      this.flushed += 1;
      return send(200, { ok: true });
    }
    const retry = /^\/queue\/([A-F0-9]{6,20})\/retry$/.exec(url);
    if (req.method === 'POST' && retry) {
      return this.messages.some((m) => m.queue_id === retry[1]) ? send(200, { ok: true }) : send(404, { error: 'not found' });
    }
    const del = /^\/queue\/([A-F0-9]{6,20})$/.exec(url);
    if (req.method === 'DELETE' && del) {
      const before = this.messages.length;
      this.messages = this.messages.filter((m) => m.queue_id !== del[1]);
      return before === this.messages.length ? send(404, { error: 'not found' }) : send(200, { ok: true });
    }
    return send(400, { error: 'bad request' });
  }

  private port = 0;

  /** Starting again after stop() reuses the port, as a restarted container would keep its address. */
  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
  setCookies: string[];
}

export interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  /** false: do not send X-Rexo-CSRF. A string: send that value instead of the cookie's. */
  csrf?: boolean | string;
  /** Skip the check that no secret-looking value is in the response (token creation). */
  allowSecrets?: boolean;
  /** Simulated client address (the app trusts X-Forwarded-For from loopback). */
  ip?: string;
}

// Things that must never appear in any response: password hashes, stored
// hashes of tokens, TOTP seeds, private keys.
const SECRET_PATTERNS = [
  /\$argon2/i,
  /\$2[aby]\$\d\d\$/,
  /BLF-CRYPT/,
  /passwordHash|password_hash|tokenHash|token_hash|csrfHash|totpSecret|recoveryCodeHashes|privateKey/i,
  /BEGIN (RSA )?PRIVATE KEY/,
];

/** One browser (cookie jar) or one script (bearer token) talking to the API over real HTTP. */
export class Client {
  cookies = new Map<string, string>();
  bearer: string | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly defaultIp: string | null = null,
  ) {}

  async request<T = any>(method: string, route: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.bearer) headers.Authorization = `Bearer ${this.bearer}`;
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const csrf = options.csrf ?? true;
    if (typeof csrf === 'string') headers['X-Rexo-CSRF'] = csrf;
    else if (csrf && this.cookies.has('rexo_csrf')) headers['X-Rexo-CSRF'] = this.cookies.get('rexo_csrf') ?? '';
    const ip = options.ip ?? this.defaultIp;
    if (ip) headers['X-Forwarded-For'] = ip;

    const response = await fetch(`${this.baseUrl}/api/v1${route}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'manual',
    });
    const setCookies = response.headers.getSetCookie();
    for (const line of setCookies) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /Expires=Thu, 01 Jan 1970/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    if (!options.allowSecrets) {
      for (const pattern of SECRET_PATTERNS) {
        expect(text, `${method} ${route} leaked something matching ${pattern}`).not.toMatch(pattern);
      }
    }
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { status: response.status, body: body as T, headers: response.headers, setCookies };
  }

  get<T = any>(route: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('GET', route, options);
  }
  post<T = any>(route: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('POST', route, { ...options, body: body ?? {} });
  }
  patch<T = any>(route: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', route, { ...options, body: body ?? {} });
  }
  delete<T = any>(route: string, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', route, options);
  }

  async login(email: string, password: string, totp?: string): Promise<ApiResponse> {
    return this.post('/auth/login', { email, password, ...(totp ? { totp } : {}) });
  }
}

export interface TestApp {
  app: NestExpressApplication;
  config: AppConfig;
  baseUrl: string;
  /** Superuser-free connection as the API's own role, for looking at tables and views. */
  db: PrismaClient;
  /** Connection as the read-only mail role, to prove what Postfix and Dovecot can see. */
  mailDb: PrismaClient;
  redis: Redis;
  dns: FakeDns;
  queueAgent: FakeQueueAgent;
  dkimDir: string;
  /** The file Dovecot would write its quota figures to. Absent until a test writes it. */
  usageFile: string;
  /** mail-ops: where the API writes Rspamd's held-mail domain list in this test. */
  mailOpsDir: string;
  /**
   * Writes the file the way the Dovecot container does: `doveadm -f json quota get -A`
   * output, to a temporary name, then renamed into place. `usedKib` is per address.
   */
  writeUsage(usedKib: Record<string, number>, options?: { ageMinutes?: number; extraRows?: unknown[] }): Promise<void>;
  client(ip?: string): Client;
  /** Runs first-time setup and returns a signed-in owner browser. */
  bootstrap(): Promise<Client>;
  close(): Promise<void>;
}

export type ConfigOverrides = Record<string, string>;

export interface StartOptions {
  /** Providers to replace (e.g. a stand-in directory or network policy). */
  providers?: Array<{ provide: unknown; useValue: unknown }>;
}

let redisDbCounter = 0;

/** Creates an empty database owned by the API's role and runs the real migrations into it. */
export async function createDatabase(): Promise<{ databaseUrl: string; mailDatabaseUrl: string }> {
  const services = inject('services');
  const dbName = `rexo_t_${randomBytes(6).toString('hex')}`;
  const pg = `127.0.0.1:${services.pgPort}`;
  await run(path.join(services.pgBin, 'psql'), [
    '-h', '127.0.0.1', '-p', String(services.pgPort), '-U', 'postgres', '-d', 'postgres',
    '-v', 'ON_ERROR_STOP=1', '-qAtc', `CREATE DATABASE ${dbName} OWNER rexo_app`,
  ]);
  const databaseUrl = `postgresql://rexo_app:app-test@${pg}/${dbName}`;
  // The same command the container runs at start, not a shortcut.
  await run(path.join(API_ROOT, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  });
  return { databaseUrl, mailDatabaseUrl: `postgresql://rexo_mail:mail-test@${pg}/${dbName}` };
}

/** A Redis logical database nobody else in this run is using, emptied. */
export function nextRedisUrl(): string {
  const services = inject('services');
  const poolId = Number(process.env.VITEST_POOL_ID ?? '1');
  redisDbCounter += 1;
  const redisDb = ((poolId - 1) * 8 + (redisDbCounter - 1)) % 64;
  return `redis://127.0.0.1:${services.redisPort}/${redisDb}`;
}

export async function startApp(overrides: ConfigOverrides = {}, options: StartOptions = {}): Promise<TestApp> {
  setLogSilent(true);
  const { databaseUrl, mailDatabaseUrl } = await createDatabase();

  // A Redis database of its own per app, so parallel files and several apps in one file never share counters.
  const redisUrl = nextRedisUrl();
  const redis = new Redis(redisUrl);
  await redis.flushdb();

  const queueAgent = new FakeQueueAgent();
  await queueAgent.start();
  const dkimDir = await mkdtemp(path.join(tmpdir(), 'rexo-dkim-test-'));
  const usageDir = await mkdtemp(path.join(tmpdir(), 'rexo-usage-test-'));
  const usageFile = path.join(usageDir, 'usage.json');
  const mailOpsDir = await mkdtemp(path.join(tmpdir(), 'rexo-mailops-test-'));

  const config = loadConfig({
    NODE_ENV: 'test',
    REXO_HOSTNAME: HOSTNAME,
    REXO_VERSION: 'test-1.2.3',
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    REXO_SECRET_KEY: 'ab'.repeat(32),
    REXO_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
    REXO_QUEUE_AGENT_TOKEN: QUEUE_AGENT_TOKEN,
    REXO_QUEUE_AGENT_URL: queueAgent.url,
    RSPAMD_CONTROLLER_PASSWORD: 'rspamd-test',
    REXO_ANTIVIRUS: '0',
    REXO_DKIM_DIR: dkimDir,
    REXO_USAGE_FILE: usageFile,
    // Look at the file on every request, so a test sees its own change at once.
    REXO_USAGE_RECHECK_SECONDS: '0',
    REXO_DKIM_MAP_DIR: '/var/lib/rexo/dkim',
    REXO_PUBLIC_IP: PUBLIC_IP,
    // Closed local ports: these services are not running in tests.
    REXO_POSTFIX_ADDR: '127.0.0.1:1',
    REXO_DOVECOT_ADDR: '127.0.0.1:1',
    REXO_CLAMAV_ADDR: '127.0.0.1:1',
    REXO_RSPAMD_URL: 'http://127.0.0.1:1',
    // High enough that ordinary tests never trip them; the tests about limits lower them.
    REXO_RATE_LIMIT_IP_PER_MINUTE: '100000',
    REXO_RATE_LIMIT_TOKEN_PER_MINUTE: '100000',
    REXO_RATE_LIMIT_AUTH_PER_MINUTE: '100000',
    // mail-ops: no agent unless a test starts a fake one; maps go to a temp dir.
    REXO_MAILOPS_AGENT_URL: 'http://127.0.0.1:1',
    REXO_MAILOPS_DIR: mailOpsDir,
    // updates: GitHub is never asked unless a test turns the check on and
    // points it at a stand-in (see system.test.ts).
    REXO_UPDATE_CHECK: 'off',
    REXO_UPDATE_CHECK_URL: 'http://127.0.0.1:1',
    REXO_UPDATE_RAW_URL: 'http://127.0.0.1:1',
    // Release news sign-ups go nowhere unless a test points them at a stand-in.
    REXO_NEWS_URL: 'http://127.0.0.1:1',
    // Setup checklist: the port 25 and certificate probes reach closed local
    // ports unless a test starts stand-ins (see setup-checklist.test.ts).
    REXO_SETUP_SMTP_PROBE: '127.0.0.1:1',
    REXO_SETUP_TLS_ADDR: '127.0.0.1:1',
    REXO_SETUP_PROBE_TIMEOUT_MS: '1000',
    ...overrides,
  });

  const dns = new FakeDns();
  let builder = Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(DnsResolver)
    .useValue(dns);
  for (const p of options.providers ?? []) builder = builder.overrideProvider(p.provide).useValue(p.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ ...APP_OPTIONS, logger: false });
  configureApp(app, config);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const mailDb = new PrismaClient({ datasources: { db: { url: mailDatabaseUrl } } });

  const testApp: TestApp = {
    app,
    config,
    baseUrl,
    db,
    mailDb,
    redis,
    dns,
    queueAgent,
    dkimDir,
    usageFile,
    mailOpsDir,
    writeUsage: async (usedKib, options = {}) => {
      const rows: unknown[] = [];
      for (const [username, kib] of Object.entries(usedKib)) {
        rows.push({ username, 'quota name': 'User quota', type: 'STORAGE', value: String(kib), limit: '-', '%': '0' });
        rows.push({ username, 'quota name': 'User quota', type: 'MESSAGE', value: '999999', limit: '-', '%': '0' });
      }
      rows.push(...(options.extraRows ?? []));
      const tmp = `${usageFile}.tmp`;
      await writeFile(tmp, JSON.stringify(rows));
      await rename(tmp, usageFile);
      if (options.ageMinutes !== undefined) {
        const when = new Date(Date.now() - options.ageMinutes * 60 * 1000);
        await utimes(usageFile, when, when);
      }
    },
    client: (ip) => new Client(baseUrl, ip ?? null),
    bootstrap: async () => {
      const owner = new Client(baseUrl);
      const res = await owner.post('/setup/bootstrap', {
        token: BOOTSTRAP_TOKEN,
        name: OWNER.name,
        email: OWNER.email,
        password: OWNER.password,
        organizationName: 'Example Org',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return owner;
    },
    close: async () => {
      await app.close();
      await Promise.all([db.$disconnect(), mailDb.$disconnect()]);
      await redis.flushdb();
      await redis.quit();
      await queueAgent.stop();
      await rm(dkimDir, { recursive: true, force: true });
      await rm(usageDir, { recursive: true, force: true });
      await rm(mailOpsDir, { recursive: true, force: true });
    },
  };
  return testApp;
}

/**
 * Adds a domain that still waits for its TXT proof. The server owner's own
 * domains are verified the moment they are added, so when the client is the
 * owner the row is put back to pending: what an organisation administrator's
 * new domain looks like, or one added before owners skipped the proof.
 */
export async function addPendingDomain(
  t: TestApp,
  client: Client,
  body: Record<string, unknown>,
): Promise<{ id: string; name: string; verificationToken: string; organizationId: string }> {
  const res = await client.post('/domains', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  if (res.body.verifiedAt !== null) await t.db.domain.update({ where: { id: res.body.id }, data: { verifiedAt: null } });
  return { ...res.body, status: 'pending', verifiedAt: null };
}

/** Publishes the ownership record in the fake DNS and verifies the domain. */
export async function verifyDomain(t: TestApp, client: Client, domain: { id: string; name: string; verificationToken: string }): Promise<void> {
  t.dns.txtRecords.set(`_rexo-verify.${domain.name}`, [`rexo-verify=${domain.verificationToken}`]);
  const res = await client.post(`/domains/${domain.id}/verify`);
  expect(res.status).toBe(200);
  expect(res.body.verified).toBe(true);
}
