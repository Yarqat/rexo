"use client";

import {
  Archive,
  ArrowLeft,
  ChevronDown,
  Download,
  FileText,
  FolderInput,
  Forward,
  ImageOff,
  ListFilter,
  Mail,
  MailOpen,
  OctagonAlert,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher } from "@/lib/client/api";
import { displayName, fileSize, folderLabel, fullDate, shortDate, type ComposeKind } from "@/lib/client/format";
import { formatAddress } from "@/lib/shared/format";
import { buildFrameDocument } from "@/lib/shared/frame";
import type { Folder, FolderRole, MessageAction, MessageDetail, MessageSummary } from "@/lib/shared/types";
import { DeliveryPanel } from "./delivery/delivery-status";
import { ReceiptRequestBanner } from "./delivery/receipt-request";
import { folderIcon } from "./folder-rail";
import { Avatar, Button, cx, EmptyState, ErrorState, IconButton, Menu, Spinner } from "./ui";
import { calendarPart, InvitationCard } from "./workspace/invitation-card";

interface Props {
  hidden: boolean;
  folder: string;
  folderName: string;
  folderRole: FolderRole;
  folders: Folder[];
  uid: number | null;
  me: string;
  onBack: () => void;
  onAct: (action: MessageAction, messages: MessageSummary[], target?: string) => Promise<void>;
  onCompose: (kind: ComposeKind, original?: MessageSummary) => void;
  /** Another mailbox opened with read rights only: no moving or deleting. */
  readOnly?: boolean;
  /** mail-rules: start a filter for messages like this one. */
  onCreateFilter?: (message: MessageSummary) => void;
}

