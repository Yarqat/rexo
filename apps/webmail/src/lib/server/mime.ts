import iconv from "iconv-lite";
import libmime from "libmime";
import type { MessageStructureObject } from "imapflow";
import type { AttachmentInfo } from "@/lib/shared/types";
import { htmlToText } from "./sanitize";

/** What the server needs to know about a message's parts in order to show it. */
export interface PartRef {
  part: string;
  encoding: string;
  charset: string;
  size: number;
}

export interface InlinePart extends AttachmentInfo {
  contentId: string;
}

export interface StructureSummary {
  text: PartRef | null;
  html: PartRef | null;
  attachments: AttachmentInfo[];
  /** Images referred to from the HTML body by `cid:`. */
  inline: InlinePart[];
}

function decodeWords(value: string): string {
  if (!value.includes("=?")) return value;
  try {
    return libmime.decodeWords(value);
  } catch {
    return value;
  }
}

function filenameOf(node: MessageStructureObject): string {
  const raw = node.dispositionParameters?.filename ?? node.parameters?.name ?? "";
  return decodeWords(raw).trim();
}

const EXTENSIONS: Record<string, string> = {
  "message/rfc822": "eml",
  "text/calendar": "ics",
  "text/plain": "txt",
  "text/html": "html",
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
};

/**
 * True when the message carries a calendar invitation: a text/calendar (or
 * application/ics) part, or an attachment named *.ics. Read from the
 * BODYSTRUCTURE alone; the parts of an attached message are not counted.
 */
export function hasInvitation(root: MessageStructureObject | undefined): boolean {
  const visit = (node: MessageStructureObject): boolean => {
    const type = (node.type || "").toLowerCase();
    if (type.startsWith("multipart/")) return (node.childNodes ?? []).some(visit);
    if (type === "text/calendar" || type === "application/ics") return true;
    return /\.ics$/i.test(filenameOf(node));
  };
  return root ? visit(root) : false;
}

/**
 * Walks the IMAP BODYSTRUCTURE and decides which part is the readable body
 * and which parts are attachments, without downloading any content.
 */
export function summariseStructure(root: MessageStructureObject | undefined): StructureSummary {
  const summary: StructureSummary = { text: null, html: null, attachments: [], inline: [] };
  if (!root) return summary;
  let unnamed = 0;

  const visit = (node: MessageStructureObject): void => {
    const type = (node.type || "application/octet-stream").toLowerCase();
    // A message with a single part has no part number in the tree; IMAP calls that part "1".
    const part = node.part ?? "1";

    if (type.startsWith("multipart/")) {
      for (const child of node.childNodes ?? []) visit(child);
      return;
    }

    const disposition = (node.disposition ?? "").toLowerCase();
    const filename = filenameOf(node);
    const ref: PartRef = {
      part,
      encoding: (node.encoding ?? "7bit").toLowerCase(),
      charset: (node.parameters?.charset ?? "utf-8").toLowerCase(),
      size: node.size ?? 0,
    };

    const isBodyCandidate = disposition !== "attachment" && !filename;
    if (type === "text/plain" && isBodyCandidate && !summary.text) {
      summary.text = ref;
      return;
    }
    if (type === "text/html" && isBodyCandidate && !summary.html) {
      summary.html = ref;
      return;
    }

    unnamed += filename ? 0 : 1;
    const info: AttachmentInfo = {
      part,
      filename: filename || `attachment-${unnamed}.${EXTENSIONS[type] ?? "bin"}`,
      contentType: type,
      // The server reports the encoded size; base64 makes a file a third larger than it is.
      size: ref.encoding === "base64" ? Math.floor((ref.size * 3) / 4) : ref.size,
    };
    const contentId = (node.id ?? "").replace(/^<|>$/g, "").trim();
    // Some mail apps mark pictures in the body as attachments; the Content-ID is what the HTML uses.
    // One the body never refers to is listed with the attachments when the message is shown.
    if (contentId && type.startsWith("image/")) {
      summary.inline.push({ ...info, contentId });
      return;
    }
    // An attached message (message/rfc822) is offered whole; its inner parts are not walked.
    summary.attachments.push(info);
  };

  visit(root);
  return summary;
}

/** Decodes a possibly cut-off body part into text. Never throws on broken input. */
export function decodeBodyFragment(raw: Buffer, encoding: string, charset: string): string {
  let bytes: Buffer = raw;
  try {
    if (encoding === "base64") {
      // Padding and line breaks are dropped; Node decodes what is there and ignores a dangling character.
      bytes = Buffer.from(raw.toString("latin1").replace(/[^A-Za-z0-9+/]/g, ""), "base64");
    } else if (encoding === "quoted-printable") {
      const text = raw
        .toString("latin1")
        .replace(/=\r?\n/g, "")
        .replace(/=[0-9A-Fa-f]?$/, "");
      bytes = Buffer.from(text.replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1");
    }
  } catch {
    bytes = raw;
  }
  const name = charset.replace(/^["']|["']$/g, "");
  try {
    if (iconv.encodingExists(name)) return iconv.decode(bytes, name);
  } catch {
    // Fall through to UTF-8.
  }
  return bytes.toString("utf8");
}

/** One line of readable text for the message list. */
export function makePreview(text: string, isHtml: boolean, maxLength = 160): string {
  let plain = isHtml ? htmlToText(text.replace(/<[^>]*$/, "")) : text;
  plain = plain
    // Quoted replies and signature separators say nothing new about this message.
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join(" ")
    .replace(/\ufffd/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > maxLength ? `${plain.slice(0, maxLength - 1).trimEnd()}…` : plain;
}

/** Every occurrence of a header in a raw header block, top first, each unfolded. */
export function readHeaders(block: Buffer | string | undefined, name: string): string[] {
  if (!block) return [];
  const lines = block.toString("latin1").split(/\r?\n/);
  const wanted = `${name.toLowerCase()}:`;
  const out: string[] = [];
  let current: string | null = null;
  for (const line of lines) {
    if (current !== null && /^[ \t]/.test(line)) {
      current += ` ${line.trim()}`;
      continue;
    }
    if (current !== null) out.push(current);
    current = line.toLowerCase().startsWith(wanted) ? line.slice(wanted.length).trim() : null;
  }
  if (current !== null) out.push(current);
  return out;
}

/** Reads one header from a raw header block, unfolding continuation lines. */
export function readHeader(block: Buffer | string | undefined, name: string): string {
  if (!block) return "";
  const lines = block.toString("latin1").split(/\r?\n/);
  const wanted = `${name.toLowerCase()}:`;
  let value: string | null = null;
  for (const line of lines) {
    if (value !== null) {
      if (/^[ \t]/.test(line)) {
        value += ` ${line.trim()}`;
        continue;
      }
      break;
    }
    if (line.toLowerCase().startsWith(wanted)) value = line.slice(wanted.length).trim();
  }
  return value ?? "";
}
