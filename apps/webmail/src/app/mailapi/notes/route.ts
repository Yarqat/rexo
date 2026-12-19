import { authed, json, readJson } from "@/lib/server/http";
import { cleanNoteMessageId, getNote, putNote } from "@/lib/server/notes";

/** `?messageId=`: the private note on a message, if any. */
export const GET = authed(async ({ url, session }) => {
  const messageId = cleanNoteMessageId(url.searchParams.get("messageId"));
  return json(await getNote(session.address, messageId));
});

/** `{ messageId, note }`; an empty note deletes it. */
export const PUT = authed(async ({ request, session }) => {
  const body = await readJson<{ messageId?: unknown; note?: unknown }>(request, 20_000);
  const messageId = cleanNoteMessageId(body.messageId);
  return json(await putNote(session.address, messageId, body.note));
});