export function Reader(props: Props) {
  const { folder, uid } = props;
  const thread = useSWR<{ items: MessageSummary[] }, ApiError>(uid ? `/mailapi/thread?folder=${encodeURIComponent(folder)}&uid=${uid}` : null, fetcher, {
    revalidateOnFocus: false,
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!thread.data;

  // On a phone the reader replaces the list, so focus has to follow or a screen reader is left behind.
  useEffect(() => {
    if (loaded && window.matchMedia("(max-width: 767px)").matches) heading.current?.focus();
  }, [loaded]);

  const messages = useMemo(() => thread.data?.items ?? [], [thread.data]);
  // Actions on the conversation apply to its messages in the folder being read, not to copies elsewhere.
  const here = messages.filter((m) => m.folder === folder);
  const flagged = here.some((m) => m.flags.flagged);
  const subject = messages[0]?.subject || "(no subject)";
  const last = messages[messages.length - 1];
  const moveTargets = props.folders.filter((f) => f.selectable && f.path !== folder && f.role !== "drafts");

  if (!uid) {
    return (
      <section aria-label="Message" className="hidden min-h-0 min-w-0 place-items-center bg-bg md:grid">
        <EmptyState icon={<MailOpen className="size-5" aria-hidden />} title="Nothing open">
          <p>
            Choose a message to read it here. Press <kbd className="rounded border border-line px-1 font-mono text-xs">?</kbd> to see the keyboard shortcuts.
          </p>
        </EmptyState>
      </section>
    );
  }

  return (
    <section aria-label="Message" className={cx("min-h-0 min-w-0 flex-col bg-bg", props.hidden ? "hidden md:flex" : "flex")}>
      <div className="flex h-14 shrink-0 items-center gap-0.5 border-b border-line px-2">
        <IconButton label={`Back to ${props.folderName}`} shortcut="U" onClick={props.onBack}>
          <ArrowLeft className="size-4" aria-hidden />
        </IconButton>
        <span className="mr-auto truncate pl-1 text-sm text-muted md:hidden">{props.folderName}</span>
        <span className="mr-auto hidden md:block" />
        <IconButton label="Archive" shortcut="E" disabled={here.length === 0 || props.folderRole === "archive" || props.readOnly} onClick={() => void props.onAct("archive", here)}>
          <Archive className="size-4" aria-hidden />
        </IconButton>
        <IconButton label={props.folderRole === "trash" ? "Delete for good" : "Delete"} shortcut="#" disabled={here.length === 0 || props.readOnly} onClick={() => void props.onAct("delete", here)}>
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
        <IconButton label="Mark as unread" shortcut="Shift+U" disabled={here.length === 0} onClick={() => void props.onAct("unread", last && last.folder === folder ? [last] : here.slice(-1))}>
          <Mail className="size-4" aria-hidden />
        </IconButton>
        <IconButton label={flagged ? "Remove star" : "Star"} shortcut="S" disabled={here.length === 0} onClick={() => void props.onAct(flagged ? "unflag" : "flag", flagged ? here.filter((m) => m.flags.flagged) : here.slice(-1)).then(() => thread.mutate())}>
          <Star className={cx("size-4", flagged && "fill-sun text-sun")} aria-hidden />
        </IconButton>
        {props.folderRole === "junk" ? (
          <IconButton label="Not junk: move to inbox" disabled={here.length === 0 || props.readOnly} onClick={() => void props.onAct("notjunk", here)}>
            <ShieldCheck className="size-4" aria-hidden />
          </IconButton>
        ) : (
          <IconButton label="Report as junk" disabled={here.length === 0 || props.folderRole === "sent" || props.readOnly} onClick={() => void props.onAct("junk", here)}>
            <OctagonAlert className="size-4" aria-hidden />
          </IconButton>
        )}
        {props.onCreateFilter && (
          <IconButton label="Create a filter from this message" disabled={!last} onClick={() => last && props.onCreateFilter?.(last)}>
            <ListFilter className="size-4" aria-hidden />
          </IconButton>
        )}
        <Menu
          label="Move to folder"
          heading="Move to"
          icon={<FolderInput className="size-4" aria-hidden />}
          items={moveTargets.map((f) => {
            const Icon = folderIcon(f);
            return { label: folderLabel(f), icon: <Icon className="size-4" aria-hidden />, onSelect: () => void props.onAct("move", here, f.path), disabled: here.length === 0 || props.readOnly };
          })}
        />
      </div>

      <div className="pane-scroll min-h-0 flex-1">
        {thread.error && !thread.data ? (
          <ErrorState message={thread.error.message} onRetry={thread.error.status === 404 ? undefined : () => void thread.mutate()} />
        ) : !thread.data ? (
          <div className="grid gap-4 p-5 md:p-7" aria-busy="true">
            <div className="skeleton h-7 w-2/3" />
            <div className="flex items-center gap-3">
              <div className="skeleton size-9 !rounded-full" />
              <div className="skeleton h-4 w-40" />
            </div>
            <div className="skeleton h-4 w-full" />
            <div className="skeleton h-4 w-11/12" />
            <div className="skeleton h-4 w-3/5" />
            <span className="sr-only">
              <Spinner label="Loading message" />
            </span>
          </div>
        ) : (
          <article className="mx-auto max-w-4xl px-4 py-5 md:px-7 md:py-6">
            <h2 ref={heading} tabIndex={-1} className="heading text-xl outline-none md:text-2xl">
              {subject}
            </h2>
            {messages.length > 1 && <p className="mt-1 text-xs text-muted">{messages.length} messages in this conversation</p>}
            <div className="mt-4 grid gap-3">
              {messages.map((m, index) => (
                <MessageCard
                  key={`${m.folder}:${m.uid}`}
                  summary={m}
                  me={props.me}
                  // Open what the person came for: the newest message, and anything still unread.
                  defaultOpen={index === messages.length - 1 || (!m.flags.seen && m.folder === folder) || (m.folder === folder && m.uid === uid)}
                  single={messages.length === 1}
                  onRead={() => props.onAct("read", [m])}
                  onCompose={props.onCompose}
                />
              ))}
            </div>
            {last && (
              <div className="mt-5 flex flex-wrap gap-2">
                <Button onClick={() => props.onCompose("reply", last)}>
                  <Reply className="size-4" aria-hidden /> Reply
                </Button>
                <Button onClick={() => props.onCompose("replyAll", last)}>
                  <ReplyAll className="size-4" aria-hidden /> Reply all
                </Button>
                <Button onClick={() => props.onCompose("forward", last)}>
                  <Forward className="size-4" aria-hidden /> Forward
                </Button>
              </div>
            )}
          </article>
        )}
      </div>
    </section>
  );
}

function MessageCard({
  summary,
  me,
  defaultOpen,
  single,
  onRead,
  onCompose,
}: {
  summary: MessageSummary;
  me: string;
  defaultOpen: boolean;
  single: boolean;
  onRead: () => Promise<void>;
  onCompose: (kind: ComposeKind, original?: MessageSummary) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [images, setImages] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const base = `/mailapi/message?folder=${encodeURIComponent(summary.folder)}&uid=${summary.uid}`;
  const detail = useSWR<MessageDetail, ApiError>(open ? `${base}${images ? "&images=1" : ""}` : null, fetcher, { revalidateOnFocus: false, keepPreviousData: true });
  const sender = summary.from[0];
  const fromMe = sender?.address.toLowerCase() === me.toLowerCase();

  // Reading a message is what marks it read; do it once, after the content has actually arrived.
  const marked = useRef(false);
  const hasDetail = !!detail.data;
  useEffect(() => {
    if (hasDetail && !summary.flags.seen && !marked.current) {
      marked.current = true;
      void onRead();
    }
  }, [hasDetail, summary.flags.seen, onRead]);

  const recipients = [...summary.to, ...summary.cc].map((a) => (a.address.toLowerCase() === me.toLowerCase() ? "you" : displayName(a)));
  const toLine = recipients.length > 0 ? `to ${recipients.slice(0, 3).join(", ")}${recipients.length > 3 ? ` and ${recipients.length - 3} more` : ""}` : "";

  return (
    <section className={cx("rounded-2xl border border-line bg-surface", open && "shadow-sm")} aria-label={`Message from ${displayName(sender)}`}>
      <div className="flex items-start gap-3 px-4 py-3">
        <Avatar name={displayName(sender)} seed={sender?.address ?? ""} className="mt-0.5 size-9 text-xs" />
        <button
          type="button"
          onClick={() => !single && setOpen((v) => !v)}
          aria-expanded={open}
          disabled={single}
          className="min-w-0 flex-1 text-left disabled:cursor-default"
        >
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className={cx("truncate text-sm", summary.flags.seen ? "font-semibold" : "font-bold")}>{fromMe ? "You" : displayName(sender)}</span>
            {open && sender && !fromMe && sender.name && <span className="hidden truncate text-xs text-muted sm:inline">{sender.address}</span>}
            <time dateTime={summary.date} title={fullDate(summary.date)} className="ml-auto shrink-0 text-xs tabular-nums text-muted">
              {open ? fullDate(summary.date) : shortDate(summary.date)}
            </time>
          </span>
          <span className="block truncate text-xs text-muted">{open ? toLine : summary.preview}</span>
        </button>
        {open && (
          <div className="-mr-1.5 -mt-1 flex shrink-0">
            <IconButton label="Show details" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>
              <ChevronDown className={cx("size-4 transition-transform", showDetails && "rotate-180")} aria-hidden />
            </IconButton>
            <IconButton label="Reply" shortcut="R" onClick={() => onCompose("reply", summary)}>
              <Reply className="size-4" aria-hidden />
            </IconButton>
            <Menu
              label="More reply options"
              icon={<Forward className="size-4" aria-hidden />}
              items={[
                { label: "Reply all", icon: <ReplyAll className="size-4" aria-hidden />, onSelect: () => onCompose("replyAll", summary) },
                { label: "Forward", icon: <Forward className="size-4" aria-hidden />, onSelect: () => onCompose("forward", summary) },
              ]}
            />
          </div>
        )}
      </div>

      {open && (
        <div className="px-4 pb-4">
          {showDetails && detail.data && (
            <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-blush px-3 py-2.5 text-xs">
              <dt className="text-muted">From</dt>
              <dd className="break-words">{detail.data.from.map(formatAddress).join(", ") || "Unknown"}</dd>
              <dt className="text-muted">To</dt>
              <dd className="break-words">{detail.data.to.map(formatAddress).join(", ") || "Not shown"}</dd>
              {detail.data.cc.length > 0 && (
                <>
                  <dt className="text-muted">Cc</dt>
                  <dd className="break-words">{detail.data.cc.map(formatAddress).join(", ")}</dd>
                </>
              )}
              {detail.data.bcc.length > 0 && (
                <>
                  <dt className="text-muted">Bcc</dt>
                  <dd className="break-words">{detail.data.bcc.map(formatAddress).join(", ")}</dd>
                </>
              )}
              {detail.data.replyTo.length > 0 && (
                <>
                  <dt className="text-muted">Reply to</dt>
                  <dd className="break-words">{detail.data.replyTo.map(formatAddress).join(", ")}</dd>
                </>
              )}
              <dt className="text-muted">Date</dt>
              <dd>{fullDate(detail.data.date)}</dd>
              <dt className="text-muted">Folder</dt>
              <dd>{detail.data.folder}</dd>
            </dl>
          )}

          {/* delivery */}
          {detail.data && fromMe && !summary.flags.draft && (
            <DeliveryPanel messageId={summary.messageId} recipients={[...detail.data.to, ...detail.data.cc, ...detail.data.bcc]} />
          )}
          {detail.data && !fromMe && <ReceiptRequestBanner folder={summary.folder} uid={summary.uid} />}

          {detail.error && !detail.data ? (
            <ErrorState message={detail.error.message} onRetry={() => void detail.mutate()} />
          ) : !detail.data ? (
            <div className="grid gap-2.5 py-2" aria-busy="true">
              <div className="skeleton h-4 w-full" />
              <div className="skeleton h-4 w-10/12" />
              <div className="skeleton h-4 w-7/12" />
              <span className="sr-only">Loading message</span>
            </div>
          ) : (
            <>
              {calendarPart(detail.data.attachments) && <InvitationCard folder={summary.folder} uid={summary.uid} part={calendarPart(detail.data.attachments)!} />}
              {detail.data.hasRemoteImages && !detail.data.remoteImagesLoaded && (
                <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-line bg-blush/60 px-3 py-2 text-xs text-muted">
                  <ImageOff className="size-3.5 shrink-0" aria-hidden />
                  <span>Remote images are blocked, so the sender cannot tell that you opened this.</span>
                  <button type="button" className="font-semibold text-ink underline" onClick={() => setImages(true)} disabled={detail.isValidating}>
                    {detail.isValidating && images ? "Loading images" : "Load images"}
                  </button>
                </p>
              )}
              {detail.data.html !== null ? <HtmlFrame html={detail.data.html} /> : <PlainText text={detail.data.text} />}
              {detail.data.html === null && !detail.data.text.trim() && <p className="text-sm text-muted">This message has no text.</p>}
              {detail.data.attachments.length > 0 && (
                <ul className="mt-4 grid gap-2 sm:grid-cols-2" aria-label="Attachments">
                  {detail.data.attachments.map((a) => (
                    <li key={a.part}>
                      <a
                        href={`/mailapi/attachment?folder=${encodeURIComponent(summary.folder)}&uid=${summary.uid}&part=${encodeURIComponent(a.part)}`}
                        download={a.filename}
                        className="flex items-center gap-3 rounded-xl border border-line p-2.5 text-sm hover:bg-blush"
                      >
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-blush text-brand-text">
                          {a.contentType.startsWith("image/") ? <Paperclip className="size-4" aria-hidden /> : <FileText className="size-4" aria-hidden />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{a.filename}</span>
                          <span className="block text-xs text-muted">{fileSize(a.size)}</span>
                        </span>
                        <Download className="size-4 shrink-0 text-muted" aria-hidden />
                        <span className="sr-only">Download</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Shows sanitised message HTML in a frame that cannot run scripts. The frame
 * shares our origin only so that we can measure its height and it can load
 * its images through `/mailapi/`; with scripts off, nothing inside can use that.
 */
function HtmlFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const doc = useMemo(() => buildFrameDocument(html, window.location.origin), [html]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const root = frame.contentDocument?.documentElement;
      if (root) setHeight(Math.min(20000, Math.ceil(root.scrollHeight) + 2));
    };
    const attach = () => {
      const body = frame.contentDocument?.body;
      if (!body) return;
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
  }, [doc]);

  return (
    <iframe
      ref={ref}
      title="Message content"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      style={{ height }}
      className="block w-full rounded-lg border-0 bg-white"
    />
  );
}

const URL_PATTERN = /(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g;

/** Plain text with web addresses made clickable. Everything is rendered as text, never as markup. */
function PlainText({ text }: { text: string }) {
  const parts = text.split(URL_PATTERN);
  return (
    <div className="prose-body whitespace-pre-wrap break-words text-[0.94rem]">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-brand-text underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </div>
  );
}
