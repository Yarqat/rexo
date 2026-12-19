import type { ComposePayload, OutboxItem, OutboxState } from "@/lib/shared/types";
import { deriveKey, open, randomToken, seal } from "../crypto";
import { HttpError } from "../errors";
import { KEY_PREFIX, redis } from "../redis";

/**
 * Undo send. A message is held in Redis for a few seconds before it goes out,
 * so it survives a page reload or the browser closing, and any webmail process
 * can send it when it is due.
 *
 * Every hand-over is a single atomic step in Redis: a message leaves the "due"
 * set exactly once, either because it was cancelled or because one worker
 * claimed it for sending. Whichever comes first wins and the other is told it
 * is too late. A message that was claimed is never sent again, even if the
 * worker dies half way: it is reported as unconfirmed instead.
 */

export interface OutboxJob {
  id: string;
  address: string;
  /** Needed to send as the mailbox owner after the browser has gone. Sealed at rest. */
  password: string;
  payload: ComposePayload;
  createdAt: number;
  sendAt: number;
  /** Watch for a reply after sending, and remind after this many days without one. */
  followUpDays?: number;
}

interface Status {
  owner: string;
  state: OutboxState;
  sendAt: number;
  at: number;
  subject: string;
  to: string;
  message?: string;
  savedToSent?: boolean;
}

const DUE = `${KEY_PREFIX}outbox:due`;
const INFLIGHT = `${KEY_PREFIX}outbox:inflight`;
const jobKey = (id: string) => `${KEY_PREFIX}outbox:job:${id}`;
const statusKey = (id: string) => `${KEY_PREFIX}outbox:status:${id}`;
const mineKey = (address: string) => `${KEY_PREFIX}outbox:mine:${address.toLowerCase()}`;

/** How long a held message (and the record of a failure) can still be reopened. */
const KEEP_SECONDS = 24 * 60 * 60;
/** How long "sent" is reported back, so a page that was closed during the wait still hears about it. */
const SENT_VISIBLE_MS = 2 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function isOutboxId(id: unknown): id is string {
  return typeof id === "string" && ID_PATTERN.test(id);
}

function jobSealKey(id: string): Buffer {
  return deriveKey("outbox/v1", Buffer.from(id, "utf8"));
}

function summaryOf(payload: ComposePayload): { subject: string; to: string } {
  const to = [payload.to, payload.cc, payload.bcc].map((v) => String(v ?? "").trim()).filter(Boolean).join(", ");
  return { subject: String(payload.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200), to: to.replace(/[\r\n]+/g, " ").slice(0, 300) };
}

function toItem(id: string, s: Status): OutboxItem {
  return {
    id,
    state: s.state,
    sendAt: s.sendAt,
    subject: s.subject,
    to: s.to,
    ...(s.message ? { message: s.message } : {}),
    ...(s.savedToSent !== undefined ? { savedToSent: s.savedToSent } : {}),
  };
}

function parseStatus(raw: string | null): Status | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Status;
  } catch {
    return null;
  }
}

// KEYS: key.  ARGV: seconds.  Sets an expiry, but never shortens a longer one (a message sent later shares the list with undo send).
const EXPIRE_AT_LEAST = `
local ttl = redis.call('TTL', KEYS[1])
if ttl == -2 then return 0 end
if ttl == -1 or ttl < tonumber(ARGV[1]) then return redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return 0
`;

export type JobExtras = Pick<OutboxJob, "followUpDays">;

