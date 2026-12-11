"use client";

import { CircleStop, Flag, Info, KeyRound, ListChecks, MailPlus, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Paged } from "@/lib/api/types";
import { mbApi, type Migration, type MigrationStatus } from "@/lib/api/migration-backup";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useAction, type ListControls, type QueryState } from "@/lib/hooks";
import { isActive, MIGRATION_STATUS_LABEL, progressPercent, progressText } from "@/lib/migration-backup";
import { ConfirmDialog, Dialog, FormDialog } from "../dialog";
import { EmptyState } from "../states";
import { ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Card, CardHeader, DefinitionList, FormError, IconButton, Meter, Notice, PasswordField, type Tone } from "../ui";

const STATUS_TONE: Record<MigrationStatus, Tone> = {
  ready: "neutral",
  queued: "sky",
  running: "brand",
  synced: "pass",
  failed: "danger",
  cancelled: "warn",
  finished: "violet",
};

export function StatusBadge({ m }: { m: Migration }) {
  const label = m.cancelRequested && isActive(m.status) ? "Stopping" : MIGRATION_STATUS_LABEL[m.status];
  return <Badge tone={STATUS_TONE[m.status]}>{label}</Badge>;
}

function Progress({ m }: { m: Migration }) {
  const percent = m.status === "running" ? progressPercent(m) : null;
  return (
    <div className="min-w-0 max-w-xs">
      <p className="text-[0.8125rem] text-muted">{progressText(m)}</p>
      {percent !== null ? (
        <div className="mt-1.5">
          <Meter percent={percent} label={`Copy of ${m.mailboxAddress}`} />
        </div>
      ) : null}
      {m.lastError ? <p className="prose-body mt-1 text-[0.8125rem] text-danger">{m.lastError}</p> : m.lastNote ? <p className="prose-body mt-1 text-[0.8125rem] text-warn">{m.lastNote}</p> : null}
    </div>
  );
}

