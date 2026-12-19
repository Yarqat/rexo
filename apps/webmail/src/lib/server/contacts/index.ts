import type { FetchMessageObject, ImapFlow, MessageAddressObject } from "imapflow";
import { contactScore, isAutomatedAddress, rankContacts, type ContactStats } from "@/lib/shared/suggest";
import type { ContactSuggestion } from "@/lib/shared/types";
import { locked, sharedPrefixes, toFolder } from "../imap";
import { KEY_PREFIX, redis } from "../redis";

/**
 * A small index of the people a mailbox exchanges mail with, for address
 * suggestions. Built from the headers of Sent (people you wrote to) and of the
 * Inbox and Archive (people who wrote to you), kept in Redis, and brought up
 * to date incrementally: each refresh reads only messages that arrived since
 * the last one. No message content is read or stored.
 */

type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;

interface Delta {
  name: string;
  sent: number;
  lastSent: number;
  received: number;
  lastReceived: number;
}

interface FolderState {
  /** UIDVALIDITY as a string: the server can send values beyond a JavaScript number's exact range. */
  v: string;
  /** Highest UID already counted. */
  u: number;
}

interface IndexState {
  folders: Record<string, FolderState>;
  at: number;
}

export const STALE_AFTER_MS = 10 * 60 * 1000;
const MAX_CONTACTS = 5000;
/** How far back a first build looks, in messages per folder. */
const FIRST_BUILD_SENT = 2000;
const FIRST_BUILD_RECEIVED = 1500;
/** At most this many new messages per folder in one refresh; the rest wait for the next. */
const MAX_PER_REFRESH = 3000;

const indexKey = (address: string) => `${KEY_PREFIX}contacts:${address.toLowerCase()}`;
const stateKey = (address: string) => `${KEY_PREFIX}contacts-state:${address.toLowerCase()}`;
const lockKey = (address: string) => `${KEY_PREFIX}contacts-lock:${address.toLowerCase()}`;

/* ----------------------------- Pure helpers ----------------------------- */

function addressDate(row: Pick<FetchMessageObject, "envelope" | "internalDate">): number {
  const d = row.envelope?.date ?? row.internalDate;
  const t = d instanceof Date ? d.getTime() : d ? new Date(d).getTime() : NaN;
  // A date in the future (a wrong clock somewhere) must not make a contact rank top forever.
  return Number.isFinite(t) ? Math.min(t, Date.now()) : 0;
}

function addresses(list: MessageAddressObject[] | undefined): Array<{ email: string; name: string }> {
  return (list ?? [])
    .filter((a) => typeof a.address === "string" && a.address.includes("@") && a.address.length <= 254)
    .map((a) => ({ email: a.address!.trim().toLowerCase(), name: (a.name ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 100) }));
}

/**
 * Counts who appears in a batch of message headers. In Sent, everyone the
 * message went to; elsewhere, who it came from. Your own address, and senders
 * that cannot be replied to, are left out.
 */
export function collectContacts(rows: Array<Pick<FetchMessageObject, "envelope" | "internalDate">>, kind: "sent" | "received", self: string): Map<string, Delta> {
  const me = self.toLowerCase();
  const out = new Map<string, Delta>();
  for (const row of rows) {
    const when = addressDate(row);
    const env = row.envelope ?? {};
    const people = kind === "sent" ? [...addresses(env.to), ...addresses(env.cc), ...addresses(env.bcc)] : addresses(env.from);
    const seenInThisMessage = new Set<string>();
    for (const p of people) {
      if (p.email === me || seenInThisMessage.has(p.email)) continue;
      if (kind === "received" && isAutomatedAddress(p.email)) continue;
      seenInThisMessage.add(p.email);
      const d = out.get(p.email) ?? { name: "", sent: 0, lastSent: 0, received: 0, lastReceived: 0 };
      if (kind === "sent") {
        d.sent += 1;
        if (when >= d.lastSent) {
          d.lastSent = when;
          if (p.name) d.name = p.name;
        }
      } else {
        d.received += 1;
        if (when >= d.lastReceived) {
          d.lastReceived = when;
          if (p.name) d.name = p.name;
        }
      }
      if (!d.name && p.name) d.name = p.name;
      out.set(p.email, d);
    }
  }
  return out;
}

