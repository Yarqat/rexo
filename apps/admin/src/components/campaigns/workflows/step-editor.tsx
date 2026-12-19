"use client";

import { CircleAlert, Eye, Info, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type {
  ConditionConfig,
  DurationUnit,
  EmailConfig,
  GoalConfig,
  StepConfigs,
  TriggerType,
  WaitConfig,
  Workflow,
  WorkflowPreview,
  WorkflowStep,
  WorkflowTrigger,
} from "@/lib/api/workflows-types";
import { useAction, useQuery } from "@/lib/hooks";
import { parseAddressList } from "@/lib/validate";
import {
  type CheckContext,
  type Graph,
  STEP_INFO,
  TRIGGER_HELP,
  TRIGGER_LABEL,
  WEEKDAYS,
  droppedByUpdate,
  earlierEmails,
  evenPaths,
  orderedSteps,
  stepProblems,
  triggerProblems,
} from "@/lib/workflows";
import { useToast } from "../../toast";
import { Button, FormError, IconButton, Notice, SelectField, Switch, TextAreaField, TextField, cx } from "../../ui";
import { MERGE_HELP } from "../misc";
import { type MessageBody, MessageBodyEditor } from "../designer";
import { ConditionsEditor } from "./conditions";

export interface EditorContext {
  workflow: Workflow;
  graph: Graph;
  trigger: WorkflowTrigger;
  check: CheckContext;
  /** "Step 3: Welcome" style label of any step. */
  stepLabel: (id: string) => string;
  /** Lists of the organisation, for list steps and names. */
  lists: { id: string; name: string }[];
  /** Other workflows of the organisation. */
  workflows: { id: string; name: string; status: string }[];
  /** The caller may let webhook steps reach internal addresses (organisation administrators). */
  canAllowInternal: boolean;
  /** The organisation allows internal webhook addresses. */
  internalAllowed: boolean;
}

function Problems({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <Notice tone="warn" icon={CircleAlert} title={items.length === 1 ? "Fix this before turning it on" : "Fix these before turning it on"}>
      <ul className="list-disc pl-4">
        {items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </Notice>
  );
}

// --- trigger ------------------------------------------------------------------------

const TRIGGER_TYPES: TriggerType[] = ["list_join", "tag_added", "field_changed", "link_clicked", "campaign_opened", "date", "event", "manual"];

export function TriggerEditor({
  trigger,
  onChange,
  ctx,
}: {
  trigger: WorkflowTrigger;
  onChange: (trigger: WorkflowTrigger) => void;
  ctx: EditorContext;
}) {
  const live = ctx.workflow.status !== "draft";
  const campaigns = useQuery(
    trigger.type === "link_clicked" || trigger.type === "campaign_opened" ? `workflow-campaign-options:${ctx.workflow.organizationId}` : null,
    () => api.campaigns.campaigns.list({ organizationId: ctx.workflow.organizationId, pageSize: 100 }),
  );
  const tags = useTagNames(ctx.workflow.organizationId);
  const set = (patch: Partial<WorkflowTrigger>) => onChange({ ...trigger, ...patch });
  return (
    <div className="flex flex-col gap-5">
      <SelectField
        label="Starts when someone"
        value={trigger.type}
        onChange={(type) => onChange(defaultTrigger(type as TriggerType))}
        options={TRIGGER_TYPES.map((t) => ({ value: t, label: TRIGGER_LABEL[t] }))}
        hint={TRIGGER_HELP[trigger.type]}
      />
      {live ? <p className="text-sm text-muted">Changing the trigger while the workflow is on affects only people who start from now on.</p> : null}
      {trigger.type === "list_join" ? (
        <Switch
          label="Include people added by import"
          description={`Off: only people who sign up on the form, are added by hand or through the API start. ${ctx.workflow.listName} is the list.`}
          checked={Boolean(trigger.includeImports)}
          onChange={(includeImports) => set({ includeImports })}
        />
      ) : null}
      {trigger.type === "tag_added" ? (
        <>
          <TextField label="Tag" value={trigger.tag ?? ""} onChange={(tag) => set({ tag })} list="workflow-tag-names" maxLength={50} placeholder="customer" spellCheck={false} />
          <TagDatalist names={tags} />
        </>
      ) : null}
      {trigger.type === "field_changed" ? (
        <>
          <TextField label="Merge field" value={trigger.field ?? ""} onChange={(field) => set({ field })} placeholder="plan" autoCapitalize="none" spellCheck={false} />
          <TextField
            label="Only when it becomes"
            optional
            value={trigger.value ?? ""}
            onChange={(value) => set({ value })}
            placeholder="pro"
            hint="Leave empty to start on any change. Capitals do not matter."
          />
        </>
      ) : null}
      {trigger.type === "link_clicked" || trigger.type === "campaign_opened" ? (
        <>
          <SelectField
            label="Campaign"
            value={trigger.campaignId ?? ""}
            onChange={(campaignId) => set({ campaignId: campaignId || null })}
            options={[{ value: "", label: "Any campaign" }, ...(campaigns.data?.items ?? []).map((c) => ({ value: c.id, label: c.name }))]}
          />
          {trigger.type === "link_clicked" ? (
            <TextField
              label="Only links containing"
              optional
              value={trigger.url ?? ""}
              onChange={(url) => set({ url })}
              placeholder="/pricing"
              autoCapitalize="none"
              spellCheck={false}
              hint="Leave empty for any link. Clicks are counted only for campaigns with click counting on."
            />
          ) : (
            <Notice tone="sky" icon={Info}>
              Opens are an estimate. Many mail apps block the image that counts them, and some load it for every message, so some people start
              without reading and others never start. Prefer a link click when it matters.
            </Notice>
          )}
        </>
      ) : null}
      {trigger.type === "date" ? (
        <>
          <TextField
            label="Field with the date"
            value={trigger.dateField ?? ""}
            onChange={(dateField) => set({ dateField })}
            placeholder="birthday"
            autoCapitalize="none"
            spellCheck={false}
            hint="Dates as 2026-05-14. For birthdays, 05-14 works too."
          />
          <OffsetFields value={trigger.offsetDays ?? 0} onChange={(offsetDays) => set({ offsetDays })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="Repeat"
              value={trigger.repeat ?? "yearly"}
              onChange={(repeat) => set({ repeat: repeat as "yearly" | "once" })}
              options={[
                { value: "yearly", label: "Every year" },
                { value: "once", label: "Only once" },
              ]}
            />
            <TextField label="At" type="time" value={trigger.time ?? "09:00"} onChange={(time) => set({ time })} hint={`In ${ctx.workflow.timeZone}.`} />
          </div>
        </>
      ) : null}
      {trigger.type === "event" ? (
        <>
          <TextField label="Event name" value={trigger.eventName ?? ""} onChange={(eventName) => set({ eventName })} placeholder="order_paid" autoCapitalize="none" spellCheck={false} />
          <Notice tone="sky" icon={Info} title="Posting the event">
            <p>
              Your app sends <code className="font-mono text-[0.8125rem]">POST /api/v1/campaign-events</code> with an API token of an organisation
              administrator, and a body such as{" "}
              <code className="break-all font-mono text-[0.8125rem]">
                {`{"email":"ana@example.com","name":"${trigger.eventName || "order_paid"}","properties":{"plan":"pro"}}`}
              </code>
              . Properties can be used in conditions and as merge fields, such as {"{{ event.plan }}"}.
            </p>
          </Notice>
        </>
      ) : null}
      {trigger.type === "manual" ? (
        <p className="text-sm text-muted">
          Add people from a subscriber or a segment on the list&apos;s page: choose “Add these people to a workflow”. The workflow must be on.
        </p>
      ) : null}
      <Problems items={triggerProblems(trigger)} />
    </div>
  );
}

function defaultTrigger(type: TriggerType): WorkflowTrigger {
  switch (type) {
    case "list_join":
      return { type, includeImports: false };
    case "tag_added":
      return { type, tag: "" };
    case "field_changed":
      return { type, field: "", value: "" };
    case "link_clicked":
      return { type, campaignId: null, url: "" };
    case "campaign_opened":
      return { type, campaignId: null };
    case "date":
      return { type, dateField: "birthday", offsetDays: 0, repeat: "yearly", time: "09:00" };
    case "event":
      return { type, eventName: "" };
    case "manual":
      return { type };
  }
}

function OffsetFields({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const when = value === 0 ? "on" : value < 0 ? "before" : "after";
  const days = Math.abs(value);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SelectField
        label="When"
        value={when}
        onChange={(w) => onChange(w === "on" ? 0 : w === "before" ? -Math.max(1, days) : Math.max(1, days))}
        options={[
          { value: "before", label: "Days before the date" },
          { value: "on", label: "On the date" },
          { value: "after", label: "Days after the date" },
        ]}
      />
      {when !== "on" ? (
        <TextField
          label="Days"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          value={String(days)}
          onChange={(v) => onChange((when === "before" ? -1 : 1) * Math.min(365, Math.max(0, Math.round(Number(v) || 0))))}
          suffix="days"
        />
      ) : null}
    </div>
  );
}

function useTagNames(organizationId: string): string[] {
  const tags = useQuery(`workflow-tags:${organizationId}`, () => api.tags.list(organizationId));
  return (tags.data ?? []).map((t) => t.name);
}

function TagDatalist({ names }: { names: string[] }) {
  return (
    <datalist id="workflow-tag-names">
      {names.map((n) => (
        <option key={n} value={n} />
      ))}
    </datalist>
  );
}

// --- steps ---------------------------------------------------------------------------

export function StepEditor({
  step,
  ctx,
  onChange,
  onDelete,
}: {
  step: WorkflowStep;
  ctx: EditorContext;
  onChange: (patch: Partial<Pick<WorkflowStep, "name" | "config">>) => void;
  onDelete: () => void;
}) {
  const problems = stepProblems(step, ctx.graph, ctx.check);
  const setConfig = (config: WorkflowStep["config"]) => onChange({ config });
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted">{STEP_INFO[step.type].help}</p>
      <TextField
        label="Label on the card"
        optional
        value={step.name}
        onChange={(name) => onChange({ name })}
        maxLength={80}
        hint="For you only. Shown on the card and in reports."
      />
      {step.type === "email" ? <EmailFields step={step as WorkflowStep<"email">} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "wait" ? <WaitFields step={step as WorkflowStep<"wait">} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "branch" ? (
        <ConditionsEditor
          value={step.config as ConditionConfig}
          onChange={setConfig}
          graph={ctx.graph}
          stepId={step.id}
          stepLabel={ctx.stepLabel}
          eventTrigger={ctx.trigger.type === "event"}
        />
      ) : null}
      {step.type === "goal" ? <GoalFields step={step as WorkflowStep<"goal">} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "split" ? <SplitFields step={step as WorkflowStep<"split">} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "end" ? <p className="text-sm">People who reach this step leave the workflow and count as finished.</p> : null}
      {step.type === "tag" ? <TagFields config={step.config as StepConfigs["tag"]} organizationId={ctx.workflow.organizationId} onChange={setConfig} /> : null}
      {step.type === "list" ? <ListFields config={step.config as StepConfigs["list"]} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "field" ? <FieldFields config={step.config as StepConfigs["field"]} onChange={setConfig} /> : null}
      {step.type === "webhook" ? <WebhookFields config={step.config as StepConfigs["webhook"]} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "notify" ? <NotifyFields config={step.config as StepConfigs["notify"]} onChange={setConfig} /> : null}
      {step.type === "workflow" ? <WorkflowFields step={step as WorkflowStep<"workflow">} ctx={ctx} onChange={setConfig} /> : null}
      {step.type === "goto" ? <GotoFields step={step as WorkflowStep<"goto">} ctx={ctx} onChange={setConfig} /> : null}
      <Problems items={problems} />
      <div className="border-t border-line pt-4">
        <Button variant="outline" size="sm" icon={Trash2} onClick={onDelete}>
          Delete this step
        </Button>
      </div>
    </div>
  );
}

function EmailFields({ step, ctx, onChange }: { step: WorkflowStep<"email">; ctx: EditorContext; onChange: (c: EmailConfig) => void }) {
  const c = step.config;
  const saved = ctx.workflow.steps.find((s) => s.id === step.id);
  const changed = saved ? JSON.stringify(saved.config) !== JSON.stringify(c) : true;
  return (
    <>
      {!ctx.workflow.sendingDomainId ? (
        <Notice tone="warn" icon={CircleAlert}>
          This workflow has no sending domain yet. Choose one in Settings before it can send email.
        </Notice>
      ) : (
        <p className="text-sm text-muted">
          From {ctx.workflow.fromName ? `${ctx.workflow.fromName} <${ctx.workflow.fromAddress}>` : ctx.workflow.fromAddress}. Change the sender in
          Settings.
        </p>
      )}
      <TextField label="Subject" value={c.subject} onChange={(subject) => onChange({ ...c, subject })} maxLength={200} placeholder="Welcome to {{ list_name }}" />
      <TextField
        label="Preview text"
        optional
        value={c.preheader}
        onChange={(preheader) => onChange({ ...c, preheader })}
        maxLength={200}
        hint="Shown after the subject in most inboxes."
      />
      <MessageBodyEditor
        value={{ html: c.html, design: c.design as MessageBody["design"] }}
        onChange={(body) => onChange({ ...c, html: body.html, design: body.design as EmailConfig["design"] })}
        organizationId={ctx.workflow.organizationId}
        hint={MERGE_HELP}
      />
      <TextAreaField
        label="Plain-text version"
        rows={4}
        value={c.text}
        onChange={(text) => onChange({ ...c, text })}
        hint="Leave empty to have it made from the HTML."
      />
      {saved && !changed ? (
        <EmailTools workflowId={ctx.workflow.id} stepId={step.id} />
      ) : (
        <p className="text-sm text-muted">Save the workflow to preview this email or send a test.</p>
      )}
    </>
  );
}

function EmailTools({ workflowId, stepId }: { workflowId: string; stepId: string }) {
  const toast = useToast();
  const [preview, setPreview] = useState<WorkflowPreview | null>(null);
  const [to, setTo] = useState("");
  const [toError, setToError] = useState<string | undefined>();
  const [result, setResult] = useState<string | null>(null);
  const load = useAction(api.workflows.preview);
  const test = useAction(api.workflows.test);
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Preview and test</p>
        <Button
          variant="outline"
          size="sm"
          icon={Eye}
          busy={load.busy}
          onClick={async () => {
            const r = await load.run(workflowId, stepId);
            if (r.ok) setPreview(r.value);
          }}
        >
          {preview ? "Refresh preview" : "Show preview"}
        </Button>
      </div>
      <FormError error={load.error} />
      {preview ? (
        <>
          <p className="text-sm">
            <span className="text-muted">Subject:</span> <strong>{preview.subject || "(no subject)"}</strong>
          </p>
          {preview.unknownTags.length > 0 ? (
            <Notice tone="warn" icon={CircleAlert} title="Some merge fields have no data on this list">
              {preview.unknownTags.map((t) => `{{ ${t} }}`).join(", ")} will come out empty unless you give a default.
            </Notice>
          ) : null}
          {/* sandbox="" runs no scripts from the message. */}
          <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="h-80 w-full rounded-lg border border-line bg-white" />
        </>
      ) : null}
      <div className="flex flex-col gap-2">
        <TextField
          label="Send a test to"
          value={to}
          onChange={setTo}
          placeholder="you@example.com"
          autoCapitalize="none"
          spellCheck={false}
          error={toError ?? test.error?.fields.to}
          hint="Up to five addresses. The subject starts with [Test]."
        />
        <FormError error={test.error} known={["to"]} />
        {result ? <p className="text-sm">{result}</p> : null}
        <div>
          <Button
            variant="outline"
            size="sm"
            icon={Send}
            busy={test.busy}
            onClick={async () => {
              const addresses = parseAddressList(to);
              const problem = addresses.length === 0 ? "Enter at least one address." : addresses.length > 5 ? "Send to at most five addresses at once." : undefined;
              setToError(problem);
              if (problem) return;
              const r = await test.run(workflowId, stepId, addresses);
              if (r.ok) {
                setResult([r.value.sent.length ? `Sent to ${r.value.sent.join(", ")}.` : "", ...r.value.failed.map((f) => `${f.to}: ${f.message}`)].filter(Boolean).join(" "));
                if (r.value.sent.length) toast("Test sent. Check the inbox and the spam folder.");
              }
            }}
          >
            Send test
          </Button>
        </div>
      </div>
    </div>
  );
}

const UNITS: { value: DurationUnit; label: string }[] = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
  { value: "days", label: "days" },
  { value: "weeks", label: "weeks" },
];

