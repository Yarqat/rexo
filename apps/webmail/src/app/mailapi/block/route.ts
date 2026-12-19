import { authed, json, readJson } from "@/lib/server/http";
import { addBlock, listBlocks } from "@/lib/server/mute-block";

export const GET = authed(async ({ session }) => json({ items: await listBlocks(session) }));

/** Blocks an address or "@domain": its mail goes to Junk. Undo with DELETE /mailapi/block/:id. */
export const POST = authed(async ({ request, session }) => {
  const body = await readJson<{ address?: unknown }>(request, 10_000);
  return json(await addBlock(session, body.address), 201);
});
