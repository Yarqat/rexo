"use client";

import { BellRing, CalendarClock, Check, Download, FileArchive, FileImage, FileText, HardDrive, Menu as MenuIcon, Paperclip, PenLine, Trash2, X } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher, messageOf } from "@/lib/client/api";
import { assetUrl } from "@/lib/client/assets";
import { displayName, fileSize, shortDate, storageSize } from "@/lib/client/format";
import { cancelScheduled, deleteFollowup } from "@/lib/client/mail-api";
import type { AttachmentItem, AttachmentKind, Followup, ScheduledItem, StorageReport } from "@/lib/client/mail-types";
import { whenLabel } from "@/lib/client/schedule";
import type { MessageSummary, RestoredCompose } from "@/lib/shared/types";
import { attachmentHref, attachmentPath } from "./reader-parts";
import { Avatar, Button, cx, EmptyState, ErrorState, IconButton, useToast } from "./ui";

function ViewShell({ title, subtitle, onMenu, children, actions }: { title: string; subtitle?: string; onMenu: () => void; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section aria-label={title} className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3 md:px-6 md:pt-5">
        <IconButton label="Show folders" onClick={onMenu} className="lg:hidden">
          <MenuIcon className="size-4" aria-hidden />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h1 className="heading truncate text-[1.35rem]">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
        </div>
        {actions}
      </header>
      <div className="pane-scroll min-h-0 flex-1 px-2 pb-24 md:px-4 md:pb-6">{children}</div>
    </section>
  );
}

function Rows({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <ul aria-label={label} className="mx-auto grid max-w-3xl gap-1 pt-2">
      {children}
    </ul>
  );
}

/* -------------------------------- Scheduled ------------------------------- */

