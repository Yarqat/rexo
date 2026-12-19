import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The Python side in the Postfix container: the mail-ops agent and the
 * report spool, run for real with python3 against fake Postfix commands.
 */

const POSTFIX_DIR = path.resolve(__dirname, '../../../../../deployment/postfix');
const AGENT = path.join(POSTFIX_DIR, 'mailops-agent.py');
const SPOOL = path.join(POSTFIX_DIR, 'report-spool.py');
const TOKEN = 'unit-test-agent-token-123';

function hasPython(): boolean {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

interface Agent {
  url: string;
  proc: ChildProcess;
}

function script(file: string, body: string): string {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

async function startAgent(dir: string, extraEnv: Record<string, string> = {}): Promise<Agent> {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    REXO_QUEUE_AGENT_TOKEN: TOKEN,
    REXO_MAILOPS_BIND: '127.0.0.1',
    REXO_MAILOPS_PORT: '0',
    REXO_MAILOPS_DIR: path.join(dir, 'state'),
    REXO_POSTQUEUE_BIN: script(path.join(bin, 'postqueue'), `cat "${dir}/queue.jsonl"`),
    REXO_POSTSUPER_BIN: script(
      path.join(bin, 'postsuper'),
      `if [ -f "${dir}/held/$2" ]; then rm "${dir}/held/$2"; if [ "$1" = "-H" ]; then echo "postsuper: Released from hold: 1 message" >&2; else echo "postsuper: Deleted: 1 message" >&2; fi; else if [ "$1" = "-H" ]; then echo "postsuper: Released from hold: 0 messages" >&2; else echo "postsuper: Deleted: 0 messages" >&2; fi; fi`,
    ),
    REXO_POSTCAT_BIN: script(path.join(bin, 'postcat'), `[ -f "${dir}/held/$3" ] || exit 1; cat "${dir}/held/$3"`),
    REXO_POSTFIX_BIN: script(path.join(bin, 'postfix'), `echo "$@" >> "${dir}/postfix.calls"`),
    REXO_SENDMAIL_BIN: script(path.join(bin, 'sendmail'), `echo "$@" > "${dir}/sendmail.args"; cat > "${dir}/sendmail.msg"`),
    ...extraEnv,
  };
  mkdirSync(path.join(dir, 'held'), { recursive: true });
  writeFileSync(path.join(dir, 'queue.jsonl'), '');
  const proc = spawn('python3', ['-I', AGENT], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`agent did not start: ${out}`)), 10_000);
    proc.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const match = /listening on ([\d.]+):(\d+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[2]}`);
      }
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
  });
  return { url, proc };
}

function call(agent: Agent, method: string, route: string, body?: unknown, token = TOKEN): Promise<Response> {
  return fetch(`${agent.url}${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe.skipIf(!hasPython())('mail-ops agent (Python, in the Postfix container)', () => {
  let dir: string;
  let agent: Agent;
  let openAgent: Agent;
  let smtp: Server;
  let smtpPort = 0;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'rexo-mailops-agent-'));
    agent = await startAgent(path.join(dir, 'a'));
    openAgent = await startAgent(path.join(dir, 'b'), { REXO_MAILOPS_ALLOW_PRIVATE_RELAY: '1' });
    // A relay that speaks just enough SMTP and offers no STARTTLS.
    smtp = createServer((socket) => {
      socket.write('220 relay.example.net ESMTP\r\n');
      socket.on('data', (data) => {
        const line = data.toString();
        if (/^EHLO/i.test(line)) socket.write('250-relay.example.net\r\n250 AUTH PLAIN\r\n');
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('502 no\r\n');
      });
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    smtpPort = (smtp.address() as { port: number }).port;
  });

  afterAll(async () => {
    agent?.proc.kill();
    openAgent?.proc.kill();
    await new Promise<void>((resolve) => smtp.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers /health without a token and refuses everything else without one', async () => {
    expect((await fetch(`${agent.url}/health`)).status).toBe(200);
    expect((await call(agent, 'GET', '/relay', undefined, 'wrong-token')).status).toBe(401);
    expect((await call(agent, 'GET', '/reports', undefined, '')).status).toBe(401);
  });

  it('writes the relay maps root-only, domains first, keyed so passwords never cross domains', async () => {
    const res = await call(agent, 'PUT', '/relay', {
      relays: [
        { match: '*', host: 'smtp.Relay.example.net', port: 587, tls: 'starttls', username: 'server-user', password: 'server pass 1' },
        { match: 'example.org', host: 'smtp.example.net', port: 465, tls: 'tls', username: 'org-user', password: 'p@ss:word' },
        { match: 'other.example.com', host: '203.0.113.10', port: 2525, tls: 'starttls', username: null, password: null },
      ],
    });
    expect(res.status).toBe(200);
    const { hash } = (await res.json()) as { hash: string };
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const relayDir = path.join(dir, 'a', 'state', 'relay');
    expect(statSync(relayDir).mode & 0o777).toBe(0o700);
    for (const file of ['transport.regexp', 'sasl_passwd', 'applied.sha256']) {
      expect(statSync(path.join(relayDir, file)).mode & 0o777, file).toBe(0o600);
    }
    const transport = readFileSync(path.join(relayDir, 'transport.regexp'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    expect(transport).toEqual([
      '/@example\\.org$/ rexo-relay-tls:[smtp.example.net]:465',
      '/@other\\.example\\.com$/ rexo-relay:[203.0.113.10]:2525',
      '/./ rexo-relay:[smtp.relay.example.net]:587',
    ]);
    const passwords = readFileSync(path.join(relayDir, 'sasl_passwd'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    expect(passwords.sort()).toEqual(['@example.org org-user:p@ss:word', '[smtp.relay.example.net]:587 server-user:server pass 1']);
    expect(readFileSync(path.join(dir, 'a', 'postfix.calls'), 'utf8')).toContain('reload');
    const current = (await (await call(agent, 'GET', '/relay')).json()) as { hash: string };
    expect(current.hash).toBe(hash);
  });

  it('routes only a campaign sending domain through its provider (send through)', async () => {
    const res = await call(agent, 'PUT', '/relay', {
      relays: [
        { match: '*', host: 'smtp.relay.example.net', port: 587, tls: 'starttls', username: 'server-user', password: 'server-pass-1' },
        { match: 'example.org', host: 'smtp.example.net', port: 465, tls: 'tls', username: 'org-user', password: 'org-pass' },
        { match: 'news.example.org', host: 'smtp.eu.mailgun.org', port: 587, tls: 'starttls', username: 'postmaster@news.example.org', password: 'mg-secret' },
      ],
    });
    expect(res.status).toBe(200);
    const relayDir = path.join(dir, 'a', 'state', 'relay');
    const lines = readFileSync(path.join(relayDir, 'transport.regexp'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    // Postfix regexp tables: first match wins, case-insensitive.
    const route = (sender: string): string | null => {
      for (const line of lines) {
        const m = /^\/(.*)\/ (\S+)$/.exec(line);
        if (m && new RegExp(m[1] as string, 'i').test(sender)) return m[2] as string;
      }
      return null;
    };
    expect(route('bounces+0123abcd@news.example.org')).toBe('rexo-relay:[smtp.eu.mailgun.org]:587');
    expect(route('Bounces+SYSTEM@NEWS.example.org')).toBe('rexo-relay:[smtp.eu.mailgun.org]:587');
    // Everyday mail of the parent domain keeps its own route; nothing else is caught by the provider line.
    expect(route('hana@example.org')).toBe('rexo-relay-tls:[smtp.example.net]:465');
    expect(route('x@sub.news.example.org')).toBe('rexo-relay:[smtp.relay.example.net]:587');
    expect(route('x@news.example.org.evil.test')).toBe('rexo-relay:[smtp.relay.example.net]:587');
    const passwords = readFileSync(path.join(relayDir, 'sasl_passwd'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    // Keyed by the sending domain, so smtp_sender_dependent_authentication picks the provider's sign-in.
    expect(passwords).toContain('@news.example.org postmaster@news.example.org:mg-secret');
  });

  it('refuses relay settings that could add lines to a map', async () => {
    const bad = [
      { match: 'example.org\n/./ smtp:', host: 'smtp.example.net', port: 587, tls: 'starttls' },
      { match: 'example.org', host: 'smtp.example.net', port: 587, tls: 'starttls', username: 'u', password: 'line\nbreak' },
      { match: 'example.org', host: 'smtp.example.net', port: 587, tls: 'starttls', username: 'a:b', password: 'x' },
      { match: 'example.org', host: 'smtp example.net', port: 587, tls: 'starttls' },
      { match: 'example.org', host: 'smtp.example.net', port: '587', tls: 'starttls' },
      { match: 'example.org', host: 'smtp.example.net', port: 587, tls: 'none' },
      { match: 'example.org', host: '::1', port: 587, tls: 'starttls' },
    ];
    for (const relay of bad) {
      const res = await call(agent, 'PUT', '/relay', { relays: [relay] });
      expect(res.status, JSON.stringify(relay)).toBe(400);
    }
    const twice = await call(agent, 'PUT', '/relay', {
      relays: [
        { match: '*', host: 'a.example.net', port: 25, tls: 'starttls' },
        { match: '*', host: 'b.example.net', port: 25, tls: 'starttls' },
      ],
    });
    expect(twice.status).toBe(400);
  });

  it('serves spooled reports by id and deletes them', async () => {
    const spool = path.join(dir, 'a', 'state', 'reports', 'new');
    mkdirSync(spool, { recursive: true });
    writeFileSync(path.join(spool, '1765411200000-0123456789abcdef.dmarc'), 'Delivered-To: dmarc-reports@example.org\r\n\r\nx');
    writeFileSync(path.join(spool, 'not-a-report.txt'), 'x');
    const list = (await (await call(agent, 'GET', '/reports')).json()) as Array<{ id: string; kind: string }>;
    expect(list).toEqual([{ id: '1765411200000-0123456789abcdef.dmarc', kind: 'dmarc', size: 44, receivedAt: 1765411200000 }]);
    const one = await call(agent, 'GET', '/reports/1765411200000-0123456789abcdef.dmarc');
    expect(await one.text()).toContain('Delivered-To');
    expect((await call(agent, 'GET', '/reports/..%2f..%2fetc%2fpasswd')).status).toBe(400);
    expect((await call(agent, 'GET', '/reports/not-a-report.txt')).status).toBe(400);
    expect((await call(agent, 'DELETE', '/reports/1765411200000-0123456789abcdef.dmarc')).status).toBe(200);
    expect(readdirSync(spool)).toEqual(['not-a-report.txt']);
  });

  it('lists, shows, releases and deletes held messages', async () => {
    const base = path.join(dir, 'a');
    writeFileSync(
      path.join(base, 'queue.jsonl'),
      [
        JSON.stringify({ queue_name: 'hold', queue_id: 'ABC123DEF', sender: 's@example.net', recipients: [{ address: 'hana@example.org' }] }),
        JSON.stringify({ queue_name: 'deferred', queue_id: 'FFF000111', sender: 'x@example.net', recipients: [] }),
        JSON.stringify({ queue_name: 'hold', queue_id: 'ABC123DE0', sender: 's@example.net', recipients: [] }),
      ].join('\n'),
    );
    writeFileSync(path.join(base, 'held', 'ABC123DEF'), 'Subject: spam\r\n\r\nbody');
    writeFileSync(path.join(base, 'held', 'ABC123DE0'), 'Subject: spam 2\r\n\r\nbody');
    const held = (await (await call(agent, 'GET', '/hold')).json()) as Array<{ queue_id: string }>;
    expect(held.map((h) => h.queue_id)).toEqual(['ABC123DEF', 'ABC123DE0']);
    expect(await (await call(agent, 'GET', '/hold/ABC123DEF')).text()).toContain('Subject: spam');
    expect((await call(agent, 'GET', '/hold/abc;rm')).status).toBe(400);
    expect((await call(agent, 'POST', '/hold/ABC123DEF/release')).status).toBe(200);
    expect((await call(agent, 'POST', '/hold/ABC123DEF/release')).status).toBe(404);
    expect((await call(agent, 'DELETE', '/hold/ABC123DE0')).status).toBe(200);
    expect((await call(agent, 'DELETE', '/hold/ABC123DE0')).status).toBe(404);
    expect((await call(agent, 'GET', '/hold/ABC123DE0')).status).toBe(404);
  });

  it('hands a message to sendmail with the options ended before the addresses', async () => {
    const res = await call(agent, 'POST', '/send', {
      from: 'postmaster@example.org',
      to: ['hana@example.org'],
      message: 'Subject: Summary\nFrom: postmaster@example.org\n\nHello\n',
    });
    expect(res.status).toBe(200);
    expect(readFileSync(path.join(dir, 'a', 'sendmail.args'), 'utf8').trim()).toBe('-i -f postmaster@example.org -- hana@example.org');
    expect(readFileSync(path.join(dir, 'a', 'sendmail.msg'), 'utf8')).toContain('Hello');
    for (const body of [
      { from: '-oQ/tmp@example.org', to: ['hana@example.org'], message: 'Subject: x\n\nx' },
      { from: 'postmaster@example.org', to: ['-t'], message: 'Subject: x\n\nx' },
      { from: 'postmaster@example.org', to: ['hana@example.org'], message: 'no headers here' },
    ]) {
      expect((await call(agent, 'POST', '/send', body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('refuses to test a relay on a private address', async () => {
    const res = await call(agent, 'POST', '/relay/test', { host: '127.0.0.1', port: smtpPort, tls: 'starttls', from: 'postmaster@example.org', to: 'hana@example.org' });
    expect(await res.json()).toMatchObject({ ok: false, stage: 'connect', message: expect.stringMatching(/private address/) });
  });

  it('reports where a relay test stopped', async () => {
    const noTls = await call(openAgent, 'POST', '/relay/test', { host: '127.0.0.1', port: smtpPort, tls: 'starttls', from: 'postmaster@example.org', to: 'hana@example.org' });
    expect(await noTls.json()).toMatchObject({ ok: false, stage: 'tls', message: expect.stringMatching(/STARTTLS/) });
    const closed = await call(openAgent, 'POST', '/relay/test', { host: '127.0.0.1', port: 1, tls: 'starttls', from: 'postmaster@example.org', to: 'hana@example.org' });
    expect(await closed.json()).toMatchObject({ ok: false, stage: 'connect' });
  });
});

describe.skipIf(!hasPython())('report spool (Postfix pipe)', () => {
  let dir: string;
  const run = (kind: string, input: Buffer | string) =>
    spawnSync('python3', ['-I', SPOOL, kind], { input, env: { REXO_REPORT_SPOOL: dir, PATH: process.env.PATH ?? '' } });

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'rexo-spool-'));
    mkdirSync(path.join(dir, 'new'));
    mkdirSync(path.join(dir, 'tmp'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('stores a report under a name the agent accepts, private to its user', () => {
    const result = run('dmarc', 'Subject: report\r\n\r\nbody');
    expect(result.status).toBe(0);
    const files = readdirSync(path.join(dir, 'new'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{13}-[0-9a-f]{16}\.dmarc$/);
    expect(statSync(path.join(dir, 'new', files[0] as string)).mode & 0o777).toBe(0o600);
    expect(readdirSync(path.join(dir, 'tmp'))).toEqual([]);
  });

  it('refuses unknown kinds, drops oversized mail and defers when the spool is full', () => {
    expect(run('evil', 'x').status).toBe(64);
    const before = readdirSync(path.join(dir, 'new')).length;
    expect(run('tlsrpt', Buffer.alloc(10 * 1024 * 1024 + 1, 0x41)).status).toBe(0);
    expect(readdirSync(path.join(dir, 'new')).length).toBe(before);
    for (let i = 0; i < 2000; i += 1) writeFileSync(path.join(dir, 'new', `filler-${i}`), '');
    expect(run('dmarc', 'Subject: x\r\n\r\ny').status).toBe(75);
    expect(existsSync(path.join(dir, 'tmp'))).toBe(true);
  });
});
