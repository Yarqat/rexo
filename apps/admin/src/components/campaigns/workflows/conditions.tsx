"use client";

import { Plus, X } from "lucide-react";
import type { SegmentCondition, SegmentField } from "@/lib/api/campaigns-types";
import type { ConditionConfig, WorkflowCondition, WorkflowStep } from "@/lib/api/workflows-types";
import { CHECK_OPTIONS, FIELD_OPTIONS, OPS, SOURCE_OPTIONS, defaultCondition, valueKind, withOp } from "@/lib/campaign-segments";
import { type Graph, earlierEmails, workflowConditionProblem } from "@/lib/workflows";
import { Button, IconButton, SelectField, TextField, cx } from "../../ui";

type Kind = SegmentField | "event" | "activity";

const KIND_OPTIONS: { value: Kind; label: string }[] = [
  ...FIELD_OPTIONS.map((f) => ({ value: f.value as Kind, label: f.label })),
  { value: "event", label: "Event property" },
  { value: "activity", label: "Activity in this workflow" },
];

const EVENT_OPS = [
  { value: "is", label: "is" },
  { value: "is_not", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "is_empty", label: "is empty" },
  { value: "is_not_empty", label: "is not empty" },
];

const ACTIVITY_OPS = [
  { value: "opened", label: "opened" },
  { value: "not_opened", label: "did not open" },
  { value: "clicked", label: "clicked" },
  { value: "not_clicked", label: "did not click" },
];

function startCondition(kind: Kind, emailId: string): WorkflowCondition {
  if (kind === "event") return { field: "event", op: "is", key: "", value: "" };
  if (kind === "activity") return { field: "activity", op: "opened", stepId: emailId };
  return defaultCondition(kind);
}

/** "Match all / any" and the conditions of a branch or goal, with the checks shown under each one. */
export function ConditionsEditor({
  value,
  onChange,
  graph,
  stepId,
  stepLabel,
  eventTrigger,
}: {
  value: ConditionConfig;
  onChange: (value: ConditionConfig) => void;
  graph: Graph;
  stepId: string;
  stepLabel: (id: string) => string;
  /** The workflow starts from an event, so event properties mean something. */
  eventTrigger: boolean;
}) {
  const emails = earlierEmails(graph, stepId);
  const set = (index: number, c: WorkflowCondition) => onChange({ ...value, conditions: value.conditions.map((x, i) => (i === index ? c : x)) });
  return (
    <div className="flex flex-col gap-3">
      <SelectField
        label="Go down Yes when they match"
        value={value.match}
        onChange={(match) => onChange({ ...value, match: match as "all" | "any" })}
        options={[
          { value: "all", label: "All of these conditions" },
          { value: "any", label: "Any of these conditions" },
        ]}
      />
      <ol className="flex flex-col gap-3">
        {value.conditions.map((c, index) => (
          <ConditionRow
            key={index}
            condition={c}
            index={index}
            emails={emails}
            stepLabel={stepLabel}
            eventTrigger={eventTrigger}
            problem={workflowConditionProblem(c, graph, stepId)}
            onChange={(next) => set(index, next)}
            onRemove={() => onChange({ ...value, conditions: value.conditions.filter((_x, i) => i !== index) })}
          />
        ))}
      </ol>
      <div>
        <Button
          variant="outline"
          size="sm"
          icon={Plus}
          disabled={value.conditions.length >= 20}
          onClick={() => onChange({ ...value, conditions: [...value.conditions, startCondition("tag", emails.at(-1)?.id ?? "")] })}
        >
          Add a condition
        </Button>
      </div>
    </div>
  );
}

