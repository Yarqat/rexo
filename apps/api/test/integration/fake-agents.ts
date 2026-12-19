import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MIGRATION_AGENT_TOKEN = 'test-migration-agent-token-0123456789';
export const BACKUP_AGENT_TOKEN = 'test-backup-agent-token-0123456789';

type Json = Record<string, any>;

/** A small JSON HTTP server with a bearer token, like the container agents. */
abstract class FakeAgent {
  server: Server;
  url = '';
  calls: string[] = [];
  bodies: Json[] = [];

  constructor(private readonly token: string) {
    this.server = createServer((req, res) => void this.receive(req, res));
  }

  private async receive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${this.token}`) return send(401, { error: { code: 'unauthorized', message: 'no' } });
    const body = text ? (JSON.parse(text) as Json) : {};
    this.calls.push(`${req.method} ${req.url}`);
    this.bodies.push(body);
    const [status, reply] = this.handle(req.method ?? 'GET', req.url ?? '/', body);
    send(status, reply);
  }

  abstract handle(method: string, url: string, body: Json): [number, unknown];

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  bodyFor(call: string): Json | undefined {
    const index = this.calls.lastIndexOf(call);
    return index === -1 ? undefined : this.bodies[index];
  }
}

export interface FakeJob {
  id: string;
  kind: string;
  state: string;
  detail: string;
  partial: boolean;
  sourceMessages: number | null;
  copiedMessages: number;
  /** GETs before it ends by itself. */
  pollsLeft: number;
  /** How it ends when pollsLeft reaches 0. */
  outcome: 'finished' | 'failed';
  result?: Json;
}

/** Stands in for deployment/dovecot/migration-agent.py. */
export class FakeMigrationAgent extends FakeAgent {
  jobs = new Map<string, FakeJob>();
  /** What the next jobs do. */
  nextOutcome: 'finished' | 'failed' = 'finished';
  nextDetail = '';
  nextPolls = 1;
  /** Answer 429 this many times before accepting a copy. */
  busy = 0;
  /** encrypted-storage: the key secret each mailbox's Dovecot keys are protected with. */
  cryptKeys = new Map<string, string>();
  /** encrypted-storage: answer key requests with an error. */
  cryptDown = false;
  /** encrypted-storage: what /crypt/scan reports as stored unencrypted. */
  unencrypted = 12;

  constructor() {
    super(MIGRATION_AGENT_TOKEN);
  }

  handle(method: string, url: string, body: Json): [number, unknown] {
    if (method === 'POST' && url === '/test') {
      if (body.source?.host === 'private.example.net') {
        return [400, { error: { code: 'invalid_request', message: 'This name points to a private or local address, which cannot be used.', fields: { 'source.host': 'This name points to a private or local address, which cannot be used.' } } }];
      }
      if (body.source?.password === 'wrong-password') return [200, { ok: false, message: 'The old server refused the user name or password. Many providers need an app password here.' }];
      return [200, { ok: true, folders: [{ name: 'INBOX', messages: 40 }, { name: '[Gmail]/Sent Mail', messages: 10 }] }];
    }
    if (method === 'POST' && (url === '/sync' || url === '/import')) {
      if (url === '/sync' && this.busy > 0) {
        this.busy -= 1;
        return [429, { error: { code: 'busy', message: 'The server is already copying mail for other mailboxes.' } }];
      }
      const existing = this.jobs.get(body.id);
      if (existing) return [200, existing];
      const job: FakeJob = {
        id: body.id,
        kind: url === '/sync' ? 'sync' : 'import',
        state: 'running',
        detail: '',
        partial: false,
        sourceMessages: 50,
        copiedMessages: 0,
        pollsLeft: this.nextPolls,
        outcome: this.nextOutcome,
      };
      this.jobs.set(body.id, job);
      return [202, job];
    }
    // encrypted-storage: Dovecot's user keys, one key secret per mailbox.
    if (method === 'POST' && (url === '/crypt/keys' || url === '/crypt/replace-keys')) {
      if (!/^[0-9a-f]{64}$/.test(String(body.key))) return [400, { error: { code: 'invalid_request', message: 'bad key' } }];
      if (this.cryptDown) return [502, { error: { code: 'crypt_failed', message: 'Dovecot could not create the keys: test failure' } }];
      const existing = this.cryptKeys.get(body.user);
      if (url === '/crypt/keys' && existing && existing !== body.key) {
        return [409, { error: { code: 'keys_exist', message: 'This mailbox already has encryption keys that were made with another secret.' } }];
      }
      this.cryptKeys.set(body.user, body.key);
      return [200, url === '/crypt/keys' ? { ok: true } : { ok: true, foldersNotRenewed: [] }];
    }
    if (method === 'POST' && url === '/crypt/scan') {
      return [200, { plain: this.unencrypted, encrypted: 3 }];
    }
    if (method === 'POST' && url === '/crypt/encrypt') {
      if (this.cryptKeys.get(body.user) !== body.key) return [400, { error: { code: 'invalid_request', message: 'wrong key' } }];
      const existing = this.jobs.get(body.id);
      if (existing) return [200, existing];
      const job: FakeJob = {
        id: body.id,
        kind: 'encrypt',
        state: 'running',
        detail: '',
        partial: false,
        sourceMessages: this.unencrypted,
        copiedMessages: 0,
        pollsLeft: this.nextPolls,
        outcome: this.nextOutcome,
      };
      this.jobs.set(body.id, job);
      return [202, job];
    }
    const match = /^\/jobs\/([0-9a-f-]+)$/.exec(url);
    if (match) {
      const job = this.jobs.get(match[1] as string);
      if (!job) return [404, { error: { code: 'job_not_found', message: 'There is no job with that id.' } }];
      if (method === 'DELETE') {
        if (job.state === 'running') {
          job.state = 'cancelled';
          job.detail = 'Stopped on request.';
        }
        return [200, job];
      }
      if (job.state === 'running') {
        job.copiedMessages += 25;
        job.pollsLeft -= 1;
        if (job.pollsLeft <= 0) {
          job.state = job.outcome;
          job.detail = job.outcome === 'failed' ? this.nextDetail || 'The old server refused the user name or password.' : this.nextDetail;
        }
      }
      return [200, job];
    }
    return [404, { error: { code: 'not_found', message: 'No such endpoint.' } }];
  }
}

/** Stands in for deployment/backup/backup-agent.py. */
export class FakeBackupAgent extends FakeAgent {
  jobs = new Map<string, FakeJob>();
  nextOutcome: 'finished' | 'failed' = 'finished';
  nextDetail = '';
  deletedRestores: string[] = [];

  constructor() {
    super(BACKUP_AGENT_TOKEN);
  }

  handle(method: string, url: string, body: Json): [number, unknown] {
    if (method === 'POST' && url === '/ssh-key') {
      return [200, { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n-----END OPENSSH PRIVATE KEY-----\n', publicKey: 'ssh-ed25519 AAAAC3NzaFAKE rexo-backup' }];
    }
    if (method === 'POST' && url === '/snapshots') {
      if (body.repository?.password === 'not-the-password') return [502, { error: { code: 'repository_unavailable', message: 'The repository password does not open this repository.' } }];
      return [200, { snapshots: [{ id: 'abcdef0123456789', shortId: 'abcdef01', time: '2026-12-10T02:30:00Z', totalBytes: 123456, paths: [] }] }];
    }
    if (method === 'POST' && url === '/jobs') {
      const existing = this.jobs.get(body.id);
      if (existing) return [200, existing];
      const failed = this.nextOutcome === 'failed';
      const result: Json = { knownHosts: body.repository?.type === 'sftp' ? 'backup.example.com ssh-ed25519 AAAAC3NzaHOST' : null };
      if (body.kind === 'backup' && !failed) Object.assign(result, { snapshotId: 'abcdef0123456789abcdef', filesNew: 12, bytesAdded: 4096, totalBytes: 99999 });
      if (body.kind === 'restore' && !failed) result.path = body.id;
      const job: FakeJob = {
        id: body.id,
        kind: body.kind,
        state: 'running',
        detail: '',
        partial: false,
        sourceMessages: null,
        copiedMessages: 0,
        pollsLeft: 1,
        outcome: this.nextOutcome,
        result,
      };
      this.jobs.set(body.id, job);
      return [202, job];
    }
    const match = /^\/jobs\/([0-9a-f-]+)$/.exec(url);
    if (match && method === 'GET') {
      const job = this.jobs.get(match[1] as string);
      if (!job) return [404, { error: { code: 'job_not_found', message: 'no' } }];
      if (job.state === 'running') {
        job.pollsLeft -= 1;
        if (job.pollsLeft <= 0) {
          job.state = job.outcome === 'finished' ? 'succeeded' : 'failed';
          job.detail = job.outcome === 'failed' ? this.nextDetail || 'The storage refused the access keys.' : this.nextDetail;
        }
      }
      return [200, { ...job }];
    }
    const restore = /^\/restore\/([0-9a-f-]+)$/.exec(url);
    if (restore && method === 'DELETE') {
      this.deletedRestores.push(restore[1] as string);
      return [200, { ok: true }];
    }
    return [404, { error: { code: 'not_found', message: 'No such endpoint.' } }];
  }
}

export async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
