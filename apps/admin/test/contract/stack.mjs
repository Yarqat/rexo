// A throwaway copy of the REAL Rexo API for the admin panel to talk to.
//
// Starts PostgreSQL 17 and Redis on random local ports in a temp directory,
// runs the API's own migrations, compiles the API from apps/api/src and
// starts it as its own process, the way the container does. Stands in only
// for what lives outside the API: DNS (a tiny local DNS server the tests
// publish records into) and the Postfix queue agent. Everything is stopped
// and deleted by `stop()`. Docker is not needed.
//
// Used two ways:
//   - by the contract tests (test/contract/*.test.ts), through startStack()
//   - by hand, for working on the panel against a real API with empty data:
//       node test/contract/stack.mjs --port 4000
//       REXO_API_PROXY=http://127.0.0.1:4000 pnpm dev
//
// Nothing under src/ imports this file, and the test folder is left out of
// the Docker image.

import { execFile, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { existsSync } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const BOOTSTRAP_TOKEN = "contract-bootstrap-token-0123456789";
export const HOSTNAME = "mail.example.org";
export const PUBLIC_IP = "203.0.113.25";
export const QUEUE_AGENT_TOKEN = "contract-queue-agent-token";
/** tracking: lets the contract tests act as webmail to register a tracked message. */
export const INTERNAL_TOKEN = "contract-internal-token-0123456789abcdef";

/** Where the API's source lives. Override with REXO_API_DIR to test another checkout. */
export function apiDir() {
  return path.resolve(process.env.REXO_API_DIR || path.join(ADMIN_ROOT, "..", "api"));
}

function findPgBin() {
  const candidates = [
    process.env.REXO_TEST_PG_BIN,
    "/opt/homebrew/opt/postgresql@17/bin",
    "/usr/local/opt/postgresql@17/bin",
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
  ].filter(Boolean);
  return candidates.find((dir) => existsSync(path.join(dir, "initdb"))) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check, what, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`${what} did not start within ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Asks a child to stop, and insists after five seconds. Resolves once it has gone. */
function stopChild(child, signal) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve(undefined);
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve(undefined);
    });
    child.kill(signal);
  });
}

/* A DNS server just big enough for what the API asks: TXT, MX, A and PTR over UDP. */

const TYPE = { A: 1, PTR: 12, MX: 15, TXT: 16 };

function encodeName(name) {
  const parts = name.replace(/\.$/, "").split(".").filter(Boolean);
  return Buffer.concat([...parts.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, "ascii")])), Buffer.from([0])]);
}

function reverseName(ip) {
  return `${ip.split(".").reverse().join(".")}.in-addr.arpa`;
}

export class FakeDns {
  /** @type {Map<string, string[]>} */ txt = new Map();
  /** @type {Map<string, { priority: number, exchange: string }[]>} */ mx = new Map();
  /** @type {Map<string, string[]>} */ a = new Map();
  /** @type {Map<string, string[]>} keyed by the reverse name */ ptr = new Map();
  /** Names that answer "server failure", as a broken or unreachable DNS server would. */
  /** @type {Set<string>} */ failing = new Set();
  socket = createSocket("udp4");
  address = "";

  /** @param {string} name @param {string[]} values */
  setTxt(name, values) {
    this.txt.set(name.toLowerCase(), values);
  }
  /** @param {string} name @param {{ priority: number, exchange: string }[]} records */
  setMx(name, records) {
    this.mx.set(name.toLowerCase(), records);
  }
  /** @param {string} ip @param {string[]} hosts */
  setPtr(ip, hosts) {
    this.ptr.set(reverseName(ip), hosts);
  }
  /** Makes every lookup of this name (or IP address) fail. @param {string} nameOrIp */
  fail(nameOrIp) {
    this.failing.add(/^\d+\.\d+\.\d+\.\d+$/.test(nameOrIp) ? reverseName(nameOrIp) : nameOrIp.toLowerCase());
  }
  /** @param {string} nameOrIp */
  recover(nameOrIp) {
    this.failing.delete(/^\d+\.\d+\.\d+\.\d+$/.test(nameOrIp) ? reverseName(nameOrIp) : nameOrIp.toLowerCase());
  }

  answers(name, qtype) {
    if (qtype === TYPE.TXT) {
      return (this.txt.get(name) ?? []).map((value) => {
        // A TXT record is a run of strings of at most 255 bytes each.
        const bytes = Buffer.from(value, "utf8");
        const chunks = [];
        for (let i = 0; i < bytes.length || i === 0; i += 255) {
          const chunk = bytes.subarray(i, i + 255);
          chunks.push(Buffer.from([chunk.length]), chunk);
        }
        return Buffer.concat(chunks);
      });
    }
    if (qtype === TYPE.MX) {
      return (this.mx.get(name) ?? []).map((record) => {
        const priority = Buffer.alloc(2);
        priority.writeUInt16BE(record.priority);
        return Buffer.concat([priority, encodeName(record.exchange)]);
      });
    }
    if (qtype === TYPE.A) return (this.a.get(name) ?? []).map((ip) => Buffer.from(ip.split(".").map(Number)));
    if (qtype === TYPE.PTR) return (this.ptr.get(name) ?? []).map((host) => encodeName(host));
    return [];
  }

  handle(message, remote) {
    if (message.length < 12) return;
    let offset = 12;
    const labels = [];
    for (;;) {
      const length = message[offset];
      if (length === undefined) return;
      offset += 1;
      if (length === 0) break;
      labels.push(message.subarray(offset, offset + length).toString("ascii"));
      offset += length;
    }
    if (offset + 4 > message.length) return;
    const qtype = message.readUInt16BE(offset);
    const question = message.subarray(12, offset + 4);
    const name = labels.join(".").toLowerCase();

    const failed = this.failing.has(name);
    const records = failed ? [] : this.answers(name, qtype);
    const header = Buffer.alloc(12);
    message.copy(header, 0, 0, 2);
    // Response, authoritative, recursion available; rcode 2 is "server failure".
    header.writeUInt16BE(0x8580 | (failed ? 2 : 0), 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(records.length, 6);
    const answers = records.map((rdata) => {
      const head = Buffer.alloc(12);
      head.writeUInt16BE(0xc00c, 0); // the name is the one in the question
      head.writeUInt16BE(qtype, 2);
      head.writeUInt16BE(1, 4);
      head.writeUInt32BE(30, 6);
      head.writeUInt16BE(rdata.length, 10);
      return Buffer.concat([head, rdata]);
    });
    this.socket.send(Buffer.concat([header, question, ...answers]), remote.port, remote.address);
  }

  async start() {
    this.socket.on("message", (message, remote) => this.handle(message, remote));
    await new Promise((resolve) => this.socket.bind(0, "127.0.0.1", () => resolve(undefined)));
    this.address = `127.0.0.1:${this.socket.address().port}`;
  }

  async stop() {
    await new Promise((resolve) => this.socket.close(() => resolve(undefined)));
  }
}

/** Stands in for the Postfix queue agent (architecture contract, section 6). */
export class FakeQueueAgent {
  /** Messages as `postqueue -j` prints them. @type {Record<string, unknown>[]} */
  messages = [];
  flushed = 0;
  url = "";
  port = 0;
  /** @type {import("node:http").Server | null} */ server = null;

  handle(req, res) {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${QUEUE_AGENT_TOKEN}`) return send(401, { error: "unauthorized" });
    const url = req.url ?? "";
    if (req.method === "GET" && url === "/queue") return send(200, this.messages);
    if (req.method === "POST" && url === "/queue/flush") {
      this.flushed += 1;
      return send(200, { ok: true });
    }
    const retry = /^\/queue\/([A-F0-9]{6,20})\/retry$/.exec(url);
    if (req.method === "POST" && retry) {
      return this.messages.some((m) => m.queue_id === retry[1]) ? send(200, { ok: true }) : send(404, { error: "not found" });
    }
    const remove = /^\/queue\/([A-F0-9]{6,20})$/.exec(url);
    if (req.method === "DELETE" && remove) {
      const before = this.messages.length;
      this.messages = this.messages.filter((m) => m.queue_id !== remove[1]);
      return before === this.messages.length ? send(404, { error: "not found" }) : send(200, { ok: true });
    }
    return send(400, { error: "bad request" });
  }

  /** Starting again after stop() keeps the port, as a restarted container keeps its address. */
  async start() {
    const server = createHttpServer((req, res) => this.handle(req, res));
    this.server = server;
    await new Promise((resolve) => server.listen(this.port, "127.0.0.1", () => resolve(undefined)));
    const address = server.address();
    this.port = typeof address === "object" && address ? address.port : 0;
    this.url = `http://127.0.0.1:${this.port}`;
  }

  async stop() {
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    }
  }
}

