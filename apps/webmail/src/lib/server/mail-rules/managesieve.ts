import net from "node:net";
import tls from "node:tls";
import { HttpError } from "../errors";

/**
 * A small ManageSieve client (RFC 5804) for the signed-in person's own filter
 * scripts on Dovecot (port 4190). It signs in with the webmail session's
 * address and password, only after STARTTLS, and does nothing else: list,
 * read, store, activate and rename scripts.
 */

export interface SieveEndpoint {
  host: string;
  port: number;
  /** Accept a certificate that cannot be verified. Off unless explicitly turned on. */
  allowSelfSigned: boolean;
  /** Name the certificate must be valid for (the server's public name). */
  tlsServername: string | undefined;
  timeoutMs: number;
}

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

/** Same server and certificate rules as IMAP: Dovecot, checked against REXO_HOSTNAME. */
export function sieveEndpoint(): SieveEndpoint {
  const port = Number(env("MANAGESIEVE_PORT", "4190"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("MANAGESIEVE_PORT must be a port number.");
  const allow = env("MANAGESIEVE_TLS_ALLOW_SELF_SIGNED", env("IMAP_TLS_ALLOW_SELF_SIGNED", "false"));
  return {
    host: env("MANAGESIEVE_HOST", env("IMAP_HOST", "dovecot")),
    port,
    allowSelfSigned: allow === "1" || allow.toLowerCase() === "true",
    tlsServername: env("MANAGESIEVE_TLS_SERVERNAME", env("IMAP_TLS_SERVERNAME", env("REXO_HOSTNAME", ""))) || undefined,
    timeoutMs: 15_000,
  };
}

export interface ScriptInfo {
  name: string;
  active: boolean;
}

/** A complete server answer: the data lines before it, and the final OK, NO or BYE. */
interface Reply {
  status: "OK" | "NO" | "BYE";
  /** Response code without parentheses, e.g. "NONEXISTENT" or "QUOTA/MAXSIZE". */
  code: string;
  text: string;
  lines: string[][];
}

/** Thrown for NO and BYE answers. Script errors come back this way, worded by Dovecot. */
export class SieveServerError extends Error {
  constructor(
    readonly status: "NO" | "BYE",
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SieveServerError";
  }
}

const CRLF = Buffer.from("\r\n");

/**
 * Reads one logical line from `buf` starting at `start`: atoms, quoted
 * strings, literals ({n} or {n+} followed by n bytes) and parenthesised
 * response codes. Returns null while the line is not complete yet.
 */
export function parseLine(buf: Buffer, start = 0): { tokens: string[]; next: number } | null {
  const tokens: string[] = [];
  let i = start;
  while (i < buf.length) {
    const c = buf[i]!;
    if (c === 0x20) {
      i += 1;
      continue;
    }
    if (c === 0x0d) {
      if (i + 1 >= buf.length) return null;
      if (buf[i + 1] === 0x0a) return { tokens, next: i + 2 };
      i += 1;
      continue;
    }
    if (c === 0x0a) return { tokens, next: i + 1 };
    if (c === 0x22) {
      // Quoted string with \" and \\ escapes.
      const bytes: number[] = [];
      let j = i + 1;
      let closed = false;
      while (j < buf.length) {
        const d = buf[j]!;
        if (d === 0x5c) {
          if (j + 1 >= buf.length) return null;
          bytes.push(buf[j + 1]!);
          j += 2;
          continue;
        }
        if (d === 0x22) {
          closed = true;
          break;
        }
        bytes.push(d);
        j += 1;
      }
      if (!closed) return null;
      tokens.push(Buffer.from(bytes).toString("utf8"));
      i = j + 1;
      continue;
    }
    if (c === 0x7b) {
      // Literal: {n} or {n+}, CRLF, then exactly n bytes.
      const close = buf.indexOf(0x7d, i);
      if (close === -1) return null;
      const size = Number(buf.subarray(i + 1, close).toString("latin1").replace(/\+$/, ""));
      if (!Number.isInteger(size) || size < 0) throw new SieveServerError("BYE", "", "The filter server sent something that could not be read.");
      let dataStart = close + 1;
      if (buf[dataStart] === 0x0d) dataStart += 1;
      if (dataStart >= buf.length) return null;
      if (buf[dataStart] !== 0x0a) throw new SieveServerError("BYE", "", "The filter server sent something that could not be read.");
      dataStart += 1;
      if (dataStart + size > buf.length) return null;
      tokens.push(buf.subarray(dataStart, dataStart + size).toString("utf8"));
      i = dataStart + size;
      continue;
    }
    if (c === 0x28) {
      // Response code: kept whole, without the parentheses.
      let depth = 0;
      let j = i;
      let inQuote = false;
      for (; j < buf.length; j += 1) {
        const d = buf[j]!;
        if (inQuote) {
          if (d === 0x5c) j += 1;
          else if (d === 0x22) inQuote = false;
          continue;
        }
        if (d === 0x22) inQuote = true;
        else if (d === 0x28) depth += 1;
        else if (d === 0x29) {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (j >= buf.length) return null;
      tokens.push(`(${buf.subarray(i + 1, j).toString("utf8")})`);
      i = j + 1;
      continue;
    }
    // Atom: up to the next space or line end.
    let j = i;
    while (j < buf.length && buf[j] !== 0x20 && buf[j] !== 0x0d && buf[j] !== 0x0a) j += 1;
    if (j >= buf.length) return null;
    tokens.push(buf.subarray(i, j).toString("utf8"));
    i = j;
  }
  return null;
}

/** A quoted string for a command. Names are checked by the caller; this only escapes. */
export function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, (m) => `\\${m}`)}"`;
}

/** A client-to-server literal, which ManageSieve always sends without waiting ({n+}). */
function literal(value: string): Buffer {
  const body = Buffer.from(value, "utf8");
  return Buffer.concat([Buffer.from(`{${body.length}+}\r\n`), body]);
}

const unavailable = () =>
  new HttpError(503, "filters_unavailable", "Filters and automatic replies cannot be reached right now. Try again in a moment; if it continues, tell your administrator.");

export class ManageSieveClient {
  private buf = Buffer.alloc(0);
  private waiter: (() => void) | null = null;
  private failure: Error | null = null;
  private socket: net.Socket | tls.TLSSocket;

  private constructor(
    socket: net.Socket,
    private readonly endpoint: SieveEndpoint,
  ) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(socket: net.Socket | tls.TLSSocket): void {
    socket.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.wake();
    });
    socket.on("error", (err) => {
      this.failure = err;
      this.wake();
    });
    socket.on("close", () => {
      this.failure ??= Object.assign(new Error("The filter server closed the connection."), { code: "EConnectionClosed" });
      this.wake();
    });
    socket.setTimeout(this.endpoint.timeoutMs, () => {
      this.failure = Object.assign(new Error("The filter server did not answer in time."), { code: "ETIMEDOUT" });
      socket.destroy();
      this.wake();
    });
  }

  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  /** Reads lines until OK, NO or BYE. */
  private async reply(): Promise<Reply> {
    const lines: string[][] = [];
    for (;;) {
      const parsed = parseLine(this.buf);
      if (parsed) {
        this.buf = this.buf.subarray(parsed.next);
        const [first = "", ...rest] = parsed.tokens;
        const status = first.toUpperCase();
        if (status === "OK" || status === "NO" || status === "BYE") {
          let code = "";
          if (rest[0]?.startsWith("(")) code = rest.shift()!.slice(1, -1).trim();
          return { status, code, text: rest.join(" "), lines };
        }
        lines.push(parsed.tokens);
        continue;
      }
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
  }

  private async command(parts: Array<string | Buffer>): Promise<Reply> {
    const data = Buffer.concat([...parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf8") : p)), CRLF]);
    this.socket.write(data);
    const r = await this.reply();
    if (r.status !== "OK") throw new SieveServerError(r.status, r.code, r.text || "The filter server refused the request.");
    return r;
  }

  /** Connects, upgrades to TLS and signs in. Never sends the password before TLS. */
  static async connect(endpoint: SieveEndpoint, address: string, password: string): Promise<ManageSieveClient> {
    const socket = net.connect({ host: endpoint.host, port: endpoint.port });
    const client = new ManageSieveClient(socket, endpoint);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
      });
      const greeting = await client.reply();
      if (greeting.status !== "OK") throw unavailable();
      if (!greeting.lines.some((l) => l[0]?.toUpperCase() === "STARTTLS")) {
        // A server that does not offer TLS would see the password in the clear.
        throw new HttpError(503, "filters_insecure", "The filter server does not offer an encrypted connection, so webmail will not sign in to it. Tell your administrator.");
      }
      await client.command(["STARTTLS"]);
      await client.upgrade();
      // RFC 5804: after STARTTLS the server repeats its capabilities.
      const caps = await client.reply();
      if (caps.status !== "OK") throw unavailable();
      const auth = Buffer.from(`\u0000${address}\u0000${password}`, "utf8").toString("base64");
      try {
        await client.command([`AUTHENTICATE "PLAIN" "${auth}"`]);
      } catch (err) {
        if (err instanceof SieveServerError && err.status === "NO" && !/TRYLATER|UNAVAILABLE/i.test(err.code)) {
          // Same meaning as a refused IMAP sign-in: the password no longer works.
          throw Object.assign(new Error("Sign-in to the filter server was refused."), { authenticationFailed: true });
        }
        throw unavailable();
      }
      return client;
    } catch (err) {
      socket.destroy();
      client.socket.destroy();
      if (err instanceof HttpError || (err as { authenticationFailed?: boolean }).authenticationFailed) throw err;
      // Refused connections, timeouts and certificate problems all mean the
      // same thing to the person: try later or ask the administrator.
      console.error("[webmail] filter server:", (err as { code?: string }).code ?? (err as Error).name ?? "Error");
      throw unavailable();
    }
  }

  private async upgrade(): Promise<void> {
    const plain = this.socket as net.Socket;
    plain.removeAllListeners("data");
    plain.removeAllListeners("close");
    plain.setTimeout(0);
    this.buf = Buffer.alloc(0);
    const secure = tls.connect({
      socket: plain,
      servername: this.endpoint.tlsServername,
      rejectUnauthorized: !this.endpoint.allowSelfSigned,
      minVersion: "TLSv1.2",
    });
    await new Promise<void>((resolve, reject) => {
      secure.once("secureConnect", resolve);
      secure.once("error", reject);
    });
    this.socket = secure;
    this.failure = null;
    this.attach(secure);
  }

  async listScripts(): Promise<ScriptInfo[]> {
    const r = await this.command(["LISTSCRIPTS"]);
    return r.lines.filter((l) => l.length > 0).map((l) => ({ name: l[0]!, active: (l[1] ?? "").toUpperCase() === "ACTIVE" }));
  }

  async getScript(name: string): Promise<string> {
    const r = await this.command([`GETSCRIPT ${quote(name)}`]);
    return r.lines[0]?.[0] ?? "";
  }

  async putScript(name: string, content: string): Promise<void> {
    await this.command([`PUTSCRIPT ${quote(name)} `, literal(content)]);
  }

  async setActive(name: string): Promise<void> {
    await this.command([`SETACTIVE ${quote(name)}`]);
  }

  async renameScript(from: string, to: string): Promise<void> {
    await this.command([`RENAMESCRIPT ${quote(from)} ${quote(to)}`]);
  }

  async logout(): Promise<void> {
    try {
      this.socket.write("LOGOUT\r\n");
      await Promise.race([this.reply(), new Promise((resolve) => setTimeout(resolve, 1000))]);
    } catch {
      // Leaving anyway.
    } finally {
      this.socket.destroy();
    }
  }
}

/** Opens a connection for the signed-in person, runs `fn`, and always closes it. */
export async function withManageSieve<R>(session: { address: string; password: string }, fn: (client: ManageSieveClient) => Promise<R>): Promise<R> {
  const client = await ManageSieveClient.connect(sieveEndpoint(), session.address, session.password);
  try {
    return await fn(client);
  } finally {
    await client.logout();
  }
}
