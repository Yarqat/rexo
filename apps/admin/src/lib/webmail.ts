/**
 * Where to open webmail for one mailbox.
 *
 * Webmail is served at the root of the same host (Caddy sends everything
 * outside /admin to it), so this is a plain path, not a panel route: it must
 * not get the panel's /admin prefix. The address goes in the fragment, which
 * the browser never sends to a server, so it stays out of every access log.
 * Webmail's sign-in form reads it, fills in the address and clears it.
 */
export function webmailSignInUrl(address: string): string {
  return `/login#address=${encodeURIComponent(address)}`;
}
