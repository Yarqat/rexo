"use client";

import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Code,
  Ellipsis,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table,
  TextQuote,
  Trash2,
  Underline,
  Undo2,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Button, cx, IconButton, Popover } from "../ui";

/**
 * The formatting tools shared by the message editor and the signature
 * editor. The browser's own editing does the work (execCommand: old, but
 * still the only built-in way to format a selection, and every browser has
 * it); the server cleans whatever comes out before it is saved or sent.
 */

export const FONTS: Array<{ label: string; value: string }> = [
  { label: "Sans", value: "Arial, Helvetica, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Tahoma", value: "Tahoma, Geneva, sans-serif" },
  { label: "Trebuchet", value: "'Trebuchet MS', Helvetica, sans-serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times", value: "'Times New Roman', Times, serif" },
  { label: "Mono", value: "'Courier New', Courier, monospace" },
];
const SIZES: Array<{ label: string; value: string }> = [
  { label: "Small", value: "2" },
  { label: "Normal", value: "3" },
  { label: "Large", value: "4" },
  { label: "Huge", value: "6" },
];
const BLOCKS: Array<{ label: string; value: string }> = [
  { label: "Normal text", value: "div" },
  { label: "Heading", value: "h2" },
  { label: "Subheading", value: "h3" },
  { label: "Code block", value: "pre" },
];
const TEXT_COLORS = ["#1b1f2a", "#5b6475", "#9aa1ad", "#1f5bff", "#0f8f7e", "#6d45e8", "#c27a00", "#c2347f", "#2b2f38", "#ffffff"];
const HIGHLIGHTS = ["#fff3a3", "#d4f5e9", "#dbe6ff", "#efe3ff", "#ffe2c2", "#ffd9ec"];
const PICTURE_WIDTHS: Array<{ label: string; width: number | null }> = [
  { label: "S", width: 96 },
  { label: "M", width: 200 },
  { label: "L", width: 360 },
  { label: "Fit", width: null },
];
const FORMAT_STATES = ["bold", "italic", "underline", "strikeThrough", "insertUnorderedList", "insertOrderedList"] as const;
type FormatState = (typeof FORMAT_STATES)[number];

/** The link form: what it starts with, and whether it changes a link that is already there. */
export interface LinkDraft {
  url: string;
  text: string;
  editing: boolean;
  /** The picture the link goes on, instead of text. */
  picture: boolean;
}

export interface RichEditorApi {
  /** Runs a formatting command on the remembered selection. */
  command: (name: string, value?: string) => void;
  keep: () => void;
  restore: () => void;
  selectedImg: HTMLImageElement | null;
  setSelectedImg: (img: HTMLImageElement | null) => void;
  link: LinkDraft | null;
  openLink: () => void;
  closeLink: () => void;
  applyLink: (url: string, text: string) => void;
  removeLink: () => void;
  /** Which formats are on where the caret is. */
  active: Record<FormatState, boolean>;
  /** Reports a change made to the content directly (not through a command). */
  changed: () => void;
  /** Props for the contentEditable element. */
  editorProps: {
    onKeyUp: () => void;
    onMouseUp: () => void;
    onBlur: () => void;
    onClick: (e: React.MouseEvent<HTMLDivElement>) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  };
}

/* ------------------------------ DOM helpers ------------------------------ */
// Changes to elements are made here, outside the components, so React's rules about state stay intact.

/** Text before the caret in the caret's own block, and that block. */
function blockBeforeCaret(root: HTMLElement): { text: string; block: HTMLElement } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return null;
  let block: Node | null = range.startContainer;
  while (block && block !== root && !(block instanceof HTMLElement && /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE)$/.test(block.tagName))) block = block.parentNode;
  const container = (block as HTMLElement | null) ?? root;
  const before = document.createRange();
  before.selectNodeContents(container);
  before.setEnd(range.startContainer, range.startOffset);
  return { text: before.toString(), block: container };
}

function closestInEditor(root: HTMLElement | null, tag: string): HTMLElement | null {
  let n: Node | null = window.getSelection()?.anchorNode ?? null;
  while (n && n !== root) {
    if (n.nodeName === tag) return n as HTMLElement;
    n = n.parentNode;
  }
  return null;
}

