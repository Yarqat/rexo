/**
 * Getting back into the panel after a forgotten password: the command for
 * anyone with access to the server, and the one-time links an owner (or an
 * organisation's administrator) makes under Access, Administrators.
 */

import { helpUrl } from "./help";

/** What to run on the server. Works for any administrator, the owner included. */
export const RESET_COMMAND = "sudo rexo reset-admin-password";

/** The guide's section on both ways back in. */
export const RESET_HELP_URL = helpUrl("admin-password");

/** The panel's address prefix (next.config.ts basePath). */
export const BASE_PATH = "/admin";

/**
 * The link to pass on, built from the address the panel is open at. The
 * token goes after `#`, so it never reaches the server in a request line,
 * a proxy log or a Referer header; the page reads it and posts it.
 */
export function resetLinkFor(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}${BASE_PATH}/reset-password#${token}`;
}

/** The token from the address bar's `#…` part, or null when there is none that could be one. */
export function tokenFromHash(hash: string): string | null {
  const token = hash.replace(/^#/, "").trim();
  return /^[A-Za-z0-9_-]{20,200}$/.test(token) ? token : null;
}