/** The steps for moving a domain without losing mail on the way. */
export function CutoverChecklist() {
  const steps: [string, string][] = [
    ["A day before", "Lower the time to live (TTL) of your domain's MX record to 5 minutes (300 seconds) where your DNS is managed, so the switch takes effect quickly."],
    ["Copy everything once", "Start a copy for every mailbox here. The first copy can take hours for a large mailbox; people keep using their old mail meanwhile."],
    ["Catch up", "Shortly before the switch, use Copy again: only new mail is fetched, so it is quick."],
    ["Switch", "Point the MX record at this server (the domain's DNS page shows the exact record). New mail now arrives here."],
    ["Final copy", "After the switch, run Final copy for each mailbox. It fetches what still arrived at the old provider, then deletes the stored password."],
    ["Afterwards", "Set the MX record's TTL back to its usual value, update people's mail apps, and keep the old account for a while before closing it."],
  ];
  return (
    <Card>
      <CardHeader title="Moving a whole domain: the order that loses no mail" />
      <ol className="grid gap-4 px-5 pb-5 sm:grid-cols-2 sm:px-6">
        {steps.map(([title, body], index) => (
          <li key={title} className="flex gap-3">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-blush text-sm font-semibold">{index + 1}</span>
            <span className="prose-body text-sm">
              <span className="font-semibold">{title}. </span>
              <span className="text-muted">{body}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Details({ m, onClose }: { m: Migration | null; onClose: () => void }) {
  return (
    <Dialog open={m !== null} onClose={onClose} title={m ? `Moving mail into ${m.mailboxAddress}` : ""} size="lg">
      {m ? (
        <div className="flex flex-col gap-5">
          <DefinitionList
            items={[
              { term: "From", value: `${m.username} at ${m.host}:${m.port} (${m.tls === "imaps" ? "SSL/TLS" : "STARTTLS"})` },
              { term: "Status", value: <StatusBadge m={m} /> },
              { term: "Copies run", value: String(m.runs) },
              { term: "Messages copied in total", value: m.totalCopied.toLocaleString("en-GB") },
              { term: "Last copy started", value: formatDateTime(m.lastStartedAt) },
              { term: "Last copy ended", value: formatDateTime(m.lastFinishedAt) },
              { term: "Old server password", value: m.passwordSet ? "Stored, encrypted" : `Deleted ${formatDateTime(m.credentialsDeletedAt)}` },
              { term: "Started by", value: m.selfService ? `${m.createdBy} (from webmail)` : m.createdBy },
            ]}
          />
          {m.lastError ? <Notice tone="danger" title="Last problem">{m.lastError}</Notice> : null}
          <div>
            <p className="label mb-1 text-[0.6875rem] text-muted">Folders skipped</p>
            <p className="break-words text-sm">{m.exclude.length ? m.exclude.join(", ") : "None"}</p>
          </div>
          <div>
            <p className="label mb-1 text-[0.6875rem] text-muted">Folders moved into Rexo&apos;s</p>
            {m.folderMap.length ? (
              <ul className="text-sm">
                {m.folderMap.map((f) => (
                  <li key={`${f.from}->${f.to}`}>
                    {f.from} → {f.to}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">None</p>
            )}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

function PasswordDialog({ m, onClose, onSaved }: { m: Migration | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const save = useAction(() => mbApi.migrations.update(m?.id ?? "", { password }));
  return (
    <FormDialog
      open={m !== null}
      onClose={() => {
        setPassword("");
        save.reset();
        onClose();
      }}
      title="New password for the old server"
      description={m ? `For ${m.username} at ${m.host}. It replaces the stored one.` : undefined}
      submitLabel="Save password"
      busy={save.busy}
      onSubmit={async () => {
        if (!password) return;
        const result = await save.run();
        if (result.ok) {
          toast("The new password is saved. Copy again to use it.");
          setPassword("");
          onSaved();
          onClose();
        }
      }}
    >
      <FormError error={save.error} known={["password"]} />
      <PasswordField label="Password or app password" value={password} onChange={setPassword} autoComplete="off" error={save.error?.fields.password} />
    </FormDialog>
  );
}

type Pending = { kind: "final" | "finish" | "delete" | "cancel"; m: Migration } | null;

/** The migrations table with its actions. */
export function MigrationList({ query, controls, onStart }: { query: QueryState<Paged<Migration>>; controls: ListControls; onStart: () => void }) {
  const toast = useToast();
  const [details, setDetails] = useState<Migration | null>(null);
  const [passwordFor, setPasswordFor] = useState<Migration | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const again = async (m: Migration) => {
    setBusyId(m.id);
    try {
      await mbApi.migrations.run(m.id);
      toast(`Copying new mail into ${m.mailboxAddress}.`);
      query.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not start the copy.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const columns: Column<Migration>[] = [
    {
      id: "mailbox",
      header: "Mailbox",
      cell: (m) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <span className="max-w-[60vw] truncate font-semibold sm:max-w-[16rem]">{m.mailboxAddress}</span>
            <StatusBadge m={m} />
          </p>
          <p className="mt-0.5 max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-[18rem]">
            From {m.username} at {m.host}
          </p>
          <div className="mt-2 md:hidden">
            <Progress m={m} />
          </div>
        </div>
      ),
    },
    { id: "progress", header: "Progress", hideBelow: "md", cell: (m) => <Progress m={m} /> },
    {
      id: "when",
      header: "Last copy",
      hideBelow: "lg",
      cell: (m) => (
        <span className="whitespace-nowrap text-muted" title={formatDateTime(m.lastStartedAt)}>
          {m.lastStartedAt ? relativeTime(m.lastStartedAt) : "Never"}
        </span>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (m) => {
        const active = isActive(m.status);
        const open = m.status !== "finished" && m.passwordSet;
        return (
          <span className="inline-flex flex-wrap justify-end gap-1">
            <IconButton icon={Info} label={`Details of the move into ${m.mailboxAddress}`} onClick={() => setDetails(m)} />
            {open && !active ? (
              <>
                <IconButton icon={RefreshCw} label={`Copy new mail into ${m.mailboxAddress} again`} busy={busyId === m.id} onClick={() => void again(m)} />
                <IconButton icon={Flag} label={`Final copy into ${m.mailboxAddress}, then delete the old password`} onClick={() => setPending({ kind: "final", m })} />
                <IconButton icon={KeyRound} label={`Give a new password for ${m.username}`} onClick={() => setPasswordFor(m)} />
                <IconButton icon={ListChecks} label={`Finish the move into ${m.mailboxAddress}`} onClick={() => setPending({ kind: "finish", m })} />
              </>
            ) : null}
            {active && !m.cancelRequested ? <IconButton icon={CircleStop} tone="danger" label={`Stop copying into ${m.mailboxAddress}`} onClick={() => setPending({ kind: "cancel", m })} /> : null}
            <IconButton icon={Trash2} tone="danger" label={`Delete the move into ${m.mailboxAddress}`} onClick={() => setPending({ kind: "delete", m })} />
          </span>
        );
      },
    },
  ];

  const confirmText: Record<NonNullable<Pending>["kind"], { title: string; label: string; danger: boolean; body: (m: Migration) => React.ReactNode; run: (m: Migration) => Promise<unknown>; done: (m: Migration) => string }> = {
    final: {
      title: "Run the final copy?",
      label: "Run final copy",
      danger: false,
      body: (m) => <>Do this after your domain&apos;s MX record points to this server. It copies what is still new at {m.host}, then deletes the stored password. To copy more later, you would start a new move.</>,
      run: (m) => mbApi.migrations.run(m.id, true),
      done: (m) => `Final copy into ${m.mailboxAddress} has started.`,
    },
    finish: {
      title: "Finish this move?",
      label: "Finish",
      danger: false,
      body: (m) => <>The stored password for {m.username} is deleted now. The mail already copied into {m.mailboxAddress} stays where it is.</>,
      run: (m) => mbApi.migrations.finish(m.id),
      done: (m) => `The move into ${m.mailboxAddress} is finished and its password deleted.`,
    },
    cancel: {
      title: "Stop this copy?",
      label: "Stop copying",
      danger: true,
      body: (m) => <>Mail copied so far stays in {m.mailboxAddress}. You can copy again later; it continues where it stopped.</>,
      run: (m) => mbApi.migrations.cancel(m.id),
      done: (m) => `Stopping the copy into ${m.mailboxAddress}.`,
    },
    delete: {
      title: "Delete this move?",
      label: "Delete",
      danger: true,
      body: (m) => <>The record and the stored password are deleted. Mail already copied into {m.mailboxAddress} is kept, and nothing at the old provider is touched.</>,
      run: (m) => mbApi.migrations.remove(m.id),
      done: (m) => `The move into ${m.mailboxAddress} was deleted.`,
    },
  };
  const current = pending ? confirmText[pending.kind] : null;

  return (
    <>
      <ListCard
        query={query}
        controls={controls}
        columns={columns}
        rowKey={(m) => m.id}
        caption="Mailboxes being moved to this server"
        searchLabel="Search by mailbox, user name or server"
        empty={
          <EmptyState icon={MailPlus} tone="mint" title="No mail is being moved in" action={<button type="button" className="text-sm font-semibold underline" onClick={onStart}>Move a mailbox</button>}>
            Copy a mailbox from Gmail, Microsoft 365, Yahoo, iCloud, Zoho or any other IMAP server. The old mailbox is only read, never changed.
          </EmptyState>
        }
      />
      <Details m={details} onClose={() => setDetails(null)} />
      <PasswordDialog m={passwordFor} onClose={() => setPasswordFor(null)} onSaved={query.reload} />
      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        title={current?.title ?? ""}
        confirmLabel={current?.label ?? ""}
        danger={current?.danger ?? true}
        onConfirm={async () => {
          if (!pending || !current) return;
          await current.run(pending.m);
          toast(current.done(pending.m));
          query.reload();
        }}
      >
        {pending && current ? current.body(pending.m) : null}
      </ConfirmDialog>
    </>
  );
}