export async function scheduleSend(
  session: { address: string; password: string },
  payload: ComposePayload,
  delaySeconds: number,
  now = Date.now(),
  extras: JobExtras = {},
): Promise<OutboxItem> {
  const id = randomToken(16);
  const sendAt = now + delaySeconds * 1000;
  const job: OutboxJob = { id, address: session.address, password: session.password, payload, createdAt: now, sendAt, ...extras };
  const status: Status = { owner: session.address.toLowerCase(), state: "scheduled", sendAt, at: now, ...summaryOf(payload) };
  const ttl = KEEP_SECONDS + delaySeconds;
  const sealed = seal(jobSealKey(id), Buffer.from(JSON.stringify(job), "utf8"), jobKey(id));
  // The job and its status are written before it becomes due, so a worker never claims a message it cannot read.
  await redis()
    .multi()
    .set(jobKey(id), sealed, "EX", ttl)
    .set(statusKey(id), JSON.stringify(status), "EX", ttl)
    .sadd(mineKey(session.address), id)
    .eval(EXPIRE_AT_LEAST, 1, mineKey(session.address), String(ttl))
    .zadd(DUE, sendAt, id)
    .exec();
  return toItem(id, status);
}

/* ------------------------------ Send later ------------------------------- */

/** How many messages one mailbox may have waiting to be sent later. */
export const MAX_SCHEDULED = 100;
export const SEND_LATER_MIN_MS = 60 * 1000;
export const SEND_LATER_MAX_MS = 365 * 24 * 60 * 60 * 1000;

const laterKey = (address: string) => `${KEY_PREFIX}outbox:later:${address.toLowerCase()}`;

// KEYS: later, due.  ARGV: id, sendAt, max, ttl.
// Forgets entries that are no longer waiting (sent, sending or cancelled), checks the limit,
// and makes the message due, all in one step so parallel requests cannot pass the limit.
const SCHEDULE_LATER = `
for _, m in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
  if not redis.call('ZSCORE', KEYS[2], m) then redis.call('ZREM', KEYS[1], m) end
end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < tonumber(ARGV[4]) then redis.call('EXPIRE', KEYS[1], ARGV[4]) end
return 1
`;

/**
 * Sends a message at a chosen time, through the same machinery as undo send:
 * held sealed in Redis, listed in the outbox, cancelled the same way, and
 * sent by whichever worker claims it when it is due.
 */
export async function scheduleAt(
  session: { address: string; password: string },
  payload: ComposePayload,
  sendAt: number,
  now = Date.now(),
  extras: JobExtras = {},
): Promise<OutboxItem> {
  const id = randomToken(16);
  const job: OutboxJob = { id, address: session.address, password: session.password, payload, createdAt: now, sendAt, ...extras };
  const status: Status = { owner: session.address.toLowerCase(), state: "scheduled", sendAt, at: now, ...summaryOf(payload) };
  const ttl = KEEP_SECONDS + Math.ceil((sendAt - now) / 1000);
  const sealed = seal(jobSealKey(id), Buffer.from(JSON.stringify(job), "utf8"), jobKey(id));
  // As for undo send, everything is written before the message becomes due.
  await redis()
    .multi()
    .set(jobKey(id), sealed, "EX", ttl)
    .set(statusKey(id), JSON.stringify(status), "EX", ttl)
    .sadd(mineKey(session.address), id)
    .eval(EXPIRE_AT_LEAST, 1, mineKey(session.address), String(ttl))
    .exec();
  const added = Number(await redis().eval(SCHEDULE_LATER, 2, laterKey(session.address), DUE, id, String(sendAt), String(MAX_SCHEDULED), String(ttl)));
  if (added !== 1) {
    await redis().multi().del(jobKey(id), statusKey(id)).srem(mineKey(session.address), id).exec();
    throw new HttpError(409, "too_many_scheduled", `You can have at most ${MAX_SCHEDULED} messages waiting to be sent later. Cancel one first.`);
  }
  return toItem(id, status);
}

export async function loadJob(id: string): Promise<OutboxJob | null> {
  if (!isOutboxId(id)) return null;
  const sealed = await redis().getBuffer(jobKey(id));
  if (!sealed) return null;
  const plain = open(jobSealKey(id), sealed, jobKey(id));
  if (!plain) return null;
  try {
    return JSON.parse(plain.toString("utf8")) as OutboxJob;
  } catch {
    return null;
  }
}