/* -------------------------------- Storage ------------------------------- */

// Adds counts to existing entries in one atomic step, so two refreshes or a refresh
// and a send can never lose each other's updates. Entries are compact JSON:
// n name, s sent, ls last sent, r received, lr last received.
const MERGE = `
for i = 1, #ARGV, 2 do
  local d = cjson.decode(ARGV[i + 1])
  local raw = redis.call('HGET', KEYS[1], ARGV[i])
  local e = { n = '', s = 0, ls = 0, r = 0, lr = 0 }
  if raw then e = cjson.decode(raw) end
  local newer = (d.ls > 0 and d.ls >= e.ls) or (d.lr > 0 and d.lr >= e.lr)
  if d.n ~= '' and (newer or e.n == '') then e.n = d.n end
  e.s = e.s + d.s
  e.r = e.r + d.r
  if d.ls > e.ls then e.ls = d.ls end
  if d.lr > e.lr then e.lr = d.lr end
  redis.call('HSET', KEYS[1], ARGV[i], cjson.encode(e))
end
return #ARGV / 2
`;

interface Stored {
  n: string;
  s: number;
  ls: number;
  r: number;
  lr: number;
}

export async function mergeContacts(address: string, deltas: Map<string, Delta>): Promise<void> {
  const entries = [...deltas.entries()];
  for (let i = 0; i < entries.length; i += 500) {
    const args = entries.slice(i, i + 500).flatMap(([email, d]) => [email, JSON.stringify({ n: d.name, s: d.sent, ls: d.lastSent, r: d.received, lr: d.lastReceived })]);
    await redis().eval(MERGE, 1, indexKey(address), ...args);
  }
}

export async function loadContacts(address: string): Promise<ContactStats[]> {
  const all = await redis().hgetall(indexKey(address));
  const list: ContactStats[] = [];
  for (const [email, raw] of Object.entries(all)) {
    try {
      const e = JSON.parse(raw) as Stored;
      list.push({ email, name: e.n ?? "", sent: e.s ?? 0, lastSent: e.ls ?? 0, received: e.r ?? 0, lastReceived: e.lr ?? 0 });
    } catch {
      // A damaged entry is skipped; the next refresh of that person rewrites it.
    }
  }
  return list;
}

/** Keeps the index to a sensible size by forgetting the least likely addresses. */
async function prune(address: string): Promise<void> {
  if ((await redis().hlen(indexKey(address))) <= MAX_CONTACTS) return;
  const now = Date.now();
  const ranked = (await loadContacts(address)).sort((a, b) => contactScore(b, now) - contactScore(a, now));
  const drop = ranked.slice(MAX_CONTACTS).map((c) => c.email);
  for (let i = 0; i < drop.length; i += 500) await redis().hdel(indexKey(address), ...drop.slice(i, i + 500));
}

async function readState(address: string): Promise<IndexState | null> {
  const raw = await redis().get(stateKey(address));
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as IndexState;
    return s && typeof s.folders === "object" ? s : null;
  } catch {
    return null;
  }
}

/** Milliseconds since the index was last brought up to date, or null if it was never built. */
export async function indexAge(address: string, now = Date.now()): Promise<number | null> {
  const s = await readState(address);
  return s ? Math.max(0, now - s.at) : null;
}

/**
 * Whether this is the first mail from an address: the mailbox has never
 * written to it, and it has written at most once (this message). Null when
 * the index was never built, so nothing can be said.
 */
export async function isFirstTimeSender(address: string, email: string): Promise<boolean | null> {
  const [state, raw] = await Promise.all([readState(address), redis().hget(indexKey(address), email.trim().toLowerCase())]);
  if (!state) return null;
  if (!raw) return true;
  try {
    const e = JSON.parse(raw) as Stored;
    return (e.s ?? 0) === 0 && (e.r ?? 0) <= 1;
  } catch {
    return null;
  }
}

export async function suggestContacts(address: string, query: string, limit = 8, now = Date.now()): Promise<ContactSuggestion[]> {
  return rankContacts(await loadContacts(address), query, now, limit);
}

/* -------------------------------- Refresh ------------------------------- */

const ENVELOPE_QUERY = { uid: true, envelope: true, internalDate: true } as const;