function WaitFields({ step, ctx, onChange }: { step: WorkflowStep<"wait">; ctx: EditorContext; onChange: (c: WaitConfig) => void }) {
  const c = step.config;
  const emails = earlierEmails(ctx.graph, step.id);
  const dropped = c.kind === "activity" ? droppedByUpdate(ctx.graph, step.id, { kind: "duration", amount: 1, unit: "days" }) : 0;
  const change = (kind: WaitConfig["kind"]) => {
    if (kind === c.kind) return;
    if (kind === "duration") onChange({ kind, amount: 1, unit: "days" });
    if (kind === "weekday") onChange({ kind, days: [1, 2, 3, 4, 5], time: "09:00" });
    if (kind === "date") onChange({ kind, field: "", offsetDays: 0, time: "09:00" });
    if (kind === "activity") onChange({ kind, activity: "open", stepId: emails.at(-1)?.id ?? "", maxDays: 3 });
  };
  return (
    <>
      <SelectField
        label="Wait"
        value={c.kind}
        onChange={(kind) => change(kind as WaitConfig["kind"])}
        options={[
          { value: "duration", label: "For a length of time" },
          { value: "weekday", label: "Until a day of the week and time" },
          { value: "date", label: "Until a date in a field" },
          { value: "activity", label: "Until they open or click an email" },
        ]}
        hint={
          dropped > 0
            ? `Choosing another kind of wait removes the “Not ${c.kind === "activity" && c.activity === "click" ? "clicked" : "opened"}” path and its ${dropped === 1 ? "step" : `${dropped} steps`}.`
            : undefined
        }
      />
      {c.kind === "duration" ? (
        <div className="flex flex-wrap items-end gap-3">
          <TextField
            label="How long"
            type="number"
            inputMode="numeric"
            min={1}
            value={String(c.amount)}
            onChange={(v) => onChange({ ...c, amount: Math.max(0, Math.round(Number(v) || 0)) })}
            className="w-28"
          />
          <div className="w-36">
            <SelectField label="Unit" value={c.unit} onChange={(unit) => onChange({ ...c, unit: unit as DurationUnit })} options={UNITS} />
          </div>
        </div>
      ) : null}
      {c.kind === "weekday" ? (
        <>
          <DayPicker days={c.days} onChange={(days) => onChange({ ...c, days })} />
          <TextField label="At" type="time" value={c.time} onChange={(time) => onChange({ ...c, time })} hint={`In ${ctx.workflow.timeZone}. Someone who arrives at that moment goes on straight away.`} />
        </>
      ) : null}
      {c.kind === "date" ? (
        <>
          <TextField label="Field with the date" value={c.field} onChange={(field) => onChange({ ...c, field })} placeholder="renewal_date" autoCapitalize="none" spellCheck={false} />
          <OffsetFields value={c.offsetDays} onChange={(offsetDays) => onChange({ ...c, offsetDays })} />
          <TextField label="At" type="time" value={c.time} onChange={(time) => onChange({ ...c, time })} hint={`In ${ctx.workflow.timeZone}. People without the date, or whose date has passed, go on straight away.`} />
        </>
      ) : null}
      {c.kind === "activity" ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              label="Until they"
              value={c.activity}
              onChange={(activity) => onChange({ ...c, activity: activity as "open" | "click" })}
              options={[
                { value: "open", label: "Open" },
                { value: "click", label: "Click a link in" },
              ]}
            />
            <TextField
              label="At most"
              type="number"
              inputMode="numeric"
              min={1}
              max={90}
              value={String(c.maxDays)}
              onChange={(v) => onChange({ ...c, maxDays: Math.max(0, Math.round(Number(v) || 0)) })}
              suffix="days"
            />
          </div>
          <SelectField
            label="The email"
            value={c.stepId}
            onChange={(stepId) => onChange({ ...c, stepId })}
            placeholder={emails.length ? "Choose an email above this step" : "Add an email above this step first"}
            options={emails.map((s) => ({ value: s.id, label: ctx.stepLabel(s.id) }))}
          />
          <p className="text-sm text-muted">
            People go down the first path as soon as they {c.activity === "click" ? "click" : "open"} it, and down the second when the days run out.{" "}
            {c.activity === "open" ? "Opens are an estimate and need open estimates in Settings." : "Needs click counting in Settings."}
          </p>
        </>
      ) : null}
    </>
  );
}

