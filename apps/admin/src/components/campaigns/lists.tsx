"use client";

import { useRouter } from "next/navigation";
import { BadgeCheck, CircleCheck, FileUp, Info, ListChecks, Plus, Trash2, UserMinus, UserPlus } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CampaignList, CampaignListInput, ImportPreview, ImportRowResult, Subscriber, SubscriberStatus } from "@/lib/api/campaigns-types";
import { formatCount, formatDate, formatDateTime, plural } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { checkEmail, checkLocalPart, collect } from "@/lib/validate";
import { ConfirmDialog, Dialog, FormDialog } from "../dialog";
import { useScope } from "../shell";
import { DetailView, EmptyState, QueryView } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import {
  Button,
  Card,
  CardHeader,
  CopyButton,
  DefinitionList,
  FormError,
  IconButton,
  LinkButton,
  Notice,
  PageHeader,
  SelectField,
  Switch,
  TextAreaField,
  TextField,
} from "../ui";
import { SUBSCRIBER_STATUS, SubscriberStatusBadge, Tabs, VerdictBadge, useCampaignOptions, useOrgChoice } from "./common";
import { SegmentsTab } from "./segments";
import { batches, readSubscriberFile, type ParsedFile } from "./csv";
import { AddToWorkflowButton } from "./workflows/add-people";
import { SubscriberTagsEditor, TagChips } from "./workflows/tags";

type ListField = "name" | "fromLocalPart" | "postalAddress" | "redirectUrl" | "organizationId";

