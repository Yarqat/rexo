import { randomToken } from "../crypto";
import { KEY_PREFIX, redis } from "../redis";
import { isUndoPlan, type UndoPlan } from "./plan";

/**
 * Undo plans are kept on the server, not trusted from the browser, and each
 * can be used once. They outlive the ten-second "Undo" button by a margin so
 * a slow connection does not lose the chance.
 */
export const UNDO_TTL_SECONDS = 120;
const ID_PATTERN = /^[A-Za-z0-9_-]{16}$/;

const key = (address: string, id: string) => `${KEY_PREFIX}undo:${address.toLowerCase()}:${id}`;

export async function saveUndo(address: string, plan: UndoPlan): Promise<string> {
  const id = randomToken(12);
  await redis().set(key(address, id), JSON.stringify(plan), "EX", UNDO_TTL_SECONDS);
  return id;
}

/** Hands out a plan once: a second request for the same id finds nothing. */
export async function takeUndo(address: string, id: string): Promise<UndoPlan | null> {
  if (!ID_PATTERN.test(id)) return null;
  const raw = await redis().getdel(key(address, id));
  if (!raw) return null;
  try {
    const plan: unknown = JSON.parse(raw);
    return isUndoPlan(plan) ? plan : null;
  } catch {
    return null;
  }
}
