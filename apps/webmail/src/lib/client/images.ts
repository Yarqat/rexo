import { isInlineImageType } from "@/lib/shared/inline-images";

/**
 * Pictures from a phone camera are often 4000 pixels wide and several
 * megabytes. Nobody reads mail at that size, and every recipient would have
 * to download it, so large pictures are scaled down in the browser before
 * they are uploaded. Animated GIFs are never touched: redrawing one keeps only
 * its first frame.
 */

export const MAX_DIMENSION = 2000;
/** Below this, a picture is sent as it is even if it is large in pixels. */
export const RESIZE_ABOVE_BYTES = 1024 * 1024;
const JPEG_QUALITY = 0.85;

export function canInline(file: { type: string }): boolean {
  return isInlineImageType(file.type);
}

/** The size that fits inside a `max` by `max` square, keeping the shape. */
export function fitWithin(width: number, height: number, max = MAX_DIMENSION): { width: number; height: number; scaled: boolean } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0, scaled: false };
  const longest = Math.max(width, height);
  if (longest <= max) return { width, height, scaled: false };
  const ratio = max / longest;
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)), scaled: true };
}

/** Whether a picture is worth redrawing smaller before it is uploaded. */
export function shouldResize(file: { type: string; size: number }, width: number, height: number): boolean {
  const type = file.type.toLowerCase();
  if (type === "image/gif" || !canInline(file)) return false;
  return file.size > RESIZE_ABOVE_BYTES || Math.max(width, height) > MAX_DIMENSION;
}

/**
 * The format a redrawn picture is saved in. Photos become JPEG, which is far
 * smaller; PNG stays PNG because it may be a screenshot or have transparent
 * parts that JPEG would turn black.
 */
export function outputType(inputType: string): "image/png" | "image/jpeg" {
  return inputType.toLowerCase() === "image/png" ? "image/png" : "image/jpeg";
}

export function renamedFor(filename: string, type: string): string {
  const ext = type === "image/png" ? "png" : "jpg";
  const base = filename.replace(/\.[^.]+$/, "") || "picture";
  return `${base}.${ext}`;
}

/**
 * Returns the picture to upload: the original, or a smaller copy when that
 * actually saves space. Never fails; anything the browser cannot decode is
 * uploaded unchanged and the server has the last word on size.
 */
export async function prepareImage(file: File): Promise<File> {
  if (!canInline(file) || file.type === "image/gif" || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    if (!shouldResize(file, bitmap.width, bitmap.height)) return file;
    const size = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    const type = outputType(file.type);
    if (type === "image/jpeg") {
      // JPEG has no transparency; without a background, transparent parts would come out black.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size.width, size.height);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, JPEG_QUALITY));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], renamedFor(file.name, type), { type, lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

/** Turns a pasted `data:` picture into a file that can be uploaded like any other. */
export function dataUrlToFile(dataUrl: string, name = "pasted-picture"): File | null {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const binary = atob(match[2]!.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const type = match[1]!.toLowerCase();
    return new File([bytes], `${name}.${type === "image/jpeg" ? "jpg" : type.slice(6)}`, { type });
  } catch {
    return null;
  }
}