/** The fields of a list, for creating one and for its settings tab. */
function ListFields({
  value,
  onChange,
  organizationId,
  errors,
}: {
  value: CampaignListInput;
  onChange: (value: CampaignListInput) => void;
  organizationId: string;
  errors: Partial<Record<string, string>>;
}) {
  const { domains } = useCampaignOptions(organizationId);
  const set = (patch: CampaignListInput) => onChange({ ...value, ...patch });
  return (
    <>
      <TextField label="Name" value={value.name ?? ""} onChange={(name) => set({ name })} error={errors.name} hint="Subscribers see this name on the sign-up and unsubscribe pages." />
      <TextField label="Description" optional value={value.description ?? ""} onChange={(description) => set({ description })} error={errors.description} />
      <SelectField
        label="Sending domain for confirmation messages"
        value={value.sendingDomainId ?? ""}
        onChange={(sendingDomainId) => set({ sendingDomainId: sendingDomainId || null })}
        placeholder="Choose a sending domain"
        options={(domains.data?.items ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.status === "verified" ? "" : " (DNS not ready)"}` }))}
        error={errors.sendingDomainId}
        hint="People who sign up on the form get a message from this domain asking them to confirm."
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField label="Sender name" optional value={value.fromName ?? ""} onChange={(fromName) => set({ fromName })} error={errors.fromName} placeholder="Example News" />
        <TextField
          label="Sender address"
          value={value.fromLocalPart ?? ""}
          onChange={(fromLocalPart) => set({ fromLocalPart })}
          suffix="@ sending domain"
          autoCapitalize="none"
          spellCheck={false}
          error={errors.fromLocalPart}
        />
      </div>
      <TextAreaField
        label="Postal address"
        rows={2}
        value={value.postalAddress ?? ""}
        onChange={(postalAddress) => set({ postalAddress })}
        error={errors.postalAddress}
        hint="Printed at the bottom of every message. Anti-spam laws in many countries require it; campaigns cannot be sent without it."
      />
      <TextField
        label="Page after signing up"
        optional
        value={value.redirectUrl ?? ""}
        onChange={(redirectUrl) => set({ redirectUrl })}
        error={errors.redirectUrl}
        placeholder="https://example.com/thanks"
        hint="Leave empty to show a simple page that tells people to check their inbox."
      />
    </>
  );
}

function checkList(value: CampaignListInput): Partial<Record<ListField, string>> {
  return collect<ListField>({
    name: value.name?.trim() ? null : "Give the list a name.",
    fromLocalPart: checkLocalPart(value.fromLocalPart ?? ""),
    postalAddress: (value.postalAddress ?? "").length > 300 ? "Keep the address under 300 characters." : null,
    redirectUrl: value.redirectUrl && !/^https:\/\/\S+$/.test(value.redirectUrl) ? "Enter an address starting with https://, or leave this empty." : null,
    organizationId: null,
  }).errors;
}

export function ListsPanel() {
  const { organizationId } = useScope();
  const router = useRouter();
  const toast = useToast();
  const controls = useListControls();
  const org = useOrgChoice();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CampaignListInput>({ name: "", fromLocalPart: "news" });
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const create = useAction(api.campaigns.lists.create);
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, organizationId: organizationId || undefined };
  const list = useQuery(`campaign-lists:${JSON.stringify(params)}`, () => api.campaigns.lists.list(params));

  const columns: Column<CampaignList>[] = [
    {
      id: "name",
      header: "List",
      cell: (l) => (
        <div className="min-w-0">
          <LinkButton href={`/campaigns/lists/${l.id}`} variant="ghost" size="sm" className="-ml-3.5 max-w-[60vw] truncate">
            {l.name}
          </LinkButton>
          {l.description ? <p className="max-w-sm truncate text-[0.8125rem] text-muted">{l.description}</p> : null}
        </div>
      ),
    },
    { id: "subscribed", header: "Subscribed", cell: (l) => formatCount(l.counts.subscribed) },
    { id: "pending", header: "Waiting to confirm", hideBelow: "md", cell: (l) => formatCount(l.counts.pending) },
    { id: "left", header: "Unsubscribed", hideBelow: "md", cell: (l) => formatCount(l.counts.unsubscribed) },
    { id: "domain", header: "Sending domain", hideBelow: "lg", cell: (l) => l.sendingDomain ?? <span className="text-muted">None yet</span> },
  ];

  const open = () => {
    setDraft({ name: "", fromLocalPart: "news" });
    setErrors({});
    create.reset();
    setCreating(true);
  };

  return (
    <>
      <PageHeader
        icon={ListChecks}
        tone="mint"
        title="Lists"
        description="People who asked to hear from you, with how and when each of them agreed."
        actions={
          <Button icon={Plus} onClick={open}>
            New list
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(l) => l.id}
        caption="Lists"
        searchLabel="Search lists"
        empty={
          <EmptyState icon={ListChecks} tone="mint" title="No lists yet" action={<Button icon={Plus} onClick={open}>Create a list</Button>}>
            A list holds the people a campaign goes to. Add them one by one, import a file of people who agreed to hear from you, or put a
            sign-up form on your website.
          </EmptyState>
        }
      />
      <FormDialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New list"
        submitLabel="Create list"
        busy={create.busy}
        size="lg"
        onSubmit={async () => {
          const found = { ...checkList(draft), ...(org.missing ? { organizationId: "Choose the organisation." } : {}) };
          setErrors(found);
          if (Object.values(found).some(Boolean)) return;
          const result = await create.run({ ...draft, organizationId: org.organizationId, sendingDomainId: draft.sendingDomainId || undefined });
          if (result.ok) {
            setCreating(false);
            toast(`${result.value.name} was created.`);
            router.push(`/campaigns/lists/${result.value.id}`);
          }
        }}
      >
        {org.picker}
        <ListFields value={draft} onChange={setDraft} organizationId={org.organizationId} errors={{ ...create.error?.fields, ...errors }} />
        <FormError error={create.error} known={["name", "description", "sendingDomainId", "fromName", "fromLocalPart", "postalAddress", "redirectUrl"]} />
      </FormDialog>
    </>
  );
}

// --- one list ---------------------------------------------------------------

function AddSubscriberDialog({ list, open, onClose, onAdded }: { list: CampaignList; open: boolean; onClose: () => void; onAdded: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const add = useAction(api.campaigns.lists.addSubscriber);
  const toast = useToast();
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Add a subscriber"
      submitLabel="Add subscriber"
      busy={add.busy}
      onSubmit={async () => {
        const checked = collect({
          email: checkEmail(email),
          consentNote: note.trim().length >= 3 ? null : "Say how this person agreed, for example \"Asked at the shop on 3 May\".",
          consentConfirmed: agreed ? null : "Confirm that this person agreed to receive your mail.",
        });
        setErrors(checked.errors);
        if (!checked.ok) return;
        const result = await add.run(list.id, { email: email.trim(), name: name.trim() || undefined, consentNote: note.trim(), consentConfirmed: true });
        if (result.ok) {
          toast(`${result.value.email} was added.`);
          setEmail("");
          setName("");
          setNote("");
          setAgreed(false);
          onAdded();
        }
      }}
    >
      <TextField label="Email address" type="email" value={email} onChange={setEmail} autoCapitalize="none" spellCheck={false} error={errors.email ?? add.error?.fields.email} />
      <TextField label="Name" optional value={name} onChange={setName} error={add.error?.fields.name} />
      <TextField
        label="How did they agree?"
        value={note}
        onChange={setNote}
        error={errors.consentNote ?? add.error?.fields.consentNote}
        hint="Kept with the subscriber, with your name and the time, as a record of consent."
      />
      <Switch label="This person asked to receive this mail" checked={agreed} onChange={setAgreed} />
      {errors.consentConfirmed ? <p className="text-sm text-danger">{errors.consentConfirmed}</p> : null}
      <FormError error={add.error} known={["email", "name", "consentNote", "consentConfirmed"]} />
    </FormDialog>
  );
}

function SubscriberDetails({ subscriber, onClose }: { subscriber: Subscriber | null; onClose: () => void }) {
  return (
    <Dialog
      open={subscriber !== null}
      onClose={onClose}
      title={subscriber?.email ?? ""}
      footer={
        subscriber ? (
          <LinkButton href={`/campaigns/subscribers/${subscriber.id}`} variant="outline">
            Full profile and activity
          </LinkButton>
        ) : undefined
      }
    >
      {subscriber ? (
        <DefinitionList
          items={[
            { term: "Status", value: <SubscriberStatusBadge status={subscriber.status} /> },
            { term: "Name", value: subscriber.name || "—" },
            { term: "Joined by", value: { form: "Sign-up form", import: "Import", manual: "Added by an administrator", api: "Added through the API", workflow: "Added by a workflow" }[subscriber.consent.source] ?? subscriber.consent.source },
            { term: "Tags", value: <SubscriberTagsEditor key={subscriber.id} subscriber={subscriber} /> },
            { term: "Consent recorded", value: `${formatDateTime(subscriber.consent.at)} by ${subscriber.consent.by}${subscriber.consent.ip ? ` from ${subscriber.consent.ip}` : ""}` },
            { term: "How they agreed", value: subscriber.consent.note || "—" },
            { term: "Confirmed by email", value: subscriber.consent.confirmedAt ? formatDateTime(subscriber.consent.confirmedAt) : "—" },
            { term: "Address check", value: <span className="inline-flex items-center gap-2"><VerdictBadge verdict={subscriber.verification} /> {subscriber.verificationDetail}</span> },
            { term: "Delivery failures in a row", value: String(subscriber.softBounces) },
            ...Object.entries(subscriber.fields).map(([key, value]) => ({ term: key, value: String(value) })),
          ]}
        />
      ) : null}
    </Dialog>
  );
}

function SubscribersTab({ list, onChanged }: { list: CampaignList; onChanged: () => void }) {
  const toast = useToast();
  const controls = useListControls();
  const [status, setStatus] = useState("");
  const [verification, setVerification] = useState("");
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<Subscriber | null>(null);
  const [leaving, setLeaving] = useState<Subscriber | null>(null);
  const [deleting, setDeleting] = useState<Subscriber | null>(null);
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    status: (status || undefined) as SubscriberStatus | undefined,
    verification: (verification || undefined) as "good" | "risky" | "bad" | "unchecked" | undefined,
  };
  const subs = useQuery(`subscribers:${list.id}:${JSON.stringify(params)}`, () => api.campaigns.lists.subscribers(list.id, params));
  const reload = () => {
    subs.reload();
    onChanged();
  };

  const columns: Column<Subscriber>[] = [
    {
      id: "email",
      header: "Subscriber",
      cell: (s) => (
        <button type="button" className="min-w-0 text-left" onClick={() => setViewing(s)}>
          <span className="block max-w-[60vw] truncate font-semibold hover:underline sm:max-w-xs">{s.email}</span>
          {s.name ? <span className="block max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{s.name}</span> : null}
          <TagChips tags={s.tags} />
        </button>
      ),
    },
    { id: "status", header: "Status", cell: (s) => <SubscriberStatusBadge status={s.status} /> },
    { id: "check", header: "Address check", hideBelow: "md", cell: (s) => <VerdictBadge verdict={s.verification} /> },
    { id: "joined", header: "Joined", hideBelow: "lg", cell: (s) => formatDate(s.consent.at) },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (s) => (
        <div className="flex justify-end">
          {s.status === "subscribed" ? <AddToWorkflowButton listId={list.id} target={{ subscriberIds: [s.id] }} who={s.email} /> : null}
          {s.status === "subscribed" || s.status === "pending" ? (
            <IconButton icon={UserMinus} label={`Unsubscribe ${s.email}`} onClick={() => setLeaving(s)} />
          ) : null}
          <IconButton icon={Trash2} tone="danger" label={`Delete ${s.email}`} onClick={() => setDeleting(s)} />
        </div>
      ),
    },
  ];

  return (
    <>
      <ListCard
        query={subs}
        controls={controls}
        columns={columns}
        rowKey={(s) => s.id}
        caption={`Subscribers of ${list.name}`}
        searchLabel="Search subscribers"
        filtered={Boolean(status || verification)}
        filters={
          <>
            <FilterSelect
              label="Status"
              value={status}
              onChange={(v) => {
                setStatus(v);
                controls.setPage(1);
              }}
              options={[{ value: "", label: "Any status" }, ...Object.entries(SUBSCRIBER_STATUS).map(([value, info]) => ({ value, label: info.label }))]}
            />
            <FilterSelect
              label="Address check"
              value={verification}
              onChange={(v) => {
                setVerification(v);
                controls.setPage(1);
              }}
              options={[
                { value: "", label: "Any check result" },
                { value: "good", label: "Good" },
                { value: "risky", label: "Risky" },
                { value: "bad", label: "Bad" },
                { value: "unchecked", label: "Not checked" },
              ]}
            />
            <Button icon={UserPlus} className="ml-auto" onClick={() => setAdding(true)}>
              Add subscriber
            </Button>
          </>
        }
        empty={
          <EmptyState icon={UserPlus} tone="mint" title="Nobody on this list yet" action={<Button icon={UserPlus} onClick={() => setAdding(true)}>Add a subscriber</Button>}>
            Add people who agreed to hear from you, import a file, or put the sign-up form on your website.
          </EmptyState>
        }
      />
      <AddSubscriberDialog
        list={list}
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          reload();
        }}
      />
      <SubscriberDetails subscriber={viewing} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={leaving !== null}
        onClose={() => setLeaving(null)}
        title="Unsubscribe this person?"
        confirmLabel="Unsubscribe"
        onConfirm={async () => {
          if (!leaving) return;
          await api.campaigns.subscribers.update(leaving.id, { status: "unsubscribed" });
          toast(`${leaving.email} was unsubscribed.`);
          reload();
        }}
      >
        <strong>{leaving?.email}</strong> stops receiving campaigns and goes on the suppression list, so no list or import can add them back.
        Only they can undo this, by signing up again and confirming.
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this subscriber?"
        confirmLabel="Delete subscriber"
        onConfirm={async () => {
          if (!deleting) return;
          await api.campaigns.subscribers.remove(deleting.id);
          toast(`${deleting.email} was deleted.`);
          reload();
        }}
      >
        <strong>{deleting?.email}</strong> and their consent record are removed from this list. If they unsubscribed, bounced or reported spam,
        the address stays on the suppression list.
      </ConfirmDialog>
    </>
  );
}

const OUTCOME_LIMIT = 200;

function ImportTab({ list, onDone }: { list: CampaignList; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<{ name: string; parsed: ParsedFile } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [statement, setStatement] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [progress, setProgress] = useState<{ done: number; added: number; skipped: number } | null>(null);
  const [skippedRows, setSkippedRows] = useState<ImportRowResult[]>([]);
  const previewAction = useAction(async (rows: ParsedFile["rows"]) => {
    const parts = batches(rows);
    const results: ImportRowResult[] = [];
    let add = 0;
    let skip = 0;
    for (const [index, part] of parts.entries()) {
      const answer = await api.campaigns.lists.previewImport(list.id, part);
      results.push(...answer.rows.map((r) => ({ ...r, row: r.row + index * 1000 })));
      add += answer.add;
      skip += answer.skip;
    }
    return { rows: results, add, skip };
  });
  const importAction = useAction(async () => {
    if (!file) return null;
    const started = await api.campaigns.lists.startImport(list.id, { fileName: file.name, consentStatement: statement.trim(), consentConfirmed: true });
    let added = 0;
    let skipped = 0;
    const skippedList: ImportRowResult[] = [];
    const parts = batches(file.parsed.rows);
    for (const [index, part] of parts.entries()) {
      const answer = await api.campaigns.importRows(started.id, part);
      added += answer.added;
      skipped += answer.skipped;
      skippedList.push(...answer.rows.filter((r) => r.outcome === "skip").map((r) => ({ ...r, row: r.row + index * 1000 })));
      setProgress({ done: Math.min(file.parsed.rows.length, (index + 1) * 1000), added, skipped });
    }
    setSkippedRows(skippedList);
    return { added, skipped };
  });

  const reset = () => {
    setFile(null);
    setPreview(null);
    setStatement("");
    setAgreed(false);
    setProgress(null);
    setErrors({});
  };

  if (progress && !importAction.busy && importAction.error === undefined) {
    return (
      <Card className="flex flex-col gap-4 p-5">
        <Notice tone="pass" icon={CircleCheck} title={`${plural(progress.added, "person", "people")} added to ${list.name}`}>
          {progress.skipped > 0 ? `${plural(progress.skipped, "row")} skipped; the reasons are listed below.` : "Nothing was skipped."}
        </Notice>
        <OutcomeTable rows={skippedRows} />
        <div>
          <Button variant="outline" onClick={reset}>
            Import another file
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader
        title="Import a file"
        description="A CSV file from a spreadsheet or another service. The first line must name the columns, with one called email. A name column, a tags column (tags separated by commas) and any other columns (they become merge fields) are optional."
      />
      <div className="flex flex-col gap-5 p-5">
        <label className="flex w-fit cursor-pointer items-center gap-2 rounded-full border border-line-strong bg-surface px-4 py-2.5 text-sm font-semibold hover:border-ink">
          <FileUp className="size-4" aria-hidden />
          {file ? `Choose another file (now: ${file.name})` : "Choose a CSV file"}
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            className="sr-only"
            onChange={async (event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (!chosen) return;
              if (chosen.size > 20 * 1024 * 1024) {
                setErrors({ file: "This file is larger than 20 MB. Split it into smaller files." });
                return;
              }
              const parsed = readSubscriberFile(await chosen.text());
              setErrors(parsed.problem ? { file: parsed.problem } : {});
              setPreview(null);
              setFile(parsed.problem ? null : { name: chosen.name, parsed });
              if (!parsed.problem) {
                const result = await previewAction.run(parsed.rows);
                if (result.ok) setPreview(result.value);
              }
            }}
          />
        </label>
        {errors.file ? <Notice tone="danger" title={errors.file} /> : null}
        <FormError error={previewAction.error} />
        {previewAction.busy ? <p className="text-sm text-muted">Checking every row…</p> : null}
        {file && preview ? (
          <>
            <Notice tone={preview.add > 0 ? "brand" : "warn"} icon={Info} title={`${plural(preview.add, "person", "people")} can be added, ${plural(preview.skip, "row")} will be skipped`}>
              Email column: “{file.parsed.headers[file.parsed.emailColumn]}”.
              {file.parsed.nameColumn >= 0 ? ` Name column: “${file.parsed.headers[file.parsed.nameColumn]}”.` : ""}
              {file.parsed.tagsColumn >= 0 ? ` Tags column: “${file.parsed.headers[file.parsed.tagsColumn]}”.` : ""}
              {file.parsed.fieldColumns.length ? ` Merge fields: ${file.parsed.fieldColumns.map((c) => `{{ ${c.field} }}`).join(", ")}.` : ""}
              {file.parsed.timeZoneColumn >= 0
                ? ` Time zone column: “${file.parsed.headers[file.parsed.timeZoneColumn]}” (values such as Europe/Berlin; others are left out).`
                : ""}
              {file.parsed.truncated ? " Only the first 50,000 rows are used; import the rest from a second file." : ""}
              {" "}Addresses on the suppression list (unsubscribed, bounced or reported spam) are never added back.
            </Notice>
            <OutcomeTable rows={preview.rows.filter((r) => r.outcome === "skip")} />
            {preview.add > 0 ? (
              <form
                noValidate
                className="flex max-w-xl flex-col gap-4"
                onSubmit={async (event) => {
                  event.preventDefault();
                  const checked = collect({
                    statement: statement.trim().length >= 10 ? null : "Say how the people in this file agreed, in a sentence (at least 10 characters).",
                    agreed: agreed ? null : "Confirm that everyone in the file agreed to receive your mail.",
                  });
                  setErrors(checked.errors);
                  if (!checked.ok) return;
                  const result = await importAction.run();
                  if (result.ok && result.value) {
                    toast(`${plural(result.value.added, "person", "people")} added.`);
                    onDone();
                  }
                }}
              >
                <TextAreaField
                  label="How did these people agree to hear from you?"
                  rows={2}
                  value={statement}
                  onChange={setStatement}
                  error={errors.statement}
                  placeholder="Customers who ticked the newsletter box at checkout"
                  hint="Kept with every subscriber in this file, with your name and the time."
                />
                <Switch label="Everyone in this file asked to receive this mail" description="Bought, rented or scraped lists get servers blocked and are against the law in many countries." checked={agreed} onChange={setAgreed} />
                {errors.agreed ? <p className="text-sm text-danger">{errors.agreed}</p> : null}
                <FormError error={importAction.error} />
                {progress && importAction.busy ? (
                  <p className="text-sm text-muted">
                    Imported {formatCount(progress.done)} of {formatCount(file.parsed.rows.length)} rows…
                  </p>
                ) : null}
                <div>
                  <Button type="submit" busy={importAction.busy}>
                    Import {plural(preview.add, "person", "people")}
                  </Button>
                </div>
              </form>
            ) : null}
          </>
        ) : null}
      </div>
    </Card>
  );
}

function OutcomeTable({ rows }: { rows: ImportRowResult[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Rows that will be skipped</caption>
        <thead>
          <tr className="border-b border-line">
            {["Row", "Address", "Why it is skipped"].map((h) => (
              <th key={h} scope="col" className="label px-4 py-2.5 text-[0.6875rem] text-muted">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.slice(0, OUTCOME_LIMIT).map((r) => (
            <tr key={r.row}>
              {/* +1 for the header line, so the number matches the spreadsheet. */}
              <td className="px-4 py-2 tabular-nums text-muted">{r.row + 1}</td>
              <td className="max-w-[40vw] truncate px-4 py-2">{r.email || "(empty)"}</td>
              <td className="px-4 py-2">{r.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > OUTCOME_LIMIT ? <p className="px-4 py-2.5 text-sm text-muted">…and {formatCount(rows.length - OUTCOME_LIMIT)} more.</p> : null}
    </div>
  );
}

function FormTab({ list }: { list: CampaignList }) {
  const form = useQuery(`list-form:${list.id}`, () => api.campaigns.lists.form(list.id));
  return (
    <Card>
      <CardHeader
        title="Sign-up form"
        description="Paste this into your website. It needs no script. Every sign-up gets an email asking to confirm, and nobody is added until they click it, so nobody can sign up someone else."
      />
      <div className="flex flex-col gap-4 p-5">
        <QueryView query={form} compact>
          {(data) => (
            <>
              {!data.ready ? (
                <Notice tone="warn" icon={Info} title="The form is not accepting sign-ups yet">
                  Choose a sending domain whose DNS records are correct in the list&apos;s settings. The confirmation messages are sent from it.
                </Notice>
              ) : null}
              <pre className="max-h-80 overflow-auto rounded-xl border border-line bg-blush/50 p-4 font-mono text-[0.8125rem] leading-relaxed">{data.html}</pre>
              <div className="flex flex-wrap gap-2">
                <CopyButton value={data.html} label="Copy the form's HTML" />
              </div>
              <p className="text-sm text-muted">
                Sign-ups are limited per visitor and per list to keep automated sign-ups out. The hidden “website” field catches simple bots; keep
                it in the form.
              </p>
            </>
          )}
        </QueryView>
      </div>
    </Card>
  );
}

function CheckingTab({ list }: { list: CampaignList }) {
  const toast = useToast();
  const runs = useQuery(`list-verify:${list.id}`, () => api.campaigns.lists.verifications(list.id));
  const start = useAction(api.campaigns.lists.verify);
  const running = runs.data?.items.some((r) => r.status === "queued" || r.status === "running") ?? false;
  return (
    <Card>
      <CardHeader
        title="Check addresses"
        description="Checks every subscribed address with the verification service connected under Address checking, using your own account there. Each address costs one of your credits with that service."
        actions={
          <Button
            icon={BadgeCheck}
            busy={start.busy}
            disabled={running}
            onClick={async () => {
              const result = await start.run(list.id);
              if (result.ok) {
                toast("The check has started. It runs in the background.");
                runs.reload();
              }
            }}
          >
            Check this list
          </Button>
        }
      />
      <div className="flex flex-col gap-4 p-5">
        <FormError error={start.error} />
        <QueryView query={runs} compact>
          {(data) =>
            data.items.length === 0 ? (
              <p className="text-sm text-muted">This list has not been checked yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {data.items.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <span>
                      {formatDateTime(r.createdAt)} with {r.provider === "zerobounce" ? "ZeroBounce" : r.provider === "neverbounce" ? "NeverBounce" : r.provider}
                    </span>
                    <span className="text-muted">
                      {r.status === "done"
                        ? `${formatCount(r.checked)} checked: ${formatCount(r.good)} good, ${formatCount(r.risky)} risky, ${formatCount(r.bad)} bad`
                        : r.status === "failed"
                          ? `Stopped: ${r.error}`
                          : `${formatCount(r.checked)} of ${formatCount(r.total)} checked${r.error ? ` (${r.error})` : ""}`}
                    </span>
                  </li>
                ))}
              </ul>
            )
          }
        </QueryView>
        <p className="text-sm text-muted">Addresses checked as bad are always left out of campaigns. A campaign can also leave out risky ones.</p>
        {running ? (
          <div>
            <Button variant="outline" size="sm" onClick={runs.reload}>
              Refresh progress
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function SettingsTab({ list, onSaved }: { list: CampaignList; onSaved: (l: CampaignList) => void }) {
  const toast = useToast();
  const router = useRouter();
  const [value, setValue] = useState<CampaignListInput>({
    name: list.name,
    description: list.description,
    sendingDomainId: list.sendingDomainId,
    fromName: list.fromName,
    fromLocalPart: list.fromLocalPart,
    postalAddress: list.postalAddress,
    redirectUrl: list.redirectUrl,
  });
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const save = useAction(api.campaigns.lists.update);
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <Card>
        <form
          noValidate
          className="flex max-w-2xl flex-col gap-5 p-5"
          onSubmit={async (event) => {
            event.preventDefault();
            const found = checkList(value);
            setErrors(found);
            if (Object.values(found).some(Boolean)) return;
            const result = await save.run(list.id, value);
            if (result.ok) {
              toast("The list was saved.");
              onSaved(result.value);
            }
          }}
        >
          <ListFields value={value} onChange={setValue} organizationId={list.organizationId} errors={{ ...save.error?.fields, ...errors }} />
          <FormError error={save.error} known={["name", "description", "sendingDomainId", "fromName", "fromLocalPart", "postalAddress", "redirectUrl"]} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={save.busy}>
              Save list
            </Button>
            <Button variant="danger-outline" icon={Trash2} onClick={() => setDeleting(true)}>
              Delete list
            </Button>
          </div>
        </form>
      </Card>
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete ${list.name}?`}
        confirmLabel="Delete list"
        typeToConfirm={list.name}
        onConfirm={async () => {
          await api.campaigns.lists.remove(list.id);
          toast(`${list.name} was deleted.`);
          router.push("/campaigns/lists");
        }}
      >
        Every subscriber on it and their consent records are deleted. The suppression list is kept. A list that campaigns were sent to
        cannot be deleted while those campaigns exist.
      </ConfirmDialog>
    </>
  );
}

