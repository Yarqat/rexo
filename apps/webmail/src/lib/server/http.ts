import type { ImapFlow } from "imapflow";
import { cookies } from "next/headers";
import type { ApiErrorBody } from "@/lib/shared/types";
import { refreshAccountCookies, resolveSession, signOutOf } from "./accounts";
import { hasValidCsrfToken, isSameOrigin } from "./csrf";
import { cookieSecure, extraAllowedOrigins } from "./env";
import { HttpError } from "./errors";
import { isAuthFailure, withImap } from "./imap";
import { PoolTimeoutError } from "./pool";
import { SESSION_COOKIE, type Session } from "./session";

const BASE_HEADERS: Record<string, string> = {
  // Mail content must never be kept by a shared cache or the back/forward cache of a public computer.
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function errorResponse(err: HttpError): Response {
  const body: ApiErrorBody = { error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) } };
  return json(body, err.status, err.headers);
}

/**
 * Slides the lifetime of this browser's session cookies and drops expired
 * mailboxes from its list. It does not change which mailbox is active: a tab
 * working on another mailbox through X-Rexo-Account must not switch the
 * others. `id` becomes active only when the browser has no active mailbox.
 */
export async function setSessionCookie(id: string): Promise<void> {
  await refreshAccountCookies(id);
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, "", { httpOnly: true, secure: cookieSecure(), sameSite: "lax", path: "/", maxAge: 0 });
}

/**
 * The mailbox this request works on: the browser's active session, or the one
 * a tab names with `X-Rexo-Account` (or `?account=` on GET) if it is signed in on this browser.
 */
export async function currentSession(request?: Request): Promise<Session | null> {
  return resolveSession(request);
}

/** The address of the browser, as reported by the reverse proxy in front of us. */
export function clientIp(request: Request): string {
  // Caddy replaces X-Forwarded-For unless the sender is a trusted proxy, and
  // appends otherwise, so the last entry is the one our own proxy vouches for.
  const forwarded = request.headers.get("x-forwarded-for");
  const last = forwarded?.split(",").pop()?.trim();
  return last || "unknown";
}

export function assertSameOrigin(request: Request): void {
  if (!isSameOrigin(request.headers, extraAllowedOrigins())) {
    throw new HttpError(403, "bad_origin", "This request did not come from the webmail page. Reload the page and try again.");
  }
}

/** Turns anything thrown below a route into an error the interface can show. */
function translate(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof PoolTimeoutError) {
    return new HttpError(503, "busy", "The mail server is busy. Wait a moment and try again.");
  }
  const e = err as { code?: string; name?: string; responseStatus?: string; responseText?: string; message?: string; authenticationFailed?: boolean };
  if (e?.authenticationFailed) {
    // Reached only for a temporary failure; a wrong password is handled before this.
    return new HttpError(503, "mail_server_unavailable", "The mail server cannot check sign-ins right now. Try again in a moment.");
  }
  if (e?.name === "MaxRetriesPerRequestError") {
    return new HttpError(503, "store_unavailable", "The server cannot reach its session store right now. Try again in a moment; if it continues, tell your administrator.");
  }
  if (e?.responseStatus === "NO" || e?.responseStatus === "BAD") {
    // The mail server understood the request and said no, e.g. "Mailbox already exists".
    const detail = (e.responseText ?? "").replace(/\s*\([\d.]+ \+ [\d.]+ secs\)\.?$/, "").trim();
    return new HttpError(400, "mail_server_refused", detail ? `The mail server refused: ${detail}` : "The mail server refused that request.");
  }
  const network = ["NoConnection", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ETIMEOUT", "EConnectionClosed", "CONNECT_TIMEOUT", "GREETING_TIMEOUT"];
  if (e?.code && network.includes(e.code)) {
    return new HttpError(503, "mail_server_unavailable", "The mail server is not answering. Try again in a moment; if it continues, tell your administrator.");
  }
  // Details go to the server log only, and never include credentials: we log the name and code.
  console.error("[webmail] unexpected error:", (err as Error)?.name ?? "Error", e?.code ?? "", (e?.message ?? "").slice(0, 300));
  return new HttpError(500, "internal", "Something went wrong on the server. Try again; if it continues, tell your administrator.");
}

