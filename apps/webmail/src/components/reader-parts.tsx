"use client";

import { AtSign, BadgeCheck, CalendarClock, Download, FileArchive, FileImage, FileSpreadsheet, FileText, ImageOff, Loader2, NotebookPen, Paperclip, Send, ShieldAlert, ShieldCheck, Sparkles, UserRound, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher, messageOf, withAccount } from "@/lib/client/api";
import { assetUrl } from "@/lib/client/assets";
import { displayName, fileSize } from "@/lib/client/format";
import { highlightDocument } from "@/lib/client/highlight";
import { noteKey, saveNote } from "@/lib/client/mail-api";
import { scheduleProblem, sendLaterPresets, whenLabel } from "@/lib/client/schedule";
import { buildFrameDocument } from "@/lib/shared/frame";
import type { AttachmentInfo, MessageDetail, MessageSummary } from "@/lib/shared/types";
import { TimePicker } from "./snooze-menu";
import { Button, cx, IconButton, InlineError, Popover, useToast } from "./ui";

/* ------------------------------ Trust strips ------------------------------ */

const WARNINGS: Record<NonNullable<MessageDetail["senderWarning"]>, { tone: "warn" | "info"; text: (d: MessageDetail) => string }> = {
  "name-looks-like-other-address": { tone: "warn", text: () => "The name on this message looks like an address, but the mail came from a different one. Check the sender before you reply or open anything." },
  "lookalike-domain": { tone: "warn", text: (d) => `${d.from[0]?.address.split("@")[1] ?? "This address"} looks like a familiar address but is spelled differently. Be careful with links and attachments.` },
  "auth-failed": { tone: "warn", text: (d) => `This message failed the checks that confirm who sent it, so it may not really be from ${d.auth?.domain ?? d.from[0]?.address.split("@")[1] ?? "this sender"}.` },
  "first-time-sender": { tone: "info", text: () => "You have not written to this address before, and it is not in your contacts." },
};

export function SenderWarning({ detail }: { detail: MessageDetail }) {
  if (!detail.senderWarning) return null;
  const w = WARNINGS[detail.senderWarning];
  if (!w) return null;
  return (
    <p role={w.tone === "warn" ? "alert" : undefined} className={cx("mb-3 flex items-start gap-2 rounded-xl px-3 py-2 text-xs", w.tone === "warn" ? "bg-sun-tint text-ink" : "bg-blush text-muted")}>
      {w.tone === "warn" ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-sun-ink" aria-hidden /> : <UserRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      <span>{w.text(detail)}</span>
    </p>
  );
}

/** A small tick when the sender's own domain vouched for the message. */
export function VerifiedMark({ detail }: { detail: MessageDetail | undefined }) {
  if (detail?.auth?.dmarc !== "pass") return null;
  return (
    <span className="inline-flex shrink-0 items-center text-brand-text" title={`Verified: ${detail.auth.domain ?? "the sender's domain"} confirmed this message`}>
      <BadgeCheck className="size-4" aria-hidden />
      <span className="sr-only">Verified sender</span>
    </span>
  );
}

/** "To hello@example.org": mail that arrived at one of the mailbox's other addresses. */
export function AliasBadge({ summary, me, aliases }: { summary: MessageSummary; me: string; aliases: string[] }) {
  const mine = me.toLowerCase();
  const recipients = [...summary.to, ...summary.cc].map((a) => a.address.toLowerCase());
  if (recipients.length === 0 || recipients.includes(mine)) return null;
  // Only addresses this mailbox owns count: another person on the same domain is not an alias.
  const alias = recipients.find((a) => aliases.includes(a));
  if (!alias) return null;
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-sky-tint px-1.5 text-[0.7rem] font-medium text-sky-ink" title="Sent to another of your addresses">
      <AtSign className="size-3" aria-hidden />
      {alias}
    </span>
  );
}