function normaliseLink(input: string): string {
  const url = input.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) return `mailto:${url}`;
  if (/^\+?[\d\s().-]{6,}$/.test(url)) return `tel:${url.replace(/[^\d+]/g, "")}`;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) return url;
  return `https://${url}`;
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function linkPicture(img: HTMLImageElement, url: string): void {
  const wrap = img.parentElement;
  if (wrap instanceof HTMLAnchorElement) {
    wrap.href = url;
    return;
  }
  const a = document.createElement("a");
  a.href = url;
  img.replaceWith(a);
  a.appendChild(img);
}

function setHref(a: HTMLElement, url: string): void {
  a.setAttribute("href", url);
}

function sizePicture(img: HTMLImageElement, width: number | null): void {
  img.removeAttribute("height");
  if (width === null) {
    img.removeAttribute("width");
    img.style.width = "";
  } else {
    img.setAttribute("width", String(width));
    img.style.width = `${width}px`;
  }
  img.style.maxWidth = "100%";
  img.style.height = "auto";
}

function roundPicture(img: HTMLImageElement): void {
  if (img.style.borderRadius) img.style.borderRadius = "";
  else img.style.borderRadius = (Number(img.getAttribute("width")) || 999) <= 128 ? "9999px" : "12px";
}

/** A picture is aligned by the block around it, which every mail app understands. */
function alignPicture(root: HTMLElement | null, img: HTMLImageElement, value: "left" | "center" | "right"): void {
  const target = img.parentElement instanceof HTMLAnchorElement ? img.parentElement : img;
  let block = target.parentElement;
  if (!block || block === root || block.tagName !== "DIV" || block.childNodes.length > 2) {
    const wrap = document.createElement("div");
    target.replaceWith(wrap);
    wrap.appendChild(target);
    block = wrap;
  }
  block.style.textAlign = value;
}

function describePicture(img: HTMLImageElement, text: string): void {
  img.setAttribute("alt", text.slice(0, 200));
}

function removeNode(node: Node): void {
  node.parentNode?.removeChild(node);
}

function queryStates(): Record<FormatState, boolean> {
  const out = {} as Record<FormatState, boolean>;
  for (const name of FORMAT_STATES) {
    try {
      out[name] = document.queryCommandState(name);
    } catch {
      out[name] = false;
    }
  }
  return out;
}

const NO_STATES = Object.fromEntries(FORMAT_STATES.map((n) => [n, false])) as Record<FormatState, boolean>;

/* ---------------------------------- Hook --------------------------------- */

