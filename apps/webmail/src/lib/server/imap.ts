import { ImapFlow } from "imapflow";
import type { FetchMessageObject, FetchQueryObject, ListResponse, MessageAddressObject, QuotaResponse, SearchObject } from "imapflow";
import type {
  Address,
  AttachmentInfo,
  Folder,
  FolderRole,
  MessageAction,
  MessageFlags,
  MessageList,
  MessageSummary,
  SearchQuery,
  StorageQuota,
} from "@/lib/shared/types";
import { parseSharedPath } from "@/lib/shared/sharing";
import { findByContentId } from "@/lib/shared/inline-images";
import { imapEndpoint, imapIdleMs, imapPoolSize } from "./env";
import { HttpError } from "./errors";
import { decodeBodyFragment, hasInvitation, makePreview, readHeader, readHeaders, summariseStructure, type StructureSummary } from "./mime";
import { KeyedPool } from "./pool";
import { allOf, compileTerms, parseSearch, PINNED_KEYWORD, type CompileContext } from "./search-syntax";
import { assignThreads, normaliseMessageId, parseMessageIds } from "./threading";
import { FLAG_CHANGES, isFlagAction, undoForCopy, undoForFlagChange, undoForFlags, undoForMove, type LabelKeyword, type UndoFlag, type UndoPlan } from "./undo/plan";

/* ------------------------------ Connections ------------------------------ */

interface Credentials {
  address: string;
  password: string;
}

function newClient(creds: Credentials): ImapFlow {
  const endpoint = imapEndpoint();
  const client = new ImapFlow({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.implicitTls,
    // Never fall back to an unencrypted login if the server stops offering STARTTLS.
    doSTARTTLS: endpoint.implicitTls ? undefined : true,
    auth: { user: creds.address, pass: creds.password },
    servername: endpoint.tlsServername,
    tls: { rejectUnauthorized: !endpoint.allowSelfSigned, servername: endpoint.tlsServername, minVersion: "TLSv1.2" },
    // The library's log includes the commands it sends. Passwords must never reach a log.
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 5 * 60_000,
    clientInfo: { name: "Rexo webmail" },
  });
  // Without a listener a dropped connection would crash the whole process.
  client.on("error", () => {});
  return client;
}

/** True when the mail server said the address and password are wrong (not merely that it cannot check right now). */
export function isAuthFailure(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { authenticationFailed?: boolean; serverResponseCode?: string };
  // Dovecot answers [UNAVAILABLE] when its own database is down. That is an outage,
  // and must not sign people out or count against them as a wrong password.
  return e.authenticationFailed === true && e.serverResponseCode !== "UNAVAILABLE";
}

/** Signs in to the mail server once to find out whether the password is right. */
export async function verifyCredentials(address: string, password: string): Promise<boolean> {
  const client = newClient({ address, password });
  try {
    await client.connect();
  } catch (err) {
    client.close();
    if (isAuthFailure(err)) return false;
    throw err;
  }
  await client.logout().catch(() => client.close());
  return true;
}

interface PoolHolder {
  __rexoWebmailImap?: { pool: KeyedPool<ImapFlow>; creds: Map<string, Credentials> };
}
const holder = globalThis as typeof globalThis & PoolHolder;

function state() {
  if (!holder.__rexoWebmailImap) {
    const creds = new Map<string, Credentials>();
    const pool = new KeyedPool<ImapFlow>({
      create: async (key) => {
        const c = creds.get(key);
        if (!c) throw new Error("No credentials for this session.");
        const client = newClient(c);
        try {
          await client.connect();
        } catch (err) {
          client.close();
          throw err;
        }
        return client;
      },
      destroy: async (client) => {
        await client.logout().catch(() => client.close());
      },
      isAlive: (client) => client.usable,
      maxPerKey: imapPoolSize(),
      idleMs: imapIdleMs(),
    });
    holder.__rexoWebmailImap = { pool, creds };
  }
  return holder.__rexoWebmailImap;
}

/** Runs `fn` on one of the session's IMAP connections. */
export async function withImap<R>(session: { id: string; address: string; password: string }, fn: (client: ImapFlow) => Promise<R>): Promise<R> {
  const { pool, creds } = state();
  creds.set(session.id, { address: session.address, password: session.password });
  return pool.use(session.id, fn);
}

export async function closeImapSession(sessionId: string): Promise<void> {
  const { pool, creds } = state();
  creds.delete(sessionId);
  await pool.drain(sessionId);
}

