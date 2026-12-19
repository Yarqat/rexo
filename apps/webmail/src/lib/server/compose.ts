import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { Address, ComposePayload, Settings, UploadInfo } from "@/lib/shared/types";
import { parseRecipients } from "./addresses";
import { randomToken } from "./crypto";
import { maxAttachmentBytes, smtpEndpoint } from "./env";
import { HttpError } from "./errors";
import { htmlWithContentIds, loadInlineImages } from "./inline-images";
import { htmlToText, sanitizeComposeHtml } from "./sanitize";
import type { SendIdentity } from "./sharing";
import type { Tracker } from "./tracking";
import { readUpload } from "./uploads";

export const DRAFT_HEADER = "X-Rexo-Draft";
const MAX_RECIPIENTS = 100;

export interface BuiltMessage {
  /** The message as stored in Sent or Drafts, including the Bcc header. */
  stored: Buffer;
  /** The message as handed to the mail server: identical, without Bcc. */
  wire: Buffer;
  /** The envelope sender: the From address. */
  from: string;
  recipients: string[];
  messageId: string;
  uploads: UploadInfo[];
}

function cleanHeaderText(value: string, max: number): string {
  return value.replace(/[\r\n\0]+/g, " ").trim().slice(0, max);
}

function cleanMessageId(value: string): string | null {
  const id = value.trim().replace(/^<|>$/g, "");
  return /^[^\s<>@]+@[^\s<>@]+$/.test(id) && id.length <= 250 ? `<${id}>` : null;
}

export interface BuildOptions {
  /** Drafts may be half finished: missing or mistyped recipients are kept, not refused. */
  draft: boolean;
  /**
   * Another address to send from, already checked by resolveIdentity. Left
   * out, the message is from the signed-in mailbox.
   */
  identity?: SendIdentity;
  // --- delivery ---
  /** Use this Message-ID (from newMessageId) instead of making one, so it can be registered first. */
  messageId?: string;
  /** Ask the recipients' mail apps for a read receipt (Disposition-Notification-To). */
  readReceipt?: boolean;
  /** The "opened" signal's image address. Added to the copy that is sent only, never to the copy in Sent. */
  readSignalUrl?: string;
  // --- tracking ---
  /** Registers tracking and rewrites the links of the copy that is sent; the copy in Sent keeps the originals. */
  tracker?: Tracker;
}

/** A new Message-ID on the sender's domain. */
export function newMessageId(address: string): string {
  return `<${randomToken(18)}@${address.slice(address.lastIndexOf("@") + 1)}>`;
}

/** The invisible image for the "opened" signal; only an https address from the API is accepted. */
export function readSignalImage(url: string): string {
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[A-Za-z0-9_./-]+$/.test(url)) throw new Error("Unexpected read signal address.");
  return `<img src="${url}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`;
}

/**
 * Validates what the compose window sent and turns it into a MIME message.
 * The From address is the signed-in mailbox unless the caller passes an
 * identity the server has checked; nothing from the browser can change it directly.
 */
