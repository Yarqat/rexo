import { Readable } from "node:stream";
import type { ImapFlow } from "imapflow";

/**
 * A stand-in for an IMAP connection, holding folders and messages in memory.
 * It implements only the calls the webmail makes, with the behaviour that
 * matters here: UIDs that only grow, COPYUID maps for MOVE and COPY, flags,
 * and a simple SEARCH. It is not an IMAP server; real behaviour must still be
 * checked against Dovecot.
 */

export interface FakeAddress {
  name?: string;
  address: string;
}

export interface FakeMessage {
  uid: number;
  date: Date;
  subject?: string;
  from?: FakeAddress[];
  to?: FakeAddress[];
  cc?: FakeAddress[];
  bcc?: FakeAddress[];
  flags?: string[];
  messageId?: string;
  text?: string;
  /** Extra header fields, by name (any case), e.g. { "List-Id": "<news.example.com>" }. */
  headers?: Record<string, string | string[]>;
  /** A BODYSTRUCTURE to report instead of a single text/plain part. */
  structure?: Record<string, unknown>;
}

export interface FakeFolder {
  path: string;
  specialUse?: string;
  subscribed?: boolean;
  noselect?: boolean;
  /** Opening this folder fails as if it had just been deleted. */
  broken?: boolean;
  /** The server opens it read-only (SELECT answers [READ-ONLY]), as Dovecot does without write rights. */
  readOnly?: boolean;
  /**
   * At most this many distinct keywords in the folder, like Dovecot's Maildir
   * (26): a new keyword beyond that is silently dropped and STORE still says OK.
   */
  keywordLimit?: number;
  /** Keywords the folder has learned, in the order they were first used. */
  keywords?: string[];
  uidValidity?: bigint;
  uidNext?: number;
  messages: FakeMessage[];
}

type Range = number[] | string;

export class FakeImap {
  readonly folders = new Map<string, FakeFolder>();
  mailbox: { path: string; exists: number; uidValidity: bigint; uidNext: number; readOnly: boolean } | false = false;
  /** Set to announce namespaces, e.g. the shared "Shared/" namespace. */
  namespaces?: { personal: Array<{ prefix: string; delimiter: string }>; other: Array<{ prefix: string; delimiter: string }> | false; shared: false };
  capabilities = new Set(["IMAP4rev1", "UIDPLUS", "MOVE"]);
  usable = true;
  readonly log: string[] = [];

  constructor(folders: FakeFolder[]) {
    for (const f of folders) {
      const uidNext = f.uidNext ?? Math.max(0, ...f.messages.map((m) => m.uid)) + 1;
      this.folders.set(f.path, { uidValidity: BigInt(1), subscribed: true, ...f, uidNext, messages: [...f.messages].sort((a, b) => a.uid - b.uid) });
    }
  }

  /** The connection as the code under test sees it. */
  get client(): ImapFlow {
    return this as unknown as ImapFlow;
  }

  private queue: Promise<unknown> = Promise.resolve();

  /**
   * An `imap(fn)` runner like the one routes get. Like a single pooled
   * connection, it runs one function at a time, so concurrent callers queue.
   */
  runner = <R>(fn: (client: ImapFlow) => Promise<R>): Promise<R> => {
    const run = this.queue.then(() => fn(this.client));
    this.queue = run.catch(() => {});
    return run;
  };

  folder(path: string): FakeFolder {
    const f = this.folders.get(path);
    if (!f) throw new Error(`no folder ${path}`);
    return f;
  }

  private selected(): FakeFolder {
    if (!this.mailbox) throw new Error("no mailbox selected");
    return this.folder(this.mailbox.path);
  }

  async list() {
    return [...this.folders.values()].map((f) => ({
      path: f.path,
      name: f.path.split("/").pop()!,
      delimiter: "/",
      parentPath: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "",
      specialUse: f.specialUse,
      flags: new Set(f.noselect ? ["\\Noselect"] : []),
      subscribed: f.subscribed ?? true,
      listed: true,
      status: { messages: f.messages.length, unseen: f.messages.filter((m) => !m.flags?.includes("\\Seen")).length },
    }));
  }

  async getMailboxLock(path: string) {
    const f = this.folders.get(path);
    if (!f || f.broken || f.noselect) {
      throw Object.assign(new Error("Mailbox doesn't exist"), { responseStatus: "NO" });
    }
    this.log.push(`SELECT ${path}`);
    this.mailbox = { path, exists: f.messages.length, uidValidity: f.uidValidity!, uidNext: f.uidNext!, readOnly: f.readOnly === true };
    return { path, release: () => {} };
  }

