import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import type { LabelColor } from "@/lib/shared/types";
import { deriveKey, safeEqual, sign } from "./crypto";
import { cookieSecure } from "./env";
import { HttpError } from "./errors";
import { closeImapSession, withImap } from "./imap";
import { KEY_PREFIX, redis } from "./redis";
import { destroySession, isSessionId, loadSession, peekSessions, SESSION_COOKIE, SESSION_TTL_SECONDS, type Session } from "./session";
import { endSession } from "./sign-in";

/**
 * Several mailboxes signed in on one browser.
 *
 * Each mailbox has its own ordinary session (its own Redis record, sealed
 * credentials and CSRF token), created by a full sign-in of that mailbox.
 * The browser holds:
 * - `rexo_mail_session`: the id of the active session, exactly as before;
 * - `rexo_wm_accounts`: the ids of every session signed in on this browser,
 *   with an HMAC under REXO_SECRET_KEY. Ids only, never addresses.
 *
 * A request uses the active session, or the one named by the
 * `X-Rexo-Account` header when that address belongs to a session in the
 * signed list (so each tab can stay on its own mailbox). Every route gets its
 * mailbox from `resolveSession`, never from what the client sends alone.
 */

export const ACCOUNTS_COOKIE = "rexo_wm_accounts";
export const ACCOUNT_HEADER = "x-rexo-account";
export const ACCOUNT_QUERY = "account";
export const MAX_ACCOUNTS = 20;

const LIST_VERSION = "v1";
const UNREAD_TTL_SECONDS = 60;
const UNREAD_LOCK_SECONDS = 30;
const MAX_PARALLEL_STATUS = 4;

/* ------------------------------ Signed list ------------------------------ */

function listKey(): Buffer {
  return deriveKey("accounts-cookie/v1");
}

function mac(ids: string[]): string {
  return sign(listKey(), `${ACCOUNTS_COOKIE}/${LIST_VERSION}\n${ids.join(".")}`);
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

/** `v1.<id>.<id>…<hmac>`: about 45 bytes per mailbox, under 1 KB for twenty. */
export function encodeAccountList(ids: string[]): string {
  const list = unique(ids);
  if (list.length === 0 || list.length > MAX_ACCOUNTS || !list.every(isSessionId)) {
    throw new Error("An account list holds one to twenty session ids.");
  }
  return [LIST_VERSION, ...list, mac(list)].join(".");
}

/** The ids in a signed list, or null when it is missing, malformed, too long or its signature does not match. */
export function decodeAccountList(value: string | undefined): string[] | null {
  if (!value || value.length > 4096) return null;
  const parts = value.split(".");
  if (parts.length < 3 || parts[0] !== LIST_VERSION) return null;
  const ids = parts.slice(1, -1);
  const given = parts[parts.length - 1]!;
  if (ids.length > MAX_ACCOUNTS || !ids.every(isSessionId)) return null;
  if (!safeEqual(given, mac(ids))) return null;
  return unique(ids);
}

/* ---------------------------- Browser state ----------------------------- */

interface BrowserAccounts {
  activeId: string | undefined;
  /** Every session id this browser may use, the active one included. */
  ids: string[];
}

async function readBrowserAccounts(): Promise<BrowserAccounts> {
  const jar = await cookies();
  const active = jar.get(SESSION_COOKIE)?.value;
  const activeId = isSessionId(active) ? active : undefined;
  // A tampered or missing list counts as empty: the active session cookie on its own still works, as it always has.
  const listed = decodeAccountList(jar.get(ACCOUNTS_COOKIE)?.value) ?? [];
  // In the order they were added; an active session missing from the list (a browser signed in before it existed) goes first.
  const ids = activeId && !listed.includes(activeId) ? [activeId, ...listed] : listed;
  return { activeId, ids };
}

function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: cookieSecure(), sameSite: "lax" as const, path: "/", maxAge };
}

/** Writes both cookies. No ids clears them. */
async function writeBrowserAccounts(activeId: string | null, ids: string[]): Promise<void> {
  const jar = await cookies();
  const list = unique([...(activeId ? [activeId] : []), ...ids]).filter(isSessionId);
  if (!activeId || list.length === 0) {
    jar.set(SESSION_COOKIE, "", cookieOptions(0));
    jar.set(ACCOUNTS_COOKIE, "", cookieOptions(0));
    return;
  }
  // Keep the order people added them in, which is the order the switcher shows.
  const ordered = ids.filter((id) => list.includes(id));
  if (!ordered.includes(activeId)) ordered.push(activeId);
  jar.set(SESSION_COOKIE, activeId, cookieOptions(SESSION_TTL_SECONDS));
  jar.set(ACCOUNTS_COOKIE, encodeAccountList(ordered.slice(0, MAX_ACCOUNTS)), cookieOptions(SESSION_TTL_SECONDS));
}