export async function buildMessage(
  session: { address: string },
  settings: Settings,
  payload: ComposePayload,
  options: BuildOptions,
): Promise<BuiltMessage> {
  const fields: Record<string, string> = {};
  const parsed = {
    to: parseRecipients(String(payload.to ?? "")),
    cc: parseRecipients(String(payload.cc ?? "")),
    bcc: parseRecipients(String(payload.bcc ?? "")),
  };

  if (!options.draft) {
    for (const name of ["to", "cc", "bcc"] as const) {
      const bad = parsed[name].invalid;
      if (bad.length > 0) fields[name] = `${bad.length === 1 ? "This is not a valid address" : "These are not valid addresses"}: ${bad.slice(0, 3).join(", ")}`;
    }
    const count = parsed.to.valid.length + parsed.cc.valid.length + parsed.bcc.valid.length;
    if (count === 0 && !fields.to) fields.to = "Add at least one recipient.";
    if (count > MAX_RECIPIENTS) fields.to = `A message can go to at most ${MAX_RECIPIENTS} people at once.`;
    if (Object.keys(fields).length > 0) {
      throw new HttpError(400, "invalid_recipients", "Check the recipients and try again.", fields);
    }
  }

  const uploadIds = Array.isArray(payload.uploads) ? payload.uploads.filter((x): x is string => typeof x === "string").slice(0, 50) : [];
  const attachments: Array<{ info: UploadInfo; body: Buffer }> = [];
  let total = 0;
  for (const id of new Set(uploadIds)) {
    const upload = await readUpload(session.address, id);
    if (!upload) {
      throw new HttpError(400, "attachment_missing", "One of the attachments is no longer available. Remove it and attach it again.");
    }
    total += upload.info.size;
    attachments.push(upload);
  }

  const isHtml = payload.format === "html";
  const editorHtml = isHtml ? sanitizeComposeHtml(String(payload.html ?? "").slice(0, 2_000_000)) : "";
  // Pictures in the body count towards the same total as attached files.
  const inline = isHtml ? await loadInlineImages(session.address, editorHtml, { skipMissing: options.draft }) : [];
  total += inline.reduce((sum, i) => sum + i.info.size, 0);

  const limit = maxAttachmentBytes();
  // The same limit the browser checks; enforced here because the browser cannot be trusted to.
  if (total > limit) {
    const what = inline.length > 0 ? "attachments and pictures" : "attachments";
    throw new HttpError(413, "attachments_too_large", `The ${what} are too large. They can total ${Math.floor(limit / 1024 / 1024)} MB per message.`);
  }

  const html = inline.length > 0 ? htmlWithContentIds(editorHtml, inline) : editorHtml;
  // --- tracking: the copy that is sent gets its own HTML; pictures are pointed at their parts the same way.
  const tracked = isHtml && !options.draft && options.tracker ? await options.tracker(editorHtml) : null;
  const wireHtml = tracked ? (inline.length > 0 ? htmlWithContentIds(tracked.html, inline) : tracked.html) : html;
  const text = isHtml ? htmlToText(html) : String(payload.text ?? "").slice(0, 2_000_000);

  const identity = options.identity;
  const me: Address = { name: settings.displayName, address: session.address };
  const from: Address = identity ? { name: identity.displayName || settings.displayName, address: identity.address } : me;
  // On behalf: the mailbox is the author, the person who actually sent it is named in Sender (RFC 5322 3.6.2).
  const sender: Address | undefined = identity?.onBehalf ? me : undefined;
  const messageId = (options.messageId ? cleanMessageId(options.messageId) : null) ?? newMessageId(from.address);
  const inReplyTo = payload.inReplyTo ? cleanMessageId(String(payload.inReplyTo)) : null;
  const references = (Array.isArray(payload.references) ? payload.references : [])
    .slice(-50)
    .map((r) => cleanMessageId(String(r)))
    .filter((r): r is string => r !== null);

  const draftHeader = options.draft
    ? Buffer.from(
        JSON.stringify({
          to: cleanHeaderText(String(payload.to ?? ""), 4000),
          cc: cleanHeaderText(String(payload.cc ?? ""), 4000),
          bcc: cleanHeaderText(String(payload.bcc ?? ""), 4000),
          format: isHtml ? "html" : "text",
          from: cleanHeaderText(String(payload.from ?? ""), 320),
        }),
        "utf8",
      ).toString("base64")
    : null;

  const date = new Date();
  const boundary = randomToken(12);
  const headers: Record<string, string> = {};
  if (draftHeader) headers[DRAFT_HEADER] = draftHeader;
  // The receipt goes to the signed-in mailbox itself, never to an address from the browser.
  if (options.readReceipt && !options.draft) headers["Disposition-Notification-To"] = `<${session.address}>`;
  const signalUrl = tracked?.pixelUrl ?? options.readSignalUrl;
  const signal = isHtml && !options.draft && signalUrl ? readSignalImage(signalUrl) : "";

  const compile = (keepBcc: boolean, sentCopy = false) => {
    const composer = new MailComposer({
      from,
      sender,
      to: parsed.to.valid,
      cc: parsed.cc.valid,
      bcc: parsed.bcc.valid,
      subject: cleanHeaderText(String(payload.subject ?? ""), 900),
      messageId,
      date,
      inReplyTo: inReplyTo ?? undefined,
      references: references.length > 0 ? references : undefined,
      text,
      html: isHtml ? (sentCopy ? `${wireHtml}${signal}` : html) : undefined,
      attachments: [
        ...attachments.map((a) => ({
          filename: a.info.filename,
          contentType: a.info.contentType,
          content: a.body,
          contentDisposition: "attachment" as const,
        })),
        // A part with a cid makes the composer wrap the HTML and pictures in multipart/related.
        ...inline.map((i) => ({
          filename: i.info.filename,
          contentType: i.info.contentType,
          content: i.body,
          cid: i.cid,
          contentDisposition: "inline" as const,
        })),
      ],
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      // Both copies must be byte-identical apart from Bcc, so the boundary is fixed up front.
      baseBoundary: boundary,
      xMailer: false,
      // Message content can never make the server read a local file or fetch a URL.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const node = composer.compile();
    node.keepBcc = keepBcc;
    return node.build();
  };
  const [stored, wire] = await Promise.all([compile(true), compile(false, true)]);

  return {
    stored,
    wire,
    from: from.address,
    recipients: [...parsed.to.valid, ...parsed.cc.valid, ...parsed.bcc.valid].map((a) => a.address),
    messageId,
    uploads: [...attachments.map((a) => a.info), ...inline.map((i) => i.info)],
  };
}

/** Reads the exact text of the recipient fields back out of a saved draft. */
export function parseDraftHeader(value: string): { to: string; cc: string; bcc: string; format: "html" | "text"; from: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(value.replace(/\s+/g, ""), "base64").toString("utf8")) as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === "string" ? v : "");
    return { to: s(parsed.to), cc: s(parsed.cc), bcc: s(parsed.bcc), format: parsed.format === "text" ? "text" : "html", from: s(parsed.from) };
  } catch {
    return null;
  }
}

