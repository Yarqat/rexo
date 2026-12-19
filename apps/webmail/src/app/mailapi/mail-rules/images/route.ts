import { HttpError } from "@/lib/server/errors";
import { authed, json, requireString } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { sniffImageType } from "@/lib/server/signatures";

/**
 * Pictures for a designed automatic reply. The reply goes to people outside,
 * so its pictures need addresses anyone can load: the API stores them and
 * serves them publicly, like campaign pictures (internal route
 * /reply-images). Webmail only passes them on for the signed-in mailbox.
 */

const MAX_BYTES = 2 * 1024 * 1024;

interface ApiImage {
  url: string;
  fileName: string;
  width: number | null;
  height: number | null;
}

/** The mailbox's pictures uploaded before, newest first. */
export const GET = authed(async ({ session }) => {
  const result = await internalApi<{ items?: ApiImage[] }>(session.address, "/reply-images");
  const items = (result?.items ?? []).map((i) => ({ url: i.url, fileName: i.fileName, width: i.width, height: i.height }));
  return json({ items });
});

/** One picture, sent as the raw body. Answers with the address it can be loaded from. */
export const POST = authed(async ({ request, url, session }) => {
  const fileName = requireString(url.searchParams.get("filename") ?? "picture", "filename", 200);
  const tooLarge = () => new HttpError(413, "image_too_large", "Pictures can be at most 2 MB. Make it smaller and try again.");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) throw tooLarge();
  if (!request.body) throw new HttpError(400, "empty_upload", "The picture arrived empty. Try adding it again.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks);
  const type = sniffImageType(body);
  if (!type) throw new HttpError(415, "image_type_not_allowed", "Use a PNG, JPEG, GIF or WebP picture.");
  const image = await internalApi<ApiImage>(session.address, "/reply-images", { method: "POST", raw: { body, contentType: type }, query: { fileName }, timeoutMs: 30_000 });
  return json({ url: image.url, fileName: image.fileName, width: image.width, height: image.height }, 201);
});