async function readStatus(id: string): Promise<Status | null> {
  return parseStatus(await redis().get(statusKey(id)));
}

/** The held, sending, failed and just-sent messages of one mailbox, soonest first. */
export async function listOutbox(address: string, now = Date.now()): Promise<OutboxItem[]> {
  const ids = await redis().smembers(mineKey(address));
  if (ids.length === 0) return [];
  const raw = await redis().mget(ids.map(statusKey));
  const items: OutboxItem[] = [];
  const gone: string[] = [];
  ids.forEach((id, i) => {
    const s = parseStatus(raw[i] ?? null);
    const stale = !s || s.owner !== address.toLowerCase() || s.state === "cancelled" || (s.state === "sent" && now - s.at > SENT_VISIBLE_MS);
    if (stale) gone.push(id);
    else items.push(toItem(id, s));
  });
  if (gone.length > 0) await redis().srem(mineKey(address), ...gone);
  return items.sort((a, b) => a.sendAt - b.sendAt);
}

// KEYS: due, mine, status, job.  ARGV: id, now, ttl.
// Only a held message that belongs to this mailbox can be cancelled, and only while it is still in "due".
const CANCEL = `
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 then return 'missing' end
if redis.call('ZREM', KEYS[1], ARGV[1]) == 1 then
  local raw = redis.call('GET', KEYS[3])
  if raw then
    local s = cjson.decode(raw)
    s.state = 'cancelled'
    s.at = tonumber(ARGV[2])
    redis.call('SET', KEYS[3], cjson.encode(s), 'EX', ARGV[3])
  end
  return 'cancelled'
end
local raw = redis.call('GET', KEYS[3])
if not raw then return 'missing' end
return cjson.decode(raw).state
`;

// KEYS: due, inflight, status.  ARGV: id, now.
// Moves a due message from "due" to "in flight". Exactly one caller can ever get 1 for a given id.
const CLAIM = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) > tonumber(ARGV[2]) then return 0 end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
local raw = redis.call('GET', KEYS[3])
if raw then
  local s = cjson.decode(raw)
  s.state = 'sending'
  s.at = tonumber(ARGV[2])
  redis.call('SET', KEYS[3], cjson.encode(s), 'KEEPTTL')
