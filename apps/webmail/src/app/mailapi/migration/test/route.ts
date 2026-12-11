import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { pickSource } from "@/lib/server/migration";

/** Signs in to the old provider and lists its folders. Copies nothing. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ source?: unknown }>(request, 20_000);
  return json(await internalApi(session.address, "/migrations/test", { method: "POST", body: { source: pickSource(body.source) }, timeoutMs: 130_000 }));
});
