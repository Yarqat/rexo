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

export interface Settings {
  displayName: string;
  signature: string;
  theme: Theme;
  density: Density;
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
  /** Add the opt-in "opened" signal (formatted messages only). */
  readSignal?: boolean;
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
  | "copy";

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}
