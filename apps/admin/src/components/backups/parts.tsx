"use client";

import { ArchiveRestore, History, KeyRound, ShieldAlert } from "lucide-react";
import { useState } from "react";
import type { ApiError } from "@/lib/api/client";
import { mbApi, type BackupConfig, type BackupRun, type Snapshot } from "@/lib/api/migration-backup";
import { formatBytes, formatDateTime, relativeTime } from "@/lib/format";
import { helpUrl } from "@/lib/help";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { restoreCommand } from "@/lib/migration-backup";
import { Dialog, FormDialog } from "../dialog";
import { HowToFix } from "../help-link";
import { MailboxPicker } from "../migrations/new-migration";
import { EmptyState, ErrorState, LoadingState } from "../states";
import { ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, CopyValue, FormError, Notice, SelectField, type Tone } from "../ui";

const KIND_LABEL: Record<BackupRun["kind"], string> = {
  backup: "Backup",
  check: "Repository check",
  connect: "Connection test",
  restore_mailbox: "Mailbox restore",
};

const STATUS: Record<BackupRun["status"], { label: string; tone: Tone }> = {
  queued: { label: "Waiting", tone: "sky" },
  running: { label: "Running", tone: "brand" },
  succeeded: { label: "Done", tone: "pass" },
  failed: { label: "Failed", tone: "danger" },
};

export function RunStatus({ run }: { run: BackupRun }) {
  return <Badge tone={STATUS[run.status].tone}>{STATUS[run.status].label}</Badge>;
}

/**
 * Shown once after the first setup: the repository password. Without it the
 * backups cannot be read, by anyone, ever.
 */
export function PasswordOnceDialog({ password, onClose }: { password: string | null; onClose: () => void }) {
  const [stored, setStored] = useState(false);
  return (
    <Dialog
      open={password !== null}
      onClose={() => stored && onClose()}
      title="Store this password somewhere safe"
      description="It unlocks your backups. Rexo shows it this once. Without it, nobody (not you, not Rexo) can restore these backups, for example after losing this server."
      footer={
        <Button
          disabled={!stored}
          onClick={() => {
            setStored(false);
            onClose();
          }}
        >
          I have stored it
        </Button>
      }
    >
      {password ? (
        <div className="flex flex-col gap-4">
          <CopyValue label="Repository password" value={password} />
          <Notice tone="warn" icon={ShieldAlert}>
            Keep it away from this server: in a password manager, or printed in a safe place. A copy that is only on this server is lost with the server.
          </Notice>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" checked={stored} onChange={(event) => setStored(event.target.checked)} />
            I have stored the password somewhere other than this server.
          </label>
        </div>
      ) : null}
    </Dialog>
  );
}

/** The line to add on an SFTP backup server, while it has not been reached yet or always for reference. */
export function SshKeyCard({ config }: { config: BackupConfig }) {
  if (config.storage !== "sftp" || !config.sshPublicKey) return null;
  return (
    <Card>
      <CardHeader title="SSH key for the backup server" description={`Add this line to ~/.ssh/authorized_keys for ${config.sftpUser} on ${config.sftpHost}, then press Try again.`} />
      <div className="flex flex-col gap-3 px-5 pb-5 sm:px-6">
        <CopyValue label="Public key" value={config.sshPublicKey} />
        {config.sftpHostKnown ? (
          <p className="text-sm text-muted">
            The server&apos;s fingerprint is saved. If the server is replaced, backups stop until you change the settings and choose to trust the new one.
          </p>
        ) : null}
      </div>
    </Card>
  );
}

export function HistoryCard({ refreshKey }: { refreshKey: number }) {
  const controls = useListControls(10);
  const params = { page: controls.page, pageSize: controls.pageSize };
  const runs = useQuery(`backup-runs:${JSON.stringify(params)}:${refreshKey}`, () => mbApi.backups.runs(params));
  const columns: Column<BackupRun>[] = [
    {
      id: "what",
      header: "What",
      cell: (run) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{KIND_LABEL[run.kind]}</span>
            <RunStatus run={run} />
            {run.trigger === "schedule" ? <Badge tone="neutral">Daily</Badge> : null}
          </p>
          {run.mailboxAddress ? <p className="mt-0.5 text-[0.8125rem] text-muted">{run.mailboxAddress}</p> : null}
          {run.error ? (
            <p className="prose-body mt-1 text-[0.8125rem] text-danger">
              {run.error} {run.status === "failed" ? <HowToFix href={helpUrl("backups")} /> : null}
            </p>
          ) : null}
          {run.note ? <p className="prose-body mt-1 text-[0.8125rem] text-muted">{run.note}</p> : null}
        </div>
      ),
    },
    {
      id: "size",
      header: "Saved",
      hideBelow: "md",
      cell: (run) =>
        run.kind === "backup" && run.status === "succeeded" ? (
          <span className="nums whitespace-nowrap text-muted">
            {formatBytes(run.bytesAdded)} new of {formatBytes(run.totalBytes)}
          </span>
        ) : (
          <span className="text-muted">-</span>
        ),
    },
    {
      id: "when",
      header: "When",
      align: "right",
      cell: (run) => (
        <span className="whitespace-nowrap text-muted" title={formatDateTime(run.finishedAt ?? run.createdAt)}>
          {relativeTime(run.finishedAt ?? run.startedAt ?? run.createdAt)}
        </span>
      ),
    },
  ];
  return (
    <div>
      <h2 className="heading mb-3 text-lg">History</h2>
      <ListCard
        query={runs}
        controls={controls}
        columns={columns}
        rowKey={(run) => run.id}
        caption="Backups, checks and restores"
        empty={<EmptyState icon={History} title="Nothing has run yet" compact>Backups, checks and restores appear here.</EmptyState>}
      />
    </div>
  );
}

