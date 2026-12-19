import type { Address } from "@/lib/shared/types";
import { KEY_PREFIX, redis } from "../redis";

/**
 * Snoozed messages sit in the mailbox's Snoozed folder; Redis remembers when
 * each one is due back. A record is keyed by the mailbox and the message's
 * UID in Snoozed, and carries its Message-ID so the worker can tell it is
 * still the same message (or find it again if the folder was rebuilt).
 *
 * As for undo send, every hand-over is one atomic step: a due message is
 * claimed by exactly one worker, and taking a message back by hand removes it
 * from the due set in the same step, so it is never handled twice.
 */

export interface SnoozeRecord {
  /** UID in the Snoozed folder. */
  uid: number;
  /** UIDVALIDITY of the Snoozed folder when the UID was given. */
  uidValidity: string;
  /** Without angle brackets; empty when the message has none. */
  messageId: string;
  /** Due back, ms since 1970. */
  until: number;
  /** The folder it was snoozed from. */
  origin: string;
  subject: string;
  from: Address;
  date: string;
  /** Failed attempts to bring it back, for the back-off. */
  attempts?: number;
}

export const MAX_SNOOZED = 5000;

const DUE = `${KEY_PREFIX}snooze:due`;
const INFLIGHT = `${KEY_PREFIX}snooze:inflight`;
const itemsKey = (address: string) => `${KEY_PREFIX}snooze:items:${address.toLowerCase()}`;

/** The due-set member for one record: "<uid>:<address>". */
export function memberOf(address: string, uid: number): string {
  return `${uid}:${address.toLowerCase()}`;
}

export function parseMember(member: string): { address: string; uid: number } | null {
  const cut = member.indexOf(":");
  const uid = Number(member.slice(0, cut));
  const address = member.slice(cut + 1);
  return cut > 0 && Number.isInteger(uid) && uid > 0 && address.includes("@") ? { address, uid } : null;
}

function parse(raw: string | null | undefined): SnoozeRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as SnoozeRecord;
    if (!Number.isInteger(r.uid) || r.uid <= 0 || typeof r.until !== "number" || typeof r.origin !== "string") return null;
    return r;
  } catch {
    return null;
  }
}

export async function countSnoozed(address: string): Promise<number> {
  return redis().hlen(itemsKey(address));
}

/** Records snoozed messages and makes them due. A record for the same UID is replaced (snoozed again). */
export async function saveSnoozed(address: string, records: SnoozeRecord[]): Promise<void> {
  if (records.length === 0) return;
  const tx = redis().multi();
  for (const r of records) {
    tx.hset(itemsKey(address), String(r.uid), JSON.stringify(r));
    tx.zadd(DUE, r.until, memberOf(address, r.uid));
  }
  await tx.exec();
}

/** The mailbox's snoozed messages, soonest first. */
export async function listSnoozed(address: string): Promise<SnoozeRecord[]> {
  const all = await redis().hvals(itemsKey(address));
  return all
    .map(parse)
    .filter((r): r is SnoozeRecord => r !== null)
    .sort((a, b) => a.until - b.until || a.uid - b.uid);
}

export async function getSnoozed(address: string, uid: number): Promise<SnoozeRecord | null> {
  return parse(await redis().hget(itemsKey(address), String(uid)));
}

// KEYS: items, due.  ARGV: field, member.  Removes a record and its due entry together; returns the record.
const TAKE = `
local raw = redis.call('HGET', KEYS[1], ARGV[1])
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[2])
return raw
`;

/**
 * Takes records away (the person brought the messages back, or undid the
 * snooze). Once taken, no worker can claim them any more.
 */
export async function takeSnoozed(address: string, uids: number[]): Promise<SnoozeRecord[]> {
  const out: SnoozeRecord[] = [];
  for (const uid of uids) {
    const raw = (await redis().eval(TAKE, 2, itemsKey(address), DUE, String(uid), memberOf(address, uid))) as string | null;
    const record = parse(raw);
    if (record) out.push(record);
  }
  return out;
}

// KEYS: due, inflight.  ARGV: member, now.  Exactly one caller can ever get 1 for a given due entry.
const CLAIM = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) > tonumber(ARGV[2]) then return 0 end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
return 1
`;

/** Claims due records. Safe to call from any number of processes at once. */
export async function claimDueSnoozes(now = Date.now(), limit = 50): Promise<string[]> {
  const candidates = await redis().zrangebyscore(DUE, "-inf", String(now), "LIMIT", 0, limit);
  const claimed: string[] = [];
  for (const member of candidates) {
    if (Number(await redis().eval(CLAIM, 2, DUE, INFLIGHT, member, String(now))) === 1) claimed.push(member);
  }
  return claimed;
}

/** The record behind a claimed entry, or null when it was taken back in the meantime. */
export async function claimedRecord(member: string): Promise<SnoozeRecord | null> {
  const m = parseMember(member);
  return m ? getSnoozed(m.address, m.uid) : null;
}

// KEYS: items, inflight.  ARGV: field, member, until.  Drops the record, unless it was snoozed again meanwhile (a later "until").
const FINISH = `
redis.call('ZREM', KEYS[2], ARGV[2])
local raw = redis.call('HGET', KEYS[1], ARGV[1])
if raw and tonumber(cjson.decode(raw)['until']) <= tonumber(ARGV[3]) then redis.call('HDEL', KEYS[1], ARGV[1]) end
return 1
`;

/** The message is back in the Inbox, or gone: forget it. */
export async function finishSnooze(member: string, until: number): Promise<void> {
  const m = parseMember(member);
  if (!m) {
    await redis().zrem(INFLIGHT, member);
    return;
  }
  await redis().eval(FINISH, 2, itemsKey(m.address), INFLIGHT, String(m.uid), member, String(until));
}

// KEYS: items, inflight, due.  ARGV: field, member, json, at.  Only if the record is still there.
const RESCHEDULE = `
redis.call('ZREM', KEYS[2], ARGV[2])
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
redis.call('ZADD', KEYS[3], ARGV[4], ARGV[2])
return 1
`;

/** Tries again later (the mail server was away, or the password no longer works). */
export async function rescheduleSnooze(member: string, record: SnoozeRecord, at: number): Promise<void> {
  const m = parseMember(member);
  if (!m) return;
  await redis().eval(RESCHEDULE, 3, itemsKey(m.address), INFLIGHT, DUE, String(m.uid), member, JSON.stringify(record), String(at));
}

// KEYS: inflight, due.  ARGV: member, cutoff, now.  Puts an entry whose worker vanished back in line, once.
const REQUEUE = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) > tonumber(ARGV[2]) then return 0 end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[2], ARGV[3], ARGV[1])
return 1
`;

/**
 * A claimed entry whose worker never reported back (the process stopped).
 * Bringing a message back is safe to repeat: the next attempt finds it
 * already gone from Snoozed and only forgets the record.
 */
export async function sweepStaleSnoozes(now = Date.now(), staleMs = 10 * 60 * 1000): Promise<string[]> {
  const cutoff = now - staleMs;
  const members = await redis().zrangebyscore(INFLIGHT, "-inf", String(cutoff));
  const requeued: string[] = [];
  for (const member of members) {
    if (Number(await redis().eval(REQUEUE, 2, INFLIGHT, DUE, member, String(cutoff), String(now))) === 1) requeued.push(member);
  }
  return requeued;
}
