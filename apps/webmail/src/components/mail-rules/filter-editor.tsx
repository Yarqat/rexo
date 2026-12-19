"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { LIMITS, type FilterAction, type FilterCondition, type FilterRule, type TextMatch } from "@/lib/shared/mail-rules";
import type { Folder } from "@/lib/shared/types";
import { Button, cx, Field, IconButton, InlineError, inputClass } from "../ui";

type ConditionKind = FilterCondition["field"];
type ActionKind = FilterAction["type"];

const CONDITION_LABELS: Record<ConditionKind, string> = {
  from: "From",
  to: "To or Cc",
  subject: "Subject",
  header: "Another header",
  size: "Size",
  attachment: "Has an attachment",
};
const MATCH_LABELS: Record<TextMatch, string> = { contains: "contains", is: "is exactly", notContains: "does not contain" };
const ACTION_LABELS: Record<ActionKind, string> = {
  move: "Move to folder",
  markRead: "Mark as read",
  flag: "Star it",
  forward: "Forward to",
  discard: "Delete it straight away",
  stop: "Stop: skip the filters below",
};

function blankCondition(kind: ConditionKind): FilterCondition {
  switch (kind) {
    case "attachment":
      return { field: "attachment" };
    case "size":
      return { field: "size", comparison: "over", kb: 1024 };
    case "header":
      return { field: "header", name: "", match: "contains", value: "" };
    default:
      return { field: kind, match: "contains", value: "" };
  }
}

function blankAction(kind: ActionKind): FilterAction {
  switch (kind) {
    case "move":
      return { type: "move", folder: "" };
    case "forward":
      return { type: "forward", to: "", keepCopy: true };
    default:
      return { type: kind };
  }
}

const smallInput = cx(inputClass, "h-9");

