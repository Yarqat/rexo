"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api, ApiError, fetcher, messageOf, setCsrfToken } from "@/lib/client/api";
import { groupThreads, messageCount, permanentDeleteCount, type ComposeKind } from "@/lib/client/format";
import { canChangeFolder, SHARED_MAILBOXES_KEY, type AccessibleMailbox } from "@/lib/shared/sharing";
import type {
  ActionResult,
  AllMailList,
  Folder,
  MessageAction,
  MessageList as MessageListData,
  MessageSummary,
  OutboxItem,
  SearchQuery,
  SessionInfo,
  Settings,
} from "@/lib/shared/types";
import { ComposeWindow, type ComposeRequest } from "./compose";
import { FolderRail } from "./folder-rail";
import { filterFromMessage, MailRulesDialog, type MailRulesRequest } from "./mail-rules/mail-rules-dialog";
import { MessageList } from "./message-list";
import { OutboxTray, useOutbox } from "./outbox/outbox-tray";
import { Reader } from "./reader";
import { SettingsDialog } from "./settings-dialog";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { ConfirmDialog, ErrorState, Spinner, ToastProvider, useDismissToast, useToast } from "./ui";

const PAGE_SIZE = 50;
const NOTHING: Set<string> = new Set();
const SEARCH_KEYS = ["q", "from", "to", "subject", "body", "since", "before", "unread", "flagged"] as const;
/** The `folder` of a list that holds results from every folder. */
const ALL_MAIL = "*";
const UNDO_WINDOW_MS = 10_000;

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
}

function readLocation(params: URLSearchParams): MailLocation {
  const uid = Number(params.get("uid"));
  const page = Number(params.get("page"));
  const text = (key: string) => params.get(key) || undefined;
  return {
    folder: params.get("folder") || "INBOX",
    uid: Number.isInteger(uid) && uid > 0 ? uid : null,
    page: Number.isInteger(page) && page > 0 ? page : 1,
    scope: params.get("scope") === "all" ? "all" : "folder",
    includeTrash: params.get("trash") === "1",
    messageFolder: params.get("in") || null,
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
  if (loc.folder !== "INBOX") p.set("folder", loc.folder);
  if (loc.page > 1) p.set("page", String(loc.page));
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

export function listKey(loc: Pick<MailLocation, "folder" | "page" | "search" | "scope" | "includeTrash">): string {
  const url = new URL(writeLocation({ ...loc, uid: null, messageFolder: null }), "http://x");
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

export function MailApp() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

function Shell() {
  const session = useSWR<SessionInfo, ApiError>("/mailapi/session", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });

  useEffect(() => {
    if (!session.data) return;
    setCsrfToken(session.data.csrf);
    applyTheme(session.data.settings.theme);
  }, [session.data]);

  if (session.error && !session.data) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <ErrorState message={session.error.message} onRetry={() => void session.mutate()} />
      </main>
    );
  }
  if (!session.data) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <Spinner label="Opening your mailbox" />
      </main>
    );
  }
  return <Workspace session={session.data} onSettingsSaved={(settings) => void session.mutate({ ...session.data!, settings }, { revalidate: false })} />;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return true;
  // Inside the compose window or an open menu, single letters must not archive or delete mail.
  return el.closest('[role="dialog"], [role="menu"]') !== null;
}

