import { normaliseAddress } from "./addresses";
import { parseSafeUrl } from "./ssrf";

/**
 * Works out how to unsubscribe from a mailing list message, from its
 * List-Unsubscribe header (RFC 2369) and List-Unsubscribe-Post (RFC 8058).
 * Everything here is text written by the sender, so it is checked strictly
 * and the server never acts on anything the browser sends instead.
 */

export type UnsubscribeMethod = "one-click" | "mailto" | "link";

export type UnsubscribePlan =
  | { method: "one-click"; url: string }
  | { method: "mailto"; to: string; subject: string; body: string }
  | { method: "link"; url: string };

const MAX_URIS = 5;
const MAX_URI_LENGTH = 2048;
export const MAX_MAILTO_SUBJECT = 200;
export const MAX_MAILTO_BODY = 2000;

/** The URIs between angle brackets, in order. Folding whitespace inside a URI is removed. */
export function listUnsubscribeUris(header: string): string[] {
  const out: string[] = [];
  for (const match of header.matchAll(/<([^<>]*)>/g)) {
    const uri = match[1]!.replace(/\s+/g, "");
    if (uri && uri.length <= MAX_URI_LENGTH) out.push(uri);
    if (out.length >= MAX_URIS) break;
  }
  return out;
}

function httpsUrl(uri: string): string | null {
  try {
    const url = parseSafeUrl(uri);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    return null;
  }
}

/** One line of text for the Subject: control characters (CR and LF above all) become spaces. */
export function cleanSubject(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MAILTO_SUBJECT);
}

export function cleanBody(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim()
    .slice(0, MAX_MAILTO_BODY);
}

/**
 * Reads a mailto: URI (RFC 6068). Only a single address in the path is
 * accepted; `to`, `cc`, `bcc` and any other header fields in the query are
 * ignored, so the mail goes only to the address the header names.
 */
export function parseMailto(uri: string): { to: string; subject: string; body: string } | null {
  if (!/^mailto:/i.test(uri)) return null;
  const rest = uri.slice(7);
  const q = rest.indexOf("?");
  const path = decode(q === -1 ? rest : rest.slice(0, q));
  if (path === null || /[,;\s]/.test(path.trim()) || /[\r\n\0]/.test(path)) return null;
  const to = normaliseAddress(path);
  if (!to) return null;
  let subject = "";
  let body = "";
  if (q !== -1) {
    for (const pair of rest.slice(q + 1).split("&")) {
      const eq = pair.indexOf("=");
      const name = (eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
      const value = decode(eq === -1 ? "" : pair.slice(eq + 1));
      if (value === null) continue;
      if (name === "subject" && !subject) subject = cleanSubject(value);
      if (name === "body" && !body) body = cleanBody(value);
    }
  }
  return { to, subject: subject || "Unsubscribe", body: body || "Unsubscribe" };
}

/**
 * The best way to unsubscribe: one-click when the sender offers it over
 * HTTPS, then a mail, then a page to open. Null when there is no usable way.
 */
export function unsubscribePlan(listUnsubscribe: string, listUnsubscribePost: string): UnsubscribePlan | null {
  if (!listUnsubscribe) return null;
  const uris = listUnsubscribeUris(listUnsubscribe);
  const https = uris.map(httpsUrl).filter((u): u is string => u !== null);
  const oneClick = /^\s*List-Unsubscribe\s*=\s*One-Click\s*$/i.test(listUnsubscribePost);
  if (oneClick && https.length > 0) return { method: "one-click", url: https[0]! };
  for (const uri of uris) {
    const mail = parseMailto(uri);
    if (mail) return { method: "mailto", ...mail };
  }
  if (https.length > 0) return { method: "link", url: https[0]! };
  return null;
}
