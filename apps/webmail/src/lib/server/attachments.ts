import type { FetchMessageObject, ImapFlow, SearchObject } from "imapflow";
import type { Address } from "@/lib/shared/types";
import { HttpError } from "./errors";
import { listFolders, locked } from "./imap";
import { summariseStructure } from "./mime";
import { normaliseMessageId } from "./threading";

/**
 * The attachments view and the storage clean-up panel. Both read only
 * envelopes, sizes and BODYSTRUCTURE, never message content, and both look
 * at a bounded number of messages per request.
 */

export type AttachmentType = "image" | "pdf" | "document" | "archive" | "other";
export const ATTACHMENT_TYPES: readonly AttachmentType[] = ["image", "pdf", "document", "archive", "other"];

export interface AttachmentItem {
  folder: string;
  uid: number;
  messageId: string;
  subject: string;
  from: Address;
  date: string;
  part: string;
  filename: string;
  size: number;
  contentType: string;
}

/** Messages looked at per request, shared between the folders. */
export const ATTACHMENT_SCAN = 2000;
const MAX_ITEMS = 500;

export function attachmentType(contentType: string, filename: string): AttachmentType {
  const t = contentType.toLowerCase();
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (t.startsWith("image/")) return "image";
  if (t === "application/pdf" || ext === "pdf") return "pdf";
  if (
    /^(text\/|application\/(msword|rtf|vnd\.ms-|vnd\.openxmlformats-officedocument|vnd\.oasis\.opendocument|vnd\.apple\.(pages|numbers|keynote)))/.test(t) ||
    ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "txt", "csv", "md", "pages", "numbers", "key"].includes(ext)
  ) {
    return "document";
  }
  if (/^application\/(zip|x-zip-compressed|x-7z-compressed|x-rar-compressed|vnd\.rar|gzip|x-gzip|x-tar|x-bzip2|x-xz)$/.test(t) || ["zip", "7z", "rar", "gz", "tgz", "tar", "bz2", "xz"].includes(ext)) {
    return "archive";
  }
  return "other";
}

function sender(row: FetchMessageObject): Address {
  const a = (row.envelope?.from ?? []).find((x) => x.address);
  return { name: (a?.name ?? "").trim(), address: a?.address ?? "" };
}

function dateOf(row: FetchMessageObject): string {
  const d = row.envelope?.date ?? row.internalDate;
  const t = d instanceof Date ? d : d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString() : "";
}

function cleanText(value: string | undefined, max: number): string {
  return (value ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, max);
}

/** The person's own Inbox, Archive and Sent. */
async function attachmentFolders(client: ImapFlow): Promise<string[]> {
  const folders = await listFolders(client);
  return (["inbox", "archive", "sent"] as const).map((role) => folders.find((f) => f.role === role && f.owner === null && f.selectable)?.path).filter((p): p is string => !!p);
}

export interface AttachmentQuery {
  type?: AttachmentType;
  from?: string;
  page: number;
}

/**
 * One page of attachments: page n looks at the n-th slice of the newest
 * messages of each folder (at most 2,000 messages in all), newest first.
 * `hasMore` says older messages are left to look at.
 */
