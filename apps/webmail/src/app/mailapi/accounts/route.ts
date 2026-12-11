import { accountColor, cachedUnread, refreshAccountCookies, refreshUnread, signedInSessions, type AccountColor } from "@/lib/server/accounts";
import { authed, json } from "@/lib/server/http";
import { loadSettings } from "@/lib/server/settings";

interface AccountItem {
  address: string;
  displayName: string;
  color?: AccountColor;
  /** INBOX unseen messages, cached for a minute; null while not known yet. */
  unread: number | null;
}

/**
 * The mailboxes signed in on this browser. Answers at once from what is
 * cached: unknown unread counts come back null and are worked out in the
 * background (at most four at a time), ready for the next request.
 */
export const GET = authed(async ({ session }) => {
  const { sessions } = await signedInSessions();
  const list = sessions.some((s) => s.id === session.id) ? sessions : [session, ...sessions];
  const counts = await cachedUnread(list.map((s) => s.address));
  const unknown = list.filter((_, i) => counts[i] === null);
  if (unknown.length > 0) void refreshUnread(unknown).catch(() => {});
  const items: AccountItem[] = await Promise.all(
    list.map(async (s, i) => ({
      address: s.address,
      displayName: (await loadSettings(s.address)).displayName,
      color: accountColor(s.address),
      unread: counts[i] ?? null,
    })),
  );
  // Expired mailboxes drop out of the browser's list here, silently.
  await refreshAccountCookies(session.id);
  return json({ active: session.address, items });
});
