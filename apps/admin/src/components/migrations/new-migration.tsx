"use client";

import { CircleCheck, ExternalLink, PlugZap, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import { mbApi, type MigrationTestResult, type ProviderPreset, type TlsMode } from "@/lib/api/migration-backup";
import { useAction, useDebounced, useQuery } from "@/lib/hooks";
import { formatExcludeText, formatMapText, parseExcludeText, parseMapText } from "@/lib/migration-backup";
import { FormDialog } from "../dialog";
import { useToast } from "../toast";
import { Badge, Button, FormError, Notice, PasswordField, SelectField, TextAreaField, TextField } from "../ui";

const KNOWN_FIELDS = ["mailboxId", "source.provider", "source.host", "source.port", "source.tls", "source.username", "source.password", "source.listPrefix", "exclude", "folderMap"];

/** Picks one of the mailboxes this administrator manages, with a search box for long lists. */
export function MailboxPicker({ value, onChange, error }: { value: string; onChange: (id: string, address: string) => void; error?: string }) {
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const list = useQuery(`migration-mailboxes:${q}`, () => api.mailboxes.list({ pageSize: 100, q: q || undefined }));
  const options = (list.data?.items ?? []).map((m) => ({ value: m.id, label: m.address }));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Find a mailbox" value={search} onChange={setSearch} placeholder="Type part of the address" />
      <SelectField
        label="Rexo mailbox to copy into"
        value={value}
        onChange={(id) => onChange(id, options.find((o) => o.value === id)?.label ?? "")}
        options={options}
        placeholder={list.loading ? "Loading mailboxes" : options.length ? "Choose a mailbox" : "No mailboxes found"}
        error={error ?? list.error?.message}
      />
    </div>
  );
}

