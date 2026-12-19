import { deriveKey, open, seal } from "./crypto";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Snoozed mail coming back and messages sent later happen when nobody is
 * signed in, so the server needs the mailbox's password then. It is kept
 * sealed (AES-256-GCM under REXO_SECRET_KEY, bound to the mailbox), only
 * while there is such work pending, and replaced by the newest password
 * whenever the person uses webmail: the one a session signed in with may
 * have been changed, or withdrawn at sign-out if it was an app credential.
 */

export interface BackgroundCredential {
  password: string;
  /** When webmail last saw this password work (ms since 1970). */
  updatedAt: number;
}

const GRACE_SECONDS = 7 * 24 * 60 * 60;
const key = (address: string) => `${KEY_PREFIX}bgcred:${address.toLowerCase()}`;
const sealKey = (address: string) => deriveKey("background-credential/v1", Buffer.from(address.toLowerCase(), "utf8"));

function sealed(address: string, credential: BackgroundCredential): Buffer {
  return seal(sealKey(address), Buffer.from(JSON.stringify(credential), "utf8"), key(address));
}

export async function loadCredential(address: string): Promise<BackgroundCredential | null> {
  const raw = await redis().getBuffer(key(address));
  if (!raw) return null;
  const plain = open(sealKey(address), raw, key(address));
  if (!plain) return null;
  try {
    const v = JSON.parse(plain.toString("utf8")) as BackgroundCredential;
    return typeof v.password === "string" && typeof v.updatedAt === "number" ? v : null;
  } catch {
    return null;
  }
}

// KEYS: credential.  ARGV: sealed value, seconds it must at least live.  Never shortens what is already there.
const REMEMBER = `
local ttl = redis.call('TTL', KEYS[1])
local want = tonumber(ARGV[2])
if ttl > want then want = ttl end
redis.call('SET', KEYS[1], ARGV[1], 'EX', want)
return want
`;

/** Keeps the session's password until at least `untilMs`, plus a week for retries. */
export async function rememberCredential(session: { address: string; password: string }, untilMs: number, now = Date.now()): Promise<void> {
  const seconds = Math.max(60, Math.ceil((untilMs - now) / 1000) + GRACE_SECONDS);
  await redis().eval(REMEMBER, 1, key(session.address), sealed(session.address, { password: session.password, updatedAt: now }), String(seconds));
}

/**
 * Called as the person uses webmail: when background work is pending for the
 * mailbox and its password is not the one kept, the kept one is replaced.
 * Costs one Redis read when nothing is pending.
 */
export async function refreshCredential(session: { address: string; password: string }, now = Date.now()): Promise<void> {
  const current = await loadCredential(session.address);
  if (!current || current.password === session.password) return;
  await redis().set(key(session.address), sealed(session.address, { password: session.password, updatedAt: now }), "KEEPTTL", "XX");
}

export async function forgetCredential(address: string): Promise<void> {
  await redis().del(key(address));
}
