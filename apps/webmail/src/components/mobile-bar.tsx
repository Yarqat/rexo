"use client";

import { AlarmClock, Command as CommandIcon, Inbox, PenLine, Search, X } from "lucide-react";
import { cx, Kbd, ModKey } from "./ui";

/** One small card that teaches the three things worth knowing. Dismissed for good with one click. */
export function FirstRunTips({ onDismiss }: { onDismiss: () => void }) {
  return (
    <aside aria-label="Tips" className="fade-in relative mx-3 mb-3 rounded-2xl bg-sun-tint/60 px-4 py-3 text-sm md:mx-4">
      <button type="button" onClick={onDismiss} aria-label="Dismiss tips" className="absolute right-2 top-2 grid size-7 place-items-center rounded-full text-muted hover:bg-surface/70 hover:text-ink">
        <X className="size-3.5" aria-hidden />
      </button>
      <p className="pr-8 font-semibold">Three things that save time</p>
      <ul className="mt-1.5 grid gap-1 text-[0.82rem] text-ink/80">
        <li className="flex items-center gap-2 md:hidden">
          <CommandIcon className="size-4 shrink-0 text-muted" aria-hidden />
          in the bar below does anything: folders, labels, actions.
        </li>
        <li className="hidden items-center gap-2 md:flex">
          <span className="flex shrink-0 gap-0.5">
            <ModKey />
            <Kbd>K</Kbd>
          </span>
          does anything by typing: folders, labels, actions.
        </li>
        <li className="flex items-center gap-2">
          <AlarmClock className="size-4 shrink-0 text-sun-ink" aria-hidden />
          Snooze hides a message until you need it.
        </li>
        <li className="flex items-center gap-2 md:hidden">
          <span className="shrink-0 text-xs font-semibold">Swipe</span>
          right to archive, left to snooze.
        </li>
        <li className="hidden items-center gap-2 md:flex">
          <span className="shrink-0 text-xs font-semibold">Drag</span>
          messages onto a folder or label in the sidebar.
        </li>
      </ul>
    </aside>
  );
}

/** The bar at the bottom of a phone screen. */
export function MobileBar({ onFolders, onSearch, onCompose, onSnoozed, onPalette, unread, hidden }: { onFolders: () => void; onSearch: () => void; onCompose: () => void; onSnoozed: () => void; onPalette: () => void; unread: number; hidden: boolean }) {
  if (hidden) return null;
  const item = "grid h-12 flex-1 place-items-center rounded-2xl text-muted hover:text-ink active:bg-blush";
  return (
    <nav aria-label="Quick actions" className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex items-center gap-1 rounded-[1.4rem] border border-line bg-surface/95 p-1.5 shadow-lift backdrop-blur md:hidden">
      <button type="button" className={cx(item, "relative")} onClick={onFolders} aria-label={unread > 0 ? `Folders, ${unread} unread in Inbox` : "Folders"}>
        <Inbox className="size-5" aria-hidden />
        {unread > 0 && <span className="absolute right-[calc(50%-1.1rem)] top-1.5 min-w-4 rounded-full bg-brand px-1 text-center text-[0.6rem] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      <button type="button" className={item} onClick={onSearch} aria-label="Search">
        <Search className="size-5" aria-hidden />
      </button>
      <button type="button" onClick={onCompose} aria-label="Write a message" className="grid h-12 flex-[1.3] place-items-center rounded-2xl bg-brand text-white shadow-sm active:bg-brand-deep">
        <PenLine className="size-5" aria-hidden />
      </button>
      <button type="button" className={item} onClick={onSnoozed} aria-label="Snoozed">
        <AlarmClock className="size-5" aria-hidden />
      </button>
      <button type="button" className={item} onClick={onPalette} aria-label="All actions">
        <CommandIcon className="size-5" aria-hidden />
      </button>
    </nav>
  );
}
