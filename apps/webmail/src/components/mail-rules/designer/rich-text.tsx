"use client";

import { Bold, Check, Italic, Link2, List, ListOrdered, RemoveFormatting, Underline, Unlink, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cx } from "../../ui";
import { safeUrl, sanitizeHtml } from "./email-design";
import { MergeFieldMenu } from "./fields";

/**
 * A small rich-text editor: bold, italic, underline, links and lists, plus
 * merge fields. What it hands back is always cleaned to the designer's
 * rich-text subset (sanitizeHtml 'inline'), the same cleaning the API does.
 *
 * The editable area is left alone while you type, so the caret never jumps;
 * it is only rewritten when the value changes from outside (undo, another
 * block).
 */
export function RichTextEditor({ label, value, onChange, minHeight = 120 }: { label: string; value: string; onChange: (html: string) => void; minHeight?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const emitted = useRef<string | null>(null);
  const saved = useRef<Range | null>(null);
  const labelId = useId();
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [linking, setLinking] = useState<{ url: string } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || value === emitted.current) return;
    el.innerHTML = sanitizeHtml(value, "inline");
    emitted.current = value;
  }, [value]);

  useEffect(() => {
    const onSelection = () => {
      const el = ref.current;
      const selection = document.getSelection();
      if (!el || !selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      saved.current = range.cloneRange();
      setActive({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline"),
        ul: document.queryCommandState("insertUnorderedList"),
        ol: document.queryCommandState("insertOrderedList"),
        link: Boolean(linkAt(range.startContainer, el)),
      });
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const clean = sanitizeHtml(el.innerHTML, "inline");
    if (clean === emitted.current) return;
    emitted.current = clean;
    onChange(clean);
  };

  const restore = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const range = saved.current;
    const selection = document.getSelection();
    if (range && selection && el.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const command = (name: string, arg?: string) => {
    restore();
    document.execCommand(name, false, arg);
    emit();
  };

  const applyLink = (url: string) => {
    const href = safeUrl(url);
    if (!href) return;
    restore();
    const selection = document.getSelection();
    if (selection && selection.isCollapsed) {
      const a = document.createElement("a");
      a.href = href;
      a.textContent = href.replace(/^mailto:|^tel:/, "");
      document.execCommand("insertHTML", false, a.outerHTML);
    } else {
      document.execCommand("createLink", false, href);
    }
    setLinking(null);
    emit();
  };

  const linkProblem = linking && linking.url.trim() && !safeUrl(linking.url) ? "Use a full address starting with https://, mailto: or tel:." : null;

  return (
    <div className="min-w-0">
      <p id={labelId} className="mb-1 text-[0.8125rem] font-semibold">
        {label}
      </p>
      <div className="rounded-lg border border-line-strong bg-surface focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
        <div role="toolbar" aria-label={`${label} formatting`} className="flex flex-wrap items-center gap-0.5 border-b border-line px-1 py-1">
          <ToolButton title="Bold (Ctrl+B)" icon={Bold} pressed={active.bold} onClick={() => command("bold")} />
          <ToolButton title="Italic (Ctrl+I)" icon={Italic} pressed={active.italic} onClick={() => command("italic")} />
          <ToolButton title="Underline (Ctrl+U)" icon={Underline} pressed={active.underline} onClick={() => command("underline")} />
          <ToolButton
            title={active.link ? "Remove link" : "Link (Ctrl+K)"}
            icon={active.link ? Unlink : Link2}
            pressed={active.link}
            onClick={() => (active.link ? command("unlink") : setLinking({ url: "https://" }))}
          />
          <ToolButton title="Bulleted list" icon={List} pressed={active.ul} onClick={() => command("insertUnorderedList")} />
          <ToolButton title="Numbered list" icon={ListOrdered} pressed={active.ol} onClick={() => command("insertOrderedList")} />
          <ToolButton
            title="Clear formatting"
            icon={RemoveFormatting}
            onClick={() => {
              command("removeFormat");
              command("unlink");
            }}
          />
          <span className="ml-auto">
            <MergeFieldMenu compact onInsert={(tag) => command("insertText", tag)} />
          </span>
        </div>
        {linking ? (
          <div className="flex flex-col gap-1 border-b border-line bg-blush px-2 py-2">
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={linking.url}
                onChange={(e) => setLinking({ url: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyLink(linking.url);
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setLinking(null);
                    restore();
                  }
                }}
                aria-label="Link address"
                inputMode="url"
                className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 font-mono text-[0.8125rem] outline-none focus:border-brand"
              />
              <button type="button" onClick={() => applyLink(linking.url)} disabled={!safeUrl(linking.url)} className="grid size-8 place-items-center rounded-md bg-ink text-bg disabled:opacity-40" aria-label="Add link">
                <Check className="size-4" aria-hidden />
              </button>
              <button type="button" onClick={() => setLinking(null)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface" aria-label="Cancel">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            {linkProblem ? <p className="text-xs text-warn">{linkProblem}</p> : <p className="text-xs text-muted">Select words first to turn them into the link.</p>}
          </div>
        ) : null}
        <div
          ref={ref}
          role="textbox"
          aria-multiline
          aria-labelledby={labelId}
          contentEditable
          suppressContentEditableWarning
          spellCheck
          onFocus={() => document.execCommand("defaultParagraphSeparator", false, "p")}
          onInput={emit}
          onBlur={emit}
          onPaste={(e) => {
            e.preventDefault();
            const html = e.clipboardData.getData("text/html");
            if (html) document.execCommand("insertHTML", false, sanitizeHtml(html, "inline"));
            else document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
            emit();
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
              e.preventDefault();
              setLinking({ url: "https://" });
            }
          }}
          style={{ minHeight }}
          className="max-h-[22rem] overflow-y-auto px-3 py-2.5 text-sm leading-relaxed outline-none [&_a]:text-brand-text [&_a]:underline [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-2 [&_p+ul]:mt-2 [&_ul+p]:mt-2 [&_ol+p]:mt-2 [&_p+ol]:mt-2 [&_ul]:list-disc [&_ul]:pl-5"
        />
      </div>
    </div>
  );
}

function ToolButton({ title, icon: Icon, pressed, onClick }: { title: string; icon: React.ComponentType<{ className?: string }>; pressed?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressed ?? undefined}
      // Keep the text selection: formatting applies to it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cx("grid size-8 place-items-center rounded-md transition-colors", pressed ? "bg-brand-tint text-brand-text" : "text-muted hover:bg-blush hover:text-ink")}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

function linkAt(node: Node | null, root: HTMLElement): HTMLAnchorElement | null {
  let current: Node | null = node;
  while (current && current !== root) {
    if (current instanceof HTMLAnchorElement) return current;
    current = current.parentNode;
  }
  return null;
}
