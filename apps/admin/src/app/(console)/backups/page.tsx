"use client";

import { ArchiveRestore, CircleAlert, CloudUpload, PlugZap, Settings2, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { HistoryCard, PasswordOnceDialog, RunStatus, SnapshotsCard, SshKeyCard } from "@/components/backups/parts";
import { BackupSettingsDialog } from "@/components/backups/settings-dialog";
import { ConfirmDialog } from "@/components/dialog";
import { HowToFix } from "@/components/help-link";
import { DeniedState, EmptyState, ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, DefinitionList, Notice, PageHeader } from "@/components/ui";
import { mbApi, type BackupOverview } from "@/lib/api/migration-backup";
import { formatDateTime, relativeTime } from "@/lib/format";
import { helpUrl } from "@/lib/help";
import { useInterval, useQuery } from "@/lib/hooks";
import { formatTime, storageChoice } from "@/lib/migration-backup";
import { can } from "@/lib/permissions";

function Overview({ data, onChanged }: { data: BackupOverview; onChanged: () => void }) {
  const toast = useToast();
  const config = data.config;
  const [busy, setBusy] = useState<string | null>(null);
  if (!config) return null;
  const start = async (what: "run" | "check" | "connect", message: string) => {
    setBusy(what);
    try {
      await mbApi.backups[what]();
      toast(message);
      onChanged();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not start it.", "error");
    } finally {
      setBusy(null);
    }
  };
  const where =
    config.storage === "sftp" ? `${config.sftpUser}@${config.sftpHost}:${config.sftpPath}` : `${config.bucket}${config.prefix ? `/${config.prefix}` : ""} at ${config.endpoint}`;
  return (
    <Card>
      <CardHeader
        title={storageChoice(config.provider).name}
        description={where}
        actions={
          <>
            <Button variant="outline" icon={PlugZap} size="sm" busy={busy === "connect"} disabled={Boolean(data.running)} onClick={() => void start("connect", "Trying the storage again.")}>
              Try again
            </Button>
            <Button variant="outline" icon={ShieldCheck} size="sm" busy={busy === "check"} disabled={Boolean(data.running)} onClick={() => void start("check", "Checking the repository. A part of the stored data is read back.")}>
              Check repository
            </Button>
            <Button icon={CloudUpload} size="sm" busy={busy === "run"} disabled={Boolean(data.running)} onClick={() => void start("run", "A backup has started.")}>
              Back up now
            </Button>
          </>
        }
      />
      <div className="flex flex-col gap-4 px-5 pb-5 sm:px-6">
        {data.warning ? (
          <Notice tone="warn" icon={CircleAlert}>
            {data.warning} <HowToFix href={helpUrl("backups")} />
          </Notice>
        ) : null}
        {!config.connectedAt ? (
          <Notice tone="sky" icon={PlugZap} title="Not connected yet">
            {config.storage === "sftp"
              ? "Add the SSH key below to the backup server, then press Try again."
              : "The storage has not been reached yet. If the connection test below failed, correct the settings and save them again."}
          </Notice>
        ) : null}
        <DefinitionList
          items={[
            { term: "Last good backup", value: data.lastSuccessAt ? `${relativeTime(data.lastSuccessAt)} (${formatDateTime(data.lastSuccessAt)})` : "None yet" },
            { term: "Next daily backup", value: data.nextRunAt ? formatDateTime(data.nextRunAt) : "Daily backups are off" },
            { term: "Running now", value: data.running ? <span className="inline-flex items-center gap-2">{data.running.kind === "backup" ? "Backup" : data.running.kind === "check" ? "Check" : data.running.kind === "connect" ? "Connection test" : "Mailbox restore"} <RunStatus run={data.running} /></span> : "Nothing" },
            {
              term: "Kept",
              value: `${config.keepDaily} daily, ${config.keepWeekly} weekly, ${config.keepMonthly} monthly${config.scheduleEnabled ? `, made at ${formatTime(config.scheduleHour, config.scheduleMinute)} UTC` : ""}`,
            },
          ]}
        />
        <p className="prose-body text-sm text-muted">
          Each backup holds the database, all mail and the DKIM keys, encrypted with the repository password before it leaves this server. Only data that changed since the last backup is sent.
        </p>
      </div>
    </Card>
  );
}

export default function BackupsPage() {
  const me = useMe();
  const toast = useToast();
  const allowed = can(me.roles, "services");
  const [tick, setTick] = useState(0);
  const overview = useQuery(allowed ? `backups:${tick}` : null, () => mbApi.backups.overview());
  const [editing, setEditing] = useState(false);
  const [editCount, setEditCount] = useState(0);
  const [password, setPassword] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const refresh = () => setTick((n) => n + 1);
  useInterval(refresh, 4000, Boolean(overview.data?.running));
  const edit = () => {
    setEditCount((n) => n + 1);
    setEditing(true);
  };
  const config = overview.data?.config ?? null;

  return (
    <>
      <PageHeader
        icon={ArchiveRestore}
        tone="violet"
        title="Remote backups"
        description="Encrypted copies of the database, all mail and the DKIM keys, kept with a storage provider or on another server, so losing this server does not lose your mail."
        actions={
          allowed && config ? (
            <>
              <Button variant="outline" icon={Settings2} onClick={edit}>
                Settings
              </Button>
              <Button variant="danger-outline" icon={Trash2} onClick={() => setRemoving(true)}>
                Stop
              </Button>
            </>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can manage backups." />
        </Card>
      ) : overview.error ? (
        <Card>
          <ErrorState error={overview.error} onRetry={overview.reload} />
        </Card>
      ) : !overview.data ? (
        <Card>
          <LoadingState />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {!overview.data.available ? (
            <Notice tone="warn" icon={CircleAlert} title="The backup service is not set up on this server">
              This server was installed before remote backups existed. Run <code className="font-mono">sudo rexo update</code> to add it, then come back here.
            </Notice>
          ) : null}
          {config ? (
            <>
              <Overview data={overview.data} onChanged={refresh} />
              <SshKeyCard config={config} />
              <SnapshotsCard config={config} onRestoreStarted={refresh} />
              <HistoryCard refreshKey={tick} />
            </>
          ) : (
            <Card>
              <EmptyState
                icon={CloudUpload}
                tone="violet"
                title="Remote backups are not set up"
                action={
                  <Button icon={Settings2} onClick={edit} disabled={!overview.data.available}>
                    Set up remote backups
                  </Button>
                }
              >
                Choose Amazon S3, Backblaze B2, Wasabi, Cloudflare R2, MinIO, another S3-compatible service, or your own server over SFTP. The local daily backup made by the rexo command keeps running either way.
              </EmptyState>
            </Card>
          )}
        </div>
      )}
      <BackupSettingsDialog
        key={editCount}
        open={editing}
        onClose={() => setEditing(false)}
        existing={config}
        onSaved={(saved) => {
          setEditing(false);
          toast("Saved. Connecting to the storage now.");
          if (saved.repositoryPassword) setPassword(saved.repositoryPassword);
          refresh();
        }}
      />
      <PasswordOnceDialog password={password} onClose={() => setPassword(null)} />
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title="Stop remote backups?"
        confirmLabel="Stop remote backups"
        onConfirm={async () => {
          await mbApi.backups.remove();
          toast("Remote backups are off. Nothing was deleted from the storage.");
          refresh();
        }}
      >
        No more backups are sent. The backups already in the storage are not deleted, and can still be restored with the repository password.
      </ConfirmDialog>
    </>
  );
}
