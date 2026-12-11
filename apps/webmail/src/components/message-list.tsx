"use client";

import {
  Archive,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  Paperclip,
  PenLine,
  RefreshCw,
  Search,
  SearchX,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { api, messageOf } from "@/lib/client/api";
import { displayName, folderLabel, messageCount, shortDate, type ThreadRow } from "@/lib/client/format";
import type { Folder, MessageAction, MessageSummary, SearchQuery } from "@/lib/shared/types";
import { SentBadgeIcon, useSentStatuses } from "./delivery/delivery-status";
import { folderIcon } from "./folder-rail";
import type { SearchScope } from "./mail-app";
import { ScopeToggle } from "./search-scope/scope-toggle";
import { Avatar, Button, ConfirmDialog, cx, EmptyState, ErrorState, IconButton, InlineError, inputClass, Menu, useToast } from "./ui";

interface Props {
  hidden: boolean;
  folder: Folder | undefined;
  folderPath: string;
  folders: Folder[];
  rows: ThreadRow[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  search: SearchQuery;
  /** Where searches look: this folder or all mail. */
  scope: SearchScope;
  includeTrash: boolean;
  /** All-mail results stopped at the newest matches of a very large folder. */
  truncated: boolean;
  searchInput: React.RefObject<HTMLInputElement | null>;
  selected: Set<string>;
  cursor: string | null;
  openUid: number | null;
  /** Folder of the open message, which differs from the list's in all-mail results. */
  openFolder: string;
  onSelect: (selected: Set<string>) => void;
  onOpen: (row: ThreadRow) => void;
  onAct: (action: MessageAction, messages: MessageSummary[], target?: string) => Promise<void>;
  onSearch: (search: SearchQuery, scope?: { scope: SearchScope; includeTrash: boolean }) => void;
  onPage: (page: number) => void;
  onRefresh: () => void;
  onMenu: () => void;
  onCompose: () => void;
  onEmptied: () => void;
  /** Another mailbox opened with read rights only: messages can be read and flagged, not moved or deleted. */
  readOnly?: boolean;
}

function isSearching(search: SearchQuery): boolean {
  return Object.values(search).some((v) => v !== undefined && v !== "" && v !== false);
}

/** Who a row is "from": the people in the conversation, or the recipients in Sent and Drafts. */
function people(row: ThreadRow, outgoing: boolean): string {
  if (outgoing) {
    const to = row.latest.to.map(displayName);
    return to.length > 0 ? `To: ${to.slice(0, 3).join(", ")}${to.length > 3 ? ` +${to.length - 3}` : ""}` : "No recipients yet";
  }
  const names: string[] = [];
  for (const m of [...row.messages].reverse()) {
    const name = displayName(m.from[0]);
    if (!names.includes(name)) names.push(name);
  }
  if (names.length <= 1) return names[0] ?? "Unknown sender";
  // In a conversation first names are enough to tell people apart.
  const short = names.map((n) => n.split(/[\s@]/)[0]!);
  return short.length > 3 ? `${short.slice(0, 2).join(", ")} … ${short[short.length - 1]}` : short.join(", ");
}

export function MessageList({ searchInput, ...props }: Props) {
  const { rows, selected, folder, search } = props;
  const toast = useToast();
  const [draft, setDraft] = useState(search.text ?? "");
  const [syncedText, setSyncedText] = useState(search.text ?? "");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [emptyError, setEmptyError] = useState("");

  // Keep the box in step when the search changes from elsewhere (back button, folder switch).
  if ((search.text ?? "") !== syncedText) {
    setSyncedText(search.text ?? "");
    setDraft(search.text ?? "");
  }

  const searching = isSearching(search);
  const allMail = searching && props.scope === "all";
  const outgoing = !allMail && (folder?.role === "sent" || folder?.role === "drafts");
  // delivery: one status icon per message in Sent.
  const showDelivery = !allMail && folder?.role === "sent";
  const deliveries = useSentStatuses(rows.map((r) => r.latest.messageId), showDelivery);
  // Another mailbox's folders carry its address, so its Inbox is not mistaken for the person's own.
  const folderNames = new Map(props.folders.map((f) => [f.path, folderLabel(f)]));
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedMessages = selectedRows.flatMap((r) => r.messages);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const first = props.total === 0 ? 0 : (props.page - 1) * props.pageSize + 1;
  const last = Math.min(props.total, props.page * props.pageSize);
  const folderName = folder?.name ?? props.folderPath;
  const canEmpty = (folder?.role === "trash" || folder?.role === "junk") && props.total > 0 && !searching;
  const searchPlaceholder = props.scope === "all" ? "Search all mail" : `Search in ${folderName}`;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    props.onSelect(next);
  };

  async function emptyFolder() {
    setEmptying(true);
    setEmptyError("");
    try {
      await api("/mailapi/folders/empty", { method: "POST", body: { path: props.folderPath } });
      setConfirmEmpty(false);
      toast(`${folderName} emptied.`);
      props.onEmptied();
    } catch (err) {
      setEmptyError(messageOf(err));
    } finally {
      setEmptying(false);
    }
  }

  const moveTargets = props.folders.filter((f) => f.selectable && f.path !== props.folderPath && f.role !== "drafts");

  return (
    <section
      id="message-list"
      aria-label={allMail ? "Search results from all mail" : `${folderName} messages`}
      className={cx("relative min-h-0 min-w-0 flex-col border-r border-line bg-surface", props.hidden ? "hidden md:flex" : "flex")}
    >
      {/* Search */}
      <form
        role="search"
        className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSearch({ ...search, text: draft.trim() || undefined }, { scope: props.scope, includeTrash: props.includeTrash });
        }}
      >
        <IconButton label="Show folders" onClick={props.onMenu} className="lg:hidden">
          <MenuIcon className="size-4" aria-hidden />
        </IconButton>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            ref={searchInput}
            type="search"
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") e.currentTarget.blur();
            }}
            className={cx(inputClass, "rounded-full border-line bg-blush pl-9 pr-9")}
          />
          <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 font-mono text-[0.65rem] text-muted lg:block">/</kbd>
        </div>
        <IconButton label="More search options" aria-expanded={filtersOpen} active={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
          <SlidersHorizontal className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Check for new mail" onClick={props.onRefresh}>
          <RefreshCw className={cx("size-4", props.refreshing && "animate-spin")} aria-hidden />
        </IconButton>
      </form>

      {filtersOpen && (
        <SearchFilters
          key={JSON.stringify(search)}
          search={search}
          text={draft}
          folderName={folderName}
          scope={props.scope}
          includeTrash={props.includeTrash}
          onApply={(next, scope) => {
            setFiltersOpen(false);
            props.onSearch(next, scope);
          }}
        />
      )}

      {/* Toolbar: either the folder title or the actions for the selection */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected ? true : selectedRows.length > 0 ? "mixed" : false}
          aria-label={allSelected ? "Clear selection" : "Select all on this page"}
          title={allSelected ? "Clear selection" : "Select all on this page"}
          disabled={rows.length === 0}
          onClick={() => props.onSelect(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
          className="mx-1.5 grid size-5 shrink-0 place-items-center rounded-md border border-line-strong text-white disabled:opacity-40 aria-checked:border-brand aria-checked:bg-brand aria-[checked=mixed]:border-brand aria-[checked=mixed]:bg-brand"
        >
          {allSelected ? <Check className="size-3.5" aria-hidden /> : selectedRows.length > 0 ? <span className="h-0.5 w-2.5 rounded bg-white" /> : null}
        </button>

        {selectedRows.length > 0 ? (
          <>
            <p className="mr-auto truncate text-sm font-semibold" aria-live="polite">
              {selectedRows.length} selected
            </p>
            <IconButton label="Archive" shortcut="E" onClick={() => void props.onAct("archive", selectedMessages)} disabled={folder?.role === "archive" || props.readOnly}>
              <Archive className="size-4" aria-hidden />
            </IconButton>
            <IconButton label={folder?.role === "trash" ? "Delete for good" : "Delete"} shortcut="#" onClick={() => void props.onAct("delete", selectedMessages)} disabled={props.readOnly}>
              <Trash2 className="size-4" aria-hidden />
            </IconButton>
            {selectedRows.some((r) => r.unread) ? (
              <IconButton label="Mark as read" shortcut="Shift+I" onClick={() => void props.onAct("read", selectedMessages)}>
                <MailOpen className="size-4" aria-hidden />
              </IconButton>
            ) : (
              <IconButton label="Mark as unread" shortcut="Shift+U" onClick={() => void props.onAct("unread", selectedMessages)}>
                <Mail className="size-4" aria-hidden />
              </IconButton>
            )}
            <IconButton
              label={selectedRows.every((r) => r.flagged) ? "Remove star" : "Star"}
              shortcut="S"
              onClick={() => void props.onAct(selectedRows.every((r) => r.flagged) ? "unflag" : "flag", selectedMessages)}
            >
              <Star className={cx("size-4", selectedRows.every((r) => r.flagged) && "fill-sun text-sun")} aria-hidden />
            </IconButton>
            <Menu
              label="Move to folder"
              heading="Move to"
              icon={<FolderInput className="size-4" aria-hidden />}
              items={moveTargets.map((f) => {
                const Icon = folderIcon(f);
                return { label: folderLabel(f), icon: <Icon className="size-4" aria-hidden />, onSelect: () => void props.onAct("move", selectedMessages, f.path), disabled: props.readOnly };
              })}
            />
            <IconButton label="Clear selection" onClick={() => props.onSelect(new Set())}>
              <X className="size-4" aria-hidden />
            </IconButton>
          </>
        ) : (
          <>
            <h1 className="heading truncate text-base">{searching ? "Search results" : folderName}</h1>
            {!props.loading && (
              <span className="mr-auto shrink-0 text-xs tabular-nums text-muted">
                {searching ? `${props.total} found` : folder && folder.unread > 0 ? `${folder.unread} unread` : ""}
              </span>
            )}
            {searching && (
              <Button variant="ghost" className="ml-auto h-8 px-3 text-xs" onClick={() => props.onSearch({}, { scope: "folder", includeTrash: false })}>
                <X className="size-3.5" aria-hidden /> Clear search
              </Button>
            )}
            {canEmpty && (
              <Button variant="ghost" className="ml-auto h-8 px-3 text-xs text-[var(--danger)]" onClick={() => setConfirmEmpty(true)}>
                <Trash2 className="size-3.5" aria-hidden /> Empty {folderName}
              </Button>
            )}
          </>
        )}
      </div>

      {searching && (
        <ScopeToggle
          folderName={folderName}
          scope={props.scope}
          includeTrash={props.includeTrash}
          truncated={props.truncated}
          onChange={(scope, includeTrash) => props.onSearch(search, { scope, includeTrash })}
        />
      )}

      {/* Messages */}
      <div className="pane-scroll min-h-0 flex-1" aria-busy={props.loading}>
        {props.error && rows.length > 0 && (
          <div role="alert" className="flex items-center gap-2 border-b border-line bg-sun-tint px-3 py-2 text-xs">
            <span className="mr-auto">Could not check for new mail. {props.error}</span>
            <button type="button" className="font-semibold underline" onClick={props.onRefresh}>
              Try again
            </button>
          </div>
        )}
        {props.loading ? (
          <ul aria-label="Loading messages">
            {Array.from({ length: 8 }, (_v, i) => (
              <li key={i} className="flex gap-3 border-b border-line px-3 py-3">
                <div className="skeleton size-8 !rounded-full" />
                <div className="grid flex-1 gap-2">
                  <div className="skeleton h-3.5" style={{ width: `${35 + ((i * 17) % 30)}%` }} />
                  <div className="skeleton h-3" style={{ width: `${60 + ((i * 11) % 30)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        ) : props.error && rows.length === 0 ? (
          <ErrorState message={props.error} onRetry={props.onRefresh} />
        ) : rows.length === 0 ? (
          searching ? (
            <EmptyState icon={<SearchX className="size-5" aria-hidden />} title="No messages match">
              {allMail ? (
                <p>Nothing in your mail matches that search{props.includeTrash ? "" : " (Trash and Junk were not searched)"}. Try fewer words.</p>
              ) : (
                <p>Nothing in {folderName} matches that search. Try fewer words, or search all mail.</p>
              )}
            </EmptyState>
          ) : (
            <EmptyState icon={<Inbox className="size-5" aria-hidden />} title={`${folderName} is empty`}>
              <p>{folder?.role === "inbox" ? "New mail will show up here." : "Nothing has been put here yet."}</p>
            </EmptyState>
          )
        ) : (
          <ul>
            {rows.map((row) => {
              const isSelected = selected.has(row.id);
              const isOpen = row.messages.some((m) => m.uid === props.openUid && m.folder === props.openFolder);
              const inFolders = allMail ? [...new Set(row.messages.map((x) => x.folder))] : [];
              const who = people(row, outgoing);
              const m = row.latest;
              return (
                <li
                  key={row.id}
                  id={`row-${row.id}`}
                  className={cx(
                    "relative flex items-start gap-2.5 border-b border-line px-3 py-2.5 [[data-density=compact]_&]:py-1.5",
                    isOpen ? "bg-blush" : isSelected ? "bg-brand-tint" : "hover:bg-blush/60",
                    props.cursor === row.id && "ring-1 ring-inset ring-brand/40",
                  )}
                >
                  {isOpen && <span className="absolute inset-y-0 left-0 w-[3px] bg-brand" aria-hidden />}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isSelected}
                    aria-label={`Select conversation from ${who}`}
                    onClick={() => toggle(row.id)}
                    className="group/select relative mt-0.5 shrink-0 rounded-full"
                  >
                    <Avatar name={outgoing ? displayName(m.to[0]) : displayName(m.from[0])} seed={(outgoing ? m.to[0]?.address : m.from[0]?.address) ?? ""} className={cx("size-8 text-[0.65rem]", isSelected && "invisible")} />
                    <span
                      className={cx(
                        "absolute inset-0 place-items-center rounded-full border-2",
                        isSelected ? "grid border-brand bg-brand text-white" : "hidden border-line-strong bg-surface text-transparent group-hover/select:grid group-focus-visible/select:grid",
                      )}
                    >
                      <Check className="size-4" aria-hidden />
                    </span>
                  </button>

                  <button type="button" onClick={() => props.onOpen(row)} aria-current={isOpen ? "true" : undefined} className="min-w-0 flex-1 text-left">
                    <span className="flex items-center gap-2">
                      <span className={cx("truncate text-sm", row.unread ? "font-bold" : "font-medium")}>{who}</span>
                      {row.messages.length > 1 && (
                        <span className="shrink-0 rounded-full bg-blush px-1.5 text-[0.7rem] tabular-nums text-muted" title={`${row.messages.length} messages in this conversation`}>
                          {row.messages.length}
                        </span>
                      )}
                      {row.unread && (
                        <>
                          <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden />
                          <span className="sr-only">Unread.</span>
                        </>
                      )}
                      {showDelivery && (
                        <span className="ml-auto">
                          <SentBadgeIcon item={deliveries.get(m.messageId)} />
                        </span>
                      )}
                      <time dateTime={m.date} className={cx("shrink-0 text-[0.7rem] tabular-nums text-muted", !showDelivery && "ml-auto")}>
                        {shortDate(m.date)}
                      </time>
                    </span>
                    <span className={cx("block truncate text-[0.82rem]", row.unread && "font-semibold")}>{m.subject || "(no subject)"}</span>
                    {inFolders.length > 0 && (
                      <span className="mt-0.5 flex flex-wrap gap-1">
                        <span className="sr-only">In </span>
                        {inFolders.map((path) => (
                          <span key={path} className="rounded-md bg-brand-tint px-1.5 text-[0.68rem] font-medium text-brand-text">
                            {folderNames.get(path) ?? path}
                          </span>
                        ))}
                      </span>
                    )}
                    <span className="flex items-center gap-1.5 text-xs text-muted [[data-density=compact]_&]:hidden">
                      {row.hasAttachments && (
                        <>
                          <Paperclip className="size-3 shrink-0" aria-hidden />
                          <span className="sr-only">Has attachments.</span>
                        </>
                      )}
                      <span className="truncate">{m.preview || " "}</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={row.flagged}
                    aria-label={row.flagged ? "Remove star" : "Star"}
                    title={row.flagged ? "Remove star" : "Star"}
                    onClick={() => void props.onAct(row.flagged ? "unflag" : "flag", row.flagged ? row.messages.filter((x) => x.flags.flagged) : [row.latest])}
                    className={cx("mt-5 grid size-7 shrink-0 place-items-center rounded-full hover:bg-blush [[data-density=compact]_&]:mt-3", row.flagged ? "text-sun" : "text-muted/50 hover:text-muted")}
                  >
                    <Star className={cx("size-4", row.flagged && "fill-sun")} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Pages */}
      {props.total > props.pageSize && (
        <nav aria-label="Pages" className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-2 text-xs text-muted">
          <span className="mr-auto px-1.5 tabular-nums">
            {first}–{last} of {props.total}
          </span>
          <IconButton label="Newer messages" disabled={props.page <= 1} onClick={() => props.onPage(props.page - 1)}>
            <ChevronLeft className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Older messages" disabled={last >= props.total} onClick={() => props.onPage(props.page + 1)}>
            <ChevronRight className="size-4" aria-hidden />
          </IconButton>
        </nav>
      )}

      <Button variant="brand" onClick={props.onCompose} aria-label="Compose" className="absolute bottom-4 right-4 size-14 !rounded-2xl !p-0 shadow-lift lg:hidden">
        <PenLine className="size-5" aria-hidden />
      </Button>

      <ConfirmDialog
        open={confirmEmpty}
        danger
        busy={emptying}
        title={`Empty ${folderName}?`}
        confirmLabel={`Delete ${messageCount(props.total)}`}
        onClose={() => setConfirmEmpty(false)}
        onConfirm={() => void emptyFolder()}
      >
        <p>
          {props.total === 1 ? `The 1 message in ${folderName}` : `All ${messageCount(props.total)} in ${folderName}`} will be deleted for good. This cannot be
          undone.
        </p>
        <div className="mt-3">
          <InlineError>{emptyError}</InlineError>
        </div>
      </ConfirmDialog>
    </section>
  );
}

function SearchFilters({
  search,
  text,
  folderName,
  scope: initialScope,
  includeTrash: initialTrash,
  onApply,
}: {
  search: SearchQuery;
  text: string;
  folderName: string;
  scope: SearchScope;
  includeTrash: boolean;
  onApply: (search: SearchQuery, scope: { scope: SearchScope; includeTrash: boolean }) => void;
}) {
  const [form, setForm] = useState<SearchQuery>(search);
  const [scope, setScope] = useState<SearchScope>(initialScope);
  const [includeTrash, setIncludeTrash] = useState(initialTrash);
  const set = (patch: Partial<SearchQuery>) => setForm((f) => ({ ...f, ...patch }));
  const field = (key: "from" | "to" | "subject" | "body", label: string, placeholder: string) => (
    <label className="grid gap-1 text-xs font-semibold">
      {label}
      <input value={form[key] ?? ""} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value || undefined })} className={cx(inputClass, "h-9 font-normal")} />
    </label>
  );
  const invalidRange = !!form.since && !!form.before && form.since > form.before;

  return (
    <form
      aria-label="More search options"
      className="rise grid shrink-0 gap-3 border-b border-line bg-blush/60 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalidRange) onApply({ ...form, text: text.trim() || undefined }, { scope, includeTrash });
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        {field("from", "From", "Name or address")}
        {field("to", "To", "Name or address")}
        {field("subject", "Subject contains", "Words in the subject")}
        {field("body", "Message contains", "Words in the message")}
        <label className="grid gap-1 text-xs font-semibold">
          From date
          <input type="date" value={form.since ?? ""} max={form.before} onChange={(e) => set({ since: e.target.value || undefined })} className={cx(inputClass, "h-9 font-normal")} />
        </label>
        <label className="grid gap-1 text-xs font-semibold">
          To date
          <input type="date" value={form.before ?? ""} min={form.since} onChange={(e) => set({ before: e.target.value || undefined })} className={cx(inputClass, "h-9 font-normal")} />
        </label>
      </div>
      {invalidRange && <InlineError>The first date is after the second. Swap them to search.</InlineError>}
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <legend className="mb-1 text-xs font-semibold">Search in</legend>
        <label className="inline-flex items-center gap-2">
          <input type="radio" name="search-scope" checked={scope === "folder"} onChange={() => setScope("folder")} className="size-4 accent-[var(--brand)]" />
          {folderName}
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="radio" name="search-scope" checked={scope === "all"} onChange={() => setScope("all")} className="size-4 accent-[var(--brand)]" />
          All mail
        </label>
        {scope === "all" && (
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={includeTrash} onChange={(e) => setIncludeTrash(e.target.checked)} className="size-4 accent-[var(--brand)]" />
            Include Trash and Junk
          </label>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={!!form.unread} onChange={(e) => set({ unread: e.target.checked || undefined })} className="size-4 accent-[var(--brand)]" />
          Unread only
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={!!form.flagged} onChange={(e) => set({ flagged: e.target.checked || undefined })} className="size-4 accent-[var(--brand)]" />
          Starred only
        </label>
        <Button type="submit" variant="primary" className="ml-auto h-9" disabled={invalidRange}>
          Search
        </Button>
      </div>
    </form>
  );
}
