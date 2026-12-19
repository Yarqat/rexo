"use client";

import { useRouter } from "next/navigation";
import { Cake, Check, FilePlus2, GitBranch, Hand, Mail, MousePointerClick, Plus, RotateCcw, Tag, Workflow, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { WorkflowStatus, WorkflowSummary, WorkflowTemplate, WorkflowTemplateKey } from "@/lib/api/workflows-types";
import { formatCount, plural } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { checkLocalPart, collect } from "@/lib/validate";
import { TRIGGER_LABEL } from "@/lib/workflows";
import { Dialog } from "../../dialog";
import { useScope } from "../../shell";
import { EmptyState, QueryView } from "../../states";
import { FilterSelect, ListCard, type Column } from "../../table";
import { useToast } from "../../toast";
import { Badge, Button, FormError, IconTile, LinkButton, PageHeader, SelectField, TextField, cx, type Tone } from "../../ui";
import { useCampaignOptions, useOrgChoice } from "../common";

export const WORKFLOWS_HREF = "/campaigns/workflows";

const STATUS: Record<WorkflowStatus, { label: string; tone: Tone }> = {
  draft: { label: "Off", tone: "neutral" },
  active: { label: "On", tone: "pass" },
  paused: { label: "Paused", tone: "warn" },
};

export function WorkflowStatusBadge({ status }: { status: WorkflowStatus }) {
  const info = STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  return <Badge tone={info.tone}>{info.label}</Badge>;
}

const STATUS_FILTER = [
  { value: "", label: "Any status" },
  { value: "active", label: "On" },
  { value: "paused", label: "Paused" },
  { value: "draft", label: "Off" },
];

export function WorkflowsPanel() {
  const { organizationId } = useScope();
  const controls = useListControls();
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    organizationId: organizationId || undefined,
    status: (status || undefined) as WorkflowStatus | undefined,
  };
  const list = useQuery(`workflows:${JSON.stringify(params)}`, () => api.workflows.list(params));

  const columns: Column<WorkflowSummary>[] = [
    {
      id: "name",
      header: "Workflow",
      cell: (w) => (
        <div className="min-w-0">
          <LinkButton href={`${WORKFLOWS_HREF}/${w.id}`} variant="ghost" size="sm" className="-ml-3.5 max-w-[60vw] truncate">
            {w.name}
          </LinkButton>
          <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-sm">
            {w.triggerLabel || TRIGGER_LABEL[w.trigger.type]} · {plural(w.stepCount, "step")}
            {w.emailCount ? `, ${plural(w.emailCount, "email")}` : ""}
          </p>
        </div>
      ),
    },
    { id: "status", header: "Status", cell: (w) => <WorkflowStatusBadge status={w.status} /> },
    { id: "list", header: "List", hideBelow: "lg", cell: (w) => <span className="block max-w-48 truncate">{w.listName}</span> },
    { id: "active", header: "In it now", hideBelow: "sm", cell: (w) => formatCount(w.people.active) },
    { id: "finished", header: "Finished", hideBelow: "md", cell: (w) => formatCount(w.people.finished) },
    { id: "stopped", header: "Left early", hideBelow: "lg", cell: (w) => formatCount(w.people.stopped) },
  ];

  return (
    <>
      <PageHeader
        icon={Workflow}
        tone="brand"
        title="Workflows"
        description="Emails and actions that run by themselves when something happens: someone joins a list, gets a tag, clicks a link, has a birthday, or your app posts an event."
        actions={
          <Button icon={Plus} onClick={() => setCreating(true)}>
            New workflow
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(w) => w.id}
        caption="Workflows"
        searchLabel="Search workflows"
        filtered={Boolean(status)}
        filters={
          <FilterSelect
            label="Status"
            value={status}
            onChange={(v) => {
              setStatus(v);
              controls.setPage(1);
            }}
            options={STATUS_FILTER}
          />
        }
        empty={
          <EmptyState icon={Workflow} title="No workflows yet" action={<Button icon={Plus} onClick={() => setCreating(true)}>Create a workflow</Button>}>
            Start from a template such as a welcome series or a birthday message, or build your own with waits, branches and actions.
          </EmptyState>
        }
      />
      {creating ? <NewWorkflowDialog onClose={() => setCreating(false)} /> : null}
    </>
  );
}

const TEMPLATE_ICON: Record<WorkflowTemplateKey, LucideIcon> = {
  blank: FilePlus2,
  welcome: Mail,
  reengage: RotateCcw,
  birthday: Cake,
  onboarding: MousePointerClick,
  tag_followup: Tag,
};

const TEMPLATE_TONE: Record<WorkflowTemplateKey, Tone> = {
  blank: "neutral",
  welcome: "brand",
  reengage: "violet",
  birthday: "pink",
  onboarding: "mint",
  tag_followup: "sky",
};

const TRIGGER_ICON: Partial<Record<string, LucideIcon>> = { manual: Hand, event: Zap, tag_added: Tag, list_join: Plus, date: Cake };

