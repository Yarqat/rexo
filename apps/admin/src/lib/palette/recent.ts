/**
 * The last results someone opened from search, kept in this browser's
 * localStorage per administrator, so a shared computer does not show one
 * person's recent items to another.
 */

export const MAX_RECENT = 8;

/**
 * What is stored for one opened result. Where it leads is never stored:
 * pages, actions and help are looked up again by key (so a role that lost
 * access no longer sees them), and a record's address is rebuilt from its
 * type and id.
 */
export interface StoredRecent {
  key: string;
  kind: "page" | "record" | "action" | "help";
  label: string;
  detail: string;
  status: string | null;
  /** The record type, page id or action id, to find the icon again. */
  iconKey: string;
}

/** The parts of localStorage used, so tests can pass a stand-in. */
export type RecentStorage = Pick<Storage, "getItem" | "setItem">;

export function recentStorageKey(adminId: string): string {
  return `rexo-admin-search-recent:${adminId}`;
}

function isStored(value: unknown): value is StoredRecent {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.key === "string" &&
    ["page", "record", "action", "help"].includes(v.kind as string) &&
    typeof v.label === "string" &&
    typeof v.detail === "string" &&
    typeof v.iconKey === "string" &&
    (v.status === null || typeof v.status === "string")
  );
}

/** Never throws: storage may be off (private browsing) or hold something unreadable. */
export function loadRecent(storage: RecentStorage | null, adminId: string): StoredRecent[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(recentStorageKey(adminId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isStored).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function saveRecent(storage: RecentStorage | null, adminId: string, entries: StoredRecent[]): void {
  if (!storage) return;
  try {
    storage.setItem(recentStorageKey(adminId), JSON.stringify(entries.slice(0, MAX_RECENT)));
  } catch {
    // Storage full or refused: recent items last for this visit only.
  }
}

/** Puts `entry` first, drops an older copy of it, and keeps the newest MAX_RECENT. */
export function pushRecent(entries: StoredRecent[], entry: StoredRecent): StoredRecent[] {
  return [entry, ...entries.filter((e) => e.key !== entry.key)].slice(0, MAX_RECENT);
}
