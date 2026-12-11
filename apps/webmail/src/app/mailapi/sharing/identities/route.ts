import { authed, json } from "@/lib/server/http";
import { listIdentities } from "@/lib/server/sharing";

/** The addresses the compose window may offer in From. Always includes the mailbox's own. */
export const GET = authed(async ({ session }) => {
  return json({ items: await listIdentities(session.address) });
});
