import { createHash } from "node:crypto";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Limits sign-in attempts. Dovecot has its own penalties; this stops the
 * webmail being used as a fast guessing oracle.
 *
 * An attempt is counted BEFORE the password is checked, in one atomic step,
 * so a burst of parallel requests cannot all slip through while the first
 * IMAP check is still running.
 *
 * Three counters, each for a 15-minute window that starts at the first attempt:
 * - per IP address: stops one machine guessing across many mailboxes;
 * - per IP address and mailbox: the tight limit for one person guessing one password;
 * - per mailbox from anywhere: higher, so a stranger cannot lock somebody out
 *   with a handful of wrong passwords, but a spread-out attack is still capped.
 */

export const THROTTLE_WINDOW_SECONDS = 15 * 60;
export const MAX_ATTEMPTS_PER_IP = 30;
export const MAX_ATTEMPTS_PER_IP_AND_ADDRESS = 8;
export const MAX_ATTEMPTS_PER_ADDRESS = 50;

type Kind = "ip" | "ipaddr" | "addr";

function key(kind: Kind, value: string): string {
  // Hashed so arbitrary user input never becomes part of a key name.
  const digest = createHash("sha256").update(value.toLowerCase()).digest("hex").slice(0, 32);
  return `${KEY_PREFIX}throttle:${kind}:${digest}`;
}

function keysFor(ip: string, address: string): Record<Kind, string> {
  return {
    ip: key("ip", ip),
    ipaddr: key("ipaddr", `${ip}\n${address}`),
    addr: key("addr", address),
  };
}

const LIMITS: Record<Kind, number> = {
  ip: MAX_ATTEMPTS_PER_IP,
  ipaddr: MAX_ATTEMPTS_PER_IP_AND_ADDRESS,
  addr: MAX_ATTEMPTS_PER_ADDRESS,
};

export interface ThrottleState {
  blocked: boolean;
  /** Seconds until another attempt is allowed. */
  retryAfter: number;
}

/**
 * Counts this attempt and says whether it may go ahead. The window starts at
 * the first attempt and is not extended by later ones; SET NX and INCR run in
 * one transaction so a counter can never be left without an expiry.
 */
export async function reserveAttempt(ip: string, address: string): Promise<ThrottleState> {
  const keys = keysFor(ip, address);
  const kinds = Object.keys(keys) as Kind[];
  const tx = redis().multi();
  for (const kind of kinds) {
    tx.set(keys[kind], 0, "EX", THROTTLE_WINDOW_SECONDS, "NX").incr(keys[kind]).ttl(keys[kind]);
  }
  const results = (await tx.exec()) ?? [];
  let blocked = false;
  let retryAfter = 0;
  kinds.forEach((kind, i) => {
    const count = Number(results[i * 3 + 1]?.[1] ?? 0);
    const ttl = Number(results[i * 3 + 2]?.[1] ?? 0);
    if (count > LIMITS[kind]) {
      blocked = true;
      retryAfter = Math.max(retryAfter, ttl > 0 ? ttl : 1);
    }
  });
  return { blocked, retryAfter: blocked ? Math.max(1, retryAfter) : 0 };
}

/**
 * A correct password clears the counts that are about this mailbox. The
 * per-IP count stays, so one machine cannot alternate right and wrong
 * passwords to keep guessing other mailboxes.
 */
export async function recordSuccess(ip: string, address: string): Promise<void> {
  const keys = keysFor(ip, address);
  await redis().del(keys.ipaddr, keys.addr);
}

/** Gives the attempt back when it could not be checked at all (mail server down). */
export async function releaseAttempt(ip: string, address: string): Promise<void> {
  const keys = keysFor(ip, address);
  const tx = redis().multi();
  for (const k of Object.values(keys)) tx.decr(k);
  await tx.exec();
}