/** Reads the headers of messages added to one folder since it was last read. */
async function scanFolder(
  client: ImapFlow,
  path: string,
  kind: "sent" | "received",
  previous: FolderState | undefined,
  self: string,
): Promise<{ deltas: Map<string, Delta>; state: FolderState; reset: boolean }> {
  return locked(client, path, async () => {
    const box = client.mailbox;
    if (!box) return { deltas: new Map(), state: previous ?? { v: "", u: 0 }, reset: false };
    const v = String(box.uidValidity);
    // The server renumbered the folder: counts already taken from it cannot be told apart from new ones.
    if (previous && previous.v !== v) return { deltas: new Map(), state: previous, reset: true };
    const highest = Math.max(0, Number(box.uidNext ?? 1) - 1);
    if (box.exists === 0 || (previous && previous.u >= highest)) return { deltas: new Map(), state: { v, u: Math.max(previous?.u ?? 0, highest) }, reset: false };

    let rows: FetchMessageObject[];
    if (previous) {
      const from = previous.u + 1;
      const to = Math.min(highest, previous.u + MAX_PER_REFRESH);
      rows = await client.fetchAll(`${from}:${to}`, ENVELOPE_QUERY, { uid: true });
      rows = rows.filter((r) => r.uid > previous.u && r.uid <= to);
      return { deltas: collectContacts(rows, kind, self), state: { v, u: to }, reset: false };
    }
    const depth = kind === "sent" ? FIRST_BUILD_SENT : FIRST_BUILD_RECEIVED;
    const start = Math.max(1, box.exists - depth + 1);
    rows = await client.fetchAll(`${start}:*`, ENVELOPE_QUERY);
    return { deltas: collectContacts(rows, kind, self), state: { v, u: highest }, reset: false };
  });
}

function addDeltas(into: Map<string, Delta>, from: Map<string, Delta>): void {
  for (const [email, d] of from) {
    const e = into.get(email);
    if (!e) {
      into.set(email, { ...d });
      continue;
    }
    if (d.name && (d.lastSent >= e.lastSent || d.lastReceived >= e.lastReceived || !e.name)) e.name = d.name;
    e.sent += d.sent;
    e.received += d.received;
    e.lastSent = Math.max(e.lastSent, d.lastSent);
    e.lastReceived = Math.max(e.lastReceived, d.lastReceived);
  }
}

/**
 * Brings the index up to date. Only one refresh per mailbox runs at a time
 * (across every webmail process); a second caller returns at once.
 */
export async function refreshContactIndex(imap: ImapRunner, address: string): Promise<void> {
  const lock = lockKey(address);
  if ((await redis().set(lock, "1", "EX", 120, "NX")) !== "OK") return;
  try {
    const state = (await readState(address)) ?? { folders: {}, at: 0 };
    const targets = await imap(async (client) => {
      const prefixes = sharedPrefixes(client);
      // Only the person's own folders: another mailbox's Sent says nothing about who they write to.
      const folders = (await client.list()).map((e) => toFolder(e, prefixes)).filter((f) => f.selectable && f.owner === null);
      const pick = (role: string) => folders.find((f) => f.role === role)?.path;
      const list: Array<{ path: string; kind: "sent" | "received" }> = [];
      const sent = pick("sent");
      if (sent) list.push({ path: sent, kind: "sent" });
      list.push({ path: pick("inbox") ?? "INBOX", kind: "received" });
      const archive = pick("archive");
      if (archive) list.push({ path: archive, kind: "received" });
      return list;
    });

    const deltas = new Map<string, Delta>();
    const next: IndexState = { folders: { ...state.folders }, at: Date.now() };
    let reset = false;
    for (const t of targets) {
      const result = await imap((client) => scanFolder(client, t.path, t.kind, state.folders[t.path], address)).catch(() => null);
      if (!result) continue;
      if (result.reset) {
        reset = true;
        break;
      }
      addDeltas(deltas, result.deltas);
      next.folders[t.path] = result.state;
    }

    if (reset) {
      // Start again from scratch on the next refresh, which happens right away.
      await redis().multi().del(indexKey(address)).del(stateKey(address)).exec();
      return;
    }
    await mergeContacts(address, deltas);
    await redis().set(stateKey(address), JSON.stringify(next));
    await prune(address);
  } finally {
    await redis().del(lock);
  }
}
