import { maxAttachmentBytes } from "@/lib/server/env";
import { HttpError } from "@/lib/server/errors";
import { authed, json, requireString } from "@/lib/server/http";
import { deleteUpload, saveUploadStream } from "@/lib/server/uploads";

/** One file per request, sent as the raw request body so the browser can report progress. */
export const PUT = authed(async ({ request, url, session }) => {
  const filename = requireString(url.searchParams.get("filename"), "filename", 500);
  const limit = maxAttachmentBytes();
  const megabytes = Math.floor(limit / 1024 / 1024);
  if (Number(request.headers.get("content-length") ?? 0) > limit) {
    throw new HttpError(413, "attachment_too_large", `That file is too large. Attachments can total ${megabytes} MB per message.`);
  }
  if (!request.body) throw new HttpError(400, "empty_upload", "The file arrived empty. Try attaching it again.");
  const info = await saveUploadStream(session.address, filename, request.headers.get("content-type"), request.body, limit);
  return json(info, 201);
});

export const DELETE = authed(async ({ url, session }) => {
  await deleteUpload(session.address, requireString(url.searchParams.get("id"), "id", 64));
  return json({ ok: true });
});
