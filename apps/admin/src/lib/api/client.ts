/**
 * The HTTP layer under every API call: base address, cookies, the CSRF
 * header, and turning any failure into one predictable error type.
 */

export const CSRF_COOKIE = "rexo_csrf";
export const CSRF_HEADER = "X-Rexo-CSRF";

export type QueryValue = string | number | boolean | null | undefined;

/** Second factors the API offers when sign-in needs one. */
export type MfaMethod = "totp" | "passkey";

export class ApiError extends Error {
  /** HTTP status, or 0 when the server could not be reached at all. */
  readonly status: number;
  readonly code: string;
  /** Per-field messages keyed by the field name the API used. */
  readonly fields: Record<string, string>;
  /** True when sign-in needs a two-step code (or a correct one) before it can finish. */
  readonly mfaRequired: boolean;
  /** Which second factors the account can use, when `mfaRequired` is true. */
  readonly mfaMethods: MfaMethod[];
  /**
   * WebAuthn request options for a passkey as the second factor, when the
   * account has passkeys. Pass to `startAuthentication({ optionsJSON })`.
   * Kept as plain JSON here; the passkey helpers give it its proper type.
   */
  readonly passkeyOptions: Record<string, unknown> | null;
  /** The API's id for this request, to quote when looking in the server logs. */
  readonly requestId: string | null;
  /** False when the answer did not come from the API (no connection, or a proxy's own error page). */
  readonly fromApi: boolean;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    fields?: Record<string, string>;
    mfaRequired?: boolean;
    mfaMethods?: MfaMethod[];
    passkeyOptions?: Record<string, unknown> | null;
    requestId?: string | null;
    fromApi?: boolean;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.fields = init.fields ?? {};
    this.mfaRequired = init.mfaRequired ?? false;
    this.mfaMethods = init.mfaMethods ?? [];
    this.passkeyOptions = init.passkeyOptions ?? null;
    this.requestId = init.requestId ?? null;
    this.fromApi = init.fromApi ?? false;
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }
  /**
   * The API itself is not answering: no connection, or the proxy in front of
   * it gave up. A 502 the API sent on purpose (for example "the mail queue
   * could not be reached") is not this: the API is fine and says what is wrong.
   */
  get isUnavailable(): boolean {
    if (this.status === 0) return true;
    return !this.fromApi && (this.status === 502 || this.status === 503 || this.status === 504);
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
  get isForbidden(): boolean {
    return this.status === 403;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

/** What to say when the API gave a status but no usable sentence. */
export function fallbackMessage(status: number): string {
  if (status === 0) return "Could not reach the server. Check your connection and try again.";
  if (status === 400 || status === 422) return "Some of the details are not valid. Check them and try again.";
  if (status === 401) return "You are signed out. Sign in again to continue.";
  if (status === 403) return "Your account does not have permission to do this.";
  if (status === 404) return "This could not be found. It may have been deleted.";
  if (status === 409) return "This clashes with something that already exists.";
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  if (status === 502 || status === 503 || status === 504) return "The Rexo API is not answering. It may be starting up or stopped.";
  if (status >= 500) return "The server had a problem. Try again in a moment.";
  return "Something went wrong. Try again.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toFields(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "string") out[key] = raw;
    else if (Array.isArray(raw) && raw.length > 0) out[key] = raw.map(String).join(" ");
  }
  return out;
}

function toMfaMethods(value: unknown): MfaMethod[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is MfaMethod => item === "totp" || item === "passkey");
}

/**
 * Builds an ApiError from a failed response's status and parsed body. The API
 * always answers `{ error: { code, message, fields?, requestId } }`; sign-in
 * adds `mfaRequired: true` beside it when a two-step code is needed, with
 * `mfaMethods` and, for passkeys, `passkeyOptions`.
 */
