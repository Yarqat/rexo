import type { ImapFlow } from "imapflow";
import { loadCredential } from "./background-credential";
import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import { isAuthFailure, listFolders, locked, withImap } from "./imap";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Follow-up reminders ("Waiting"): a sent message is watched for a reply.
 * A worker, safe across several webmail processes in the same way as snooze
 * and undo send, looks in the Inbox (and Archive) for a message whose
 * In-Reply-To or References names the sent one and that comes from someone
 * else. It marks the item replied, or due once its time has passed.
 */

export type FollowUpStatus = "waiting" | "due" | "replied";

export interface FollowUp {
  id: string;
  /** Without angle brackets. */
  messageId: string;
  subject: string;
  to: string[];
  sentAt: number;
  dueAt: number;
  status: FollowUpStatus;
  repliedAt?: number;
  attempts?: number;
}

export const FOLLOW_UP_DAYS = [1, 2, 3, 5, 7, 14] as const;
export type FollowUpDays = (typeof FOLLOW_UP_DAYS)[number];
export const MAX_FOLLOW_UPS = 200;
/** How often a reply is looked for while waiting, and after the item is due. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Replied items are dropped this long after the reply was seen. */
export const KEEP_REPLIED_MS = 7 * 24 * 60 * 60 * 1000;
/** A due item is still checked for a reply for this long; then it simply stays due. */
export const WATCH_AFTER_DUE_MS = 30 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_-]{12}$/;

const DUE = `${KEY_PREFIX}followups:due`;
const INFLIGHT = `${KEY_PREFIX}followups:inflight`;
const itemsKey = (address: string) => `${KEY_PREFIX}followups:items:${address.toLowerCase()}`;
const memberOf = (address: string, id: string) => `${id}:${address.toLowerCase()}`;

export function parseFollowUpMember(member: string): { id: string; address: string } | null {
  const cut = member.indexOf(":");
  const id = member.slice(0, cut);
  const address = member.slice(cut + 1);
  return cut > 0 && ID_PATTERN.test(id) && address.includes("@") ? { id, address } : null;
}

export function isFollowUpId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function requireFollowUpDays(value: unknown, field = "days"): FollowUpDays {
  const days = FOLLOW_UP_DAYS.find((d) => d === value);
  if (!days) throw new HttpError(400, "invalid_days", "Choose 1, 2, 3, 5, 7 or 14 days.", { [field]: "Choose 1, 2, 3, 5, 7 or 14 days." });
  return days;
}

function parse(raw: string | null | undefined): FollowUp | null {
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as FollowUp;
    return isFollowUpId(f.id) && typeof f.messageId === "string" && typeof f.dueAt === "number" ? f : null;
  } catch {
    return null;
  }
}

/** When the worker should look at an item next, or null when it no longer needs looking at. */
export function nextCheck(item: FollowUp, now: number): number | null {
  if (item.status === "replied") return (item.repliedAt ?? now) + KEEP_REPLIED_MS;
  if (now < item.dueAt) return Math.min(item.dueAt, now + CHECK_EVERY_MS);
  return now < item.dueAt + WATCH_AFTER_DUE_MS ? now + CHECK_EVERY_MS : null;
}

// KEYS: items, due.  ARGV: id, json, member, score, max, messageId, ":" .. address.
// One item per sent message: a second reminder for the same message replaces the first.
const CREATE = `
local all = redis.call('HGETALL', KEYS[1])
for i = 1, #all, 2 do
  local ok, item = pcall(cjson.decode, all[i + 1])
  if ok and type(item) == 'table' and item.messageId == ARGV[6] then
    redis.call('HDEL', KEYS[1], all[i])
    redis.call('ZREM', KEYS[2], all[i] .. ARGV[7])
  end
end
if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[5]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('ZADD', KEYS[2], ARGV[4], ARGV[3])
return 1
`;

export interface NewFollowUp {
  messageId: string;
  subject: string;
  to: string[];
  sentAt: number;
  dueAt: number;
}

