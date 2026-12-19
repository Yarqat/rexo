import { ATTACHMENT_TYPES, listAttachments, type AttachmentType } from "@/lib/server/attachments";
import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";

/** `?type=image|pdf|document|archive|other&from=&page=`: attachments in Inbox, Archive and Sent, newest first. */
export const GET = authed(async ({ url, imap }) => {
  const p = url.searchParams;
  const rawType = p.get("type");
  const type = rawType ? ATTACHMENT_TYPES.find((t) => t === rawType) : undefined;
  if (rawType && !type) throw new HttpError(400, "invalid_type", "That kind of file is not known.");
  const page = Number(p.get("page") ?? "1");
  const from = p.get("from")?.slice(0, 200) || undefined;
  return json(await imap((client) => listAttachments(client, { type: type as AttachmentType | undefined, from, page })));
});
