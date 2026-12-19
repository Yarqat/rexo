import { downloadHeaders } from "@/lib/server/download";
import { HttpError } from "@/lib/server/errors";
import { authed, requireFolder, requireUid } from "@/lib/server/http";
import { getAttachment } from "@/lib/server/imap";

export const GET = authed(async ({ url, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));
  const part = url.searchParams.get("part") ?? undefined;
  const contentId = url.searchParams.get("cid") ?? undefined;
  if (!contentId && (!part || !/^\d{1,3}(\.\d{1,3}){0,20}$/.test(part))) {
    throw new HttpError(400, "invalid_request", "That attachment reference is not valid.");
  }
  const { info, body } = await imap((client) => getAttachment(client, folder, uid, { part, contentId }));
  // Inline display is only ever for pictures; downloadHeaders refuses it for every other type.
  const inline = contentId !== undefined || url.searchParams.get("inline") === "1";
  return new Response(new Uint8Array(body), { headers: downloadHeaders(info.filename, info.contentType, inline, body.length) });
});