/** Setting cookies only works in route handlers; a page that only reads must not fail because of it. */
async function tryWrite(activeId: string | null, ids: string[]): Promise<void> {
  try {
    await writeBrowserAccounts(activeId, ids);
  } catch {
    // Rendering a page: the next route request writes the cookies instead.
  }
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/* ------------------------------ Resolution ------------------------------ */

export function accountSignedOut(): HttpError {
  return new HttpError(401, "account_signed_out", "That mailbox is no longer signed in on this browser. Switch to another mailbox or sign in to it again.");
}

/**
 * The address a request asks for: the `X-Rexo-Account` header, or for GET and
 * HEAD only an `account` query parameter, for the URLs a page cannot add a
 * header to (images, attachment downloads). Both are only a choice among the
 * sessions in this browser's signed list, never a way in.
 */
export function requestedAccount(request: Request | undefined): string | undefined {
  if (!request) return undefined;
  const header = request.headers.get(ACCOUNT_HEADER)?.trim();
  if (header) return header;
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  try {
    return new URL(request.url).searchParams.get(ACCOUNT_QUERY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The session this request works on. Without the header: the active session,
 * or, when that one has expired or was signed out, the next mailbox still
 * signed in (which then becomes active). With `X-Rexo-Account`: the session
 * for that address, only if it is in this browser's signed list; otherwise the
 * request fails with `account_signed_out` instead of falling back to another
 * mailbox, so a tab never acts on a mailbox it did not choose.
 */
export async function resolveSession(request?: Request): Promise<Session | null> {
  const state = await readBrowserAccounts();
  const wanted = requestedAccount(request);

  if (wanted) {
    if (wanted.length > 320) throw accountSignedOut();
    const match = (await peekSessions(state.ids)).find((s) => sameAddress(s.address, wanted));
    if (!match) throw accountSignedOut();
    // Read again so the chosen session's expiry slides, as with the cookie's own.
    const session = await loadSession(match.id);
    if (!session) throw accountSignedOut();
    return session;
  }

  if (state.activeId) {
    const active = await loadSession(state.activeId);
    if (active) return active;
  }
  const others = state.ids.filter((id) => id !== state.activeId);
  if (others.length === 0) return null;
  const live = await peekSessions(others);
  if (live.length === 0) {
    await tryWrite(null, []);
    return null;
  }
  const next = await loadSession(live[0]!.id);
  if (!next) return null;
  await tryWrite(next.id, live.map((s) => s.id));
  return next;
}

/** The mailboxes signed in on this browser, in the order they were added. Expired ones are left out. */
export async function signedInSessions(): Promise<{ activeId: string | undefined; sessions: Session[] }> {
  const state = await readBrowserAccounts();
  return { activeId: state.activeId, sessions: await peekSessions(state.ids) };
}

/** Writes the cookies again with a fresh lifetime, leaving out sessions that have expired. */
export async function refreshAccountCookies(fallbackActiveId?: string): Promise<void> {
  const { activeId, sessions } = await signedInSessions();
  const ids = sessions.map((s) => s.id);
  const fallback = fallbackActiveId && ids.includes(fallbackActiveId) ? fallbackActiveId : ids[0];
  const active = activeId && ids.includes(activeId) ? activeId : (fallback ?? null);
  await writeBrowserAccounts(active, ids);
}

/** Makes a session that is signed in on this browser the active one. */
export async function makeActive(sessionId: string): Promise<void> {
  const { sessions } = await signedInSessions();
  const ids = sessions.map((s) => s.id);
  if (!ids.includes(sessionId)) throw accountSignedOut();
  await writeBrowserAccounts(sessionId, ids);
}

/** The session for `address` among those signed in on this browser, or null. */
export async function findSignedIn(address: string): Promise<Session | null> {
  const { sessions } = await signedInSessions();
  return sessions.find((s) => sameAddress(s.address, address)) ?? null;
}

/* --------------------------- Adding and removing -------------------------- */

export function tooManyAccounts(): HttpError {
  return new HttpError(409, "too_many_accounts", `You can be signed in to at most ${MAX_ACCOUNTS} mailboxes at once. Sign out of one first.`);
}

/** Refuses before any password is checked when adding `address` would go over the limit. */
export async function assertRoomFor(address: string): Promise<void> {
  const { sessions } = await signedInSessions();
  if (sessions.filter((s) => !sameAddress(s.address, address)).length >= MAX_ACCOUNTS) throw tooManyAccounts();
}

/**
 * Puts a freshly signed-in session on this browser and makes it active.
 *
 * - "add": the other mailboxes stay signed in. Over the limit, the new
 *   session is ended again and the request refused.
 * - "login" (the sign-in page): replaces the active session, as signing in
 *   always did, and keeps the other mailboxes; over the limit the oldest go.
 *
 * Either way a session for the same mailbox is replaced, never kept twice.
 */
export async function commitNewSession(session: Session, purpose: "login" | "add"): Promise<void> {
  const state = await readBrowserAccounts();
  const live = (await peekSessions(state.ids)).filter((s) => s.id !== session.id);
  const ending = live.filter((s) => sameAddress(s.address, session.address) || (purpose === "login" && s.id === state.activeId));
  let keep = live.filter((s) => !ending.includes(s));
  if (keep.length >= MAX_ACCOUNTS) {
    if (purpose === "add") {
      await endSession(session);
      throw tooManyAccounts();
    }
    const byAge = [...keep].sort((a, b) => a.createdAt - b.createdAt);
    const drop = byAge.slice(0, keep.length - MAX_ACCOUNTS + 1);
    ending.push(...drop);
    keep = keep.filter((s) => !drop.includes(s));
  }
  // An active cookie that pointed at an expired or unreadable session leaves nothing in Redis behind.
  if (state.activeId && purpose === "login" && !live.some((s) => s.id === state.activeId)) {
    await destroySession(state.activeId);
    await closeImapSession(state.activeId);
  }
  for (const old of ending) await endSession(old);
  await writeBrowserAccounts(session.id, [...keep.map((s) => s.id), session.id]);
}

/**
 * Signs out of one mailbox: ends its session (and the webmail credential issued
 * for it, if any) and takes it off this browser. The others stay signed in;
 * when it was the active one, the next mailbox becomes active.
 * Returns the session that is active afterwards, if any.
 */
export async function signOutOf(session: Session): Promise<Session | null> {
  await endSession(session);
  const state = await readBrowserAccounts();
  const remaining = await peekSessions(state.ids.filter((id) => id !== session.id));
  const active = remaining.find((s) => s.id === state.activeId) ?? remaining[0] ?? null;
  await tryWrite(active?.id ?? null, remaining.map((s) => s.id));
  return active;
}

/** Signs out of every mailbox on this browser. */
export async function signOutOfAll(): Promise<void> {
  const state = await readBrowserAccounts();
  const live = await peekSessions(state.ids);
  for (const session of live) await endSession(session);
  for (const id of state.ids) await destroySession(id);
  await writeBrowserAccounts(null, []);
}

/* -------------------------------- Unread -------------------------------- */

function unreadKey(address: string): string {
  return `${KEY_PREFIX}accounts:unread:${createHash("sha256").update(address.toLowerCase()).digest("hex").slice(0, 32)}`;
}

/** Cached INBOX unseen counts, null where none is known. Never touches IMAP. */
export async function cachedUnread(addresses: string[]): Promise<(number | null)[]> {
  if (addresses.length === 0) return [];
  const values = await redis().mget(...addresses.map(unreadKey));
  return values.map((v) => (v !== null && /^\d+$/.test(v) ? Number(v) : null));
}

/** At most four STATUS checks at a time in this process, whatever the number of requests. */
const limiter = globalThis as typeof globalThis & { __rexoWebmailStatus?: { running: number; queue: (() => void)[] } };

async function limited<R>(fn: () => Promise<R>): Promise<R> {
  const state = (limiter.__rexoWebmailStatus ??= { running: 0, queue: [] });
  if (state.running >= MAX_PARALLEL_STATUS) await new Promise<void>((resolve) => state.queue.push(resolve));
  state.running += 1;
  try {
    return await fn();
  } finally {
    state.running -= 1;
    state.queue.shift()?.();
  }
}

/**
 * Counts unread mail in each session's INBOX and caches it for a minute. A
 * mailbox already being counted (here or in another process) is skipped.
 * Connections come from each session's own pool and close after the pool's
 * idle time, so twenty mailboxes do not keep twenty connections open.
 */
export async function refreshUnread(sessions: Session[]): Promise<void> {
  await Promise.all(
    sessions.map(async (session) => {
      const key = unreadKey(session.address);
      const claimed = await redis().set(`${key}:lock`, "1", "EX", UNREAD_LOCK_SECONDS, "NX").catch(() => null);
      if (claimed !== "OK") return;
      try {
        const status = await limited(() => withImap(session, (client) => client.status("INBOX", { unseen: true })));
        if (status && typeof status.unseen === "number") await redis().set(key, String(status.unseen), "EX", UNREAD_TTL_SECONDS);
      } catch {
        // Unknown stays null; the lock runs out and the next listing tries again.
      }
    }),
  );
}

/* -------------------------------- Colours -------------------------------- */

/** The label colours, reused so the switcher and labels share one palette. */
export type AccountColor = LabelColor;
const COLORS: AccountColor[] = ["blue", "violet", "mint", "sun", "sky", "pink", "orange", "slate"];

/** A colour that stays the same for a mailbox on every browser, so people learn which is which. */
export function accountColor(address: string): AccountColor {
  return COLORS[createHash("sha256").update(address.toLowerCase()).digest()[0]! % COLORS.length]!;
}
