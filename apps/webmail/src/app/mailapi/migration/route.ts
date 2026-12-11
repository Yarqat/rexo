import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { pickSource } from "@/lib/server/migration";

/** Whether this mailbox may move its own mail in, the provider presets, and its moves so far. */
export const GET = authed(async ({ session }) => json(await internalApi(session.address, "/migrations")));

/** Starts copying from the old provider into this mailbox. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ source?: unknown }>(request, 20_000);
  const created = await internalApi(session.address, "/migrations", { method: "POST", body: { source: pickSource(body.source), startNow: true } });
  return json(created, 201);
});