export async function locked<R>(client: ImapFlow, folder: string, fn: () => Promise<R>): Promise<R> {
  let lock;
  try {
    lock = await client.getMailboxLock(folder);
  } catch (err) {
    if ((err as { responseStatus?: string }).responseStatus === "NO") {
      throw new HttpError(404, "folder_not_found", "That folder no longer exists. Pick another folder.");
    }
    throw err;
  }
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

/* -------------------------------- Folders -------------------------------- */

const ROLES: Record<string, FolderRole> = {
  "\\Inbox": "inbox",
  "\\Drafts": "drafts",
  "\\Sent": "sent",
  "\\Archive": "archive",
  "\\Junk": "junk",
  "\\Trash": "trash",
};
const ROLE_ORDER: FolderRole[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

const ROLE_NAMES: Record<string, FolderRole> = {
  INBOX: "inbox",
  DRAFTS: "drafts",
  SENT: "sent",
  ARCHIVE: "archive",
  JUNK: "junk",
  TRASH: "trash",
};

/**
 * The "other users" namespace prefixes the server announced (Rexo's Dovecot
 * puts shared and delegated mailboxes under "Shared/<address>/").
 */
export function sharedPrefixes(client: Pick<ImapFlow, "namespaces">): string[] {
  const other = client.namespaces?.other;
  return Array.isArray(other) ? other.map((n) => n.prefix).filter((p): p is string => typeof p === "string" && p.length > 0) : [];
}

/**
 * Turns one LIST entry into a folder. Folders of another mailbox keep the role
 * their name or flag gives them inside that mailbox (for the icon and for
 * actions taken there), and carry the mailbox's address in `owner`, so they
 * are never mistaken for the person's own Sent, Trash or Drafts.
 */
export function toFolder(entry: ListResponse, prefixes: string[] = []): Folder {
  const delimiter = entry.delimiter || "/";
  const shared = parseSharedPath(entry.path, prefixes, delimiter);
  let role: FolderRole;
  if (shared) {
    const top = shared.rest && !shared.rest.includes(delimiter) ? shared.rest.toUpperCase() : "";
    role = top === "INBOX" ? "inbox" : (ROLES[entry.specialUse ?? ""] ?? (top ? (ROLE_NAMES[top] ?? null) : null));
  } else {
    role = entry.path.toUpperCase() === "INBOX" ? "inbox" : (ROLES[entry.specialUse ?? ""] ?? null);
  }
  return {
    path: entry.path,
    name: role === "inbox" ? "Inbox" : entry.name,
    delimiter: entry.delimiter,
    parentPath: entry.parentPath ?? "",
    role,
    selectable: !entry.flags.has("\\Noselect") && !entry.flags.has("\\NonExistent"),
    total: entry.status?.messages ?? 0,
    unread: entry.status?.unseen ?? 0,
    owner: shared ? shared.owner || null : null,
    ownerRoot: shared ? shared.ownerRoot : null,
  };
}

/** Every folder the person can see: their own and other mailboxes' they have been given. */
async function allFolders(client: ImapFlow, options?: Parameters<ImapFlow["list"]>[0]): Promise<Folder[]> {
  const prefixes = sharedPrefixes(client);
  return (await client.list(options)).map((entry) => toFolder(entry, prefixes));
}

export async function listFolders(client: ImapFlow): Promise<Folder[]> {
  const folders = await allFolders(client, { statusQuery: { messages: true, unseen: true } });
  const rank = (f: Folder) => (f.role ? ROLE_ORDER.indexOf(f.role) : ROLE_ORDER.length);
  return folders.sort(
    (a, b) =>
      Number(a.owner !== null) - Number(b.owner !== null) ||
      (a.owner ?? "").localeCompare(b.owner ?? "") ||
      rank(a) - rank(b) ||
      a.path.localeCompare(b.path, undefined, { sensitivity: "base" }),
  );
}

/** Finds the person's own folder with a role, creating it under its usual name if the mailbox has none. */
export async function folderForRole(client: ImapFlow, role: Exclude<FolderRole, null>): Promise<string> {
  const found = (await allFolders(client)).find((f) => f.role === role && f.selectable && f.owner === null);
  if (found) return found.path;
  const name = { inbox: "INBOX", drafts: "Drafts", sent: "Sent", archive: "Archive", junk: "Junk", trash: "Trash" }[role];
  await client.mailboxCreate(name);
  return name;
}

/**
 * The folder with a role in the same mailbox as `folder`: the person's own,
 * or the other mailbox's when `folder` belongs to one. Null when that mailbox
 * has no such folder; webmail never creates folders in someone else's
 * mailbox on its own.
 */
async function siblingForRole(client: ImapFlow, folders: Folder[], folder: string, role: Exclude<FolderRole, null>): Promise<string | null> {
  const here = folders.find((f) => f.path === folder);
  if (!here?.owner) return folderForRole(client, role);
  return folders.find((f) => f.owner === here.owner && f.role === role && f.selectable)?.path ?? null;
}

function checkFolderName(name: string, delimiter: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 80 || /[\u0000-\u001f\u007f]/.test(clean)) {
    throw new HttpError(400, "invalid_name", "Give the folder a name of up to 80 characters.", { name: "Enter a folder name." });
  }
  if (delimiter && clean.includes(delimiter)) {
    throw new HttpError(400, "invalid_name", `A folder name cannot contain "${delimiter}".`, { name: `Remove "${delimiter}" from the name.` });
  }
  if (/[%*]/.test(clean)) {
    throw new HttpError(400, "invalid_name", "A folder name cannot contain % or *.", { name: "Remove % and * from the name." });
  }
  return clean;
}

async function findFolder(client: ImapFlow, path: string): Promise<Folder> {
  const folder = (await allFolders(client)).find((f) => f.path === path);
  if (!folder) throw new HttpError(404, "folder_not_found", "That folder no longer exists.");
  return folder;
}

export async function createFolder(client: ImapFlow, name: string, parentPath: string): Promise<string> {
  const entries = await client.list();
  const parent = parentPath ? entries.find((e) => e.path === parentPath) : undefined;
  if (parentPath && !parent) throw new HttpError(404, "folder_not_found", "The folder to create this in no longer exists.");
  const delimiter = parent?.delimiter ?? entries[0]?.delimiter ?? "/";
  const clean = checkFolderName(name, delimiter);
  const path = parent ? `${parent.path}${delimiter}${clean}` : clean;
  if (entries.some((e) => e.path.toLowerCase() === path.toLowerCase())) {
    throw new HttpError(409, "folder_exists", "A folder with that name already exists.", { name: "Choose a different name." });
  }
  const created = await client.mailboxCreate(path);
  await client.mailboxSubscribe(created.path).catch(() => false);
  return created.path;
}

export async function renameFolder(client: ImapFlow, path: string, name: string): Promise<string> {
  const folder = await findFolder(client, path);
  if (folder.role) throw new HttpError(400, "protected_folder", `${folder.name} is a built-in folder and cannot be renamed.`);
  const clean = checkFolderName(name, folder.delimiter);
  const newPath = folder.parentPath ? `${folder.parentPath}${folder.delimiter}${clean}` : clean;
  if (newPath === path) return path;
  const renamed = await client.mailboxRename(path, newPath);
  await client.mailboxSubscribe(renamed.newPath).catch(() => false);
  return renamed.newPath;
}

export async function deleteFolder(client: ImapFlow, path: string): Promise<void> {
  const folder = await findFolder(client, path);
  if (folder.role) throw new HttpError(400, "protected_folder", `${folder.name} is a built-in folder and cannot be deleted.`);
  const all = await allFolders(client);
  if (all.some((f) => f.parentPath === path)) {
    throw new HttpError(400, "folder_not_empty", "This folder contains other folders. Delete or move those first.");
  }
  await client.mailboxDelete(path);
}

/** Permanently removes every message. Only allowed for Trash and Junk. */
export async function emptyFolder(client: ImapFlow, path: string): Promise<number> {
  const folder = await findFolder(client, path);
  if (folder.role !== "trash" && folder.role !== "junk") {
    throw new HttpError(400, "not_allowed", "Only Trash and Junk can be emptied.");
  }
  return locked(client, path, async () => {
    const count = client.mailbox ? client.mailbox.exists : 0;
    if (count > 0) await client.messageDelete("1:*");
    return count;
  });
}

/* --------------------------------- Quota --------------------------------- */

/**
 * The storage figures worth showing, or null when there are none: the server
 * has no QUOTA extension, reports no STORAGE resource, or sets no limit
 * (Dovecot leaves the limit out, or sends 0, for an unlimited mailbox).
 */
export function storageFromQuota(quota: QuotaResponse | false | null | undefined): StorageQuota | null {
  const storage = quota ? quota.storage : undefined;
  if (!storage || typeof storage.limit !== "number" || typeof storage.usage !== "number") return null;
  if (!Number.isFinite(storage.limit) || storage.limit <= 0 || !Number.isFinite(storage.usage) || storage.usage < 0) return null;
  return { usedBytes: storage.usage, limitBytes: storage.limit };
}

/** GETQUOTAROOT INBOX (and GETQUOTA if needed). A failure means "nothing to show", never an error page. */
export async function storageQuota(client: ImapFlow): Promise<StorageQuota | null> {
  try {
    return storageFromQuota(await client.getQuota("INBOX"));
  } catch {
    return null;
  }
}

/* -------------------------------- Messages ------------------------------- */

export const SUMMARY_QUERY: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  internalDate: true,
  size: true,
  bodyStructure: true,
  headers: ["references", "list-id", "list-unsubscribe", "list-unsubscribe-post"],
};
const PREVIEW_BYTES = 3000;

