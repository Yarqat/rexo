import type { UploadInfo } from "@/lib/shared/types";
import { maxAttachmentBytes } from "@/lib/server/env";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { getAttachment, getMessage } from "@/lib/server/imap";
import { saveUploadBuffer } from "@/lib/server/uploads";

/** Copies the attachments of an existing message into the compose window, for forwarding. */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown }>(request);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);

  const message = await imap((client) => getMessage(client, folder, uid));
  const parts = message.structure.attachments;
  const limit = maxAttachmentBytes();
  if (parts.reduce((sum, p) => sum + p.size, 0) > limit) {
    throw new HttpError(413, "attachments_too_large", `The attachments of that message are over the ${Math.floor(limit / 1024 / 1024)} MB limit, so they were left out.`);
  }
  const uploads: UploadInfo[] = [];
  for (const part of parts) {
    const { info, body: bytes } = await imap((client) => getAttachment(client, folder, uid, { part: part.part }));
    uploads.push(await saveUploadBuffer(session.address, info.filename, info.contentType, bytes));
  }
  return json({ items: uploads });
});