function DayPicker({ days, onChange }: { days: number[]; onChange: (days: number[]) => void }) {
  return (
    <fieldset>
      <legend className="text-sm font-semibold">On</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {WEEKDAYS.map((d) => {
          const on = days.includes(d.value);
          return (
            <button
              key={d.value}
              type="button"
              aria-pressed={on}
              aria-label={d.label}
              onClick={() => onChange(on ? days.filter((x) => x !== d.value) : [...days, d.value].sort((a, b) => a - b))}
              className={cx(
                "h-9 min-w-12 rounded-full border px-3 text-sm font-semibold transition-colors",
                on ? "border-brand bg-brand-tint text-brand-text" : "border-line-strong text-muted hover:border-ink hover:text-ink",
              )}
            >
              {d.short}
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-sm text-muted">No day chosen means any day.</p>
    </fieldset>
  );
}

function GoalFields({ step, ctx, onChange }: { step: WorkflowStep<"goal">; ctx: EditorContext; onChange: (c: GoalConfig) => void }) {
  const c = step.config;
  return (
    <>
      <Notice tone="sky" icon={Info}>
        Anyone above this step who meets the goal at any time jumps straight here, skipping the steps in between. Put nothing below it to
        let them leave the workflow when they reach it.
      </Notice>
      <ConditionsEditor
        value={c}
        onChange={(v) => onChange({ ...c, ...v })}
        graph={ctx.graph}
        stepId={step.id}
        stepLabel={ctx.stepLabel}
        eventTrigger={ctx.trigger.type === "event"}
      />
      <SelectField
        label="Someone who reaches it without meeting it"
        value={c.ifNotMet}
        onChange={(ifNotMet) => onChange({ ...c, ifNotMet: ifNotMet as GoalConfig["ifNotMet"] })}
        options={[
          { value: "continue", label: "Carries on below" },
          { value: "wait", label: "Waits here until they meet it" },
        ]}
      />
    </>
  );
}

function SplitFields({ step, ctx, onChange }: { step: WorkflowStep<"split">; ctx: EditorContext; onChange: (c: StepConfigs["split"]) => void }) {
  const paths = step.config.paths;
  const total = paths.reduce((sum, p) => sum + p.percent, 0);
  const removeCost = (key: string) => droppedByUpdate(ctx.graph, step.id, { paths: paths.filter((p) => p.key !== key) });
  return (
    <>
      <p className="text-sm text-muted">Each person goes down one path at random, in these proportions. Use it to compare two versions of an email.</p>
      <ul className="flex flex-col gap-2">
        {paths.map((p, i) => (
          <li key={p.key} className="flex items-end gap-2">
            <TextField
              label={`Path ${p.key.toUpperCase()} name`}
              value={p.label}
              maxLength={30}
              onChange={(label) => onChange({ paths: paths.map((x, j) => (j === i ? { ...x, label } : x)) })}
              className="flex-1"
            />
            <TextField
              label="Share"
              type="number"
              inputMode="numeric"
              min={1}
              max={99}
              value={String(p.percent)}
              onChange={(v) => onChange({ paths: paths.map((x, j) => (j === i ? { ...x, percent: Math.max(0, Math.min(100, Math.round(Number(v) || 0))) } : x)) })}
              suffix="%"
              className="w-28"
            />
            <IconButton
              icon={Trash2}
              label={`Remove path ${p.key.toUpperCase()}${removeCost(p.key) ? ` and its ${removeCost(p.key)} steps` : ""}`}
              disabled={paths.length <= 2}
              onClick={() => onChange({ paths: paths.filter((x) => x.key !== p.key) })}
            />
          </li>
        ))}
      </ul>
      <p className={cx("text-sm", total === 100 ? "text-muted" : "font-semibold text-warn")}>Together: {total}%</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          icon={Plus}
          disabled={paths.length >= 4}
          onClick={() => {
            const used = new Set(paths.map((p) => p.key));
            const key = ["a", "b", "c", "d"].find((k) => !used.has(k)) as string;
            const spread = evenPaths(paths.length + 1);
            onChange({ paths: [...paths, { key, label: key.toUpperCase(), percent: 0 }].map((p, i) => ({ ...p, percent: spread[i]?.percent ?? 0 })) });
          }}
        >
          Add a path
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            const spread = evenPaths(paths.length);
            onChange({ paths: paths.map((p, i) => ({ ...p, percent: spread[i]?.percent ?? 0 })) });
          }}
        >
          Share evenly
        </Button>
      </div>
    </>
  );
}

function TagFields({ config, organizationId, onChange }: { config: StepConfigs["tag"]; organizationId: string; onChange: (c: StepConfigs["tag"]) => void }) {
  const names = useTagNames(organizationId);
  return (
    <>
      <SelectField
        label="Action"
        value={config.action}
        onChange={(action) => onChange({ ...config, action: action as "add" | "remove" })}
        options={[
          { value: "add", label: "Add the tag" },
          { value: "remove", label: "Remove the tag" },
        ]}
      />
      <TextField label="Tag" value={config.tag} onChange={(tag) => onChange({ ...config, tag })} list="workflow-tag-names" maxLength={50} placeholder="customer" spellCheck={false} hint="A new name creates the tag." />
      <TagDatalist names={names} />
    </>
  );
}

function ListFields({ config, ctx, onChange }: { config: StepConfigs["list"]; ctx: EditorContext; onChange: (c: StepConfigs["list"]) => void }) {
  const help: Record<StepConfigs["list"]["action"], string> = {
    add: "Only people subscribed to this workflow's list are added, recorded as added by this workflow. Addresses on the suppression list, and people who left that list, are never added back.",
    remove: "Takes them off that list. They are not unsubscribed and can be added again.",
    unsubscribe: "Marks them unsubscribed on that list only, so imports and workflows cannot add them back. They can sign up again with the form.",
  };
  return (
    <>
      <SelectField
        label="Action"
        value={config.action}
        onChange={(action) => onChange({ ...config, action: action as StepConfigs["list"]["action"] })}
        options={[
          { value: "add", label: "Add to a list" },
          { value: "remove", label: "Remove from a list" },
          { value: "unsubscribe", label: "Unsubscribe from a list" },
        ]}
        hint={help[config.action]}
      />
      <SelectField
        label="List"
        value={config.listId}
        onChange={(listId) => onChange({ ...config, listId })}
        placeholder="Choose a list"
        options={ctx.lists.map((l) => ({ value: l.id, label: l.id === ctx.workflow.listId ? `${l.name} (this workflow's list)` : l.name }))}
      />
    </>
  );
}

function FieldFields({ config, onChange }: { config: StepConfigs["field"]; onChange: (c: StepConfigs["field"]) => void }) {
  return (
    <>
      <TextField label="Merge field" value={config.key} onChange={(key) => onChange({ ...config, key })} placeholder="plan" autoCapitalize="none" spellCheck={false} />
      <TextField
        label="New value"
        optional
        value={config.value}
        onChange={(value) => onChange({ ...config, value })}
        maxLength={500}
        hint="Leave empty to clear the field. Merge fields work, such as {{ event.plan }}."
      />
    </>
  );
}

function WebhookFields({ config, ctx, onChange }: { config: StepConfigs["webhook"]; ctx: EditorContext; onChange: (c: StepConfigs["webhook"]) => void }) {
  return (
    <>
      <TextField
        label="Address"
        type="url"
        value={config.url}
        onChange={(url) => onChange({ ...config, url })}
        placeholder="https://crm.example.com/hooks/rexo"
        autoCapitalize="none"
        spellCheck={false}
        disabled={config.allowInternal && !ctx.canAllowInternal}
        hint={config.allowInternal && !ctx.canAllowInternal ? "Only an organisation administrator can change a webhook that may reach internal addresses." : undefined}
      />
      <Notice tone="sky" icon={Info} title="What is sent">
        A POST with JSON: the workflow, the step, the person (email, name, fields, tags) and the event that started it. It is signed like other
        Rexo.email webhooks: <code className="font-mono text-[0.8125rem]">X-Rexo-Signature: sha256=…</code> over the timestamp and body, with the
        organisation&apos;s workflow signing secret (Settings). Failed deliveries are tried again for up to a day; the person carries on straight
        away.
      </Notice>
      {ctx.canAllowInternal ? (
        <Switch
          label="May reach internal addresses"
          description={
            ctx.internalAllowed
              ? "Lets this step post to private, loopback and local network addresses, such as a service on your own network."
              : "The organisation does not allow internal addresses. Turn that on in Settings first."
          }
          checked={config.allowInternal}
          disabled={!ctx.internalAllowed && !config.allowInternal}
          onChange={(allowInternal) => onChange({ ...config, allowInternal })}
        />
      ) : config.allowInternal ? (
        <p className="text-sm text-muted">An organisation administrator let this step reach internal addresses.</p>
      ) : (
        <p className="text-sm text-muted">Only public internet addresses can be reached.</p>
      )}
    </>
  );
}

function NotifyFields({ config, onChange }: { config: StepConfigs["notify"]; onChange: (c: StepConfigs["notify"]) => void }) {
  return (
    <>
      <TextField
        label="Send to"
        type="email"
        value={config.to}
        onChange={(to) => onChange({ ...config, to })}
        placeholder="sales@yourcompany.com"
        autoCapitalize="none"
        spellCheck={false}
        hint="An address on one of this organisation's own domains. It goes through your normal mail, not the campaign sending domain."
      />
      <TextField label="Subject" value={config.subject} onChange={(subject) => onChange({ ...config, subject })} maxLength={200} placeholder="New trial: {{ email }}" />
      <TextAreaField label="Message" rows={5} value={config.message} onChange={(message) => onChange({ ...config, message })} hint="Plain text. Merge fields work, such as {{ name }} and {{ email }}." />
    </>
  );
}

function WorkflowFields({ step, ctx, onChange }: { step: WorkflowStep<"workflow">; ctx: EditorContext; onChange: (c: StepConfigs["workflow"]) => void }) {
  const c = step.config;
  const dropped = c.mode === "start" ? droppedByUpdate(ctx.graph, step.id, { ...c, mode: "move" }) : 0;
  const others = ctx.workflows.filter((w) => w.id !== ctx.workflow.id);
  return (
    <>
      <SelectField
        label="Workflow"
        value={c.workflowId}
        onChange={(workflowId) => onChange({ ...c, workflowId })}
        placeholder={others.length ? "Choose a workflow" : "No other workflows yet"}
        options={others.map((w) => ({ value: w.id, label: `${w.name}${w.status === "draft" ? " (off)" : w.status === "paused" ? " (paused)" : ""}` }))}
        hint="It must be on for people to start it. They need to be subscribed to its list, too."
      />
      <SelectField
        label="Then"
        value={c.mode}
        onChange={(mode) => onChange({ ...c, mode: mode as "start" | "move" })}
        options={[
          { value: "start", label: "Carry on in this workflow too" },
          { value: "move", label: "Leave this workflow" },
        ]}
        hint={dropped > 0 ? `Leaving removes the ${dropped === 1 ? "step" : `${dropped} steps`} below this one.` : undefined}
      />
    </>
  );
}

function GotoFields({ step, ctx, onChange }: { step: WorkflowStep<"goto">; ctx: EditorContext; onChange: (c: StepConfigs["goto"]) => void }) {
  const targets = orderedSteps(ctx.graph).filter((s) => s.id !== step.id && s.type !== "goto");
  return (
    <>
      <SelectField
        label="Go to"
        value={step.config.stepId}
        onChange={(stepId) => onChange({ stepId })}
        placeholder="Choose a step"
        options={targets.map((s) => ({ value: s.id, label: ctx.stepLabel(s.id) }))}
      />
      <p className="text-sm text-muted">
        Going back up makes a loop. One person passes through the same step at most {ctx.workflow.maxVisits === 1 ? "once" : `${ctx.workflow.maxVisits} times`}{" "}
        (Settings); after that they leave the workflow.
      </p>
    </>
  );
}
