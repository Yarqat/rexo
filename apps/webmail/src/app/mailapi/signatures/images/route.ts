import { downloadHeaders } from "@/lib/server/download";
import { HttpError } from "@/lib/server/errors";
import { authed, json, requireString } from "@/lib/server/http";
import { readSignatureImage, saveSignatureImage } from "@/lib/server/signatures";
import { MAX_SIGNATURE_IMAGE_BYTES } from "@/lib/shared/signatures";

/** Shows one of the signed-in mailbox's own signature pictures. */
export const GET = authed(async ({ url, session }) => {
  const image = await readSignatureImage(session.address, requireString(url.searchParams.get("id"), "id", 64));
  if (!image) throw new HttpError(404, "image_not_found", "That picture is no longer available. Add it to the signature again.");
  return new Response(new Uint8Array(image.body), { headers: downloadHeaders(image.filename, image.contentType, true, image.body.length) });
});

/** Adds a picture for signatures. One per request, sent as the raw body. */
export const PUT = authed(async ({ request, url, session }) => {
  const filename = requireString(url.searchParams.get("filename") ?? "picture", "filename", 500);
  const tooLarge = () => new HttpError(413, "image_too_large", `That picture is too large for a signature. Use one under ${Math.floor(MAX_SIGNATURE_IMAGE_BYTES / 1024)} KB.`);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_SIGNATURE_IMAGE_BYTES) throw tooLarge();
  if (!request.body) throw new HttpError(400, "empty_upload", "The picture arrived empty. Try adding it again.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SIGNATURE_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return json(await saveSignatureImage(session.address, filename, Buffer.concat(chunks)), 201);
});
