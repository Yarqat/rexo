/**
 * The keyboard shortcut that opens search: Command-K on a Mac, Control-K
 * elsewhere, and "/" when not typing. Kept tiny: the header loads it on every
 * page, while the search window itself loads only when first opened.
 */

/** The parts of `navigator` this reads, so tests can pass their own. */
export interface PlatformSource {
  userAgentData?: { platform?: string } | null;
  platform?: string;
  userAgent?: string;
}

/** True on macOS, iPhone and iPad, where the shortcut uses Command. */
export function isMacPlatform(source: PlatformSource | undefined): boolean {
  if (!source) return false;
  const platform = source.userAgentData?.platform || source.platform || source.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export interface ShortcutLabel {
  /** What the key hint shows: "⌘K" or "Ctrl K". */
  text: string;
  /** What a screen reader says and aria-keyshortcuts names. */
  spoken: string;
  ariaKeys: string;
}

export function shortcutLabel(mac: boolean): ShortcutLabel {
  return mac
    ? { text: "⌘K", spoken: "Command K", ariaKeys: "Meta+K" }
    : { text: "Ctrl K", spoken: "Control K", ariaKeys: "Control+K" };
}

/** The modifier for "open in a new tab" as shown in hints. */
export function modifierLabel(mac: boolean): string {
  return mac ? "⌘" : "Ctrl";
}

/** The parts of a KeyboardEvent the shortcut checks read. */
export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

/** Command-K on a Mac, Control-K elsewhere. Works while typing in a field, as in most apps. */
export function isPaletteShortcut(event: KeyLike, mac: boolean): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "k") return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** Command or Control held (Enter with it opens a new tab). */
export function hasModifier(event: Pick<KeyLike, "metaKey" | "ctrlKey">, mac: boolean): boolean {
  return mac ? event.metaKey : event.ctrlKey;
}

/** Something the person types into: a text field, a select, or editable content. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  // Buttons and boxes are not typed into.
  return !["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image"].includes((el.type ?? "text").toLowerCase());
}

/** "/" with no modifier, outside a field. */
export function isSlashShortcut(event: KeyLike, target: EventTarget | null): boolean {
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  return !isEditableTarget(target);
}