export function errorFromResponse(status: number, body: unknown): ApiError {
  const fromApi = isRecord(body) && isRecord(body.error) && typeof body.error.code === "string";
  const envelope = isRecord(body) && isRecord(body.error) ? body.error : {};
  const code = typeof envelope.code === "string" && envelope.code ? envelope.code : `http_${status}`;
  const message =
    typeof envelope.message === "string" && envelope.message.trim() ? envelope.message : fallbackMessage(status);
  const mfaRequired = status === 401 && isRecord(body) && body.mfaRequired === true;
  return new ApiError({
    status,
    code,
    message,
    fields: toFields(envelope.fields),
    mfaRequired,
    mfaMethods: mfaRequired && isRecord(body) ? toMfaMethods(body.mfaMethods) : [],
    passkeyOptions: mfaRequired && isRecord(body) && isRecord(body.passkeyOptions) ? body.passkeyOptions : null,
    requestId: typeof envelope.requestId === "string" ? envelope.requestId : null,
    fromApi,
  });
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError({ status: 0, code: "network_error", message: fallbackMessage(0) });
}

export function readCookie(cookieString: string, name: string): string | null {
  for (const part of cookieString.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

/** Query string with empty values left out, so `?q=` never reaches the API. */
export function buildQuery(params?: object): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, QueryValue>)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export interface RequestOptions {
  query?: object;
  body?: unknown;
  /** Send these bytes as they are instead of a JSON body (campaign image uploads). */
  raw?: { body: Blob; contentType: string };
  /** Do not treat a 401 from this call as "the session ended". */
  quietUnauthorized?: boolean;
  signal?: AbortSignal;
}

export interface HttpOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  /** Returns the document's cookie string. Replaced in tests. */
  getCookies?: () => string;
  /** Called when an authenticated call comes back 401. */
  onUnauthorized?: () => void;
}

export interface Http {
  get<T>(path: string, options?: RequestOptions): Promise<T>;
  post<T>(path: string, options?: RequestOptions): Promise<T>;
  patch<T>(path: string, options?: RequestOptions): Promise<T>;
  put<T>(path: string, options?: RequestOptions): Promise<T>;
  delete<T>(path: string, options?: RequestOptions): Promise<T>;
  setUnauthorizedHandler(handler: (() => void) | undefined): void;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createHttp(options: HttpOptions): Http {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const getCookies = options.getCookies ?? (() => (typeof document === "undefined" ? "" : document.cookie));
  let onUnauthorized = options.onUnauthorized;

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.raw) headers["Content-Type"] = opts.raw.contentType;
    else if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (!SAFE_METHODS.has(method)) {
      // Double-submit: the API compares this header with the rexo_csrf cookie.
      const csrf = readCookie(getCookies(), CSRF_COOKIE);
      if (csrf) headers[CSRF_HEADER] = csrf;
    }

    const doFetch = options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}${buildQuery(opts.query)}`, {
        method,
        headers,
        body: opts.raw ? opts.raw.body : opts.body === undefined ? undefined : JSON.stringify(opts.body),
        credentials: "include",
        cache: "no-store",
        signal: opts.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw toApiError(error);
    }

    const text = response.status === 204 ? "" : await response.text().catch(() => "");
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        // A proxy error page or similar. Successful calls must be JSON.
        if (response.ok) {
          throw new ApiError({
            status: response.status,
            code: "bad_response",
            message: "The server sent an answer the panel could not read. Try again.",
          });
        }
      }
    }

    if (!response.ok) {
      const error = errorFromResponse(response.status, body);
      if (error.isUnauthorized && !error.mfaRequired && !opts.quietUnauthorized) onUnauthorized?.();
      throw error;
    }
    return body as T;
  }

  return {
    get: (path, opts) => request("GET", path, opts),
    post: (path, opts) => request("POST", path, opts),
    patch: (path, opts) => request("PATCH", path, opts),
    put: (path, opts) => request("PUT", path, opts),
    delete: (path, opts) => request("DELETE", path, opts),
    setUnauthorizedHandler(handler) {
      onUnauthorized = handler;
    },
  };
}
