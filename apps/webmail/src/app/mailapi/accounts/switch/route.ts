import { ACCOUNT_HEADER, accountSignedOut, findSignedIn, makeActive } from "@/lib/server/accounts";
import { authed, readJson, requireString } from "@/lib/server/http";
import { GET as sessionInfo } from "../../session/route";

/**
 * Makes another mailbox signed in on this browser the active one. Answers
 * with that mailbox's session info, exactly as GET /mailapi/session does,
 * including its own CSRF token.
 */
export const POST = authed(async ({ request }) => {
  const body = await readJson<{ address?: unknown }>(request, 10_000);
  const address = requireString(body.address, "address", 320).trim();
  const target = address ? await findSignedIn(address) : null;
  if (!target) throw accountSignedOut();

  const headers = new Headers(request.headers);
  headers.set(ACCOUNT_HEADER, target.address);
  const info = await sessionInfo(new Request(new URL("/mailapi/session", request.url), { method: "GET", headers }));
  // Written after the session route refreshed the cookies, so this choice is the one that sticks.
  if (info.ok) await makeActive(target.id);
  return info;
});
