import { createHash } from "node:crypto";
import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";

/**
 * A plain fixed-window counter per mailbox, for actions that make the server
 * reach out to somebody else (an unsubscribe request or mail). The count is
 * taken before the action, in one step, so parallel requests cannot slip past.
 */
export async function takeToken(purpose: string, address: string, limit: number, windowSeconds: number): Promise<void> {
  const digest = createHash("sha256").update(address.toLowerCase()).digest("hex").slice(0, 32);
  const key = `${KEY_PREFIX}rate:${purpose}:${digest}`;
  const results = (await redis().multi().set(key, 0, "EX", windowSeconds, "NX").incr(key).ttl(key).exec()) ?? [];
  const count = Number(results[1]?.[1] ?? 0);
  const ttl = Number(results[2]?.[1] ?? windowSeconds);
  if (count > limit) {
    const retryAfter = Math.max(1, ttl);
    throw new HttpError(429, "too_many_requests", `That was done too often. Try again in ${Math.ceil(retryAfter / 60)} minutes.`, undefined, { "retry-after": String(retryAfter) });
  }
}
