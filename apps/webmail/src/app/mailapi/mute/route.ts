import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { addMute, conversationRoot, listMutes } from "@/lib/server/mute-block";

export const GET = authed(async ({ session }) => json({ items: await listMutes(session) }));

/** Mutes the conversation of one message: later replies go to Archive, already read. Undo with DELETE /mailapi/mute/:id. */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown }>(request, 10_000);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);
  const root = await imap((client) => conversationRoot(client, folder, uid));
  return json(await addMute(session, root), 201);
});
