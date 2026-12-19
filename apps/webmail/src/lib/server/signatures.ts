import { composeImageUrl } from "@/lib/shared/inline-images";
import {
  EMPTY_BOOK,
  isSignatureId,
  MAX_SIGNATURE_ADDRESSES,
  MAX_SIGNATURE_HTML_BYTES,
  MAX_SIGNATURE_IMAGE_BYTES,
  MAX_SIGNATURE_IMAGES,
  MAX_SIGNATURE_NAME,
  MAX_SIGNATURES,
  signatureImageIdFromSrc,
  signatureImageUrl,
  type ComposeSignature,
  type Signature,
  type SignatureBook,
  type SignatureChoice,
} from "@/lib/shared/signatures";
import type { UploadInfo } from "@/lib/shared/types";
import { cleanTrustedSender } from "./settings";
import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";
import { htmlToText, sanitizeComposeHtml, textToHtml } from "./sanitize";
import { cleanFilename, saveUploadBuffer } from "./uploads";

/**
 * Signatures, kept per mailbox in Redis: the list and the choice of which
 * goes where as one JSON value, and each picture as its own hash field.
 * Pictures live here rather than in the upload area, which is cleared after
 * a day. When a message is written, the chosen signature's pictures are
 * copied into uploads so they go out exactly like pictures placed by hand.
 */

const bookKey = (address: string) => `${KEY_PREFIX}signatures:${address.toLowerCase()}`;
const imageKey = (address: string) => `${KEY_PREFIX}signature-images:${address.toLowerCase()}`;
const IMAGE_ID = /^[A-Za-z0-9_-]{16}$/;

/** Picture types mail apps show inline, recognised by their first bytes rather than by what the browser claims. */
const MAGIC: Array<{ type: string; test: (b: Buffer) => boolean }> = [
  { type: "image/png", test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: "image/jpeg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: "image/gif", test: (b) => b.length > 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a") },
  { type: "image/webp", test: (b) => b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

export function sniffImageType(body: Buffer): string | null {
  return MAGIC.find((m) => m.test(body))?.type ?? null;
}

interface StoredImage {
  filename: string;
  contentType: string;
  /** base64 */
  data: string;
  createdAt: number;
}

/* -------------------------------- Pictures ------------------------------- */

export async function saveSignatureImage(owner: string, filename: string, body: Buffer, now = Date.now()): Promise<{ id: string; url: string }> {
  if (body.length === 0) throw new HttpError(400, "empty_upload", "The picture arrived empty. Try adding it again.");
  if (body.length > MAX_SIGNATURE_IMAGE_BYTES) {
    throw new HttpError(413, "image_too_large", `That picture is too large for a signature. Use one under ${Math.floor(MAX_SIGNATURE_IMAGE_BYTES / 1024)} KB.`);
  }
  const contentType = sniffImageType(body);
  if (!contentType) throw new HttpError(415, "image_type", "Use a PNG, JPEG, GIF or WebP picture.");
  await removeUnusedImages(owner, now);
  if ((await redis().hlen(imageKey(owner))) >= MAX_SIGNATURE_IMAGES) {
    throw new HttpError(409, "too_many_images", `Signatures can hold ${MAX_SIGNATURE_IMAGES} pictures in all. Remove some from your signatures first.`);
  }
  const id = randomToken(12);
  const stored: StoredImage = { filename: cleanFilename(filename), contentType, data: body.toString("base64"), createdAt: now };
  await redis().hset(imageKey(owner), id, JSON.stringify(stored));
  return { id, url: signatureImageUrl(id) };
}

export async function readSignatureImage(owner: string, id: string): Promise<{ filename: string; contentType: string; body: Buffer } | null> {
  if (!IMAGE_ID.test(id)) return null;
  const raw = await redis().hget(imageKey(owner), id);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredImage;
    return { filename: s.filename, contentType: s.contentType, body: Buffer.from(s.data, "base64") };
  } catch {
    return null;
  }
}

export async function signatureImageIds(owner: string): Promise<Set<string>> {
  return new Set(await redis().hkeys(imageKey(owner)));
}

