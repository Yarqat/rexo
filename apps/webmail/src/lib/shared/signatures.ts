/**
 * Signatures: several per mailbox, written as formatted text with pictures,
 * and a choice of which one goes on new messages and which on replies, for
 * the mailbox's own address and for each address it may send from.
 * Used by the browser and the server alike.
 */

export interface Signature {
  id: string;
  name: string;
  /** Formatting-only HTML, cleaned by the server. Pictures point at `SIGNATURE_IMAGE_PATH`. */
  html: string;
  /** ISO time of the last change. */
  updatedAt: string;
}

/** Which signature goes where. null means none. */
export interface SignatureChoice {
  newMessages: string | null;
  replies: string | null;
}

export interface SignatureBook {
  items: Signature[];
  /** For the mailbox's own address. */
  defaults: SignatureChoice;
  /** For other addresses this mailbox sends from, lowercased. An address not listed uses `defaults`. */
  byAddress: Record<string, SignatureChoice>;
}

/** What compose puts in the message: pictures are copied into uploads, so they go out like any other picture. */
export interface ComposeSignature {
  id: string;
  html: string;
  text: string;
}

export const MAX_SIGNATURES = 20;
export const MAX_SIGNATURE_NAME = 60;
export const MAX_SIGNATURE_HTML_BYTES = 32 * 1024;
export const MAX_SIGNATURE_IMAGES = 24;
export const MAX_SIGNATURE_IMAGE_BYTES = 256 * 1024;
export const MAX_SIGNATURE_ADDRESSES = 100;

export const SIGNATURE_IMAGE_PATH = "/mailapi/signatures/images";
/** Marks the signature inside a message being written, so it can be swapped for another. */
export const SIGNATURE_ATTR = "data-rexo-signature";

const SIGNATURE_ID = /^[A-Za-z0-9_-]{12}$/;
const IMAGE_ID = "[A-Za-z0-9_-]{16}";
const IMAGE_SRC = new RegExp(`^${SIGNATURE_IMAGE_PATH.replace(/\//g, "\\/")}\\?id=(${IMAGE_ID})$`);

export const EMPTY_BOOK: SignatureBook = { items: [], defaults: { newMessages: null, replies: null }, byAddress: {} };

export function isSignatureId(value: unknown): value is string {
  return typeof value === "string" && SIGNATURE_ID.test(value);
}

export function signatureImageUrl(id: string): string {
  return `${SIGNATURE_IMAGE_PATH}?id=${id}`;
}

/** The picture id in a signature image address, or null when the address is anything else. */
export function signatureImageIdFromSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  let path = src.trim();
  const origin = path.match(/^https?:\/\/[^/]+/i);
  if (origin) path = path.slice(origin[0].length);
  return IMAGE_SRC.exec(path.replace(/&amp;/g, "&"))?.[1] ?? null;
}

/** The choice that applies when writing from `from` (empty or the own address means the mailbox's own). */
export function choiceFor(book: SignatureBook, from: string | null | undefined, own: string): SignatureChoice {
  const address = (from ?? "").trim().toLowerCase();
  if (!address || address === own.toLowerCase()) return book.defaults;
  return book.byAddress[address] ?? book.defaults;
}

/** The signature a new message or a reply starts with, or null for none. */
export function pickSignature(book: SignatureBook, kind: "new" | "reply", from: string | null | undefined, own: string): Signature | null {
  const choice = choiceFor(book, from, own);
  const id = kind === "new" ? choice.newMessages : choice.replies;
  return (id && book.items.find((s) => s.id === id)) || null;
}
