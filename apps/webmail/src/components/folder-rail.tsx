"use client";

import { Archive, FileText, Folder as FolderIcon, FolderPlus, Inbox, Keyboard, LogOut, MoreHorizontal, OctagonAlert, Pencil, PenLine, Send, Settings as SettingsIcon, ShieldCheck, Trash2, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import { folderDepth, storageLabel } from "@/lib/client/format";
import { groupFolders, type AccessibleMailbox } from "@/lib/shared/sharing";
import type { Folder, FolderRole, SessionInfo, StorageQuota } from "@/lib/shared/types";
import { AreaSwitcher } from "./area-switcher";
import { ModerationDialog, useModeration } from "./sharing/moderation-dialog";
import { Avatar, Button, ConfirmDialog, cx, ErrorState, Field, IconButton, InlineError, inputClass, Menu, Modal } from "./ui";

const ROLE_ICONS: Record<Exclude<FolderRole, null>, typeof Inbox> = {
  inbox: Inbox,
  drafts: FileText,
  sent: Send,
  archive: Archive,
  junk: OctagonAlert,
  trash: Trash2,
};

export function folderIcon(folder: Pick<Folder, "role">) {
  return folder.role ? ROLE_ICONS[folder.role] : FolderIcon;
}

interface Props {
  session: SessionInfo;
  folders: Folder[];
  /** Shared and delegated mailboxes, for their names and rights; empty when the API could not say. */
  sharedMailboxes: AccessibleMailbox[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  current: string;
  open: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  onCompose: () => void;
  onSettings: () => void;
  onHelp: () => void;
  onSignOut: () => void;
  /** Called after folders changed. A path (or null for "gone") means the open folder moved. */
  onChanged: (newPath?: string | null) => void;
}

type Editing = { mode: "create" } | { mode: "rename"; folder: Folder } | { mode: "delete"; folder: Folder } | null;

/**
 * How full the mailbox is, from the mail server's quota. Shows nothing while
 * loading, when the mailbox has no limit, or when the server could not say.
 */
function StorageMeter() {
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
    <div className="px-4 pb-3 pt-1">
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
      <p className="mt-1.5 text-xs text-muted">
        {label} used
        {percent >= 95 ? <span className="text-[var(--danger)]">. Almost full: new mail may be refused.</span> : null}
      </p>
    </div>
  );
}

export function FolderRail(props: Props) {
  const { session, folders, current, open } = props;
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
  const system = own.filter((f) => f.role);
  const custom = own.filter((f) => !f.role);
  const name = session.settings.displayName || session.address;

  const row = (folder: Folder, canEdit = true) => {
    const Icon = folderIcon(folder);
    const active = folder.path === current;
    return (
      <li key={folder.path} className="group/row relative">
        <button
          type="button"
          disabled={!folder.selectable}
          aria-current={active ? "page" : undefined}
          onClick={() => props.onSelect(folder.path)}
          style={{ paddingLeft: `${0.625 + folderDepth(folder) * 0.9}rem` }}
          className={cx(
            "flex w-full items-center gap-2.5 rounded-xl py-2 pr-2.5 text-left text-sm transition-colors disabled:opacity-60",
            active ? "bg-surface font-semibold shadow-sm ring-1 ring-line" : "text-muted hover:bg-surface/70 hover:text-ink",
          )}
        >
          <Icon className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{folder.name}</span>
          {folder.unread > 0 && (
            <span className={cx("ml-auto text-xs tabular-nums text-brand-text", !folder.role && canEdit && "group-hover/row:invisible group-focus-within/row:invisible")}>
              <span className="sr-only">, </span>
              {folder.unread}
              <span className="sr-only"> unread</span>
            </span>
          )}
        </button>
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

  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-[#0a0f1a]/45 lg:hidden" onClick={props.onClose} aria-hidden />}
      <aside
        ref={panel}
        aria-label="Folders"
        className={cx(
          "z-50 flex min-h-0 flex-col border-r border-line bg-blush",
          "max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:w-[min(18rem,86vw)] max-lg:shadow-lift max-lg:transition-transform max-lg:duration-200",
          open ? "max-lg:translate-x-0" : "max-lg:invisible max-lg:-translate-x-full",
        )}
      >
        <div className="flex items-center gap-2 px-3 pb-2 pt-3">
          <svg viewBox="0 0 64 64" className="size-7 shrink-0" aria-hidden>
            <rect width="64" height="64" rx="16" fill="var(--brand)" />
            <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
            <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
          </svg>
          <span className="heading text-base">Rexo mail</span>
          <IconButton label="Close folders" onClick={props.onClose} className="ml-auto lg:hidden">
            <X className="size-4" aria-hidden />
          </IconButton>
        </div>

        <AreaSwitcher current="mail" className="px-3 pb-2.5" />

        <div className="px-3 pb-2">
          <Button variant="brand" onClick={props.onCompose} className="w-full" title="Write a message (C)">
            <PenLine className="size-4" aria-hidden /> Compose
          </Button>
        </div>

        <nav className="pane-scroll min-h-0 flex-1 px-2 pb-2" aria-label="Mail folders">
          {props.loading && folders.length === 0 && (
            <div className="grid gap-2 px-2 py-2" aria-busy="true" aria-label="Loading folders">
              {[60, 45, 52, 40, 48].map((w, i) => (
                <div key={i} className="skeleton h-5" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {props.error && folders.length === 0 && <ErrorState message={props.error} onRetry={props.onRetry} />}
          <ul className="grid gap-0.5">{system.map((f) => row(f))}</ul>
          {folders.length > 0 && (
            <>
              <div className="mt-4 flex items-center px-2.5">
                <p className="label text-[0.65rem] text-muted">Folders</p>
                <IconButton label="New folder" onClick={() => setEditing({ mode: "create" })} className="-mr-1.5 ml-auto !size-8">
                  <FolderPlus className="size-4" aria-hidden />
                </IconButton>
              </div>
              {custom.length === 0 ? (
                <p className="px-2.5 py-1 text-xs text-muted">No folders of your own yet.</p>
              ) : (
                <ul className="grid gap-0.5">{custom.map((f) => row(f))}</ul>
              )}
            </>
          )}
          {shared.map((group) => (
            <section key={group.owner} aria-label={`${group.label} (${group.shared ? "shared mailbox" : "shared with you"})`} className="mt-4">
              <div className="flex items-center gap-1.5 px-2.5" title={group.owner}>
                <Users className="size-3.5 shrink-0 text-muted" aria-hidden />
                <p className="label truncate text-[0.65rem] text-muted">{group.label}</p>
                {group.rights && !group.rights.write && <span className="ml-auto shrink-0 rounded-full bg-[var(--line)] px-1.5 py-0.5 text-[0.6rem] font-semibold text-muted">Read only</span>}
              </div>
              <ul className="mt-0.5 grid gap-0.5">{group.folders.map((f) => row(f, group.rights?.write ?? false))}</ul>
            </section>
          ))}
        </nav>

        <StorageMeter />

        <div className="flex items-center gap-2 border-t border-line px-3 py-2.5">
          <Avatar name={name} seed={session.address} />
          <div className="min-w-0 flex-1 leading-tight">
            {session.settings.displayName && <p className="truncate text-sm font-semibold">{session.settings.displayName}</p>}
            <p className="truncate text-xs text-muted" title={session.address}>
              {session.address}
            </p>
          </div>
          <Menu
            label="Account"
            icon={<SettingsIcon className="size-4" aria-hidden />}
            items={[
              { label: "Settings", icon: <SettingsIcon className="size-4" aria-hidden />, onSelect: props.onSettings },
              ...(moderates
                ? [{ label: waiting > 0 ? `Moderation (${waiting} waiting)` : "Moderation", icon: <ShieldCheck className="size-4" aria-hidden />, onSelect: () => setModerating(true) }]
                : []),
              { label: "Keyboard shortcuts", icon: <Keyboard className="size-4" aria-hidden />, onSelect: props.onHelp },
              { label: "Sign out", icon: <LogOut className="size-4" aria-hidden />, onSelect: props.onSignOut },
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
