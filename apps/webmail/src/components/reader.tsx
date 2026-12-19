"use client";

import {
  Archive,
  ArrowLeft,
  BellOff,
  BellRing,
  Ban,
  ChevronDown,
  FolderInput,
  Forward,
  Inbox,
  ListFilter,
  Mail,
  MailOpen,
  MoreHorizontal,
  NotebookPen,
  OctagonAlert,
  Palette,
  Pin,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher, messageOf } from "@/lib/client/api";
import { displayName, folderLabel, fullDate, shortDate, type ComposeKind } from "@/lib/client/format";
import { unsubscribe } from "@/lib/client/mail-api";
import { REMIND_DAYS, type Label, type RemindDays } from "@/lib/client/mail-types";
import { useResolvedTheme } from "@/lib/client/theme";
import { formatAddress } from "@/lib/shared/format";
import type { Identity } from "@/lib/shared/sharing";
import type { Folder, FolderRole, MessageAction, MessageDetail, MessageSummary } from "@/lib/shared/types";
import { DeliveryPanel } from "./delivery/delivery-status";
import { ReceiptRequestBanner } from "./delivery/receipt-request";
import { folderIcon } from "./folder-rail";
import { Hl } from "./highlight";
import { LabelMenu, LabelPill, labelsOf } from "./labels";
import { AliasBadge, AttachmentCards, HtmlFrame, ImagesStrip, PrivateNote, QuickReply, SenderWarning, VerifiedMark } from "./reader-parts";
import { SnoozeMenu } from "./snooze-menu";
import { Avatar, Button, ConfirmDialog, cx, EmptyState, ErrorState, IconButton, Kbd, Menu, ModKey, Spinner, useToast, type MenuItem } from "./ui";
import { calendarPart, InvitationCard } from "./workspace/invitation-card";

interface Props {
  /** Visibility classes from the layout: "flex", "hidden" or "hidden md:flex". */
  display: string;
  folder: string;
  folderName: string;
  folderRole: FolderRole;
  folders: Folder[];
  uid: number | null;
  me: string;
  onBack: () => void;
  /** Where the back button leads: in a split view it closes the message, otherwise it returns to the list. */
  split: boolean;
  onAct: (action: MessageAction, messages: MessageSummary[], target?: string) => Promise<void>;
  onCompose: (kind: ComposeKind, original?: MessageSummary, opts?: { text?: string }) => void;
  /** Another mailbox opened with read rights only: no moving or deleting. */
  readOnly?: boolean;
  /** mail-rules: start a filter for messages like this one. */
  onCreateFilter?: (message: MessageSummary) => void;
  // --- labels, snooze and the rest ---
  labels: Label[];
  onLabel: (messages: MessageSummary[], label: Label, add: boolean) => void;
  onCreateLabel: (then?: (label: Label) => void) => void;
  snoozedView: boolean;
  /** Snooze works in the person's own mailbox only. */
  canSnooze: boolean;
  onSnooze: (messages: MessageSummary[], until: Date) => void;
  onUnsnooze: (messages: MessageSummary[]) => void;
  onMute: (message: MessageSummary) => void;
  onBlock: (address: string) => void;
  onFollowup: (message: MessageSummary, days: RemindDays) => void;
  onQuickReply: (original: MessageSummary, text: string, all: boolean, sendAt?: Date) => Promise<boolean>;
  onTrustImages: (address: string) => void;
  trusted: string[];
  /** Words to mark with the highlighter. */
  terms: string[];
  onRefreshList: () => void;
}