end
return 1
`;

// KEYS: due, mine.  ARGV: id, now.
const SEND_NOW = `
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 then return 0 end
return redis.call('ZADD', KEYS[1], 'XX', 'CH', ARGV[2], ARGV[1])
`;

export type CancelResult = { cancelled: true; job: OutboxJob } | { cancelled: false; state: OutboxState | "missing" };

/** Stops a held message from going out and hands back what it contained, so it can be edited. */
export async function cancelSend(address: string, id: string, now = Date.now()): Promise<CancelResult> {
  if (!isOutboxId(id)) return { cancelled: false, state: "missing" };
  const result = (await redis().eval(CANCEL, 4, DUE, mineKey(address), statusKey(id), jobKey(id), id, String(now), String(KEEP_SECONDS))) as string;
  if (result !== "cancelled") return { cancelled: false, state: result as OutboxState | "missing" };
  const job = await loadJob(id);
  if (!job || job.address.toLowerCase() !== address.toLowerCase()) return { cancelled: false, state: "missing" };
  // The held copy stays until the caller has put its content somewhere (forgetJob), so nothing is lost if that fails.
  return { cancelled: true, job };
}

/** Removes a cancelled or reopened message for good. The sealed copy holds the password, so it is not kept. */
export async function forgetJob(address: string, id: string): Promise<void> {
  if (!isOutboxId(id)) return;
  await redis().multi().del(jobKey(id)).srem(mineKey(address), id).exec();
}

/** A cancelled message whose content could not be put back: list it as failed so it can be opened later. */
export async function keepAsFailed(address: string, id: string, message: string, now = Date.now()): Promise<void> {
  await markFailed(id, message, now);
  await redis().sadd(mineKey(address), id);
}

/** Hands back a message that could not be sent, so it can be fixed and sent again. */
export async function reopenFailed(address: string, id: string): Promise<OutboxJob | null> {
  if (!isOutboxId(id)) return null;
  const status = await readStatus(id);
  if (!status || status.owner !== address.toLowerCase() || status.state !== "failed") return null;
  const job = await loadJob(id);
  if (!job || job.address.toLowerCase() !== address.toLowerCase()) return null;
  // Marked cancelled so a second request cannot reopen it twice; removed by forgetJob once handed back.
  await redis().set(statusKey(id), JSON.stringify({ ...status, state: "cancelled", at: Date.now() }), "KEEPTTL");
  return job;
}

/** Skips the rest of the wait. Has no effect once the message has left "due". */
export async function sendNow(address: string, id: string, now = Date.now()): Promise<boolean> {
  if (!isOutboxId(id)) return false;
  return Number(await redis().eval(SEND_NOW, 2, DUE, mineKey(address), id, String(now))) === 1;
}

/** Forgets a finished message (sent or failed) once the person has seen the result. */
export async function dismiss(address: string, id: string): Promise<void> {
  if (!isOutboxId(id)) return;
  const status = await readStatus(id);
  if (!status || status.owner !== address.toLowerCase() || (status.state !== "sent" && status.state !== "failed")) return;
  await redis().multi().srem(mineKey(address), id).del(jobKey(id)).del(statusKey(id)).exec();
}

/** Claims messages that are due. Safe to call from any number of processes at once. */
export async function claimDue(now = Date.now(), limit = 20): Promise<string[]> {
  const candidates = await redis().zrangebyscore(DUE, "-inf", String(now), "LIMIT", 0, limit);
  const claimed: string[] = [];
  for (const id of candidates) {
    if (Number(await redis().eval(CLAIM, 3, DUE, INFLIGHT, statusKey(id), id, String(now))) === 1) claimed.push(id);
  }
  return claimed;
}

async function finish(id: string, patch: Partial<Status>, now: number): Promise<void> {
  const status = await readStatus(id);
  const tx = redis().multi().zrem(INFLIGHT, id);
  if (status) tx.set(statusKey(id), JSON.stringify({ ...status, ...patch, at: now }), "EX", KEEP_SECONDS);
  await tx.exec();
}

/** Recorded the moment the mail server accepted the message, before anything else can go wrong. */
export async function markSent(id: string, now = Date.now()): Promise<void> {
  await finish(id, { state: "sent" }, now);
  await redis().del(jobKey(id));
}

export async function markSavedToSent(id: string, saved: boolean): Promise<void> {
  const status = await readStatus(id);
  if (status) await redis().set(statusKey(id), JSON.stringify({ ...status, savedToSent: saved }), "KEEPTTL");
}

/** The message was not sent. The held copy is kept so it can be reopened and fixed. */
export async function markFailed(id: string, message: string, now = Date.now()): Promise<void> {
  await finish(id, { state: "failed", message }, now);
}

export const UNCONFIRMED_MESSAGE = "Rexo could not confirm that this message was sent. Check your Sent folder before sending it again.";

/**
 * A claimed message whose worker never reported back (the process stopped
 * mid-send). It may or may not have gone out, so it is never retried: the
 * person is told to check, and can reopen it.
 */
export async function sweepStale(now = Date.now(), staleMs = 5 * 60 * 1000): Promise<string[]> {
  const ids = await redis().zrangebyscore(INFLIGHT, "-inf", String(now - staleMs));
  for (const id of ids) {
    const status = await readStatus(id);
    if (status?.state === "sending") await markFailed(id, UNCONFIRMED_MESSAGE, now);
    else await redis().zrem(INFLIGHT, id);
  }
  return ids;
}
