import { authed, clearSessionCookie, json } from "@/lib/server/http";
import { endSession } from "@/lib/server/sign-in";

export const POST = authed(async ({ session }) => {
  // Also withdraws the sign-in credential the API issued for this session, if any.
  await endSession(session);
  await clearSessionCookie();
  return json({ ok: true });
});
