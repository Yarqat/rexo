import type { ImapFlow, MessageStructureObject } from "imapflow";
import libmime from "libmime";
import type { ReadReceipt, ReceiptRequest } from "@/lib/shared/delivery";
import { parseRecipients } from "./addresses";
import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import { internalApi, InternalApiError } from "./internal-api";
import { readHeader } from "./mime";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Delivery status in webmail: read receipts (MDN, RFC 8098) found in the
 * inbox, answering a sender's request for one, and the IMAP side of both.
 */

/** IMAP keyword (RFC 3503) for "a receipt was sent or the request declined". */
export const MDN_SENT_FLAG = "$MDNSent";
const MAX_REPORT_BYTES = 16 * 1024;
/** At most this many new receipts are read per lookup; the rest are picked up by the next one. */
const MAX_SCAN = 200;

export interface FoundReceipt extends ReadReceipt {
  messageId: string;
}

export interface DispositionReport {
  originalMessageId: string | null;
  finalRecipient: string | null;
  disposition: ReadReceipt["disposition"];
}

/** Strips angle brackets; null for anything that is not a plausible Message-ID. */
export function cleanId(value: string | null | undefined): string | null {
  const id = (value ?? "").trim().replace(/^<+|>+$/g, "").trim();
  return id && /^[^\s<>]{1,250}$/.test(id) ? id : null;
}

/** Reads the fields of a message/disposition-notification part (RFC 8098 section 3). */
export function parseDispositionReport(text: string): DispositionReport {
  const fields = new Map<string, string>();
  // Folded lines continue with white space.
  const unfolded = text.replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const line of unfolded.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!fields.has(name)) fields.set(name, line.slice(colon + 1).trim());
  }
  const recipientField = fields.get("final-recipient") ?? fields.get("original-recipient") ?? "";
  // "rfc822; bob@example.com" (the address type is optional in practice).
  const recipient = (recipientField.includes(";") ? recipientField.slice(recipientField.indexOf(";") + 1) : recipientField)
    .trim()
    .replace(/^<|>$/g, "")
    .toLowerCase();
  // "manual-action/MDN-sent-manually; displayed" or "...; displayed/error".
  const dispositionField = (fields.get("disposition") ?? "").toLowerCase();
  const type = (dispositionField.split(";")[1] ?? "").trim().split(/[/\s]/)[0] ?? "";
  return {
    originalMessageId: cleanId(fields.get("original-message-id")),
    finalRecipient: /^[^\s@]{1,64}@[^\s@]{1,253}$/.test(recipient) ? recipient : null,
    disposition: type === "displayed" ? "displayed" : type === "deleted" ? "deleted" : "other",
  };
}

/** The part number of the machine-readable report in a multipart/report, if any. */
export function findReportPart(root: MessageStructureObject | undefined): string | null {
  if (!root) return null;
  const type = (root.type ?? "").toLowerCase();
  if (type === "message/disposition-notification") return root.part ?? "1";
  for (const child of root.childNodes ?? []) {
    const found = findReportPart(child);
    if (found) return found;
  }
  return null;
}

function scanKey(address: string): string {
  return `${KEY_PREFIX}delivery:mdn:${address.toLowerCase()}`;
}

/**
 * Finds read receipts that arrived in the inbox since the last look. Only
 * new messages are searched (by UID), so this stays cheap however full the
 * inbox is. Receipts that were filed elsewhere by a filter are not found.
 */