export function Reader(props: Props) {
  const { folder, uid } = props;
  const thread = useSWR<{ items: MessageSummary[] }, ApiError>(uid ? `/mailapi/thread?folder=${encodeURIComponent(folder)}&uid=${uid}` : null, fetcher, {
    revalidateOnFocus: false,
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!thread.data;
  const [noteEditing, setNoteEditing] = useState(false);

  // On a phone the reader replaces the list, so focus has to follow or a screen reader is left behind.
  useEffect(() => {
    if (loaded && window.matchMedia("(max-width: 767px)").matches) heading.current?.focus();
  }, [loaded]);

  const messages = useMemo(() => thread.data?.items ?? [], [thread.data]);
  // Actions on the conversation apply to its messages in the folder being read, not to copies elsewhere.
  const here = messages.filter((m) => m.folder === folder);
  const flagged = here.some((m) => m.flags.flagged);
  const pinned = here.some((m) => m.pinned);
  const subject = messages[0]?.subject || "(no subject)";
  const last = messages[messages.length - 1];
  const lastIncoming = [...messages].reverse().find((m) => m.from[0]?.address.toLowerCase() !== props.me.toLowerCase()) ?? last;
  const moveTargets = props.folders.filter((f) => f.selectable && f.path !== folder && f.role !== "drafts");
  const threadLabels = labelsOf([...new Set(here.flatMap((m) => m.labels ?? []))], props.labels);
  const root = messages[0];
  const none = here.length === 0;
  const sender = lastIncoming?.from[0]?.address ?? "";

  if (!uid) {
    return (
      <section aria-label="Message" className={cx("panel min-h-0 min-w-0 flex-1 place-items-center", props.display === "hidden" ? "hidden" : "hidden md:grid")}>
        <EmptyState icon={<MailOpen className="size-5" aria-hidden />} title="Nothing open">
          <p>
            Choose a message to read it here. Press <Kbd>?</Kbd> for keyboard shortcuts, or <ModKey /> <Kbd>K</Kbd> to do anything by typing.
          </p>
        </EmptyState>
      </section>
    );
  }

  const applied = new Map<string, "all" | "some">();
  for (const l of props.labels) {
    const n = here.filter((m) => m.labels?.includes(l.id)).length;
    if (n > 0) applied.set(l.id, n === here.length ? "all" : "some");
  }

  const moreItems: MenuItem[] = [
    ...(props.folderRole === "junk"
      ? [{ label: "Not junk: move to Inbox", icon: <ShieldCheck className="size-4" aria-hidden />, onSelect: () => void props.onAct("notjunk", here), disabled: none || props.readOnly }]
      : [{ label: "Report as junk", icon: <OctagonAlert className="size-4" aria-hidden />, onSelect: () => void props.onAct("junk", here), disabled: none || props.folderRole === "sent" || props.readOnly }]),
    { label: "Mute this conversation", icon: <BellOff className="size-4" aria-hidden />, onSelect: () => last && props.onMute(last), disabled: !last || props.readOnly },
    ...(sender && sender.toLowerCase() !== props.me.toLowerCase()
      ? [{ label: `Block ${sender}`, icon: <Ban className="size-4" aria-hidden />, onSelect: () => props.onBlock(sender), disabled: props.readOnly }]
      : []),
    { label: pinned ? "Unpin" : "Pin to the top", icon: <Pin className="size-4" aria-hidden />, onSelect: () => void props.onAct(pinned ? "unpin" : "pin", here).then(() => thread.mutate()), disabled: none },
    { label: noteEditing ? "Close note" : "Add a private note", icon: <NotebookPen className="size-4" aria-hidden />, onSelect: () => setNoteEditing((v) => !v), disabled: !root },
    ...(props.onCreateFilter && lastIncoming
      ? [{ label: `Always do this for mail from ${displayName(lastIncoming.from[0]).split(/\s/)[0]}`, icon: <ListFilter className="size-4" aria-hidden />, onSelect: () => props.onCreateFilter?.(lastIncoming) }]
      : []),
    { label: "Mark as unread", icon: <Mail className="size-4" aria-hidden />, onSelect: () => void props.onAct("unread", last && last.folder === folder ? [last] : here.slice(-1)), disabled: none },
  ];

  return (
    <section aria-label="Message" className={cx("panel min-h-0 min-w-0 flex-1 flex-col overflow-hidden", props.display)}>
      {/* Sticky action bar */}
      <div role="toolbar" aria-label="Conversation actions" className="flex h-14 shrink-0 items-center gap-0.5 border-b border-line px-2 md:px-3">
        <IconButton label={props.split ? "Close message" : `Back to ${props.folderName}`} shortcut="U" onClick={props.onBack}>
          {props.split ? <X className="size-4" aria-hidden /> : <ArrowLeft className="size-4" aria-hidden />}
        </IconButton>
        <span className="mx-1 h-5 w-px bg-line max-md:hidden" aria-hidden />
        {props.snoozedView ? (
          <Button variant="ghost" className="h-9 px-3 text-sm" onClick={() => void props.onUnsnooze(here)} disabled={none || props.readOnly}>
            <Inbox className="size-4" aria-hidden /> Return to inbox
          </Button>
        ) : (
          !props.readOnly &&
          props.folderRole !== "archive" && (
            <IconButton label="Archive" shortcut="E" disabled={none} onClick={() => void props.onAct("archive", here)}>
              <Archive className="size-4" aria-hidden />
            </IconButton>
          )
        )}
        {!props.readOnly && (
          <IconButton label={props.folderRole === "trash" ? "Delete for good" : "Delete"} shortcut="#" disabled={none} onClick={() => void props.onAct("delete", here)}>
            <Trash2 className="size-4" aria-hidden />
          </IconButton>
        )}
        {!props.readOnly && props.canSnooze && !props.snoozedView && props.folderRole !== "sent" && props.folderRole !== "drafts" && (
          <SnoozeMenu disabled={none} onSnooze={(until) => props.onSnooze(here, until)} align="left" />
        )}
        <IconButton label={flagged ? "Remove star" : "Star"} shortcut="S" disabled={none} onClick={() => void props.onAct(flagged ? "unflag" : "flag", flagged ? here.filter((m) => m.flags.flagged) : here.slice(-1)).then(() => thread.mutate())}>
          <Star className={cx("size-4", flagged && "fill-sun text-sun")} aria-hidden />
        </IconButton>
        <IconButton label={pinned ? "Unpin" : "Pin to the top"} active={pinned} disabled={none} onClick={() => void props.onAct(pinned ? "unpin" : "pin", here).then(() => thread.mutate())} className="max-sm:hidden">
          <Pin className={cx("size-4", pinned && "fill-current")} aria-hidden />
        </IconButton>
        {!props.readOnly && (
          <LabelMenu labels={props.labels} applied={applied} onToggle={(label, add) => void Promise.resolve(props.onLabel(here, label, add)).then(() => thread.mutate())} onCreate={() => props.onCreateLabel()} align="left" />
        )}
        {!props.readOnly && (
          <Menu
            label="Move to folder"
            heading="Move to"
            icon={<FolderInput className="size-4" aria-hidden />}
            align="left"
            items={moveTargets.map((f) => {
              const Icon = folderIcon(f);
              return { label: folderLabel(f), icon: <Icon className="size-4" aria-hidden />, onSelect: () => void props.onAct("move", here, f.path), disabled: none };
            })}
          />
        )}
        <span className="mr-auto" />
        {props.readOnly && <span className="mr-1 rounded-full bg-blush px-2.5 py-1 text-xs font-medium text-muted">Read only</span>}
        <Menu label="More actions" icon={<MoreHorizontal className="size-4" aria-hidden />} items={moreItems} />
      </div>

      <div className="pane-scroll min-h-0 flex-1">
        {thread.error && !thread.data ? (
          <ErrorState message={thread.error.message} onRetry={thread.error.status === 404 ? undefined : () => void thread.mutate()} />
        ) : !thread.data ? (
          <div className="mx-auto grid max-w-3xl gap-4 px-5 py-6 md:px-8" aria-busy="true">
            <div className="skeleton h-7 w-2/3" />
            <div className="flex items-center gap-3">
              <div className="skeleton size-10 !rounded-full" />
              <div className="grid flex-1 gap-2">
                <div className="skeleton h-4 w-40" />
                <div className="skeleton h-3 w-56" />
              </div>
            </div>
            <div className="skeleton h-4 w-full" />
            <div className="skeleton h-4 w-11/12" />
            <div className="skeleton h-4 w-3/5" />
            <span className="sr-only">
              <Spinner label="Loading message" />
            </span>
          </div>
        ) : (
          <article className="mx-auto min-w-0 max-w-3xl px-4 pb-10 pt-5 md:px-8 md:pt-7">
            <h2 ref={heading} tabIndex={-1} className="heading text-[1.4rem] outline-none md:text-[1.65rem]">
              <Hl text={subject} terms={props.terms} />
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
              {threadLabels.map((l) => (
                <LabelPill key={l.id} label={l} />
              ))}
              {pinned && (
                <span className="inline-flex h-5 items-center gap-1 rounded-full bg-brand-tint px-2 font-medium text-brand-ink">
                  <Pin className="size-3" aria-hidden /> Pinned
                </span>
              )}
              {messages.length > 1 && <span>{messages.length} messages</span>}
              {!noteEditing && root && (
                <button type="button" onClick={() => setNoteEditing(true)} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 hover:bg-blush hover:text-ink">
                  <NotebookPen className="size-3" aria-hidden /> Note
                </button>
              )}
            </div>
            {root && <PrivateNote messageId={root.messageId} editing={noteEditing} onEditing={setNoteEditing} onSaved={props.onRefreshList} />}
            <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-3">
              {messages.map((m, index) => (
                <MessageCard
                  key={`${m.folder}:${m.uid}`}
                  summary={m}
                  me={props.me}
                  terms={props.terms}
                  // Open what the person came for: the newest message, and anything still unread.
                  defaultOpen={index === messages.length - 1 || (!m.flags.seen && m.folder === folder) || (m.folder === folder && m.uid === uid)}
                  single={messages.length === 1}
                  trusted={props.trusted}
                  onRead={() => props.onAct("read", [m])}
                  onCompose={props.onCompose}
                  onFollowup={(days) => props.onFollowup(m, days)}
                  onTrustImages={props.onTrustImages}
                />
              ))}
            </div>
            {lastIncoming && (
              <QuickReply
                to={lastIncoming}
                me={props.me}
                canReplyAll={[...lastIncoming.to, ...lastIncoming.cc].length > 1}
                onSend={(text, all, sendAt) => props.onQuickReply(lastIncoming, text, all, sendAt)}
                onExpand={(text, all) => props.onCompose(all ? "replyAll" : "reply", lastIncoming, { text })}
              />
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
  terms,
  defaultOpen,
  single,
  trusted,
  onRead,
  onCompose,
  onFollowup,
  onTrustImages,
}: {
  summary: MessageSummary;
  me: string;
  terms: string[];
  defaultOpen: boolean;
  single: boolean;
  trusted: string[];
  onRead: () => Promise<void>;
  onCompose: (kind: ComposeKind, original?: MessageSummary) => void;
  onFollowup: (days: RemindDays) => void;
  onTrustImages: (address: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [images, setImages] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [original, setOriginal] = useState(false);
  const [confirmUnsub, setConfirmUnsub] = useState(false);
  const [unsubBusy, setUnsubBusy] = useState(false);
  const [unsubscribed, setUnsubscribed] = useState(false);
  const toast = useToast();
  const theme = useResolvedTheme();
  // The mailbox's other addresses, for the "sent to your alias" badge. Shared with compose's From list.
  const identities = useSWR<{ items: Identity[] }, ApiError>("/mailapi/sharing/identities", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const aliases = (identities.data?.items ?? []).filter((i) => i.kind !== "own").map((i) => i.address.toLowerCase());
  const base = `/mailapi/message?folder=${encodeURIComponent(summary.folder)}&uid=${summary.uid}`;
  const detail = useSWR<MessageDetail, ApiError>(open ? `${base}${images ? "&images=1" : ""}` : null, fetcher, { revalidateOnFocus: false, keepPreviousData: true });
  const sender = summary.from[0];
  const fromMe = sender?.address.toLowerCase() === me.toLowerCase();
  const senderTrusted = !!sender && trusted.some((t) => (t.startsWith("@") ? sender.address.toLowerCase().endsWith(t.toLowerCase()) : t.toLowerCase() === sender.address.toLowerCase()));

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
  const d = detail.data;

  async function doUnsubscribe() {
    setUnsubBusy(true);
    try {
      const result = await unsubscribe(summary.folder, summary.uid);
      setConfirmUnsub(false);
      if (result.result === "open" && result.url && /^https:\/\//i.test(result.url)) {
        window.open(result.url, "_blank", "noopener,noreferrer");
        toast("The sender's unsubscribe page opened in a new tab. Finish there.");
      } else {
        setUnsubscribed(true);
        toast("Unsubscribed. Mail already on its way may still arrive for a few days.");
      }
    } catch (err) {
      toast(messageOf(err), "error");
    } finally {
      setUnsubBusy(false);
    }
  }

  return (
    <section className={cx("rounded-2xl border border-line bg-surface", open ? "shadow-[0_1px_2px_rgba(15,22,38,0.04)]" : "hover:bg-blush/50")} aria-label={`Message from ${displayName(sender)}`}>
      <div className="flex items-start gap-3 px-4 py-3.5">
        <Avatar name={displayName(sender)} seed={sender?.address ?? ""} className="mt-0.5 size-10 text-xs" />
        <button type="button" onClick={() => !single && setOpen((v) => !v)} aria-expanded={open} disabled={single} className="min-w-0 flex-1 text-left disabled:cursor-default">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className={cx("truncate text-[0.92rem]", summary.flags.seen ? "font-semibold" : "font-bold")}>{fromMe ? "You" : displayName(sender)}</span>
            {open && <VerifiedMark detail={d} />}
            {open && sender && !fromMe && <span className="truncate text-xs text-muted">{sender.address}</span>}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span className="truncate">{open ? toLine : summary.preview}</span>
            {open && !fromMe && <AliasBadge summary={summary} me={me} aliases={aliases} />}
          </span>
        </button>
        <div className="-mr-1.5 -mt-1 flex shrink-0 items-center">
          {open && d?.unsubscribe && !unsubscribed && (
            <button type="button" className="mr-2 rounded-full px-2 py-1 text-xs font-semibold text-muted underline-offset-2 hover:bg-blush hover:text-ink hover:underline max-sm:hidden" onClick={() => setConfirmUnsub(true)}>
              Unsubscribe
            </button>
          )}
          <time dateTime={summary.date} title={fullDate(summary.date)} className="mr-1 pt-0.5 text-xs tabular-nums text-muted">
            {open ? shortDate(summary.date) : shortDate(summary.date)}
          </time>
          {open && (
            <>
              <IconButton label="Show details" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>
                <ChevronDown className={cx("size-4 transition-transform", showDetails && "rotate-180")} aria-hidden />
              </IconButton>
              <IconButton label="Reply" shortcut="R" onClick={() => onCompose("reply", summary)} className="max-sm:hidden">
                <Reply className="size-4" aria-hidden />
              </IconButton>
              <Menu
                label="More reply options"
                icon={<MoreHorizontal className="size-4" aria-hidden />}
                items={[
                  { label: "Reply", icon: <Reply className="size-4" aria-hidden />, onSelect: () => onCompose("reply", summary) },
                  { label: "Reply all", icon: <ReplyAll className="size-4" aria-hidden />, onSelect: () => onCompose("replyAll", summary) },
                  { label: "Forward", icon: <Forward className="size-4" aria-hidden />, onSelect: () => onCompose("forward", summary) },
                  ...(d?.unsubscribe && !unsubscribed ? [{ label: "Unsubscribe", icon: <BellOff className="size-4" aria-hidden />, onSelect: () => setConfirmUnsub(true) }] : []),
                  ...(fromMe && !summary.flags.draft
                    ? REMIND_DAYS.filter((n) => [1, 3, 7].includes(n)).map((n) => ({
                        label: `Remind me if no reply in ${n === 1 ? "1 day" : `${n} days`}`,
                        icon: <BellRing className="size-4" aria-hidden />,
                        onSelect: () => onFollowup(n),
                      }))
                    : []),
                  ...(theme === "dark" && d?.html ? [{ label: original ? "Use dark colours" : "View original colours", icon: <Palette className="size-4" aria-hidden />, onSelect: () => setOriginal((v) => !v) }] : []),
                ]}
              />
            </>
          )}
        </div>
      </div>

      {open && (
        <div className="px-4 pb-4 md:pl-[4.25rem]">
          {showDetails && d && (
            <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-blush px-3 py-2.5 text-xs">
              <dt className="text-muted">From</dt>
              <dd className="break-words">{d.from.map(formatAddress).join(", ") || "Unknown"}</dd>
              <dt className="text-muted">To</dt>
              <dd className="break-words">{d.to.map(formatAddress).join(", ") || "Not shown"}</dd>
              {d.cc.length > 0 && (
                <>
                  <dt className="text-muted">Cc</dt>
                  <dd className="break-words">{d.cc.map(formatAddress).join(", ")}</dd>
                </>
              )}
              {d.bcc.length > 0 && (
                <>
                  <dt className="text-muted">Bcc</dt>
                  <dd className="break-words">{d.bcc.map(formatAddress).join(", ")}</dd>
                </>
              )}
              {d.replyTo.length > 0 && (
                <>
                  <dt className="text-muted">Reply to</dt>
                  <dd className="break-words">{d.replyTo.map(formatAddress).join(", ")}</dd>
                </>
              )}
              <dt className="text-muted">Date</dt>
              <dd>{fullDate(d.date)}</dd>
              {d.auth && (
                <>
                  <dt className="text-muted">Checks</dt>
                  <dd>
                    DKIM {d.auth.dkim}, SPF {d.auth.spf}, DMARC {d.auth.dmarc}
                    {d.auth.domain ? ` (${d.auth.domain})` : ""}
                  </dd>
                </>
              )}
              <dt className="text-muted">Folder</dt>
              <dd>{d.folder}</dd>
            </dl>
          )}

          {d && !fromMe && <SenderWarning detail={d} />}
          {/* delivery and tracking */}
          {d && fromMe && !summary.flags.draft && <DeliveryPanel messageId={summary.messageId} recipients={[...d.to, ...d.cc, ...d.bcc]} />}
          {d && !fromMe && <ReceiptRequestBanner folder={summary.folder} uid={summary.uid} />}

          {detail.error && !d ? (
            <ErrorState message={detail.error.message} onRetry={() => void detail.mutate()} />
          ) : !d ? (
            <div className="grid gap-2.5 py-2" aria-busy="true">
              <div className="skeleton h-4 w-full" />
              <div className="skeleton h-4 w-10/12" />
              <div className="skeleton h-4 w-7/12" />
              <span className="sr-only">Loading message</span>
            </div>
          ) : (
            <>
              {calendarPart(d.attachments) && <InvitationCard folder={summary.folder} uid={summary.uid} part={calendarPart(d.attachments)!} />}
              <ImagesStrip
                detail={d}
                loading={detail.isValidating && images}
                onLoad={() => setImages(true)}
                sender={sender?.address ?? ""}
                onTrust={
                  sender && !fromMe && !senderTrusted
                    ? () => {
                        onTrustImages(sender.address);
                        setImages(true);
                      }
                    : undefined
                }
              />
              {d.html !== null ? <HtmlFrame html={d.html} terms={terms} dark={theme === "dark" && !original} /> : <PlainText text={d.text} terms={terms} />}
              {d.html === null && !d.text.trim() && <p className="text-sm text-muted">This message has no text.</p>}
              {theme === "dark" && d.html !== null && (
                <button type="button" onClick={() => setOriginal((v) => !v)} className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink">
                  <Palette className="size-3.5" aria-hidden /> {original ? "Use dark colours" : "View original colours"}
                </button>
              )}
              <AttachmentCards summary={summary} attachments={d.attachments} />
            </>
          )}
        </div>
      )}

      <ConfirmDialog open={confirmUnsub} title={`Unsubscribe from ${displayName(sender)}?`} confirmLabel="Unsubscribe" busy={unsubBusy} onClose={() => setConfirmUnsub(false)} onConfirm={() => void doUnsubscribe()}>
        <p>
          Rexo asks {sender?.address ?? "the sender"} to stop sending you this mail.
          {d?.unsubscribe?.method === "link" ? " Their unsubscribe page opens in a new tab to finish." : d?.unsubscribe?.method === "mailto" ? " This sends a short unsubscribe email from your address." : ""}
        </p>
      </ConfirmDialog>
    </section>
  );
}

const URL_PATTERN = /(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g;

/** Plain text with web addresses made clickable. Everything is rendered as text, never as markup. */
function PlainText({ text, terms }: { text: string; terms: string[] }) {
  const parts = text.split(URL_PATTERN);
  return (
    <div className="prose-body whitespace-pre-wrap break-words text-[0.95rem]">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-brand-text underline">
            {part}
          </a>
        ) : (
          <Hl key={i} text={part} terms={terms} />
        ),
      )}
    </div>
  );
}
