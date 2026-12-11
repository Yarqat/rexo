/**
 * Pictures placed in the body of a message. In the compose editor they point
 * at the upload they came from (`/mailapi/compose-images?id=…`); in the
 * message that is sent they become `cid:` references to parts of a
 * `multipart/related` body. Used by the browser and the server alike.
 */

export const COMPOSE_IMAGE_PATH = "/mailapi/compose-images";

/** Types every mail app shows inline. Anything else is attached as a file instead. */
export const INLINE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

const UPLOAD_ID = "[A-Za-z0-9_-]{22}";
const COMPOSE_IMAGE_SRC = new RegExp(`^${COMPOSE_IMAGE_PATH.replace(/\//g, "\\/")}\\?id=(${UPLOAD_ID})$`);

export function composeImageUrl(uploadId: string): string {
  return `${COMPOSE_IMAGE_PATH}?id=${uploadId}`;
}

/** The upload id in an editor image address, or null when the address is anything else. */
export function uploadIdFromSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  // The editor may report the address as absolute (the browser resolves it); only our own path counts.
  let path = src.trim();
  const origin = path.match(/^https?:\/\/[^/]+/i);
  if (origin) path = path.slice(origin[0].length);
  return COMPOSE_IMAGE_SRC.exec(path.replace(/&amp;/g, "&"))?.[1] ?? null;
}

export function isInlineImageType(contentType: string): boolean {
  return INLINE_IMAGE_TYPES.includes(contentType.split(";")[0]!.trim().toLowerCase());
}

/**
 * Normalises a Content-ID or the target of a `cid:` link so they can be compared:
 * `cid:` links are URL-encoded (RFC 2392) and Content-ID headers carry angle brackets.
 */
export function normaliseContentId(value: string): string {
  let v = value.trim().replace(/^cid:/i, "");
  try {
    v = decodeURIComponent(v);
  } catch {
    // A stray "%" is left as it is.
  }
  return v.replace(/^<|>$/g, "").trim();
}

/** Finds the part a `cid:` link points at: an exact match first, then ignoring case. */
export function findByContentId<T extends { contentId: string }>(parts: readonly T[], reference: string): T | undefined {
  const wanted = normaliseContentId(reference);
  if (!wanted) return undefined;
  return parts.find((p) => normaliseContentId(p.contentId) === wanted) ?? parts.find((p) => normaliseContentId(p.contentId).toLowerCase() === wanted.toLowerCase());
}