/** Remote images and trackers: blocked until asked for. */
export function ImagesStrip({ detail, loading, onLoad, onTrust, sender }: { detail: MessageDetail; loading: boolean; onLoad: () => void; onTrust?: () => void; sender: string }) {
  const info = detail.remoteImages;
  const blocked = info ? !info.loaded && info.count > 0 : detail.hasRemoteImages && !detail.remoteImagesLoaded;
  if (!blocked) return null;
  const trackers = info?.trackers ?? 0;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-line bg-blush/60 px-3 py-2 text-xs text-muted">
      <span className="flex min-w-0 items-center gap-2">
        {trackers > 0 ? <ShieldCheck className="size-4 shrink-0 text-mint-ink" aria-hidden /> : <ImageOff className="size-3.5 shrink-0" aria-hidden />}
        <span>
          {trackers > 0 ? (
            <>
              <strong className="font-semibold text-ink">{trackers === 1 ? "1 tracker blocked." : `${trackers} trackers blocked.`}</strong> Images stay off so the sender cannot tell you opened this.
            </>
          ) : (
            "Images are off, so the sender cannot tell you opened this."
          )}
        </span>
      </span>
      <span className="ml-auto flex shrink-0 gap-3">
        <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={onLoad} disabled={loading}>
          {loading ? "Loading images" : "Load images"}
        </button>
        {onTrust && (
          <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={onTrust} title={`Always load images from ${sender}`}>
            Always for this sender
          </button>
        )}
      </span>
    </div>
  );
}

/* ------------------------------- Attachments ------------------------------ */

function attachmentIcon(a: AttachmentInfo) {
  const t = a.contentType;
  if (t.startsWith("image/")) return FileImage;
  if (t === "application/pdf") return FileText;
  if (/zip|compressed|tar|rar|7z/.test(t)) return FileArchive;
  if (/sheet|excel|csv/.test(t)) return FileSpreadsheet;
  return Paperclip;
}

/** Without `account=`: the preview resolver and assetUrl add what they need. */
export function attachmentPath(folder: string, uid: number, part: string): string {
  return `/mailapi/attachment?folder=${encodeURIComponent(folder)}&uid=${uid}&part=${encodeURIComponent(part)}`;
}

export function attachmentHref(folder: string, uid: number, part: string): string {
  return withAccount(attachmentPath(folder, uid, part));
}