export async function scanReceipts(client: ImapFlow, address: string): Promise<FoundReceipt[]> {
  const lock = await client.getMailboxLock("INBOX");
  try {
    const box = client.mailbox;
    if (!box) return [];
    const validity = String(box.uidValidity);
    const uidNext = Number(box.uidNext ?? 0);
    const saved = (await redis().get(scanKey(address))) ?? "";
    const [savedValidity, savedUid] = saved.split(":");
    const from = savedValidity === validity ? Number(savedUid) + 1 : 1;
    if (!Number.isFinite(from) || (uidNext > 0 && from >= uidNext)) return [];

    const found = (await client.search({ uid: `${from}:*`, header: { "content-type": "disposition-notification" } }, { uid: true })) || [];
    // "n:*" always includes the newest message, even when it is older than n.
    const uids = found.filter((uid) => uid >= from).sort((a, b) => a - b).slice(-MAX_SCAN);
    const receipts: FoundReceipt[] = [];
    if (uids.length > 0) {
      const rows = await client.fetchAll(uids, { uid: true, bodyStructure: true, envelope: true, internalDate: true, headers: ["in-reply-to"] }, { uid: true });
      for (const row of rows) {
        const part = findReportPart(row.bodyStructure);
        if (!part) continue;
        const { content } = await client.download(String(row.uid), part, { uid: true, maxBytes: MAX_REPORT_BYTES });
        const chunks: Buffer[] = [];
        if (content) for await (const chunk of content) chunks.push(chunk as Buffer);
        const report = parseDispositionReport(Buffer.concat(chunks).toString("utf8"));
        // Some mail apps leave out Original-Message-ID but answer "in reply to" the message.
        const messageId = report.originalMessageId ?? cleanId(readHeader(row.headers, "in-reply-to"));
        const recipient = report.finalRecipient ?? row.envelope?.from?.[0]?.address?.toLowerCase() ?? null;
        if (!messageId || !recipient) continue;
        const date = row.envelope?.date ?? row.internalDate;
        const at = date ? new Date(date) : new Date();
        receipts.push({ messageId, recipient, disposition: report.disposition, at: Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString() });
      }
    }
    const last = uidNext > 0 ? uidNext - 1 : Math.max(from - 1, ...uids);
    await redis().set(scanKey(address), `${validity}:${last}`, "EX", 90 * 24 * 3600);
    return receipts;
  } finally {
    lock.release();
  }
}

/* --------------------------- Answering requests -------------------------- */

interface OriginalHeaders {
  dnt: string;
  messageId: string;
  subject: string;
  date: string;
  from: string;
  flags: Set<string>;
}

async function originalHeaders(client: ImapFlow, folder: string, uid: number): Promise<OriginalHeaders> {
  let lock;
  try {
    lock = await client.getMailboxLock(folder);
  } catch {
    throw new HttpError(404, "folder_not_found", "That folder no longer exists. Pick another folder.");
  }
  try {
    const row = await client.fetchOne(String(uid), { uid: true, flags: true, headers: ["disposition-notification-to", "message-id", "subject", "date", "from"] }, { uid: true });
    if (!row) throw new HttpError(404, "message_not_found", "That message is no longer in this folder. It may have been moved or deleted.");
    const h = (name: string) => readHeader(row.headers, name);
    return { dnt: h("disposition-notification-to"), messageId: h("message-id"), subject: h("subject"), date: h("date"), from: h("from"), flags: row.flags ?? new Set() };
  } finally {
    lock.release();
  }
}

function receiptAddress(dnt: string): string | null {
  const parsed = parseRecipients(dnt);
  return parsed.valid[0]?.address ?? null;
}

/** Whether the sender of this message asked for a read receipt, and whether it has been answered. */
export async function receiptRequest(client: ImapFlow, folder: string, uid: number, me: string): Promise<ReceiptRequest | null> {
  const h = await originalHeaders(client, folder, uid);
  if (!h.dnt.trim()) return null;
  const to = receiptAddress(h.dnt);
  // A request from yourself (your own message read back) needs no answer.
  if (!to || to.toLowerCase() === me.toLowerCase()) return null;
  return { to, answered: h.flags.has(MDN_SENT_FLAG) };
}