export async function listAttachments(client: ImapFlow, query: AttachmentQuery): Promise<{ items: AttachmentItem[]; hasMore: boolean }> {
  if (!Number.isInteger(query.page) || query.page < 1 || query.page > 1000) throw new HttpError(400, "invalid_request", "That page does not exist.");
  const folders = await attachmentFolders(client);
  if (folders.length === 0) return { items: [], hasMore: false };
  const window = Math.floor(ATTACHMENT_SCAN / folders.length);
  const search: SearchObject = query.from ? { from: cleanText(query.from, 200) } : { all: true };
  const items: AttachmentItem[] = [];
  let hasMore = false;
  for (const folder of folders) {
    await locked(client, folder, async () => {
      const uids = ((await client.search(search, { uid: true })) || []).sort((a, b) => b - a);
      const slice = uids.slice((query.page - 1) * window, query.page * window);
      if (uids.length > query.page * window) hasMore = true;
      for (let i = 0; i < slice.length; i += 200) {
        const rows = await client.fetchAll(slice.slice(i, i + 200), { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
        for (const row of rows) {
          for (const a of summariseStructure(row.bodyStructure).attachments) {
            if (query.type && attachmentType(a.contentType, a.filename) !== query.type) continue;
            items.push({
              folder,
              uid: row.uid,
              messageId: normaliseMessageId(row.envelope?.messageId),
              subject: cleanText(row.envelope?.subject, 300),
              from: sender(row),
              date: dateOf(row),
              part: a.part,
              filename: a.filename,
              size: a.size,
              contentType: a.contentType,
            });
          }
        }
      }
    }).catch((err) => {
      // A folder that went away is skipped.
      if (!(err instanceof HttpError)) throw err;
    });
  }
  items.sort((a, b) => b.date.localeCompare(a.date) || a.folder.localeCompare(b.folder) || b.uid - a.uid);
  if (items.length > MAX_ITEMS) hasMore = true;
  return { items: items.slice(0, MAX_ITEMS), hasMore };
}

/* --------------------------------- Storage -------------------------------- */

export interface LargeMessage {
  folder: string;
  uid: number;
  subject: string;
  from: Address;
  date: string;
  size: number;
}

export interface SenderTotal {
  address: string;
  name: string;
  count: number;
  bytes: number;
}

export const LARGEST_COUNT = 50;
const THRESHOLDS = [10 * 1024 * 1024, 2 * 1024 * 1024, 500 * 1024, 100 * 1024, 0];
const MAX_SAMPLE_PER_FOLDER = 1000;

/**
 * The 50 largest messages in the person's own folders, found with SEARCH
 * LARGER (starting high and lowering the bar until there are enough), and
 * the senders taking the most room in that same sample.
 */
export async function largestMessages(client: ImapFlow): Promise<{ messages: LargeMessage[]; senders: SenderTotal[] }> {
  const folders = (await listFolders(client)).filter((f) => f.owner === null && f.ownerRoot === null && f.selectable).map((f) => f.path);
  let candidates = new Map<string, number[]>();
  for (const threshold of THRESHOLDS) {
    candidates = new Map();
    let total = 0;
    for (const folder of folders) {
      const uids = await locked(client, folder, async () => ((await client.search(threshold > 0 ? { larger: threshold } : { all: true }, { uid: true })) || []).sort((a, b) => b - a)).catch(
        () => [] as number[],
      );
      if (uids.length > 0) candidates.set(folder, uids.slice(0, MAX_SAMPLE_PER_FOLDER));
      total += uids.length;
    }
    if (total >= LARGEST_COUNT) break;
  }

  const sample: LargeMessage[] = [];
  for (const [folder, uids] of candidates) {
    await locked(client, folder, async () => {
      for (let i = 0; i < uids.length; i += 200) {
        const rows = await client.fetchAll(uids.slice(i, i + 200), { uid: true, size: true, envelope: true, internalDate: true }, { uid: true });
        for (const row of rows) sample.push({ folder, uid: row.uid, subject: cleanText(row.envelope?.subject, 300), from: sender(row), date: dateOf(row), size: row.size ?? 0 });
      }
    }).catch(() => {});
  }
  sample.sort((a, b) => b.size - a.size || a.folder.localeCompare(b.folder) || b.uid - a.uid);

  const bySender = new Map<string, SenderTotal>();
  for (const m of sample) {
    const address = m.from.address.toLowerCase();
    if (!address) continue;
    const s = bySender.get(address) ?? { address, name: m.from.name, count: 0, bytes: 0 };
    s.count += 1;
    s.bytes += m.size;
    if (!s.name && m.from.name) s.name = m.from.name;
    bySender.set(address, s);
  }
  const senders = [...bySender.values()].sort((a, b) => b.bytes - a.bytes || a.address.localeCompare(b.address)).slice(0, LARGEST_COUNT);
  return { messages: sample.slice(0, LARGEST_COUNT), senders };
}