function ConditionRow({
  condition,
  index,
  emails,
  stepLabel,
  eventTrigger,
  problem,
  onChange,
  onRemove,
}: {
  condition: WorkflowCondition;
  index: number;
  emails: WorkflowStep[];
  stepLabel: (id: string) => string;
  eventTrigger: boolean;
  problem: string | null;
  onChange: (c: WorkflowCondition) => void;
  onRemove: () => void;
}) {
  const kind = condition.field as Kind;
  return (
    <li className={cx("rounded-xl border p-3", problem ? "border-warn/50" : "border-line")}>
      <div className="flex items-start gap-2">
        <p className="label mt-1 text-[0.6875rem] text-muted">Condition {index + 1}</p>
        <IconButton icon={X} label={`Remove condition ${index + 1}`} className="-mr-1 -mt-1 ml-auto size-8" onClick={onRemove} />
      </div>
      <div className="mt-1 grid gap-3">
        <SelectField
          label="Looks at"
          value={kind}
          onChange={(k) => onChange(startCondition(k as Kind, emails.at(-1)?.id ?? ""))}
          options={KIND_OPTIONS}
        />
        {condition.field === "event" ? (
          <>
            <TextField
              label="Property"
              value={condition.key}
              onChange={(key) => onChange({ ...condition, key })}
              placeholder="plan"
              autoCapitalize="none"
              spellCheck={false}
              hint={eventTrigger ? "A property of the event that started the workflow." : "Only workflows started by an event have event properties."}
            />
            <SelectField label="Comparison" value={condition.op} onChange={(op) => onChange({ ...condition, op })} options={EVENT_OPS} />
            {condition.op === "is_empty" || condition.op === "is_not_empty" ? null : (
              <TextField label="Value" value={condition.value ?? ""} onChange={(v) => onChange({ ...condition, value: v })} spellCheck={false} />
            )}
          </>
        ) : condition.field === "activity" ? (
          <>
            <SelectField
              label="They"
              value={condition.op}
              onChange={(op) => onChange({ ...condition, op: op as typeof condition.op })}
              options={ACTIVITY_OPS}
            />
            <SelectField
              label="The email"
              value={condition.stepId}
              onChange={(stepId) => onChange({ ...condition, stepId })}
              placeholder={emails.length ? "Choose an email above this step" : "Add an email above this step first"}
              options={emails.map((s) => ({ value: s.id, label: stepLabel(s.id) }))}
            />
            {condition.op === "clicked" || condition.op === "not_clicked" ? (
              <TextField
                label="Only links containing"
                optional
                value={condition.value ?? ""}
                onChange={(v) => onChange({ ...condition, value: v })}
                placeholder="/pricing"
                autoCapitalize="none"
                spellCheck={false}
                hint="Leave empty for any link. Needs click counting in Settings."
              />
            ) : (
              <p className="text-xs text-muted">Opens are an estimate and need open estimates in Settings.</p>
            )}
          </>
        ) : (
          <SegmentFields condition={condition as SegmentCondition} onChange={onChange} />
        )}
      </div>
      {problem ? <p className="mt-2 text-sm font-medium text-warn">{problem}</p> : null}
    </li>
  );
}

function SegmentFields({ condition, onChange }: { condition: SegmentCondition; onChange: (c: SegmentCondition) => void }) {
  const kind = valueKind(condition);
  const value = condition.value ?? "";
  const setValue = (v: string) => onChange({ ...condition, value: v });
  return (
    <>
      {condition.field === "field" ? (
        <TextField label="Merge field" value={condition.key ?? ""} onChange={(key) => onChange({ ...condition, key })} placeholder="company" autoCapitalize="none" spellCheck={false} />
      ) : null}
      <SelectField label="Comparison" value={condition.op} onChange={(op) => onChange(withOp(condition, op))} options={OPS[condition.field]} />
      {kind === "text" ? <TextField label="Value" value={value} onChange={setValue} autoCapitalize="none" spellCheck={false} /> : null}
      {kind === "tag" ? <TextField label="Tag" value={value} onChange={setValue} placeholder="customer" maxLength={50} spellCheck={false} /> : null}
      {kind === "date" ? <TextField label="Date (UTC)" type="date" value={value} onChange={setValue} /> : null}
      {kind === "days" ? <TextField label="Days" type="number" inputMode="numeric" min={1} max={3650} value={value} onChange={setValue} suffix="days" /> : null}
      {kind === "campaigns" ? <TextField label="Campaigns" type="number" inputMode="numeric" min={1} max={50} value={value} onChange={setValue} suffix="campaigns" /> : null}
      {kind === "source" ? <SelectField label="Value" value={value} onChange={setValue} options={SOURCE_OPTIONS} /> : null}
      {kind === "check" ? <SelectField label="Value" value={value} onChange={setValue} options={CHECK_OPTIONS} /> : null}
    </>
  );
}
