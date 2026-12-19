"use client";

import { AlarmClock, Archive, CalendarDays, Check, Eye, Mail, MailOpen, MessagesSquare, NotebookPen, Paperclip, Pin, Newspaper, Star, Trash2, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { displayName, listDate, type ThreadRow } from "@/lib/client/format";
import { isBackFromSnooze, type Label } from "@/lib/client/mail-types";
import { whenLabel } from "@/lib/client/schedule";
import type { MessageAction, MessageSummary } from "@/lib/shared/types";
import { SentBadgeIcon } from "./delivery/delivery-status";
import { Hl } from "./highlight";
import { LabelDot, LabelPill, labelsOf } from "./labels";
import { SnoozeMenu } from "./snooze-menu";
import { Avatar, cx } from "./ui";
import type { MessageDelivery } from "@/lib/shared/delivery";

export const DRAG_TYPE = "application/x-rexo-messages";

export interface RowContext {
  outgoing: boolean;
  allMail: boolean;
  showDelivery: boolean;
  snoozedView: boolean;
  canSnooze: boolean;
  readOnly: boolean;
  isTrash: boolean;
  isArchive: boolean;
  labels: Label[];
  terms: string[];
  dateFormat: "relative" | "absolute";
  folderNames: Map<string, string>;
}

/** Who a row is "from": the people in the conversation, or the recipients in Sent and Drafts. */
export function people(row: ThreadRow, outgoing: boolean): string {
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

const SWIPE_AT = 84;

export function MessageRow({
  row,
  ctx,
  selected,
  open,
  cursor,
  leaving,
  delivery,
  tracking,
  onToggle,
  onOpen,
  onAct,
  onSnooze,
  onUnsnooze,
  onSwipeSnooze,
  dragIds,
}: {
  row: ThreadRow;
  ctx: RowContext;
  selected: boolean;
  open: boolean;
  cursor: boolean;
  leaving: boolean;
  delivery?: MessageDelivery;
  tracking?: string | null;
  onToggle: (shift: boolean) => void;
  onOpen: () => void;
  onAct: (action: MessageAction, messages: MessageSummary[]) => void;
  onSnooze: (until: Date) => void;
  onUnsnooze: () => void;
  onSwipeSnooze: () => void;
  /** The rows dragged when this one is: the whole selection if it is part of it. */
  dragIds: () => Array<{ folder: string; uid: number }>;
}) {
  const m = row.latest;
  const who = people(row, ctx.outgoing);
  const address = ctx.outgoing ? m.to[0]?.address : m.from[0]?.address;
  const rowLabels = labelsOf(row.labels, ctx.labels);
  const back = !ctx.outgoing && row.messages.some(isBackFromSnooze);
  const inFolders = ctx.allMail ? [...new Set(row.messages.map((x) => x.folder))] : [];
  const canMove = !ctx.readOnly;

  // Swipe on touch screens: right archives, left snoozes.
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const [dx, setDx] = useState(0);
  const swiped = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch" || !canMove) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    const x = e.clientX - s.x;
    if (Math.abs(e.clientY - s.y) > 24 && Math.abs(x) < 24) {
      start.current = null;
      setDx(0);
      return;
    }
    if (Math.abs(x) > 8) {
      swiped.current = true;
      setDx(Math.max(-140, Math.min(140, x)));
    }
  };
  const onPointerUp = () => {
    const moved = dx;
    start.current = null;
    setDx(0);
    if (moved > SWIPE_AT && !ctx.isArchive) onAct("archive", row.messages);
    else if (moved < -SWIPE_AT && ctx.canSnooze) onSwipeSnooze();
  };

  const flaggedTargets = row.flagged ? row.messages.filter((x) => x.flags.flagged) : [m];
  const quick = (
    <div
      className={cx(
        "absolute right-2 top-1/2 z-[1] hidden -translate-y-1/2 items-center gap-0.5 rounded-full border border-line bg-surface p-0.5 shadow-sm md:flex",
        "pointer-events-none opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100",
      )}
    >
      {ctx.snoozedView ? (
        <QuickButton label="Return to inbox now" onClick={onUnsnooze}>
          <Undo2 className="size-4" aria-hidden />
        </QuickButton>
      ) : (
        canMove &&
        !ctx.isArchive && (
          <QuickButton label="Archive" shortcut="E" onClick={() => onAct("archive", row.messages)}>
            <Archive className="size-4" aria-hidden />
          </QuickButton>
        )
      )}
      {canMove && (
        <QuickButton label={ctx.isTrash ? "Delete for good" : "Delete"} shortcut="#" onClick={() => onAct("delete", row.messages)}>
          <Trash2 className="size-4" aria-hidden />
        </QuickButton>
      )}
      <QuickButton label={row.unread ? "Mark as read" : "Mark as unread"} onClick={() => onAct(row.unread ? "read" : "unread", row.messages)}>
        {row.unread ? <MailOpen className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
      </QuickButton>
      <QuickButton label={row.flagged ? "Remove star" : "Star"} shortcut="S" onClick={() => onAct(row.flagged ? "unflag" : "flag", flaggedTargets)}>
        <Star className={cx("size-4", row.flagged && "fill-sun text-sun")} aria-hidden />
      </QuickButton>
      {canMove && ctx.canSnooze && !ctx.snoozedView && !ctx.outgoing && (
        <SnoozeMenu
          onSnooze={onSnooze}
          trigger={(p) => (
            <QuickButton label="Snooze" shortcut="B" {...p}>
              <AlarmClock className="size-4" aria-hidden />
            </QuickButton>
          )}
        />
      )}
    </div>
  );

  return (
    <li
      id={`row-${row.id}`}
      className={cx("group/row relative px-1.5 md:px-2", leaving && "row-leave")}
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragIds()));
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      {/* What a swipe will do, shown underneath the row as it slides. */}
      {dx !== 0 && (
        <div aria-hidden className={cx("absolute inset-y-0 inset-x-1.5 flex items-center rounded-2xl px-5 text-sm font-semibold", dx > 0 ? "justify-start bg-mint-tint text-mint-ink" : "justify-end bg-sun-tint text-sun-ink")}>
          {dx > 0 ? (
            <span className="flex items-center gap-2">
              <Archive className="size-4" /> Archive
            </span>
          ) : (
            <span className="flex items-center gap-2">
              Snooze <AlarmClock className="size-4" />
            </span>
          )}
        </div>
      )}
      <div
        onClickCapture={(e) => {
          // The click that ends a swipe must not also open the message.
          if (swiped.current) {
            swiped.current = false;
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onPointerDown={(e) => {
          swiped.current = false;
          onPointerDown(e);
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          start.current = null;
          setDx(0);
        }}
        style={dx ? { transform: `translateX(${dx}px)` } : undefined}
        className={cx(
          "relative flex items-start gap-3 rounded-2xl px-2.5 py-3 transition-colors [[data-density=compact]_&]:py-1.5",
          open ? "bg-brand-tint/70" : selected ? "bg-brand-tint" : "bg-surface hover:bg-blush",
          cursor && !open && "ring-1 ring-inset ring-brand/40",
          dx !== 0 && "shadow-sm",
        )}
      >
        {row.unread && <span className="absolute left-0.5 top-[1.45rem] size-1.5 rounded-full bg-brand [[data-density=compact]_&]:top-[0.95rem]" aria-hidden />}
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select conversation from ${who}`}
          onClick={(e) => onToggle(e.shiftKey)}
          className="group/select relative mt-0.5 shrink-0 rounded-full [[data-density=compact]_&]:mt-0"
        >
          <Avatar
            name={ctx.outgoing ? displayName(m.to[0]) : displayName(m.from[0])}
            seed={address ?? ""}
            className={cx("size-9 text-[0.7rem] [[data-density=compact]_&]:size-7 [[data-density=compact]_&]:text-[0.6rem]", selected && "invisible")}
          />
          <span
            className={cx(
              "absolute inset-0 place-items-center rounded-full border-2",
              selected ? "grid border-brand bg-brand text-white" : "hidden border-line-strong bg-surface text-transparent group-hover/select:grid group-focus-visible/select:grid",
            )}
          >
            <Check className="size-4" aria-hidden />
          </span>
        </button>

        <button type="button" onClick={onOpen} aria-current={open ? "true" : undefined} className="min-w-0 flex-1 rounded-lg text-left focus-visible:outline-offset-4">
          <span className="flex items-center gap-1.5">
            <span className={cx("min-w-[4.5rem] max-w-[65%] shrink-0 truncate text-[0.9rem]", row.unread ? "font-semibold text-ink" : "font-medium text-ink/80")} title={address}>
              <Hl text={who} terms={ctx.terms} />
            </span>
            {address && !ctx.outgoing && row.messages.length === 1 && (
              <span className="hidden min-w-0 shrink truncate text-xs text-muted group-hover/row:inline">{address}</span>
            )}
            {row.messages.length > 1 && (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-[0.7rem] tabular-nums text-muted" title={`${row.messages.length} messages in this conversation`}>
                <MessagesSquare className="size-3" aria-hidden />
                {row.messages.length}
                <span className="sr-only"> messages</span>
              </span>
            )}
            {rowLabels.length > 0 && (
              <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden [[data-density=compact]_&]:hidden">
                <LabelPill label={rowLabels[0]!} className="min-w-0 !shrink" />
                {rowLabels.length > 1 && (
                  <span className="inline-flex shrink-0 items-center gap-0.5" title={rowLabels.slice(1).map((l) => l.name).join(", ")}>
                    {rowLabels.slice(1, 4).map((l) => (
                      <LabelDot key={l.id} color={l.color} className="size-2" />
                    ))}
                    <span className="sr-only">Also labelled {rowLabels.slice(1).map((l) => l.name).join(", ")}</span>
                  </span>
                )}
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 md:group-hover/row:invisible md:group-focus-within/row:invisible">
              {ctx.showDelivery && <SentBadgeIcon item={delivery} />}
              {row.pinned && <Pin className="size-3.5 fill-current text-brand" aria-label="Pinned" />}
              {row.flagged && <Star className="size-3.5 fill-sun text-sun" aria-label="Starred" />}
              <time dateTime={m.date} className={cx("text-xs tabular-nums", row.unread ? "font-semibold text-ink" : "text-muted")}>
                {listDate(m.date, ctx.dateFormat)}
              </time>
            </span>
          </span>
          <span className={cx("mt-0.5 flex items-center gap-1.5 text-[0.85rem]", row.unread ? "font-semibold text-ink" : "text-ink/85")}>
            <span className="truncate">
              <Hl text={m.subject || "(no subject)"} terms={ctx.terms} />
            </span>
            {row.hasNote && <NotebookPen className="size-3.5 shrink-0 text-sun-ink" aria-label="Has a private note" />}
          </span>
          <span className="mt-0.5 block truncate text-[0.8rem] text-muted [[data-density=compact]_&]:hidden">
            <Hl text={m.preview || " "} terms={ctx.terms} />
          </span>
          <Chips row={row} ctx={ctx} back={back} inFolders={inFolders} tracking={tracking} />
          {row.unread && <span className="sr-only">Unread.</span>}
        </button>
      </div>
      {quick}
    </li>
  );
}

function Chips({ row, ctx, back, inFolders, tracking }: { row: ThreadRow; ctx: RowContext; back: boolean; inFolders: string[]; tracking?: string | null }) {
  const m = row.latest;
  const chips: React.ReactNode[] = [];
  if (back) chips.push(<Chip key="back" tone="sun" icon={<AlarmClock className="size-3" aria-hidden />}>Back from snooze</Chip>);
  if (ctx.snoozedView && m.snoozedUntil) chips.push(<Chip key="until" tone="sun" icon={<AlarmClock className="size-3" aria-hidden />}>Returns {whenLabel(m.snoozedUntil)}</Chip>);
  if (row.invitation) chips.push(<Chip key="invite" tone="brand" icon={<CalendarDays className="size-3" aria-hidden />}>Invitation</Chip>);
  if (row.hasAttachments) chips.push(<Chip key="files" icon={<Paperclip className="size-3" aria-hidden />}>Files</Chip>);
  if (m.isNewsletter) chips.push(<Chip key="news" icon={<Newspaper className="size-3" aria-hidden />}>Newsletter</Chip>);
  if (tracking) chips.push(<Chip key="track" tone="brand" icon={<Eye className="size-3" aria-hidden />}>{tracking}</Chip>);
  for (const path of inFolders) chips.push(<Chip key={`in-${path}`} tone="brand">In {ctx.folderNames.get(path) ?? path}</Chip>);
  if (chips.length === 0) return null;
  return <span className="mt-1.5 flex flex-wrap gap-1 [[data-density=compact]_&]:hidden">{chips}</span>;
}

function Chip({ children, icon, tone }: { children: React.ReactNode; icon?: React.ReactNode; tone?: "sun" | "brand" }) {
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[0.7rem] font-medium",
        tone === "sun" ? "bg-sun-tint text-sun-ink" : tone === "brand" ? "bg-brand-tint text-brand-ink" : "border border-line text-muted",
      )}
    >
      {icon}
      {children}
    </span>
  );
}

function QuickButton({ label, shortcut, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; shortcut?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      className="grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink"
      {...rest}
    >
      {children}
    </button>
  );
}
