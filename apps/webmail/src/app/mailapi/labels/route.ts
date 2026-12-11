import { authed, json, readJson } from "@/lib/server/http";
import { createLabel, listLabels } from "@/lib/server/labels";

export const GET = authed(async ({ session }) => {
  return json({ items: await listLabels(session.address) });
});

export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ name?: unknown; color?: unknown }>(request, 10_000);
  return json(await createLabel(session.address, body), 201);
});