function rfc2822Date(date: Date): string {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${days[date.getUTCDay()]}, ${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())} +0000`;
}

function oneLine(value: string, max: number): string {
  return value.replace(/[\r\n\0]+/g, " ").trim().slice(0, max);
}

export interface MdnInput {
  from: { name: string; address: string };
  to: string;
  originalMessageId: string | null;
  originalSubject: string;
  originalDate: string;
  hostname: string;
  now?: Date;
}

/** A "displayed" read receipt (RFC 8098), sent because the person pressed the button. */
export function buildMdn(input: MdnInput): { raw: Buffer; messageId: string } {
  const now = input.now ?? new Date();
  const domain = input.from.address.slice(input.from.address.lastIndexOf("@") + 1);
  const messageId = `<${randomToken(18)}@${domain}>`;
  const boundary = `rexo-mdn-${randomToken(12)}`;
  const subject = oneLine(input.originalSubject, 900);
  const original = input.originalMessageId ? `<${input.originalMessageId}>` : null;
  const encode = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : libmime.encodeWord(value, "Q", 52));
  const fromName = oneLine(input.from.name, 100);
  const human = [
    `This is a read receipt for the message you sent to ${input.from.address}${input.originalDate ? ` on ${oneLine(input.originalDate, 100)}` : ""}${subject ? ` with the subject "${subject}"` : ""}.`,
    "",
    `It was displayed on ${rfc2822Date(now)}. This only means the message was opened; it does not mean it was read or understood.`,
  ].join("\r\n");
  const lines = [
    `From: ${fromName ? `${encode(fromName.replace(/["\\]/g, ""))} ` : ""}<${input.from.address}>`,
    `To: <${input.to}>`,
    `Subject: ${encode(`Read: ${subject || "(no subject)"}`)}`,
    `Date: ${rfc2822Date(now)}`,
    `Message-ID: ${messageId}`,
    ...(original ? [`In-Reply-To: ${original}`, `References: ${original}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...(Buffer.from(human, "utf8").toString("base64").match(/.{1,76}/g) ?? []),
    "",
    `--${boundary}`,
    "Content-Type: message/disposition-notification",
    "",
    `Reporting-UA: ${oneLine(input.hostname, 200) || "localhost"}; Rexo webmail`,
    `Final-Recipient: rfc822;${input.from.address}`,
    ...(original ? [`Original-Message-ID: ${original}`] : []),
    "Disposition: manual-action/MDN-sent-manually; displayed",
    "",
    `--${boundary}--`,
    "",
  ];
  return { raw: Buffer.from(lines.join("\r\n"), "utf8"), messageId };
}

/** Everything needed to answer one request: the address, the receipt, and the flag afterwards. */
export async function prepareReceipt(client: ImapFlow, folder: string, uid: number, me: { address: string; name: string }, hostname: string) {
  const h = await originalHeaders(client, folder, uid);
  if (!h.dnt.trim()) throw new HttpError(400, "no_receipt_requested", "The sender of this message did not ask for a read receipt.");
  if (h.flags.has(MDN_SENT_FLAG)) throw new HttpError(409, "receipt_already_answered", "This read receipt request has already been answered.");
  const to = receiptAddress(h.dnt);
  if (!to) throw new HttpError(400, "invalid_receipt_address", "The address the sender gave for the receipt is not valid, so none can be sent.");
  const mdn = buildMdn({ from: me, to, originalMessageId: cleanId(h.messageId), originalSubject: libmimeDecode(h.subject), originalDate: h.date, hostname });
  return { to, ...mdn };
}

/* ---------------------------- "Opened" signal ---------------------------- */

/**
 * Registers the opt-in "opened" signal for a message about to be sent and
 * returns its image address. The person asked for it, so if it cannot be set
 * up the message is not sent without telling them.
 */
export async function createReadSignal(address: string, messageId: string): Promise<string> {
  try {
    const result = await internalApi<{ url: string }>(address, "/delivery/read-signals", { body: { messageId } });
    return result.url;
  } catch (err) {
    if (err instanceof InternalApiError && err.code === "read_signal_disabled") {
      throw new HttpError(403, "read_signal_disabled", "Your administrator has switched off “Tell me when it is opened”. Untick it and send again.");
    }
    throw new HttpError(503, "read_signal_unavailable", "“Tell me when it is opened” cannot be set up right now. Untick it to send without it, or try again shortly.");
  }
}

function libmimeDecode(value: string): string {
  try {
    return libmime.decodeWords(value);
  } catch {
    return value;
  }
}
