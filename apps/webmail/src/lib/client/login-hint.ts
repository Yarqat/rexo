/**
 * "Open webmail" in the admin panel links to /login#address=<address>. The
 * address rides in the fragment so it never reaches a server log; no password
 * is ever passed this way. The sign-in form fills it in, and the mail app
 * switches to it when that mailbox is already signed in.
 */

const ADDRESS = /^[^\s@"(),:;<>[\\\]]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** The address in a `#address=...` fragment, or null when there is none or it is not a valid address. */
export function addressFromHash(hash: string): string | null {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  for (const part of body.split("&")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq) !== "address") continue;
    let value: string;
    try {
      // decodeURIComponent, not URLSearchParams: a "+" in an address is a plus, not a space.
      value = decodeURIComponent(part.slice(eq + 1)).trim();
    } catch {
      return null;
    }
    return value.length <= 254 && ADDRESS.test(value) ? value : null;
  }
  return null;
}

/** Removes the fragment from the address bar without a reload or a history entry, so a reload does not repeat it. */
export function clearLoginHint(): void {
  if (typeof window === "undefined" || !window.location.hash) return;
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", `${pathname}${search}`);
}