/** The provider's notes: app passwords, what to switch on, limits. */
export function ProviderNotes({ preset }: { preset: ProviderPreset }) {
  return (
    <Notice tone="sky" icon={TriangleAlert} title={`Before you start with ${preset.name}`}>
      <ul className="list-disc space-y-1 pl-4">
        {preset.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      {preset.helpUrl ? (
        <a href={preset.helpUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 font-semibold underline">
          Open the provider&apos;s security settings <ExternalLink className="size-3.5" aria-hidden />
        </a>
      ) : null}
    </Notice>
  );
}

export function TestResult({ result }: { result: MigrationTestResult }) {
  if (!result.ok) {
    return (
      <Notice tone="danger" icon={TriangleAlert} title="Could not sign in to the old server">
        {result.message}
      </Notice>
    );
  }
  const total = result.folders.reduce((sum, f) => sum + f.messages, 0);
  return (
    <Notice tone="pass" icon={CircleCheck} title={`Signed in. ${result.folders.length} folders, ${total.toLocaleString("en-GB")} messages.`}>
      <ul className="mt-1 max-h-40 overflow-y-auto">
        {result.folders.map((f) => (
          <li key={f.name} className="flex justify-between gap-4">
            <span className="truncate">{f.name}</span>
            <span className="nums shrink-0 text-muted">{f.messages.toLocaleString("en-GB")}</span>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/**
 * Starts copying one mailbox in: which Rexo mailbox, the old provider and
 * account, a connection test, and the folder rules (filled in from the
 * provider's preset). Render it with a new `key` each time it opens, so it
 * starts empty.
 */
export function NewMigrationDialog({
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
  const first = providers[0];
  const [mailboxId, setMailboxId] = useState("");
  const [providerId, setProviderId] = useState(first?.id ?? "other");
  const preset = providers.find((p) => p.id === providerId) ?? first;
  const [host, setHost] = useState(first?.host ?? "");
  const [port, setPort] = useState(String(first?.port ?? 993));
  const [tls, setTls] = useState<TlsMode>(first?.tls ?? "imaps");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [listPrefix, setListPrefix] = useState("");
  const [excludeText, setExcludeText] = useState(formatExcludeText(first?.exclude ?? []));
  const [mapText, setMapText] = useState(formatMapText(first?.folderMap ?? []));
  const [localError, setLocalError] = useState<Record<string, string>>({});
  const [tested, setTested] = useState<MigrationTestResult | null>(null);

  // A new provider brings its own server and folder rules.
  const chooseProvider = (id: string) => {
    const next = providers.find((p) => p.id === id);
    setProviderId(id);
    if (!next) return;
    setHost(next.host);
    setPort(String(next.port));
    setTls(next.tls);
    setExcludeText(formatExcludeText(next.exclude));
    setMapText(formatMapText(next.folderMap));
    setTested(null);
  };

  const source = () => ({
    provider: providerId,
    host: host.trim(),
    port: Number(port),
    tls,
    username: username.trim(),
    password,
    ...(listPrefix.trim() ? { listPrefix: listPrefix.trim() } : {}),
  });

  const check = (): boolean => {
    const errors: Record<string, string> = {};
    if (!mailboxId) errors.mailboxId = "Choose the mailbox to copy into.";
    if (!host.trim()) errors["source.host"] = "Enter the old server's name.";
    if (!/^\d+$/.test(port)) errors["source.port"] = "Enter a port number.";
    if (!username.trim()) errors["source.username"] = "Enter the user name at the old provider.";
    if (!password) errors["source.password"] = "Enter the password or app password.";
    if (parseMapText(mapText).badLine) errors.folderMap = `Line ${parseMapText(mapText).badLine} is not in the form "old folder -> Rexo folder".`;
    setLocalError(errors);
    return Object.keys(errors).length === 0;
  };

  const test = useAction(() => mbApi.migrations.test(mailboxId, source()));
  const create = useAction(() =>
    mbApi.migrations.create({
      mailboxId,
      source: source(),
      exclude: parseExcludeText(excludeText),
      folderMap: parseMapText(mapText).mappings,
      startNow: true,
    }),
  );

  const close = () => {
    setPassword("");
    setTested(null);
    create.reset();
    test.reset();
    onClose();
  };

  const fieldError = (name: string): string | undefined => localError[name] ?? create.error?.fields[name] ?? test.error?.fields[name];
  const shownError: ApiError | undefined = create.error ?? test.error;

  return (
    <FormDialog
      open={open}
      onClose={close}
      size="lg"
      title="Move a mailbox's mail to Rexo"
      description="The old mailbox is only read: nothing there is changed or deleted. You can copy again later to catch up with new mail, until you switch your domain over."
      submitLabel="Start copying"
      busy={create.busy}
      onSubmit={async () => {
        if (!check()) return;
        const result = await create.run();
        if (result.ok) {
          toast(`Copying mail into ${result.value.mailboxAddress} has started.`);
          close();
          onCreated();
        }
      }}
    >
      <FormError error={shownError} known={KNOWN_FIELDS} />
      <MailboxPicker value={mailboxId} onChange={(id) => setMailboxId(id)} error={fieldError("mailboxId")} />
      <SelectField
        label="Where the mail is now"
        value={providerId}
        onChange={chooseProvider}
        options={providers.map((p) => ({ value: p.id, label: p.name }))}
        error={fieldError("source.provider")}
      />
      {preset ? <ProviderNotes preset={preset} /> : null}
      <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
        <TextField label="Incoming mail server (IMAP)" value={host} onChange={setHost} placeholder="imap.example.com" autoCapitalize="off" spellCheck={false} error={fieldError("source.host")} />
        <TextField label="Port" value={port} onChange={setPort} inputMode="numeric" error={fieldError("source.port")} />
      </div>
      <SelectField
        label="Encryption"
        value={tls}
        onChange={(value) => setTls(value as TlsMode)}
        options={[
          { value: "imaps", label: "SSL/TLS (usually port 993)" },
          { value: "starttls", label: "STARTTLS (usually port 143)" },
        ]}
        error={fieldError("source.tls")}
      />
      <TextField label="User name at the old provider" value={username} onChange={setUsername} hint={preset?.usernameHint} autoCapitalize="off" spellCheck={false} autoComplete="off" error={fieldError("source.username")} />
      <PasswordField
        label="Password or app password"
        value={password}
        onChange={setPassword}
        autoComplete="off"
        hint="Stored encrypted only until the move is finished, then deleted. It is never shown again."
        error={fieldError("source.password")}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          icon={PlugZap}
          busy={test.busy}
          onClick={async () => {
            if (!check()) return;
            const result = await test.run();
            if (result.ok) setTested(result.value);
          }}
        >
          Test the connection
        </Button>
        {tested?.ok ? <Badge tone="pass">Connection works</Badge> : null}
      </div>
      {tested ? <TestResult result={tested} /> : null}
      <details className="rounded-xl border border-line px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Folders (optional)</summary>
        <div className="mt-4 flex flex-col gap-4">
          <TextField label="Only folders under" value={listPrefix} onChange={setListPrefix} optional hint="For servers that show every folder under INBOX, enter INBOX." error={fieldError("source.listPrefix")} />
          <TextAreaField
            label="Folders to skip"
            value={excludeText}
            onChange={setExcludeText}
            rows={4}
            hint="One per line. * matches anything. Names starting with \ (such as \All) mean a kind of folder whatever its name."
            error={fieldError("exclude")}
          />
          <TextAreaField
            label="Put mail from these folders into Rexo's"
            value={mapText}
            onChange={setMapText}
            rows={5}
            hint="One per line: old folder -> Rexo folder, for example Sent Items -> Sent."
            error={fieldError("folderMap")}
          />
        </div>
      </details>
    </FormDialog>
  );
}
