import { isInlineImageType } from "@/lib/shared/inline-images";
import { downloadHeaders } from "@/lib/server/download";
import { HttpError } from "@/lib/server/errors";
import { authed, requireString } from "@/lib/server/http";
import { readUpload } from "@/lib/server/uploads";

/**
 * Shows a picture the signed-in person uploaded into the message they are
 * writing. Only their own uploads, and only picture types a browser draws
 * without running anything.
 */
export const GET = authed(async ({ url, session }) => {
  const id = requireString(url.searchParams.get("id"), "id", 64);
  const upload = await readUpload(session.address, id);
  if (!upload || !isInlineImageType(upload.info.contentType)) {
    throw new HttpError(404, "image_not_found", "That picture is no longer available. Remove it and add it again.");
  }
  return new Response(new Uint8Array(upload.body), { headers: downloadHeaders(upload.info.filename, upload.info.contentType, true, upload.body.length) });
});