export function FilterEditor({
  initial,
  folders,
  forwardingAllowed,
  busy,
  error,
  fieldPrefix,
  onSave,
  onCancel,
}: {
  initial: FilterRule;
  folders: Folder[];
  forwardingAllowed: boolean;
  busy: boolean;
  /** Field errors from the server, keyed like "rules.3.actions.0". */
  error: Record<string, string>;
  fieldPrefix: string;
  onSave: (rule: FilterRule) => void;
  onCancel: () => void;
}) {
  const [rule, setRule] = useState<FilterRule>(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<FilterRule>) => setRule((r) => ({ ...r, ...patch }));
  const setCondition = (i: number, c: FilterCondition) => set({ conditions: rule.conditions.map((x, j) => (j === i ? c : x)) });
  const setAction = (i: number, a: FilterAction) => set({ actions: rule.actions.map((x, j) => (j === i ? a : x)) });
  const targets = folders.filter((f) => f.selectable && f.role !== "drafts");
  const err = (suffix: string) => error[`${fieldPrefix}.${suffix}`];
  const usedActions = new Set(rule.actions.map((a) => a.type));
  const actionChoices = (Object.keys(ACTION_LABELS) as ActionKind[]).filter((k) => k !== "forward" || forwardingAllowed);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!rule.name.trim()) return setProblem("Give the filter a name.");
    if (rule.conditions.length === 0) return setProblem("Add at least one condition.");
    if (rule.actions.length === 0) return setProblem("Add at least one action.");
    if (rule.actions.some((a) => a.type === "move" && !a.folder)) return setProblem("Choose the folder to move messages into.");
    setProblem(null);
    onSave({ ...rule, name: rule.name.trim() });
  }

  return (
    <form onSubmit={submit} className="grid gap-5" aria-label="Edit filter">
      <Field label="Name" error={err("name")}>
        {(p) => <input {...p} value={rule.name} maxLength={80} placeholder="Newsletters" onChange={(e) => set({ name: e.target.value })} className={inputClass} />}
      </Field>

      <fieldset className="grid gap-2.5">
        <legend className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
          When a message arrives and
          <select aria-label="Which conditions must match" value={rule.match} onChange={(e) => set({ match: e.target.value as FilterRule["match"] })} className={cx(smallInput, "w-auto")}>
            <option value="all">all of these match</option>
            <option value="any">any of these match</option>
          </select>
        </legend>
        {rule.conditions.map((c, i) => (
          <div key={i} className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-2">
              <select aria-label="What to check" value={c.field} onChange={(e) => setCondition(i, blankCondition(e.target.value as ConditionKind))} className={cx(smallInput, "w-auto")}>
                {(Object.keys(CONDITION_LABELS) as ConditionKind[]).map((k) => (
                  <option key={k} value={k}>
                    {CONDITION_LABELS[k]}
                  </option>
                ))}
              </select>
              {c.field === "header" && (
                <input aria-label="Header name" value={c.name} placeholder="List-Id" maxLength={76} onChange={(e) => setCondition(i, { ...c, name: e.target.value })} className={cx(smallInput, "w-32")} />
              )}
              {(c.field === "from" || c.field === "to" || c.field === "subject" || c.field === "header") && (
                <>
                  <select aria-label="How to compare" value={c.match} onChange={(e) => setCondition(i, { ...c, match: e.target.value as TextMatch })} className={cx(smallInput, "w-auto")}>
                    {(Object.keys(MATCH_LABELS) as TextMatch[]).map((k) => (
                      <option key={k} value={k}>
                        {MATCH_LABELS[k]}
                      </option>
                    ))}
                  </select>
                  <input aria-label="Text to look for" value={c.value} maxLength={LIMITS.text} onChange={(e) => setCondition(i, { ...c, value: e.target.value })} className={cx(smallInput, "min-w-0 flex-1 basis-40")} />
                </>
              )}
              {c.field === "size" && (
                <>
                  <select aria-label="Larger or smaller" value={c.comparison} onChange={(e) => setCondition(i, { ...c, comparison: e.target.value as "over" | "under" })} className={cx(smallInput, "w-auto")}>
                    <option value="over">is larger than</option>
                    <option value="under">is smaller than</option>
                  </select>
                  <input
                    aria-label="Size in megabytes"
                    type="number"
                    min={0.1}
                    step={0.1}
                    value={Math.round((c.kb / 1024) * 10) / 10}
                    onChange={(e) => setCondition(i, { ...c, kb: Math.max(1, Math.round(Number(e.target.value) * 1024)) })}
                    className={cx(smallInput, "w-24")}
                  />
                  <span className="text-sm text-muted">MB</span>
                </>
              )}
              <IconButton label="Remove this condition" className="ml-auto" onClick={() => set({ conditions: rule.conditions.filter((_, j) => j !== i) })}>
                <Trash2 className="size-4" aria-hidden />
              </IconButton>
            </div>
            <InlineError>{err(`conditions.${i}`)}</InlineError>
          </div>
        ))}
        <InlineError>{err("conditions")}</InlineError>
        {rule.conditions.length < LIMITS.conditions && (
          <div>
            <Button variant="ghost" className="h-9" onClick={() => set({ conditions: [...rule.conditions, blankCondition("from")] })}>
              <Plus className="size-4" aria-hidden /> Add a condition
            </Button>
          </div>
        )}
      </fieldset>

      <fieldset className="grid gap-2.5">
        <legend className="mb-1 text-sm font-semibold">Do this</legend>
        {rule.actions.map((a, i) => (
          <div key={i} className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-2">
              <select aria-label="Action" value={a.type} onChange={(e) => setAction(i, blankAction(e.target.value as ActionKind))} className={cx(smallInput, "w-auto")}>
                {actionChoices.concat(a.type === "forward" && !forwardingAllowed ? ["forward"] : []).map((k) => (
                  <option key={k} value={k} disabled={k !== a.type && k !== "move" && k !== "forward" && usedActions.has(k)}>
                    {ACTION_LABELS[k]}
                  </option>
                ))}
              </select>
              {a.type === "move" && (
                <select aria-label="Folder" value={a.folder} onChange={(e) => setAction(i, { ...a, folder: e.target.value })} className={cx(smallInput, "min-w-0 flex-1 basis-40")}>
                  <option value="">Choose a folder</option>
                  {targets.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.role === "inbox" ? "Inbox" : f.path}
                    </option>
                  ))}
                  {a.folder && !targets.some((f) => f.path === a.folder) && <option value={a.folder}>{a.folder}</option>}
                </select>
              )}
              {a.type === "forward" && (
                <>
                  <input
                    aria-label="Forward to address"
                    type="email"
                    value={a.to}
                    placeholder="someone@example.com"
                    onChange={(e) => setAction(i, { ...a, to: e.target.value })}
                    className={cx(smallInput, "min-w-0 flex-1 basis-48")}
                  />
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={a.keepCopy} onChange={(e) => setAction(i, { ...a, keepCopy: e.target.checked })} className="size-4 accent-[var(--brand)]" />
                    Keep a copy here
                  </label>
                </>
              )}
              <IconButton label="Remove this action" className="ml-auto" onClick={() => set({ actions: rule.actions.filter((_, j) => j !== i) })}>
                <Trash2 className="size-4" aria-hidden />
              </IconButton>
            </div>
            {a.type === "forward" && !forwardingAllowed && (
              <p className="text-xs text-muted">Forwarding is turned off for your organisation, so this filter is paused until you remove this action.</p>
            )}
            <InlineError>{err(`actions.${i}`)}</InlineError>
          </div>
        ))}
        <InlineError>{err("actions")}</InlineError>
        {rule.actions.length < LIMITS.actions && (
          <div>
            <Button variant="ghost" className="h-9" onClick={() => set({ actions: [...rule.actions, blankAction(usedActions.has("move") ? "markRead" : "move")] })}>
              <Plus className="size-4" aria-hidden /> Add an action
            </Button>
          </div>
        )}
      </fieldset>

      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={rule.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="size-4 accent-[var(--brand)]" />
        Filter is on
      </label>

      {problem && <InlineError>{problem}</InlineError>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" type="submit" busy={busy}>
          Save filter
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