  private resolve(range: Range, byUid: boolean): FakeMessage[] {
    const msgs = this.selected().messages;
    if (Array.isArray(range)) return msgs.filter((m) => range.includes(m.uid));
    const [a, b] = range.split(":");
    const start = Number(a);
    if (byUid) {
      const max = msgs.length ? msgs[msgs.length - 1]!.uid : 0;
      const end = b === "*" ? max : Number(b ?? a);
      // As in IMAP, "n:*" always includes the last message even when n is beyond it.
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      return msgs.filter((m) => m.uid >= lo && m.uid <= hi);
    }
    const end = b === "*" ? msgs.length : Number(b ?? a);
    return msgs.slice(start - 1, end);
  }

  /** Whether one message matches a SEARCH object (the subset of keys the webmail uses). */
  private matches(m: FakeMessage, query: Record<string, unknown>): boolean {
    const flags = (m.flags ?? []).map((f) => f.toLowerCase());
    const text = typeof query.text === "string" ? query.text.toLowerCase() : null;
    if (text && !`${m.subject ?? ""} ${m.text ?? ""} ${(m.from ?? []).map((a) => a.address).join(" ")}`.toLowerCase().includes(text)) return false;
    if (typeof query.subject === "string" && !(m.subject ?? "").toLowerCase().includes(query.subject.toLowerCase())) return false;
    if (typeof query.body === "string" && !(m.text ?? "").toLowerCase().includes(query.body.toLowerCase())) return false;
    const inAddresses = (list: FakeAddress[] | undefined, value: unknown) =>
      typeof value !== "string" || (list ?? []).some((a) => `${a.name ?? ""} ${a.address}`.toLowerCase().includes(value.toLowerCase()));
    if (!inAddresses(m.from, query.from) || !inAddresses(m.to, query.to) || !inAddresses(m.cc, query.cc)) return false;
    if (query.seen === false && flags.includes("\\seen")) return false;
    if (query.seen === true && !flags.includes("\\seen")) return false;
    if (query.flagged === true && !flags.includes("\\flagged")) return false;
    if (query.answered === false && flags.includes("\\answered")) return false;
    if (typeof query.keyword === "string" && !flags.includes(query.keyword.toLowerCase())) return false;
    if (typeof query.unKeyword === "string" && flags.includes(query.unKeyword.toLowerCase())) return false;
    if (typeof query.larger === "number" && (m.text ?? "").length <= query.larger) return false;
    if (query.since instanceof Date && m.date < query.since) return false;
    if (query.before instanceof Date && m.date >= query.before) return false;
    const header = query.header as Record<string, string | boolean> | undefined;
    for (const [name, value] of Object.entries(header ?? {})) {
      const lower = name.toLowerCase();
      if (lower === "message-id") {
        if (m.messageId !== value) return false;
        continue;
      }
      const raw = Object.entries(m.headers ?? {}).find(([k]) => k.toLowerCase() === lower)?.[1];
      const found = Array.isArray(raw) ? raw.join("\n") : raw;
      if (found === undefined) return false;
      if (typeof value === "string" && value !== "" && !found.toLowerCase().includes(value.toLowerCase())) return false;
    }
    if (Array.isArray(query.or) && !query.or.some((q) => this.matches(m, q as Record<string, unknown>))) return false;
    if (query.not && typeof query.not === "object" && this.matches(m, query.not as Record<string, unknown>)) return false;
    return true;
  }

  /** Always answers with UIDs, which is how the webmail always asks. */
  async search(query: Record<string, unknown>): Promise<number[]> {
    const msgs = this.selected().messages;
    this.log.push(`SEARCH ${JSON.stringify(query)}`);
    return msgs.filter((m) => this.matches(m, query)).map((m) => m.uid);
  }

  async fetchOne(range: string, query: Record<string, unknown>, opts?: { uid?: boolean }) {
    const rows = await this.fetchAll(/^\d+$/.test(range) ? [Number(range)] : range, query, opts);
    return rows[0] ?? false;
  }

  /** Every part of a message downloads as its `text`. */
  async download(range: string) {
    const m = this.selected().messages.find((x) => x.uid === Number(range));
    return { meta: {}, content: m ? Readable.from([Buffer.from(m.text ?? "")]) : null };
  }

  async mailboxSubscribe(path: string) {
    const f = this.folders.get(path);
    if (f) f.subscribed = true;
    return true;
  }