export function useRichEditor(editor: React.RefObject<HTMLDivElement | null>, onChange: () => void): RichEditorApi {
  const savedRange = useRef<Range | null>(null);
  const [selectedImg, setSelectedImg] = useState<HTMLImageElement | null>(null);
  const [link, setLink] = useState<LinkDraft | null>(null);
  const [active, setActive] = useState<Record<FormatState, boolean>>(NO_STATES);

  const keep = useCallback(() => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && editor.current?.contains(selection.anchorNode)) {
      savedRange.current = selection.getRangeAt(0).cloneRange();
      setActive(queryStates());
    }
  }, [editor]);
  const restore = useCallback(() => {
    editor.current?.focus();
    const selection = window.getSelection();
    if (savedRange.current && selection && editor.current?.contains(savedRange.current.startContainer)) {
      selection.removeAllRanges();
      selection.addRange(savedRange.current);
    }
  }, [editor]);
  const changed = useCallback(() => {
    onChange();
    setActive(queryStates());
  }, [onChange]);
  const command = useCallback(
    (name: string, value?: string) => {
      restore();
      document.execCommand(name, false, value);
      keep();
      changed();
    },
    [keep, restore, changed],
  );

  const openLink = useCallback(() => {
    keep();
    const existing = closestInEditor(editor.current, "A");
    setLink({
      url: existing?.getAttribute("href")?.replace(/^mailto:|^tel:/, "") ?? (selectedImg?.parentElement instanceof HTMLAnchorElement ? (selectedImg.parentElement.getAttribute("href") ?? "") : ""),
      text: existing || selectedImg ? "" : (window.getSelection()?.toString() ?? ""),
      editing: !!existing,
      picture: !!selectedImg,
    });
  }, [editor, keep, selectedImg]);

  const closeLink = useCallback(() => setLink(null), []);

  const applyLink = useCallback(
    (raw: string, text: string) => {
      const draft = link;
      setLink(null);
      if (!raw.trim()) return;
      const url = normaliseLink(raw);
      if (draft?.picture && selectedImg?.isConnected) {
        linkPicture(selectedImg, url);
        changed();
        return;
      }
      restore();
      const existing = closestInEditor(editor.current, "A");
      if (existing) {
        setHref(existing, url);
        changed();
        return;
      }
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) command("createLink", url);
      else command("insertHTML", `<a href="${escapeAttr(url)}">${escapeAttr(text.trim() || raw.trim())}</a>&nbsp;`);
    },
    [link, selectedImg, restore, editor, changed, command],
  );

  const removeLink = useCallback(() => {
    setLink(null);
    command("unlink");
  }, [command]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === "k") {
      e.preventDefault();
      openLink();
      return;
    }
    if (mod && e.shiftKey && (e.key === "7" || e.key === "&")) {
      e.preventDefault();
      command("insertOrderedList");
      return;
    }
    if (mod && e.shiftKey && (e.key === "8" || e.key === "*")) {
      e.preventDefault();
      command("insertUnorderedList");
      return;
    }
    if (mod && e.shiftKey && key === "x") {
      e.preventDefault();
      command("strikeThrough");
      return;
    }
    if (e.key === "Tab" && !mod && !e.altKey && closestInEditor(editor.current, "LI")) {
      // Inside a list, Tab moves the item in or out, as in a word processor.
      e.preventDefault();
      command(e.shiftKey ? "outdent" : "indent");
      return;
    }
    if (e.key === " " && !mod && editor.current) {
      // Quick formatting while typing: "- " or "* " starts a list, "1. " a numbered one, "> " a quote.
      const at = blockBeforeCaret(editor.current);
      if (!at || at.block.closest("li,pre,blockquote")) return;
      const marker = at.text.replace(/ /g, " ");
      const action = marker === "-" || marker === "*" ? "insertUnorderedList" : marker === "1." ? "insertOrderedList" : marker === ">" ? "quote" : null;
      if (!action) return;
      e.preventDefault();
      for (let i = 0; i < marker.length; i++) document.execCommand("delete");
      if (action === "quote") document.execCommand("formatBlock", false, "blockquote");
      else document.execCommand(action);
      keep();
      changed();
    }
  };

  return {
    command,
    keep,
    restore,
    selectedImg,
    setSelectedImg,
    link,
    openLink,
    closeLink,
    applyLink,
    removeLink,
    active,
    changed,
    editorProps: {
      onKeyUp: keep,
      onMouseUp: keep,
      onBlur: keep,
      onKeyDown,
      onClick: (e) => {
        const target = e.target as HTMLElement;
        setSelectedImg(target.tagName === "IMG" ? (target as HTMLImageElement) : null);
      },
    },
  };
}

/* -------------------------------- Toolbar -------------------------------- */

function Swatches({ colors, onPick, label, none }: { colors: string[]; onPick: (c: string | null) => void; label: string; none?: string }) {
  return (
    <div className="grid gap-2 p-1.5">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <div className="grid grid-cols-5 gap-1.5">
        {colors.map((c) => (
          <button key={c} type="button" aria-label={c} title={c} onClick={() => onPick(c)} className="size-8 rounded-lg border border-line focus-visible:ring-2 focus-visible:ring-brand" style={{ background: c }} />
        ))}
      </div>
      {none && (
        <button type="button" onClick={() => onPick(null)} className="rounded-lg px-2 py-1.5 text-left text-xs font-medium hover:bg-blush">
          {none}
        </button>
      )}
      <label className="flex items-center gap-2 text-xs text-muted">
        Any colour
        <input type="color" defaultValue="#1f5bff" onChange={(e) => onPick(e.target.value)} className="h-7 w-10 cursor-pointer rounded border border-line bg-transparent" />
      </label>
    </div>
  );
}

const selectClass = "h-8 rounded-lg bg-transparent px-1.5 text-xs font-medium text-ink hover:bg-blush focus-visible:outline-2 focus-visible:outline-brand";
const ALIGNS = [
  ["justifyLeft", "Left", AlignLeft],
  ["justifyCenter", "Centre", AlignCenter],
  ["justifyRight", "Right", AlignRight],
  ["justifyFull", "Justified", AlignJustify],
] as const;