/** Ids of the pictures a piece of signature HTML shows. */
function imageIds(html: string): string[] {
  const ids: string[] = [];
  sanitizeComposeHtml(html, {
    imageSrc: () => null,
    otherImageSrc: (src) => {
      const id = signatureImageIdFromSrc(src);
      if (id && !ids.includes(id)) ids.push(id);
      return null;
    },
  });
  return ids;
}

/**
 * Removes pictures no signature shows any more. One added in the last day is
 * kept even so: it may be in a signature still being edited.
 */
async function removeUnusedImages(owner: string, now: number): Promise<void> {
  const all = await redis().hgetall(imageKey(owner));
  const ids = Object.keys(all);
  if (ids.length === 0) return;
  const used = new Set((await loadBook(owner)).items.flatMap((s) => imageIds(s.html)));
  const stale = ids.filter((id) => {
    if (used.has(id)) return false;
    try {
      return now - (JSON.parse(all[id]!) as StoredImage).createdAt > 24 * 60 * 60 * 1000;
    } catch {
      return true;
    }
  });
  if (stale.length > 0) await redis().hdel(imageKey(owner), ...stale);
}

/* ---------------------------------- Book --------------------------------- */

function invalid(message: string, fields: Record<string, string> = {}): HttpError {
  return new HttpError(400, "invalid_signatures", message, fields);
}

function cleanName(value: unknown, index: number): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_SIGNATURE_NAME || /[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(name)) {
    throw invalid(`Give each signature a name of 1 to ${MAX_SIGNATURE_NAME} characters.`, { [`items.${index}.name`]: "Enter a shorter name." });
  }
  return name;
}

/**
 * Cleans signature HTML: formatting, links, and the mailbox's own signature
 * pictures. Anything else, uploads included, is dropped.
 */
export function cleanSignatureHtml(value: unknown, knownImages: Set<string> | null, index = 0): string {
  if (typeof value !== "string") throw invalid("A signature must be text.", { [`items.${index}.html`]: "Write the signature." });
  const tooLarge = () => new HttpError(413, "too_large", `That signature is too long. Keep it under ${MAX_SIGNATURE_HTML_BYTES / 1024} KB.`, { [`items.${index}.html`]: "Make the signature shorter." });
  if (Buffer.byteLength(value, "utf8") > MAX_SIGNATURE_HTML_BYTES * 2) throw tooLarge();
  const html = sanitizeComposeHtml(value, {
    imageSrc: () => null,
    otherImageSrc: (src) => {
      const id = signatureImageIdFromSrc(src);
      return id && (knownImages === null || knownImages.has(id)) ? signatureImageUrl(id) : null;
    },
    // The signature is wrapped when it is placed in a message; a marker inside it would be a second one.
    signatureMarker: false,
  }).trim();
  if (Buffer.byteLength(html, "utf8") > MAX_SIGNATURE_HTML_BYTES) throw tooLarge();
  return html;
}

function cleanChoice(value: unknown, ids: Set<string>, field: string): SignatureChoice {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const pick = (x: unknown, name: string): string | null => {
    if (x === null || x === undefined || x === "") return null;
    if (typeof x === "string" && ids.has(x)) return x;
    throw invalid("Choose a signature from the list, or none.", { [`${field}.${name}`]: "Choose a signature." });
  };
  return { newMessages: pick(v.newMessages, "newMessages"), replies: pick(v.replies, "replies") };
}

