/**
 * What each key does inside the search window, as a pure function so it can
 * be tested without a browser. The text field keeps focus throughout; the
 * highlighted result moves (aria-activedescendant).
 */

import { hasModifier, type KeyLike } from "./shortcut";

export type PaletteKeyAction =
  | { type: "move"; to: number }
  | { type: "open"; newTab: boolean }
  | { type: "close" }
  /** Tab and Shift-Tab: stay in the text field (the only stop in the window). */
  | { type: "stay" };

/**
 * `active` is the highlighted result (-1 for none) and `count` how many there
 * are. Arrow keys wrap around; Control-N and Control-P work on a Mac too.
 */
export function paletteKey(event: KeyLike, active: number, count: number, mac: boolean): PaletteKeyAction | null {
  if (event.isComposing) return null;
  const down = event.key === "ArrowDown" || (mac && event.ctrlKey && event.key === "n");
  const up = event.key === "ArrowUp" || (mac && event.ctrlKey && event.key === "p");
  if (down || up) {
    if (count === 0) return null;
    if (active < 0) return { type: "move", to: down ? 0 : count - 1 };
    return { type: "move", to: (active + (down ? 1 : -1) + count) % count };
  }
  if (event.key === "PageDown" || event.key === "PageUp") {
    if (count === 0) return null;
    const step = event.key === "PageDown" ? 5 : -5;
    return { type: "move", to: Math.min(count - 1, Math.max(0, (active < 0 ? 0 : active) + step)) };
  }
  if (event.key === "Enter") {
    if (count === 0 || active < 0) return null;
    return { type: "open", newTab: hasModifier(event, mac) };
  }
  if (event.key === "Escape") return { type: "close" };
  if (event.key === "Tab") return { type: "stay" };
  return null;
}

/** Keeps the highlight on a result that exists after the list changes. */
export function clampActive(active: number, count: number): number {
  if (count === 0) return -1;
  if (active < 0) return 0;
  return Math.min(active, count - 1);
}