export function FormatToolbar({
  ed,
  editor,
  label,
  onPickImages,
  onSource,
  full = true,
  collapsible = false,
}: {
  ed: RichEditorApi;
  editor: React.RefObject<HTMLDivElement | null>;
  label: string;
  /** Called with picked files; the caller uploads and places them. */
  onPickImages?: (files: File[]) => void;
  /** Switches to the HTML view. */
  onSource?: () => void;
  /** All tools; off keeps the bar short (signatures). */
  full?: boolean;
  /** Keeps the less used tools behind "More formatting", so the bar fits on one row. */
  collapsible?: boolean;
}) {
  const [more, setMore] = useState(false);
  const extra = full && (!collapsible || more);
  const imageInput = useRef<HTMLInputElement>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [hover, setHover] = useState<[number, number]>([0, 0]);
  const tool = "!size-8";

  const insertTable = (rows: number, cols: number) => {
    setTableOpen(false);
    const cell = `<td style="border:1px solid #d9dde4;padding:6px 10px;min-width:60px;vertical-align:top"><br></td>`;
    const body = Array.from({ length: rows }, () => `<tr>${cell.repeat(cols)}</tr>`).join("");
    ed.command("insertHTML", `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0"><tbody>${body}</tbody></table><div><br></div>`);
  };

  return (
    <>
      <div
        role="toolbar"
        aria-label={label}
        className="flex flex-wrap items-center gap-0.5 px-1.5 py-1"
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag !== "INPUT" && tag !== "SELECT" && tag !== "OPTION") e.preventDefault();
        }}
      >
        {full && (
          <>
            <IconButton label="Undo" shortcut="Ctrl+Z" onClick={() => ed.command("undo")} className={tool}>
              <Undo2 className="size-4" aria-hidden />
            </IconButton>
            <IconButton label="Redo" shortcut="Ctrl+Shift+Z" onClick={() => ed.command("redo")} className={tool}>
              <Redo2 className="size-4" aria-hidden />
            </IconButton>
            <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
            {extra && (
              <select aria-label="Text style" value="" onFocus={ed.keep} onChange={(e) => e.target.value && ed.command("formatBlock", e.target.value)} className={selectClass}>
                <option value="">Style</option>
                {BLOCKS.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
        <select aria-label="Font" value="" onFocus={ed.keep} onChange={(e) => e.target.value && ed.command("fontName", e.target.value)} className={selectClass}>
          <option value="">Font</option>
          {FONTS.map((f) => (
            <option key={f.label} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select aria-label="Text size" value="" onFocus={ed.keep} onChange={(e) => e.target.value && ed.command("fontSize", e.target.value)} className={selectClass}>
          <option value="">Size</option>
          {SIZES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
        <IconButton label="Bold" shortcut="Ctrl+B" active={ed.active.bold} aria-pressed={ed.active.bold} onClick={() => ed.command("bold")} className={tool}>
          <Bold className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Italic" shortcut="Ctrl+I" active={ed.active.italic} aria-pressed={ed.active.italic} onClick={() => ed.command("italic")} className={tool}>
          <Italic className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Underline" shortcut="Ctrl+U" active={ed.active.underline} aria-pressed={ed.active.underline} onClick={() => ed.command("underline")} className={tool}>
          <Underline className="size-4" aria-hidden />
        </IconButton>
        {extra && (
          <IconButton label="Strikethrough" shortcut="Ctrl+Shift+X" active={ed.active.strikeThrough} aria-pressed={ed.active.strikeThrough} onClick={() => ed.command("strikeThrough")} className={tool}>
            <Strikethrough className="size-4" aria-hidden />
          </IconButton>
        )}
        <Popover label="Text colour" icon={<Baseline className="size-4" aria-hidden />} width="w-56" buttonClassName={tool} onOpenChange={(open) => open && ed.keep()}>
          {(close) => (
            <Swatches
              label="Text colour"
              colors={TEXT_COLORS}
              none="Automatic"
              onPick={(c) => {
                close();
                ed.command("foreColor", c ?? "#1b1f2a");
              }}
            />
          )}
        </Popover>
        {extra && (
          <Popover label="Highlight" icon={<Highlighter className="size-4" aria-hidden />} width="w-56" buttonClassName={tool} onOpenChange={(open) => open && ed.keep()}>
            {(close) => (
              <Swatches
                label="Highlight"
                colors={HIGHLIGHTS}
                none="No highlight"
                onPick={(c) => {
                  close();
                  // As a style rather than an old-style attribute, so the background survives cleaning.
                  document.execCommand("styleWithCSS", false, "true");
                  ed.command("hiliteColor", c ?? "transparent");
                  document.execCommand("styleWithCSS", false, "false");
                }}
              />
            )}
          </Popover>
        )}
        <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
        <Popover label="Align" icon={<AlignLeft className="size-4" aria-hidden />} width="w-44" buttonClassName={tool} onOpenChange={(open) => open && ed.keep()}>
          {(close) => (
            <div className="grid gap-0.5 p-1">
              {ALIGNS.map(([cmd, name, Icon]) => (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => {
                    close();
                    ed.command(cmd);
                  }}
                  className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-blush"
                >
                  <Icon className="size-4 text-muted" aria-hidden /> {name}
                </button>
              ))}
            </div>
          )}
        </Popover>
        <IconButton label="Bulleted list" shortcut="Ctrl+Shift+8" active={ed.active.insertUnorderedList} aria-pressed={ed.active.insertUnorderedList} onClick={() => ed.command("insertUnorderedList")} className={tool}>
          <List className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Numbered list" shortcut="Ctrl+Shift+7" active={ed.active.insertOrderedList} aria-pressed={ed.active.insertOrderedList} onClick={() => ed.command("insertOrderedList")} className={tool}>
          <ListOrdered className="size-4" aria-hidden />
        </IconButton>
        {extra && (
          <>
            <IconButton label="Indent less" shortcut="Shift+Tab" onClick={() => ed.command("outdent")} className={tool}>
              <IndentDecrease className="size-4" aria-hidden />
            </IconButton>
            <IconButton label="Indent more" shortcut="Tab" onClick={() => ed.command("indent")} className={tool}>
              <IndentIncrease className="size-4" aria-hidden />
            </IconButton>
            <IconButton label="Quote" onClick={() => ed.command("formatBlock", "blockquote")} className={tool}>
              <TextQuote className="size-4" aria-hidden />
            </IconButton>
          </>
        )}
        <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
        <IconButton label="Add link" shortcut="Ctrl+K" active={!!ed.link} aria-expanded={!!ed.link} onClick={() => (ed.link ? ed.closeLink() : ed.openLink())} className={tool}>
          <LinkIcon className="size-4" aria-hidden />
        </IconButton>
        {onPickImages && (
          <IconButton
            label="Insert picture"
            onClick={() => {
              ed.keep();
              imageInput.current?.click();
            }}
            className={tool}
          >
            <ImagePlus className="size-4" aria-hidden />
          </IconButton>
        )}
        {extra && (
          <Popover
            label="Insert table"
            icon={<Table className="size-4" aria-hidden />}
            width="w-auto"
            buttonClassName={tool}
            open={tableOpen}
            onOpenChange={(open) => {
              if (open) ed.keep();
              setTableOpen(open);
              setHover([0, 0]);
            }}
          >
            {() => (
              <div className="grid gap-1.5 p-2">
                <p className="text-xs font-semibold text-muted">{hover[0] ? `${hover[0]} × ${hover[1]} table` : "Insert a table"}</p>
                <div className="grid grid-cols-6 gap-1" onMouseLeave={() => setHover([0, 0])}>
                  {Array.from({ length: 36 }, (_, i) => {
                    const r = Math.floor(i / 6) + 1;
                    const c = (i % 6) + 1;
                    const on = r <= hover[0] && c <= hover[1];
                    return (
                      <button
                        key={i}
                        type="button"
                        aria-label={`${r} rows, ${c} columns`}
                        onMouseEnter={() => setHover([r, c])}
                        onFocus={() => setHover([r, c])}
                        onClick={() => insertTable(r, c)}
                        className={cx("size-5 rounded-[4px] border", on ? "border-brand bg-brand-tint" : "border-line-strong")}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </Popover>
        )}
        {(!full || extra) && (
          <>
            <IconButton label="Divider line" onClick={() => ed.command("insertHTML", '<hr style="border:0;border-top:1px solid #d9dde4;margin:10px 0"><div><br></div>')} className={tool}>
              <Minus className="size-4" aria-hidden />
            </IconButton>
            <IconButton label="Remove formatting" onClick={() => ed.command("removeFormat")} className={tool}>
              <RemoveFormatting className="size-4" aria-hidden />
            </IconButton>
          </>
        )}
        {full && collapsible && (
          <IconButton label={more ? "Fewer formatting tools" : "More formatting: styles, highlight, indents, tables"} active={more} aria-expanded={more} onClick={() => setMore((m) => !m)} className={tool}>
            <Ellipsis className="size-4" aria-hidden />
          </IconButton>
        )}
        {onSource && (!full || extra) && (
          <IconButton label="Edit as HTML" onClick={onSource} className={cx(tool, "ml-auto")}>
            <Code className="size-4" aria-hidden />
          </IconButton>
        )}
        {onPickImages && (
          <input
            ref={imageInput}
            type="file"
            multiple
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              onPickImages(files);
            }}
          />
        )}
      </div>

      {ed.link && <LinkForm key={`${ed.link.url}|${ed.link.text}|${ed.link.editing}`} ed={ed} draft={ed.link} />}
      {ed.selectedImg?.isConnected && <PictureBar key={ed.selectedImg.src} ed={ed} editor={editor} img={ed.selectedImg} />}
    </>
  );
}

function LinkForm({ ed, draft }: { ed: RichEditorApi; draft: LinkDraft }) {
  const [url, setUrl] = useState(draft.url);
  const [text, setText] = useState(draft.text);
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-t border-line px-2 py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ed.applyLink(url, text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          ed.closeLink();
          ed.restore();
        }
      }}
    >
      {!draft.picture && !draft.editing && (
        <input aria-label="Text to show" placeholder="Text to show" value={text} onChange={(e) => setText(e.target.value)} className="h-8 w-40 min-w-0 rounded-lg border border-line-strong bg-surface px-2.5 text-sm outline-none focus:border-brand" />
      )}
      <input
        autoFocus
        aria-label="Link address"
        placeholder="example.org, name@example.org or a phone number"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-2.5 text-sm outline-none focus:border-brand"
      />
      <Button type="submit" variant="primary" className="h-8 px-3 text-xs">
        {draft.editing ? "Update link" : "Add link"}
      </Button>
      {draft.editing && (
        <Button variant="ghost" className="h-8 px-2 text-xs" onClick={ed.removeLink}>
          Remove link
        </Button>
      )}
    </form>
  );
}

/** Controls for the picture clicked in the editor: size, shape, alignment, link, description. */
function PictureBar({ ed, editor, img }: { ed: RichEditorApi; editor: React.RefObject<HTMLDivElement | null>; img: HTMLImageElement }) {
  const [width, setWidth] = useState<number | null>(() => Number(img.getAttribute("width")) || null);
  const [round, setRound] = useState(() => !!img.style.borderRadius);
  const btn = (on: boolean) => cx("h-7 rounded-lg px-2", on ? "bg-brand text-white" : "hover:bg-surface");
  return (
    <div className="flex flex-wrap items-center gap-1 border-t border-line bg-brand-tint/50 px-2 py-1.5 text-xs" onMouseDown={(e) => e.target instanceof HTMLButtonElement && e.preventDefault()}>
      <span className="mr-1 font-semibold">Picture</span>
      {PICTURE_WIDTHS.map((p) => (
        <button
          key={p.label}
          type="button"
          onClick={() => {
            sizePicture(img, p.width);
            setWidth(p.width);
            ed.changed();
          }}
          aria-pressed={width === p.width}
          title={p.width ? `${p.width} pixels wide` : "As wide as the message allows"}
          className={btn(width === p.width)}
        >
          {p.label}
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-line-strong" aria-hidden />
      {(["left", "center", "right"] as const).map((side) => {
        const Icon = side === "left" ? AlignLeft : side === "center" ? AlignCenter : AlignRight;
        return (
          <button
            key={side}
            type="button"
            onClick={() => {
              alignPicture(editor.current, img, side);
              ed.changed();
            }}
            className={btn(false)}
            aria-label={side === "center" ? "Picture in the centre" : `Picture on the ${side}`}
          >
            <Icon className="size-3.5" aria-hidden />
          </button>
        );
      })}
      <span className="mx-1 h-4 w-px bg-line-strong" aria-hidden />
      <button
        type="button"
        onClick={() => {
          roundPicture(img);
          setRound((r) => !r);
          ed.changed();
        }}
        aria-pressed={round}
        className={btn(round)}
      >
        Rounded
      </button>
      <button type="button" onClick={ed.openLink} className={btn(false)}>
        Link
      </button>
      <input
        aria-label="Picture description, read aloud to people who cannot see it"
        placeholder="Description"
        defaultValue={img.getAttribute("alt") ?? ""}
        onChange={(e) => describePicture(img, e.target.value)}
        onBlur={ed.changed}
        className="h-7 w-32 min-w-0 rounded-lg border border-line-strong bg-surface px-2 text-xs outline-none focus:border-brand"
      />
      <IconButton
        label="Remove picture"
        className="!size-7 ml-auto"
        onClick={() => {
          removeNode(img);
          ed.setSelectedImg(null);
          ed.changed();
        }}
      >
        <Trash2 className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}