interface SmtpError {
  code?: string;
  responseCode?: number;
  response?: string;
  rejected?: string[];
}

/**
 * Hands a built message to Postfix, signed in as the mailbox owner. The
 * envelope sender is the From address; Postfix accepts it only if the
 * mailbox may send as it (mail_sender_logins).
 */
export async function sendMessage(session: { address: string; password: string }, message: BuiltMessage): Promise<void> {
  const endpoint = smtpEndpoint();
  const transport = nodemailer.createTransport({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.implicitTls,
    // Refuse to send a password or a message over a connection that did not upgrade to TLS.
    requireTLS: !endpoint.implicitTls,
    auth: { user: session.address, pass: session.password },
    servername: endpoint.tlsServername,
    tls: { rejectUnauthorized: !endpoint.allowSelfSigned, servername: endpoint.tlsServername, minVersion: "TLSv1.2" },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 120_000,
    logger: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({ envelope: { from: message.from, to: message.recipients }, raw: message.wire });
  } catch (err) {
    const e = err as SmtpError;
    const reply = (e.response ?? "").replace(/^\d{3}[ -](\d\.\d+\.\d+ )?/, "").trim();
    if (e.code === "EAUTH") {
      throw new HttpError(403, "send_not_allowed", "The mail server did not let this mailbox send. Sending may be switched off for it; ask your administrator.");
    }
    if (e.responseCode === 552 || /size|too (large|big)/i.test(reply)) {
      throw new HttpError(413, "message_too_large", "The mail server says this message is too large. Remove an attachment and try again.");
    }
    if (e.code === "EENVELOPE" || (e.responseCode && e.responseCode >= 500)) {
      const who = e.rejected && e.rejected.length > 0 ? ` (${e.rejected.slice(0, 3).join(", ")})` : "";
      throw new HttpError(400, "send_refused", `The mail server refused the message${who}${reply ? `: ${reply}` : "."}`);
    }
    if (e.responseCode && e.responseCode >= 400) {
      throw new HttpError(503, "send_deferred", `The mail server cannot take the message right now${reply ? `: ${reply}` : "."} Your draft is kept; try again shortly.`);
    }
    throw new HttpError(503, "mail_server_unavailable", "The outgoing mail server is not answering. Your draft is kept; try again in a moment.");
  } finally {
    transport.close();
  }
}
