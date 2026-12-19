"use client";

import {
  AlarmClock,
  Archive,
  BellRing,
  CalendarClock,
  Columns2,
  Inbox,
  Keyboard,
  LogOut,
  Mail,
  MailOpen,
  Monitor,
  Moon,
  Paperclip,
  PanelBottom,
  PenLine,
  Pin,
  Rows3,
  Search,
  Settings as SettingsIcon,
  Star,
  Sun,
  Tag,
  Trash2,
  UserRound,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { activeAccount, api, ApiError, fetcher, messageOf, setActiveAccount, setCsrfToken } from "@/lib/client/api";
import { displayName, folderLabel, groupThreads, messageCount, permanentDeleteCount, startDraft, textToHtml, type ComposeKind, type ThreadRow } from "@/lib/client/format";
import { searchTerms } from "@/lib/client/highlight";
import { addFollowup, blockSender, muteThread, snoozeMessages, trustImages, unblock, unmute, unsnoozeMessages, useFollowups, useLabels } from "@/lib/client/mail-api";
import { accountLooks, isListFilter, isSnoozedFolder, toScheduled, type Label, type ListFilter, type RemindDays } from "@/lib/client/mail-types";
import { messagesToNotify } from "@/lib/client/notify";
import { clamp, LIST_HEIGHT, LIST_WIDTH, setPrefs, usePrefs } from "@/lib/client/prefs";
import { snoozePresets, whenLabel } from "@/lib/client/schedule";
import { highlightWords, parseSearch } from "@/lib/client/search-syntax";
import { selectRows } from "@/lib/client/selection";
import { canChangeFolder, SHARED_MAILBOXES_KEY, type AccessibleMailbox } from "@/lib/shared/sharing";
import {
  DEFAULT_UNDO_SEND_DELAY,
  type ActionResult,
  type AllMailList,
  type ComposePayload,
  type Folder,
  type MessageAction,
  type MessageDetail,
  type MessageList as MessageListData,
  type MessageSummary,
  type OutboxItem,
  type SearchQuery,
  type SessionInfo,
  type Settings,
} from "@/lib/shared/types";
import { accountAccent, AccountAvatar, useAccounts } from "./account-switcher";
import { useAiStatus } from "./ai/ai-assist";
import { CommandPalette, type PaletteCommand } from "./command-palette";
import { ComposeWindow, type ComposeRequest } from "./compose";
import { folderIcon, FolderRail, type DropTarget, type MailView } from "./folder-rail";
import { LabelDialog, LabelDot, MAX_LABELS, type LabelEditing } from "./labels";
import { filterFromMessage, MailRulesDialog, type MailRulesRequest } from "./mail-rules/mail-rules-dialog";
import { MessageList } from "./message-list";
import { FirstRunTips, MobileBar } from "./mobile-bar";
import { isScheduledLater, OutboxTray, useOutbox } from "./outbox/outbox-tray";
import { PreviewGate } from "./preview-gate";
import { Reader } from "./reader";
import { EncryptionGate } from "./encryption/encryption-gate";
import { SettingsDialog } from "./settings-dialog";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { SignaturesDialog } from "./signatures/signatures-dialog";
import { composeSignature, signatureBook } from "@/lib/client/signatures";
import { pickSignature } from "@/lib/shared/signatures";
import { ConfirmDialog, cx, ErrorState, Spinner, ToastProvider, useDismissToast, useToast } from "./ui";
import { AttachmentsView, ScheduledView, StorageView, WaitingView } from "./views";

const PAGE_SIZE = 50;
const NOTHING: Set<string> = new Set();
const SEARCH_KEYS = ["q", "from", "to", "subject", "body", "since", "before", "unread", "flagged"] as const;
const VIEWS: readonly MailView[] = ["scheduled", "waiting", "attachments", "storage"];
/** The `folder` of a list that holds results from every folder. */
const ALL_MAIL = "*";
const UNDO_WINDOW_MS = 10_000;
const LEAVE_MS = 170;

export type SearchScope = "folder" | "all";

/** The most recent thing `z` can reverse. */
type Undoable = { kind: "action"; ids: string[]; label: string; until: number; toast: number } | { kind: "send"; item: OutboxItem };

export interface MailLocation {
  folder: string;
  uid: number | null;
  page: number;
  search: SearchQuery;
  /** Where a search looks: the open folder, or every folder. */
  scope: SearchScope;
  /** For a search of all mail: whether Trash and Junk are included. */
  includeTrash: boolean;
  /** The folder of the open message, when it is not `folder` (a result from all mail). */
  messageFolder: string | null;
  /** A filter chip: unread, starred, a label… */
  filter: ListFilter | null;
  /** A view that is not a folder: scheduled, waiting, attachments or storage. */
  view: MailView | null;
}

function readLocation(params: URLSearchParams): MailLocation {
  const uid = Number(params.get("uid"));
  const page = Number(params.get("page"));
  const text = (key: string) => params.get(key) || undefined;
  const filter = params.get("filter");
  const view = params.get("view") as MailView | null;
  return {
    folder: params.get("folder") || "INBOX",
    uid: Number.isInteger(uid) && uid > 0 ? uid : null,
    page: Number.isInteger(page) && page > 0 ? page : 1,
    scope: params.get("scope") === "all" ? "all" : "folder",
    includeTrash: params.get("trash") === "1",
    messageFolder: params.get("in") || null,
    filter: isListFilter(filter) ? filter : null,
    view: view && VIEWS.includes(view) ? view : null,
    search: {
      text: text("q"),
      from: text("from"),
      to: text("to"),
      subject: text("subject"),
      body: text("body"),
      since: text("since"),
      before: text("before"),
      unread: params.get("unread") === "1" || undefined,
      flagged: params.get("flagged") === "1" || undefined,
    },
  };
}

function writeLocation(loc: MailLocation): string {
  const p = new URLSearchParams();
  if (loc.view) {
    p.set("view", loc.view);
    return `/?${p.toString()}`;
  }
  if (loc.folder !== "INBOX") p.set("folder", loc.folder);
  if (loc.page > 1) p.set("page", String(loc.page));
  if (loc.filter) p.set("filter", loc.filter);
  const s = loc.search;
  const values: Record<(typeof SEARCH_KEYS)[number], string | undefined> = {
    q: s.text,
    from: s.from,
    to: s.to,
    subject: s.subject,
    body: s.body,
    since: s.since,
    before: s.before,
    unread: s.unread ? "1" : undefined,
    flagged: s.flagged ? "1" : undefined,
  };
  for (const key of SEARCH_KEYS) if (values[key]) p.set(key, values[key]);
  if (loc.scope === "all") p.set("scope", "all");
  if (loc.scope === "all" && loc.includeTrash) p.set("trash", "1");
  if (loc.uid) p.set("uid", String(loc.uid));
  if (loc.uid && loc.messageFolder && loc.messageFolder !== loc.folder) p.set("in", loc.messageFolder);
  const qs = p.toString();
  return qs ? `/?${qs}` : "/";
}

function isSearching(search: SearchQuery): boolean {
  return Object.values(search).some((v) => v !== undefined && v !== "" && v !== false);
}

/** True when the list shows results from every folder rather than one. */
export function searchesAllMail(loc: Pick<MailLocation, "scope" | "search">): boolean {
  return loc.scope === "all" && isSearching(loc.search);
}

export function listKey(loc: Pick<MailLocation, "folder" | "page" | "search" | "scope" | "includeTrash"> & { filter?: ListFilter | null }): string {
  const url = new URL(writeLocation({ ...loc, filter: loc.filter ?? null, view: null, uid: null, messageFolder: null }), "http://x");
  url.searchParams.set("page", String(loc.page));
  url.searchParams.set("pageSize", String(PAGE_SIZE));
  if (searchesAllMail(loc)) {
    url.searchParams.delete("folder");
    url.searchParams.delete("scope");
    return `/mailapi/search?${url.searchParams.toString()}`;
  }
  url.searchParams.delete("scope");
  url.searchParams.delete("trash");
  url.searchParams.set("folder", loc.folder);
  return `/mailapi/messages?${url.searchParams.toString()}`;
}

function countKey(folder: string, filter: ListFilter): string {
  return `/mailapi/messages?${new URLSearchParams({ folder, filter, page: "1", pageSize: "1" }).toString()}`;
}

function applyTheme(theme: Settings["theme"]): void {
  try {
    if (theme === "system") localStorage.removeItem("rexo-theme");
    else localStorage.setItem("rexo-theme", theme);
  } catch {
    // Private browsing may refuse storage; the theme still applies for this visit.
  }
  const resolved = theme === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = resolved;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function MailApp() {
  return (
    <PreviewGate>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </PreviewGate>
  );
}

function Shell() {
  const session = useSWR<SessionInfo, ApiError>("/mailapi/session", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });

  useEffect(() => {
    if (!session.data) return;
    setCsrfToken(session.data.csrf);
    // This tab keeps working on this mailbox even if another tab switches.
    if (!activeAccount()) setActiveAccount(session.data.address);
    applyTheme(session.data.settings.theme);
  }, [session.data]);

  if (session.error && !session.data) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas">
        <ErrorState message={session.error.message} onRetry={() => void session.mutate()} />
      </main>
    );
  }
  if (!session.data) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas">
        <Spinner label="Opening your mailbox" />
      </main>
    );
  }
  return (
    <Workspace
      key={session.data.address}
      session={session.data}
      onSettingsSaved={(settings) => void session.mutate({ ...session.data!, settings }, { revalidate: false })}
      onSessionChanged={(info) => void session.mutate(info, { revalidate: false })}
    />
  );
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return true;
  // Inside the compose window or an open menu, single letters must not archive or delete mail.
  return el.closest('[role="dialog"], [role="menu"]') !== null;
}

