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

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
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

export function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}