/**
 * @typedef {object} Stack
 * @property {string} origin    e.g. http://127.0.0.1:53123
 * @property {string} apiUrl    origin + /api/v1
 * @property {string} bootstrapToken
 * @property {string} hostname  the server's own name, used in the expected MX and PTR records
 * @property {string} publicIp
 * @property {FakeDns} dns
 * @property {FakeQueueAgent} queue
 * @property {(usedKib: Record<string, number>) => Promise<void>} writeUsage
 *   Publishes mailbox sizes the way the Dovecot container does: the output of
 *   `doveadm -f json quota get -A`, swapped into place in one step.
 * @property {() => string} output  everything the API process has printed
 * @property {Promise<void>} apiExited  settles if the API process ends by itself
 * @property {() => Promise<void>} stop
 */

/**
 * @param {{ port?: number, cookieSecure?: boolean, env?: Record<string, string> }} [options]
 *   `env` adds or overrides API settings (campaigns: the SMTP listener and
 *   verification service addresses; migration-backup-release: where stand-ins
 *   for the migration and backup agents listen).
 * @returns {Promise<Stack>}
 */
export async function startStack(options = {}) {
  const api = apiDir();
  const bin = (name) => path.join(api, "node_modules", ".bin", name);
  if (!existsSync(path.join(api, "src", "main.ts"))) {
    throw new Error(`The API source was not found at ${api}. Set REXO_API_DIR to the directory that holds it.`);
  }
  if (!existsSync(bin("prisma")) || !existsSync(bin("tsc"))) {
    throw new Error(`The API's dependencies are not installed in ${api}. Run "pnpm install" from the repository root.`);
  }
  const pgBin = findPgBin();
  if (!pgBin) {
    throw new Error("PostgreSQL binaries were not found. Install PostgreSQL 17 or set REXO_TEST_PG_BIN to the directory that holds initdb.");
  }

  const root = await mkdtemp(path.join(tmpdir(), "rexo-admin-contract-"));
  /** @type {import("node:child_process").ChildProcess | null} */ let postgres = null;
  /** @type {import("node:child_process").ChildProcess | null} */ let redis = null;
  /** @type {import("node:child_process").ChildProcess | null} */ let server = null;
  const dns = new FakeDns();
  const queue = new FakeQueueAgent();
  const usageFile = path.join(root, "usage.json");
  const writeUsage = async (usedKib) => {
    const rows = Object.entries(usedKib).map(([username, kib]) => ({
      username,
      "quota name": "User quota",
      type: "STORAGE",
      value: String(kib),
      limit: "0",
      "%": "0",
    }));
    await writeFile(`${usageFile}.new`, JSON.stringify(rows));
    await rename(`${usageFile}.new`, usageFile);
  };
  let dnsStarted = false;
  let output = "";

  // If this process dies without calling stop(), do not leave servers behind.
  const emergency = () => {
    for (const child of [server, postgres, redis]) child?.kill("SIGKILL");
  };
  process.once("exit", emergency);

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopChild(server, "SIGTERM");
    // SIGINT is PostgreSQL's "fast shutdown": disconnect clients and stop.
    await Promise.all([stopChild(postgres, "SIGINT"), stopChild(redis, "SIGTERM")]);
    await queue.stop();
    if (dnsStarted) await dns.stop();
    await rm(root, { recursive: true, force: true });
    process.removeListener("exit", emergency);
  };

  try {
    // PostgreSQL, with the same two roles the real deployment has.
    const pgData = path.join(root, "pg");
    await run(path.join(pgBin, "initdb"), ["-D", pgData, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"]);
    const pgPort = await freePort();
    postgres = spawn(
      path.join(pgBin, "postgres"),
      [
        "-D", pgData,
        "-p", String(pgPort),
        "-c", "listen_addresses=127.0.0.1",
        // No socket file: its path would be too long inside a temp directory.
        "-c", "unix_socket_directories=",
        "-c", "fsync=off",
        "-c", "synchronous_commit=off",
        "-c", "full_page_writes=off",
      ],
      { stdio: "ignore" },
    );
    const psql = (sql) =>
      run(path.join(pgBin, "psql"), ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qAtc", sql]);
    await waitFor(async () => {
      await psql("SELECT 1");
      return true;
    }, "PostgreSQL");
    await psql("CREATE ROLE rexo_app LOGIN PASSWORD 'app-contract' CREATEDB");
    await psql("CREATE ROLE rexo_mail LOGIN PASSWORD 'mail-contract'");
    await psql("CREATE DATABASE rexo OWNER rexo_app");
    const databaseUrl = `postgresql://rexo_app:app-contract@127.0.0.1:${pgPort}/rexo`;

    // Redis.
    const redisPort = await freePort();
    redis = spawn("redis-server", ["--port", String(redisPort), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", root], {
      stdio: "ignore",
    });
    const redisProcess = redis;
    await waitFor(
      () =>
        new Promise((resolve) => {
          if (redisProcess.exitCode !== null) return resolve(false);
          const socket = connect(redisPort, "127.0.0.1");
          socket.once("connect", () => {
            socket.destroy();
            resolve(true);
          });
          socket.once("error", () => resolve(false));
        }),
      "Redis",
    );

    // The API's own schema, through the same command its container runs at start.
    const toolEnv = { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" };
    await run(bin("prisma"), ["generate"], { cwd: api, env: toolEnv });
    await run(bin("prisma"), ["migrate", "deploy"], { cwd: api, env: toolEnv });

    // Compile the API from source into the temp directory, so this never
    // touches apps/api/dist (which the API's own tests build and run).
    const build = path.join(root, "api");
    await run(bin("tsc"), ["-p", "tsconfig.build.json", "--outDir", build, "--incremental", "false", "--sourceMap", "false"], {
      cwd: api,
    }).catch((error) => {
      throw new Error(`The API did not compile:\n${error.stdout ?? ""}${error.stderr ?? ""}`);
    });

    await dns.start();
    dnsStarted = true;
    await queue.start();

    const port = options.port ?? (await freePort());
    server = spawn(process.execPath, [path.join(build, "main.js")], {
      cwd: api,
      env: {
        PATH: process.env.PATH ?? "",
        // The compiled files sit outside apps/api, so say where its packages are.
        NODE_PATH: path.join(api, "node_modules"),
        NODE_ENV: "test",
        PORT: String(port),
        REXO_HOSTNAME: HOSTNAME,
        REXO_VERSION: "contract-test",
        DATABASE_URL: databaseUrl,
        REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        REXO_SECRET_KEY: "ab".repeat(32),
        REXO_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
        REXO_QUEUE_AGENT_TOKEN: QUEUE_AGENT_TOKEN,
        REXO_QUEUE_AGENT_URL: queue.url,
        RSPAMD_CONTROLLER_PASSWORD: "rspamd-contract",
        REXO_ANTIVIRUS: "0",
        REXO_DKIM_DIR: path.join(root, "dkim"),
        REXO_USAGE_FILE: usageFile,
        // Look at the usage file on every request, so a test sees what it just wrote.
        REXO_USAGE_RECHECK_SECONDS: "0",
        REXO_PUBLIC_IP: PUBLIC_IP,
        REXO_DNS_SERVERS: dns.address,
        REXO_DNS_TIMEOUT_MS: "1500",
        // Closed local ports: the mail services are not running here.
        REXO_POSTFIX_ADDR: "127.0.0.1:1",
        REXO_DOVECOT_ADDR: "127.0.0.1:1",
        REXO_CLAMAV_ADDR: "127.0.0.1:1",
        REXO_RSPAMD_URL: "http://127.0.0.1:1",
        REXO_COOKIE_SECURE: options.cookieSecure === false ? "0" : "1",
        // High enough that a test run never trips them.
        REXO_RATE_LIMIT_IP_PER_MINUTE: "100000",
        REXO_RATE_LIMIT_TOKEN_PER_MINUTE: "100000",
        REXO_RATE_LIMIT_AUTH_PER_MINUTE: "100000",
        REXO_LOGIN_MAX_FAILURES: "100",
        // mail-ops: no Postfix here, so the mail-ops agent is a closed port;
        // the held-mail domain list goes to the temp directory.
        REXO_MAILOPS_AGENT_URL: "http://127.0.0.1:1",
        REXO_MAILOPS_DIR: path.join(root, "mail-ops"),
        // tracking: webmail's internal token, so a test can register a tracked message.
        REXO_INTERNAL_TOKEN: INTERNAL_TOKEN,
        // updates: GitHub is never asked unless a test points the check at a stand-in.
        REXO_UPDATE_CHECK: "off",
        REXO_UPDATE_CHECK_URL: "http://127.0.0.1:1",
        REXO_UPDATE_RAW_URL: "http://127.0.0.1:1",
        REXO_HOST_DIR: path.join(root, "host"),
        REXO_HOST_REQUEST_DIR: path.join(root, "host-request"),
        // Release news sign-ups go nowhere: a closed local port.
        REXO_NEWS_URL: "http://127.0.0.1:1",
        // Setup checklist: the port 25 and certificate probes reach closed
        // local ports unless a test points them at stand-ins.
        REXO_SETUP_SMTP_PROBE: "127.0.0.1:1",
        REXO_SETUP_TLS_ADDR: "127.0.0.1:1",
        REXO_SETUP_PROBE_TIMEOUT_MS: "1000",
        ...(options.env ?? {}),
      },
    });
    const serverProcess = server;
    serverProcess.stdout?.on("data", (chunk) => (output += chunk.toString()));
    serverProcess.stderr?.on("data", (chunk) => (output += chunk.toString()));

    const apiExited = new Promise((resolve) => serverProcess.once("exit", () => resolve(undefined)));

    const origin = `http://127.0.0.1:${port}`;
    await waitFor(async () => {
      if (serverProcess.exitCode !== null) throw new Error(`The API stopped while starting:\n${output}`);
      const health = await fetch(`${origin}/api/v1/health`).catch(() => null);
      return Boolean(health?.ok);
    }, "The API").catch((error) => {
      throw new Error(`${error.message}\n${output}`);
    });

    return {
      origin,
      apiUrl: `${origin}/api/v1`,
      bootstrapToken: BOOTSTRAP_TOKEN,
      hostname: HOSTNAME,
      publicIp: PUBLIC_IP,
      dns,
      queue,
      writeUsage,
      output: () => output,
      apiExited,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

// Run directly: `node test/contract/stack.mjs [--port 4000]`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--port");
  const port = at === -1 ? 4000 : Number(process.argv[at + 1]);
  console.log("Starting a throwaway Rexo API (PostgreSQL, Redis and the API itself). This takes a few seconds.");
  // Plain http on localhost: browsers other than Chrome drop "Secure" cookies there.
  const stack = await startStack({ port, cookieSecure: false });
  console.log(`Rexo API listening on ${stack.apiUrl}`);
  console.log(`Setup token for the first-run wizard: ${stack.bootstrapToken}`);
  console.log(`Run the panel against it with: REXO_API_PROXY=${stack.origin} pnpm dev`);
  console.log("DNS lookups go to an empty local DNS server, so domains will not verify here.");
  console.log("Press Ctrl+C to stop. All data is deleted when it stops.");
  const shutdown = async () => {
    await stack.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  // If the API dies on its own, do not leave PostgreSQL and Redis running behind it.
  void stack.apiExited.then(async () => {
    console.error("The API process stopped. Stopping the database and Redis as well.");
    console.error(stack.output().slice(-2000));
    await stack.stop();
    process.exit(1);
  });
}