export async function createFollowUp(address: string, input: NewFollowUp, now = Date.now()): Promise<FollowUp> {
  const messageId = input.messageId.trim().replace(/^<|>$/g, "");
  if (!messageId || messageId.length > 250 || /[\s<>]/.test(messageId)) {
    throw new HttpError(400, "no_message_id", "This message has no Message-ID, so replies to it cannot be recognised.");
  }
  const item: FollowUp = {
    id: randomToken(9),
    messageId,
    subject: input.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 300),
    to: input.to.slice(0, 20).map((t) => t.slice(0, 320)),
    sentAt: input.sentAt,
    dueAt: input.dueAt,
    status: "waiting",
  };
  const score = nextCheck(item, now) ?? input.dueAt;
  const added = Number(await redis().eval(CREATE, 2, itemsKey(address), DUE, item.id, JSON.stringify(item), memberOf(address, item.id), String(score), String(MAX_FOLLOW_UPS), messageId, `:${address.toLowerCase()}`));
  if (added !== 1) throw new HttpError(409, "too_many_follow_ups", `You can have at most ${MAX_FOLLOW_UPS} follow-up reminders. Remove some first.`);
  return item;
}

export function dueAfterDays(days: FollowUpDays, from: number): number {
  return from + days * DAY;
}

/** The mailbox's reminders, the ones due soonest first; replied ones past their time are left out. */
export async function listFollowUps(address: string, now = Date.now()): Promise<FollowUp[]> {
  return (await redis().hvals(itemsKey(address)))
    .map(parse)
    .filter((f): f is FollowUp => f !== null && !(f.status === "replied" && now - (f.repliedAt ?? now) > KEEP_REPLIED_MS))
    .map((f) => (f.status === "waiting" && now >= f.dueAt ? { ...f, status: "due" as const } : f))
    .sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
}

export async function deleteFollowUp(address: string, id: string): Promise<boolean> {
  if (!isFollowUpId(id)) return false;
  const [removed] = (await redis().multi().hdel(itemsKey(address), id).zrem(DUE, memberOf(address, id)).zrem(INFLIGHT, memberOf(address, id)).exec()) ?? [];
  return Number(removed?.[1] ?? 0) === 1;
}

/* --------------------------------- Worker -------------------------------- */

