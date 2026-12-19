import { createHash, randomBytes } from "node:crypto";
import { deriveKey, open, randomToken, seal } from "./crypto";
import { KEY_PREFIX, redis } from "./redis";

export const SESSION_COOKIE = "rexo_mail_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

export interface Session {
  id: string;
  address: string;
  password: string;
  csrf: string;
  createdAt: number;
  /**
   * Set when `password` is a sign-in credential the API issued for this
   * session (the organisation requires app passwords); revoked at sign-out.
   */
  credentialId?: string;
  /**
   * encrypted-storage: a recovery key the API made for this person and that
   * they have not confirmed saving yet. Shown once more on reload, removed as
   * soon as they confirm. Sealed like the password.
   */
  recoveryKey?: string;
}

interface Stored {
  address: string;
  password: string;
  csrf: string;
  createdAt: number;
  credentialId?: string;
  recoveryKey?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The Redis key is a hash of the session id and the encryption key is derived
 * from the id itself, so a copy of Redis is not enough to use a session or to
 * read a password: that also needs REXO_SECRET_KEY and the user's cookie.
 */
function redisKey(id: string): string {
  return `${KEY_PREFIX}session:${createHash("sha256").update(id).digest("hex")}`;
}

function sessionKey(id: string): Buffer {
  return deriveKey("session/v1", Buffer.from(id, "utf8"));
}

export async function createSession(address: string, password: string, extra: { credentialId?: string; recoveryKey?: string } = {}): Promise<Session> {
  const id = randomBytes(32).toString("base64url");
  const stored: Stored = {
    address,
    password,
    csrf: randomToken(),
    createdAt: Date.now(),
    ...(extra.credentialId ? { credentialId: extra.credentialId } : {}),
    ...(extra.recoveryKey ? { recoveryKey: extra.recoveryKey } : {}),
  };
  const key = redisKey(id);
  const sealed = seal(sessionKey(id), Buffer.from(JSON.stringify(stored), "utf8"), key);
  await redis().set(key, sealed, "EX", SESSION_TTL_SECONDS);
  return { id, ...stored };
}

/**
 * Changes what a session holds (a new password after a change, a recovery
 * key to show) without touching its id, CSRF token or expiry. `null` removes
 * a field. Does nothing for a session that has ended meanwhile.
 */
export async function updateSession(
  session: Session,
  patch: { password?: string; credentialId?: string | null; recoveryKey?: string | null },
): Promise<Session> {
  const { id, ...current } = session;
  const next: Stored = { ...current };
  if (patch.password !== undefined) next.password = patch.password;
  if (patch.credentialId === null) delete next.credentialId;
  else if (patch.credentialId !== undefined) next.credentialId = patch.credentialId;
  if (patch.recoveryKey === null) delete next.recoveryKey;
  else if (patch.recoveryKey !== undefined) next.recoveryKey = patch.recoveryKey;
  const key = redisKey(id);
  const sealed = seal(sessionKey(id), Buffer.from(JSON.stringify(next), "utf8"), key);
  await redis().set(key, sealed, "KEEPTTL", "XX");
  return { id, ...next };
}

/** True for something shaped like a session id; says nothing about whether it is signed in. */
export function isSessionId(id: unknown): id is string {
  return typeof id === "string" && ID_PATTERN.test(id);
}

/** Opens a sealed record; an unreadable one (tampered with, or sealed under an old secret) is deleted. */
async function unseal(id: string, key: string, sealed: Buffer): Promise<Session | null> {
  const plain = open(sessionKey(id), sealed, key);
  if (!plain) {
    // Unreadable means tampered with or sealed under an old secret: useless either way.
    await redis().del(key);
    return null;
  }
  try {
    const stored = JSON.parse(plain.toString("utf8")) as Stored;
    if (typeof stored.address !== "string" || typeof stored.password !== "string" || typeof stored.csrf !== "string") {
      return null;
    }
    if (stored.credentialId !== undefined && typeof stored.credentialId !== "string") return null;
    if (stored.recoveryKey !== undefined && typeof stored.recoveryKey !== "string") delete stored.recoveryKey;
    return { id, ...stored };
  } catch {
    return null;
  }
}

/** Loads a session and pushes its expiry another 12 hours out. */
export async function loadSession(id: string | undefined): Promise<Session | null> {
  if (!isSessionId(id)) return null;
  const key = redisKey(id);
  const sealed = await redis().getexBuffer(key, "EX", SESSION_TTL_SECONDS);
  if (!sealed) return null;
  return unseal(id, key, sealed);
}

/**
 * Reads several sessions in one round trip WITHOUT extending their expiry,
 * for looking through the other mailboxes signed in on this browser. Only the
 * session a request actually uses slides, so a mailbox nobody has opened for
 * 12 hours still expires while the others are in use. Missing, expired and
 * unreadable sessions are left out; the order of `ids` is kept.
 */
export async function peekSessions(ids: string[]): Promise<Session[]> {
  const valid = ids.filter(isSessionId);
  if (valid.length === 0) return [];
  const keys = valid.map(redisKey);
  const values = await redis().mgetBuffer(...keys);
  const sessions = await Promise.all(valid.map((id, i) => (values[i] ? unseal(id, keys[i]!, values[i]!) : Promise.resolve(null))));
  return sessions.filter((s): s is Session => s !== null);
}

export async function destroySession(id: string | undefined): Promise<void> {
  if (!isSessionId(id)) return;
  await redis().del(redisKey(id));
}
