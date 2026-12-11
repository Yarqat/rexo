import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Calling route handlers directly, as Next.js would: a Request with the
 * session cookie (mocked through next/headers in each test file), the
 * same-origin headers and the CSRF token on changes.
 */

export const ORIGIN = "https://mail.example.org";

export interface CallOptions {
  /** The CSRF token to send; null sends none. */
  csrf?: string | null;
  origin?: string | null;
}

export function makeRequest(method: string, path: string, body: unknown, csrf: string, options: CallOptions = {}): Request {
  const mutating = method !== "GET" && method !== "HEAD";
  const headers: Record<string, string> = { "x-forwarded-host": "mail.example.org" };
  if (mutating) {
    const origin = options.origin === undefined ? ORIGIN : options.origin;
    if (origin) headers.origin = origin;
    const token = options.csrf === undefined ? csrf : options.csrf;
    if (token) headers["x-rexo-csrf"] = token;
    if (body !== undefined) headers["content-type"] = "application/json";
  }
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

export interface Reply<T = Record<string, unknown>> {
  status: number;
  body: T & { error?: { code: string; message: string; fields?: Record<string, string> } };
}

export async function send<T = Record<string, unknown>>(handler: (r: Request) => Promise<Response>, request: Request): Promise<Reply<T>> {
  const res = await handler(request);
  return { status: res.status, body: (await res.json()) as Reply<T>["body"] };
}

/** A stand-in for the API's internal routes; `answer` decides each reply by path. */
export interface ApiStub {
  url: string;
  answer: (path: string, method: string) => { status: number; body: unknown };
  calls: string[];
  stop: () => Promise<void>;
}

export async function startApiStub(): Promise<ApiStub> {
  const stub: ApiStub = { url: "", answer: () => ({ status: 404, body: { error: { code: "not_found", message: "Not found" } } }), calls: [], stop: async () => {} };
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = (req.url ?? "").replace(/^\/api\/v1\/internal/, "").split("?")[0]!;
      stub.calls.push(`${req.method} ${path}`);
      const { status, body } = stub.answer(path, req.method ?? "GET");
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.stop = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return stub;
}

export const READ_ONLY_MAILBOX = { address: "support@example.org", displayName: "Support", shared: true, rights: { read: true, write: false, sendAs: false, sendOnBehalf: false } };
export const WRITABLE_MAILBOX = { address: "team@example.org", displayName: "Team", shared: true, rights: { read: true, write: true, sendAs: false, sendOnBehalf: false } };