export interface RouteContext {
  request: Request;
  url: URL;
  session: Session;
  /** Runs a function with one of this session's IMAP connections. */
  imap: <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;
}

type Handler = (ctx: RouteContext) => Promise<Response>;

/**
 * Wraps a route for signed-in users. Every method other than GET and HEAD
 * must come from our own origin and carry the session's CSRF token.
 */
export function authed(handler: Handler): (request: Request) => Promise<Response> {
  return async (request) => {
    let session: Session | null = null;
    try {
      const mutating = request.method !== "GET" && request.method !== "HEAD";
      if (mutating) assertSameOrigin(request);
      session = await currentSession(request);
      if (!session) throw new HttpError(401, "signed_out", "You are signed out. Sign in again to continue.");
      if (mutating && !hasValidCsrfToken(request.headers, session.csrf)) {
        throw new HttpError(403, "bad_csrf", "This page is out of date. Reload it and try again.");
      }
      const s = session;
      return await handler({ request, url: new URL(request.url), session: s, imap: (fn) => withImap(s, fn) });
    } catch (err) {
      if (isAuthFailure(err) && session) {
        // The password no longer works (changed, or the mailbox was suspended): end that session only.
        await signOutOf(session).catch(() => {});
        return errorResponse(new HttpError(401, "signed_out", "Your password no longer works here. Sign in again."));
      }
      return errorResponse(translate(err));
    }
  };
}

/** Wraps a route that works without a session (sign-in, health). */
export function open(handler: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      return await handler(request);
    } catch (err) {
      return errorResponse(translate(err));
    }
  };
}

export async function readJson<T>(request: Request, maxBytes = 2 * 1024 * 1024): Promise<T> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "unsupported_type", "The request must be JSON.");
  }
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) {
    throw new HttpError(413, "too_large", "That is too much text to save in one go.");
  }
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "too_large", "That is too much text to save in one go.");
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
    return parsed as T;
  } catch {
    throw new HttpError(400, "invalid_json", "The request could not be read.");
  }
}

export function requireString(value: unknown, field: string, max = 1000): string {
  if (typeof value !== "string" || value.length > max) {
    throw new HttpError(400, "invalid_request", `The field "${field}" is missing or too long.`);
  }
  return value;
}

export function requireFolder(value: unknown): string {
  const folder = requireString(value, "folder", 500);
  if (!folder || /[\u0000-\u001f]/.test(folder)) throw new HttpError(400, "invalid_request", "Choose a folder.");
  return folder;
}

/** A list of 1 to `max` message UIDs, without duplicates. */
export function requireUids(value: unknown, max = 1000): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw new HttpError(400, "invalid_request", `Select between 1 and ${max.toLocaleString("en")} messages.`);
  }
  return [...new Set(value.map(requireUid))];
}

/**
 * A time in the future, as ISO text, between `minMs` and `maxMs` from now.
 * A few seconds of slack allow for the clock and the trip from the browser.
 */
export function requireFutureTime(value: unknown, field: string, minMs: number, maxMs: number, now = Date.now()): number {
  const at = typeof value === "string" && value.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) throw new HttpError(400, "invalid_time", "Choose a date and time.", { [field]: "Choose a date and time." });
  if (at < now + minMs - 5_000 || at > now + maxMs) {
    throw new HttpError(400, "invalid_time", "Choose a time between one minute and one year from now.", { [field]: "Choose a time between one minute and one year from now." });
  }
  return at;
}

export function requireUid(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 0xffffffff) {
    throw new HttpError(400, "invalid_request", "That message reference is not valid.");
  }
  return n;
}