/** Files as cards; pictures show a preview, loaded only from this server. */
export function AttachmentCards({ summary, attachments }: { summary: MessageSummary; attachments: AttachmentInfo[] }) {
  const files = attachments.filter((a) => a.contentType !== "text/calendar");
  if (files.length === 0) return null;
  const total = files.reduce((n, a) => n + a.size, 0);
  return (
    <section aria-label="Attachments" className="mt-5">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-muted">
        <Paperclip className="size-3.5" aria-hidden />
        {files.length === 1 ? "1 file" : `${files.length} files`} · {fileSize(total)}
      </p>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {files.map((a) => {
          const path = attachmentPath(summary.folder, summary.uid, a.part);
          const href = withAccount(path);
          const Icon = attachmentIcon(a);
          const image = a.contentType.startsWith("image/") && a.size < 15 * 1024 * 1024;
          return (
            <li key={a.part}>
              <a href={href} download={a.filename} className="group/file block overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-line-strong">
                <span className="relative grid h-24 place-items-center overflow-hidden bg-blush">
                  {image ? (
                    // eslint-disable-next-line @next/next/no-img-element -- served by our own attachment route, never a remote address
                    <img src={assetUrl(path)} alt="" loading="lazy" className="size-full object-cover" />
                  ) : (
                    <Icon className="size-7 text-muted" aria-hidden />
                  )}
                  <span className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-surface/90 text-ink opacity-0 shadow-sm transition-opacity group-hover/file:opacity-100 group-focus-visible/file:opacity-100">
                    <Download className="size-3.5" aria-hidden />
                  </span>
                </span>
                <span className="block px-2.5 py-2">
                  <span className="block truncate text-xs font-medium">{a.filename}</span>
                  <span className="block text-[0.7rem] text-muted">{fileSize(a.size)}</span>
                </span>
                <span className="sr-only">Download</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------------------------------- Body ---------------------------------- */

const MARK_STYLE = "background:#ffd84d;color:#0f1626;border-radius:3px;padding:0 1px";
// Turns a white-page message dark by inverting it, then turns pictures back.
const DARK_STYLE =
  "html{filter:invert(0.9) hue-rotate(180deg);background:#fff}img,video,picture,svg,[style*='background-image']{filter:invert(1) hue-rotate(180deg)}mark{filter:invert(1) hue-rotate(180deg)}";

/**
 * Shows sanitised message HTML in a frame that cannot run scripts. The frame
 * shares our origin only so that we can measure its height, mark search
 * matches and darken it; with scripts off, nothing inside can use that.
 */
export function HtmlFrame({ html, terms, dark }: { html: string; terms: string[]; dark: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const doc = useMemo(() => buildFrameDocument(html, window.location.origin), [html]);
  const termsKey = terms.join("\u0000");

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const root = frame.contentDocument?.documentElement;
      if (root) setHeight(Math.min(20000, Math.ceil(root.scrollHeight) + 2));
    };
    const attach = () => {
      const d = frame.contentDocument;
      const body = d?.body;
      if (!d || !body) return;
      if (!d.getElementById("rexo-marked")) {
        const flag = d.createElement("meta");
        flag.id = "rexo-marked";
        d.head.appendChild(flag);
        if (termsKey) highlightDocument(d, termsKey.split("\u0000"), MARK_STYLE);
      }
      let style = d.getElementById("rexo-dark") as HTMLStyleElement | null;
      if (dark && !style) {
        style = d.createElement("style");
        style.id = "rexo-dark";
        style.textContent = DARK_STYLE;
        d.head.appendChild(style);
      } else if (!dark && style) {
        style.remove();
      }
      measure();
      observer?.disconnect();
      // Images arrive after the text; grow the frame as they do.
      observer = new ResizeObserver(measure);
      observer.observe(body);
    };
    frame.addEventListener("load", attach);
    attach();
    return () => {
      frame.removeEventListener("load", attach);
      observer?.disconnect();
    };
  }, [doc, dark, termsKey]);

  return (
    <iframe
      ref={ref}
      title="Message content"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      style={{ height }}
      className={cx("block w-full rounded-lg border-0", dark ? "bg-[#1a1a1a]" : "bg-white")}
    />
  );
}

/* ------------------------------ Private note ------------------------------ */

/** A note only the mailbox can see, kept on the server by Message-ID. */
export function PrivateNote({ messageId, editing, onEditing, onSaved }: { messageId: string; editing: boolean; onEditing: (v: boolean) => void; onSaved: () => void }) {
  const { data, mutate } = useSWR<{ note: string | null; updatedAt?: string }, ApiError>(messageId ? noteKey(messageId) : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const note = data?.note ?? "";
  if (!editing && !note) return null;

  async function save(value: string) {
    setBusy(true);
    setError("");
    try {
      await saveNote(messageId, value.trim());
      await mutate({ note: value.trim() || null }, { revalidate: false });
      onEditing(false);
      setText(null);
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <div className="mt-3 flex items-start gap-2.5 rounded-2xl bg-sun-tint/70 px-3.5 py-2.5 text-sm">
        <NotebookPen className="mt-0.5 size-4 shrink-0 text-sun-ink" aria-hidden />
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{note}</p>
        <button type="button" className="shrink-0 text-xs font-semibold text-sun-ink hover:underline" onClick={() => onEditing(true)}>
          Edit
        </button>
      </div>
    );
  }
  const value = text ?? note;
  return (
    <form
      className="mt-3 grid gap-2 rounded-2xl bg-sun-tint/70 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save(value);
      }}
    >
      <label htmlFor="private-note" className="flex items-center gap-1.5 text-xs font-semibold text-sun-ink">
        <NotebookPen className="size-3.5" aria-hidden /> Private note, only you can see it
      </label>
      <textarea id="private-note" autoFocus value={value} maxLength={2000} rows={3} onChange={(e) => setText(e.target.value)} className="w-full resize-y rounded-xl border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand" placeholder="What to remember about this conversation" />
      <InlineError>{error}</InlineError>
      <div className="flex items-center gap-2">
        <span className="mr-auto text-xs tabular-nums text-muted">{value.length} / 2,000</span>
        {note && (
          <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => void save("")} disabled={busy}>
            Delete note
          </Button>
        )}
        <Button variant="ghost" className="h-8 px-3 text-xs" onClick={() => (onEditing(false), setText(null))}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" className="h-8 px-3 text-xs" busy={busy}>
          Save note
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------- Quick reply ------------------------------ */

/**
 * A reply box at the end of the conversation. Plain words are enough for
 * most answers; "Open full editor" moves what was typed into compose.
 */
export function QuickReply({
  to,
  canReplyAll,
  onSend,
  onExpand,
  me,
}: {
  to: MessageSummary;
  me: string;
  canReplyAll: boolean;
  onSend: (text: string, all: boolean, sendAt?: Date) => Promise<boolean>;
  onExpand: (text: string, all: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  // Answering your own message writes to the same people again.
  const fromMe = to.from[0]?.address.toLowerCase() === me.toLowerCase();
  const target = fromMe ? to.to[0] : to.from[0];
  const name = displayName(target).split(/\s/)[0];
  const area = useRef<HTMLTextAreaElement>(null);

  async function send(sendAt?: Date) {
    if (!text.trim()) return setError("Write something first, or open the full editor.");
    if (sendAt) {
      const problem = scheduleProblem(sendAt);
      if (problem) return setError(problem);
    }
    setBusy(true);
    setError("");
    const ok = await onSend(text, all, sendAt).catch((err: unknown) => {
      setError(messageOf(err));
      return false;
    });
    setBusy(false);
    if (ok) {
      setText("");
      setOpen(false);
      if (sendAt) toast(`Reply scheduled for ${whenLabel(sendAt)}.`);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          requestAnimationFrame(() => area.current?.focus());
        }}
        className="mt-5 flex w-full items-center gap-3 rounded-full border border-line bg-surface px-4 py-3 text-left text-sm text-muted shadow-sm transition-colors hover:border-line-strong max-md:sticky max-md:bottom-20 max-md:z-10"
      >
        <Send className="size-4 text-brand" aria-hidden />
        Reply to {name}
        <span className="ml-auto hidden text-xs md:inline">R</span>
      </button>
    );
  }

  return (
    <form
      className="slide-up mt-5 rounded-2xl border border-line bg-surface p-3 shadow-sm focus-within:border-brand/60"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void send();
        }
        if (e.key === "Escape" && !text) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div className="mb-2 flex items-center gap-2 text-xs text-muted">
        <span>
          {all ? "Reply all" : "Reply"} to <span className="font-semibold text-ink">{displayName(target)}</span>
          {all && " and everyone on the message"}
        </span>
        {canReplyAll && (
          <button type="button" className="font-semibold text-brand-text hover:underline" onClick={() => setAll((v) => !v)}>
            {all ? "Reply only to sender" : "Reply all"}
          </button>
        )}
        <IconButton label="Close reply" className="!size-7 ml-auto" onClick={() => setOpen(false)}>
          <X className="size-3.5" aria-hidden />
        </IconButton>
      </div>
      <textarea
        ref={area}
        aria-label="Your reply"
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write your reply"
        className="block w-full resize-y bg-transparent text-[0.94rem] leading-relaxed outline-none placeholder:text-muted"
      />
      <InlineError>{error}</InlineError>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <div className="flex">
          <Button type="submit" variant="primary" busy={busy} className="rounded-r-none pr-3">
            {!busy && <Send className="size-4" aria-hidden />} Send
          </Button>
          <SendLaterMenu disabled={busy} onPick={(at) => void send(at)} attached />
        </div>
        <Button variant="ghost" className="h-9 px-3 text-xs" onClick={() => onExpand(text, all)}>
          <Sparkles className="size-3.5" aria-hidden /> Open full editor
        </Button>
        <span className="ml-auto hidden text-xs text-muted md:inline">Ctrl+Enter to send</span>
      </div>
    </form>
  );
}

/** The arrow beside a Send button: tomorrow morning, Monday morning, or a chosen time. */
export function SendLaterMenu({ onPick, disabled, attached, up = true, footer }: { onPick: (at: Date) => void; disabled?: boolean; attached?: boolean; up?: boolean; footer?: React.ReactNode }) {
  return (
    <Popover
      label="Send later"
      align="left"
      up={up}
      width="w-72"
      trigger={(p) => (
        <button
          type="button"
          {...p}
          disabled={disabled}
          aria-label="Send later"
          title="Send later"
          className={cx(
            "inline-flex h-10 items-center justify-center bg-ink px-2.5 text-bg hover:opacity-90 disabled:opacity-50",
            attached ? "rounded-r-full border-l border-bg/20" : "rounded-full",
          )}
        >
          <CalendarClock className="size-4" aria-hidden />
        </button>
      )}
    >
      {(close) => (
        <TimePicker
          presets={sendLaterPresets()}
          heading="Send later"
          pickLabel="Send on"
          confirmLabel="Schedule"
          kind="send"
          onPick={(at) => {
            close();
            onPick(at);
          }}
          footer={footer}
        />
      )}
    </Popover>
  );
}

export function Pending({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}
    </span>
  );
}
