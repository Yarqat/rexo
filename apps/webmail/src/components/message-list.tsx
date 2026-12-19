"use client";

import {
  AlarmClock,
  Archive,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Search,
  SearchX,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { groupByDay } from "@/lib/client/day-groups";
import { folderLabel, messageCount, type ThreadRow } from "@/lib/client/format";
import { parseKey } from "@/lib/client/mail-api";
import { trackingBadge, type Label, type ListFilter, type SearchTerm, type TrackingSummary } from "@/lib/client/mail-types";
import { formatSearch, parseSearch, SEARCH_HINTS, termLabel } from "@/lib/client/search-syntax";
import type { Folder, MessageAction, MessageSummary, SearchQuery } from "@/lib/shared/types";
import { useSentStatuses } from "./delivery/delivery-status";
import { folderIcon } from "./folder-rail";
import { LabelDot, LabelMenu } from "./labels";
import type { SearchScope } from "./mail-app";
import { MessageRow, people, type RowContext } from "./message-row";
import { ScopeToggle } from "./search-scope/scope-toggle";
import { SnoozeMenu } from "./snooze-menu";
import { Button, ConfirmDialog, cx, EmptyState, ErrorState, IconButton, InlineError, inputClass, Kbd, Menu, ModKey, useToast } from "./ui";

interface Props {
  /** Visibility classes from the layout: "flex", "hidden" or "hidden md:flex". */
  display: string;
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
  onToggleRow: (id: string, shift: boolean) => void;
  onSelect: (selected: Set<string>) => void;
  onOpen: (row: ThreadRow) => void;
  onAct: (action: MessageAction, messages: MessageSummary[], target?: string) => Promise<void>;
  onSearch: (search: SearchQuery, scope?: { scope: SearchScope; includeTrash: boolean }) => void;
  onPage: (page: number) => void;
  onRefresh: () => void;
  onMenu: () => void;
  onCompose: () => void;
  onEmptied: () => void;
  onPalette: () => void;
  /** Another mailbox opened with read rights only: messages can be read and flagged, not moved or deleted. */
  readOnly?: boolean;
  // --- labels, filters, snooze ---
  labels: Label[];
  filter: ListFilter | null;
  onFilter: (filter: ListFilter | null) => void;
  counts: { needsReply: number | null; pinned: number | null; tracked: number | null };
  snoozedView: boolean;
  /** Snooze works in the person's own mailbox only. */
  canSnooze: boolean;
  leaving: Set<string>;
  onSnooze: (messages: MessageSummary[], until: Date) => void;
  onUnsnooze: (messages: MessageSummary[]) => void;
  onLabel: (messages: MessageSummary[], label: Label, add: boolean) => void;
  onCreateLabel: (then?: (label: Label) => void) => void;
  dateFormat: "relative" | "absolute";
  /** Words to mark with the highlighter. */
  terms: string[];
  tips: React.ReactNode;
  style?: React.CSSProperties;
}

function isSearching(search: SearchQuery): boolean {
  return Object.values(search).some((v) => v !== undefined && v !== "" && v !== false);
}

const FILTERS: Array<{ id: ListFilter | null; label: string; icon?: typeof Star }> = [
  { id: null, label: "All" },
  { id: "unread", label: "Unread" },
  { id: "flagged", label: "Starred", icon: Star },
  { id: "attachments", label: "Files" },
  { id: "newsletters", label: "Newsletters" },
];

export function MessageList({ searchInput, ...props }: Props) {
  const { rows, selected, folder, search } = props;
  const toast = useToast();
  const [draft, setDraft] = useState(search.text ?? "");
  const [syncedText, setSyncedText] = useState(search.text ?? "");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [emptyError, setEmptyError] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [swipeSnooze, setSwipeSnooze] = useState<ThreadRow | null>(null);

  // Keep the box in step when the search changes from elsewhere (back button, folder switch).
  if ((search.text ?? "") !== syncedText) {
    setSyncedText(search.text ?? "");
    setDraft(search.text ?? "");
  }

  const searching = isSearching(search);
  const allMail = searching && props.scope === "all";
  const role = folder?.role;
  const outgoing = !allMail && (role === "sent" || role === "drafts");
  const showDelivery = !allMail && role === "sent";
  const deliveries = useSentStatuses(rows.map((r) => r.latest.messageId), showDelivery);
  // Opens and clicks for the Sent list, one request per page.
  const trackIds = showDelivery ? rows.map((r) => r.latest.messageId).filter(Boolean).slice(0, 100) : [];
  const tracking = useSWR<{ items: TrackingSummary[] }, ApiError>(trackIds.length > 0 ? `/mailapi/tracking?messageIds=${trackIds.map(encodeURIComponent).join(",")}` : null, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const trackBy = useMemo(() => new Map((tracking.data?.items ?? []).map((t) => [t.messageId, trackingBadge(t)])), [tracking.data]);

  // The search's words as chips. The server's reading wins; the browser's shows at once.
  const query = search.text ?? "";
  const parsed = useSWR<{ terms: SearchTerm[] }, ApiError>(query ? parseKey(query) : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false, keepPreviousData: true });
  const terms = query ? (parsed.data?.terms ?? parseSearch(query)) : [];

  const folderNames = new Map(props.folders.map((f) => [f.path, folderLabel(f)]));
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedMessages = selectedRows.flatMap((r) => r.messages);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const first = props.total === 0 ? 0 : (props.page - 1) * props.pageSize + 1;
  const last = Math.min(props.total, props.page * props.pageSize);
  const folderName = folder?.name ?? props.folderPath;
  const canEmpty = (role === "trash" || role === "junk") && props.total > 0 && !searching;
  const searchPlaceholder = props.scope === "all" ? "Search all mail" : `Search ${folderName}`;
  const moveTargets = props.folders.filter((f) => f.selectable && f.path !== props.folderPath && f.role !== "drafts");

  const ctx: RowContext = {
    outgoing,
    allMail,
    showDelivery,
    snoozedView: props.snoozedView,
    canSnooze: props.canSnooze,
    readOnly: !!props.readOnly,
    isTrash: role === "trash",
    isArchive: role === "archive",
    labels: props.labels,
    terms: props.terms,
    dateFormat: props.dateFormat,
    folderNames,
  };

  // Pinned conversations come first from the server; they get their own heading, then the days.
  const pinned = rows.filter((r) => r.pinned && !searching);
  const rest = rows.filter((r) => !(r.pinned && !searching));
  // Snoozed mail is listed by when it comes back, soonest first.
  const groups = props.snoozedView
    ? [{ key: "returning", label: "Coming back", items: [...rows].sort((a, b) => (a.latest.snoozedUntil ?? "").localeCompare(b.latest.snoozedUntil ?? "")) }]
    : [...(pinned.length > 0 ? [{ key: "pinned", label: "Pinned", items: pinned }] : []), ...groupByDay(rest, (r) => r.latest.date)];

  const appliedLabels = (messages: MessageSummary[]) => {
    const map = new Map<string, "all" | "some">();
    for (const l of props.labels) {
      const n = messages.filter((m) => m.labels?.includes(l.id)).length;
      if (n > 0) map.set(l.id, n === messages.length ? "all" : "some");
    }
    return map;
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

  const submitSearch = (text: string) => props.onSearch({ ...search, text: text.trim() || undefined }, { scope: props.scope, includeTrash: props.includeTrash });

  const statusChips: Array<{ id: ListFilter; label: string; count: number | null; icon: typeof Star }> = [];
  if (!outgoing && !props.snoozedView) statusChips.push({ id: "needs-reply", label: "Needs reply", count: props.counts.needsReply, icon: MailOpen });
  if (!props.snoozedView) statusChips.push({ id: "pinned", label: "Pinned", count: props.counts.pinned, icon: Pin });
  if (role === "sent") statusChips.push({ id: "tracked", label: "Tracked", count: props.counts.tracked, icon: MailOpen });

  return (
    <section
      id="message-list"
      aria-label={allMail ? "Search results from all mail" : `${folderName} messages`}
      className={cx("panel relative min-h-0 min-w-0 flex-col overflow-hidden", props.display)}
      style={props.style}
    >
      {/* Search */}
      <div className="shrink-0 px-3 pt-3 md:px-4">
        <form
          role="search"
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            submitSearch(draft);
          }}
        >
          <IconButton label="Show folders" onClick={props.onMenu} className="lg:hidden">
            <MenuIcon className="size-4" aria-hidden />
          </IconButton>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input
              ref={searchInput}
              type="search"
              aria-label={searchPlaceholder}
              aria-describedby="search-hints"
              placeholder={searchPlaceholder}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.blur();
              }}
              className={cx(inputClass, "h-10 rounded-full border-transparent bg-blush pl-10 pr-24 focus:bg-surface")}
            />
            <button
              type="button"
              onClick={props.onPalette}
              className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-1 rounded-full px-2 py-1 text-xs text-muted hover:bg-surface hover:text-ink md:flex"
              title="Open the command menu"
            >
              <ModKey />
              <Kbd>K</Kbd>
            </button>
          </div>
          <IconButton label="More search options" aria-expanded={filtersOpen} active={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
            <SlidersHorizontal className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Check for new mail" onClick={props.onRefresh} className="max-md:hidden">
            <RefreshCw className={cx("size-4", props.refreshing && "animate-spin motion-reduce:animate-none")} aria-hidden />
          </IconButton>
        </form>
        <div id="search-hints" className={cx("flex-wrap gap-1.5 px-1 pt-2 text-xs text-muted", searchFocused && !draft ? "flex" : "sr-only")}>
          <span className="mr-0.5">Try</span>
          {SEARCH_HINTS.map((h) => (
            <button
              key={h.example}
              type="button"
              // Keeps focus in the box, so the hint row stays open while it is used.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setDraft((d) => `${d}${d && !d.endsWith(" ") ? " " : ""}${h.example.replace(/^-word$/, "-")}${h.example.endsWith(":") ? "" : " "}`)}
              className="rounded-md bg-blush px-1.5 py-0.5 font-mono text-[0.7rem] text-ink hover:bg-brand-tint"
              title={h.does}
            >
              {h.example}
            </button>
          ))}
        </div>
      </div>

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

      {/* Title, or the actions for the selection */}
      <div className="flex h-14 shrink-0 items-center gap-1 px-3 md:px-4">
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected ? true : selectedRows.length > 0 ? "mixed" : false}
          aria-label={allSelected ? "Clear selection" : "Select all on this page"}
          title={allSelected ? "Clear selection" : "Select all on this page"}
          disabled={rows.length === 0}
          onClick={() => props.onSelect(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
          className={cx(
            "mr-2 grid size-5 shrink-0 place-items-center rounded-md border border-line-strong text-white disabled:opacity-40 aria-checked:border-brand aria-checked:bg-brand aria-[checked=mixed]:border-brand aria-[checked=mixed]:bg-brand",
            selectedRows.length === 0 && "max-md:hidden",
          )}
        >
          {allSelected ? <Check className="size-3.5" aria-hidden /> : selectedRows.length > 0 ? <span className="h-0.5 w-2.5 rounded bg-white" /> : null}
        </button>

        {selectedRows.length > 0 ? (
          <div role="toolbar" aria-label="Selected conversations" className="fade-in flex min-w-0 flex-1 items-center gap-0.5">
            <p className="mr-auto shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums" aria-live="polite">
              {selectedRows.length} selected
            </p>
            {props.snoozedView ? (
              <IconButton label="Return to inbox now" onClick={() => props.onUnsnooze(selectedMessages)} disabled={props.readOnly}>
                <Inbox className="size-4" aria-hidden />
              </IconButton>
            ) : (
              <IconButton label="Archive" shortcut="E" onClick={() => void props.onAct("archive", selectedMessages)} disabled={role === "archive" || props.readOnly}>
                <Archive className="size-4" aria-hidden />
              </IconButton>
            )}
            <IconButton label={role === "trash" ? "Delete for good" : "Delete"} shortcut="#" onClick={() => void props.onAct("delete", selectedMessages)} disabled={props.readOnly}>
              <Trash2 className="size-4" aria-hidden />
            </IconButton>
            {!props.snoozedView && !outgoing && !props.readOnly && props.canSnooze && <SnoozeMenu onSnooze={(until) => props.onSnooze(selectedMessages, until)} />}
            <LabelMenu labels={props.labels} applied={appliedLabels(selectedMessages)} onToggle={(label, add) => props.onLabel(selectedMessages, label, add)} onCreate={() => props.onCreateLabel()} disabled={props.readOnly} />
            <Menu
              label="Move to folder"
              heading="Move to"
              icon={<FolderInput className="size-4" aria-hidden />}
              items={moveTargets.map((f) => {
                const Icon = folderIcon(f);
                return { label: folderLabel(f), icon: <Icon className="size-4" aria-hidden />, onSelect: () => void props.onAct("move", selectedMessages, f.path), disabled: props.readOnly };
              })}
            />
            <Menu
              label="More actions for the selection"
              icon={<MoreHorizontal className="size-4" aria-hidden />}
              items={[
                selectedRows.some((r) => r.unread)
                  ? { label: "Mark as read", hint: "Shift+I", icon: <MailOpen className="size-4" aria-hidden />, onSelect: () => void props.onAct("read", selectedMessages) }
                  : { label: "Mark as unread", hint: "Shift+U", icon: <Mail className="size-4" aria-hidden />, onSelect: () => void props.onAct("unread", selectedMessages) },
                selectedRows.every((r) => r.flagged)
                  ? { label: "Remove star", hint: "S", icon: <Star className="size-4" aria-hidden />, onSelect: () => void props.onAct("unflag", selectedMessages) }
                  : { label: "Star", hint: "S", icon: <Star className="size-4" aria-hidden />, onSelect: () => void props.onAct("flag", selectedMessages) },
                selectedRows.every((r) => r.pinned)
                  ? { label: "Unpin", icon: <Pin className="size-4" aria-hidden />, onSelect: () => void props.onAct("unpin", selectedMessages) }
                  : { label: "Pin to the top", icon: <Pin className="size-4" aria-hidden />, onSelect: () => void props.onAct("pin", selectedMessages) },
              ]}
            />
            <IconButton label="Clear selection" onClick={() => props.onSelect(new Set())}>
              <X className="size-4" aria-hidden />
            </IconButton>
          </div>
        ) : (
          <>
            <div className="min-w-0">
              <h1 className="heading truncate text-[1.35rem] leading-tight">{searching ? "Search results" : folderName}</h1>
            </div>
            {!props.loading && (
              <span className="ml-2 mr-auto shrink-0 pt-1 text-sm tabular-nums text-muted">
                {searching ? `${props.total} found` : props.snoozedView ? (props.total > 0 ? `${props.total} waiting` : "") : folder && folder.unread > 0 ? `${folder.unread} unread` : ""}
              </span>
            )}
            {props.loading && <span className="mr-auto" />}
            {searching && (
              <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => props.onSearch({}, { scope: "folder", includeTrash: false })}>
                <X className="size-3.5" aria-hidden /> Clear search
              </Button>
            )}
            {canEmpty && (
              <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => setConfirmEmpty(true)}>
                <Trash2 className="size-3.5" aria-hidden /> Empty {folderName}
              </Button>
            )}
          </>
        )}
      </div>

      {/* Search words as chips, each removable */}
      {terms.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2" aria-label="Search words">
          {terms.map((term, i) => (
            <span key={`${term.field}:${term.value}:${i}`} className="inline-flex h-7 items-center gap-1 rounded-full bg-sun-tint pl-2.5 pr-1 text-xs font-medium text-sun-ink">
              {termLabel(term)}
              <button
                type="button"
                aria-label={`Remove "${termLabel(term)}" from the search`}
                onClick={() => {
                  const next = terms.filter((_t, j) => j !== i);
                  submitSearch(formatSearch(next));
                }}
                className="grid size-5 place-items-center rounded-full hover:bg-surface/70"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}

      {searching && (
        <ScopeToggle
          folderName={folderName}
          scope={props.scope}
          includeTrash={props.includeTrash}
          truncated={props.truncated}
          onChange={(scope, includeTrash) => props.onSearch(search, { scope, includeTrash })}
        />
      )}

      {/* Filters and status chips */}
      {!searching && (
        <div
          className="pane-scroll flex shrink-0 gap-1.5 overflow-x-auto px-3 pb-2.5 [mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] [scrollbar-width:none] md:px-4"
          role="toolbar"
          aria-label="Show only"
        >
          {FILTERS.filter((f) => !((props.snoozedView || outgoing) && f.id === "newsletters") && !(outgoing && f.id === "unread")).map((f) => (
            <FilterChip key={f.id ?? "all"} active={props.filter === f.id} onClick={() => props.onFilter(f.id)}>
              {f.label}
            </FilterChip>
          ))}
          {statusChips.map((c) => (
            <FilterChip key={c.id} active={props.filter === c.id} onClick={() => props.onFilter(props.filter === c.id ? null : c.id)}>
              {c.label}
              <span className={cx("min-w-4 rounded-full px-1 text-center text-[0.68rem] tabular-nums", props.filter === c.id ? "bg-bg/20" : "bg-blush")}>{c.count ?? "·"}</span>
            </FilterChip>
          ))}
          {props.labels.length > 0 && <span className="mx-0.5 w-px shrink-0 self-stretch bg-line" aria-hidden />}
          {props.labels.map((l) => {
            const id = `labels:${l.id}` as ListFilter;
            return (
              <FilterChip key={l.id} active={props.filter === id} onClick={() => props.onFilter(props.filter === id ? null : id)}>
                <LabelDot color={l.color} className="size-2" />
                {l.name}
              </FilterChip>
            );
          })}
        </div>
      )}

      {/* Messages */}
      <div className="pane-scroll min-h-0 flex-1 pb-24 md:pb-3" aria-busy={props.loading}>
        {props.tips}
        {props.error && rows.length > 0 && (
          <div role="alert" className="mx-3 mb-2 flex items-center gap-2 rounded-xl bg-sun-tint px-3 py-2 text-xs">
            <span className="mr-auto">Could not check for new mail. {props.error}</span>
            <button type="button" className="font-semibold underline" onClick={props.onRefresh}>
              Try again
            </button>
          </div>
        )}
        {props.loading ? (
          <ul aria-label="Loading messages" className="px-2">
            {Array.from({ length: 9 }, (_v, i) => (
              <li key={i} className="flex gap-3 rounded-2xl px-2.5 py-3 [[data-density=compact]_&]:py-1.5">
                <div className="skeleton size-9 shrink-0 !rounded-full [[data-density=compact]_&]:size-7" />
                <div className="grid flex-1 gap-2 py-0.5">
                  <div className="flex justify-between gap-6">
                    <div className="skeleton h-3.5" style={{ width: `${30 + ((i * 17) % 30)}%` }} />
                    <div className="skeleton h-3 w-10" />
                  </div>
                  <div className="skeleton h-3" style={{ width: `${55 + ((i * 11) % 35)}%` }} />
                  <div className="skeleton h-3 [[data-density=compact]_&]:hidden" style={{ width: `${70 + ((i * 7) % 25)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        ) : props.error && rows.length === 0 ? (
          <ErrorState message={props.error} onRetry={props.onRefresh} />
        ) : rows.length === 0 ? (
          <ListEmpty searching={searching} allMail={allMail} includeTrash={props.includeTrash} folder={folder} folderName={folderName} filter={props.filter} snoozedView={props.snoozedView} onClearFilter={() => props.onFilter(null)} onSearchAll={() => props.onSearch(search, { scope: "all", includeTrash: false })} onCompose={props.onCompose} />
        ) : (
          <div>
            {groups.map((group) => {
              const isCollapsed = collapsed.has(group.key);
              const unread = group.items.filter((r) => r.unread).length;
              return (
                <section key={group.key} aria-label={group.label}>
                  <h2 className="day-heading px-3 md:px-4">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsed((s) => {
                          const next = new Set(s);
                          if (next.has(group.key)) next.delete(group.key);
                          else next.add(group.key);
                          return next;
                        })
                      }
                      className="flex w-full items-center gap-1.5 rounded-lg py-2 text-left text-xs font-semibold text-muted hover:text-ink"
                    >
                      {group.key === "pinned" && <Pin className="size-3" aria-hidden />}
                      <span>{group.label}</span>
                      <span className="font-normal tabular-nums">
                        {group.items.length}
                        {unread > 0 && <span className="text-brand-text"> · {unread} unread</span>}
                      </span>
                      <ChevronDown className={cx("ml-auto size-3.5 transition-transform", isCollapsed && "-rotate-90")} aria-hidden />
                    </button>
                  </h2>
                  {!isCollapsed && (
                    <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
                      {group.items.map((row) => (
                        <MessageRow
                          key={row.id}
                          row={row}
                          ctx={ctx}
                          selected={selected.has(row.id)}
                          open={row.messages.some((m) => m.uid === props.openUid && m.folder === props.openFolder)}
                          cursor={props.cursor === row.id}
                          leaving={props.leaving.has(row.id)}
                          delivery={deliveries.get(row.latest.messageId)}
                          tracking={showDelivery ? trackBy.get(row.latest.messageId) : null}
                          onToggle={(shift) => props.onToggleRow(row.id, shift)}
                          onOpen={() => props.onOpen(row)}
                          onAct={(action, messages) => void props.onAct(action, messages)}
                          onSnooze={(until) => props.onSnooze(row.messages, until)}
                          onUnsnooze={() => props.onUnsnooze(row.messages)}
                          onSwipeSnooze={() => setSwipeSnooze(row)}
                          dragIds={() => {
                            const source = selected.has(row.id) ? selectedRows : [row];
                            return source.flatMap((r) => r.messages.map((m) => ({ folder: m.folder, uid: m.uid })));
                          }}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {/* Pages */}
      {props.total > props.pageSize && (
        <nav aria-label="Pages" className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-3 text-xs text-muted max-md:mb-16">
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

      {/* The snooze sheet a left swipe opens on a phone */}
      {swipeSnooze && (
        <div className="md:hidden">
          <SnoozeMenu
            open
            onOpenChange={(o) => !o && setSwipeSnooze(null)}
            onSnooze={(until) => {
              const row = swipeSnooze;
              setSwipeSnooze(null);
              props.onSnooze(row.messages, until);
            }}
            trigger={() => <span className="sr-only">Snooze {people(swipeSnooze, outgoing)}</span>}
          />
        </div>
      )}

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


function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[0.8rem] font-medium transition-colors",
        active ? "bg-ink text-bg" : "border border-line text-ink/80 hover:border-line-strong hover:bg-blush",
      )}
    >
      {children}
    </button>
  );
}

function ListEmpty({
  searching,
  allMail,
  includeTrash,
  folder,
  folderName,
  filter,
  snoozedView,
  onClearFilter,
  onSearchAll,
  onCompose,
}: {
  searching: boolean;
  allMail: boolean;
  includeTrash: boolean;
  folder: Folder | undefined;
  folderName: string;
  filter: ListFilter | null;
  snoozedView: boolean;
  onClearFilter: () => void;
  onSearchAll: () => void;
  onCompose: () => void;
}) {
  if (searching) {
    return (
      <EmptyState icon={<SearchX className="size-5" aria-hidden />} title="No messages match">
        {allMail ? (
          <p>Nothing in your mail matches that search{includeTrash ? "" : " (Trash and Junk were not searched)"}. Try fewer words, or remove a chip above.</p>
        ) : (
          <>
            <p>Nothing in {folderName} matches. Try fewer words, or look everywhere.</p>
            <Button className="mt-3" onClick={onSearchAll}>
              <Search className="size-4" aria-hidden /> Search all mail
            </Button>
          </>
        )}
      </EmptyState>
    );
  }
  if (filter) {
    const what: Record<string, string> = {
      unread: "No unread mail here. You are up to date.",
      flagged: "Nothing starred here. Press S on a message to star it.",
      attachments: "No messages with files here.",
      newsletters: "No newsletters here.",
      "needs-reply": "Nothing is waiting for your reply from the last two weeks.",
      pinned: "Nothing pinned. Pin a conversation to keep it at the top.",
      tracked: "None of your sent messages are tracked.",
    };
    return (
      <EmptyState icon={<Check className="size-5" aria-hidden />} title={what[filter] ? "Nothing to show" : "No messages with this label"}>
        <p>{what[filter] ?? "Apply the label from a message's Label menu, or drag messages onto it."}</p>
        <Button className="mt-3" onClick={onClearFilter}>
          Show all messages
        </Button>
      </EmptyState>
    );
  }
  if (snoozedView) {
    return (
      <EmptyState icon={<AlarmClock className="size-5" aria-hidden />} title="Nothing snoozed">
        <p>Snooze a message to clear it from the inbox until you need it. It comes back at the time you choose, marked unread.</p>
      </EmptyState>
    );
  }
  if (folder?.role === "inbox") {
    return (
      <EmptyState icon={<Inbox className="size-5" aria-hidden />} title="Inbox zero">
        <p>Everything is dealt with. New mail shows up here.</p>
        <Button className="mt-3" onClick={onCompose}>
          Write a message
        </Button>
      </EmptyState>
    );
  }
  return (
    <EmptyState icon={<Tag className="size-5" aria-hidden />} title={`${folderName} is empty`}>
      <p>Move messages here from their menu, or drag them onto this folder in the sidebar.</p>
    </EmptyState>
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
      className="rise mx-3 mt-3 grid shrink-0 gap-3 rounded-2xl bg-blush p-3 md:mx-4"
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