function Workspace({ session, onSettingsSaved }: { session: SessionInfo; onSettingsSaved: (settings: Settings) => void }) {
  const params = useSearchParams();
  const loc = useMemo(() => readLocation(new URLSearchParams(params.toString())), [params]);
  const toast = useToast();
  const { mutate } = useSWRConfig();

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
  const currentKey = listKey(loc);
  const list = useSWR<MessageListData, ApiError>(currentKey, fetcher, { refreshInterval: 60_000, keepPreviousData: true });

  const folderList = useMemo(() => folders.data?.items ?? [], [folders.data]);
  const currentFolder = folderList.find((f) => f.path === loc.folder);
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

  // Selection belongs to one page of one folder: tying it to the list's key clears it on any move.
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key: "", ids: NOTHING });
  const selected = selection.key === currentKey ? selection.ids : NOTHING;
  const setSelected = useCallback((ids: Set<string>) => setSelection({ key: currentKey, ids }), [currentKey]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // mail-rules: the filters and automatic-reply dialog.
  const [mailRules, setMailRules] = useState<MailRulesRequest | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = `${currentFolder?.unread ? `(${currentFolder.unread}) ` : ""}${currentFolder?.name ?? "Mail"} | Rexo mail`;
  }, [currentFolder?.name, currentFolder?.unread]);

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

  const perform = useCallback(
    async (action: MessageAction, messages: MessageSummary[], target?: string, options: { quiet?: boolean } = {}) => {
      if (messages.length === 0) return;
      const removes = ["archive", "delete", "junk", "notjunk", "move"].includes(action);
      const byFolder = new Map<string, number[]>();
      for (const m of messages) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m.uid]);
      const affected = new Set(messages.map((m) => `${m.folder}:${m.uid}`));

      // Show the result straight away; the server's answer confirms or corrects it.
      void mutate<MessageListData>(
        currentKey,
        (data) => {
          if (!data) return data;
          const hit = (m: MessageSummary) => affected.has(`${m.folder}:${m.uid}`);
          if (removes) {
            const items = data.items.filter((m) => !hit(m));
            return { ...data, items, total: Math.max(0, data.total - (data.items.length - items.length)) };
          }
          const patch: Partial<MessageSummary["flags"]> =
            action === "read" ? { seen: true } : action === "unread" ? { seen: false } : action === "flag" ? { flagged: true } : action === "unflag" ? { flagged: false } : {};
          return { ...data, items: data.items.map((m) => (hit(m) ? { ...m, flags: { ...m.flags, ...patch } } : m)) };
        },
        { revalidate: false },
      );
      if (removes || action === "unread") {
        setSelected(new Set());
        if (loc.uid && messages.some((m) => m.folder === readerFolderPath && m.uid === loc.uid)) closeReader();
      }

      try {
        const undoIds: string[] = [];
        for (const [folder, uids] of byFolder) {
          const result = await api<ActionResult>("/mailapi/messages/action", { method: "POST", body: { folder, uids, action, target } });
          if (result.undoId) undoIds.push(result.undoId);
        }
        if (options.quiet) return;
        const n = messages.length;
        const many = n === 1 ? "Message" : `${n} messages`;
        const permanent = permanentDeleteCount(messages, folderList) === n;
        const done: Partial<Record<MessageAction, string>> = {
          archive: `${many} archived.`,
          delete: permanent ? `${many} deleted for good.` : `${many} moved to Trash.`,
          junk: `${many} moved to Junk.`,
          notjunk: `${many} moved to the inbox.`,
          move: `${many} moved.`,
          copy: `${many} copied.`,
          read: `${many} marked as read.`,
          unread: `${many} marked as unread.`,
          flag: n === 1 ? "Starred." : `${n} messages starred.`,
          unflag: n === 1 ? "Star removed." : `Star removed from ${n} messages.`,
        };
        const label = done[action];
        if (!label) return;
        if (undoIds.length === 0) {
          toast(label);
          return;
        }
        // The toast's Undo and the z key do the same thing, for as long as the toast is shown.
        const toastId = toast(label, "info", { action: { label: "Undo", onSelect: () => void undoAction(undoIds) }, durationMs: UNDO_WINDOW_MS });
        lastUndo.current = { kind: "action", ids: undoIds, label, until: Date.now() + UNDO_WINDOW_MS, toast: toastId };
      } catch (err) {
        toast(messageOf(err), "error");
      } finally {
        refresh();
      }
    },
    [closeReader, currentKey, folderList, loc.uid, mutate, readerFolderPath, refresh, setSelected, toast, undoAction],
  );

  // Deleting from Trash cannot be undone, so it is asked about first, wherever it was started
  // (toolbar, reader or keyboard). Every other action happens straight away.
  const [confirmDelete, setConfirmDelete] = useState<{ messages: MessageSummary[]; permanent: number } | null>(null);
  const act = useCallback(
    async (action: MessageAction, messages: MessageSummary[], target?: string) => {
      // Checked per message: results from all mail can come from several mailboxes.
      const lockedFolder = messages.some((m) => !canChangeFolder(folderList.find((f) => f.path === m.folder), sharedMailboxes.data?.items));
      if (lockedFolder && ["archive", "delete", "junk", "notjunk", "move"].includes(action)) {
        toast("You can read this mailbox, but not move or delete its messages. Ask your administrator if you need to.", "error");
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
    [folderList, perform, sharedMailboxes.data?.items, toast],
  );

  const startCompose = useCallback(
    (kind: ComposeKind, original?: MessageSummary) => {
      if (compose) toast("Finish or close the message you are writing first.", "error");
      else {
        const owner = original ? folderList.find((f) => f.path === original.folder)?.owner : null;
        setCompose({ key: Date.now(), kind, original: original ? { folder: original.folder, uid: original.uid } : undefined, suggestedFrom: owner ?? undefined });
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

  const signOut = useCallback(async () => {
    try {
      await api("/mailapi/auth/logout", { method: "POST" });
    } catch {
      // Even if the server could not be reached, leave the app; the session expires on its own.
    }
    // A full page load on purpose: it throws away every cached message held in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  }, []);

  /* --------------------------- Keyboard shortcuts --------------------------- */

  const openMessage = useMemo(() => rows.find((r) => r.messages.some((m) => m.uid === loc.uid && m.folder === readerFolderPath)), [rows, loc.uid, readerFolderPath]);
  const cursorRow = rows.find((r) => r.id === cursor) ?? openMessage ?? null;
  const pendingG = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTyping(e.target) || document.querySelector("dialog[open]")) return;

      const targetRows = selected.size > 0 ? rows.filter((r) => selected.has(r.id)) : cursorRow ? [cursorRow] : [];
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
          go({ folder: folder.path, uid: null, page: 1, search: {} });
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
  }, [act, closeReader, cursorRow, folderList, go, loc.uid, openRow, rows, selected, setSelected, startCompose, undoLatest]);

  /* --------------------------------- Layout -------------------------------- */

  const reading = loc.uid !== null;

  return (
    <div className="app-shell grid grid-cols-1 bg-bg md:grid-cols-[minmax(0,360px)_minmax(0,1fr)] lg:grid-cols-[232px_minmax(0,380px)_minmax(0,1fr)]" data-density={session.settings.density}>
      <a href="#message-list" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">
        Skip to messages
      </a>

      <FolderRail
        session={session}
        folders={folderList}
        sharedMailboxes={sharedMailboxes.data?.items ?? []}
        loading={folders.isLoading}
        error={folders.error && !folders.data ? folders.error.message : null}
        onRetry={() => void folders.mutate()}
        current={loc.folder}
        open={railOpen}
        onClose={() => setRailOpen(false)}
        onSelect={(path) => {
          setRailOpen(false);
          setCursor(null);
          go({ folder: path, uid: null, page: 1, search: {} });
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
        onSignOut={signOut}
        onChanged={(newPath) => {
          refresh();
          if (newPath !== undefined) go({ folder: newPath ?? "INBOX", uid: null, page: 1, search: {} }, "replace");
        }}
      />

      <MessageList
        hidden={reading}
        folder={currentFolder}
        folderPath={loc.folder}
        folders={folderList}
        rows={rows}
        total={list.data?.folder === listFolder ? list.data.total : 0}
        page={loc.page}
        pageSize={PAGE_SIZE}
        loading={list.isLoading || (list.isValidating && list.data?.folder !== listFolder)}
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
        onSelect={setSelected}
        onOpen={(row) => {
          setCursor(row.id);
          openRow(row.latest);
        }}
        onAct={act}
        onSearch={(search, scope) => go({ search, page: 1, uid: null, messageFolder: null, ...(scope ?? {}) })}
        onPage={(page) => go({ page, uid: null, messageFolder: null })}
        onRefresh={refresh}
        onMenu={() => setRailOpen(true)}
        onCompose={() => startCompose("new")}
        onEmptied={refresh}
        readOnly={readOnly}
      />

      <Reader
        key={`${readerFolderPath}:${loc.uid}`}
        hidden={!reading}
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
          onClose={(result, scheduled) => {
            setCompose(null);
            if (result === "scheduled" && scheduled) {
              outbox.add(scheduled);
              lastUndo.current = { kind: "send", item: scheduled };
            }
            if (result === "sent") toast("Message sent.");
            if (result === "sent-not-saved") toast("Message sent, but a copy could not be saved to Sent.", "error");
            if (result === "saved") toast("Saved to Drafts.");
            if (result === "discarded") toast("Draft discarded.");
            refresh();
          }}
        />
      )}

      <SettingsDialog
        open={settingsOpen}
        session={session}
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
      />
      <MailRulesDialog request={mailRules} folders={folderList} onClose={() => setMailRules(null)} />
      <ShortcutsDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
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
