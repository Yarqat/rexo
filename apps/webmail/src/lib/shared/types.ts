/** Shapes that cross the wire between the browser and `/mailapi/*`. */

export interface Address {
  name: string;
  address: string;
}

export type FolderRole = "inbox" | "drafts" | "sent" | "archive" | "junk" | "trash" | null;

export interface Folder {
  path: string;
  name: string;
  delimiter: string;
  parentPath: string;
  role: FolderRole;
  /** False for containers that hold folders but no messages. */
  selectable: boolean;
  total: number;
  unread: number;
  /**
   * Set for folders of another mailbox this person can open (a shared
   * mailbox or a colleague's): that mailbox's address. Null for their own.
   */
  owner: string | null;
  /** For those folders: the container holding that mailbox's folders, e.g. "Shared/support@example.org". */
  ownerRoot: string | null;
}

export interface MessageFlags {
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  forwarded: boolean;
  draft: boolean;
}

export interface MessageSummary {
  folder: string;
  uid: number;
  messageId: string;
  /** Stable id of the conversation this message belongs to, within one response. */
  threadId: string;
  subject: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  date: string;
  size: number;
  flags: MessageFlags;
  preview: string;
  hasAttachments: boolean;
  labels?: string[];          // label ids (see §3)
  isNewsletter?: boolean;     // has a List-Unsubscribe or List-Id header
  snoozedUntil?: string;      // ISO, only in the Snoozed folder
  pinned?: boolean;
  hasNote?: boolean;
  /** Webmail's own keywords on the message: `$Rexo…` marks (e.g. `$RexoSnoozed`) and `$rexo_<id>` labels. Never `\` system flags. */
  keywords?: string[];
  /** Carries a calendar invitation: a text/calendar part or an .ics attachment. */
  isInvitation?: boolean;
}

export type LabelColor = "blue" | "violet" | "mint" | "sun" | "sky" | "pink" | "orange" | "slate";

/** A mailbox label (`GET /mailapi/labels`); on messages it is the IMAP keyword `$rexo_<id>`. */
export interface Label {
  id: string;
  name: string;
  color: LabelColor;
}

