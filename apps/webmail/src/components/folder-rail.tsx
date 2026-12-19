"use client";

import {
  AlarmClock,
  Archive,
  BellRing,
  CalendarClock,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  HardDrive,
  Inbox,
  Keyboard,
  MoreHorizontal,
  OctagonAlert,
  Paperclip,
  Pencil,
  PenLine,
  Plus,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import { folderDepth, storageLabel } from "@/lib/client/format";
import { isSnoozedFolder, type AccountEntry, type Label } from "@/lib/client/mail-types";
import { groupFolders, type AccessibleMailbox } from "@/lib/shared/sharing";
import type { Folder, FolderRole, StorageQuota } from "@/lib/shared/types";
import { AccountSwitcher } from "./account-switcher";
import { AreaSwitcher } from "./area-switcher";
import { LabelDot } from "./labels";
import { DRAG_TYPE } from "./message-row";
import { ModerationDialog, useModeration } from "./sharing/moderation-dialog";
import { Button, ConfirmDialog, cx, ErrorState, Field, IconButton, InlineError, inputClass, Menu, Modal } from "./ui";

const ROLE_ICONS: Record<Exclude<FolderRole, null>, typeof Inbox> = {
  inbox: Inbox,
  drafts: FileText,
  sent: Send,
  archive: Archive,
  junk: OctagonAlert,
  trash: Trash2,
};

export function folderIcon(folder: Pick<Folder, "role"> & Partial<Pick<Folder, "path" | "name" | "owner" | "parentPath">>) {
  if (folder.role) return ROLE_ICONS[folder.role];
  if (folder.path !== undefined && folder.name !== undefined && isSnoozedFolder({ name: folder.name, path: folder.path, owner: folder.owner ?? null, parentPath: folder.parentPath ?? "", role: folder.role })) return AlarmClock;
  return FolderIcon;
}

/** Views that are not IMAP folders. */
export type MailView = "scheduled" | "waiting" | "attachments" | "storage";

export type DropTarget = { folder: string } | { label: Label };

interface Props {
  folders: Folder[];
  /** Shared and delegated mailboxes, for their names and rights; empty when the API could not say. */
  sharedMailboxes: AccessibleMailbox[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  current: string;
  view: MailView | null;
  labelFilter: string | null;
  open: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  onView: (view: MailView) => void;
  onCompose: () => void;
  onSettings: () => void;
  onHelp: () => void;
  /** Called after folders changed. A path (or null for "gone") means the open folder moved. */
  onChanged: (newPath?: string | null) => void;
  // --- labels and drag and drop ---
  labels: Label[];
  onLabel: (label: Label) => void;
  onEditLabel: (label: Label) => void;
  onCreateLabel: () => void;
  onDrop: (messages: Array<{ folder: string; uid: number }>, target: DropTarget) => void;
  counts: { scheduled: number; waiting: number };
  /** The most labels a mailbox can have. */
  maxLabels: number;
  sync: React.ReactNode;
  // --- accounts ---
  accounts: { items: AccountEntry[]; active: string; supported: boolean; settled?: boolean };
  accent: string;
  onSwitchAccount: (address: string) => void;
  onSignOut: (address?: string) => void;
  onAccountAdded: (address: string) => void;
}

type Editing = { mode: "create" } | { mode: "rename"; folder: Folder } | { mode: "delete"; folder: Folder } | null;

/**
 * How full the mailbox is, from the mail server's quota. Shows nothing while
 * loading, when the mailbox has no limit, or when the server could not say.
 */
function StorageMeter({ onCleanUp }: { onCleanUp: () => void }) {
  const { data } = useSWR<{ storage: StorageQuota | null }, ApiError>("/mailapi/quota", fetcher, {
    refreshInterval: 5 * 60_000,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const storage = data?.storage;
  const label = storage ? storageLabel(storage.usedBytes, storage.limitBytes) : null;
  if (!storage || !label) return null;
  const percent = Math.min(100, Math.round((storage.usedBytes / storage.limitBytes) * 100));
  const tone = percent >= 95 ? "var(--danger)" : percent >= 80 ? "var(--warn)" : "var(--brand)";
  return (
    <div className="mx-2 border-t border-line px-2 pb-2 pt-3">
      <div
        role="meter"
        aria-label="Storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${label} used`}
        className="h-1.5 overflow-hidden rounded-full bg-[var(--line)]"
      >
        <div className="h-full rounded-full" style={{ width: `${Math.max(percent, 2)}%`, background: tone }} />
      </div>
      <p className="mt-1.5 flex items-center gap-2 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate">{label} used</span>
        <button type="button" onClick={onCleanUp} className="shrink-0 font-semibold text-ink/80 hover:text-ink hover:underline">
          Free up space
        </button>
      </p>
      {percent >= 95 && <p className="mt-1 text-xs text-danger">Almost full: new mail may be refused.</p>}
    </div>
  );
}

function readDrop(e: React.DragEvent): Array<{ folder: string; uid: number }> | null {
  try {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? (list as Array<{ folder: string; uid: number }>).filter((x) => typeof x?.folder === "string" && Number.isInteger(x?.uid)) : null;
  } catch {
    return null;
  }
}

/** Props that make a rail row accept dragged messages. */
function useDropZone(onDrop: (list: Array<{ folder: string; uid: number }>) => void, enabled = true) {
  const [over, setOver] = useState(false);
  if (!enabled) return { over: false, props: {} };
  return {
    over,
    props: {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: React.DragEvent) => {
        setOver(false);
        const list = readDrop(e);
        if (!list || list.length === 0) return;
        e.preventDefault();
        onDrop(list);
      },
    },
  };
}

function RailButton({
  icon: Icon,
  label,
  count,
  active,
  disabled,
  depth = 0,
  onClick,
  onDrop,
  tone,
  trailing,
  dim,
}: {
  icon?: typeof Inbox;
  label: string;
  count?: number;
  active: boolean;
  disabled?: boolean;
  depth?: number;
  onClick: () => void;
  onDrop?: (list: Array<{ folder: string; uid: number }>) => void;
  tone?: React.ReactNode;
  trailing?: boolean;
  dim?: boolean;
}) {
  const zone = useDropZone(onDrop ?? (() => {}), !!onDrop);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      {...zone.props}
      style={{ paddingLeft: `${0.625 + depth * 0.9}rem` }}
      className={cx(
        "flex h-9 w-full items-center gap-2.5 rounded-xl pr-2.5 text-left text-[0.88rem] transition-colors disabled:opacity-60",
        active ? "bg-surface font-semibold text-ink shadow-[0_1px_2px_rgba(15,22,38,0.06)] ring-1 ring-line" : "text-ink/75 hover:bg-surface/70 hover:text-ink",
        zone.over && "drop-target",
      )}
    >
      {tone ?? (Icon && <Icon className={cx("size-4 shrink-0", active ? "text-brand" : "text-muted")} aria-hidden />)}
      <span className="truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span className={cx("ml-auto text-xs tabular-nums", dim ? "text-muted" : "font-semibold text-brand-text", trailing && "group-hover/row:invisible group-focus-within/row:invisible")}>
          <span className="sr-only">, </span>
          {count}
          <span className="sr-only">{dim ? "" : " unread"}</span>
        </span>
      )}
    </button>
  );
}

