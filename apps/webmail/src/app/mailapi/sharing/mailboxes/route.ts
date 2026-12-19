import type { AccessibleMailbox } from "@/lib/shared/sharing";
import { authed, json } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";

/** Shared and delegated mailboxes this person can open, with names and rights for the folder list. */
export const GET = authed(async ({ session }) => {
  const result = await internalApi<{ items?: AccessibleMailbox[] }>(session.address, "/sharing/mailboxes");
  return json({ items: Array.isArray(result?.items) ? result.items : [] });
});
