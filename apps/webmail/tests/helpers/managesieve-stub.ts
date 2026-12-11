import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { parseLine } from "@/lib/server/mail-rules/managesieve";

/**
 * A stand-in for Dovecot's ManageSieve service (RFC 5804): STARTTLS with a
 * throwaway self-signed certificate, AUTHENTICATE PLAIN, and the script
 * commands webmail uses, on scripts kept in memory.
 */

export interface StubScript {
  content: string;
  active: boolean;
}

export interface StubOptions {
  address: string;
  password: string;
  /** Leave STARTTLS out of the capabilities, like a misconfigured server. */
  noStartTls?: boolean;
  /** Return an error text to refuse a script the way Dovecot refuses one that does not compile. */
  validate?: (name: string, content: string) => string | null;
}

export interface ManageSieveStub {
  port: number;
  scripts: Map<string, StubScript>;
  /** Every command received, with the AUTHENTICATE argument hidden. */
  commands: string[];
  /** Whether each sign-in attempt arrived over TLS. */
  authOverTls: boolean[];
  connections: number;
  options: StubOptions;
  stop: () => Promise<void>;
}

const run = promisify(execFile);

async function certificate(): Promise<{ key: string; cert: string; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rexo-sieve-stub-"));
  const keyFile = path.join(dir, "key.pem");
  const certFile = path.join(dir, "cert.pem");
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", "/CN=dovecot.test"]);
  return { key: await fs.readFile(keyFile, "utf8"), cert: await fs.readFile(certFile, "utf8"), dir };
}

function q(value: string): string {
  return `"${value.replace(/[\\"]/g, (m) => `\\${m}`)}"`;
}

function lit(value: string): string {
  return `{${Buffer.byteLength(value)}}\r\n${value}`;
}

export async function startManageSieveStub(options: StubOptions): Promise<ManageSieveStub> {
  const { key, cert, dir } = await certificate();
  const sockets = new Set<net.Socket>();
  const stub: ManageSieveStub = { port: 0, scripts: new Map(), commands: [], authOverTls: [], connections: 0, options, stop: async () => {} };

  const caps = (secure: boolean, authed: boolean) => {
    const lines = ['"IMPLEMENTATION" "Rexo test stub"', '"SIEVE" "fileinto reject envelope vacation imap4flags include mailbox copy date relational mime"'];
    if (!secure && !options.noStartTls) lines.push('"STARTTLS"');
    if (secure && !authed) lines.push('"SASL" "PLAIN"');
    lines.push('"VERSION" "1.0"');
    return `${lines.join("\r\n")}\r\nOK "Ready."\r\n`;
  };

  const server = net.createServer((raw) => {
    stub.connections += 1;
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    let socket: net.Socket | tls.TLSSocket = raw;
    let secure = false;
    let authed = false;
    let buf = Buffer.alloc(0);

    const send = (text: string) => socket.write(text);

    const handle = (tokens: string[]): boolean => {
      const [cmd = "", ...args] = tokens;
      const verb = cmd.toUpperCase();
      stub.commands.push(verb === "AUTHENTICATE" ? "AUTHENTICATE ***" : [verb, ...args.map((a) => (a.length > 60 ? `${a.slice(0, 60)}...` : a))].join(" "));
      if (verb === "STARTTLS" && !secure && !options.noStartTls) {
        send('OK "Begin TLS negotiation now."\r\n');
        socket.removeAllListeners("data");
        const secured = new tls.TLSSocket(raw, { isServer: true, key, cert });
        secured.on("error", () => raw.destroy());
        secured.on("secure", () => {
          secure = true;
          socket = secured;
          buf = Buffer.alloc(0);
          secured.on("data", onData);
          send(caps(true, false));
        });
        return false;
      }
      if (verb === "LOGOUT") {
        send('OK "Logout completed."\r\n');
        socket.end();
        return false;
      }
      if (verb === "AUTHENTICATE") {
        stub.authOverTls.push(secure);
        const decoded = Buffer.from(args[1] ?? "", "base64").toString("utf8").split("\u0000");
        if (secure && decoded[1] === options.address && decoded[2] === options.password) {
          authed = true;
          send('OK "Logged in."\r\n');
        } else {
          send('NO "Authentication failed."\r\n');
        }
        return true;
      }
      if (!authed) {
        send('NO "Authenticate first."\r\n');
        return true;
      }
      const name = args[0] ?? "";
      switch (verb) {
        case "LISTSCRIPTS": {
          const lines = [...stub.scripts].map(([n, s]) => `${q(n)}${s.active ? " ACTIVE" : ""}\r\n`).join("");
          send(`${lines}OK "Listscripts completed."\r\n`);
          return true;
        }
        case "GETSCRIPT": {
          const s = stub.scripts.get(name);
          send(s ? `${lit(s.content)}\r\nOK "Getscript completed."\r\n` : 'NO (NONEXISTENT) "Script does not exist."\r\n');
          return true;
        }
        case "PUTSCRIPT": {
          const content = args[1] ?? "";
          const problem = options.validate?.(name, content) ?? null;
          if (problem) {
            send(`NO ${lit(problem)}\r\n`);
            return true;
          }
          const existing = stub.scripts.get(name);
          stub.scripts.set(name, { content, active: existing?.active ?? false });
          send('OK "Putscript completed."\r\n');
          return true;
        }
        case "SETACTIVE": {
          if (name && !stub.scripts.has(name)) {
            send('NO (NONEXISTENT) "Script does not exist."\r\n');
            return true;
          }
          for (const [n, s] of stub.scripts) s.active = n === name;
          send('OK "Setactive completed."\r\n');
          return true;
        }
        case "RENAMESCRIPT": {
          const to = args[1] ?? "";
          const s = stub.scripts.get(name);
          if (!s || stub.scripts.has(to)) {
            send('NO "Cannot rename."\r\n');
            return true;
          }
          stub.scripts.delete(name);
          stub.scripts.set(to, s);
          send('OK "Renamescript completed."\r\n');
          return true;
        }
        default:
          send('NO "Unknown command."\r\n');
          return true;
      }
    };

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const parsed = parseLine(buf);
        if (!parsed) return;
        buf = buf.subarray(parsed.next);
        if (parsed.tokens.length === 0) continue;
        if (!handle(parsed.tokens)) return;
      }
    };

    raw.on("data", onData);
    raw.on("error", () => {});
    send(caps(false, false));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.port = (server.address() as net.AddressInfo).port;
  stub.stop = async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  };
  return stub;
}
