"use client";

import { useState } from "react";
import { mbApi, type BackupConfig, type SavedBackupConfig, type StorageProvider } from "@/lib/api/migration-backup";
import { useAction } from "@/lib/hooks";
import { formatTime, parseTime, storageChoice, STORAGE_CHOICES } from "@/lib/migration-backup";
import { FormDialog } from "../dialog";
import { FormError, Notice, PasswordField, SelectField, Switch, TextField } from "../ui";

const FIELDS = [
  "provider",
  "endpoint",
  "bucket",
  "prefix",
  "region",
  "accessKeyId",
  "secretAccessKey",
  "sftpHost",
  "sftpPort",
  "sftpUser",
  "sftpPath",
  "scheduleHour",
  "scheduleMinute",
  "keepDaily",
  "keepWeekly",
  "keepMonthly",
  "repositoryPassword",
];

const whole = (value: string, fallback: number) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : fallback);

/**
 * Where remote backups go and when. Secrets are never shown again: leaving
 * the secret field empty keeps the saved one.
 */
export function BackupSettingsDialog({
  open,
  onClose,
  existing,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  existing: BackupConfig | null;
  onSaved: (saved: SavedBackupConfig) => void;
}) {
  const [provider, setProvider] = useState<StorageProvider>(existing?.provider ?? "aws");
  const choice = storageChoice(provider);
  const [region, setRegion] = useState(existing?.region ?? choice.defaultRegion);
  const [endpoint, setEndpoint] = useState(existing?.endpoint ?? choice.endpointFor?.(choice.defaultRegion) ?? "");
  const [bucket, setBucket] = useState(existing?.bucket ?? "");
  const [prefix, setPrefix] = useState(existing?.prefix ?? "");
  const [accessKeyId, setAccessKeyId] = useState(existing?.accessKeyId ?? "");
  const [secret, setSecret] = useState("");
  const [sftpHost, setSftpHost] = useState(existing?.sftpHost ?? "");
  const [sftpPort, setSftpPort] = useState(String(existing?.sftpPort ?? 22));
  const [sftpUser, setSftpUser] = useState(existing?.sftpUser ?? "");
  const [sftpPath, setSftpPath] = useState(existing?.sftpPath ?? "");
  const [scheduleEnabled, setScheduleEnabled] = useState(existing?.scheduleEnabled ?? true);
  const [time, setTime] = useState(formatTime(existing?.scheduleHour ?? 2, existing?.scheduleMinute ?? 30));
  const [keepDaily, setKeepDaily] = useState(String(existing?.keepDaily ?? 7));
  const [keepWeekly, setKeepWeekly] = useState(String(existing?.keepWeekly ?? 4));
  const [keepMonthly, setKeepMonthly] = useState(String(existing?.keepMonthly ?? 6));
  const [usePassword, setUsePassword] = useState(false);
  const [repositoryPassword, setRepositoryPassword] = useState("");
  const [timeError, setTimeError] = useState<string | undefined>();

  const sftp = choice.storage === "sftp";
  const save = useAction(() => {
    const at = parseTime(time) ?? { hour: 2, minute: 30 };
    const common = {
      provider,
      scheduleEnabled,
      scheduleHour: at.hour,
      scheduleMinute: at.minute,
      keepDaily: whole(keepDaily, 7),
      keepWeekly: whole(keepWeekly, 4),
      keepMonthly: whole(keepMonthly, 6),
      ...(!existing && usePassword && repositoryPassword ? { repositoryPassword } : {}),
    };
    return mbApi.backups.save(
      sftp
        ? { storage: "sftp", ...common, sftpHost: sftpHost.trim(), sftpPort: whole(sftpPort, 22), sftpUser: sftpUser.trim(), sftpPath: sftpPath.trim() }
        : {
            storage: "s3",
            ...common,
            endpoint: endpoint.trim().replace(/^https?:\/\//, ""),
            bucket: bucket.trim(),
            prefix: prefix.trim().replace(/^\/+|\/+$/g, ""),
            region: region.trim(),
            accessKeyId: accessKeyId.trim(),
            ...(secret ? { secretAccessKey: secret } : {}),
          },
    );
  });
  const err = (field: string) => save.error?.fields[field];

  return (
    <FormDialog
      open={open}
      onClose={() => {
        setSecret("");
        setRepositoryPassword("");
        save.reset();
        onClose();
      }}
      size="lg"
      title={existing ? "Change remote backup settings" : "Set up remote backups"}
      description="Backups are encrypted on this server before they leave it, and only changed data is sent each time. The storage provider cannot read them."
      submitLabel={existing ? "Save" : "Save and connect"}
      busy={save.busy}
      onSubmit={async () => {
        if (!parseTime(time)) {
          setTimeError("Enter a time such as 02:30.");
          return;
        }
        setTimeError(undefined);
        const result = await save.run();
        if (result.ok) {
          setSecret("");
          onSaved(result.value);
        }
      }}
    >
      <FormError error={save.error} known={FIELDS} />
      <SelectField
        label="Where to keep the backups"
        value={provider}
        onChange={(value) => {
          const next = storageChoice(value);
          setProvider(next.id);
          if (next.storage === "s3") {
            setRegion(next.defaultRegion);
            setEndpoint(next.endpointFor?.(next.defaultRegion) ?? "");
          }
        }}
        options={STORAGE_CHOICES.map((c) => ({ value: c.id, label: c.name }))}
        error={err("provider")}
      />
      <Notice tone="sky">{choice.help}</Notice>
      {sftp ? (
        <>
          <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <TextField label="Backup server" value={sftpHost} onChange={setSftpHost} placeholder="backup.example.com" autoCapitalize="off" spellCheck={false} error={err("sftpHost")} />
            <TextField label="SSH port" value={sftpPort} onChange={setSftpPort} inputMode="numeric" error={err("sftpPort")} />
          </div>
          <TextField label="User name on that server" value={sftpUser} onChange={setSftpUser} autoCapitalize="off" spellCheck={false} error={err("sftpUser")} />
          <TextField label="Folder for the backups" value={sftpPath} onChange={setSftpPath} placeholder="/srv/rexo-backups" mono error={err("sftpPath")} />
          <p className="prose-body text-sm text-muted">After saving, Rexo shows an SSH key. Add it to that user&apos;s ~/.ssh/authorized_keys on the backup server, then press Try again.</p>
        </>
      ) : (
        <>
          {choice.endpointFor ? (
            <TextField
              label="Region"
              value={region}
              onChange={(value) => {
                setRegion(value);
                setEndpoint(choice.endpointFor?.(value.trim()) ?? endpoint);
              }}
              hint={choice.regionHint}
              autoCapitalize="off"
              error={err("region")}
            />
          ) : null}
          <TextField label="Storage address" value={endpoint} onChange={setEndpoint} hint="Without https://" mono autoCapitalize="off" spellCheck={false} error={err("endpoint")} />
          {!choice.endpointFor ? <TextField label="Region" value={region} onChange={setRegion} hint={choice.regionHint} autoCapitalize="off" error={err("region")} /> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Bucket" value={bucket} onChange={setBucket} autoCapitalize="off" spellCheck={false} error={err("bucket")} />
            <TextField label="Folder in the bucket" value={prefix} onChange={setPrefix} optional placeholder="rexo" autoCapitalize="off" spellCheck={false} error={err("prefix")} />
          </div>
          <TextField label="Access key ID" value={accessKeyId} onChange={setAccessKeyId} autoCapitalize="off" spellCheck={false} autoComplete="off" error={err("accessKeyId")} />
          <PasswordField
            label="Secret access key"
            value={secret}
            onChange={setSecret}
            autoComplete="off"
            hint={existing?.secretAccessKeySet ? `Saved (ends in ${existing.secretAccessKeyLast4 ?? "…"}). Leave empty to keep it.` : "Stored encrypted and never shown again."}
            error={err("secretAccessKey")}
          />
        </>
      )}
      <Switch label="Back up every day" description="At the time below, in UTC (coordinated universal time)." checked={scheduleEnabled} onChange={setScheduleEnabled} />
      <div className="grid gap-4 sm:grid-cols-4">
        <TextField label="Time (UTC)" value={time} onChange={setTime} type="time" error={timeError ?? err("scheduleHour")} />
        <TextField label="Daily backups kept" value={keepDaily} onChange={setKeepDaily} inputMode="numeric" error={err("keepDaily")} />
        <TextField label="Weekly kept" value={keepWeekly} onChange={setKeepWeekly} inputMode="numeric" error={err("keepWeekly")} />
        <TextField label="Monthly kept" value={keepMonthly} onChange={setKeepMonthly} inputMode="numeric" error={err("keepMonthly")} />
      </div>
      {!existing ? (
        <div className="flex flex-col gap-4 rounded-xl border border-line px-4 py-3">
          <Switch
            label="Use backups that already exist"
            description="For example this server's own backups after a reinstall. Enter their repository password; otherwise a new one is made and shown once."
            checked={usePassword}
            onChange={setUsePassword}
          />
          {usePassword ? (
            <PasswordField label="Repository password" value={repositoryPassword} onChange={setRepositoryPassword} autoComplete="off" error={err("repositoryPassword")} />
          ) : null}
        </div>
      ) : null}
    </FormDialog>
  );
}