type ListTab = "subscribers" | "segments" | "import" | "form" | "checking" | "settings";
const LIST_TABS: ListTab[] = ["subscribers", "segments", "import", "form", "checking", "settings"];
const LIST_TAB_LABEL: Record<ListTab, string> = {
  subscribers: "Subscribers",
  segments: "Segments",
  import: "Import",
  form: "Sign-up form",
  checking: "Address checks",
  settings: "Settings",
};

export function ListDetail({ id }: { id: string }) {
  const query = useQuery(`campaign-list:${id}`, () => api.campaigns.lists.get(id));
  const [tab, setTab] = useState<ListTab>("subscribers");
  const back = { href: "/campaigns/lists", label: "Lists" };
  return (
    <DetailView query={query} title="List" icon={ListChecks} back={back}>
      {(list) => (
        <>
          <PageHeader
            icon={ListChecks}
            tone="mint"
            title={list.name}
            back={back}
            description={`${plural(list.counts.subscribed, "subscriber")}${list.counts.pending ? `, ${formatCount(list.counts.pending)} waiting to confirm` : ""}. ${
              list.sendingDomain ? `Confirmation messages come from ${list.fromLocalPart}@${list.sendingDomain}.` : "No sending domain chosen yet."
            }`}
          />
          <Tabs tabs={LIST_TABS} labels={LIST_TAB_LABEL} current={tab} onChange={setTab} label="List sections" />
          {tab === "subscribers" ? <SubscribersTab list={list} onChanged={query.reload} /> : null}
          {tab === "segments" ? <SegmentsTab list={list} /> : null}
          {tab === "import" ? (
            <ImportTab
              list={list}
              onDone={() => {
                query.reload();
              }}
            />
          ) : null}
          {tab === "form" ? <FormTab list={list} /> : null}
          {tab === "checking" ? <CheckingTab list={list} /> : null}
          {tab === "settings" ? <SettingsTab list={list} onSaved={() => query.reload()} /> : null}
        </>
      )}
    </DetailView>
  );
}