function TemplateCard({ template, chosen, onChoose }: { template: WorkflowTemplate; chosen: boolean; onChoose: () => void }) {
  const Icon = TEMPLATE_ICON[template.key] ?? GitBranch;
  const TriggerIcon = TRIGGER_ICON[template.trigger.type] ?? Zap;
  const emails = template.steps.filter((s) => s.type === "email").length;
  const branches = template.steps.filter((s) => s.type === "branch" || s.type === "split" || (s.type === "wait" && (s.config as { kind?: string }).kind === "activity")).length;
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onChoose}
      className={cx(
        "relative flex min-h-36 flex-col items-start gap-2 rounded-2xl border p-4 text-left transition-colors",
        chosen ? "border-brand bg-brand-tint/40 ring-2 ring-brand/30" : "border-line-strong hover:border-ink/50",
      )}
    >
      {chosen ? (
        <span className="absolute right-3 top-3 grid size-6 place-items-center rounded-full bg-brand text-white" aria-hidden>
          <Check className="size-4" />
        </span>
      ) : null}
      <IconTile icon={Icon} tone={TEMPLATE_TONE[template.key]} className="size-9" />
      <span className="text-sm font-semibold">{template.name}</span>
      <span className="prose-body text-[0.8125rem] text-muted">{template.description}</span>
      {template.key !== "blank" ? (
        <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1">
            <TriggerIcon className="size-3.5" aria-hidden />
            {TRIGGER_LABEL[template.trigger.type]}
          </span>
          <span>{plural(template.steps.length, "step")}</span>
          {emails ? <span>{plural(emails, "email")}</span> : null}
          {branches ? <span>{plural(branches, "branch", "branches")}</span> : null}
        </span>
      ) : null}
    </button>
  );
}

type NewField = "name" | "listId" | "fromLocalPart" | "organizationId";

function NewWorkflowDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const org = useOrgChoice();
  const templates = useQuery("workflow-templates", () => api.workflows.templates());
  const { lists, domains } = useCampaignOptions(org.organizationId);
  const [template, setTemplate] = useState<WorkflowTemplateKey>("welcome");
  const [name, setName] = useState("");
  const [listId, setListId] = useState("");
  const [sendingDomainId, setSendingDomainId] = useState("");
  const [fromName, setFromName] = useState("");
  const [fromLocalPart, setFromLocalPart] = useState("hello");
  const [errors, setErrors] = useState<Partial<Record<NewField, string>>>({});
  const create = useAction(api.workflows.create);
  const domain = domains.data?.items.find((d) => d.id === sendingDomainId);
  const chosenTemplate = templates.data?.find((t) => t.key === template);

  const submit = async () => {
    const found = collect<NewField>({
      name: name.trim() ? null : "Give the workflow a name.",
      listId: listId ? null : "Choose the list it is for.",
      fromLocalPart: sendingDomainId ? checkLocalPart(fromLocalPart) : null,
      organizationId: org.missing ? "Choose the organisation." : null,
    }).errors;
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    const result = await create.run({
      organizationId: org.organizationId || undefined,
      name: name.trim(),
      listId,
      template,
      ...(sendingDomainId ? { sendingDomainId, fromLocalPart, fromName: fromName.trim() } : {}),
    });
    if (result.ok) {
      toast("The workflow was created. It stays off until you turn it on.");
      router.push(`${WORKFLOWS_HREF}/${result.value.id}`);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="New workflow"
      description="Pick a starting point. You can change every step afterwards."
      size="lg"
      busy={create.busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.busy}>
            Cancel
          </Button>
          <Button busy={create.busy} onClick={submit}>
            Create workflow
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <QueryView query={templates} compact>
          {(items) => (
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">Start from</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {items.map((t) => (
                  <TemplateCard
                    key={t.key}
                    template={t}
                    chosen={template === t.key}
                    onChoose={() => {
                      setTemplate(t.key);
                      if (!name.trim() || items.some((x) => x.name === name)) setName(t.key === "blank" ? "" : t.name);
                    }}
                  />
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">
                There is no reminder for people who started signing up but did not confirm: they have not agreed to get mail yet, so the
                confirmation message is the only one they get.
              </p>
            </fieldset>
          )}
        </QueryView>
        {org.picker}
        <TextField label="Name" value={name} onChange={setName} error={errors.name ?? create.error?.fields.name} hint="For you only, such as Welcome series." />
        <SelectField
          label="List"
          value={listId}
          onChange={(id) => {
            setListId(id);
            const list = lists.data?.items.find((l) => l.id === id);
            if (list?.sendingDomainId && !sendingDomainId) setSendingDomainId(list.sendingDomainId);
            if (list && !fromName) setFromName(list.fromName);
          }}
          placeholder="Choose a list"
          options={(lists.data?.items ?? []).map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.counts.subscribed)})` }))}
          error={errors.listId ?? create.error?.fields.listId}
          hint={
            chosenTemplate?.trigger.type === "list_join"
              ? "People who join this list start the workflow. Its emails carry this list's unsubscribe link and postal address."
              : "Everyone in the workflow is a subscriber of this list. Its emails carry this list's unsubscribe link and postal address."
          }
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField
            label="Sending domain"
            value={sendingDomainId}
            onChange={setSendingDomainId}
            placeholder="Choose a sending domain"
            options={(domains.data?.items ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.status === "verified" ? "" : " (DNS not ready)"}` }))}
            error={create.error?.fields.sendingDomainId}
            hint="Needed for email steps. Shares its daily limit with campaigns."
          />
          <TextField
            label="Sender address"
            value={fromLocalPart}
            onChange={setFromLocalPart}
            suffix={domain ? `@${domain.name}` : "@ sending domain"}
            autoCapitalize="none"
            spellCheck={false}
            error={errors.fromLocalPart ?? create.error?.fields.fromLocalPart}
          />
        </div>
        <TextField label="Sender name" optional value={fromName} onChange={setFromName} error={create.error?.fields.fromName} />
        <FormError error={create.error} known={["name", "listId", "sendingDomainId", "fromLocalPart", "fromName"]} />
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
