import { createHash } from "node:crypto";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Counts failed sign-ins per IP address and per mailbox address. Dovecot has
 * its own penalties; this stops the webmail being used as a fast guessing oracle.
 */

export const THROTTLE_WINDOW_SECONDS = 15 * 60;
export const MAX_FAILURES_PER_ADDRESS = 8;
export const MAX_FAILURES_PER_IP = 30;

function key(kind: "ip" | "addr", value: string): string {
  // Hashed so arbitrary user input never becomes part of a key name.
  const digest = createHash("sha256").update(value.toLowerCase()).digest("hex").slice(0, 32);
  return `${KEY_PREFIX}throttle:${kind}:${digest}`;
}

export interface ThrottleState {
  blocked: boolean;
  /** Seconds until another attempt is allowed. */
  retryAfter: number;
}

export async function checkThrottle(ip: string, address: string): Promise<ThrottleState> {
  const r = redis();
  const [ipCount, addrCount, ipTtl, addrTtl] = await Promise.all([
    r.get(key("ip", ip)),
    r.get(key("addr", address)),
    r.ttl(key("ip", ip)),
    r.ttl(key("addr", address)),
  ]);
  const ipBlocked = Number(ipCount ?? 0) >= MAX_FAILURES_PER_IP;
  const addrBlocked = Number(addrCount ?? 0) >= MAX_FAILURES_PER_ADDRESS;
  if (!ipBlocked && !addrBlocked) return { blocked: false, retryAfter: 0 };
  const waits = [ipBlocked ? ipTtl : 0, addrBlocked ? addrTtl : 0].map((t) => (t > 0 ? t : 0));
  return { blocked: true, retryAfter: Math.max(1, ...waits) };
}

async function bump(k: string): Promise<void> {
  // The window starts at the first failure and is not extended by later ones.
  // SET NX and INCR run in one transaction so a counter can never be left without an expiry.
  await redis().multi().set(k, 0, "EX", THROTTLE_WINDOW_SECONDS, "NX").incr(k).exec();
}

export async function recordFailure(ip: string, address: string): Promise<void> {
  await Promise.all([bump(key("ip", ip)), bump(key("addr", address))]);
}

/** A correct password clears the count for that mailbox, but not for the IP. */
export async function recordSuccess(address: string): Promise<void> {
  await redis().del(key("addr", address));
}
