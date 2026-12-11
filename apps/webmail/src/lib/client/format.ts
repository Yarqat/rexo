import { formatAddress } from "@/lib/shared/format";
import { SIGNATURE_ATTR } from "@/lib/shared/signatures";
import type { Address, DraftState, Folder, MessageDetail, MessageSummary } from "@/lib/shared/types";

export function displayName(a: Address | undefined): string {
  if (!a) return "Unknown sender";
  return a.name || a.address;
}

/** Time for today, day and month for this year, a full date before that. */
export function shortDate(iso: string, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function fullDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Storage figures in binary units, the way the mail server counts: "512 MB", "1.2 GB", "5 GB". */
export function storageSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // One decimal below 10 ("1.2 GB"), whole numbers above; never "5.0 GB".
  const shown = value < 10 && unit > 0 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${shown} ${units[unit]}`;
}

/** "1.2 GB of 5 GB", or null when there is no limit to measure against. */
export function storageLabel(usedBytes: number, limitBytes: number): string | null {
  if (!(limitBytes > 0) || !(usedBytes >= 0)) return null;
  return `${storageSize(usedBytes)} of ${storageSize(limitBytes)}`;
}

/** "1 message", "1,250 messages". */
export function messageCount(n: number): string {
  return n === 1 ? "1 message" : `${n.toLocaleString("en")} messages`;
}

/**
 * How many of these messages a "Delete" removes for good rather than moving
 * to Trash: the ones already in Trash or a folder inside it, matching the
 * server's rule in performAction.
 */
export function permanentDeleteCount(messages: Pick<MessageSummary, "folder">[], folders: Folder[]): number {
  // Each mailbox has its own Trash: the person's, or a shared mailbox's. A
  // shared mailbox without one deletes for good straight away.
  const trashOf = (owner: string | null) => {
    const own = folders.filter((f) => f.role === "trash" && (f.owner ?? null) === owner);
    return own.find((f) => f.selectable) ?? own[0];
  };
  return messages.filter((m) => {
    const owner = folders.find((f) => f.path === m.folder)?.owner ?? null;
    const trash = trashOf(owner);
    if (!trash) return owner !== null;
    return m.folder === trash.path || (trash.delimiter !== "" && m.folder.startsWith(`${trash.path}${trash.delimiter}`));
  }).length;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, "<br>");
}

/** A folder's name in a list that mixes mailboxes: "Inbox (support@example.org)" for another mailbox's. */
export function folderLabel(folder: Pick<Folder, "name" | "owner">): string {
  return folder.owner ? `${folder.name} (${folder.owner})` : folder.name;
}

/** Indented folder label: "Projects / 2026" shows as "2026" one level in. */
export function folderDepth(folder: Folder): number {
  // Another mailbox's folders are indented from that mailbox's heading, not from "Shared".
  if (folder.ownerRoot && folder.delimiter) {
    if (!folder.parentPath || folder.parentPath === folder.ownerRoot) return 0;
    const inside = folder.parentPath.startsWith(`${folder.ownerRoot}${folder.delimiter}`) ? folder.parentPath.slice(folder.ownerRoot.length + folder.delimiter.length) : folder.parentPath;
    return inside.split(folder.delimiter).length;
  }
  return folder.parentPath ? folder.parentPath.split(folder.delimiter).length : 0;
}

function prefixed(subject: string, prefix: "Re" | "Fwd"): string {
  const pattern = prefix === "Re" ? /^\s*re\s*:/i : /^\s*(fwd?|fw)\s*:/i;
  return pattern.test(subject) ? subject : `${prefix}: ${subject}`.trim();
}

export type ComposeKind = "new" | "reply" | "replyAll" | "forward";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A signature as it goes into a message: cleaned HTML from the server, and its text form. */
export interface DraftSignature {
  html: string;
  text: string;
}

/** The signature wrapped so it can be found and swapped later. */
export function signatureHtml(signature: DraftSignature): string {
  return `<div ${SIGNATURE_ATTR}="">${signature.html}</div>`;
}

function signatureBlock(signature: DraftSignature | null, format: "html" | "text"): string {
  if (!signature || (!signature.html.trim() && !signature.text.trim())) return "";
  // In plain text, "-- " on its own line is the conventional marker mail apps use to recognise a signature.
  return format === "html" ? `<div><br></div>${signatureHtml(signature)}` : `\n\n-- \n${signature.text}`;
}

/** What the compose window starts with for a new message, reply or forward. */
export function startDraft(kind: ComposeKind, me: string, signature: DraftSignature | null, original?: MessageDetail): DraftState {
  const empty: DraftState = { to: "", cc: "", bcc: "", subject: "", format: "html", html: "", text: "", uploads: [], inReplyTo: "", references: [] };
  if (kind === "new" || !original) {
    const block = signatureBlock(signature, "html");
    return { ...empty, html: block ? `<div><br></div>${block}` : "", text: signatureBlock(signature, "text") };
  }

  const sender = original.from[0];
  const when = fullDate(original.date);
  const who = sender ? formatAddress(sender) : "the sender";
  const quotedHtml = original.html ?? textToHtml(original.text);
  const quotedText = original.text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const references = [...original.references, original.messageId].filter(Boolean);

  if (kind === "forward") {
    const lines = [
      "---------- Forwarded message ----------",
      `From: ${original.from.map(formatAddress).join(", ")}`,
      `Date: ${when}`,
      `Subject: ${original.subject}`,
      `To: ${original.to.map(formatAddress).join(", ")}`,
      ...(original.cc.length > 0 ? [`Cc: ${original.cc.map(formatAddress).join(", ")}`] : []),
    ];
    return {
      ...empty,
      subject: prefixed(original.subject, "Fwd"),
      html: `<div><br></div>${signatureBlock(signature, "html")}<div><br></div><div>${lines.map(escapeHtml).join("<br>")}</div><div><br></div>${quotedHtml}`,
      text: `${signatureBlock(signature, "text")}\n\n${lines.join("\n")}\n\n${original.text}`,
      references,
    };
  }

  // Answering your own sent message means writing to the same people again, not to yourself.
  const fromMe = sender ? same(sender.address, me) : false;
  const replyTarget = fromMe ? original.to : original.replyTo.length > 0 ? original.replyTo : original.from;
  const others = kind === "replyAll" ? [...(fromMe ? [] : original.to), ...original.cc].filter((a) => !same(a.address, me) && !replyTarget.some((t) => same(t.address, a.address))) : [];
  const unique = others.filter((a, i) => others.findIndex((b) => same(a.address, b.address)) === i);

  return {
    ...empty,
    to: replyTarget.map(formatAddress).join(", "),
    cc: unique.map(formatAddress).join(", "),
    subject: prefixed(original.subject, "Re"),
    html: `<div><br></div>${signatureBlock(signature, "html")}<div><br></div><div>On ${escapeHtml(when)}, ${escapeHtml(who)} wrote:</div><blockquote style="margin:0 0 0 0.8ex;border-left:1px solid #cccccc;padding-left:1ex">${quotedHtml}</blockquote>`,
    text: `${signatureBlock(signature, "text")}\n\nOn ${when}, ${who} wrote:\n${quotedText}`,
    inReplyTo: original.messageId,
    references,
  };
}

export interface ThreadRow {
  id: string;
  /** Newest first. */
  messages: MessageSummary[];
  latest: MessageSummary;
  unread: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  pinned: boolean;
  hasNote: boolean;
  /** Some message in the conversation carries a calendar invitation. */
  invitation: boolean;
  /** Label ids on any message in the conversation. */
  labels: string[];
}

/** Groups one page of messages into conversations, keeping the order of the newest message of each. */
export function groupThreads(items: MessageSummary[]): ThreadRow[] {
  const rows = new Map<string, ThreadRow>();
  for (const item of items) {
    const id = item.threadId || `${item.folder}:${item.uid}`;
    const row = rows.get(id);
    if (row) {
      row.messages.push(item);
      row.unread ||= !item.flags.seen;
      row.flagged ||= item.flags.flagged;
      row.hasAttachments ||= item.hasAttachments;
      row.pinned ||= item.pinned === true;
      row.hasNote ||= item.hasNote === true;
      row.invitation ||= item.isInvitation === true;
      for (const l of item.labels ?? []) if (!row.labels.includes(l)) row.labels.push(l);
    } else {
      rows.set(id, {
        id,
        messages: [item],
        latest: item,
        unread: !item.flags.seen,
        flagged: item.flags.flagged,
        hasAttachments: item.hasAttachments,
        pinned: item.pinned === true,
        hasNote: item.hasNote === true,
        invitation: item.isInvitation === true,
        labels: [...(item.labels ?? [])],
      });
    }
  }
  return [...rows.values()];
}

/** The date in a list row: short and relative, or always the full date and time. */
export function listDate(iso: string, mode: "relative" | "absolute", now = new Date()): string {
  if (mode === "relative") return shortDate(iso, now);
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric", hour: "2-digit", minute: "2-digit" });
}
