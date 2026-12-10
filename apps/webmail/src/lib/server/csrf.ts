import { safeEqual } from "./crypto";

export const CSRF_HEADER = "x-rexo-csrf";

/**
 * A state-changing request must come from our own pages. Browsers attach
 * `Origin` to every cross-site POST and cannot be made to lie about it, so a
 * request whose Origin is missing or names another site is refused.
 */
export function isSameOrigin(headers: Headers, extraAllowed: string[] = []): boolean {
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") return false;

  const origin = headers.get("origin");
  if (!origin || origin === "null") return false;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (extraAllowed.some((allowed) => allowed.toLowerCase() === origin.toLowerCase())) return true;

  // Behind Caddy the Host header is the public hostname; a hostile page cannot
  // change the Host its victim's browser sends, so comparing the two is sound.
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase();
  return host !== "" && host === originHost;
}

/** The per-session token, sent back by our own script in a header a form cannot set. */
export function hasValidCsrfToken(headers: Headers, expected: string): boolean {
  const given = headers.get(CSRF_HEADER);
  return typeof given === "string" && given.length > 0 && safeEqual(given, expected);
}
