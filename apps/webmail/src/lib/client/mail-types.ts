/**
 * Shapes the mailbox screen reads from the newer `/mailapi` routes (labels,
 * snooze, saved replies, scheduled sending), as the shared contract describes
 * them. Kept on the client side so the server's own types stay its own.
 */
import type { Address, LabelColor, MessageSummary } from "@/lib/shared/types";

export interface Label {
  id: string;
  name: string;
  color: LabelColor;
}

export const LABEL_COLORS: readonly LabelColor[] = ["blue", "violet", "mint", "sun", "sky", "pink", "orange", "slate"];

/** Plain names for the colour picker; "blue" is the brand colour. */
export const LABEL_COLOR_NAMES: Record<LabelColor, string> = {
  blue: "Blue",
  violet: "Violet",
  mint: "Mint",
  sun: "Yellow",
  sky: "Sky",
  pink: "Pink",
  orange: "Orange",
  slate: "Grey",
};

export interface SavedReply {
  id: string;
  name: string;
  subject?: string;
  html: string;
  updatedAt: string;
}

export interface SnoozedItem {
  uid: number;
  until: string;
  subject: string;
  from: Address;
  date: string;
}

/** A message waiting to be sent at a chosen time. */
export interface ScheduledItem {
  id: string;
  /** Milliseconds since 1970. */
  sendAt: number;
  subject: string;
  to: string[];
}

/** Filter chips above the list, sent to the server as `filter=`. */
export type ListFilter = "unread" | "flagged" | "attachments" | "newsletters" | "needs-reply" | "pinned" | "waiting" | "tracked" | `labels:${string}`;

const SIMPLE_FILTERS = new Set(["unread", "flagged", "attachments", "newsletters", "needs-reply", "pinned", "waiting", "tracked"]);

export function isListFilter(value: string | null): value is ListFilter {
  if (!value) return false;
  if (SIMPLE_FILTERS.has(value)) return true;
  return /^labels:[a-z0-9]{8}$/.test(value);
}

/** The IMAP keyword the snooze worker sets on mail it returns to the Inbox. */
export const BACK_FROM_SNOOZE_KEYWORD = "$RexoSnoozed";

/**
 * True for mail that came back from snooze. The shared contract has no
 * summary field for this yet, so the keyword is read when a server sends one.
 */
export function isBackFromSnooze(message: MessageSummary): boolean {
  const keywords = (message as MessageSummary & { keywords?: unknown }).keywords;
  return Array.isArray(keywords) && keywords.includes(BACK_FROM_SNOOZE_KEYWORD);
}

/** The folder snoozed mail waits in: created by the server on first use, top level, no special use. */
export function isSnoozedFolder(folder: { name: string; path: string; owner: string | null; parentPath: string; role: unknown }): boolean {
  return folder.owner === null && folder.role === null && folder.parentPath === "" && folder.path.toLowerCase() === "snoozed";
}

/** Reads a scheduled item from either the contract's shape or the outbox's own. */
export function toScheduled(value: unknown): ScheduledItem | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string") return null;
  const sendAt = typeof v.sendAt === "number" ? v.sendAt : typeof v.sendAt === "string" ? Date.parse(v.sendAt) : NaN;
  if (!Number.isFinite(sendAt)) return null;
  if (typeof v.state === "string" && v.state !== "scheduled") return null;
  const to = Array.isArray(v.to) ? v.to.filter((x): x is string => typeof x === "string") : typeof v.to === "string" && v.to ? v.to.split(/,\s*/) : [];
  return { id: v.id, sendAt, subject: typeof v.subject === "string" ? v.subject : "", to };
}

/**
 * Held messages further out than this are "scheduled", not an undo-send
 * countdown. Undo send waits at most 30 seconds.
 */
export const SCHEDULED_AFTER_MS = 60_000;

/* ------------------------- Follow-ups ("Waiting") ------------------------- */

export type FollowupStatus = "waiting" | "due" | "replied";
export const REMIND_DAYS = [1, 2, 3, 5, 7, 14] as const;
export type RemindDays = (typeof REMIND_DAYS)[number];

export interface Followup {
  id: string;
  messageId: string;
  subject: string;
  to: string[];
  sentAt: string;
  dueAt: string;
  status: FollowupStatus;
}

/* ------------------------------ Search terms ------------------------------ */

export interface SearchTerm {
  /** "from", "to", "cc", "subject", "has", "is", "label", "before", "after", "larger", "phrase" or "text". */
  field: string;
  value: string;
  negated: boolean;
}

/* ------------------------- Attachments and storage ------------------------ */

export type AttachmentKind = "image" | "pdf" | "document" | "archive" | "other";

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

export interface StorageReport {
  messages: Array<{ folder: string; uid: number; subject: string; from: Address; date: string; size: number }>;
  senders: Array<{ address: string; name: string; count: number; bytes: number }>;
}

/* ---------------------------- Mute and block ----------------------------- */

export interface MuteEntry {
  id: string;
  subject?: string;
  messageId?: string;
}

export interface BlockEntry {
  id: string;
  address: string;
}

/* ------------------------------ Status filters ---------------------------- */

export type StatusFilter = "needs-reply" | "pinned" | "waiting";

/* -------------------------------- Accounts -------------------------------- */

export const MAX_ACCOUNTS = 20;

export interface AccountEntry {
  address: string;
  displayName: string;
  color?: LabelColor;
  /** Unread mail in the Inbox; null while not known yet. */
  unread: number | null;
}

export interface AccountsInfo {
  active: string;
  items: AccountEntry[];
}

export type RingStyle = "solid" | "double" | "dashed";

export interface AccountLook {
  color: LabelColor;
  ring: RingStyle;
}

const LOOKS: AccountLook[] = (["solid", "double", "dashed"] as const).flatMap((ring) => LABEL_COLORS.map((color) => ({ color, ring })));

function hashOf(text: string): number {
  let hash = 2166136261;
  for (const ch of text.toLowerCase()) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  return hash;
}

/**
 * A colour and ring style for each signed-in mailbox: eight colours, then
 * the same eight with a double ring, then dashed. Each address hashes to its
 * own look, so it stays the same from visit to visit; when two would share
 * one, the later takes the next free look, so up to 24 always differ.
 */
export function accountLooks(addresses: string[]): Map<string, AccountLook> {
  const taken = new Set<number>();
  const out = new Map<string, AccountLook>();
  for (const address of addresses) {
    let slot = hashOf(address) % LOOKS.length;
    for (let i = 0; i < LOOKS.length && taken.has(slot); i += 1) slot = (slot + 1) % LOOKS.length;
    taken.add(slot);
    out.set(address, LOOKS[slot]!);
  }
  return out;
}

/* -------------------------------- Tracking -------------------------------- */

export type { TrackingClient, TrackingDetail, TrackingSummary } from "@/lib/shared/tracking";
import type { TrackingSummary } from "@/lib/shared/tracking";

/** "Opened 3× · 2 clicks", or null when nothing happened yet. */
export function trackingBadge(t: Pick<TrackingSummary, "opens" | "clicks"> | undefined): string | null {
  if (!t || (t.opens === 0 && t.clicks === 0)) return null;
  const parts: string[] = [];
  if (t.opens > 0) parts.push(`Opened ${t.opens}×`);
  if (t.clicks > 0) parts.push(t.clicks === 1 ? "1 click" : `${t.clicks} clicks`);
  return parts.join(" · ");
}