function RestoreMailboxDialog({ snapshots, open, onClose, onStarted }: { snapshots: Snapshot[]; open: boolean; onClose: () => void; onStarted: () => void }) {
  const toast = useToast();
  const [snapshotId, setSnapshotId] = useState(snapshots[0]?.id ?? "");
  const [mailboxId, setMailboxId] = useState("");
  const start = useAction(() => mbApi.backups.restoreMailbox(snapshotId, mailboxId));
  return (
    <FormDialog
      open={open}
      onClose={() => {
        start.reset();
        onClose();
      }}
      title="Restore one mailbox"
      description="The mail from the backup is put into a new folder named Restored and the date, inside the mailbox. Nothing already in the mailbox is changed or removed."
      submitLabel="Restore"
      busy={start.busy}
      onSubmit={async () => {
        if (!snapshotId || !mailboxId) return;
        const result = await start.run();
        if (result.ok) {
          toast("The restore has started. It appears in the history below.");
          onStarted();
          onClose();
        }
      }}
    >
      <FormError error={start.error} known={["snapshotId", "mailboxId"]} />
      <SelectField
        label="Backup"
        value={snapshotId}
        onChange={setSnapshotId}
        options={snapshots.map((s) => ({ value: s.id, label: `${formatDateTime(s.time)} (${s.shortId})` }))}
        error={start.error?.fields.snapshotId}
      />
      <MailboxPicker value={mailboxId} onChange={(id) => setMailboxId(id)} error={start.error?.fields.mailboxId} />
    </FormDialog>
  );
}

export function SnapshotsCard({ config, onRestoreStarted }: { config: BackupConfig; onRestoreStarted: () => void }) {
  const [shown, setShown] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const snapshots = useQuery(shown ? "backup-snapshots" : null, () => mbApi.backups.snapshots());
  return (
    <Card>
      <CardHeader
        title="Backups in the storage"
        description="Read from the storage itself, so this also shows that the backups are there and the password opens them."
        actions={
          shown ? (
            <Button variant="outline" size="sm" busy={snapshots.refreshing} onClick={snapshots.reload}>
              Refresh
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setShown(true)}>
              Show backups
            </Button>
          )
        }
      />
      <div className="px-5 pb-5 sm:px-6">
        {!shown ? null : snapshots.error ? (
          <ErrorState error={snapshots.error as ApiError} onRetry={snapshots.reload} compact />
        ) : !snapshots.data ? (
          <LoadingState compact label="Reading the storage" />
        ) : snapshots.data.items.length === 0 ? (
          <p className="text-sm text-muted">There are no backups in the storage yet.</p>
        ) : (
          <div className="flex flex-col gap-4">
            <ul className="divide-y divide-line rounded-xl border border-line text-sm">
              {snapshots.data.items.slice(0, 30).map((s) => (
                <li key={s.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                  <span>{formatDateTime(s.time)}</span>
                  <span className="nums text-muted">
                    {s.totalBytes !== null ? formatBytes(s.totalBytes) : ""} <span className="font-mono">{s.shortId}</span>
                  </span>
                </li>
              ))}
            </ul>
            <div>
              <Button
                variant="outline"
                icon={ArchiveRestore}
                onClick={() => {
                  setOpenCount((n) => n + 1);
                  setRestoring(true);
                }}
              >
                Restore one mailbox
              </Button>
            </div>
            <RestoreMailboxDialog key={openCount} snapshots={snapshots.data.items} open={restoring} onClose={() => setRestoring(false)} onStarted={onRestoreStarted} />
          </div>
        )}
      </div>
      <div className="border-t border-line px-5 py-4 sm:px-6">
        <p className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <KeyRound className="size-4" aria-hidden /> Restoring the whole server
        </p>
        <p className="prose-body mb-3 text-sm text-muted">
          After losing this server: install Rexo on a new one, then run this command there. It asks for the repository address below, the storage keys and the repository password, and replaces everything with the newest backup.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <CopyValue label="Command" value={restoreCommand()} />
          <CopyValue label="Repository address" value={config.repositoryAddress} />
        </div>
      </div>
    </Card>
  );
}
