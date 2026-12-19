import type { Delegate } from "@/lib/shared/sharing";
import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { pickBooleans, requireAddress } from "@/lib/server/sharing-routes";

/** People this mailbox has let read it or send on its behalf. */
export const GET = authed(async ({ session }) => {
  const result = await internalApi<{ items?: Delegate[] }>(session.address, "/sharing/delegates");
  return json({ items: Array.isArray(result?.items) ? result.items : [] });
});

export const POST = authed(async ({ request, session }) => {
  const body = await readJson<Record<string, unknown>>(request, 10_000);
  const delegate = await internalApi<Delegate>(session.address, "/sharing/delegates", {
    method: "POST",
    body: { address: requireAddress(body.address), ...pickBooleans(body, ["read", "sendOnBehalf"] as const) },
  });
  return json(delegate, 201);
});
