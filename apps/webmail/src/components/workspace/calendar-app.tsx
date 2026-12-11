"use client";

import { ChevronLeft, ChevronRight, Menu as MenuIcon, MoreHorizontal, Pencil, Plus, RefreshCw, Repeat, Smartphone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { addDays, addMonths, formatDay, formatTime, fromYmd, localTimeZone, minutesInto, startOfMonth, startOfWeek, today } from "@/lib/client/dates";
import type { SessionInfo } from "@/lib/shared/types";
import type { CalendarInfo, EventOccurrence } from "@/lib/shared/workspace";
import { Button, ConfirmDialog, cx, ErrorState, IconButton, Menu, Modal, useToast } from "../ui";
import { CalendarDialog } from "./calendar-dialog";
import { EventEditor, type EditorRequest } from "./event-editor";
import { Sidebar, WorkspaceShell } from "./shell";
import { SyncCard } from "./sync-card";

type View = "month" | "week" | "day";
const HOUR_PX = 48;
const HIDDEN_KEY = "rexo-calendar-hidden";

export function CalendarApp() {
  return <WorkspaceShell loadingLabel="Opening your calendar">{(session) => <CalendarWorkspace session={session} />}</WorkspaceShell>;
}

function rangeFor(view: View, cursor: string): { first: string; days: number } {
  if (view === "month") return { first: startOfWeek(startOfMonth(cursor)), days: 42 };
  if (view === "week") return { first: startOfWeek(cursor), days: 7 };
  return { first: cursor, days: 1 };
}

function readHidden(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Does the occurrence touch this (local) day? */
function onDay(o: EventOccurrence, day: string): boolean {
  if (o.allDay) return o.start <= day && o.end >= day;
  const start = fromYmd(day).getTime();
  const end = fromYmd(addDays(day, 1)).getTime();
  const s = new Date(o.start).getTime();
  const e = Math.max(new Date(o.end).getTime(), s + 1);
  return s < end && e > start;
}

function CalendarWorkspace({ session }: { session: SessionInfo }) {
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const zone = useMemo(() => localTimeZone(), []);
  const [view, setView] = useState<View>(() => (window.matchMedia("(max-width: 767px)").matches ? "day" : "month"));
  const [cursor, setCursor] = useState(today);
  const [hidden, setHidden] = useState<Set<string>>(readHidden);
  const [railOpen, setRailOpen] = useState(false);
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [calendarForm, setCalendarForm] = useState<{ calendar: CalendarInfo | null } | null>(null);
  const [deleting, setDeleting] = useState<CalendarInfo | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);

  const calendars = useSWR<{ items: CalendarInfo[] }, ApiError>("/mailapi/workspace/calendars", fetcher, { revalidateOnFocus: false });
  const calendarList = useMemo(() => calendars.data?.items ?? [], [calendars.data]);
  const byId = useMemo(() => new Map(calendarList.map((c) => [c.id, c])), [calendarList]);

  const { first, days } = rangeFor(view, cursor);
  const from = fromYmd(first).toISOString();
  const to = fromYmd(addDays(first, days)).toISOString();
  const eventsKey = `/mailapi/workspace/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tz=${encodeURIComponent(zone)}`;
  const events = useSWR<{ items: EventOccurrence[] }, ApiError>(calendars.data ? eventsKey : null, fetcher, { refreshInterval: 120_000, keepPreviousData: true });
  const visible = useMemo(() => (events.data?.items ?? []).filter((o) => !hidden.has(o.calendarId) && byId.has(o.calendarId)), [events.data, hidden, byId]);

  const refresh = useCallback(() => {
    void mutate((key) => typeof key === "string" && key.startsWith("/mailapi/workspace/events?"));
  }, [mutate]);

  useEffect(() => {
    document.title = `Calendar | Rexo mail`;
  }, []);

  const toggleHidden = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
    } catch {
      // Private browsing: the choice lasts for this visit only.
    }
  };

  const step = useCallback(
    (dir: 1 | -1) => setCursor((c) => (view === "month" ? addMonths(c, dir) : addDays(c, view === "week" ? 7 * dir : dir))),
    [view],
  );

  const newEvent = useCallback(
    (day?: string, minutes?: number) => {
      const d = day ?? (view === "month" || cursor !== today() ? cursor : today());
      let startMin = minutes ?? (d === today() ? Math.min(23 * 60, Math.ceil((new Date().getHours() * 60 + new Date().getMinutes() + 1) / 30) * 30) : 9 * 60);
      startMin = Math.min(startMin, 23 * 60);
      setEditor({ mode: "new", day: d, startMinutes: startMin, calendarId: calendarList.find((c) => !hidden.has(c.id))?.id ?? calendarList[0]?.id ?? "" });
    },
    [calendarList, cursor, hidden, view],
  );

  // Keyboard: t today, m/w/d views, c new event, j/k or arrows next and previous.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (document.querySelector("dialog[open]")) return;
      const actions: Record<string, () => void> = {
        t: () => setCursor(today()),
        m: () => setView("month"),
        w: () => setView("week"),
        d: () => setView("day"),
        c: () => newEvent(),
        j: () => step(1),
        k: () => step(-1),
        ArrowRight: () => step(1),
        ArrowLeft: () => step(-1),
      };
      const run = actions[e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newEvent, step]);

  const title =
    view === "month"
      ? formatDay(cursor, { month: "long", year: "numeric" })
      : view === "week"
        ? weekTitle(first)
        : formatDay(cursor, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  async function deleteCalendar() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api(`/mailapi/workspace/calendars?id=${encodeURIComponent(deleting.id)}`, { method: "DELETE" });
      toast(`${deleting.name} deleted.`);
      setDeleting(null);
      await calendars.mutate();
      refresh();
    } catch (err) {
      toast(messageOf(err), "error");
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="app-shell grid grid-cols-1 bg-bg lg:grid-cols-[232px_minmax(0,1fr)]">
      <Sidebar area="calendar" title="Rexo calendar" session={session} open={railOpen} onClose={() => setRailOpen(false)}>
        <div className="px-1 pb-3">
          <Button
            variant="brand"
            className="w-full"
            title="New event (C)"
            disabled={calendarList.length === 0}
            onClick={() => {
              setRailOpen(false);
              newEvent();
            }}
          >
            <Plus className="size-4" aria-hidden /> New event
          </Button>
        </div>
        <div className="flex items-center px-2.5">
          <p className="label text-[0.65rem] text-muted">Calendars</p>
          <IconButton label="New calendar" onClick={() => setCalendarForm({ calendar: null })} className="-mr-1.5 ml-auto !size-8">
            <Plus className="size-4" aria-hidden />
          </IconButton>
        </div>
        {calendars.error && !calendars.data ? (
          <ErrorState message={calendars.error.message} onRetry={() => void calendars.mutate()} />
        ) : !calendars.data ? (
          <div className="grid gap-2 px-2 py-2" aria-busy="true" aria-label="Loading calendars">
            <div className="skeleton h-5 w-3/5" />
            <div className="skeleton h-5 w-2/5" />
          </div>
        ) : (
          <ul className="grid gap-0.5">
            {calendarList.map((cal) => (
              <li key={cal.id} className="flex items-center gap-1 rounded-xl pr-1 hover:bg-surface/70">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2.5 py-2 text-sm">
                  <input type="checkbox" checked={!hidden.has(cal.id)} onChange={() => toggleHidden(cal.id)} className="sr-only peer" />
                  <span
                    aria-hidden
                    className="grid size-4 shrink-0 place-items-center rounded-[5px] border-2 peer-focus-visible:ring-2 peer-focus-visible:ring-brand"
                    style={{ borderColor: cal.color, background: hidden.has(cal.id) ? "transparent" : cal.color }}
                  />
                  <span className="truncate">{cal.name}</span>
                  <span className="sr-only">{hidden.has(cal.id) ? "(hidden)" : "(shown)"}</span>
                </label>
                <Menu
                  label={`Options for ${cal.name}`}
                  icon={<MoreHorizontal className="size-4" aria-hidden />}
                  buttonClassName="!size-8"
                  narrow
                  items={[
                    { label: "Rename or recolour", icon: <Pencil className="size-4" aria-hidden />, onSelect: () => setCalendarForm({ calendar: cal }) },
                    ...(cal.id !== "calendar" && calendarList.length > 1
                      ? [{ label: "Delete calendar", icon: <Trash2 className="size-4" aria-hidden />, danger: true, onSelect: () => setDeleting(cal) }]
                      : []),
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 px-1">
          <button type="button" onClick={() => setSyncOpen(true)} className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm text-muted hover:bg-surface/70 hover:text-ink">
            <Smartphone className="size-4 shrink-0" aria-hidden /> Sync with your phone
          </button>
        </div>
      </Sidebar>

      <main className="flex min-h-0 min-w-0 flex-col" aria-label="Calendar">
        <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2 md:px-3">
          <IconButton label="Open menu" onClick={() => setRailOpen(true)} className="lg:hidden">
            <MenuIcon className="size-4" aria-hidden />
          </IconButton>
          <Button variant="outline" className="!h-9 !px-3" onClick={() => setCursor(today())} title="Go to today (T)">
            Today
          </Button>
          <IconButton label="Previous" shortcut="K" onClick={() => step(-1)}>
            <ChevronLeft className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Next" shortcut="J" onClick={() => step(1)}>
            <ChevronRight className="size-4" aria-hidden />
          </IconButton>
          <h1 className="heading min-w-0 flex-1 truncate pl-1 text-base md:text-lg" aria-live="polite">
            {title}
          </h1>
          <IconButton label="Refresh" onClick={refresh} disabled={events.isValidating}>
            <RefreshCw className={cx("size-4", events.isValidating && "animate-spin")} aria-hidden />
          </IconButton>
          <div role="group" aria-label="View" className="flex rounded-full bg-blush p-0.5 ring-1 ring-line">
            {(["month", "week", "day"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                title={`${v[0]!.toUpperCase()}${v.slice(1)} (${v[0]!.toUpperCase()})`}
                onClick={() => setView(v)}
                className={cx("h-8 rounded-full px-2.5 text-xs font-semibold capitalize sm:px-3 sm:text-sm", view === v ? "bg-surface text-ink shadow-sm ring-1 ring-line" : "text-muted hover:text-ink")}
              >
                {v}
              </button>
            ))}
          </div>
        </div>

        {calendars.error && !calendars.data ? (
          <ErrorState message={calendars.error.message} onRetry={() => void calendars.mutate()} />
        ) : events.error && !events.data ? (
          <ErrorState message={events.error.message} onRetry={() => void events.mutate()} />
        ) : !events.data ? (
          <div className="grid flex-1 place-items-center" aria-busy="true">
            <span className="text-sm text-muted">Loading events</span>
          </div>
        ) : view === "month" ? (
          <MonthView
            first={first}
            month={cursor.slice(0, 7)}
            events={visible}
            calendars={byId}
            onOpenDay={(day) => {
              setCursor(day);
              setView("day");
            }}
            onNew={(day) => newEvent(day)}
            onOpen={(o) => setEditor({ mode: "edit", calendarId: o.calendarId, name: o.name })}
          />
        ) : (
          <TimeGrid
            days={Array.from({ length: days }, (_, i) => addDays(first, i))}
            events={visible}
            calendars={byId}
            onNew={(day, minutes) => newEvent(day, minutes)}
            onOpen={(o) => setEditor({ mode: "edit", calendarId: o.calendarId, name: o.name })}
            onOpenDay={(day) => {
              setCursor(day);
              setView("day");
            }}
          />
        )}
      </main>

      {editor && (
        <EventEditor
          key={editor.mode === "edit" ? `${editor.calendarId}/${editor.name}` : `new-${editor.day}-${editor.startMinutes}`}
          request={editor}
          calendars={calendarList}
          zone={zone}
          me={session.address}
          onClose={() => setEditor(null)}
          onChanged={(message, tone) => {
            setEditor(null);
            if (message) toast(message, tone);
            refresh();
          }}
        />
      )}
      <CalendarDialog
        key={calendarForm?.calendar?.id ?? (calendarForm ? "new" : "closed")}
        open={calendarForm !== null}
        calendar={calendarForm?.calendar ?? null}
        used={calendarList.map((c) => c.color)}
        onClose={() => setCalendarForm(null)}
        onSaved={(message) => {
          setCalendarForm(null);
          toast(message);
          void calendars.mutate();
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        danger
        busy={deleteBusy}
        title={`Delete ${deleting?.name ?? "calendar"}?`}
        confirmLabel="Delete calendar"
        onClose={() => setDeleting(null)}
        onConfirm={() => void deleteCalendar()}
      >
        <p>Every event in this calendar is deleted too, on every device that syncs it. This cannot be undone.</p>
      </ConfirmDialog>
      <Modal open={syncOpen} onClose={() => setSyncOpen(false)} title="Sync with your phone" wide>
        <SyncCard session={session} plain />
      </Modal>
    </div>
  );
}

function weekTitle(first: string): string {
  const last = addDays(first, 6);
  if (first.slice(0, 7) === last.slice(0, 7)) return `${formatDay(first, { day: "numeric" })} – ${formatDay(last, { day: "numeric", month: "long", year: "numeric" })}`;
  return `${formatDay(first, { day: "numeric", month: "short" })} – ${formatDay(last, { day: "numeric", month: "short", year: "numeric" })}`;
}

function sortForDay(list: EventOccurrence[]): EventOccurrence[] {
  return [...list].sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.summary.localeCompare(b.summary));
}

function eventStyle(o: EventOccurrence, color: string): React.CSSProperties {
  return {
    background: `color-mix(in srgb, ${color} 16%, var(--surface))`,
    borderLeft: `3px ${o.myResponse === "TENTATIVE" || o.myResponse === "NEEDS-ACTION" ? "dashed" : "solid"} ${color}`,
  };
}

function eventLabel(o: EventOccurrence): string {
  const when = o.allDay ? "All day" : `${formatTime(o.start)} to ${formatTime(o.end)}`;
  const extra = [o.location, o.recurring ? "repeats" : "", o.status === "CANCELLED" ? "cancelled" : "", o.myResponse === "DECLINED" ? "declined" : ""].filter(Boolean);
  return `${o.summary || "(no title)"}, ${when}${extra.length ? `, ${extra.join(", ")}` : ""}`;
}

function Chip({ o, color, onOpen, compact = false }: { o: EventOccurrence; color: string; onOpen: () => void; compact?: boolean }) {
  const struck = o.status === "CANCELLED" || o.myResponse === "DECLINED";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      aria-label={eventLabel(o)}
      title={eventLabel(o)}
      className={cx("flex w-full min-w-0 items-center gap-1 rounded-md px-1.5 text-left text-[0.72rem] leading-5 hover:brightness-95", struck && "line-through opacity-60")}
      style={eventStyle(o, color)}
    >
      {!o.allDay && !compact && <span className="shrink-0 tabular-nums text-muted">{formatTime(o.start)}</span>}
      <span className="truncate font-medium">{o.summary || "(no title)"}</span>
    </button>
  );
}

function MonthView({
  first,
  month,
  events,
  calendars,
  onOpenDay,
  onNew,
  onOpen,
}: {
  first: string;
  month: string;
  events: EventOccurrence[];
  calendars: Map<string, CalendarInfo>;
  onOpenDay: (day: string) => void;
  onNew: (day: string) => void;
  onOpen: (o: EventOccurrence) => void;
}) {
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const now = today();
  const weekdays = days.slice(0, 7).map((d) => ({ short: formatDay(d, { weekday: "short" }), narrow: formatDay(d, { weekday: "narrow" }) }));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-line text-center text-xs text-muted" aria-hidden>
        {weekdays.map((w, i) => (
          <div key={i} className="py-1.5">
            <span className="hidden sm:inline">{w.short}</span>
            <span className="sm:hidden">{w.narrow}</span>
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
        {days.map((day) => {
          const list = sortForDay(events.filter((o) => onDay(o, day)));
          const inMonth = day.slice(0, 7) === month;
          return (
            <div
              key={day}
              onClick={() => onNew(day)}
              className={cx("relative flex min-h-0 min-w-0 cursor-pointer flex-col gap-0.5 border-b border-r border-line p-1 hover:bg-blush/60", !inMonth && "bg-blush/40")}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDay(day);
                }}
                aria-label={`${formatDay(day)}${list.length ? `, ${list.length} ${list.length === 1 ? "event" : "events"}` : ""}`}
                className={cx(
                  "grid size-6 shrink-0 place-items-center self-start rounded-full text-xs tabular-nums hover:bg-surface",
                  day === now ? "bg-brand font-bold text-white hover:bg-brand-deep" : inMonth ? "text-ink" : "text-muted",
                )}
              >
                {Number(day.slice(8))}
              </button>
              <div className="hidden min-h-0 flex-col gap-0.5 overflow-hidden sm:flex">
                {list.slice(0, 3).map((o) => (
                  <Chip key={`${o.calendarId}/${o.name}/${o.start}`} o={o} color={calendars.get(o.calendarId)?.color ?? "var(--brand)"} onOpen={() => onOpen(o)} />
                ))}
                {list.length > 3 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDay(day);
                    }}
                    className="px-1.5 text-left text-[0.7rem] font-semibold text-muted hover:text-ink"
                  >
                    {list.length - 3} more
                  </button>
                )}
              </div>
              {list.length > 0 && (
                <div className="flex flex-wrap gap-0.5 px-0.5 sm:hidden" aria-hidden>
                  {list.slice(0, 4).map((o) => (
                    <span key={`${o.calendarId}/${o.name}/${o.start}`} className="size-1.5 rounded-full" style={{ background: calendars.get(o.calendarId)?.color }} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface Placed {
  o: EventOccurrence;
  top: number;
  height: number;
  col: number;
  cols: number;
}

/** Lays out one day's timed events side by side where they overlap. */
function layoutDay(day: string, list: EventOccurrence[]): Placed[] {
  const items = list
    .map((o) => {
      const s = Math.max(0, minutesInto(day, o.start));
      const e = Math.min(24 * 60, Math.max(minutesInto(day, o.end), s + 15));
      return { o, s, e };
    })
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const placed: Placed[] = [];
  let group: Array<{ s: number; e: number; col: number; index: number }> = [];
  let groupEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...group.map((g) => g.col + 1));
    for (const g of group) placed[g.index]!.cols = cols;
    group = [];
  };
  items.forEach((it, index) => {
    if (it.s >= groupEnd) {
      flush();
      groupEnd = -1;
    }
    const taken = new Set(group.filter((g) => g.e > it.s).map((g) => g.col));
    let col = 0;
    while (taken.has(col)) col += 1;
    group.push({ s: it.s, e: it.e, col, index });
    groupEnd = Math.max(groupEnd, it.e);
    placed.push({ o: it.o, top: (it.s / 60) * HOUR_PX, height: Math.max(20, ((it.e - it.s) / 60) * HOUR_PX - 2), col, cols: 1 });
  });
  flush();
  return placed;
}

function TimeGrid({
  days,
  events,
  calendars,
  onNew,
  onOpen,
  onOpenDay,
}: {
  days: string[];
  events: EventOccurrence[];
  calendars: Map<string, CalendarInfo>;
  onNew: (day: string, minutes: number) => void;
  onOpen: (o: EventOccurrence) => void;
  onOpenDay: (day: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const now = today();
  const [nowMinutes, setNowMinutes] = useState(() => new Date().getHours() * 60 + new Date().getMinutes());
  useEffect(() => {
    const id = window.setInterval(() => setNowMinutes(new Date().getHours() * 60 + new Date().getMinutes()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  // Start the view at the working day rather than midnight.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7.5 * HOUR_PX;
  }, []);

  const allDay = days.map((day) => sortForDay(events.filter((o) => o.allDay && onDay(o, day))));
  const hasAllDay = allDay.some((l) => l.length > 0);
  const cols = `3.25rem repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid border-b border-line" style={{ gridTemplateColumns: cols }}>
        <div />
        {days.map((day) => (
          <button key={day} type="button" onClick={() => onOpenDay(day)} className="grid justify-items-center py-1.5 text-xs text-muted hover:bg-blush" aria-label={formatDay(day)}>
            <span>{formatDay(day, { weekday: "short" })}</span>
            <span className={cx("grid size-7 place-items-center rounded-full text-sm tabular-nums", day === now ? "bg-brand font-bold text-white" : "text-ink")}>{Number(day.slice(8))}</span>
          </button>
        ))}
      </div>
      {hasAllDay && (
        <div className="grid border-b border-line" style={{ gridTemplateColumns: cols }}>
          <div className="px-1 py-1 text-right text-[0.65rem] text-muted">All day</div>
          {allDay.map((list, i) => (
            <div key={days[i]} className="grid min-w-0 gap-0.5 border-l border-line p-0.5">
              {list.map((o) => (
                <Chip key={`${o.calendarId}/${o.name}/${o.start}`} o={o} color={calendars.get(o.calendarId)?.color ?? "var(--brand)"} onOpen={() => onOpen(o)} />
              ))}
            </div>
          ))}
        </div>
      )}
      <div ref={scroller} className="pane-scroll min-h-0 flex-1">
        <div className="relative grid" style={{ gridTemplateColumns: cols, height: 24 * HOUR_PX }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => (
              <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[0.65rem] tabular-nums text-muted" style={{ top: (h + 1) * HOUR_PX }}>
                {formatTime(new Date(2026, 0, 1, h + 1).toISOString())}
              </span>
            ))}
          </div>
          {days.map((day) => {
            const placed = layoutDay(day, events.filter((o) => !o.allDay && onDay(o, day)));
            return (
              <div
                key={day}
                className="relative border-l border-line"
                style={{ backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--line) ${HOUR_PX - 1}px, var(--line) ${HOUR_PX}px)` }}
                onClick={(e) => {
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  onNew(day, Math.max(0, Math.min(23 * 60 + 30, Math.floor((y / HOUR_PX) * 2) * 30)));
                }}
                aria-label={`${formatDay(day)}: choose a time to add an event`}
              >
                {day === now && (
                  <div className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-[var(--danger)]" style={{ top: (nowMinutes / 60) * HOUR_PX }} aria-hidden>
                    <span className="absolute -left-1 -top-1 size-2.5 rounded-full bg-[var(--danger)]" />
                  </div>
                )}
                {placed.map((p) => {
                  const color = calendars.get(p.o.calendarId)?.color ?? "var(--brand)";
                  const struck = p.o.status === "CANCELLED" || p.o.myResponse === "DECLINED";
                  return (
                    <button
                      key={`${p.o.calendarId}/${p.o.name}/${p.o.start}`}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(p.o);
                      }}
                      aria-label={eventLabel(p.o)}
                      title={eventLabel(p.o)}
                      className={cx("absolute overflow-hidden rounded-md px-1.5 py-0.5 text-left text-[0.72rem] leading-4 shadow-sm hover:brightness-95", struck && "opacity-60")}
                      style={{ ...eventStyle(p.o, color), top: p.top, height: p.height, left: `calc(${(p.col / p.cols) * 100}% + 2px)`, width: `calc(${100 / p.cols}% - 4px)` }}
                    >
                      <span className={cx("block truncate font-semibold", struck && "line-through")}>
                        {p.o.recurring && <Repeat className="mr-0.5 inline size-3" aria-hidden />}
                        {p.o.summary || "(no title)"}
                      </span>
                      {p.height > 30 && (
                        <span className="block truncate text-muted">
                          {formatTime(p.o.start)} – {formatTime(p.o.end)}
                          {p.o.location ? ` · ${p.o.location}` : ""}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {days.length === 1 && events.filter((o) => onDay(o, days[0]!)).length === 0 && (
        <p role="status" className="border-t border-line px-4 py-2 text-center text-xs text-muted">
          Nothing planned for this day. Click a time to add an event.
        </p>
      )}
    </div>
  );
}
