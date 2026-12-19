import { authed, json, readJson } from "@/lib/server/http";
import { createTemplate, listTemplates } from "@/lib/server/templates";

export const GET = authed(async ({ session }) => {
  return json({ items: await listTemplates(session.address) });
});

export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ name?: unknown; subject?: unknown; html?: unknown }>(request, 64 * 1024);
  return json(await createTemplate(session.address, body), 201);
});
