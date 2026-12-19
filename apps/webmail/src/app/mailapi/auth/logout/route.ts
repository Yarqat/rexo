import { signOutOf } from "@/lib/server/accounts";
import { authed, json } from "@/lib/server/http";

export const POST = authed(async ({ session }) => {
  // Signs out of this mailbox only, including the sign-in credential the API issued for it;
  // other mailboxes signed in on this browser stay signed in.
  await signOutOf(session);
  return json({ ok: true });
});
