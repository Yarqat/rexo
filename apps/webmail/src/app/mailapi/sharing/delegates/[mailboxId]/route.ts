import type { Delegate } from "@/lib/shared/sharing";
import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { pickBooleans, requireId, segmentAfter } from "@/lib/server/sharing-routes";

export const PATCH = authed(async ({ request, url, session }) => {
  const id = requireId(segmentAfter(url, "delegates"), "person");
  const body = await readJson<Record<string, unknown>>(request, 10_000);
  const delegate = await internalApi<Delegate>(session.address, `/sharing/delegates/${id}`, {
    method: "PATCH",
    body: pickBooleans(body, ["read", "sendOnBehalf"] as const),
  });
  return json(delegate);
});

export const DELETE = authed(async ({ url, session }) => {
  const id = requireId(segmentAfter(url, "delegates"), "person");
  await internalApi(session.address, `/sharing/delegates/${id}`, { method: "DELETE" });
  return json({ ok: true });
});
