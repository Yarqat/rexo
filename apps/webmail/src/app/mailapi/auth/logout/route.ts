import { authed, clearSessionCookie, json } from "@/lib/server/http";
import { closeImapSession } from "@/lib/server/imap";
import { destroySession } from "@/lib/server/session";

export const POST = authed(async ({ session }) => {
  await destroySession(session.id);
  await closeImapSession(session.id);
  await clearSessionCookie();
  return json({ ok: true });
});