// KEYS: due, inflight.  ARGV: member, now.
const CLAIM = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) > tonumber(ARGV[2]) then return 0 end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
return 1
`;

export async function claimDueFollowUps(now = Date.now(), limit = 50): Promise<string[]> {
  const candidates = await redis().zrangebyscore(DUE, "-inf", String(now), "LIMIT", 0, limit);
  const claimed: string[] = [];
  for (const member of candidates) {
    if (Number(await redis().eval(CLAIM, 2, DUE, INFLIGHT, member, String(now))) === 1) claimed.push(member);
  }
  return claimed;
}

// KEYS: items, inflight, due.  ARGV: id, member, json ("" deletes), next ("" for none).  Only while the item still exists.
const SETTLE = `
redis.call('ZREM', KEYS[2], ARGV[2])
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
if ARGV[3] == '' then redis.call('HDEL', KEYS[1], ARGV[1]) return 1 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
if ARGV[4] ~= '' then redis.call('ZADD', KEYS[3], ARGV[4], ARGV[2]) end
return 1
`;

async function settle(member: string, item: FollowUp | null, next: number | null): Promise<void> {
  const m = parseFollowUpMember(member);
  if (!m) {
    await redis().zrem(INFLIGHT, member);
    return;
  }
  await redis().eval(SETTLE, 3, itemsKey(m.address), INFLIGHT, DUE, m.id, member, item ? JSON.stringify(item) : "", next === null ? "" : String(next));
}

/** A claim whose worker vanished goes back in line; looking for a reply again is harmless. */
export async function sweepStaleFollowUps(now = Date.now(), staleMs = 10 * 60 * 1000): Promise<number> {
  const members = await redis().zrangebyscore(INFLIGHT, "-inf", String(now - staleMs));
  for (const member of members) await redis().multi().zrem(INFLIGHT, member).zadd(DUE, "NX", now, member).exec();
  return members.length;
}

/**
 * Which of these sent messages have a reply from someone other than the
 * mailbox, looking in the Inbox and the Archive folder (if there is one).
 */
export async function findReplies(client: ImapFlow, self: string, messageIds: string[]): Promise<Set<string>> {
  const folders = (await listFolders(client)).filter((f) => f.owner === null && f.selectable && (f.role === "inbox" || f.role === "archive")).map((f) => f.path);
  const replied = new Set<string>();
  const me = self.toLowerCase();
  for (const folder of folders) {
    const left = messageIds.filter((id) => !replied.has(id));
    if (left.length === 0) break;
    await locked(client, folder, async () => {
      for (const id of left) {
        const hits = (await client.search({ or: [{ header: { "in-reply-to": `<${id}>` } }, { header: { references: `<${id}>` } }] }, { uid: true })) || [];
        if (hits.length === 0) continue;
        const rows = await client.fetchAll(hits.slice(-50), { uid: true, envelope: true }, { uid: true });
        if (rows.some((r) => (r.envelope?.from ?? []).some((a) => a.address && a.address.toLowerCase() !== me))) replied.add(id);
      }
    }).catch((err) => {
      // A folder that went away is skipped; anything else is a real failure.
      if (!(err instanceof HttpError)) throw err;
    });
  }
  return replied;
}

export type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;
export type Connect = (credential: { address: string; password: string }) => ImapRunner;
const defaultConnect: Connect = (credential) => (fn) => withImap({ id: `followups:${credential.address.toLowerCase()}`, ...credential }, fn);

/** Looks at everything that is due for a look. Returns how many items were handled. */
export async function runDueFollowUps(connect: Connect = defaultConnect, now = Date.now()): Promise<number> {
  const members = await claimDueFollowUps(now);
  const byAddress = new Map<string, Array<{ member: string; item: FollowUp }>>();
  for (const member of members) {
    const m = parseFollowUpMember(member);
    const item = m ? parse(await redis().hget(itemsKey(m.address), m.id)) : null;
    if (!m || !item) {
      await redis().zrem(INFLIGHT, member);
      continue;
    }
    byAddress.set(m.address, [...(byAddress.get(m.address) ?? []), { member, item }]);
  }

  await Promise.all(
    [...byAddress].map(async ([address, items]) => {
      // Replied items past their time are only tidied away.
      const toCheck = items.filter(({ item }) => item.status !== "replied");
      for (const { member } of items.filter(({ item }) => item.status === "replied")) await settle(member, null, null);
      if (toCheck.length === 0) return;
      let replied: Set<string>;
      try {
        const credential = await loadCredential(address);
        if (!credential) throw Object.assign(new Error("no credential"), { authenticationFailed: true });
        replied = await connect({ address, password: credential.password })((client) => findReplies(client, address, toCheck.map((t) => t.item.messageId)));
      } catch (err) {
        // Try again later: in an hour, or after the next check if the password stopped working.
        const delay = isAuthFailure(err) ? CHECK_EVERY_MS : 60 * 60 * 1000;
        for (const { member, item } of toCheck) {
          const next = item.status === "waiting" && now >= item.dueAt ? { ...item, status: "due" as const } : item;
          await settle(member, { ...next, attempts: (item.attempts ?? 0) + 1 }, now - item.dueAt > WATCH_AFTER_DUE_MS ? null : now + delay);
        }
        return;
      }
      for (const { member, item } of toCheck) {
        const next: FollowUp = replied.has(item.messageId)
          ? { ...item, status: "replied", repliedAt: now, attempts: 0 }
          : { ...item, status: now >= item.dueAt ? "due" : "waiting", attempts: 0 };
        await settle(member, next, nextCheck(next, now));
      }
    }),
  );
  return members.length;
}

interface WorkerHolder {
  __rexoWebmailFollowUps?: { stop: () => void };
}
const holder = globalThis as typeof globalThis & WorkerHolder;

/** Starts the regular check. Calling it again while it runs does nothing. */
export function startFollowUpWorker(connect: Connect = defaultConnect, intervalMs = 60_000): () => void {
  if (holder.__rexoWebmailFollowUps) return holder.__rexoWebmailFollowUps.stop;
  let running = false;
  let lastError = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueFollowUps(connect);
      await sweepStaleFollowUps();
    } catch (err) {
      if (Date.now() - lastError > 60_000) {
        lastError = Date.now();
        console.error("[webmail] follow-up check failed:", (err as Error)?.name ?? "Error", (err as Error)?.message?.slice(0, 200) ?? "");
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  const stop = () => {
    clearInterval(timer);
    holder.__rexoWebmailFollowUps = undefined;
  };
  holder.__rexoWebmailFollowUps = { stop };
  return stop;
}
