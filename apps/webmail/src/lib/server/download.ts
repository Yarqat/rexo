import { cleanContentType, cleanFilename } from "./uploads";

/** Types a browser will draw as a picture and nothing else. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Types a browser might run or render as a page if it were ever shown from our origin. */
const ACTIVE_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/x-javascript|text\/css|application\/x-shockwave-flash|multipart\/.*|message\/.*)$/;

export function canShowInline(contentType: string): boolean {
  return INLINE_IMAGE_TYPES.has(cleanContentType(contentType));
}

/** The type we are willing to announce for a download. Anything active becomes plain bytes. */
export function safeDownloadType(contentType: string): string {
  const type = cleanContentType(contentType);
  return ACTIVE_TYPES.test(type) ? "application/octet-stream" : type;
}

/** A Content-Disposition header that survives any filename (RFC 6266 with an ASCII fallback). */
export function contentDisposition(filename: string, inline: boolean): string {
  const name = cleanFilename(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Headers for any response that carries bytes somebody else chose. */
export function downloadHeaders(filename: string, contentType: string, inline: boolean, length: number): Record<string, string> {
  const showInline = inline && canShowInline(contentType);
  return {
    "content-type": showInline ? cleanContentType(contentType) : safeDownloadType(contentType),
    "content-length": String(length),
    "content-disposition": contentDisposition(filename, showInline),
    // Even if a browser is talked into rendering the bytes, they get no script, no origin and no network.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
  };
}