export function FolderRail(props: Props) {
  const { folders, current, open } = props;
  const [editing, setEditing] = useState<Editing>(null);
  const [moderating, setModerating] = useState(false);
  const moderation = useModeration();
  const moderates = (moderation.data?.groups.length ?? 0) > 0;
  const waiting = moderation.data?.items.length ?? 0;
  const panel = useRef<HTMLElement>(null);

  // On a phone the rail is a drawer: move focus into it and let Escape close it.
  const onClose = useRef(props.onClose);
  useEffect(() => {
    onClose.current = props.onClose;
  });
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const { own, shared } = groupFolders(folders, props.sharedMailboxes);
  const snoozed = own.find((f) => isSnoozedFolder(f));
  const byRole = (role: FolderRole) => own.find((f) => f.role === role);
  const system = own.filter((f) => f.role);
  const custom = own.filter((f) => !f.role && f !== snoozed);
  const inbox = byRole("inbox");
  const others = system.filter((f) => f.role !== "inbox");

  const folderRow = (folder: Folder, canEdit = true) => {
    const Icon = folderIcon(folder);
    const active = !props.view && folder.path === current;
    return (
      <li key={folder.path} className="group/row relative">
        <RailButton
          icon={Icon}
          label={folder.name}
          count={folder.role === "drafts" ? folder.total : folder.role === "sent" || folder.role === "trash" ? 0 : folder.unread}
          dim={folder.role === "drafts"}
          active={active}
          disabled={!folder.selectable}
          depth={folderDepth(folder)}
          onClick={() => props.onSelect(folder.path)}
          onDrop={folder.selectable && canEdit && folder.role !== "drafts" ? (list) => props.onDrop(list, { folder: folder.path }) : undefined}
          trailing={!folder.role && canEdit}
        />
        {!folder.role && canEdit && (
          <div className="absolute right-0.5 top-0.5 hidden group-focus-within/row:block group-hover/row:block">
            <Menu
              label={`Options for ${folder.name}`}
              icon={<MoreHorizontal className="size-4" aria-hidden />}
              buttonClassName="!size-8"
              narrow
              items={[
                { label: "Rename", icon: <Pencil className="size-4" aria-hidden />, onSelect: () => setEditing({ mode: "rename", folder }) },
                { label: "Delete folder", icon: <Trash2 className="size-4" aria-hidden />, danger: true, onSelect: () => setEditing({ mode: "delete", folder }) },
              ]}
            />
          </div>
        )}
      </li>
    );
  };

  const section = (title: string, action?: React.ReactNode) => (
    <div className="mb-0.5 mt-5 flex h-7 items-center px-2.5">
      <p className="text-xs font-semibold text-muted">{title}</p>
      {action}
    </div>
  );

  return (
    <>
      {open && <div className="fade-in fixed inset-0 z-40 bg-[#0a0f1a]/45 lg:hidden" onClick={props.onClose} aria-hidden />}
      <aside
        ref={panel}
        aria-label="Folders"
        className={cx(
          "z-50 flex min-h-0 flex-col bg-canvas",
          "max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:w-[min(19rem,88vw)] max-lg:border-r max-lg:border-line max-lg:shadow-lift max-lg:transition-transform max-lg:duration-200 motion-reduce:max-lg:transition-none",
          open ? "max-lg:translate-x-0" : "max-lg:invisible max-lg:-translate-x-full",
        )}
      >
        <div className="flex items-center gap-2 px-4 pb-3 pt-4">
          <svg viewBox="0 0 64 64" className="size-7 shrink-0" aria-hidden>
            <rect width="64" height="64" rx="16" fill="var(--brand)" />
            <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
            <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
          </svg>
          <span className="heading text-[1.05rem]">Rexo mail</span>
          <IconButton label="Close folders" onClick={props.onClose} className="ml-auto lg:hidden">
            <X className="size-4" aria-hidden />
          </IconButton>
        </div>

        <AreaSwitcher current="mail" className="px-3 pb-3" />

        <div className="px-3 pb-2">
          <Button variant="brand" onClick={props.onCompose} className="h-11 w-full !rounded-2xl" title="Write a message (C)">
            <PenLine className="size-4" aria-hidden /> Compose
          </Button>
        </div>

        <nav className="pane-scroll min-h-0 flex-1 px-2 pb-2" aria-label="Mail folders">
          {props.loading && folders.length === 0 && (
            <div className="grid gap-2.5 px-2 py-2" aria-busy="true" aria-label="Loading folders">
              {[60, 45, 52, 40, 48, 38].map((w, i) => (
                <div key={i} className="skeleton h-5" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {props.error && folders.length === 0 && <ErrorState message={props.error} onRetry={props.onRetry} />}
          {folders.length > 0 && (
            <ul className="grid gap-0.5">
              {inbox && folderRow(inbox)}
              <li>
                <RailButton
                  icon={AlarmClock}
                  label="Snoozed"
                  count={snoozed?.total}
                  dim
                  active={!props.view && !!snoozed && current === snoozed.path}
                  onClick={() => props.onSelect(snoozed?.path ?? "Snoozed")}
                />
              </li>
              <li>
                <RailButton icon={BellRing} label="Waiting for reply" count={props.counts.waiting} active={props.view === "waiting"} onClick={() => props.onView("waiting")} />
              </li>
              <li>
                <RailButton icon={CalendarClock} label="Scheduled" count={props.counts.scheduled} dim active={props.view === "scheduled"} onClick={() => props.onView("scheduled")} />
              </li>
              {others.map((f) => folderRow(f))}
              <li>
                <RailButton icon={Paperclip} label="Attachments" active={props.view === "attachments"} onClick={() => props.onView("attachments")} />
              </li>
            </ul>
          )}

          {folders.length > 0 && (
            <>
              {section(
                "Labels",
                <IconButton
                  label={props.labels.length >= props.maxLabels ? `You have ${props.maxLabels} labels, the most a mailbox can hold. Delete one to make another.` : "New label"}
                  disabled={props.labels.length >= props.maxLabels}
                  onClick={props.onCreateLabel}
                  className="-mr-1.5 ml-auto !size-7"
                >
                  <Plus className="size-4" aria-hidden />
                </IconButton>,
              )}
              {props.labels.length === 0 ? (
                <button type="button" onClick={props.onCreateLabel} className="px-2.5 py-1 text-left text-xs text-muted hover:text-ink">
                  Make a label to sort mail by colour.
                </button>
              ) : (
                <ul className="grid gap-0.5">
                  {props.labels.map((l) => (
                    <li key={l.id} className="group/row relative">
                      <RailButton tone={<LabelDot color={l.color} className="mx-[3px]" />} label={l.name} active={props.labelFilter === l.id} onClick={() => props.onLabel(l)} onDrop={(list) => props.onDrop(list, { label: l })} />
                      <div className="absolute right-0.5 top-0.5 hidden group-focus-within/row:block group-hover/row:block">
                        <IconButton label={`Edit ${l.name}`} onClick={() => props.onEditLabel(l)} className="!size-8">
                          <Pencil className="size-3.5" aria-hidden />
                        </IconButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {section(
                "Folders",
                <IconButton label="New folder" onClick={() => setEditing({ mode: "create" })} className="-mr-1.5 ml-auto !size-7">
                  <FolderPlus className="size-4" aria-hidden />
                </IconButton>,
              )}
              {custom.length === 0 ? <p className="px-2.5 py-1 text-xs text-muted">No folders of your own yet.</p> : <ul className="grid gap-0.5">{custom.map((f) => folderRow(f))}</ul>}
            </>
          )}
          {shared.map((group) => (
            <section key={group.owner} aria-label={`${group.label} (${group.shared ? "shared mailbox" : "shared with you"})`} className="mt-5 rounded-2xl bg-surface/50 px-1 pb-1 pt-0.5 ring-1 ring-line">
              <div className="flex h-8 items-center gap-1.5 px-2" title={group.owner}>
                <Users className="size-3.5 shrink-0 text-muted" aria-hidden />
                <p className="truncate text-xs font-semibold text-ink/80">{group.label}</p>
                {group.rights && !group.rights.write && <span className="ml-auto shrink-0 rounded-full bg-blush px-1.5 py-0.5 text-[0.62rem] font-semibold text-muted">Read only</span>}
              </div>
              <ul className="grid gap-0.5">{group.folders.map((f) => folderRow(f, group.rights?.write ?? false))}</ul>
            </section>
          ))}
        </nav>

        <StorageMeter onCleanUp={() => props.onView("storage")} />
        <div className="px-4 pb-2 text-[0.72rem] text-muted" aria-live="polite">
          {props.sync}
        </div>

        <div className="relative flex items-center gap-1 border-t border-line px-2 py-2">
          {/* The mailbox in use, as a short line of its own colour, so it is hard to send from the wrong one. */}
          <span aria-hidden className="absolute left-0 top-1/2 h-7 w-[3px] -translate-y-1/2 rounded-r-full" style={{ background: props.accent }} />
          <div className="min-w-0 flex-1">
            <AccountSwitcher
              items={props.accounts.items}
              active={props.accounts.active}
              supported={props.accounts.supported}
              settled={props.accounts.settled}
              onSwitch={props.onSwitchAccount}
              onSignOut={props.onSignOut}
              onAdded={props.onAccountAdded}
            />
          </div>
          <Menu
            label="Settings and help"
            icon={<SettingsIcon className="size-4" aria-hidden />}
            items={[
              { label: "Settings", icon: <SettingsIcon className="size-4" aria-hidden />, onSelect: props.onSettings },
              { label: "Free up space", icon: <HardDrive className="size-4" aria-hidden />, onSelect: () => props.onView("storage") },
              ...(moderates
                ? [{ label: waiting > 0 ? `Moderation (${waiting} waiting)` : "Moderation", icon: <ShieldCheck className="size-4" aria-hidden />, onSelect: () => setModerating(true) }]
                : []),
              { label: "Keyboard shortcuts", icon: <Keyboard className="size-4" aria-hidden />, onSelect: props.onHelp },
            ]}
            align="right"
            up
            narrow
          />
        </div>
      </aside>

      {moderates && <ModerationDialog open={moderating} onClose={() => setModerating(false)} />}

      <FolderForm
        key={editing?.mode === "rename" ? `rename:${editing.folder.path}` : (editing?.mode ?? "closed")}
        editing={editing}
        folders={folders}
        onClose={() => setEditing(null)}
        onDone={(path) => {
          const wasCurrent = editing && editing.mode !== "create" && editing.folder.path === current;
          setEditing(null);
          props.onChanged(wasCurrent ? path : undefined);
        }}
      />
    </>
  );
}

function FolderForm({ editing, folders, onClose, onDone }: { editing: Editing; folders: Folder[]; onClose: () => void; onDone: (path: string | null) => void }) {
  const [name, setName] = useState(editing?.mode === "rename" ? editing.folder.name : "");
  const [parent, setParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function run(request: () => Promise<{ path?: string }>, gone = false) {
    setBusy(true);
    setError(null);
    try {
      const result = await request();
      onDone(gone ? null : (result.path ?? null));
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  if (editing?.mode === "delete") {
    return (
      <ConfirmDialog
        open
        danger
        busy={busy}
        title={`Delete "${editing.folder.name}"?`}
        confirmLabel="Delete folder"
        onClose={onClose}
        onConfirm={() => void run(() => api("/mailapi/folders", { method: "DELETE", body: { path: editing.folder.path } }), true)}
      >
        <p>
          The folder and {editing.folder.total === 0 ? "everything" : editing.folder.total === 1 ? "the 1 message" : `all ${editing.folder.total} messages`} in it will be deleted for good. This cannot be undone.
        </p>
        <div className="mt-3">
          <InlineError>{error?.message}</InlineError>
        </div>
      </ConfirmDialog>
    );
  }

  const creating = editing?.mode === "create";
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (creating) void run(() => api("/mailapi/folders", { method: "POST", body: { name, parent } }));
    else if (editing.mode === "rename") void run(() => api("/mailapi/folders", { method: "PATCH", body: { path: editing.folder.path, name } }));
  };

  return (
    <Modal
      open={editing !== null}
      onClose={onClose}
      title={creating ? "New folder" : "Rename folder"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="folder-form" busy={busy} disabled={!name.trim()}>
            {creating ? "Create folder" : "Rename"}
          </Button>
        </>
      }
    >
      <form id="folder-form" onSubmit={submit} className="grid gap-4">
        <Field label="Name" error={error?.fields.name}>
          {(p) => <input {...p} autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />}
        </Field>
        {creating && (
          <Field label="Where" hint="Put it at the top, or inside one of your folders.">
            {(p) => (
              <select {...p} value={parent} onChange={(e) => setParent(e.target.value)} className={inputClass}>
                <option value="">At the top</option>
                {folders
                  .filter((f) => f.owner === null && (!f.role || f.role === "inbox" || f.role === "archive"))
                  .map((f) => (
                    <option key={f.path} value={f.path}>
                      Inside {f.name}
                    </option>
                  ))}
              </select>
            )}
          </Field>
        )}
        {!error?.fields.name && <InlineError>{error?.message}</InlineError>}
      </form>
    </Modal>
  );
}