function Workspace({ session, onSettingsSaved, onSessionChanged }: { session: SessionInfo; onSettingsSaved: (settings: Settings) => void; onSessionChanged: (info: SessionInfo) => void }) {
  const params = useSearchParams();
  const loc = useMemo(() => readLocation(new URLSearchParams(params.toString())), [params]);
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const prefs = usePrefs();

  // Set as soon as the token is known, before any child can send a change request.
  setCsrfToken(session.csrf);

  const [compose, setCompose] = useState<ComposeRequest | null>(null);
  const openedHere = useRef(false);
  const go = useCallback(
    (next: Partial<MailLocation>, mode: "push" | "replace" = "push") => {
      const target = writeLocation({ ...loc, ...next });
      if (mode === "push") window.history.pushState(null, "", target);
      else window.history.replaceState(null, "", target);
    },
    [loc],
  );

  const folders = useSWR<{ items: Folder[] }, ApiError>("/mailapi/folders", fetcher, { refreshInterval: 60_000 });
  const folderList = useMemo(() => folders.data?.items ?? [], [folders.data]);
  const currentFolder = folderList.find((f) => f.path === loc.folder);
  // The Snoozed folder appears on the server after the first snooze; until then it is an empty view.
  const snoozedView = loc.folder.toLowerCase() === "snoozed" || (!!currentFolder && isSnoozedFolder(currentFolder));
  const missingSnoozed = snoozedView && folders.data !== undefined && !currentFolder;
  const currentKey = listKey(loc);
  // When the list last arrived, for the "Updated just now" line.
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const list = useSWR<MessageListData, ApiError>(loc.view || missingSnoozed ? null : currentKey, fetcher, { refreshInterval: 60_000, keepPreviousData: true, onSuccess: () => setUpdatedAt(Date.now()) });

  // Names and rights of shared and delegated mailboxes. Mail still works when the API cannot say.
  const sharedMailboxes = useSWR<{ items: AccessibleMailbox[] }, ApiError>(SHARED_MAILBOXES_KEY, fetcher, { refreshInterval: 5 * 60_000, shouldRetryOnError: false, revalidateOnFocus: false });
  const allMail = searchesAllMail(loc);
  const listFolder = allMail ? ALL_MAIL : loc.folder;
  const rows = useMemo(() => groupThreads(list.data?.folder === listFolder ? list.data.items : []), [list.data, listFolder]);
  // The open message may live in another folder than the list (a result from all mail).
  const readerFolderPath = loc.messageFolder ?? loc.folder;
  const readerFolder = folderList.find((f) => f.path === readerFolderPath);
  const readOnly = !allMail && !canChangeFolder(currentFolder, sharedMailboxes.data?.items);
  const readerReadOnly = !canChangeFolder(readerFolder, sharedMailboxes.data?.items);
  const outbox = useOutbox();
  const dismissToast = useDismissToast();
  const lastUndo = useRef<Undoable | null>(null);
  const { labels, mutate: mutateLabels } = useLabels();
  const followups = useFollowups();
  const aiStatus = useAiStatus();
  const [trusted, setTrusted] = useState<string[]>(session.settings.trustedImageSenders ?? []);

  // Accounts signed in on this browser.
  const inboxFolder = folderList.find((f) => f.role === "inbox" && f.owner === null);
  const accounts = useAccounts({ address: session.address, displayName: session.settings.displayName, unread: inboxFolder ? inboxFolder.unread : null });
  const accent = accountAccent(accounts.items, session.address);

  // Counts for the status chips, for the folder on screen.
  const counting = !loc.view && !allMail && !missingSnoozed && !!currentFolder;
  const countOptions = { refreshInterval: 120_000, shouldRetryOnError: false, revalidateOnFocus: false };
  const needsReply = useSWR<MessageListData, ApiError>(counting && currentFolder?.role !== "sent" && currentFolder?.role !== "drafts" && !snoozedView ? countKey(loc.folder, "needs-reply") : null, fetcher, countOptions);
  const pinnedCount = useSWR<MessageListData, ApiError>(counting && !snoozedView ? countKey(loc.folder, "pinned") : null, fetcher, countOptions);
  const trackedCount = useSWR<MessageListData, ApiError>(counting && currentFolder?.role === "sent" ? countKey(loc.folder, "tracked") : null, fetcher, countOptions);

  // Selection belongs to one page of one folder: tying it to the list's key clears it on any move.
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key: "", ids: NOTHING });
  const selected = selection.key === currentKey ? selection.ids : NOTHING;
  const setSelected = useCallback((ids: Set<string>) => setSelection({ key: currentKey, ids }), [currentKey]);
  const anchor = useRef<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Set<string>>(NOTHING);
  const [railOpen, setRailOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signaturesOpen, setSignaturesOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [labelEditing, setLabelEditing] = useState<LabelEditing>(null);
  const [confirmBlock, setConfirmBlock] = useState<string | null>(null);
  // mail-rules: the filters and automatic-reply dialog.
  const [mailRules, setMailRules] = useState<MailRulesRequest | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const name = loc.view ? { scheduled: "Scheduled", waiting: "Waiting for reply", attachments: "Attachments", storage: "Free up space" }[loc.view] : (currentFolder?.name ?? "Mail");
    document.title = `${inboxFolder?.unread ? `(${inboxFolder.unread}) ` : ""}${name} | Rexo mail`;
  }, [currentFolder?.name, inboxFolder?.unread, loc.view]);

  const refresh = useCallback(() => {
    void mutate("/mailapi/folders");
    void mutate("/mailapi/quota");
    void mutate((key) => typeof key === "string" && (key.startsWith("/mailapi/messages?") || key.startsWith("/mailapi/search?") || key.startsWith("/mailapi/thread?")));
  }, [mutate]);

  const openRow = useCallback(
    (message: Pick<MessageSummary, "folder" | "uid">) => {
      const isDrafts = folderList.find((f) => f.path === message.folder)?.role === "drafts";
      if (isDrafts) {
        if (compose) toast("Finish or close the message you are writing first.", "error");
        else setCompose({ key: Date.now(), kind: "new", draft: { folder: message.folder, uid: message.uid } });
        return;
      }
      openedHere.current = true;
      go({ uid: message.uid, messageFolder: message.folder === loc.folder ? null : message.folder }, loc.uid ? "replace" : "push");
    },
    [compose, folderList, go, loc.folder, loc.uid, toast],
  );

  const closeReader = useCallback(() => {
    // Going back keeps the browser's history tidy when the message was opened from the list.
    if (openedHere.current) {
      openedHere.current = false;
      window.history.back();
    } else {
      go({ uid: null, messageFolder: null }, "replace");
    }
  }, [go]);

  /** Reverses the action behind these undo ids. */
  const undoAction = useCallback(
    async (ids: string[]) => {
      if (lastUndo.current?.kind === "action" && lastUndo.current.ids === ids) lastUndo.current = null;
      try {
        await api("/mailapi/undo", { method: "POST", body: { ids } });
        toast("Undone.");
      } catch (err) {
        toast(messageOf(err), "error");
      } finally {
        refresh();
      }
    },
    [refresh, toast],
  );

  /** A toast whose Undo (and the z key) reverses what was just done. */
  const toastUndo = useCallback(
    (label: string, undoIds: string[]) => {
      if (undoIds.length === 0) {
        toast(label);
        return;
      }
      const toastId = toast(label, "info", { action: { label: "Undo", onSelect: () => void undoAction(undoIds) }, durationMs: UNDO_WINDOW_MS });
      lastUndo.current = { kind: "action", ids: undoIds, label, until: Date.now() + UNDO_WINDOW_MS, toast: toastId };
    },
    [toast, undoAction],
  );

  /** Rows leaving the list slide out first, then the list updates. */
  const slideOut = useCallback(
    async (messages: Pick<MessageSummary, "folder" | "uid">[]) => {
      const hit = new Set(messages.map((m) => `${m.folder}:${m.uid}`));
      const ids = new Set(rows.filter((r) => r.messages.some((m) => hit.has(`${m.folder}:${m.uid}`))).map((r) => r.id));
      if (ids.size === 0 || reducedMotion()) return;
      setLeaving(ids);
      await sleep(LEAVE_MS);
    },
    [rows],
  );

  const removeFromList = useCallback(
    (messages: Pick<MessageSummary, "folder" | "uid">[]) => {
      const affected = new Set(messages.map((m) => `${m.folder}:${m.uid}`));
      void mutate<MessageListData>(
        currentKey,
        (data) => {
          if (!data) return data;
          const items = data.items.filter((m) => !affected.has(`${m.folder}:${m.uid}`));
          return { ...data, items, total: Math.max(0, data.total - (data.items.length - items.length)) };
        },
        { revalidate: false },
      );
      setLeaving(NOTHING);
      setSelected(new Set());
      if (loc.uid && messages.some((m) => m.folder === readerFolderPath && m.uid === loc.uid)) closeReader();
    },
    [closeReader, currentKey, loc.uid, mutate, readerFolderPath, setSelected],
  );

  const perform = useCallback(
    async (action: MessageAction, messages: MessageSummary[], target?: string, options: { quiet?: boolean; labelId?: string } = {}) => {
      if (messages.length === 0) return;
      const removes = ["archive", "delete", "junk", "notjunk", "move"].includes(action);
      const byFolder = new Map<string, number[]>();
      for (const m of messages) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m.uid]);
      const affected = new Set(messages.map((m) => `${m.folder}:${m.uid}`));

      // Show the result straight away; the server's answer confirms or corrects it.
      if (removes) {
        await slideOut(messages);
        removeFromList(messages);
      } else {
        void mutate<MessageListData>(
          currentKey,
          (data) => {
            if (!data) return data;
            const patch = (m: MessageSummary): MessageSummary => {
              switch (action) {
                case "read":
                  return { ...m, flags: { ...m.flags, seen: true } };
                case "unread":
                  return { ...m, flags: { ...m.flags, seen: false } };
                case "flag":
                  return { ...m, flags: { ...m.flags, flagged: true } };
                case "unflag":
                  return { ...m, flags: { ...m.flags, flagged: false } };
                case "pin":
                  return { ...m, pinned: true };
                case "unpin":
                  return { ...m, pinned: false };
                case "label":
                  return { ...m, labels: [...new Set([...(m.labels ?? []), options.labelId!])] };
                case "unlabel":
                  return { ...m, labels: (m.labels ?? []).filter((l) => l !== options.labelId) };
                default:
                  return m;
              }
            };
            return { ...data, items: data.items.map((m) => (affected.has(`${m.folder}:${m.uid}`) ? patch(m) : m)) };
          },
          { revalidate: false },
        );
        if (action === "unread") {
          setSelected(new Set());
          if (loc.uid && messages.some((m) => m.folder === readerFolderPath && m.uid === loc.uid)) closeReader();
        }
      }

      try {
        const undoIds: string[] = [];
        for (const [folder, uids] of byFolder) {
          const result = await api<ActionResult>("/mailapi/messages/action", { method: "POST", body: { folder, uids, action, target, ...(options.labelId ? { labelId: options.labelId } : {}) } });
          if (result.undoId) undoIds.push(result.undoId);
        }
        if (options.quiet) return;
        const n = messages.length;
        const many = n === 1 ? "Message" : `${n} messages`;
        const permanent = permanentDeleteCount(messages, folderList) === n;
        const labelName = labels.find((l) => l.id === options.labelId)?.name ?? "the label";
        const done: Partial<Record<MessageAction, string>> = {
          archive: `${many} archived.`,
          delete: permanent ? `${many} deleted for good.` : `${many} moved to Trash.`,
          junk: `${many} moved to Junk.`,
          notjunk: `${many} moved to the inbox.`,
          move: `${many} moved to ${folderList.find((f) => f.path === target)?.name ?? "the folder"}.`,
          copy: `${many} copied.`,
          read: `${many} marked as read.`,
          unread: `${many} marked as unread.`,
          flag: n === 1 ? "Starred." : `${n} messages starred.`,
          unflag: n === 1 ? "Star removed." : `Star removed from ${n} messages.`,
          pin: "Pinned to the top.",
          unpin: "Unpinned.",
          label: `Labelled ${labelName}.`,
          unlabel: `Removed ${labelName}.`,
        };
        const label = done[action];
        if (label) toastUndo(label, undoIds);
      } catch (err) {
        toast(messageOf(err), "error");
      } finally {
        refresh();
      }
    },
    [closeReader, currentKey, folderList, labels, loc.uid, mutate, readerFolderPath, refresh, removeFromList, setSelected, slideOut, toast, toastUndo],
  );

  // Deleting from Trash cannot be undone, so it is asked about first, wherever it was started
  // (toolbar, reader or keyboard). Every other action happens straight away.
  const [confirmDelete, setConfirmDelete] = useState<{ messages: MessageSummary[]; permanent: number } | null>(null);
  const locked = useCallback(
    (messages: Pick<MessageSummary, "folder">[]) => messages.some((m) => !canChangeFolder(folderList.find((f) => f.path === m.folder), sharedMailboxes.data?.items)),
    [folderList, sharedMailboxes.data?.items],
  );
  const act = useCallback(
    async (action: MessageAction, messages: MessageSummary[], target?: string) => {
      // Checked per message: results from all mail can come from several mailboxes.
      if (locked(messages) && ["archive", "delete", "junk", "notjunk", "move", "label", "unlabel"].includes(action)) {
        toast("You can read this mailbox, but not change its messages. Ask your administrator if you need to.", "error");
        return;
      }
      if (action === "delete") {
        const permanent = permanentDeleteCount(messages, folderList);
        if (permanent > 0) {
          setConfirmDelete({ messages, permanent });
          return;
        }
      }
      await perform(action, messages, target);
    },
    [folderList, locked, perform, toast],
  );

  const applyLabel = useCallback(
    async (messages: MessageSummary[], label: Label, add: boolean) => {
      if (locked(messages)) return toast("You can read this mailbox, but not change its messages.", "error");
      await perform(add ? "label" : "unlabel", messages, undefined, { labelId: label.id });
    },
    [locked, perform, toast],
  );

  const snooze = useCallback(
    async (messages: MessageSummary[], until: Date) => {
      if (messages.length === 0) return;
      if (locked(messages)) return toast("You can read this mailbox, but not snooze its messages.", "error");
      if (messages.some((m) => folderList.find((f) => f.path === m.folder)?.owner)) return toast("Snooze works in your own mailbox only, not in shared ones.", "error");
      await slideOut(messages);
      removeFromList(messages);
      try {
        const byFolder = new Map<string, number[]>();
        for (const m of messages) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m.uid]);
        const undoIds: string[] = [];
        for (const [folder, uids] of byFolder) {
          const result = await snoozeMessages(folder, uids, until);
          if (result.undoId) undoIds.push(result.undoId);
        }
        toastUndo(`Snoozed until ${whenLabel(until)}.`, undoIds);
      } catch (err) {
        toast(messageOf(err), "error");
      } finally {
        refresh();
      }
    },
    [folderList, locked, refresh, removeFromList, slideOut, toast, toastUndo],
  );

  const unsnooze = useCallback(
    async (messages: MessageSummary[]) => {
      if (messages.length === 0) return;
      await slideOut(messages);
      removeFromList(messages);
      try {
        await unsnoozeMessages(messages.map((m) => m.uid));
        toast(messages.length === 1 ? "Back in your inbox." : `${messages.length} messages are back in your inbox.`);
      } catch (err) {
        toast(messageOf(err), "error");
      } finally {
        refresh();
      }
    },
    [refresh, removeFromList, slideOut, toast],
  );

  const startCompose = useCallback(
    (kind: ComposeKind, original?: MessageSummary, opts: { text?: string } = {}) => {
      if (compose) toast("Finish or close the message you are writing first.", "error");
      else {
        const owner = original ? folderList.find((f) => f.path === original.folder)?.owner : null;
        setCompose({ key: Date.now(), kind, original: original ? { folder: original.folder, uid: original.uid } : undefined, suggestedFrom: owner ?? undefined, text: opts.text });
      }
    },
    [compose, folderList, toast],
  );

  /* ------------------------------- Undo send ------------------------------- */

  /**
   * Stops a held message and reopens it for editing. If another message is
   * already being written, the held one goes to Drafts instead, so neither is lost.
   */
  const undoSend = useCallback(
    async (item: OutboxItem) => {
      if (lastUndo.current?.kind === "send" && lastUndo.current.item.id === item.id) lastUndo.current = null;
      try {
        const restored = await outbox.cancel(item.id, compose !== null);
        if (restored) {
          const source = restored.payload.source;
          setCompose({ key: Date.now(), kind: source ? (source.kind === "forward" ? "forward" : "reply") : "new", restore: restored });
        } else {
          toast(item.state === "failed" ? "Saved to Drafts." : "Sending cancelled. The message is in Drafts.");
          refresh();
        }
      } catch (err) {
        toast(messageOf(err), "error");
      }
    },
    [compose, outbox, refresh, toast],
  );

  /** `z`: reverses the most recent action or send, while its Undo is still on screen. */
  const undoLatest = useCallback(() => {
    const last = lastUndo.current;
    if (!last) return false;
    if (last.kind === "send") {
      const current = outbox.items.find((i) => i.id === last.item.id);
      if (!current || current.state !== "scheduled" || current.sendAt <= Date.now()) {
        lastUndo.current = null;
        return false;
      }
      void undoSend(current);
      return true;
    }
    if (Date.now() > last.until) {
      lastUndo.current = null;
      return false;
    }
    dismissToast(last.toast);
    void undoAction(last.ids);
    return true;
  }, [dismissToast, outbox.items, undoAction, undoSend]);

  /** Quick reply from the reader: the same message a full reply would send, with the words typed. */
  const quickReply = useCallback(
    async (original: MessageSummary, text: string, all: boolean, sendAt?: Date): Promise<boolean> => {
      const detail = await api<MessageDetail>(`/mailapi/message?folder=${encodeURIComponent(original.folder)}&uid=${original.uid}&mode=compose`);
      const owner = folderList.find((f) => f.path === original.folder)?.owner;
      // The same signature a full reply from this address would start with.
      const chosen = pickSignature(await signatureBook(), "reply", owner ?? "", session.address);
      const signature = chosen ? await composeSignature(chosen.id).catch(() => null) : null;
      const draft = startDraft(all ? "replyAll" : "reply", session.address, signature, detail);
      const typed = text
        .trim()
        .split(/\n/)
        .map((line) => `<div>${line ? textToHtml(line) : "<br>"}</div>`)
        .join("");
      const payload: ComposePayload = {
        to: draft.to,
        cc: draft.cc,
        bcc: "",
        subject: draft.subject,
        format: "html",
        html: `${typed}${draft.html}`,
        text: "",
        uploads: [],
        from: owner ?? undefined,
        inReplyTo: draft.inReplyTo || undefined,
        references: draft.references,
        draft: null,
        source: { folder: original.folder, uid: original.uid, kind: "reply" },
      };
      if (sendAt) {
        const result = await api<{ ok: boolean; scheduled?: OutboxItem }>("/mailapi/send", { method: "POST", body: { ...payload, sendAt: sendAt.toISOString() } });
        if (result.scheduled) outbox.add(result.scheduled);
        void mutate("/mailapi/outbox");
        return true;
      }
      if ((session.settings.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY) > 0) {
        const item = await api<OutboxItem>("/mailapi/outbox", { method: "POST", body: payload });
        outbox.add(item);
        lastUndo.current = { kind: "send", item };
        return true;
      }
      const result = await api<{ savedToSent: boolean }>("/mailapi/send", { method: "POST", body: payload });
      toast(result.savedToSent ? "Reply sent." : "Reply sent, but a copy could not be saved to Sent.", result.savedToSent ? "info" : "error");
      refresh();
      return true;
    },
    [folderList, mutate, outbox, refresh, session.address, session.settings.undoSendSeconds, toast],
  );

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      try {
        const saved = await api<Settings>("/mailapi/settings", { method: "PUT", body: { ...session.settings, ...patch } });
        if (patch.theme) applyTheme(saved.theme);
        onSettingsSaved(saved);
      } catch (err) {
        toast(messageOf(err), "error");
      }
    },
    [onSettingsSaved, session.settings, toast],
  );

  /* -------------------------------- Accounts ------------------------------- */

  const switchAccount = useCallback(
    async (address: string) => {
      try {
        const info = await api<SessionInfo>("/mailapi/accounts/switch", { method: "POST", body: { address } });
        setActiveAccount(info.address || address);
        setCsrfToken(info.csrf);
        window.history.pushState(null, "", "/");
        // Everything cached belongs to the other mailbox: fetch it all again for this one.
        void mutate((key) => key !== "/mailapi/session", undefined, { revalidate: true });
        onSessionChanged(info);
        toast(`Switched to ${info.address || address}.`);
      } catch (err) {
        toast(messageOf(err), "error");
      }
    },
    [mutate, onSessionChanged, toast],
  );

  const signOut = useCallback(
    async (address?: string) => {
      let next: string | null = null;
      try {
        if (accounts.supported) next = (await api<{ ok: boolean; active?: string | null }>("/mailapi/accounts/sign-out", { method: "POST", body: address ? { address } : {} })).active ?? null;
        else await api("/mailapi/auth/logout", { method: "POST" });
      } catch {
        // Even if the server could not be reached, leave the app; the session expires on its own.
      }
      setActiveAccount(next ?? "");
      // A full page load on purpose: it throws away every cached message held in memory.
      window.location.assign(next ? "/" : "/login");
    },
    [accounts.supported],
  );

  /* ------------------------------ Notifications ---------------------------- */

  const inboxPath = inboxFolder?.path ?? "INBOX";
  const inboxWatch = useSWR<MessageListData, ApiError>(prefs.notify.mode !== "off" ? listKey({ folder: inboxPath, page: 1, search: {}, scope: "folder", includeTrash: false }) : null, fetcher, { refreshInterval: 60_000 });
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const items = inboxWatch.data?.items;
    if (!items) return;
    const keys = items.map((m) => `${m.folder}:${m.uid}`);
    if (seen.current === null) {
      seen.current = new Set(keys);
      return;
    }
    const known = seen.current;
    const fresh = items.filter((m) => !known.has(`${m.folder}:${m.uid}`));
    for (const k of keys) known.add(k);
    if (typeof Notification === "undefined" || Notification.permission !== "granted" || !document.hidden) return;
    for (const m of messagesToNotify(fresh, prefs.notify).slice(0, 3)) {
      const n = new Notification(displayName(m.from[0]), { body: m.subject || "(no subject)", tag: `${m.folder}:${m.uid}` });
      n.onclick = () => {
        window.focus();
        openRow(m);
      };
    }
  }, [inboxWatch.data, openRow, prefs.notify]);

  /* ------------------------------- Sync status ----------------------------- */

  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      window.clearInterval(timer);
    };
  }, []);
  const minutes = updatedAt ? Math.max(0, Math.floor((now - updatedAt) / 60_000)) : null;
  const sync = !online ? (
    <span className="inline-flex items-center gap-1.5 text-warn">
      <span className="size-1.5 rounded-full bg-warn" aria-hidden /> Offline. Showing mail already loaded.
    </span>
  ) : list.error && !list.isValidating ? (
    <span className="inline-flex items-center gap-1.5 text-warn">
      <span className="size-1.5 rounded-full bg-warn" aria-hidden /> Could not check for new mail.
    </span>
  ) : list.isValidating ? (
    <span className="inline-flex items-center gap-1.5">
      <span className="size-1.5 animate-pulse rounded-full bg-brand motion-reduce:animate-none" aria-hidden /> Checking for new mail
    </span>
  ) : minutes !== null ? (
    <span className="inline-flex items-center gap-1.5">
      <span className="size-1.5 rounded-full bg-mint" aria-hidden /> {minutes < 1 ? "Up to date" : minutes === 1 ? "Updated 1 minute ago" : `Updated ${minutes} minutes ago`}
    </span>
  ) : null;

  /* --------------------------- Keyboard shortcuts --------------------------- */

  const openMessage = useMemo(() => rows.find((r) => r.messages.some((m) => m.uid === loc.uid && m.folder === readerFolderPath)), [rows, loc.uid, readerFolderPath]);
  const cursorRow = rows.find((r) => r.id === cursor) ?? openMessage ?? null;
  const targetRows = useMemo(() => (selected.size > 0 ? rows.filter((r) => selected.has(r.id)) : cursorRow ? [cursorRow] : []), [cursorRow, rows, selected]);
  const pendingG = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Ctrl/Cmd+K and Ctrl/Cmd+1–9 work everywhere, even while typing.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        if (e.key.toLowerCase() === "k") {
          e.preventDefault();
          setPaletteQuery("");
          setPaletteOpen((v) => !v);
          return;
        }
        const n = Number(e.key);
        if (n >= 1 && n <= 9 && accounts.items.length > 1) {
          const target = accounts.items[n - 1];
          if (!target) return;
          e.preventDefault();
          if (target.address !== session.address) void switchAccount(target.address);
        }
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (isTyping(e.target) || document.querySelector("dialog[open]")) return;
      if (!prefs.singleKeyShortcuts && e.key !== "Escape") return;

      const targets = targetRows.flatMap((r) => r.messages);
      const move = (delta: number) => {
        if (rows.length === 0) return;
        const index = cursorRow ? rows.findIndex((r) => r.id === cursorRow.id) : -1;
        const next = rows[Math.min(rows.length - 1, Math.max(0, index + delta))]!;
        setCursor(next.id);
        if (loc.uid) openRow(next.latest);
        document.getElementById(`row-${next.id}`)?.scrollIntoView({ block: "nearest" });
      };

      // "g" then a letter jumps to a folder.
      if (Date.now() - pendingG.current < 1200) {
        pendingG.current = 0;
        const role = ({ i: "inbox", d: "drafts", s: "sent", a: "archive", t: "trash" } as const)[e.key as "i"];
        const folder = role && folderList.find((f) => f.role === role && f.owner === null);
        if (folder) {
          e.preventDefault();
          go({ folder: folder.path, uid: null, page: 1, search: {}, filter: null, view: null });
        }
        return;
      }

      switch (e.key) {
        case "g":
          pendingG.current = Date.now();
          return;
        case "j":
        case "ArrowDown":
          move(1);
          break;
        case "k":
        case "ArrowUp":
          move(-1);
          break;
        case "Enter":
        case "o":
          if (!cursorRow) return;
          openRow(cursorRow.latest);
          break;
        case "u":
        case "Escape":
          if (!loc.uid) return;
          closeReader();
          break;
        case "c":
          startCompose("new");
          break;
        case "r":
          if (!cursorRow || !loc.uid) return;
          startCompose("reply", cursorRow.latest);
          break;
        case "a":
          if (!cursorRow || !loc.uid) return;
          startCompose("replyAll", cursorRow.latest);
          break;
        case "f":
          if (!cursorRow || !loc.uid) return;
          startCompose("forward", cursorRow.latest);
          break;
        case "e":
          if (targets.length === 0) return;
          void act("archive", targets);
          break;
        case "#":
        case "Delete":
          if (targets.length === 0) return;
          void act("delete", targets);
          break;
        case "s":
          if (targets.length === 0) return;
          void act(targetRows.every((r) => r.flagged) ? "unflag" : "flag", targets);
          break;
        case "b":
          if (targets.length === 0) return;
          setPaletteQuery("snooze");
          setPaletteOpen(true);
          break;
        case "l":
          if (targets.length === 0) return;
          setPaletteQuery("label");
          setPaletteOpen(true);
          break;
        case "I":
          if (targets.length === 0) return;
          void act("read", targets);
          break;
        case "U":
          if (targets.length === 0) return;
          void act("unread", targets);
          break;
        case "x":
          if (!cursorRow) return;
          {
            const next = new Set(selected);
            if (next.has(cursorRow.id)) next.delete(cursorRow.id);
            else next.add(cursorRow.id);
            setSelected(next);
          }
          break;
        case "/":
          searchInput.current?.focus();
          break;
        case "?":
          setHelpOpen(true);
          break;
        case "z":
          if (!undoLatest()) return;
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accounts.items, act, closeReader, cursorRow, folderList, go, loc.uid, openRow, prefs.singleKeyShortcuts, rows, selected, session.address, setSelected, startCompose, switchAccount, targetRows, undoLatest]);

  /* ------------------------------ Command menu ----------------------------- */

  const focusSearch = useCallback(() => searchInput.current?.focus(), []);
  // Built only while the menu is open: it lists what can be done right now.
  const paletteCommands = (): PaletteCommand[] => {
    const list: PaletteCommand[] = [];
    const icon = (I: typeof Inbox) => <I className="size-4" aria-hidden />;
    const targets = targetRows.flatMap((r) => r.messages);
    const what = targetRows.length > 1 ? ` ${targetRows.length} conversations` : "";
    list.push({ id: "compose", title: "Write a message", group: "Actions", keywords: ["compose", "new", "email"], shortcut: "C", icon: icon(PenLine), run: () => startCompose("new") });
    const ownMailbox = targets.every((m) => !folderList.find((f) => f.path === m.folder)?.owner);
    if (targets.length > 0 && !locked(targets)) {
      list.push({ id: "archive", title: `Archive${what}`, group: "Actions", keywords: ["done"], shortcut: "E", icon: icon(Archive), run: () => void act("archive", targets) });
      list.push({ id: "delete", title: `Delete${what}`, group: "Actions", keywords: ["trash", "remove"], shortcut: "#", icon: icon(Trash2), run: () => void act("delete", targets) });
      for (const p of ownMailbox ? snoozePresets() : []) {
        list.push({ id: `snooze-${p.id}`, title: `Snooze until ${p.label.toLowerCase()}`, group: "Actions", keywords: ["snooze", "later", "remind", whenLabel(p.at)], icon: icon(AlarmClock), run: () => void snooze(targets, p.at) });
      }
      for (const l of labels) {
        const all = targets.every((m) => m.labels?.includes(l.id));
        list.push({ id: `label-${l.id}`, title: all ? `Remove label ${l.name}` : `Label as ${l.name}`, group: "Labels", keywords: ["label", "tag"], icon: <LabelDot color={l.color} />, run: () => void applyLabel(targets, l, !all) });
      }
      for (const f of folderList.filter((x) => x.selectable && x.path !== loc.folder && x.role !== "drafts")) {
        list.push({ id: `move-${f.path}`, title: `Move to ${folderLabel(f)}`, group: "Move", keywords: ["move", "file"], icon: icon(folderIcon(f)), run: () => void act("move", targets, f.path) });
      }
    }
    if (targets.length > 0) {
      const unread = targetRows.some((r) => r.unread);
      list.push({ id: "read", title: unread ? `Mark as read${what}` : `Mark as unread${what}`, group: "Actions", icon: icon(unread ? MailOpen : Mail), run: () => void act(unread ? "read" : "unread", targets) });
      const starred = targetRows.every((r) => r.flagged);
      list.push({ id: "star", title: starred ? "Remove star" : "Star", group: "Actions", shortcut: "S", icon: icon(Star), run: () => void act(starred ? "unflag" : "flag", targets) });
      const pinned = targetRows.every((r) => r.pinned);
      list.push({ id: "pin", title: pinned ? "Unpin" : "Pin to the top", group: "Actions", icon: icon(Pin), run: () => void act(pinned ? "unpin" : "pin", targets) });
    }
    for (const f of folderList.filter((x) => x.selectable)) {
      list.push({ id: `go-${f.path}`, title: `Go to ${folderLabel(f)}`, group: "Go to", keywords: ["folder", "open"], icon: icon(folderIcon(f)), run: () => go({ folder: f.path, uid: null, page: 1, search: {}, filter: null, view: null }) });
    }
    if (!folderList.some((f) => isSnoozedFolder(f))) list.push({ id: "go-snoozed", title: "Go to Snoozed", group: "Go to", icon: icon(AlarmClock), run: () => go({ folder: "Snoozed", uid: null, page: 1, search: {}, filter: null, view: null }) });
    list.push({ id: "go-scheduled", title: "Go to Scheduled", group: "Go to", keywords: ["send later"], icon: icon(CalendarClock), run: () => go({ view: "scheduled", uid: null }) });
    list.push({ id: "go-waiting", title: "Go to Waiting for reply", group: "Go to", keywords: ["follow up", "reminder"], icon: icon(BellRing), run: () => go({ view: "waiting", uid: null }) });
    list.push({ id: "go-attachments", title: "Go to Attachments", group: "Go to", keywords: ["files"], icon: icon(Paperclip), run: () => go({ view: "attachments", uid: null }) });
    list.push({ id: "go-storage", title: "Free up space", group: "Go to", keywords: ["storage", "quota", "large"], icon: icon(Trash2), run: () => go({ view: "storage", uid: null }) });
    for (const l of labels) {
      list.push({ id: `show-${l.id}`, title: `Show label ${l.name}`, group: "Go to", keywords: ["label", "filter"], icon: <LabelDot color={l.color} />, run: () => go({ filter: `labels:${l.id}`, uid: null, page: 1, view: null, search: {} }) });
    }
    list.push({ id: "search", title: "Search mail", group: "Actions", shortcut: "/", icon: icon(Search), run: focusSearch });
    const looks = accountLooks(accounts.items.map((a) => a.address));
    accounts.items.forEach((a, i) => {
      if (a.address === session.address) return;
      list.push({
        id: `account-${a.address}`,
        title: `Switch to ${a.displayName ? `${a.displayName} (${a.address})` : a.address}`,
        group: "Mailboxes",
        keywords: ["account", "mailbox", "switch", a.address],
        shortcut: i < 9 ? `Ctrl ${i + 1}` : undefined,
        icon: <AccountAvatar account={a} look={looks.get(a.address)!} className="size-4" />,
        run: () => void switchAccount(a.address),
      });
    });
    list.push({ id: "theme-light", title: "Use the light theme", group: "Appearance", keywords: ["theme", "day"], icon: icon(Sun), run: () => void saveSettings({ theme: "light" }) });
    list.push({ id: "theme-dark", title: "Use the dark theme", group: "Appearance", keywords: ["theme", "night"], icon: icon(Moon), run: () => void saveSettings({ theme: "dark" }) });
    list.push({ id: "theme-system", title: "Match my device's theme", group: "Appearance", keywords: ["theme", "system", "auto"], icon: icon(Monitor), run: () => void saveSettings({ theme: "system" }) });
    list.push({ id: "pane-right", title: "Reading pane beside the list", group: "Appearance", keywords: ["layout", "split"], icon: icon(Columns2), run: () => setPrefs({ readingPane: "right" }) });
    list.push({ id: "pane-bottom", title: "Reading pane below the list", group: "Appearance", keywords: ["layout"], icon: icon(PanelBottom), run: () => setPrefs({ readingPane: "bottom" }) });
    list.push({ id: "pane-off", title: "Open messages full width", group: "Appearance", keywords: ["layout", "reading pane off"], icon: icon(Rows3), run: () => setPrefs({ readingPane: "off" }) });
    list.push({
      id: "density",
      title: session.settings.density === "compact" ? "Comfortable list" : "Compact list",
      group: "Appearance",
      keywords: ["density"],
      icon: icon(Rows3),
      run: () => void saveSettings({ density: session.settings.density === "compact" ? "comfortable" : "compact" }),
    });
    if (labels.length < MAX_LABELS) list.push({ id: "new-label", title: "Create a label", group: "Labels", icon: icon(Tag), run: () => setLabelEditing({ mode: "create" }) });
    list.push({ id: "settings", title: "Open settings", group: "Help", icon: icon(SettingsIcon), run: () => setSettingsOpen(true) });
    list.push({ id: "signatures", title: "Edit signatures", group: "Help", icon: icon(SettingsIcon), run: () => setSignaturesOpen(true) });
    list.push({ id: "shortcuts", title: "Keyboard shortcuts", group: "Help", shortcut: "?", icon: icon(Keyboard), run: () => setHelpOpen(true) });
    list.push({ id: "sign-out", title: accounts.supported ? "Sign out of this mailbox" : "Sign out", group: "Mailboxes", icon: icon(LogOut), run: () => void signOut(accounts.supported ? session.address : undefined) });
    if (accounts.supported) list.push({ id: "sign-out-all", title: "Sign out of all mailboxes", group: "Mailboxes", icon: icon(UserRound), run: () => void signOut() });
    return list;
  };

  /* --------------------------------- Layout -------------------------------- */

  const reading = loc.uid !== null;
  const pane = prefs.readingPane;
  const split = pane !== "off";
  const listDisplay = !reading ? "flex" : split ? "hidden md:flex" : "hidden";
  const readerDisplay = reading ? "flex" : split ? "hidden md:flex" : "hidden";
  const terms = useMemo(
    () => [...new Set([...highlightWords(parseSearch(loc.search.text ?? "")).map((t) => t.toLowerCase()), ...searchTerms({ ...loc.search, text: undefined })])].filter((t) => t.length >= 2),
    [loc.search],
  );

  // Dragging the handle between the list and the reading pane.
  const main = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const box = main.current?.getBoundingClientRect();
    if (!box) return;
    setDragging(true);
    const onMove = (ev: PointerEvent) => {
      if (pane === "right") setPrefs({ listWidth: clamp(ev.clientX - box.left, LIST_WIDTH.min, Math.min(LIST_WIDTH.max, box.width - 360)) });
      else setPrefs({ listHeight: clamp((ev.clientY - box.top) / box.height, LIST_HEIGHT.min, LIST_HEIGHT.max) });
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const resizeByKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16;
    if (pane === "right" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      setPrefs({ listWidth: clamp(prefs.listWidth + (e.key === "ArrowRight" ? step : -step), LIST_WIDTH.min, LIST_WIDTH.max) });
    }
    if (pane === "bottom" && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      setPrefs({ listHeight: clamp(prefs.listHeight + (e.key === "ArrowDown" ? 0.04 : -0.04), LIST_HEIGHT.min, LIST_HEIGHT.max) });
    }
  };

  const toggleRow = (id: string, shift: boolean) => {
    const result = selectRows({ order: rows.map((r) => r.id), current: selected, anchor: anchor.current, target: id, shift });
    anchor.current = result.anchor;
    setSelected(result.selected);
  };

  const findMessages = (refs: Array<{ folder: string; uid: number }>): MessageSummary[] => {
    const all = rows.flatMap((r) => r.messages);
    return refs.map((ref) => all.find((m) => m.folder === ref.folder && m.uid === ref.uid)).filter((m): m is MessageSummary => !!m);
  };

  const scheduled = outbox.items
    .filter((i) => isScheduledLater(i, now))
    .map(toScheduled)
    .filter((x): x is NonNullable<typeof x> => !!x);
  const waitingCount = followups.followups.filter((f) => f.status !== "replied").length;
  const listStyle = { ["--list-w" as string]: `${prefs.listWidth}px`, ["--list-h" as string]: `${Math.round(prefs.listHeight * 100)}%` } as React.CSSProperties;

  const viewMenu = () => setRailOpen(true);
  const viewBody = !loc.view ? null : loc.view === "scheduled" ? (
    <ScheduledView
      items={scheduled}
      loading={false}
      onMenu={viewMenu}
      onChanged={() => void mutate("/mailapi/outbox")}
      onReopen={(restored) => {
        if (compose) return toast("Finish or close the message you are writing first. The scheduled message is in Drafts.", "error");
        const source = restored.payload.source;
        setCompose({ key: Date.now(), kind: source ? (source.kind === "forward" ? "forward" : "reply") : "new", restore: restored });
      }}
    />
  ) : loc.view === "waiting" ? (
    <WaitingView
      items={followups.followups}
      loading={followups.loading}
      onMenu={viewMenu}
      onChanged={() => void followups.mutate()}
      onOpenSent={() => go({ view: null, folder: folderList.find((f) => f.role === "sent" && f.owner === null)?.path ?? "Sent", filter: null, uid: null, page: 1, search: {} })}
    />
  ) : loc.view === "attachments" ? (
    <AttachmentsView onMenu={viewMenu} onOpen={(item) => go({ view: null, folder: item.folder, uid: item.uid, page: 1, search: {}, filter: null, messageFolder: null })} />
  ) : (
    <StorageView
      onMenu={viewMenu}
      onDelete={(messages) => act("delete", messages as MessageSummary[])}
      onSearchSender={(address) => go({ view: null, folder: inboxPath, uid: null, page: 1, filter: null, search: { from: address }, scope: "all", includeTrash: false })}
    />
  );

  return (
    <div className="app-shell grid grid-cols-1 bg-canvas lg:grid-cols-[264px_minmax(0,1fr)]" data-density={session.settings.density}>
      <a href="#message-list" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">
        Skip to messages
      </a>

      <FolderRail
        folders={folderList}
        sharedMailboxes={sharedMailboxes.data?.items ?? []}
        loading={folders.isLoading}
        error={folders.error && !folders.data ? folders.error.message : null}
        onRetry={() => void folders.mutate()}
        current={loc.folder}
        view={loc.view}
        labelFilter={loc.filter?.startsWith("labels:") ? loc.filter.slice(7) : null}
        open={railOpen}
        onClose={() => setRailOpen(false)}
        onSelect={(path) => {
          setRailOpen(false);
          setCursor(null);
          go({ folder: path, uid: null, page: 1, search: {}, filter: null, view: null });
        }}
        onView={(view) => {
          setRailOpen(false);
          go({ view, uid: null });
        }}
        onCompose={() => {
          setRailOpen(false);
          startCompose("new");
        }}
        onSettings={() => {
          setRailOpen(false);
          setSettingsOpen(true);
        }}
        onHelp={() => {
          setRailOpen(false);
          setHelpOpen(true);
        }}
        onChanged={(newPath) => {
          refresh();
          if (newPath !== undefined) go({ folder: newPath ?? "INBOX", uid: null, page: 1, search: {} }, "replace");
        }}
        labels={labels}
        onLabel={(l) => {
          setRailOpen(false);
          const id = `labels:${l.id}` as ListFilter;
          go({ filter: loc.filter === id && !loc.view ? null : id, view: null, uid: null, page: 1, search: {} });
        }}
        onEditLabel={(l) => setLabelEditing({ mode: "edit", label: l })}
        onCreateLabel={() => setLabelEditing({ mode: "create" })}
        onDrop={(refs, target: DropTarget) => {
          const messages = findMessages(refs);
          if (messages.length === 0) return;
          if ("folder" in target) {
            if (messages.every((m) => m.folder === target.folder)) return;
            void act("move", messages, target.folder);
          } else void applyLabel(messages, target.label, true);
        }}
        counts={{ scheduled: scheduled.length, waiting: waitingCount }}
        maxLabels={MAX_LABELS}
        sync={sync}
        accounts={accounts}
        accent={accent}
        onSwitchAccount={(address) => void switchAccount(address)}
        onSignOut={(address) => void signOut(address)}
        onAccountAdded={(address) => {
          setActiveAccount(address);
          // A full page load, so nothing cached for the previous mailbox is shown for the new one.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign("/");
        }}
      />

      <main ref={main} className={cx("flex min-h-0 min-w-0 p-2 md:p-3 lg:pl-0", pane === "bottom" && !loc.view ? "flex-col" : "flex-row")} style={listStyle}>
        {viewBody ?? (
          <>
            <MessageList
              display={cx(listDisplay, split ? "shrink-0" : "flex-1", pane === "right" ? "w-full md:w-[var(--list-w)]" : pane === "bottom" ? "w-full max-md:flex-1 md:h-[var(--list-h)]" : "w-full")}
              folder={currentFolder}
              folderPath={loc.folder}
              folders={folderList}
              rows={rows}
              total={list.data?.folder === listFolder ? list.data.total : 0}
              page={loc.page}
              pageSize={PAGE_SIZE}
              loading={!missingSnoozed && (list.isLoading || (list.isValidating && list.data?.folder !== listFolder))}
              refreshing={list.isValidating}
              error={list.error ? list.error.message : null}
              search={loc.search}
              scope={loc.scope}
              includeTrash={loc.includeTrash}
              truncated={allMail && list.data?.folder === ALL_MAIL ? (list.data as AllMailList).truncated : false}
              searchInput={searchInput}
              selected={selected}
              cursor={cursorRow?.id ?? null}
              openUid={loc.uid}
              openFolder={readerFolderPath}
              onToggleRow={toggleRow}
              onSelect={setSelected}
              onOpen={(row: ThreadRow) => {
                setCursor(row.id);
                openRow(row.latest);
              }}
              onAct={act}
              onSearch={(search, scope) => go({ search, page: 1, uid: null, messageFolder: null, filter: null, ...(scope ?? {}) })}
              onPage={(page) => go({ page, uid: null, messageFolder: null })}
              onRefresh={refresh}
              onMenu={() => setRailOpen(true)}
              onCompose={() => startCompose("new")}
              onEmptied={refresh}
              onPalette={() => {
                setPaletteQuery("");
                setPaletteOpen(true);
              }}
              readOnly={readOnly}
              labels={labels}
              filter={loc.filter}
              onFilter={(filter) => go({ filter, page: 1, uid: null })}
              counts={{ needsReply: needsReply.data?.total ?? null, pinned: pinnedCount.data?.total ?? null, tracked: trackedCount.data?.total ?? null }}
              snoozedView={snoozedView}
              canSnooze={!currentFolder?.owner && !allMail}
              leaving={leaving}
              onSnooze={(messages, until) => void snooze(messages, until)}
              onUnsnooze={(messages) => void unsnooze(messages)}
              onLabel={(messages, label, add) => void applyLabel(messages, label, add)}
              onCreateLabel={(then) => setLabelEditing({ mode: "create", then })}
              dateFormat={prefs.dateFormat}
              terms={terms}
              tips={!prefs.tipsDismissed && !isSearching(loc.search) ? <FirstRunTips onDismiss={() => setPrefs({ tipsDismissed: true })} /> : null}
            />

            {split && (
              <div
                role="separator"
                aria-orientation={pane === "right" ? "vertical" : "horizontal"}
                aria-label="Resize the list"
                aria-valuemin={pane === "right" ? LIST_WIDTH.min : LIST_HEIGHT.min * 100}
                aria-valuemax={pane === "right" ? LIST_WIDTH.max : LIST_HEIGHT.max * 100}
                aria-valuenow={pane === "right" ? prefs.listWidth : Math.round(prefs.listHeight * 100)}
                tabIndex={0}
                onPointerDown={startResize}
                onKeyDown={resizeByKey}
                data-dragging={dragging || undefined}
                className={cx("splitter hidden shrink-0 md:block", pane === "right" ? "w-3 cursor-col-resize" : "h-3 cursor-row-resize")}
              />
            )}

            <Reader
              key={`${readerFolderPath}:${loc.uid}`}
              display={readerDisplay}
              split={split}
              folder={readerFolderPath}
              folderName={allMail ? "search results" : (currentFolder?.name ?? loc.folder)}
              folderRole={readerFolder?.role ?? null}
              folders={folderList}
              uid={loc.uid}
              me={session.address}
              onBack={closeReader}
              // Opening a message marks it read; that is not something to offer to undo.
              onAct={(action, messages, target) => (action === "read" ? perform(action, messages, target, { quiet: true }) : act(action, messages, target))}
              onCompose={startCompose}
              onCreateFilter={(message) => setMailRules({ tab: "filters", draft: filterFromMessage(message) })}
              readOnly={readerReadOnly}
              labels={labels}
              onLabel={(messages, label, add) => void applyLabel(messages, label, add)}
              onCreateLabel={(then) => setLabelEditing({ mode: "create", then })}
              snoozedView={snoozedView}
              canSnooze={!readerFolder?.owner}
              onSnooze={(messages, until) => void snooze(messages, until)}
              onUnsnooze={(messages) => void unsnooze(messages)}
              onMute={async (message) => {
                try {
                  const result = await muteThread(message.folder, message.uid);
                  toast("Conversation muted. New replies go to Archive, already read.", "info", {
                    durationMs: UNDO_WINDOW_MS,
                    action: result.id ? { label: "Undo", onSelect: () => void unmute(result.id!).then(() => toast("Unmuted."), (err: unknown) => toast(messageOf(err), "error")) } : undefined,
                  });
                } catch (err) {
                  toast(messageOf(err), "error");
                }
              }}
              onBlock={(address) => setConfirmBlock(address)}
              onFollowup={async (message, days: RemindDays) => {
                try {
                  await addFollowup(message.folder, message.uid, days);
                  void followups.mutate();
                  toast(`Rexo will remind you if there is no reply in ${days === 1 ? "1 day" : `${days} days`}.`);
                } catch (err) {
                  toast(messageOf(err), "error");
                }
              }}
              onQuickReply={quickReply}
              onTrustImages={async (address) => {
                try {
                  const result = await trustImages({ add: address });
                  setTrusted(result.trustedImageSenders ?? [...trusted, address]);
                  toast(`Images from ${address} will load from now on. Change this in Settings.`);
                } catch (err) {
                  toast(messageOf(err), "error");
                }
              }}
              trusted={trusted}
              terms={terms}
              onRefreshList={refresh}
            />
          </>
        )}
      </main>

      <MobileBar
        hidden={reading || compose !== null}
        unread={inboxFolder?.unread ?? 0}
        onFolders={() => setRailOpen(true)}
        onSearch={() => {
          if (loc.view) go({ view: null });
          window.setTimeout(() => searchInput.current?.focus(), 50);
        }}
        onCompose={() => startCompose("new")}
        onSnoozed={() => go({ folder: folderList.find((f) => isSnoozedFolder(f))?.path ?? "Snoozed", uid: null, page: 1, search: {}, filter: null, view: null })}
        onPalette={() => {
          setPaletteQuery("");
          setPaletteOpen(true);
        }}
      />

      <OutboxTray
        items={outbox.items}
        onUndo={(item) => void undoSend(item)}
        onOpenFailed={(item) => void undoSend(item)}
        onSendNow={(item) => void outbox.sendNow(item.id)}
        onDismiss={(item) => outbox.dismiss(item.id)}
      />

      {compose && (
        <ComposeWindow
          key={compose.key}
          request={compose}
          session={session}
          account={{ address: session.address, color: accent, many: accounts.items.length > 1 }}
          onEditSignatures={() => setSignaturesOpen(true)}
          onClose={(result, scheduledItem, sendAt) => {
            setCompose(null);
            if (result === "scheduled" && scheduledItem) {
              outbox.add(scheduledItem);
              lastUndo.current = { kind: "send", item: scheduledItem };
            }
            if (result === "later" && sendAt) {
              if (scheduledItem) outbox.add(scheduledItem);
              void mutate("/mailapi/outbox");
              toast(`Scheduled for ${whenLabel(sendAt)}.`, "info", { action: { label: "View", onSelect: () => go({ view: "scheduled", uid: null }) } });
            }
            if (result === "sent") toast("Message sent.");
            if (result === "sent-not-saved") toast("Message sent, but a copy could not be saved to Sent.", "error");
            if (result === "saved") toast("Saved to Drafts.");
            if (result === "discarded") toast("Draft discarded.");
            void followups.mutate();
            refresh();
          }}
        />
      )}

      <CommandPalette
        key={paletteOpen ? `open-${paletteQuery}` : "closed"}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        getCommands={paletteCommands}
        initialQuery={paletteQuery}
        onSearch={(text) => go({ view: null, search: { text }, page: 1, uid: null, filter: null, scope: "all", includeTrash: false })}
      />

      <SettingsDialog
        open={settingsOpen}
        session={session}
        aiAvailable={!!aiStatus}
        onTrustedChanged={setTrusted}
        onClose={() => setSettingsOpen(false)}
        onSaved={(settings) => {
          applyTheme(settings.theme);
          onSettingsSaved(settings);
          toast("Settings saved.");
        }}
        onOpenMailRules={(tab) => {
          setSettingsOpen(false);
          setMailRules({ tab });
        }}
        onOpenSignatures={() => {
          setSettingsOpen(false);
          setSignaturesOpen(true);
        }}
      />
      <SignaturesDialog open={signaturesOpen} session={session} onClose={() => setSignaturesOpen(false)} onSaved={() => toast("Signatures saved.")} />
      {/* encrypted-storage: a new recovery key to save, or locked mail to unlock. */}
      <EncryptionGate key={session.address} address={session.address} />
      <LabelDialog
        key={labelEditing ? (labelEditing.mode === "edit" ? labelEditing.label.id : "create") : "none"}
        editing={labelEditing}
        onClose={() => setLabelEditing(null)}
        onDone={(message) => {
          setLabelEditing(null);
          void mutateLabels();
          refresh();
          toast(message);
        }}
      />
      <MailRulesDialog request={mailRules} folders={folderList} onClose={() => setMailRules(null)} />
      <ShortcutsDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <ConfirmDialog
        open={confirmBlock !== null}
        title={`Block ${confirmBlock ?? ""}?`}
        confirmLabel="Block sender"
        onClose={() => setConfirmBlock(null)}
        onConfirm={async () => {
          const address = confirmBlock;
          setConfirmBlock(null);
          if (!address) return;
          try {
            const result = await blockSender(address);
            toast(`Mail from ${address} now goes to Junk.`, "info", {
              durationMs: UNDO_WINDOW_MS,
              action: result.id ? { label: "Undo", onSelect: () => void unblock(result.id!).then(() => toast("Unblocked."), (err: unknown) => toast(messageOf(err), "error")) } : undefined,
            });
          } catch (err) {
            toast(messageOf(err), "error");
          }
        }}
      >
        <p>New mail from this address goes straight to Junk, in Rexo and in every mail app on your phone or computer. Mail already here stays where it is. You can unblock it in Settings.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmDelete !== null}
        danger
        title={`Delete ${messageCount(confirmDelete?.permanent ?? 0)} for good?`}
        confirmLabel="Delete for good"
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          const pending = confirmDelete;
          setConfirmDelete(null);
          if (pending) void perform("delete", pending.messages);
        }}
      >
        <p>
          {confirmDelete?.permanent === 1 ? "This message" : `These ${messageCount(confirmDelete?.permanent ?? 0)}`} will be removed from Trash
          permanently. This cannot be undone.
        </p>
      </ConfirmDialog>
    </div>
  );
}