function toAddresses(list: MessageAddressObject[] | undefined): Address[] {
  return (list ?? []).filter((a) => a.address).map((a) => ({ name: (a.name ?? "").trim(), address: a.address! }));
}

function toFlags(flags: Set<string> | undefined): MessageFlags {
  const has = (f: string) => flags?.has(f) ?? false;
  return { seen: has("\\Seen"), flagged: has("\\Flagged"), answered: has("\\Answered"), forwarded: has("$Forwarded"), draft: has("\\Draft") };
}

function toIso(value: Date | string | undefined): string {
  const d = value instanceof Date ? value : value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : "";
}

export interface FetchedSummary {
  summary: MessageSummary;
  structure: StructureSummary;
  inReplyTo: string;
  references: string[];
  bcc: Address[];
  replyTo: Address[];
  /** Raw List-Unsubscribe and List-Unsubscribe-Post headers (RFC 2369, RFC 8058). Unchecked. */
  listUnsubscribe: string;
  listUnsubscribePost: string;
}

/** The keyword that carries a label on a message. */
export function labelKeyword(id: string): LabelKeyword {
  return `$rexo_${id}`;
}

/** Label ids found among a message's keywords (IMAP keywords are case-insensitive). */
export function labelsFromFlags(flags: Iterable<string> | undefined): string[] {
  const ids = new Set<string>();
  for (const flag of flags ?? []) {
    const match = /^\$rexo_([a-z0-9]{8})$/i.exec(flag);
    if (match) ids.add(match[1]!.toLowerCase());
  }
  return [...ids].sort();
}

/** Set on a message that came back from snooze, so the list can say so. */
export const SNOOZED_KEYWORD = "$RexoSnoozed";

/**
 * Webmail's own keywords on a message, for the list: `$Rexo…` marks in their
 * usual spelling and `$rexo_<id>` labels in lower case (IMAP keywords are
 * case-insensitive). System flags (`\Seen`, ...) and other apps' keywords are left out.
 */
export function rexoKeywords(flags: Iterable<string> | undefined): string[] {
  const canonical = new Map([SNOOZED_KEYWORD, PINNED_KEYWORD].map((k) => [k.toLowerCase(), k]));
  const out = new Set<string>();
  for (const flag of flags ?? []) {
    if (!flag.startsWith("$")) continue;
    const lower = flag.toLowerCase();
    if (/^\$rexo_[a-z0-9]{8}$/.test(lower)) out.add(lower);
    else if (lower.startsWith("$rexo")) out.add(canonical.get(lower) ?? flag);
  }
  return [...out].sort();
}

