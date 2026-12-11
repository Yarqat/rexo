"use client";

import { BookOpen, Briefcase, Minimize2, Sparkles, Square, Undo2, Wand2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher } from "@/lib/client/api";
import { streamDraft } from "@/lib/client/ai";
import { type AiStatus, type DraftAction, draftToHtml, joinPlainText, ownBlockCount, splitPlainText, type EditorBlock } from "@/lib/shared/ai-text";
import { Button, cx, InlineError, Menu } from "../ui";

/** Whether AI drafting is on for this mailbox's domain. Asked once per page; off until the answer says otherwise. */
export function useAiStatus(): AiStatus | null {
  const { data } = useSWR<AiStatus, ApiError>("/mailapi/ai/status", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  return data?.enabled ? data : null;
}

/**
 * How the assistant reaches the compose window's text. Only the person's own
 * part is rewritten: their signature and the quoted message stay as they are.
 */
export interface ComposeAiBridge {
  ownText(): string;
  /** Remembers the current text so it can be put back, and clears the person's own part for the draft. */
  begin(): void;
  /** Shows the draft so far in place of the person's own part. */
  write(full: string): void;
  /** Keeps the draft as part of the message (still unsent, for the person to review). */
  commit(): void;
  /** Puts back the text from before `begin`. */
  restore(changed: boolean): void;
  /** Inserts text at the cursor, or at the start of the message. */
  insert(text: string): void;
}

interface BridgeOptions {
  editor: React.RefObject<HTMLDivElement | null>;
  html: React.RefObject<string>;
  format: () => "html" | "text";
  getText: () => string;
  setText: (text: string) => void;
  touch: () => void;
}

function blocksOf(el: HTMLElement): EditorBlock[] {
  return [...el.childNodes].map((node) => ({
    tag: node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement).tagName : "#text",
    text: node.textContent ?? "",
    signature: node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).hasAttribute("data-rexo-signature"),
  }));
}

