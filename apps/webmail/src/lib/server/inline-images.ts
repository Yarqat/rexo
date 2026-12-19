import { findByContentId, isInlineImageType } from "@/lib/shared/inline-images";
import type { UploadInfo } from "@/lib/shared/types";
import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import type { InlinePart } from "./mime";
import { sanitizeComposeHtml } from "./sanitize";
import { readUpload, saveUploadBuffer } from "./uploads";

/**
 * Pictures in the body of a message being written. The editor refers to each
 * by its upload; the sent message carries each once as a part of a
 * `multipart/related` body with its own Content-ID, and the HTML refers to it
 * with `cid:`.
 */

export interface InlineImage {
  info: UploadInfo;
  body: Buffer;
  /** Without angle brackets, as used after `cid:`. */
  cid: string;
}

const MAX_INLINE_IMAGES = 50;

/** The uploads a (sanitised or not) compose body shows, in order of first appearance, each once. */
export function referencedUploadIds(html: string): string[] {
  const ids: string[] = [];
  sanitizeComposeHtml(html, {
    imageSrc: (id) => {
      if (!ids.includes(id)) ids.push(id);
      return null;
    },
  });
  return ids;
}

/**
 * Loads every picture the body refers to. Each must be the signed-in mailbox's
 * own upload and an image type mail apps show inline.
 */
export async function loadInlineImages(owner: string, html: string, options: { skipMissing?: boolean } = {}): Promise<InlineImage[]> {
  const ids = referencedUploadIds(html);
  if (ids.length > MAX_INLINE_IMAGES) {
    throw new HttpError(400, "too_many_images", `A message can show at most ${MAX_INLINE_IMAGES} pictures. Attach the rest as files.`);
  }
  const domain = owner.slice(owner.lastIndexOf("@") + 1) || "localhost";
  const images: InlineImage[] = [];
  for (const id of ids) {
    const upload = await readUpload(owner, id);
    if (!upload || !isInlineImageType(upload.info.contentType)) {
      // A draft is saved with what is still there rather than not saved at all.
      if (options.skipMissing) continue;
    }
    if (!upload) {
      throw new HttpError(400, "image_missing", "One of the pictures in the message is no longer available. Remove it and add it again.");
    }
    if (!isInlineImageType(upload.info.contentType)) {
      throw new HttpError(400, "image_type", `"${upload.info.filename}" cannot be shown in the message. Attach it as a file instead.`);
    }
    images.push({ ...upload, cid: `${randomToken(12)}@${domain}` });
  }
  return images;
}

/** The body as it goes out: each picture points at its own part. */
export function htmlWithContentIds(html: string, images: InlineImage[]): string {
  const byId = new Map(images.map((i) => [i.info.id, i.cid]));
  return sanitizeComposeHtml(html, { imageSrc: (id) => (byId.has(id) ? `cid:${byId.get(id)}` : null) });
}

/**
 * Reopens a saved draft for editing: copies each picture part back into the
 * upload area and points the editor at those copies. Pictures the body never
 * refers to are left to the caller to treat as attachments.
 */
export async function restoreInlineImages(
  owner: string,
  rawHtml: string,
  parts: InlinePart[],
  download: (part: InlinePart) => Promise<Buffer>,
): Promise<{ html: string; images: UploadInfo[]; used: Set<string> }> {
  const wanted = new Set<InlinePart>();
  sanitizeComposeHtml(rawHtml, {
    resolveCid: (reference) => {
      const part = findByContentId(parts, reference);
      if (part && isInlineImageType(part.contentType)) wanted.add(part);
      return null;
    },
  });

  const uploads = new Map<InlinePart, UploadInfo>();
  for (const part of wanted) {
    uploads.set(part, await saveUploadBuffer(owner, part.filename, part.contentType, await download(part)));
  }
  const html = sanitizeComposeHtml(rawHtml, {
    resolveCid: (reference) => {
      const part = findByContentId(parts, reference);
      return part ? (uploads.get(part)?.id ?? null) : null;
    },
  });
  return { html, images: [...uploads.values()], used: new Set([...uploads.keys()].map((p) => p.part)) };
}