export function toFetched(folder: string, msg: FetchMessageObject): FetchedSummary {
  const env = msg.envelope ?? {};
  const structure = summariseStructure(msg.bodyStructure);
  const listUnsubscribe = readHeader(msg.headers, "list-unsubscribe");
  return {
    structure,
    inReplyTo: normaliseMessageId(env.inReplyTo),
    references: parseMessageIds(readHeader(msg.headers, "references")),
    bcc: toAddresses(env.bcc),
    replyTo: toAddresses(env.replyTo),
    listUnsubscribe,
    listUnsubscribePost: readHeader(msg.headers, "list-unsubscribe-post"),
    summary: {
      folder,
      uid: msg.uid,
      messageId: normaliseMessageId(env.messageId),
      threadId: "",
      subject: (env.subject ?? "").trim(),
      from: toAddresses(env.from),
      to: toAddresses(env.to),
      cc: toAddresses(env.cc),
      date: toIso(env.date) || toIso(msg.internalDate),
      size: msg.size ?? 0,
      flags: toFlags(msg.flags),
      preview: "",
      hasAttachments: structure.attachments.length > 0,
      labels: labelsFromFlags(msg.flags),
      pinned: [...(msg.flags ?? [])].some((f) => f.toLowerCase() === PINNED_KEYWORD.toLowerCase()),
      isNewsletter: listUnsubscribe !== "" || readHeader(msg.headers, "list-id") !== "",
      ...summaryExtras(msg),
    },
  };
}

/** `keywords` and `isInvitation`, only when there is something to say, to keep list responses small. */
function summaryExtras(msg: FetchMessageObject): Pick<MessageSummary, "keywords" | "isInvitation"> {
  const keywords = rexoKeywords(msg.flags);
  return { ...(keywords.length > 0 ? { keywords } : {}), ...(hasInvitation(msg.bodyStructure) ? { isInvitation: true } : {}) };
}

/** Fills in the one-line previews with as few round trips as possible. The mailbox must be locked. */
export async function addPreviews(client: ImapFlow, items: FetchedSummary[]): Promise<void> {
  // Most messages keep their text in part "1" or "1.1", so grouping by part number
  // turns fifty messages into two or three FETCH commands.
  const groups = new Map<string, FetchedSummary[]>();
  for (const item of items) {
    const ref = item.structure.text ?? item.structure.html;
    if (!ref) continue;
    const list = groups.get(ref.part) ?? [];
    list.push(item);
    groups.set(ref.part, list);
  }
  for (const [part, group] of groups) {
    const byUid = new Map(group.map((g) => [g.summary.uid, g]));
    const rows = await client.fetchAll([...byUid.keys()], { uid: true, bodyParts: [{ key: part, start: 0, maxLength: PREVIEW_BYTES }] }, { uid: true });
    for (const row of rows) {
      const item = byUid.get(row.uid);
      const raw = row.bodyParts?.get(part) ?? [...(row.bodyParts?.values() ?? [])][0];
      if (!item || !raw) continue;
      const isHtml = !item.structure.text;
      const ref = (item.structure.text ?? item.structure.html)!;
      // A part fetched through the BINARY extension arrives already decoded.
      const encoding = row.binaryParts?.has(part) ? "binary" : ref.encoding;
      item.summary.preview = makePreview(decodeBodyFragment(raw, encoding, ref.charset), isHtml);
    }
  }
}

export function applyThreads(items: FetchedSummary[]): void {
  const threads = assignThreads(
    items.map((i) => ({
      key: `${i.summary.folder}:${i.summary.uid}`,
      messageId: i.summary.messageId,
      inReplyTo: i.inReplyTo,
      references: i.references,
    })),
  );
  for (const i of items) i.summary.threadId = threads.get(`${i.summary.folder}:${i.summary.uid}`) ?? "";
}

function parseDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(d.getTime())) {
    throw new HttpError(400, "invalid_date", "Dates must look like 2026-12-31.", { [field]: "Enter a date as year-month-day." });
  }
  return d;
}

export function hasSearch(q: SearchQuery | undefined): boolean {
  return !!q && Object.values(q).some((v) => v !== undefined && v !== "" && v !== false);
}

/** What the search box needs to know about the mailbox (label names). */
export type SearchContext = CompileContext;

export interface CompiledQuery {
  search: SearchObject;
  /** `has:attachment` (or its negation): the results are checked against their structure afterwards. */
  attachments: "with" | "without" | null;
}

/**
 * Translates the search form into IMAP SEARCH keys. The search text goes
 * through the search syntax (from:, is:unread, "phrases", -word and so on);
 * everything becomes an imapflow search object, never raw IMAP text.
 */
export function compileQuery(q: SearchQuery, ctx: SearchContext = {}): CompiledQuery {
  const parts: SearchObject[] = [];
  const clean = (v: string | undefined) => (v ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, 200);
  let attachments: CompiledQuery["attachments"] = null;
  if (clean(q.text)) {
    // The search syntax keeps each term to 200 characters and 30 terms.
    const compiled = compileTerms(parseSearch((q.text ?? "").slice(0, 1000)), ctx);
    parts.push(compiled.search);
    attachments = compiled.attachments;
  }
  const s: SearchObject = {};
  if (clean(q.from)) s.from = clean(q.from);
  if (clean(q.to)) s.to = clean(q.to);
  if (clean(q.subject)) s.subject = clean(q.subject);
  if (clean(q.body)) s.body = clean(q.body);
  const since = parseDate(q.since, "since");
  if (since) s.since = since;
  const before = parseDate(q.before, "before");
  // IMAP BEFORE excludes the day itself; people expect "until the 5th" to include the 5th.
  if (before) s.before = new Date(before.getTime() + 24 * 60 * 60 * 1000);
  if (q.unread) s.seen = false;
  if (q.flagged) s.flagged = true;
  parts.push(s);
  return { search: allOf(parts), attachments };
}

export function buildSearch(q: SearchQuery, ctx: SearchContext = {}): SearchObject {
  return compileQuery(q, ctx).search;
}

/** The quick filters above the message list. */
export type MessageFilter =
  | { kind: "unread" | "flagged" | "attachments" | "newsletters" | "needs-reply" | "pinned" | "waiting" | "tracked" }
  | { kind: "label"; id: string };

