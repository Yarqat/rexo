/**
 * Layout choices that belong to this browser rather than the mailbox:
 * where the reading pane sits, pane sizes and which tips were dismissed.
 * Kept in localStorage and shared between components through a tiny store.
 */
import { useSyncExternalStore } from "react";
import { DEFAULT_NOTIFY, type NotifyMode, type NotifyPrefs } from "./notify";

export type ReadingPane = "right" | "bottom" | "off";

export interface LayoutPrefs {
  readingPane: ReadingPane;
  /** Width of the list beside the reading pane, in pixels. */
  listWidth: number;
  /** Height of the list above the reading pane, as a fraction of the space. */
  listHeight: number;
  tipsDismissed: boolean;
  /** "relative" shows 14:02 / Yesterday / 3 Dec; "absolute" always shows the full date and time. */
  dateFormat: "relative" | "absolute";
  /** Single-letter shortcuts (E, J, K…). Ctrl/Cmd+K and Escape always work. */
  singleKeyShortcuts: boolean;
  notify: NotifyPrefs;
  /** The writing assistant stays off until the person switches it on, even where the administrator allows it. */
  aiOn: boolean;
}

export const DEFAULT_PREFS: LayoutPrefs = {
  readingPane: "right",
  listWidth: 420,
  listHeight: 0.42,
  tipsDismissed: false,
  dateFormat: "relative",
  singleKeyShortcuts: true,
  notify: DEFAULT_NOTIFY,
  aiOn: false,
};
export const LIST_WIDTH = { min: 320, max: 640 };
export const LIST_HEIGHT = { min: 0.2, max: 0.75 };

const KEY = "rexo-mail-layout";
const listeners = new Set<() => void>();
let cached: LayoutPrefs | null = null;

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Reads stored prefs, ignoring anything malformed. */
export function parsePrefs(raw: string | null): LayoutPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const v = JSON.parse(raw) as Partial<LayoutPrefs>;
    return {
      readingPane: v.readingPane === "bottom" || v.readingPane === "off" ? v.readingPane : "right",
      listWidth: typeof v.listWidth === "number" && Number.isFinite(v.listWidth) ? clamp(v.listWidth, LIST_WIDTH.min, LIST_WIDTH.max) : DEFAULT_PREFS.listWidth,
      listHeight: typeof v.listHeight === "number" && Number.isFinite(v.listHeight) ? clamp(v.listHeight, LIST_HEIGHT.min, LIST_HEIGHT.max) : DEFAULT_PREFS.listHeight,
      tipsDismissed: v.tipsDismissed === true,
      dateFormat: v.dateFormat === "absolute" ? "absolute" : "relative",
      singleKeyShortcuts: v.singleKeyShortcuts !== false,
      notify: parseNotify(v.notify),
      aiOn: v.aiOn === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function parseNotify(value: unknown): NotifyPrefs {
  if (typeof value !== "object" || value === null) return DEFAULT_NOTIFY;
  const v = value as Partial<NotifyPrefs>;
  const mode: NotifyMode = v.mode === "all" || v.mode === "vips" ? v.mode : "off";
  const time = (t: unknown) => (typeof t === "string" && /^\d{1,2}:\d{2}$/.test(t) ? t : "");
  return {
    mode,
    vips: Array.isArray(v.vips) ? v.vips.filter((x): x is string => typeof x === "string").slice(0, 200) : [],
    quietStart: time(v.quietStart),
    quietEnd: time(v.quietEnd),
  };
}

function read(): LayoutPrefs {
  if (cached) return cached;
  try {
    cached = parsePrefs(localStorage.getItem(KEY));
  } catch {
    cached = DEFAULT_PREFS;
  }
  return cached;
}

export function setPrefs(patch: Partial<LayoutPrefs>): void {
  cached = { ...read(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // Private browsing may refuse storage; the choice still lasts for this visit.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePrefs(): LayoutPrefs {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_PREFS);
}
