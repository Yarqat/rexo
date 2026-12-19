"use client";

import dynamic from "next/dynamic";
import { Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isMacPlatform, isPaletteShortcut, isSlashShortcut, shortcutLabel, type PlatformSource } from "@/lib/palette/shortcut";
import { cx } from "../ui";

// The search window is loaded the first time it opens (or when the pointer
// reaches the search box), so it adds nothing to the first page load.
const loadPalette = () => import("./palette");
const Palette = dynamic(loadPalette, { ssr: false });

const noSubscribe = () => () => {};

/** Whether this is a Mac (or iPhone or iPad), read once in the browser. False while prerendering. */
export function useIsMac(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => isMacPlatform(navigator as PlatformSource),
    () => false,
  );
}

/** The key hint at the end of the search box. */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cx(
        "inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-line-strong bg-blush px-1.5 font-sans text-[0.6875rem] font-semibold leading-none text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/**
 * The search box in the top bar, and the keyboard shortcut that opens search
 * from anywhere in the panel: Command-K on a Mac, Control-K elsewhere (also
 * while typing in a field), and "/" when not typing.
 */
export function SearchTrigger() {
  const mac = useIsMac();
  const label = shortcutLabel(mac);
  const [open, setOpen] = useState(false);
  // A new number each time it opens starts the window afresh: empty query, recent items reloaded.
  const [session, setSession] = useState(0);
  const returnFocus = useRef<HTMLElement | null>(null);

  const show = useCallback(() => {
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setSession((n) => n + 1);
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    // Back to whatever had focus before: the search box when it was clicked.
    const target = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
    });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented && !isPaletteShortcut(event, mac)) return;
      if (isPaletteShortcut(event, mac)) {
        event.preventDefault();
        if (open) close();
        else show();
        return;
      }
      if (!open && isSlashShortcut(event, event.target)) {
        event.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac, open, show, close]);

  const preload = () => void loadPalette();

  return (
    <>
      <button
        type="button"
        onClick={show}
        onPointerEnter={preload}
        onFocus={preload}
        aria-haspopup="dialog"
        aria-keyshortcuts={label.ariaKeys}
        aria-label={`Search (${label.spoken})`}
        className="hidden h-10 w-full min-w-[10rem] max-w-[22.5rem] flex-1 items-center gap-2.5 rounded-full border border-line-strong bg-surface pl-3.5 pr-2 text-sm font-medium text-muted transition-colors hover:border-ink/40 hover:text-ink md:flex xl:min-w-[17.5rem]"
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">Search…</span>
        <Kbd>{label.text}</Kbd>
      </button>
      <button
        type="button"
        onClick={show}
        aria-haspopup="dialog"
        aria-keyshortcuts={label.ariaKeys}
        aria-label="Search"
        title="Search"
        className="grid size-10 shrink-0 place-items-center rounded-full border border-line-strong bg-surface text-muted transition-colors hover:border-ink/40 hover:text-ink md:hidden"
      >
        <Search className="size-[18px]" aria-hidden />
      </button>
      {session > 0 ? <Palette key={session} open={open} onClose={close} mac={mac} /> : null}
    </>
  );
}
