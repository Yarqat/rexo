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
}

interface Stored {
  address: string;
  password: string;
  csrf: string;
  createdAt: number;
  credentialId?: string;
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

export async function createSession(address: string, password: string, extra: { credentialId?: string } = {}): Promise<Session> {
  const id = randomBytes(32).toString("base64url");
  const stored: Stored = { address, password, csrf: randomToken(), createdAt: Date.now(), ...(extra.credentialId ? { credentialId: extra.credentialId } : {}) };
  const key = redisKey(id);
  const sealed = seal(sessionKey(id), Buffer.from(JSON.stringify(stored), "utf8"), key);
  await redis().set(key, sealed, "EX", SESSION_TTL_SECONDS);
  return { id, ...stored };
}

/** Loads a session and pushes its expiry another 12 hours out. */
export async function loadSession(id: string | undefined): Promise<Session | null> {
  if (!id || !ID_PATTERN.test(id)) return null;
  const key = redisKey(id);
  const sealed = await redis().getexBuffer(key, "EX", SESSION_TTL_SECONDS);
  if (!sealed) return null;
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
    return { id, ...stored };
  } catch {
    return null;
  }
}

export async function destroySession(id: string | undefined): Promise<void> {
  if (!id || !ID_PATTERN.test(id)) return;
  await redis().del(redisKey(id));
}