const SIMPLE_FILTERS = ["unread", "flagged", "attachments", "newsletters", "needs-reply", "pinned", "waiting", "tracked"] as const;

/** Reads `unread | flagged | attachments | newsletters | needs-reply | pinned | waiting | tracked | labels:<id>`; null for none, throws for anything else. */
export function parseFilter(value: string | null): MessageFilter | null {
  if (value === null || value === "") return null;
  const simple = SIMPLE_FILTERS.find((f) => f === value);
  if (simple) return { kind: simple };
  const label = /^labels?:([a-z0-9]{8})$/.exec(value);
  if (label) return { kind: "label", id: label[1]! };
  throw new HttpError(400, "invalid_filter", "That filter is not known.");
}

export interface FilterContext {
  /** The signed-in mailbox, for "needs reply" (not from yourself). */
  self?: string;
  /** Message-IDs (without brackets) of sent messages with a follow-up reminder, for "waiting". */
  waitingIds?: string[];
  /** Message-IDs of sent messages with the "opened" signal, for "tracked". */
  trackedIds?: Iterable<string>;
  now?: number;
}

/** How far back "needs reply" looks. */
export const NEEDS_REPLY_DAYS = 14;
/** At most this many follow-ups are looked up for "waiting" (the per-mailbox limit). */
const MAX_WAITING_IDS = 200;
/** At most this many tracked messages are looked up for "tracked", to keep the SEARCH command a sensible size. */
export const MAX_TRACKED_IDS = 500;

