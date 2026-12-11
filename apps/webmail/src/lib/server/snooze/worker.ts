import type { ImapFlow } from "imapflow";
import { loadCredential } from "../background-credential";
import { isAuthFailure, withImap } from "../imap";
import { returnFromSnooze } from "./mail";
import { claimDueSnoozes, claimedRecord, finishSnooze, parseMember, rescheduleSnooze, sweepStaleSnoozes, type SnoozeRecord } from "./store";

/**
 * Brings snoozed messages back when they are due. Runs inside every webmail
 * process; Redis decides which process handles which message, so running
 * more than one is safe and a message is never brought back twice.
 */

export type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;
export type Connect = (credential: { address: string; password: string }) => ImapRunner;

/** Its own pool slot per mailbox, since nobody may be signed in. */
const defaultConnect: Connect = (credential) => (fn) => withImap({ id: `snooze:${credential.address.toLowerCase()}`, ...credential }, fn);

/** After this long past its time, a message that cannot be brought back is left in Snoozed and forgotten. */
export const GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;
const AUTH_RETRY_MS = 15 * 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;

interface Claimed {
  member: string;
  record: SnoozeRecord;
}

async function retryLater(items: Claimed[], err: unknown, now: number): Promise<void> {
  for (const { member, record } of items) {
    const attempts = (record.attempts ?? 0) + 1;
    if (now - record.until > GIVE_UP_MS) {
      await finishSnooze(member, record.until);
      continue;
    }
    // A password that stopped working waits for the person to use webmail again, which stores the new one.
    const delay = isAuthFailure(err) ? AUTH_RETRY_MS : Math.min(60_000 * 2 ** (attempts - 1), MAX_RETRY_MS);
    await rescheduleSnooze(member, { ...record, attempts }, now + delay);
  }
}

async function processMailbox(address: string, items: Claimed[], connect: Connect, now: number): Promise<void> {
  const credential = await loadCredential(address);
  if (!credential) {
    await retryLater(items, { authenticationFailed: true }, now);
    return;
  }
  let outcome;
  try {
    outcome = await connect({ address, password: credential.password })((client) =>
      returnFromSnooze(
        client,
        items.map((i) => i.record),
      ),
    );
  } catch (err) {
    await retryLater(items, err, now);
    return;
  }
  const done = new Set([...outcome.returned, ...outcome.gone]);
  for (const item of items) if (done.has(item.record)) await finishSnooze(item.member, item.record.until);
}

/** Claims and brings back everything that is due now. Returns how many records were handled. */
export async function runDueSnoozes(connect: Connect = defaultConnect, now = Date.now()): Promise<number> {
  const members = await claimDueSnoozes(now);
  const byAddress = new Map<string, Claimed[]>();
  for (const member of members) {
    const record = await claimedRecord(member);
    const parsed = parseMember(member);
    // Taken back by hand, or snoozed again for later (its new due entry stays): nothing to do now.
    if (!record || !parsed || record.until > now) {
      await finishSnooze(member, 0);
      continue;
    }
    const list = byAddress.get(parsed.address) ?? [];
    list.push({ member, record });
    byAddress.set(parsed.address, list);
  }
  await Promise.all(
    [...byAddress].map(([address, items]) =>
      processMailbox(address, items, connect, now).catch(() => retryLater(items, null, now).catch(() => {})),
    ),
  );
  return members.length;
}

interface WorkerHolder {
  __rexoWebmailSnooze?: { stop: () => void };
}
const holder = globalThis as typeof globalThis & WorkerHolder;

/** Starts the regular check. Calling it again while it runs does nothing. */
export function startSnoozeWorker(connect: Connect = defaultConnect, intervalMs = 15_000): () => void {
  if (holder.__rexoWebmailSnooze) return holder.__rexoWebmailSnooze.stop;
  let running = false;
  let lastSweep = 0;
  let lastError = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueSnoozes(connect);
      if (Date.now() - lastSweep > 60_000) {
        lastSweep = Date.now();
        await sweepStaleSnoozes();
      }
    } catch (err) {
      if (Date.now() - lastError > 60_000) {
        lastError = Date.now();
        console.error("[webmail] snooze check failed:", (err as Error)?.name ?? "Error", (err as Error)?.message?.slice(0, 200) ?? "");
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  const stop = () => {
    clearInterval(timer);
    holder.__rexoWebmailSnooze = undefined;
  };
  holder.__rexoWebmailSnooze = { stop };
  return stop;
}
