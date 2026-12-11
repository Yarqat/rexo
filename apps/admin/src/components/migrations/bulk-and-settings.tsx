"use client";

import { CircleCheck, FileUp, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { mbApi, type BulkResult, type ProviderPreset, type TlsMode } from "@/lib/api/migration-backup";
import { useAction, useQuery } from "@/lib/hooks";
import { Dialog } from "../dialog";
import { ErrorState, LoadingState } from "../states";
import { useToast } from "../toast";
import { Badge, Button, FormError, Notice, SelectField, Switch, TextAreaField, TextField } from "../ui";
import { ProviderNotes } from "./new-migration";

const EXAMPLE = "mailbox,old user name,password\nhana@example.org,hana@oldhost.example,app-password-1\nomar@example.org,omar@oldhost.example,app-password-2";

/**
 * Many mailboxes at once from a CSV file: every line is checked first, and
 * nothing is created unless every line is good.
 */
export function BulkMigrationDialog({
  open,
  onClose,
  providers,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  providers: ProviderPreset[];
  onCreated: () => void;
}) {
  const toast = useToast();
  const first = providers.find((p) => p.id === "other") ?? providers[0];
  const [providerId, setProviderId] = useState(first?.id ?? "other");
  const preset = providers.find((p) => p.id === providerId) ?? first;
  const [host, setHost] = useState(first?.host ?? "");
  const [port, setPort] = useState(String(first?.port ?? 993));
  const [tls, setTls] = useState<TlsMode>(first?.tls ?? "imaps");
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<BulkResult | null>(null);

  const input = (dryRun: boolean) => ({
    csv,
    provider: providerId,
    ...(host.trim() ? { host: host.trim() } : {}),
    ...(/^\d+$/.test(port) ? { port: Number(port) } : {}),
    tls,
    dryRun,
    startNow: true,
  });
  const check = useAction(() => mbApi.migrations.bulk(input(true)));
  const create = useAction(() => mbApi.migrations.bulk(input(false)));
  const allGood = checked !== null && checked.rows.length > 0 && checked.rows.every((r) => r.ok);

  const close = () => {
    setCsv("");
    setChecked(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      busy={create.busy}
      title="Move many mailboxes from a file"
      description="One line per mailbox: the Rexo mailbox, the user name at the old provider, and the password. Optional fourth to sixth columns give a different server, port and encryption for that line."
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={create.busy}>
            Cancel
          </Button>
          <Button
            variant="outline"
            busy={check.busy}
            disabled={!csv.trim()}
            onClick={async () => {
              const result = await check.run();
              setChecked(result.ok ? result.value : null);
            }}
          >
            Check the file
          </Button>
          <Button
            busy={create.busy}
            disabled={!allGood}
            onClick={async () => {
              const result = await create.run();
              if (result.ok && result.value.created > 0) {
                toast(`Copying has started for ${result.value.created} mailbox${result.value.created === 1 ? "" : "es"}.`);
                close();
                onCreated();
              } else if (result.ok) {
                setChecked(result.value);
              }
            }}
          >
            Start copying
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <SelectField
          label="Where the mail is now"
          value={providerId}
          onChange={(id) => {
            const next = providers.find((p) => p.id === id);
            setProviderId(id);
            if (next) {
              setHost(next.host);
              setPort(String(next.port));
              setTls(next.tls);
            }
            setChecked(null);
          }}
          options={providers.map((p) => ({ value: p.id, label: p.name }))}
        />
        {preset ? <ProviderNotes preset={preset} /> : null}
        <div className="grid gap-4 sm:grid-cols-[1fr_7rem_10rem]">
          <TextField label="Server for every line" value={host} onChange={setHost} placeholder="imap.example.com" autoCapitalize="off" spellCheck={false} />
          <TextField label="Port" value={port} onChange={setPort} inputMode="numeric" />
          <SelectField label="Encryption" value={tls} onChange={(v) => setTls(v as TlsMode)} options={[{ value: "imaps", label: "SSL/TLS" }, { value: "starttls", label: "STARTTLS" }]} />
        </div>
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-full border border-line-strong px-4 py-2 text-sm font-semibold hover:border-ink">
          <FileUp className="size-4" aria-hidden />
          Choose a CSV file
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (file) {
                setCsv(await file.text());
                setChecked(null);
              }
            }}
          />
        </label>
        <TextAreaField
          label="Or paste the lines here"
          value={csv}
          onChange={(value) => {
            setCsv(value);
            setChecked(null);
          }}
          rows={6}
          placeholder={EXAMPLE}
          hint="The file holds passwords: delete it once the mailboxes are copying."
        />
        <FormError error={check.error ?? create.error} known={[]} />
        {checked ? (
          <div className="flex flex-col gap-3">
            {allGood ? (
              <Notice tone="pass" icon={CircleCheck} title={`All ${checked.rows.length} lines are ready.`} />
            ) : (
              <Notice tone="warn" icon={TriangleAlert} title="Some lines need fixing. Nothing has been started.">
                Correct the lines marked below and check the file again.
              </Notice>
            )}
            <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line text-sm">
              {checked.rows.map((row) => (
                <li key={row.line} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
                  <span className="min-w-0">
                    <span className="text-muted">Line {row.line}: </span>
                    <span className="break-all font-medium">{row.mailbox || "(no mailbox)"}</span>
                    {row.error ? <span className="block text-danger">{row.error}</span> : null}
                  </span>
                  <Badge tone={row.ok ? "pass" : "danger"}>{row.ok ? "Ready" : "Needs fixing"}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Per organisation: may mailbox users move their own mail in from webmail? */
export function SelfServiceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const settings = useQuery(open ? "migration-settings" : null, () => mbApi.migrations.settings());
  const [busyId, setBusyId] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Moving mail in from webmail"
      description="When this is on, people can copy their own old mailbox into their Rexo mailbox from webmail (Settings, then Move my mail here). They use the same safe one-way copy as this page."
      footer={
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
      }
    >
      {settings.error ? (
        <ErrorState error={settings.error} onRetry={settings.reload} compact />
      ) : !settings.data ? (
        <LoadingState compact />
      ) : settings.data.length === 0 ? (
        <p className="text-sm text-muted">There are no organisations to set this for.</p>
      ) : (
        <div className="flex flex-col gap-5">
          {settings.data.map((org) => (
            <Switch
              key={org.organizationId}
              label={org.organizationName}
              description={org.allowSelfService ? "Mailbox users may move their own mail in." : "Only administrators can move mail in."}
              checked={org.allowSelfService}
              busy={busyId === org.organizationId}
              onChange={async (checked) => {
                setBusyId(org.organizationId);
                try {
                  await mbApi.migrations.updateSettings(org.organizationId, checked);
                  toast(checked ? `People in ${org.organizationName} can now move their own mail in.` : `Moving mail in from webmail is off for ${org.organizationName}.`);
                  settings.reload();
                } catch (error) {
                  toast(error instanceof Error ? error.message : "Could not change this setting.", "error");
                } finally {
                  setBusyId(null);
                }
              }}
            />
          ))}
        </div>
      )}
    </Dialog>
  );
}
