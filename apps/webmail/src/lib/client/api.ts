import type { ApiErrorBody, UploadInfo } from "@/lib/shared/types";

/** An error from `/mailapi`, already worded for the person using the app. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

const OFFLINE = "The server could not be reached. Check your connection and try again.";

let csrfToken = "";

const ACCOUNT_KEY = "rexo-account";
let account: string | null = null;

/**
 * The mailbox this tab works on, when several are signed in. Kept per tab
 * (sessionStorage), and sent with every request as `X-Rexo-Account`, so
 * switching in one tab does not move another tab to a different mailbox.
 */
export function activeAccount(): string {
  if (account === null) {
    try {
      account = typeof window === "undefined" ? "" : (sessionStorage.getItem(ACCOUNT_KEY) ?? "");
    } catch {
      account = "";
    }
  }
  return account;
}

export function setActiveAccount(address: string): void {
  account = address;
  try {
    if (address) sessionStorage.setItem(ACCOUNT_KEY, address);
    else sessionStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
}

/** Headers every request to `/mailapi` carries. */
export function accountHeaders(): Record<string, string> {
  const a = activeAccount();
  return a ? { "x-rexo-account": a } : {};
}

/**
 * Adds `account=` to a `/mailapi` address used where no header can be sent:
 * picture sources, attachment links and downloads.
 */
export function withAccount(url: string): string {
  const a = activeAccount();
  if (!a || !url.startsWith("/mailapi/")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}account=${encodeURIComponent(a)}`;
}

/** Called once the session is known; every later change request carries the token. */
export function setCsrfToken(token: string): void {
  csrfToken = token;
}

function toLogin(): void {
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    // A full page load on purpose: it throws away every cached message held in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login?expired=1");
  }
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as ApiErrorBody;
    if (body?.error?.message) return new ApiError(response.status, body.error.code, body.error.message, body.error.fields ?? {});
  } catch {
    // Not JSON: fall through to a generic message.
  }
  return new ApiError(response.status, "unexpected", "The server gave an unexpected answer. Try again in a moment.");
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json", ...accountHeaders() };
  if (method !== "GET") headers["x-rexo-csrf"] = csrfToken;
  if (init.body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "offline", OFFLINE);
  }
  if (!response.ok) {
    const error = await parseError(response);
    // This tab's mailbox was signed out elsewhere: fall back to the browser's active one and ask again.
    if (error.status === 401 && error.code === "account_signed_out" && activeAccount() && !retried) {
      setActiveAccount("");
      return api<T>(path, init, true);
    }
    if (error.status === 401 && error.code === "signed_out") toLogin();
    throw error;
  }
  return (await response.json()) as T;
}

/** For SWR. */
export const fetcher = <T,>(path: string): Promise<T> => api<T>(path);

export interface UploadHandle {
  promise: Promise<UploadInfo>;
  abort: () => void;
}

/** Uploads one file and reports progress from 0 to 1. Uses XMLHttpRequest because fetch cannot report upload progress. */
export function uploadFile(file: File, onProgress: (fraction: number) => void): UploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<UploadInfo>((resolve, reject) => {
    xhr.open("PUT", `/mailapi/uploads?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("x-rexo-csrf", csrfToken);
    for (const [name, value] of Object.entries(accountHeaders())) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      const body = xhr.response as (UploadInfo & Partial<ApiErrorBody>) | null;
      if (xhr.status >= 200 && xhr.status < 300 && body) {
        onProgress(1);
        resolve(body);
        return;
      }
      if (xhr.status === 401) toLogin();
      reject(new ApiError(xhr.status, body?.error?.code ?? "unexpected", body?.error?.message ?? "The file could not be uploaded. Try again."));
    };
    xhr.onerror = () => reject(new ApiError(0, "offline", OFFLINE));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "The upload was cancelled."));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

/** signatures: adds a picture for signatures, sent as the raw request body. */
export async function uploadSignatureImage(file: File): Promise<{ id: string; url: string }> {
  let response: Response;
  try {
    response = await fetch(`/mailapi/signatures/images?filename=${encodeURIComponent(file.name)}`, {
      method: "PUT",
      headers: { "x-rexo-csrf": csrfToken, "content-type": file.type || "application/octet-stream", accept: "application/json", ...accountHeaders() },
      body: file,
    });
  } catch {
    throw new ApiError(0, "offline", OFFLINE);
  }
  if (!response.ok) {
    if (response.status === 401) toLogin();
    throw await parseError(response);
  }
  return (await response.json()) as { id: string; url: string };
}

/** mail-rules: a picture for a designed automatic reply, sent as the raw body. Answers with its public address. */
export async function uploadReplyImage(file: Blob, name: string): Promise<{ url: string; width: number | null; height: number | null }> {
  let response: Response;
  try {
    response = await fetch(`/mailapi/mail-rules/images?filename=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "x-rexo-csrf": csrfToken, "content-type": file.type || "application/octet-stream", accept: "application/json", ...accountHeaders() },
      body: file,
    });
  } catch {
    throw new ApiError(0, "offline", OFFLINE);
  }
  if (!response.ok) {
    if (response.status === 401) toLogin();
    throw await parseError(response);
  }
  return (await response.json()) as { url: string; width: number | null; height: number | null };
}

export function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}
