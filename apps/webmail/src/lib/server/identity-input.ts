import { HttpError } from "./errors";

/**
 * Checks for what the browser sends to the identity routes, before anything
 * is passed on to the API. The API checks again; these keep obvious junk and
 * oversized values from ever leaving webmail.
 */

const ID = /^[0-9a-fA-F-]{8,64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

/** A label for an app password or passkey: 1 to 60 characters, one line. */
export function parseName(value: unknown, field = "name"): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new HttpError(400, "invalid_request", "Give it a name.", { [field]: "Enter a name, like the app or device it is for." });
  if (name.length > 60) throw new HttpError(400, "invalid_request", "That name is too long.", { [field]: "Use 60 characters or fewer." });
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, "invalid_request", "That name cannot be used.", { [field]: "Use letters, numbers and spaces." });
  return name;
}

/** An id the API handed out (a UUID). Anything else never reaches a URL. */
export function parseId(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) {
    throw new HttpError(400, "invalid_request", "That item could not be found. Reload the page and try again.");
  }
  return value;
}

/** The typed mailbox password, for a confirmation step. */
export function parsePassword(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new HttpError(400, "invalid_request", "Enter your password to confirm.", { password: "Enter your password." });
  }
  if (value.length > 1024) throw new HttpError(400, "invalid_request", "That password is too long.", { password: "This password is not correct." });
  return value;
}

/**
 * The JSON the browser's passkey library produced. Only its shape is checked
 * here; the API verifies the signature.
 */
export function parsePasskeyResponse(value: unknown): Record<string, unknown> {
  const bad = () => new HttpError(400, "invalid_request", "The answer from your passkey could not be read. Try again.");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad();
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !B64URL.test(v.id) || v.id.length > 1400) throw bad();
  if (typeof v.rawId !== "string" || !B64URL.test(v.rawId) || v.rawId.length > 1400) throw bad();
  if (v.type !== "public-key") throw bad();
  if (!v.response || typeof v.response !== "object" || Array.isArray(v.response)) throw bad();
  return v;
}