export function useComposeAi(options: BridgeOptions): ComposeAiBridge {
  const opts = useRef(options);
  useEffect(() => {
    opts.current = options;
  });
  const snapshot = useRef<{ format: "html" | "text"; value: string; rest: string } | null>(null);
  const holder = useRef<HTMLDivElement | null>(null);

  const ownText = useCallback((): string => {
    const o = opts.current;
    if (o.format() === "text") return splitPlainText(o.getText()).own;
    const el = o.editor.current;
    if (!el) return "";
    const count = ownBlockCount(blocksOf(el));
    return [...el.childNodes]
      .slice(0, count)
      .map((node) => (node.nodeType === Node.ELEMENT_NODE ? ((node as HTMLElement).innerText ?? node.textContent ?? "") : (node.textContent ?? "")))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }, []);

  const begin = useCallback(() => {
    const o = opts.current;
    if (o.format() === "text") {
      const value = o.getText();
      snapshot.current = { format: "text", value, rest: splitPlainText(value).rest };
      return;
    }
    const el = o.editor.current;
    if (!el) return;
    snapshot.current = { format: "html", value: el.innerHTML, rest: "" };
    const nodes = [...el.childNodes];
    const count = ownBlockCount(blocksOf(el));
    for (const node of nodes.slice(0, count)) node.remove();
    const box = document.createElement("div");
    box.dataset.rexoAiDraft = "";
    el.insertBefore(box, el.firstChild);
    // Keep a blank line between the draft and the signature or quote.
    if (count < nodes.length) {
      const spacer = document.createElement("div");
      spacer.innerHTML = "<br>";
      box.after(spacer);
    }
    holder.current = box;
  }, []);

  const write = useCallback((full: string) => {
    const o = opts.current;
    const snap = snapshot.current;
    if (!snap) return;
    if (snap.format === "text") {
      o.setText(joinPlainText(full, snap.rest));
      return;
    }
    if (holder.current) holder.current.innerHTML = draftToHtml(full);
    o.html.current = o.editor.current?.innerHTML ?? "";
  }, []);

  const commit = useCallback(() => {
    const o = opts.current;
    if (holder.current) {
      delete holder.current.dataset.rexoAiDraft;
      holder.current = null;
      o.html.current = o.editor.current?.innerHTML ?? "";
    }
    o.touch();
  }, []);

  const restore = useCallback((changed: boolean) => {
    const o = opts.current;
    const snap = snapshot.current;
    if (!snap) return;
    if (snap.format === "text") o.setText(snap.value);
    else if (o.editor.current) {
      o.editor.current.innerHTML = snap.value;
      o.html.current = snap.value;
    }
    holder.current = null;
    snapshot.current = null;
    if (changed) o.touch();
  }, []);

  const insert = useCallback((text: string) => {
    const o = opts.current;
    if (o.format() === "text") {
      const area = o.editor.current as unknown as HTMLTextAreaElement | null;
      const value = o.getText();
      const at = area && document.activeElement === area ? area.selectionStart : 0;
      o.setText(`${value.slice(0, at)}${text}${at === 0 && value ? "\n\n" : ""}${value.slice(at)}`);
      return;
    }
    const el = o.editor.current;
    if (!el) return;
    el.focus();
    const selection = window.getSelection();
    if (selection && (!selection.anchorNode || !el.contains(selection.anchorNode))) {
      const range = document.createRange();
      range.setStart(el, 0);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    // The same built-in editing command the formatting buttons use, so the browser's own undo works.
    document.execCommand("insertHTML", false, draftToHtml(text));
    o.html.current = el.innerHTML;
    o.touch();
  }, []);

  return { ownText, begin, write, commit, restore, insert };
}

const LABELS: Record<Exclude<DraftAction, "draft">, string> = { improve: "Improve", shorter: "Shorter", formal: "More formal" };

/**
 * The AI buttons in compose: "Draft with AI" with an instruction, the three
 * rewrites, and saved answers. The draft streams into the message for the
 * person to review; nothing is ever sent without them pressing Send.
 */
export function AiAssist({
  status,
  bridge,
  csrf,
  subject,
  original,
}: {
  status: AiStatus;
  bridge: ComposeAiBridge;
  csrf: string;
  subject: string;
  /** The message being answered or forwarded, read by the server from the mailbox. */
  original?: { folder: string; uid: number };
}) {
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [running, setRunning] = useState<DraftAction | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [canUndo, setCanUndo] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);

  const run = async (action: DraftAction) => {
    if (running) return;
    setError("");
    setNotice("");
    const draft = bridge.ownText();
    if (action !== "draft" && !draft) {
      setError("Write something first, then ask the assistant to rework it.");
      return;
    }
    if (action === "draft" && !instruction.trim() && !original && !draft) {
      setError("Say what the email should be about.");
      box.current?.focus();
      return;
    }
    if (canUndo) setCanUndo(false);
    const controller = new AbortController();
    abort.current = controller;
    setRunning(action);
    bridge.begin();
    let text = "";
    try {
      const done = await streamDraft(
        { action, instruction: instruction.trim() || undefined, subject: subject.trim() || undefined, draft: draft || undefined, original },
        csrf,
        {
          signal: controller.signal,
          onText: (delta) => {
            text += delta;
            bridge.write(text);
          },
        },
      );
      if (!text.trim()) {
        bridge.restore(false);
        setError(done.message ?? "The assistant returned nothing. Try again, or rephrase your instruction.");
      } else {
        bridge.commit();
        setCanUndo(true);
        if (done.message) setNotice(done.message);
        if (action === "draft") {
          setOpen(false);
          setInstruction("");
        }
      }
    } catch (err) {
      bridge.restore(false);
      if (!(err instanceof ApiError && err.code === "aborted")) setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      abort.current = null;
      setRunning(null);
    }
  };

  const stop = () => abort.current?.abort();
  const busy = running !== null;

  return (
    <div className="shrink-0 border-t border-line px-3 py-2" aria-label="AI drafting">
      <div role="toolbar" aria-label="AI drafting" className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          disabled={busy}
          title={status.notice ?? undefined}
          onClick={() => setOpen((v) => !v)}
          className={cx(
            "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors disabled:opacity-50",
            open ? "bg-brand-tint text-brand-text" : "text-ink hover:bg-blush",
          )}
        >
          <Sparkles className="size-3.5" aria-hidden />
          Draft with AI
        </button>
        {(Object.keys(LABELS) as Array<keyof typeof LABELS>).map((action) => (
          <button
            key={action}
            type="button"
            disabled={busy}
            title={status.notice ?? undefined}
            onClick={() => void run(action)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-muted transition-colors hover:bg-blush hover:text-ink disabled:opacity-50"
          >
            {action === "improve" ? <Wand2 className="size-3.5" aria-hidden /> : action === "shorter" ? <Minimize2 className="size-3.5" aria-hidden /> : <Briefcase className="size-3.5" aria-hidden />}
            {LABELS[action]}
          </button>
        ))}
        {status.savedAnswers.length > 0 ? (
          <Menu
            label="Insert a saved answer"
            icon={<BookOpen className="size-4" aria-hidden />}
            heading="Saved answers"
            up
            align="left"
            buttonClassName="!size-8"
            items={status.savedAnswers.map((answer) => ({ label: answer.title, onSelect: () => bridge.insert(answer.body) }))}
          />
        ) : null}
        {busy ? (
          <span className="ml-auto inline-flex items-center gap-2 text-xs text-muted" role="status">
            <span className="size-2 animate-pulse rounded-full bg-brand" aria-hidden />
            Writing
            <Button variant="ghost" className="h-8 px-3 text-xs" onClick={stop}>
              <Square className="size-3" aria-hidden />
              Stop
            </Button>
          </span>
        ) : canUndo ? (
          <Button
            variant="ghost"
            className="ml-auto h-8 px-3 text-xs"
            onClick={() => {
              bridge.restore(true);
              setCanUndo(false);
              setNotice("");
            }}
          >
            <Undo2 className="size-3.5" aria-hidden />
            Undo
          </Button>
        ) : null}
      </div>

      {open ? (
        <form
          className="mt-2 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void run("draft");
          }}
        >
          <label htmlFor="ai-instruction" className="text-xs font-semibold">
            {original ? "What should the reply say?" : "What should the email say?"}
          </label>
          <textarea
            id="ai-instruction"
            ref={box}
            rows={2}
            maxLength={2000}
            value={instruction}
            disabled={busy}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                // Ctrl+Enter writes the draft here; it must not reach compose, where it would send.
                e.preventDefault();
                e.stopPropagation();
                void run("draft");
              }
            }}
            placeholder={original ? "Accept politely and ask for Tuesday" : "Ask the supplier for a quote for 200 boxes, delivery in March"}
            className="w-full resize-none rounded-xl border border-line-strong bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="brand" className="h-8 px-3 text-xs" busy={running === "draft"}>
              Write draft
            </Button>
            <Button variant="ghost" className="h-8 px-3 text-xs" disabled={busy} onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
          {status.notice ? <p className="text-xs leading-relaxed text-muted">{status.notice} You review the draft and decide whether to send it.</p> : null}
        </form>
      ) : null}

      {notice ? (
        <p role="status" className="mt-2 rounded-xl bg-sun-tint px-3 py-2 text-xs">
          {notice}
        </p>
      ) : null}
      {error ? (
        <div className="mt-2">
          <InlineError>{error}</InlineError>
        </div>
      ) : null}
    </div>
  );
}
