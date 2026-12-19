import { internalApiToken, internalApiUrl } from "./env";
import { HttpError } from "./errors";

/**
 * Calls the API's internal routes (/api/v1/internal/*) for the signed-in
 * mailbox. Server-only: the token never reaches the browser.
 *
 * Only call this with the address from the verified webmail session; the API
 * trusts it.
 */

export const INTERNAL_TOKEN_HEADER = "X-Rexo-Internal-Token";
export const MAILBOX_HEADER = "X-Rexo-Mailbox";
export const DEFAULT_TIMEOUT_MS = 10_000;

export interface InternalApiInit {
  /** Default GET, or POST when a body is given. */
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is instead of JSON, with this Content-Type (picture uploads). */
  raw?: { body: Buffer; contentType: string };
  /** Added to the URL; undefined values are left out. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Default 10 seconds. */
  timeoutMs?: number;
  /** Aborts the call early, e.g. when the browser goes away. */
  signal?: AbortSignal;
}

/**
 * An internal call that did not succeed. It is an HttpError, so a route built
 * with `authed` shows its message as is. `upstreamStatus` is what the API
 * answered (0 when it could not be reached).
 */
export class InternalApiError extends HttpError {
  constructor(
    status: number,
    code: string,
    message: string,
    readonly upstreamStatus: number,
    fields?: Record<string, string>,
    headers?: Record<string, string>,
    /** The API's own error code, kept even when the status is translated (e.g. 401). */
    readonly upstreamCode?: string,
  ) {
    super(status, code, message, fields, headers);
    this.name = "InternalApiError";
  }
}

const unavailable = (upstreamStatus: number, upstreamCode?: string) =>
  new InternalApiError(
    503,
    "internal_api_unavailable",
    "This part of webmail is not available right now. Try again later; if it continues, tell your administrator.",
    upstreamStatus,
    undefined,
    undefined,
    upstreamCode,
  );

function buildUrl(path: string, query: InternalApiInit["query"]): string {
  // Only paths below /api/v1/internal, never another host or a way out of it.
  if (!/^\/[A-Za-z0-9\-._~/%]*$/.test(path) || path.startsWith("//") || /(^|\/)\.\.?(\/|$)/.test(path) || /%2e|%2f/i.test(path)) {
    throw new Error(`Internal API path "${path}" must be a plain path such as "/me".`);
  }
  const url = new URL(`${internalApiUrl()}/api/v1/internal${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; fields?: unknown };
}

function fromResponse(status: number, body: unknown, retryAfter: string | null): InternalApiError {
  const error = (body as ErrorBody | null)?.error;
  const code = typeof error?.code === "string" ? error.code : "internal_api_error";
  const message = typeof error?.message === "string" ? error.message : "Something went wrong. Try again in a moment.";
  const fields =
    error?.fields && typeof error.fields === "object" ? (error.fields as Record<string, string>) : undefined;
  // A refused token is a server set-up problem, not the person's: never
  // answer 401, which the page would read as "your session ended".
  if (status === 401) return unavailable(status, code);
  if (status === 429) {
    return new InternalApiError(429, code, message, status, fields, retryAfter ? { "retry-after": retryAfter } : undefined, code);
  }
  if (status >= 500) {
    return new InternalApiError(502, code, "The server could not finish this request. Try again in a moment.", status, undefined, undefined, code);
  }
  return new InternalApiError(status, code, message, status, fields, undefined, code);
}

/**
 * Calls `path` (relative to /api/v1/internal, e.g. "/me") as `address` and
 * returns the parsed JSON body, or undefined for an empty one. Throws
 * InternalApiError for any failure, including a timeout.
 */
export async function internalApi<T = unknown>(address: string, path: string, init: InternalApiInit = {}): Promise<T> {
  const token = internalApiToken();
  if (!token) throw unavailable(0);
  const mailbox = address.trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]{1,253}$/.test(mailbox)) {
    throw new Error("internalApi needs the signed-in mailbox address.");
  }

  const url = buildUrl(path, init.query);
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signals = [AbortSignal.timeout(timeoutMs), ...(init.signal ? [init.signal] : [])];
  const headers: Record<string, string> = {
    accept: "application/json",
    [INTERNAL_TOKEN_HEADER]: token,
    [MAILBOX_HEADER]: mailbox,
  };
  let body: string | Blob | undefined;
  if (init.raw) {
    headers["content-type"] = init.raw.contentType;
    body = new Blob([new Uint8Array(init.raw.body)], { type: init.raw.contentType });
  } else if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      signal: AbortSignal.any(signals),
      redirect: "error",
      cache: "no-store",
    });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    if ((err as { name?: string })?.name === "TimeoutError") {
      throw new InternalApiError(504, "internal_api_timeout", "The server took too long to answer. Try again in a moment.", 0);
    }
    throw unavailable(0);
  }

  const text = await response.text();
  let parsed: unknown;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new InternalApiError(502, "internal_api_bad_response", "The server sent an answer webmail could not read. Try again in a moment.", response.status);
    }
  }
  if (!response.ok) throw fromResponse(response.status, parsed ?? null, response.headers.get("retry-after"));
  return parsed as T;
}

/** What GET /me returns: the mailbox the API resolved, with display name and quota. */
export interface InternalMe {
  address: string;
  mailboxId: string;
  domainId: string;
  organizationId: string;
  displayName: string;
  /** 0 means unlimited. */
  quotaMb: number;
  usedMb: number | null;
  usageUpdatedAt: string | null;
}

// --- AI drafting ---

/**
 * Like internalApi, for a POST whose successful answer is streamed (AI
 * drafts): returns the open response for the caller to pass on as it
 * arrives. A refusal before the stream starts (switched off, limit reached,
 * invalid request) is thrown as InternalApiError, exactly as internalApi
 * would. `signal` aborts the upstream request, e.g. when the person cancels.
 */
export async function internalApiStream(address: string, path: string, body: unknown, signal: AbortSignal, connectTimeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const token = internalApiToken();
  if (!token) throw unavailable(0);
  const mailbox = address.trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]{1,253}$/.test(mailbox)) throw new Error("internalApiStream needs the signed-in mailbox address.");
  // The time limit covers getting an answer started, not the whole stream: a long draft may take a while to write.
  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(), connectTimeoutMs);
  let response: Response;
  try {
    response = await fetch(buildUrl(path, undefined), {
      method: "POST",
      headers: { accept: "application/x-ndjson, application/json", "content-type": "application/json", [INTERNAL_TOKEN_HEADER]: token, [MAILBOX_HEADER]: mailbox },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, connect.signal]),
      redirect: "error",
      cache: "no-store",
    });
  } catch (err) {
    if (signal.aborted) throw err;
    if (connect.signal.aborted) throw new InternalApiError(504, "internal_api_timeout", "The server took too long to answer. Try again in a moment.", 0);
    throw unavailable(0);
  } finally {
    clearTimeout(timer);
  }
  if (response.ok) return response;
  const text = await response.text().catch(() => "");
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  throw fromResponse(response.status, parsed, response.headers.get("retry-after"));
}
