import { HttpError } from "./errors";

/**
 * Small checks shared by the /mailapi/sharing routes. Values from the
 * browser are reduced to exactly what the API expects before they are
 * passed on.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUEUE_ID_RE = /^[A-F0-9]{6,20}$/;

/** The path segment right after `after` in the request URL, e.g. the id in /mailapi/sharing/delegates/<id>. */
export function segmentAfter(url: URL, after: string, offset = 1): string {
  const parts = url.pathname.split("/").filter(Boolean);
  const index = parts.lastIndexOf(after);
  return index === -1 ? "" : decodeURIComponent(parts[index + offset] ?? "");
}

export function requireId(value: string, what: string): string {
  if (!UUID_RE.test(value)) throw new HttpError(404, "not_found", `That ${what} was not found. It may have been removed.`);
  return value.toLowerCase();
}

export function requireQueueId(value: string): string {
  if (!QUEUE_ID_RE.test(value)) throw new HttpError(404, "not_found", "That message is no longer waiting. Someone may have dealt with it already.");
  return value;
}

/** Only the boolean fields named, and only when they really are booleans. */
export function pickBooleans<K extends string>(body: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, boolean>> {
  const out: Partial<Record<K, boolean>> = {};
  for (const key of keys) {
    if (typeof body[key] === "boolean") out[key] = body[key] as boolean;
  }
  return out;
}

export function requireAddress(value: unknown): string {
  const address = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[^\s@]{1,64}@[^\s@]{1,253}$/.test(address)) {
    throw new HttpError(400, "invalid_address", "Enter the full address of a mailbox, such as name@example.org.", { address: "Enter a full address." });
  }
  return address;
}