/** Checks a whole book sent by the signatures editor. */
export async function validateBook(owner: string, input: unknown, now = Date.now()): Promise<SignatureBook> {
  const v = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const rawItems = Array.isArray(v.items) ? v.items : null;
  if (!rawItems) throw invalid("The signatures could not be read.");
  if (rawItems.length > MAX_SIGNATURES) throw invalid(`You can keep up to ${MAX_SIGNATURES} signatures.`);
  const known = await signatureImageIds(owner);
  const previous = new Map((await loadBook(owner)).items.map((s) => [s.id, s]));
  const items: Signature[] = [];
  rawItems.forEach((raw, index) => {
    const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = isSignatureId(r.id) ? r.id : randomToken(9);
    if (items.some((s) => s.id === id)) throw invalid("Two signatures have the same id. Reload the page and try again.");
    const name = cleanName(r.name, index);
    const html = cleanSignatureHtml(r.html, known, index);
    const before = previous.get(id);
    const updatedAt = before && before.name === name && before.html === html ? before.updatedAt : new Date(now).toISOString();
    items.push({ id, name, html, updatedAt });
  });
  // A brand-new signature has no id yet, so the choice may name it by its place in the list instead.
  const byPlace = (x: unknown): unknown => (typeof x === "number" && Number.isInteger(x) && items[x] ? items[x]!.id : x);
  const placeChoice = (c: unknown): unknown => {
    const o = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
    return { newMessages: byPlace(o.newMessages), replies: byPlace(o.replies) };
  };
  const ids = new Set(items.map((s) => s.id));
  const defaults = cleanChoice(placeChoice(v.defaults), ids, "defaults");
  const byAddress: Record<string, SignatureChoice> = {};
  const rawByAddress = typeof v.byAddress === "object" && v.byAddress !== null ? (v.byAddress as Record<string, unknown>) : {};
  const entries = Object.entries(rawByAddress);
  if (entries.length > MAX_SIGNATURE_ADDRESSES) throw invalid(`Choose signatures for up to ${MAX_SIGNATURE_ADDRESSES} addresses.`);
  for (const [address, choice] of entries) {
    const clean = cleanTrustedSender(address);
    if (!clean || clean.startsWith("@")) throw invalid("One of the addresses could not be read.");
    byAddress[clean] = cleanChoice(placeChoice(choice), ids, `byAddress.${clean}`);
  }
  return { items, defaults, byAddress };
}

function parseBook(raw: string | null): SignatureBook | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as SignatureBook;
    if (!Array.isArray(b.items) || typeof b.defaults !== "object") return null;
    return { items: b.items, defaults: b.defaults, byAddress: b.byAddress ?? {} };
  } catch {
    return null;
  }
}

/**
 * The mailbox's signatures. A mailbox that only has the older single
 * plain-text signature from settings gets it as its first signature, used
 * for new messages and replies, until the list is first saved.
 */
export async function loadBook(owner: string, legacyText = ""): Promise<SignatureBook> {
  const saved = parseBook(await redis().get(bookKey(owner)));
  if (saved) return saved;
  if (!legacyText.trim()) return structuredClone(EMPTY_BOOK);
  const id = "legacy-sig-0";
  return {
    items: [{ id, name: "My signature", html: textToHtml(legacyText.trim()), updatedAt: new Date(0).toISOString() }],
    defaults: { newMessages: id, replies: id },
    byAddress: {},
  };
}

export async function saveBook(owner: string, input: unknown, now = Date.now()): Promise<SignatureBook> {
  const book = await validateBook(owner, input, now);
  await redis().set(bookKey(owner), JSON.stringify(book));
  await removeUnusedImages(owner, now);
  return book;
}

/* --------------------------------- Compose -------------------------------- */

/**
 * A signature ready to put in a message: each picture copied into the upload
 * area, so sending, drafts and undo send treat it like any other picture.
 */
export async function signatureForCompose(owner: string, id: string, legacyText = ""): Promise<ComposeSignature & { images: UploadInfo[] }> {
  const signature = (await loadBook(owner, legacyText)).items.find((s) => s.id === id);
  if (!signature) throw new HttpError(404, "signature_not_found", "That signature no longer exists.");
  const copies = new Map<string, UploadInfo>();
  for (const imageId of imageIds(signature.html)) {
    const image = await readSignatureImage(owner, imageId);
    if (image) copies.set(imageId, await saveUploadBuffer(owner, image.filename, image.contentType, image.body));
  }
  const html = sanitizeComposeHtml(signature.html, {
    imageSrc: () => null,
    otherImageSrc: (src) => {
      const copy = copies.get(signatureImageIdFromSrc(src) ?? "");
      return copy ? composeImageUrl(copy.id) : null;
    },
    signatureMarker: false,
  });
  return { id, html, text: htmlToText(signature.html), images: [...copies.values()] };
}