export function ScheduledView({ items, loading, onMenu, onReopen, onChanged }: { items: ScheduledItem[]; loading: boolean; onMenu: () => void; onReopen: (restored: RestoredCompose) => void; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const sorted = [...items].sort((a, b) => a.sendAt - b.sendAt);
  return (
    <ViewShell title="Scheduled" subtitle="Messages waiting to go out at the time you chose." onMenu={onMenu}>
      {loading ? (
        <SkeletonRows />
      ) : sorted.length === 0 ? (
        <EmptyState icon={<CalendarClock className="size-5" aria-hidden />} title="Nothing scheduled">
          <p>Write a message and choose the clock beside Send to send it later, for example tomorrow morning.</p>
        </EmptyState>
      ) : (
        <Rows label="Scheduled messages">
          {sorted.map((item) => (
            <li key={item.id} className="flex items-center gap-3 rounded-2xl px-3 py-3 hover:bg-blush">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-sun-tint text-sun-ink">
                <CalendarClock className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{item.subject || "(no subject)"}</p>
                <p className="truncate text-xs text-muted">To {item.to.join(", ") || "no one yet"}</p>
              </div>
              <span className="shrink-0 rounded-full bg-sun-tint px-2.5 py-1 text-xs font-semibold tabular-nums text-sun-ink">{whenLabel(new Date(item.sendAt))}</span>
              <Button
                variant="outline"
                className="h-8 shrink-0 px-3 text-xs"
                busy={busy === item.id}
                onClick={async () => {
                  setBusy(item.id);
                  try {
                    const restored = await cancelScheduled(item.id);
                    onChanged();
                    if (restored) onReopen(restored);
                    else toast("Sending cancelled. The message is in Drafts.");
                  } catch (err) {
                    toast(messageOf(err), "error");
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <PenLine className="size-3.5" aria-hidden /> Cancel and edit
              </Button>
            </li>
          ))}
        </Rows>
      )}
    </ViewShell>
  );
}

/* --------------------------------- Waiting -------------------------------- */

export function WaitingView({ items, loading, onMenu, onChanged, onOpenSent }: { items: Followup[]; loading: boolean; onMenu: () => void; onChanged: () => void; onOpenSent: () => void }) {
  const toast = useToast();
  const due = items.filter((i) => i.status === "due");
  const waiting = items.filter((i) => i.status === "waiting");
  const replied = items.filter((i) => i.status === "replied");
  const row = (f: Followup) => (
    <li key={f.id} className="flex items-center gap-3 rounded-2xl px-3 py-3 hover:bg-blush">
      <span className={cx("grid size-10 shrink-0 place-items-center rounded-full", f.status === "due" ? "bg-sun-tint text-sun-ink" : f.status === "replied" ? "bg-mint-tint text-mint-ink" : "bg-blush text-muted")}>
        {f.status === "replied" ? <Check className="size-4" aria-hidden /> : <BellRing className="size-4" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{f.subject || "(no subject)"}</p>
        <p className="truncate text-xs text-muted">
          To {f.to.join(", ")} · sent {shortDate(f.sentAt)}
        </p>
      </div>
      <span className={cx("shrink-0 text-xs font-medium tabular-nums", f.status === "due" ? "text-sun-ink" : "text-muted")}>
        {f.status === "due" ? "No reply yet" : f.status === "replied" ? "Replied" : `Reminder ${whenLabel(f.dueAt)}`}
      </span>
      <IconButton
        label={f.status === "replied" ? "Remove from the list" : "Stop waiting for a reply"}
        onClick={async () => {
          try {
            await deleteFollowup(f.id);
            onChanged();
          } catch (err) {
            toast(messageOf(err), "error");
          }
        }}
      >
        <X className="size-4" aria-hidden />
      </IconButton>
    </li>
  );
  return (
    <ViewShell
      title="Waiting for reply"
      subtitle="Sent messages you asked to be reminded about. Rexo checks for answers and tells you when one is overdue."
      onMenu={onMenu}
      actions={
        <Button variant="ghost" className="h-9 px-3 text-xs max-sm:hidden" onClick={onOpenSent}>
          Open Sent
        </Button>
      }
    >
      {loading ? (
        <SkeletonRows />
      ) : items.length === 0 ? (
        <EmptyState icon={<BellRing className="size-5" aria-hidden />} title="Not waiting on anyone">
          <p>When you send something that needs an answer, choose “Remind me if no reply” beside Send, or from a sent message’s menu.</p>
        </EmptyState>
      ) : (
        <>
          {due.length > 0 && <GroupTitle>Overdue</GroupTitle>}
          {due.length > 0 && <Rows label="Overdue">{due.map(row)}</Rows>}
          {waiting.length > 0 && <GroupTitle>Waiting</GroupTitle>}
          {waiting.length > 0 && <Rows label="Waiting">{waiting.map(row)}</Rows>}
          {replied.length > 0 && <GroupTitle>Answered</GroupTitle>}
          {replied.length > 0 && <Rows label="Answered">{replied.map(row)}</Rows>}
        </>
      )}
    </ViewShell>
  );
}

function GroupTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="mx-auto max-w-3xl px-3 pt-4 text-xs font-semibold text-muted">{children}</h2>;
}

/* ------------------------------- Attachments ------------------------------ */

const KINDS: Array<{ id: AttachmentKind | null; label: string }> = [
  { id: null, label: "All" },
  { id: "image", label: "Pictures" },
  { id: "pdf", label: "PDFs" },
  { id: "document", label: "Documents" },
  { id: "archive", label: "Archives" },
  { id: "other", label: "Other" },
];

export function AttachmentsView({ onMenu, onOpen }: { onMenu: () => void; onOpen: (item: { folder: string; uid: number }) => void }) {
  const [kind, setKind] = useState<AttachmentKind | null>(null);
  const [from, setFrom] = useState("");
  const [page, setPage] = useState(1);
  const key = `/mailapi/attachments?${new URLSearchParams({ ...(kind ? { type: kind } : {}), ...(from.trim() ? { from: from.trim() } : {}), page: String(page) }).toString()}`;
  const { data, error, isLoading, mutate } = useSWR<{ items: AttachmentItem[]; hasMore: boolean }, ApiError>(key, fetcher, { revalidateOnFocus: false, keepPreviousData: true });
  const items = data?.items ?? [];
  return (
    <ViewShell title="Attachments" subtitle="Files from your Inbox, Archive and Sent, newest first." onMenu={onMenu}>
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-1.5 px-1 pb-3">
        {KINDS.map((k) => (
          <button
            key={k.id ?? "all"}
            type="button"
            aria-pressed={kind === k.id}
            onClick={() => (setKind(k.id), setPage(1))}
            className={cx("h-8 rounded-full px-3 text-[0.8rem] font-medium", kind === k.id ? "bg-ink text-bg" : "border border-line hover:bg-blush")}
          >
            {k.label}
          </button>
        ))}
        <input
          value={from}
          onChange={(e) => (setFrom(e.target.value), setPage(1))}
          placeholder="From someone"
          aria-label="Only files from"
          className="ml-auto h-8 w-44 rounded-full border border-line bg-surface px-3 text-sm outline-none focus:border-brand"
        />
      </div>
      {error && !data ? (
        <ErrorState message={error.message} onRetry={() => void mutate()} />
      ) : isLoading && !data ? (
        <div className="mx-auto grid max-w-5xl grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_v, i) => (
            <div key={i} className="skeleton h-44 !rounded-2xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon={<Paperclip className="size-5" aria-hidden />} title="No files here">
          <p>{kind || from ? "No files match. Choose All, or clear the name." : "Files people send you show up here."}</p>
        </EmptyState>
      ) : (
        <>
          <ul className="mx-auto grid max-w-5xl grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((a) => {
              const path = attachmentPath(a.folder, a.uid, a.part);
              const href = attachmentHref(a.folder, a.uid, a.part);
              const image = a.contentType.startsWith("image/");
              const Icon = image ? FileImage : a.contentType === "application/pdf" ? FileText : /zip|compressed|tar/.test(a.contentType) ? FileArchive : Paperclip;
              return (
                <li key={`${a.folder}:${a.uid}:${a.part}`} className="group/file overflow-hidden rounded-2xl border border-line bg-surface">
                  <button type="button" onClick={() => onOpen(a)} className="block w-full text-left" title={`Open the message: ${a.subject}`}>
                    <span className="grid h-28 place-items-center overflow-hidden bg-blush">
                      {image ? (
                        // eslint-disable-next-line @next/next/no-img-element -- served by our own attachment route
                        <img src={assetUrl(path)} alt="" loading="lazy" className="size-full object-cover" />
                      ) : (
                        <Icon className="size-8 text-muted" aria-hidden />
                      )}
                    </span>
                    <span className="block px-3 pt-2">
                      <span className="block truncate text-sm font-medium">{a.filename}</span>
                      <span className="block truncate text-xs text-muted">
                        {displayName(a.from)} · {shortDate(a.date)}
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center justify-between px-3 pb-2 pt-1 text-xs text-muted">
                    <span>{fileSize(a.size)}</span>
                    <a href={href} download={a.filename} className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-semibold text-ink hover:bg-blush">
                      <Download className="size-3.5" aria-hidden /> Download
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="mx-auto mt-4 flex max-w-5xl justify-center gap-2">
            {page > 1 && <Button onClick={() => setPage((p) => p - 1)}>Newer files</Button>}
            {data?.hasMore && <Button onClick={() => setPage((p) => p + 1)}>Older files</Button>}
          </div>
        </>
      )}
    </ViewShell>
  );
}

/* --------------------------------- Storage -------------------------------- */

export function StorageView({ onMenu, onDelete, onSearchSender }: { onMenu: () => void; onDelete: (messages: Array<Pick<MessageSummary, "folder" | "uid">>) => Promise<void>; onSearchSender: (address: string) => void }) {
  const { data, error, isLoading, mutate } = useSWR<StorageReport, ApiError>("/mailapi/storage/largest", fetcher, { revalidateOnFocus: false });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const messages = data?.messages ?? [];
  const total = messages.filter((m) => picked.has(`${m.folder}:${m.uid}`)).reduce((n, m) => n + m.size, 0);
  return (
    <ViewShell title="Free up space" subtitle="The largest messages and the senders taking the most room. Deleted mail goes to Trash, and you can undo." onMenu={onMenu}>
      {error && !data ? (
        <ErrorState message={error.message} onRetry={() => void mutate()} />
      ) : isLoading ? (
        <SkeletonRows />
      ) : (
        <div className="mx-auto grid max-w-5xl gap-6 pt-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section aria-label="Largest messages">
            <div className="mb-2 flex h-9 items-center gap-2 px-2">
              <h2 className="text-sm font-semibold">Largest messages</h2>
              {picked.size > 0 && (
                <Button
                  variant="primary"
                  className="ml-auto h-8 px-3 text-xs"
                  busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onDelete(messages.filter((m) => picked.has(`${m.folder}:${m.uid}`)));
                      setPicked(new Set());
                      void mutate();
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Trash2 className="size-3.5" aria-hidden /> Delete {picked.size} · {storageSize(total)}
                </Button>
              )}
            </div>
            {messages.length === 0 ? (
              <EmptyState icon={<HardDrive className="size-5" aria-hidden />} title="Nothing large">
                <p>No message here is big enough to be worth deleting.</p>
              </EmptyState>
            ) : (
              <ul className="grid gap-0.5">
                {messages.map((m) => {
                  const id = `${m.folder}:${m.uid}`;
                  const on = picked.has(id);
                  return (
                    <li key={id}>
                      <label className={cx("flex cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5", on ? "bg-brand-tint" : "hover:bg-blush")}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setPicked((s) => {
                              const next = new Set(s);
                              if (next.has(id)) next.delete(id);
                              else next.add(id);
                              return next;
                            })
                          }
                          className="size-4 accent-[var(--brand)]"
                        />
                        <Avatar name={displayName(m.from)} seed={m.from.address} className="size-8 text-[0.65rem]" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{m.subject || "(no subject)"}</span>
                          <span className="block truncate text-xs text-muted">
                            {displayName(m.from)} · {shortDate(m.date)}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{storageSize(m.size)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section aria-label="Senders using the most space">
            <h2 className="mb-2 flex h-9 items-center px-2 text-sm font-semibold">Senders using the most space</h2>
            <ul className="grid gap-0.5">
              {(data?.senders ?? []).map((s) => (
                <li key={s.address}>
                  <button type="button" onClick={() => onSearchSender(s.address)} className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left hover:bg-blush" title={`Find all mail from ${s.address}`}>
                    <Avatar name={s.name || s.address} seed={s.address} className="size-8 text-[0.65rem]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{s.name || s.address}</span>
                      <span className="block truncate text-xs text-muted">{s.count === 1 ? "1 message" : `${s.count} messages`}</span>
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-muted">{storageSize(s.bytes)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </ViewShell>
  );
}

function SkeletonRows() {
  return (
    <div className="mx-auto grid max-w-3xl gap-2 pt-2" aria-busy="true">
      {Array.from({ length: 5 }, (_v, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-3">
          <div className="skeleton size-10 !rounded-full" />
          <div className="grid flex-1 gap-2">
            <div className="skeleton h-3.5 w-1/2" />
            <div className="skeleton h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
