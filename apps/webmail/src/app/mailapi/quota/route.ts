import type { StorageQuota } from "@/lib/shared/types";
import { authed, json } from "@/lib/server/http";
import { storageQuota } from "@/lib/server/imap";

/** The signed-in mailbox's storage use and limit, or `storage: null` when there is nothing to show. */
export const GET = authed(async ({ imap }) => {
  const storage: StorageQuota | null = await imap(storageQuota);
  return json({ storage });
});
