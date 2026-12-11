import useSWR, { mutate } from "swr";
import { EMPTY_BOOK, signatureImageIdFromSrc, signatureImageUrl, type ComposeSignature, type SignatureBook } from "@/lib/shared/signatures";
import type { UploadInfo } from "@/lib/shared/types";
import { api, ApiError, fetcher, withAccount } from "./api";

export const SIGNATURES_KEY = "/mailapi/signatures";

export function useSignatureBook(enabled = true) {
  const swr = useSWR<SignatureBook, ApiError>(enabled ? SIGNATURES_KEY : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  return { book: swr.data, error: swr.error, loading: swr.isLoading, mutate: swr.mutate };
}

/** The book for compose: the copy already loaded if there is one, so a new message opens without waiting. */
let cached: { book: SignatureBook; at: number } | null = null;
export async function signatureBook(): Promise<SignatureBook> {
  if (cached && Date.now() - cached.at < 60_000) return cached.book;
  try {
    const book = await api<SignatureBook>(SIGNATURES_KEY);
    cached = { book, at: Date.now() };
    return book;
  } catch {
    // Writing a message never waits on signatures: without them it simply starts empty.
    return cached?.book ?? EMPTY_BOOK;
  }
}

export async function saveSignatureBook(book: SignatureBook): Promise<SignatureBook> {
  const saved = await api<SignatureBook>(SIGNATURES_KEY, { method: "PUT", body: book });
  cached = { book: saved, at: Date.now() };
  await mutate(SIGNATURES_KEY, saved, { revalidate: false });
  return saved;
}

export function composeSignature(id: string): Promise<ComposeSignature & { images: UploadInfo[] }> {
  return api<ComposeSignature & { images: UploadInfo[] }>("/mailapi/signatures/compose", { method: "POST", body: { id } });
}

export function cleanSignatureHtml(html: string): Promise<string> {
  return api<{ html: string }>("/mailapi/signatures/clean", { method: "POST", body: { html } }).then((r) => r.html);
}

/** A new signature id, in the form the server keeps. */
export function newSignatureId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * Signature pictures in the page need the tab's mailbox in their address
 * (a picture request cannot carry a header); the saved HTML must not.
 */
export function forDisplay(root: ParentNode): void {
  for (const img of root.querySelectorAll("img")) {
    const id = signatureImageIdFromSrc(img.getAttribute("src")?.replace(/&account=[^&]*$/, ""));
    if (id) img.setAttribute("src", withAccount(signatureImageUrl(id)));
  }
}

export function forSaving(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const img of copy.querySelectorAll("img")) {
    const id = signatureImageIdFromSrc(img.getAttribute("src")?.replace(/&account=[^&]*$/, ""));
    if (id) img.setAttribute("src", signatureImageUrl(id));
  }
  return copy.innerHTML;
}

/** The signature's text in one line, for lists. */
export function signatureSnippet(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(div|p|tr|td)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
