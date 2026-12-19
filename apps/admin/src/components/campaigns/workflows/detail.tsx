"use client";

import { useRouter } from "next/navigation";
import { CircleAlert, Copy, Info, Pause, Play, Power, PowerOff, Trash2, Workflow as WorkflowIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { api } from "@/lib/api";
import type { Audience, Workflow } from "@/lib/api/workflows-types";
import { formatCount } from "@/lib/format";
import { useAction, useInterval, useQuery } from "@/lib/hooks";
import { describeTrigger } from "@/lib/workflows";
import { useMe } from "../../auth";
import { ConfirmDialog, FormDialog } from "../../dialog";
import { DetailView } from "../../states";
import { useToast } from "../../toast";
import { Button, FormError, Notice, PageHeader, cx } from "../../ui";
import { Stats, Tabs, useCampaignOptions } from "../common";
import { WorkflowBuilder } from "./builder";
import { WORKFLOWS_HREF, WorkflowStatusBadge } from "./list";
import { ActivityTab, ReportTab } from "./report";
import { SettingsTab, WorkflowOrgSettingsCard } from "./settings";

const BACK = { href: WORKFLOWS_HREF, label: "Workflows" };

type Tab = "builder" | "settings" | "report" | "activity";
const TABS: Tab[] = ["builder", "settings", "report", "activity"];
const TAB_LABEL: Record<Tab, string> = { builder: "Builder", settings: "Settings", report: "Report", activity: "Activity" };

export function WorkflowDetail({ id }: { id: string }) {
  const query = useQuery(`workflow:${id}`, () => api.workflows.get(id));
  const [saved, setSaved] = useState<Workflow | null>(null);
  const [builderKey, setBuilderKey] = useState(0);
  // The newer of what was loaded and what a save returned.
  const newer = saved && query.data && (saved.version > query.data.version || (saved.version === query.data.version && saved.updatedAt > query.data.updatedAt));
  const workflow = newer ? saved : (query.data ?? saved ?? undefined);
  useInterval(query.reload, 15_000, workflow?.status === "active");
  const view = { ...query, data: workflow };
  return (
    <DetailView query={view} title="Workflow" icon={WorkflowIcon} back={BACK}>
      {(w) => (
        <Loaded
          workflow={w}
          builderKey={builderKey}
          onChanged={(next) => {
            setSaved(next);
            query.reload();
          }}
          onReload={() => {
            setSaved(null);
            setBuilderKey((k) => k + 1);
            query.reload();
          }}
        />
      )}
    </DetailView>
  );
}

function Loaded({ workflow, builderKey, onChanged, onReload }: { workflow: Workflow; builderKey: number; onChanged: (w: Workflow) => void; onReload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const me = useMe();
  const [tab, setTab] = useState<Tab>("builder");
  const [turnOn, setTurnOn] = useState(false);
  const [confirm, setConfirm] = useState<"off" | "delete" | null>(null);
  const pause = useAction(api.workflows.pause);
  const resume = useAction(api.workflows.resume);
  const duplicate = useAction(api.workflows.duplicate);
  const { lists } = useCampaignOptions(workflow.organizationId);
  const others = useQuery(`workflow-others:${workflow.organizationId}`, () => api.workflows.list({ organizationId: workflow.organizationId, pageSize: 100 }));
  const orgSettings = useQuery(`workflow-org-settings:${workflow.organizationId}`, () => api.workflows.settings(workflow.organizationId));
  const canManage = me.roles.some((r) => r.role === "owner" || (r.role === "org_admin" && r.organizationId === workflow.organizationId));
  const listOptions = useMemo(() => (lists.data?.items ?? []).map((l) => ({ id: l.id, name: l.name })), [lists.data]);
  const workflowOptions = useMemo(() => (others.data?.items ?? []).map((w) => ({ id: w.id, name: w.name, status: w.status })), [others.data]);

  const from = workflow.fromAddress ? (workflow.fromName ? `${workflow.fromName} <${workflow.fromAddress}>` : workflow.fromAddress) : null;

  return (
    <>
      <PageHeader
        icon={WorkflowIcon}
        title={workflow.name}
        back={BACK}
        badge={<WorkflowStatusBadge status={workflow.status} />}
        description={`${describeTrigger(workflow.trigger, { list: workflow.listName })}. For subscribers of ${workflow.listName}${from ? `, from ${from}` : ""}.`}
        actions={
          <div className="flex flex-wrap gap-2">
            {workflow.status === "draft" ? (
              <Button icon={Power} onClick={() => setTurnOn(true)}>
                Turn on
              </Button>
            ) : null}
            {workflow.status === "active" ? (
              <Button
                variant="outline"
                icon={Pause}
                busy={pause.busy}
                onClick={async () => {
                  const r = await pause.run(workflow.id);
                  if (r.ok) {
                    toast("The workflow is paused. People keep their place.");
                    onChanged(r.value);
                  }
                }}
              >
                Pause
              </Button>
            ) : null}
            {workflow.status === "paused" ? (
              <Button
                icon={Play}
                busy={resume.busy}
                onClick={async () => {
                  const r = await resume.run(workflow.id);
                  if (r.ok) {
                    toast("The workflow is on again.");
                    onChanged(r.value);
                  }
                }}
              >
                Resume
              </Button>
            ) : null}
            <Button
              variant="outline"
              icon={Copy}
              busy={duplicate.busy}
              onClick={async () => {
                const r = await duplicate.run(workflow.id);
                if (r.ok) {
                  toast("A copy was made. It is off until you turn it on.");
                  router.push(`${WORKFLOWS_HREF}/${r.value.id}`);
                }
              }}
            >
              Duplicate
            </Button>
            {workflow.status !== "draft" ? (
              <Button variant="outline" icon={PowerOff} onClick={() => setConfirm("off")}>
                Turn off
              </Button>
            ) : (
              <Button variant="outline" icon={Trash2} onClick={() => setConfirm("delete")}>
                Delete
              </Button>
            )}
          </div>
        }
      />
      <div className="flex flex-col gap-6">
        <FormError error={pause.error ?? resume.error ?? duplicate.error} />
        {workflow.status === "paused" && workflow.pausedReason ? (
          <Notice tone="warn" icon={CircleAlert} title="Paused">
            {workflow.pausedReason}
          </Notice>
        ) : null}
        {workflow.status === "active" && workflow.waitingReason ? (
          <Notice tone="neutral" icon={Info} title="Waiting">
            {workflow.waitingReason}
          </Notice>
        ) : null}
        {workflow.status === "draft" ? (
          <Notice tone="sky" icon={Info} title={workflow.activatedAt ? "This workflow is off" : "Not on yet"}>
            Nothing happens until you turn it on. Build it, preview its emails, then turn it on.
          </Notice>
        ) : null}
        <Stats
          items={[
            { label: "Steps", value: formatCount(workflow.stepCount) },
            { label: "In it now", value: formatCount(workflow.people.active) },
            { label: "Finished", value: formatCount(workflow.people.finished) },
            { label: "Left early", value: formatCount(workflow.people.stopped) },
          ]}
        />
        <div>
          <Tabs tabs={TABS} labels={TAB_LABEL} current={tab} onChange={setTab} label="Workflow sections" />
          {/* The builder stays mounted while other tabs show, so unsaved edits are kept. */}
          <div className={cx(tab !== "builder" && "hidden")}>
            <WorkflowBuilder
              key={`${workflow.id}:${builderKey}`}
              workflow={workflow}
              active={tab === "builder"}
              onSaved={onChanged}
              onReload={onReload}
              lists={listOptions}
              workflows={workflowOptions}
              canAllowInternal={canManage}
              internalAllowed={Boolean(orgSettings.data?.allowInternalWebhooks)}
            />
          </div>
          {tab === "settings" ? (
            <div className="flex flex-col gap-6">
              <SettingsTab key={`${workflow.id}:${workflow.status}`} workflow={workflow} onSaved={onChanged} />
              <WorkflowOrgSettingsCard organizationId={workflow.organizationId} canManage={canManage} onChanged={orgSettings.reload} />
            </div>
          ) : null}
          {tab === "report" ? <ReportTab workflow={workflow} /> : null}
          {tab === "activity" ? <ActivityTab workflow={workflow} /> : null}
        </div>
      </div>
      <TurnOnDialog workflow={workflow} open={turnOn} onClose={() => setTurnOn(false)} onDone={(w) => {
        toast("The workflow is on.");
        onChanged(w);
      }} />
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === "off" ? "Turn this workflow off?" : "Delete this workflow?"}
        confirmLabel={confirm === "off" ? "Turn off" : "Delete workflow"}
        danger={false}
        onConfirm={async () => {
          if (confirm === "off") {
            const w = await api.workflows.deactivate(workflow.id);
            toast("The workflow is off.");
            onChanged(w);
          } else {
            await api.workflows.remove(workflow.id);
            toast("The workflow was deleted.");
            router.push(WORKFLOWS_HREF);
          }
        }}
      >
        {confirm === "off"
          ? "Everyone in it leaves, and emails not sent yet are not sent. To keep people's place instead, pause it."
          : "The workflow, its steps, its report and its activity log are deleted. Subscribers, their tags and the suppression list are not affected."}
      </ConfirmDialog>
    </>
  );
}

function TurnOnDialog({ workflow, open, onClose, onDone }: { workflow: Workflow; open: boolean; onClose: () => void; onDone: (w: Workflow) => void }) {
  const [audience, setAudience] = useState<Audience>("new");
  const activate = useAction(api.workflows.activate);
  const name = useId();
  const type = workflow.trigger.type;
  const offersEveryone = type === "list_join" || type === "tag_added";
  const choices: { value: Audience; label: string; help: string }[] =
    type === "tag_added"
      ? [
          { value: "new", label: "Only people who get the tag from now on", help: "Who already has it does not start." },
          { value: "everyone", label: "Also everyone who has the tag now", help: `Subscribers of ${workflow.listName} who have the tag start straight away.` },
        ]
      : [
          { value: "new", label: "Only people who join from now on", help: `Everyone who becomes subscribed to ${workflow.listName} after you turn it on.` },
          {
            value: "everyone",
            label: "Also everyone already subscribed",
            help: `Everyone subscribed to ${workflow.listName} now starts too, their first wait counted from now.${workflow.trigger.includeImports ? "" : " People added by import are left out unless the trigger includes them."}`,
          },
        ];
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Turn this workflow on?"
      submitLabel="Turn on"
      busy={activate.busy}
      onSubmit={async () => {
        const r = await activate.run(workflow.id, offersEveryone ? audience : "new");
        if (r.ok) {
          onClose();
          onDone(r.value);
        }
      }}
    >
      {offersEveryone ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">Who starts</legend>
          {choices.map((c) => (
            <label
              key={c.value}
              className={cx("flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3", audience === c.value ? "border-brand bg-brand-tint/40" : "border-line-strong hover:border-ink/40")}
            >
              <input type="radio" name={name} value={c.value} checked={audience === c.value} onChange={() => setAudience(c.value)} className="mt-1 size-4 shrink-0 accent-[var(--brand)]" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{c.label}</span>
                <span className="prose-body block text-sm text-muted">{c.help}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="text-sm">{describeTrigger(workflow.trigger, { list: workflow.listName })}: from the moment you turn it on.</p>
      )}
      {workflow.problems.length > 0 ? (
        <Notice tone="warn" icon={CircleAlert} title="Fix these first">
          <ul className="list-disc pl-4">
            {workflow.problems.slice(0, 8).map((p, i) => (
              <li key={i}>{p.message}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <p className="text-sm text-muted">
        Each person passes each email step once per time through. Sending stays inside {workflow.sendingDomain ?? "the sending domain"}&apos;s daily limit, which
        campaigns share.
      </p>
      <FormError error={activate.error} />
    </FormDialog>
  );
}