  async fetchAll(range: Range, query: Record<string, unknown>, opts?: { uid?: boolean }) {
    const msgs = this.resolve(range, opts?.uid === true);
    const all = this.selected().messages;
    return msgs.map((m) => {
      const row: Record<string, unknown> = { uid: m.uid, seq: all.indexOf(m) + 1 };
      if (query.flags) row.flags = new Set(m.flags ?? []);
      if (query.internalDate) row.internalDate = m.date;
      if (query.size) row.size = (m.text ?? "").length;
      if (query.envelope) {
        row.envelope = { date: m.date, subject: m.subject ?? "", from: m.from ?? [], to: m.to ?? [], cc: m.cc ?? [], bcc: m.bcc ?? [], messageId: m.messageId ?? "" };
      }
      if (query.bodyStructure) row.bodyStructure = m.structure ?? { type: "text/plain", encoding: "7bit", size: (m.text ?? "").length, parameters: { charset: "utf-8" } };
      if (query.headers) {
        const extra = Object.entries(m.headers ?? {})
          .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${x}\r\n`))
          .join("");
        const hasReferences = Object.keys(m.headers ?? {}).some((k) => k.toLowerCase() === "references");
        row.headers = Buffer.from(`${hasReferences ? "" : "References: \r\n"}${extra}\r\n`);
      }
      if (query.bodyParts) row.bodyParts = new Map([["1", Buffer.from(m.text ?? "")]]);
      return row;
    });
  }

  private transfer(range: Range, destination: string, remove: boolean) {
    const source = this.selected();
    const target = this.folders.get(destination);
    if (!target) return false;
    const picked = this.resolve(range, true);
    const uidMap = new Map<number, number>();
    for (const m of picked) {
      const uid = target.uidNext!;
      target.uidNext = uid + 1;
      target.messages.push({ ...m, flags: [...(m.flags ?? [])], uid });
      uidMap.set(m.uid, uid);
    }
    if (remove) source.messages = source.messages.filter((m) => !picked.includes(m));
    const result: { path: string; destination: string; uidValidity?: bigint; uidMap?: Map<number, number> } = { path: source.path, destination };
    if (this.capabilities.has("UIDPLUS") && uidMap.size > 0) {
      result.uidMap = uidMap;
      result.uidValidity = target.uidValidity;
    }
    return result;
  }

  async messageMove(range: Range, destination: string) {
    this.log.push(`MOVE ${JSON.stringify(range)} ${destination}`);
    return this.transfer(range, destination, true);
  }

  async messageCopy(range: Range, destination: string) {
    this.log.push(`COPY ${JSON.stringify(range)} ${destination}`);
    return this.transfer(range, destination, false);
  }

  async messageFlagsAdd(range: Range, flags: string[]) {
    this.log.push(`STORE +${flags.join(",")} ${JSON.stringify(range)}`);
    const folder = this.selected();
    let allowed = flags;
    if (folder.keywordLimit !== undefined) {
      const known = folder.keywords ?? [...new Set(folder.messages.flatMap((m) => m.flags ?? []).filter((f) => !f.startsWith("\\")).map((f) => f.toLowerCase()))];
      allowed = flags.filter((f) => {
        if (f.startsWith("\\") || known.includes(f.toLowerCase())) return true;
        if (known.length >= folder.keywordLimit!) return false;
        known.push(f.toLowerCase());
        return true;
      });
      folder.keywords = known;
    }
    for (const m of this.resolve(range, true)) m.flags = [...new Set([...(m.flags ?? []), ...allowed])];
    return true;
  }

  async messageFlagsRemove(range: Range, flags: string[]) {
    this.log.push(`STORE -${flags.join(",")} ${JSON.stringify(range)}`);
    for (const m of this.resolve(range, true)) m.flags = (m.flags ?? []).filter((f) => !flags.includes(f));
    return true;
  }

  async messageDelete(range: Range) {
    this.log.push(`EXPUNGE ${JSON.stringify(range)}`);
    const picked = this.resolve(range, true);
    const f = this.selected();
    f.messages = f.messages.filter((m) => !picked.includes(m));
    return true;
  }

  /** Stores a message; the subject is read from the raw text so tests can tell copies apart. */
  async append(path: string, raw: Buffer | string, flags: string[] = [], date = new Date()) {
    const f = this.folders.get(path);
    if (!f) throw Object.assign(new Error("Mailbox doesn't exist"), { responseStatus: "NO" });
    const text = raw.toString();
    const uid = f.uidNext!;
    f.uidNext = uid + 1;
    const subject = /^Subject: (.*)$/im.exec(text)?.[1]?.trim();
    const messageId = /^Message-ID: (.*)$/im.exec(text)?.[1]?.trim();
    f.messages.push({ uid, date, subject, flags: [...flags], messageId, text });
    this.log.push(`APPEND ${path}`);
    return { destination: path, uid, uidValidity: f.uidValidity };
  }

  async mailboxCreate(path: string) {
    this.folders.set(path, { path, messages: [], uidValidity: BigInt(1), uidNext: 1, subscribed: true });
    return { path, created: true };
  }
}

/** A message with sensible defaults, for building fixtures quickly. */
export function msg(uid: number, date: string, fields: Partial<FakeMessage> = {}): FakeMessage {
  return { uid, date: new Date(date), subject: `Message ${uid}`, text: `Text of message ${uid}`, messageId: `<m${uid}@fake.example>`, ...fields };
}
