import { authed, json, readJson } from "@/lib/server/http";
import { changeTrustedImageSenders } from "@/lib/server/settings";

/** `{ add?: string, remove?: string }`: an address or "@domain" whose pictures always load. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ add?: unknown; remove?: unknown }>(request, 10_000);
  return json({ trustedImageSenders: await changeTrustedImageSenders(session.address, body) });
});