export interface MessageList {
  folder: string;
  items: MessageSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AttachmentInfo {
  part: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface MessageDetail extends MessageSummary {
  bcc: Address[];
  replyTo: Address[];
  inReplyTo: string;
  references: string[];
  /** Sanitised HTML document body, or null when the message is plain text only. */
  html: string | null;
  text: string;
  attachments: AttachmentInfo[];
  /** True when the HTML refers to images on other servers. */
  hasRemoteImages: boolean;
  /** True when those images are included (through the proxy) in `html`. */
  remoteImagesLoaded: boolean;
  unsubscribe?: { method: "one-click" | "mailto" | "link" };
  auth?: { dkim: "pass" | "fail" | "none"; spf: "pass" | "fail" | "softfail" | "none"; dmarc: "pass" | "fail" | "none"; domain?: string };
  senderWarning?: "name-looks-like-other-address" | "lookalike-domain" | "auth-failed" | "first-time-sender";
  remoteImages?: { count: number; trackers: number; loaded: boolean };
}

export interface SearchQuery {
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  body?: string;
  since?: string;
  before?: string;
  unread?: boolean;
  flagged?: boolean;
}

export type Theme = "system" | "light" | "dark";
export type Density = "comfortable" | "compact";

/** Seconds a sent message is held so it can still be cancelled; 0 sends at once. */
export type UndoSendDelay = 0 | 5 | 10 | 20 | 30;
export const UNDO_SEND_DELAYS: readonly UndoSendDelay[] = [0, 5, 10, 20, 30];
export const DEFAULT_UNDO_SEND_DELAY: UndoSendDelay = 10;

export interface Settings {
  displayName: string;
  signature: string;
  theme: Theme;
  density: Density;
  /** Absent in settings saved before undo send existed; read as the default. */
  undoSendSeconds?: UndoSendDelay;
  trustedImageSenders?: string[];
  // --- tracking ---
  /** Whether "Track" starts ticked in compose. Absent means both off. */
  trackingDefault?: { opens: boolean; clicks: boolean };
}

export interface ServerInfo {
  host: string;
  imapPort: number;
  smtpPort: number;
  smtpStartTlsPort: number;
}

export interface SessionInfo {
  address: string;
  csrf: string;
  settings: Settings;
  mailApp: ServerInfo;
  maxAttachmentBytes: number;
  // --- tracking ---
  /** What the server owner allows; compose hides what is false. */
  trackingAllowed: { opens: boolean; clicks: boolean };
}

/** The signed-in mailbox's storage use, from IMAP QUOTA. Absent when the server sets no limit. */
export interface StorageQuota {
  usedBytes: number;
  limitBytes: number;
}

export interface UploadInfo {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface ComposePayload {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  /** "html" sends a rich message with a plain-text alternative. */
  format: "html" | "text";
  html: string;
  text: string;
  uploads: string[];
  /** The address to send from. Checked on the server against what the mailbox may use; empty means its own. */
  from?: string;
  inReplyTo?: string;
  references?: string[];
  /** The draft this message replaces, removed after a save or send. */
  draft?: { folder: string; uid: number } | null;
  /** The message being answered or forwarded, so it can be marked. */
  source?: { folder: string; uid: number; kind: "reply" | "forward" } | null;
  // --- delivery ---
  /** Ask for a read receipt. */
  readReceipt?: boolean;
  /** Add the opt-in "opened" signal (formatted messages only). Same as `trackOpens`. */
  readSignal?: boolean;
  // --- send later and follow-ups (read by `POST /mailapi/send`, not stored in drafts) ---
  /** ISO time, 1 minute to 1 year ahead: hold the message in the outbox until then. */
  sendAt?: string;
  /** Remind the sender when nobody replies within this many days. */
  remindIfNoReplyDays?: 1 | 2 | 3 | 5 | 7 | 14;
  // --- tracking ---
  /** Track opens with the invisible image (formatted messages only). */
  trackOpens?: boolean;
  /** Track link clicks by rewriting the links of the copy that is sent (formatted messages only). */
  trackClicks?: boolean;
}

export interface DraftState {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  format: "html" | "text";
  html: string;
  text: string;
  uploads: UploadInfo[];
  inReplyTo: string;
  references: string[];
  /** The From address chosen when the draft was saved; empty for the mailbox's own. */
  from?: string;
  /** Pictures shown in `html`, so their size counts towards the attachment limit. */
  inlineImages?: UploadInfo[];
}

export type MessageAction =
  | "read"
  | "unread"
  | "flag"
  | "unflag"
  | "archive"
  | "delete"
  | "junk"
  | "notjunk"
  | "move"
  | "copy"
  | "label"
  | "unlabel"
  | "pin"
  | "unpin";

/* ------------------------------ Undo send ------------------------------- */

export type OutboxState = "scheduled" | "sending" | "sent" | "failed" | "cancelled";

/** A sent message during its undo window, and what became of it. */
export interface OutboxItem {
  id: string;
  state: OutboxState;
  /** Milliseconds since 1970 (UTC). */
  sendAt: number;
  subject: string;
  to: string;
  /** Why it was not sent, when it failed. */
  message?: string;
  savedToSent?: boolean;
}

/** A held message handed back for editing. */
export interface RestoredCompose {
  payload: ComposePayload;
  uploads: UploadInfo[];
  inlineImages: UploadInfo[];
}

/* ------------------------- Undo for message actions ---------------------- */

export interface ActionResult {
  affected: number;
  destination?: string;
  /** Present when the action can be reversed; send it to `/mailapi/undo`. */
  undoId?: string;
}

/* ---------------------------- Search all mail --------------------------- */

export interface AllMailList extends MessageList {
  /** Some folders had more matches than are looked at; the newest ones are shown. */
  truncated: boolean;
  /** Folders that could not be searched, for example because they were just deleted. */
  skipped: string[];
}

/* -------------------------- Contact suggestions ------------------------- */

export interface ContactSuggestion {
  name: string;
  email: string;
  /** Higher is more likely; only comparable within one response. */
  score?: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}
