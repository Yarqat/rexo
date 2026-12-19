import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Sets a strict Content-Security-Policy on every page. Scripts run only with
 * the per-request nonce; nothing is loaded from any other server.
 *
 * `style-src 'unsafe-inline'` is deliberate: a message's own inline styles are
 * shown inside the sandboxed reading frame, which inherits this policy. Styles
 * cannot run code, and the frame's own policy blocks every network request
 * a style could try to make.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  // Pages show private mail: never keep them in a shared or back/forward cache.
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  // Pages only. /mailapi routes set their own headers and must not have their
  // request bodies buffered here (uploads are larger than the proxy's limit).
  matcher: [{ source: "/((?!mailapi/|_next/static|_next/image|icon.svg|favicon.ico).*)" }],
};