/** Messages whose Message-ID is one of these (without brackets); null when there are none to look for. */
function byMessageIds(list: Iterable<string> | undefined, max: number): SearchObject | null {
  const ids = [...new Set(list ?? [])]
    .map((id) => id.trim().replace(/^<|>$/g, ""))
    .filter((id) => /^[^\s<>"\\]{1,250}$/.test(id))
    .slice(0, max);
  if (ids.length === 0) return null;
  return { or: ids.map((id) => ({ header: { "message-id": `<${id}>` } })) };
}

/**
 * IMAP SEARCH keys for a filter, or null when the filter cannot match
 * anything (no follow-ups for "waiting"). Attachments are narrowed here and
 * decided from the body structure afterwards.
 */
export function filterSearch(filter: MessageFilter, ctx: FilterContext = {}): SearchObject | null {
  switch (filter.kind) {
    case "unread":
      return { seen: false };
    case "flagged":
      return { flagged: true };
    case "pinned":
      return { keyword: PINNED_KEYWORD };
    case "newsletters":
      return { or: [{ header: { "list-unsubscribe": true } }, { header: { "list-id": true } }] };
    case "label":
      return { keyword: labelKeyword(filter.id) };
    case "needs-reply": {
      const since = new Date((ctx.now ?? Date.now()) - NEEDS_REPLY_DAYS * 24 * 60 * 60 * 1000);
      const notThese: SearchObject[] = [{ header: { "list-unsubscribe": true } }, { header: { "list-id": true } }];
      if (ctx.self) notThese.push({ from: ctx.self });
      return { answered: false, draft: false, since: new Date(since.toISOString().slice(0, 10)), not: { or: notThese } };
    }
    case "waiting":
      return byMessageIds(ctx.waitingIds, MAX_WAITING_IDS);
    case "tracked":
      return byMessageIds(ctx.trackedIds, MAX_TRACKED_IDS);
    case "attachments":
      // There is no SEARCH key for attachments. Nearly every message with one is multipart/mixed;
      // the few others are a lone file or a multipart/related with a part that is not a picture.
      return {
        or: [{ header: { "content-type": "multipart/mixed" } }, { header: { "content-type": "application/" } }, { header: { "content-type": "multipart/related" } }],
      };
  }
}

/** How many candidates of the attachment filter have their structure checked: the newest ones. */
export const ATTACHMENT_FILTER_SCAN = 1000;

/**
 * Keeps the UIDs (newest first) whose structure shows a real attachment, not
 * just pictures in the body, or with `without` the ones that have none. The
 * mailbox must be locked.
 */
export async function withAttachments(client: ImapFlow, uids: number[], mode: "with" | "without" = "with"): Promise<number[]> {
  const scan = uids.slice(0, ATTACHMENT_FILTER_SCAN);
  const keep = new Set<number>();
  for (let i = 0; i < scan.length; i += 200) {
    const rows = await client.fetchAll(scan.slice(i, i + 200), { uid: true, bodyStructure: true }, { uid: true });
    for (const row of rows) if ((summariseStructure(row.bodyStructure).attachments.length > 0) === (mode === "with")) keep.add(row.uid);
  }
  return scan.filter((uid) => keep.has(uid));
}

/** How many pinned messages head the first page of a folder. */
export const MAX_PINNED_FIRST = 20;

export interface ListOptions {
  search?: SearchContext;
  filter?: FilterContext;
}

export async function listMessages(
  client: ImapFlow,
  folder: string,
  page: number,
  pageSize: number,
  query?: SearchQuery,
  filter?: MessageFilter | null,
  options: ListOptions = {},
): Promise<MessageList> {
  return locked(client, folder, async () => {
    const exists = client.mailbox ? client.mailbox.exists : 0;
    let rows: FetchMessageObject[] = [];
    let total = exists;
    let pinnedRows: FetchMessageObject[] = [];

    if (hasSearch(query) || filter) {
      const compiled = hasSearch(query) ? compileQuery(query!, options.search) : { search: {}, attachments: null };
      const fromFilter = filter ? filterSearch(filter, options.filter) : {};
      let uids: number[] = [];
      if (fromFilter !== null) {
        const criteria = allOf([compiled.search, fromFilter]);
        const found = (await client.search(Object.keys(criteria).length > 0 ? criteria : { all: true }, { uid: true })) || [];
        uids = [...found].sort((a, b) => b - a);
        if (filter?.kind === "attachments") uids = await withAttachments(client, uids);
        if (compiled.attachments) uids = await withAttachments(client, uids, compiled.attachments);
      }
      total = uids.length;
      const slice = uids.slice((page - 1) * pageSize, page * pageSize);
      if (slice.length > 0) rows = await client.fetchAll(slice, SUMMARY_QUERY, { uid: true });
    } else {
      // Pinned messages head the first page and are left out of every page below, so each appears once.
      const pinned = exists > 0 ? ((await client.search({ keyword: PINNED_KEYWORD }, { uid: true })) || []).sort((a, b) => b - a).slice(0, MAX_PINNED_FIRST) : [];
      const pinnedSet = new Set(pinned);
      if (page === 1 && pinned.length > 0) pinnedRows = await client.fetchAll(pinned, SUMMARY_QUERY, { uid: true });
      // Sequence numbers run in arrival order, so the newest page is the highest numbers.
      const end = exists - (page - 1) * pageSize;
      const start = Math.max(1, end - pageSize + 1);
      if (end >= 1) rows = (await client.fetchAll(`${start}:${end}`, SUMMARY_QUERY)).filter((r) => !pinnedSet.has(r.uid));
    }

    const pinnedItems = pinnedRows.map((row) => toFetched(folder, row)).sort((a, b) => b.summary.uid - a.summary.uid);
    const items = [...pinnedItems, ...rows.map((row) => toFetched(folder, row)).sort((a, b) => b.summary.uid - a.summary.uid)];
    await addPreviews(client, items);
    applyThreads(items);
    return { folder, items: items.map((i) => i.summary), total, page, pageSize };
  });
}

/** Metadata for one message. The mailbox must be locked. */
async function fetchOne(client: ImapFlow, folder: string, uid: number): Promise<FetchedSummary> {
  const row = await client.fetchOne(String(uid), SUMMARY_QUERY, { uid: true });
  if (!row) throw new HttpError(404, "message_not_found", "That message is no longer in this folder. It may have been moved or deleted.");
  return toFetched(folder, row);
}

async function downloadBuffer(client: ImapFlow, uid: number, part: string, maxBytes: number): Promise<Buffer> {
  const { content } = await client.download(String(uid), part, { uid: true, maxBytes });
  if (!content) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  // The stream must be read to the end before the connection can run another command.
  for await (const chunk of content) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export interface RawMessage extends FetchedSummary {
  /** Unsanitised. Must go through the sanitiser before it leaves the server. */
  rawHtml: string | null;
  text: string;
  /** Every Authentication-Results header, top first. Anyone can write these; see trust.ts. */
  authResults?: string[];
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export async function getMessage(client: ImapFlow, folder: string, uid: number): Promise<RawMessage> {
  return locked(client, folder, async () => {
    const fetched = await fetchOne(client, folder, uid);
    const authRow = await client.fetchOne(String(uid), { uid: true, headers: ["authentication-results"] }, { uid: true });
    const authResults = authRow ? readHeaders(authRow.headers, "authentication-results") : [];
    const { text: textRef, html: htmlRef } = fetched.structure;
    const text = textRef ? (await downloadBuffer(client, uid, textRef.part, MAX_BODY_BYTES)).toString("utf8") : "";
    const rawHtml = htmlRef ? (await downloadBuffer(client, uid, htmlRef.part, MAX_BODY_BYTES)).toString("utf8") : null;
    fetched.summary.preview = makePreview(text || rawHtml || "", !text);
    return { ...fetched, rawHtml, text, authResults };
  });
}

/** Every message of a conversation, oldest first, from this folder and the usual other side of it. */
export async function getThread(client: ImapFlow, folder: string, uid: number): Promise<MessageSummary[]> {
  const origin = await locked(client, folder, () => fetchOne(client, folder, uid));
  const ids = [...new Set([origin.summary.messageId, origin.inReplyTo, ...origin.references].filter(Boolean))];
  if (ids.length === 0) return [{ ...origin.summary, threadId: "single" }];

  // A long chain is cut to its root and its most recent links; those are what later replies cite.
  const wanted = ids.length > 12 ? [ids[0]!, ...ids.slice(-11)] : ids;
  const search: SearchObject = {
    or: wanted.flatMap((id): SearchObject[] => [{ header: { "message-id": `<${id}>` } }, { header: { references: `<${id}>` } }, { header: { "in-reply-to": `<${id}>` } }]),
  };

  const folders = await allFolders(client);
  // In another mailbox the other side of a conversation is that mailbox's Sent or Inbox.
  const owner = folders.find((f) => f.path === folder)?.owner ?? null;
  const sent = folders.find((f) => f.role === "sent" && f.owner === owner)?.path;
  const inbox = folders.find((f) => f.role === "inbox" && f.owner === owner)?.path ?? (owner ? undefined : "INBOX");
  // Replies you wrote live in Sent; when reading Sent, the answers live in the inbox.
  const others = folder === sent ? (inbox ? [inbox] : []) : sent ? [sent] : [];
  const all: FetchedSummary[] = [];

  for (const path of [folder, ...others.filter((p) => p !== folder)]) {
    const found = await locked(client, path, async () => {
      const uids = (await client.search(search, { uid: true })) || [];
      if (uids.length === 0) return [];
      const rows = await client.fetchAll(uids.slice(-100), SUMMARY_QUERY, { uid: true });
      const items = rows.map((row) => toFetched(path, row));
      await addPreviews(client, items);
      return items;
    }).catch((err) => {
      // The conversation is still readable without the other folder.
      if (path === folder) throw err;
      return [] as FetchedSummary[];
    });
    all.push(...found);
  }

  if (!all.some((i) => i.summary.folder === folder && i.summary.uid === uid)) all.push(origin);
  // The same message can sit in two folders (a note to yourself): keep the copy in the folder being read.
  const unique = new Map<string, FetchedSummary>();
  for (const item of all) {
    const key = item.summary.messageId || `${item.summary.folder}:${item.summary.uid}`;
    if (!unique.has(key) || item.summary.folder === folder) unique.set(key, item);
  }
  const items = [...unique.values()];
  applyThreads(items);
  return items.map((i) => i.summary).sort((a, b) => a.date.localeCompare(b.date) || a.uid - b.uid);
}

export interface AttachmentContent {
  info: AttachmentInfo;
  body: Buffer;
}

const MAX_ATTACHMENT_DOWNLOAD = 100 * 1024 * 1024;

/** Downloads one part, but only if the message really has a part with that number. */
export async function getAttachment(client: ImapFlow, folder: string, uid: number, selector: { part?: string; contentId?: string }): Promise<AttachmentContent> {
  return locked(client, folder, async () => {
    const fetched = await fetchOne(client, folder, uid);
    const candidates: AttachmentInfo[] = [...fetched.structure.attachments, ...fetched.structure.inline];
    const info = selector.contentId ? findByContentId(fetched.structure.inline, selector.contentId) : candidates.find((a) => a.part === selector.part);
    if (!info) throw new HttpError(404, "attachment_not_found", "That attachment is not part of this message.");
    const body = await downloadBuffer(client, uid, info.part, MAX_ATTACHMENT_DOWNLOAD);
    return { info: { part: info.part, filename: info.filename, contentType: info.contentType, size: body.length }, body };
  });
}

/* --------------------------------- Actions -------------------------------- */

/** The list's actions, plus labelling for the label menu. */
export type ServerAction = MessageAction | "label" | "unlabel" | "pin" | "unpin";

export interface ActionRequest {
  folder: string;
  uids: number[];
  action: ServerAction;
  target?: string;
  /** For label and unlabel: the label's id, already checked to exist. */
  labelId?: string;
}

export interface ActionOutcome {
  affected: number;
  destination?: string;
  /** How to reverse the action, when it can be. */
  undo?: UndoPlan;
}

/** Message-IDs of messages about to move, for finding them again on a server without UIDPLUS. The mailbox must be locked. */
async function messageIdsOf(client: ImapFlow, uids: number[]): Promise<Map<number, string>> {
  const rows = await client.fetchAll(uids.slice(0, 100), { uid: true, envelope: true }, { uid: true });
  return new Map(rows.filter((r) => r.envelope?.messageId).map((r) => [r.uid, r.envelope!.messageId!]));
}

/** The messages (of these UIDs, still in the selected folder) that do not carry `keyword`. The mailbox must be locked. */
export async function missingKeyword(client: ImapFlow, uids: number[], keyword: string): Promise<number[]> {
  const rows = await client.fetchAll(uids, { uid: true, flags: true }, { uid: true });
  const wanted = keyword.toLowerCase();
  return rows.filter((r) => ![...(r.flags ?? [])].some((f) => f.toLowerCase() === wanted)).map((r) => r.uid);
}

/**
 * Checks that a keyword really stuck. Dovecot's Maildir keeps at most 26
 * keywords per folder and quietly drops a new one beyond that, answering OK,
 * so the flags are read back instead of trusting the answer.
 */
export async function assertKeywordStored(client: ImapFlow, uids: number[], keyword: string): Promise<void> {
  if ((await missingKeyword(client, uids, keyword)).length === 0) return;
  throw new HttpError(409, "label_not_stored", "This folder can't hold more labels. Remove a label you no longer use from messages in it.");
}

/**
 * Refuses a change in the selected folder when the server opened it read-only
 * (Dovecot does so when the ACL gives no right to change anything there).
 */
export function assertWritable(client: ImapFlow): void {
  if (client.mailbox && client.mailbox.readOnly) {
    throw new HttpError(403, "read_only", "You can only read this folder, so its messages cannot be changed.");
  }
}

export async function uidsByMessageId(client: ImapFlow, folder: string, ids: Map<number, string>): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  await locked(client, folder, async () => {
    for (const [oldUid, id] of ids) {
      const found = (await client.search({ header: { "message-id": id } }, { uid: true })) || [];
      if (found.length > 0) map.set(oldUid, Math.max(...found));
    }
  }).catch(() => {});
  return map;
}

export async function performAction(client: ImapFlow, req: ActionRequest): Promise<ActionOutcome> {
  const { folder, uids, action } = req;
  const opts = { uid: true };
  const affected = uids.length;

  const move = async (destination: string): Promise<ActionOutcome> => {
    if (destination === folder) return { affected: 0, destination };
    const { moved, ids } = await locked(client, folder, async () => {
      // Without UIDPLUS the server does not say where the messages went; note their Message-IDs first.
      const ids = client.capabilities.has("UIDPLUS") ? null : await messageIdsOf(client, uids);
      return { moved: await client.messageMove(uids, destination, opts), ids };
    });
    if (!moved) throw new HttpError(400, "move_failed", "The messages could not be moved. Reload the folder and try again.");
    const uidMap = moved.uidMap ?? (ids ? await uidsByMessageId(client, destination, ids) : undefined);
    return { affected, destination, undo: undoForMove(folder, destination, uids, uidMap) ?? undefined };
  };

  if (action === "label" || action === "unlabel" || action === "pin" || action === "unpin") {
    const pin = action === "pin" || action === "unpin";
    if (!pin && (!req.labelId || !/^[a-z0-9]{8}$/.test(req.labelId))) throw new HttpError(400, "invalid_label", "Choose a label.");
    const keyword: UndoFlag = pin ? PINNED_KEYWORD : labelKeyword(req.labelId!);
    const add = action === "label" || action === "pin";
    return locked(client, folder, async () => {
      assertWritable(client);
      // As for flags: undo only touches the messages this really changed.
      const before = await client.fetchAll(uids, { uid: true, flags: true }, { uid: true });
      if (add) {
        await client.messageFlagsAdd(uids, [keyword], opts);
        await assertKeywordStored(client, uids, keyword);
      } else {
        await client.messageFlagsRemove(uids, [keyword], opts);
      }
      return { affected, undo: undoForFlagChange(keyword, add, folder, before) ?? undefined };
    });
  }

  if (isFlagAction(action)) {
    const { flag, add } = FLAG_CHANGES[action];
    return locked(client, folder, async () => {
      // The flags as they were, so undo only touches the messages this really changed.
      const before = await client.fetchAll(uids, { uid: true, flags: true }, { uid: true });
      if (add) await client.messageFlagsAdd(uids, [flag], opts);
      else await client.messageFlagsRemove(uids, [flag], opts);
      return { affected, undo: undoForFlags(action, folder, before) ?? undefined };
    });
  }

  switch (action) {
    case "archive":
    case "junk":
    case "notjunk": {
      // In another mailbox these use that mailbox's own folders, never the person's.
      const role = action === "notjunk" ? "inbox" : action;
      const folders = await allFolders(client);
      const destination = await siblingForRole(client, folders, folder, role);
      if (!destination) {
        const names = { archive: "an Archive", junk: "a Junk", inbox: "an Inbox" } as const;
        throw new HttpError(400, "folder_missing", `This mailbox has no ${names[role]} folder. Move the messages to a folder instead.`);
      }
      // Dovecot trains the spam filter when a message enters or leaves Junk.
      return move(destination);
    }
    case "delete": {
      const folders = await allFolders(client);
      const trash = await siblingForRole(client, folders, folder, "trash");
      const here = folders.find((f) => f.path === folder);
      const insideTrash = trash !== null && (folder === trash || (here ? folder.startsWith(`${trash}${here.delimiter}`) : false));
      if (insideTrash || trash === null) {
        // Already in Trash, or another mailbox without one: this is the permanent delete, which cannot be undone.
        await locked(client, folder, () => client.messageDelete(uids, opts));
        return { affected };
      }
      return move(trash);
    }
    case "move":
    case "copy": {
      if (!req.target) throw new HttpError(400, "missing_target", "Choose a folder first.");
      const target = await findFolder(client, req.target);
      if (!target.selectable) throw new HttpError(400, "invalid_target", "That folder cannot hold messages. Choose another one.");
      if (action === "move") return move(target.path);
      const copied = await locked(client, folder, () => client.messageCopy(uids, target.path, opts));
      if (!copied) throw new HttpError(400, "copy_failed", "The messages could not be copied. Reload the folder and try again.");
      return { affected, destination: target.path, undo: undoForCopy(target.path, uids, copied.uidMap) ?? undefined };
    }
    default:
      throw new HttpError(400, "invalid_request", "That action is not known.");
  }
}

/** Reverses an action from the plan made when it was done. Returns how many messages were put back. */
export async function applyUndo(client: ImapFlow, plan: UndoPlan): Promise<number> {
  const opts = { uid: true };
  switch (plan.kind) {
    case "flags":
      await locked(client, plan.folder, () => (plan.add ? client.messageFlagsAdd(plan.uids, [plan.flag], opts) : client.messageFlagsRemove(plan.uids, [plan.flag], opts)));
      return plan.uids.length;
    case "move":
    case "unsnooze": {
      const moved = await locked(client, plan.folder, () => client.messageMove(plan.uids, plan.target, opts));
      if (!moved) throw new HttpError(409, "undo_failed", "That could not be undone. The messages may have been moved or deleted since.");
      // Messages deleted from the folder in the meantime are simply not there to move back:
      // with UIDPLUS, no COPYUID means nothing was moved.
      return moved.uidMap ? moved.uidMap.size : client.capabilities.has("UIDPLUS") ? 0 : plan.uids.length;
    }
    case "delete":
      await locked(client, plan.folder, () => client.messageDelete(plan.uids, opts));
      return plan.uids.length;
  }
}

/**
 * Stores a finished message in a folder (a draft, or the copy of something just sent)
 * and returns its UID there, or null if the server will not say.
 */
export async function appendMessage(client: ImapFlow, folder: string, raw: Buffer, flags: string[], messageId: string): Promise<number | null> {
  const result = await client.append(folder, raw, flags, new Date());
  if (result && result.uid) return result.uid;
  // Without the UIDPLUS extension the server does not report the new UID; look the message up instead.
  return locked(client, folder, async () => {
    const found = (await client.search({ header: { "message-id": messageId } }, { uid: true })) || [];
    return found.length > 0 ? Math.max(...found) : null;
  }).catch(() => null);
}

/** Reads one header of one message, unfolded. Empty when the header is absent. */
export async function getHeader(client: ImapFlow, folder: string, uid: number, name: string): Promise<string> {
  return locked(client, folder, async () => {
    const row = await client.fetchOne(String(uid), { uid: true, headers: [name] }, { uid: true });
    return row ? readHeader(row.headers, name) : "";
  });
}

export async function deleteMessages(client: ImapFlow, folder: string, uids: number[]): Promise<void> {
  await locked(client, folder, () => client.messageDelete(uids, { uid: true }));
}

export async function addFlags(client: ImapFlow, folder: string, uids: number[], flags: string[]): Promise<void> {
  await locked(client, folder, () => client.messageFlagsAdd(uids, flags, { uid: true }));
}
