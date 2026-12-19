/**
 * Plain helpers for the workflow builder: what each step type is, its
 * outputs, edits on the step tree (insert, delete, duplicate, move, paste),
 * the checks the API makes (apps/api/src/campaigns/lib/workflow-graph.ts) so
 * cards can show problems while editing, and words for triggers, steps and
 * exit reasons. No React here, so it can be tested on its own.
 *
 * The steps form a tree: `rootId` is the first step after the trigger and
 * every step's `next` maps each of its outputs to the step below it (or
 * null where the path ends). Every edit returns a new graph.
 */

import type { SegmentCondition } from "./api/campaigns-types";
import type {
  ConditionConfig,
  DurationUnit,
  EmailConfig,
  ExitReason,
  GoalConfig,
  GraphProblem,
  StepConfigs,
  StepType,
  TriggerType,
  WaitConfig,
  WorkflowCondition,
  WorkflowStep,
  WorkflowTrigger,
} from "./api/workflows-types";
import { conditionProblem, describeCondition } from "./campaign-segments";

export const MAX_STEPS = 100;
export const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
export const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EVENT_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Graph {
  rootId: string | null;
  steps: WorkflowStep[];
}

/** Where a new step goes: below `parentId` on its output `key`, or first (parentId null). */
export interface Slot {
  parentId: string | null;
  key: string;
}

export const ROOT_SLOT: Slot = { parentId: null, key: "next" };

export function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// --- step types ----------------------------------------------------------------

export type StepGroup = "messages" | "timing" | "logic" | "actions";

export const GROUP_LABEL: Record<StepGroup, string> = {
  messages: "Messages",
  timing: "Timing",
  logic: "Logic",
  actions: "Actions",
};

export const STEP_INFO: Record<StepType, { label: string; group: StepGroup; help: string }> = {
  email: { label: "Send email", group: "messages", help: "A message from this workflow's sender." },
  notify: { label: "Notify a team member", group: "messages", help: "An email to someone on your team about this person." },
  wait: { label: "Wait", group: "timing", help: "For a time, until a day or date, or until they open or click." },
  branch: { label: "If/else", group: "logic", help: "Two paths, by tags, fields, segments or activity." },
  split: { label: "Random split", group: "logic", help: "Send people down paths by percentage, for A/B tests." },
  goal: { label: "Goal", group: "logic", help: "People who meet it jump here from anywhere above." },
  goto: { label: "Go to step", group: "logic", help: "Jump to another step of this workflow." },
  end: { label: "End", group: "logic", help: "They leave the workflow here." },
  tag: { label: "Add or remove a tag", group: "actions", help: "Change the person's tags." },
  list: { label: "Add to or remove from a list", group: "actions", help: "Change which lists they are on." },
  field: { label: "Update a field", group: "actions", help: "Set or clear a merge field." },
  webhook: { label: "Send a webhook", group: "actions", help: "Tell another system, with a signed POST." },
  workflow: { label: "Start another workflow", group: "actions", help: "Start another workflow, or move them to it." },
};

export const STEP_ORDER: StepType[] = ["email", "notify", "wait", "branch", "split", "goal", "goto", "end", "tag", "list", "field", "webhook", "workflow"];

export function defaultConfig<T extends StepType>(type: T): StepConfigs[T] {
  const configs: StepConfigs = {
    email: { subject: "", preheader: "", html: "", text: "", design: null },
    wait: { kind: "duration", amount: 1, unit: "days" },
    branch: { match: "all", conditions: [{ field: "tag", op: "has", value: "" }] },
    split: {
      paths: [
        { key: "a", label: "A", percent: 50 },
        { key: "b", label: "B", percent: 50 },
      ],
    },
    goal: { match: "all", conditions: [{ field: "tag", op: "has", value: "" }], ifNotMet: "continue" },
    end: {},
    tag: { action: "add", tag: "" },
    list: { action: "add", listId: "" },
    field: { key: "", value: "" },
    webhook: { url: "https://", allowInternal: false },
    notify: { to: "", subject: "", message: "{{ email }} reached this step of the workflow." },
    workflow: { workflowId: "", mode: "start" },
    goto: { stepId: "" },
  };
  return structuredClone(configs[type]) as StepConfigs[T];
}

export function makeStep<T extends StepType>(type: T, id = newId()): WorkflowStep<T> {
  const config = defaultConfig(type);
  const step = { id, type, name: "", config, next: {} } as WorkflowStep<T>;
  step.next = Object.fromEntries(outputsOf(step).map((k) => [k, null]));
  return step;
}

/** The outputs of a step, in display order. */
export function outputsOf(step: Pick<WorkflowStep, "type" | "config">): string[] {
  switch (step.type) {
    case "branch":
      return ["yes", "no"];
    case "wait":
      return (step.config as WaitConfig).kind === "activity" ? ["yes", "no"] : ["next"];
    case "split":
      return ((step.config as StepConfigs["split"]).paths ?? []).map((p) => p.key);
    case "end":
    case "goto":
      return [];
    case "workflow":
      return (step.config as StepConfigs["workflow"]).mode === "move" ? [] : ["next"];
    default:
      return ["next"];
  }
}

/** A step with one output called "next": the kind that can be moved up and down a path. */
export function isLinear(step: Pick<WorkflowStep, "type" | "config">): boolean {
  const outputs = outputsOf(step);
  return outputs.length === 1 && outputs[0] === "next";
}

/** Words on the connector below a step for one output; empty for a plain "next". */
export function outputLabel(step: Pick<WorkflowStep, "type" | "config">, key: string): string {
  if (key === "next") return "";
  if (step.type === "wait") {
    const activity = (step.config as Extract<WaitConfig, { kind: "activity" }>).activity === "click" ? "Clicked" : "Opened";
    return key === "yes" ? activity : `Not ${activity.toLowerCase()}`;
  }
  if (key === "yes") return "Yes";
  if (key === "no") return "No";
  if (step.type === "split") {
    const path = (step.config as StepConfigs["split"]).paths.find((p) => p.key === key);
    return path ? `${path.label || key.toUpperCase()} · ${path.percent}%` : key.toUpperCase();
  }
  return key;
}

// --- reading the tree -------------------------------------------------------------

export function stepMap(graph: Graph): Map<string, WorkflowStep> {
  return new Map(graph.steps.map((s) => [s.id, s]));
}

/** The slot a step hangs from, or null when it is not attached. */
export function slotOf(graph: Graph, id: string): Slot | null {
  if (graph.rootId === id) return ROOT_SLOT;
  for (const s of graph.steps) {
    for (const [key, child] of Object.entries(s.next)) if (child === id) return { parentId: s.id, key };
  }
  return null;
}

export function childAt(graph: Graph, slot: Slot): string | null {
  if (slot.parentId === null) return graph.rootId;
  return graph.steps.find((s) => s.id === slot.parentId)?.next[slot.key] ?? null;
}

function setSlot(graph: Graph, slot: Slot, child: string | null): Graph {
  if (slot.parentId === null) return { ...graph, rootId: child };
  return {
    ...graph,
    steps: graph.steps.map((s) => (s.id === slot.parentId ? { ...s, next: { ...s.next, [slot.key]: child } } : s)),
  };
}

/** The step and every step below it, in depth-first order. */
export function subtreeIds(graph: Graph, id: string): string[] {
  const map = stepMap(graph);
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (current: string | null) => {
    if (!current || seen.has(current)) return;
    const step = map.get(current);
    if (!step) return;
    seen.add(current);
    out.push(current);
    for (const key of outputsOf(step)) walk(step.next[key] ?? null);
  };
  walk(id);
  return out;
}

/** Steps above a step on its path, from the first step down (not including it). */
export function ancestorIds(graph: Graph, id: string): string[] {
  const out: string[] = [];
  let slot = slotOf(graph, id);
  const seen = new Set<string>([id]);
  while (slot && slot.parentId !== null && !seen.has(slot.parentId)) {
    seen.add(slot.parentId);
    out.unshift(slot.parentId);
    slot = slotOf(graph, slot.parentId);
  }
  return out;
}

/** Steps in reading order: depth first from the first step, outputs left to right. */
export function orderedSteps(graph: Graph): WorkflowStep[] {
  const map = stepMap(graph);
  return graph.rootId ? subtreeIds(graph, graph.rootId).map((id) => map.get(id) as WorkflowStep) : [];
}

/** "Step 3" style numbers in reading order, for labels and pickers. */
export function stepNumbers(graph: Graph): Map<string, number> {
  return new Map(orderedSteps(graph).map((s, i) => [s.id, i + 1]));
}

// --- edits -------------------------------------------------------------------------

/** Puts `step` into `slot`; whatever was there continues from the step's first output. */
export function insertStep(graph: Graph, slot: Slot, step: WorkflowStep): Graph {
  const below = childAt(graph, slot);
  const outputs = outputsOf(step);
  const next: Record<string, string | null> = Object.fromEntries(outputs.map((k) => [k, null]));
  // A step with no outputs (end, go to) cannot carry what was below: it stays only when the slot was empty.
  if (outputs.length > 0 && outputs[0]) next[outputs[0]] = below;
  let out: Graph = { ...graph, steps: [...graph.steps, { ...step, next }] };
  out = setSlot(out, slot, step.id);
  if (outputs.length === 0 && below) out = removeIds(out, subtreeIds(graph, below));
  return out;
}

function removeIds(graph: Graph, ids: string[]): Graph {
  const gone = new Set(ids);
  return {
    rootId: graph.rootId && gone.has(graph.rootId) ? null : graph.rootId,
    steps: graph.steps
      .filter((s) => !gone.has(s.id))
      .map((s) => {
        const next = { ...s.next };
        let changed = false;
        for (const [k, v] of Object.entries(next)) {
          if (v && gone.has(v)) {
            next[k] = null;
            changed = true;
          }
        }
        return changed ? { ...s, next } : s;
      }),
  };
}

/**
 * Deletes a step. A step with one output is taken out and the path closes
 * up. For a step with several outputs, `keep` names the output whose steps
 * move up into its place; the others are deleted with it. Without `keep`
 * everything below goes too.
 */
export function deleteStep(graph: Graph, id: string, keep?: string): Graph {
  const step = graph.steps.find((s) => s.id === id);
  const slot = slotOf(graph, id);
  if (!step || !slot) return graph;
  const outputs = outputsOf(step);
  const kept = outputs.length === 1 ? (step.next[outputs[0] as string] ?? null) : keep !== undefined ? (step.next[keep] ?? null) : null;
  const doomed = new Set(subtreeIds(graph, id));
  if (kept) for (const k of subtreeIds(graph, kept)) doomed.delete(k);
  let out = setSlot(graph, slot, kept);
  out = removeIds(out, [...doomed]);
  return out;
}

/** Deletes a step and everything below it. */
export function deleteSubtree(graph: Graph, id: string): Graph {
  const slot = slotOf(graph, id);
  if (!slot) return graph;
  return removeIds(setSlot(graph, slot, null), subtreeIds(graph, id));
}

/** How many steps a delete would remove in total. */
export function deleteCount(graph: Graph, id: string, keep?: string): number {
  return graph.steps.length - deleteStep(graph, id, keep).steps.length;
}

/** A copy of one step (new id, same settings) right below it. */
export function duplicateStep(graph: Graph, id: string): { graph: Graph; id: string | null } {
  const step = graph.steps.find((s) => s.id === id);
  if (!step) return { graph, id: null };
  const outputs = outputsOf(step);
  if (outputs.length === 0) return { graph, id: null };
  const copy: WorkflowStep = { ...structuredClone(step), id: newId(), next: {} };
  return { graph: insertStep(graph, { parentId: id, key: outputs[0] as string }, copy), id: copy.id };
}

/** Steps copied with everything below them, ready to paste. */
export interface Clipboard {
  rootId: string;
  steps: WorkflowStep[];
}

export function copySubtree(graph: Graph, id: string): Clipboard | null {
  const ids = subtreeIds(graph, id);
  if (ids.length === 0) return null;
  const map = stepMap(graph);
  return { rootId: id, steps: ids.map((x) => structuredClone(map.get(x) as WorkflowStep)) };
}

/**
 * Pastes copied steps into a slot with new ids. Whatever was in the slot
 * continues from the copy's first open output; references inside the copy
 * (go to, activity) point at the copied steps.
 */
export function pasteSubtree(graph: Graph, slot: Slot, clip: Clipboard): { graph: Graph; id: string | null } {
  if (graph.steps.length + clip.steps.length > MAX_STEPS) return { graph, id: null };
  const ids = new Map(clip.steps.map((s) => [s.id, newId()]));
  const remap = (value: string | null | undefined): string | null => (value ? (ids.get(value) ?? value) : null);
  const copies = clip.steps.map((s) => {
    const next = Object.fromEntries(Object.entries(s.next).map(([k, v]) => [k, v && ids.has(v) ? (ids.get(v) as string) : null]));
    return { ...s, id: ids.get(s.id) as string, config: remapConfig(s, remap), next } as WorkflowStep;
  });
  const below = childAt(graph, slot);
  const newRoot = ids.get(clip.rootId) as string;
  let out: Graph = { ...graph, steps: [...graph.steps, ...copies] };
  out = setSlot(out, slot, newRoot);
  if (below) {
    const open = firstOpenSlot(out, newRoot);
    if (open) out = setSlot(out, open, below);
    else out = removeIds(out, subtreeIds(graph, below));
  }
  return { graph: out, id: newRoot };
}

function remapConfig(step: WorkflowStep, remap: (v: string | null | undefined) => string | null): WorkflowStep["config"] {
  const config = structuredClone(step.config) as unknown as Record<string, unknown>;
  if (step.type === "goto" || (step.type === "wait" && config.kind === "activity")) config.stepId = remap(config.stepId as string) ?? "";
  if (step.type === "branch" || step.type === "goal") {
    config.conditions = (config.conditions as WorkflowCondition[]).map((c) =>
      c.field === "activity" ? { ...c, stepId: remap(c.stepId) ?? "" } : c,
    );
  }
  return config as unknown as WorkflowStep["config"];
}

/** The first empty output below a step, depth first. */
export function firstOpenSlot(graph: Graph, id: string): Slot | null {
  const map = stepMap(graph);
  const seen = new Set<string>();
  const walk = (current: string): Slot | null => {
    if (seen.has(current)) return null;
    seen.add(current);
    const step = map.get(current);
    if (!step) return null;
    for (const key of outputsOf(step)) {
      const child = step.next[key] ?? null;
      if (!child) return { parentId: current, key };
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(id);
}

/** Whether a step can move up or down its path. */
export function canMove(graph: Graph, id: string, direction: "up" | "down"): boolean {
  const step = graph.steps.find((s) => s.id === id);
  if (!step || !isLinear(step)) return false;
  if (direction === "down") {
    const below = step.next.next ? graph.steps.find((s) => s.id === step.next.next) : undefined;
    // A step that ends the path (end, go to, move) stays last.
    return Boolean(below && outputsOf(below).length > 0);
  }
  const slot = slotOf(graph, id);
  return Boolean(slot && slot.parentId !== null);
}

/**
 * Moves a one-output step past its neighbour. Down: past the step below it
 * (into that step's first output when it has several). Up: above the step
 * above it (which then continues straight from where this step was).
 */
export function moveStep(graph: Graph, id: string, direction: "up" | "down"): Graph {
  if (!canMove(graph, id, direction)) return graph;
  const map = stepMap(graph);
  const step = map.get(id) as WorkflowStep;
  const slot = slotOf(graph, id) as Slot;
  if (direction === "down") {
    const belowId = step.next.next as string;
    const below = map.get(belowId) as WorkflowStep;
    const key = outputsOf(below)[0] as string;
    let out = setSlot(graph, slot, belowId);
    const afterBelow = below.next[key] ?? null;
    out = setSlot(out, { parentId: belowId, key }, id);
    out = setSlot(out, { parentId: id, key: "next" }, afterBelow);
    return out;
  }
  const parentId = slot.parentId as string;
  const parentSlot = slotOf(graph, parentId) as Slot;
  const after = step.next.next ?? null;
  let out = setSlot(graph, parentSlot, id);
  out = setSlot(out, slot, after);
  out = setSlot(out, { parentId: id, key: "next" }, parentId);
  return out;
}

// --- dragging a step to another place ---------------------------------------------

/** Whether a step can be dropped on a "+" (slot): fine, nowhere new (its own place), or refused with a reason. */
export type MoveCheck = { kind: "ok" } | { kind: "same" } | { kind: "refused"; reason: string };

/**
 * A step with several paths (if/else, random split, wait until they open
 * or click) moves together with everything below it. Any other step moves
 * on its own and the path it leaves closes up, as with Move up and Move down.
 */
export function movesWithSubtree(step: Pick<WorkflowStep, "type" | "config">): boolean {
  return outputsOf(step).length > 1;
}

/** Whether dropping step `id` on `slot` works, before changing anything. */
export function checkMove(graph: Graph, id: string, slot: Slot): MoveCheck {
  const step = graph.steps.find((s) => s.id === id);
  const from = slotOf(graph, id);
  if (!step || !from) return { kind: "refused", reason: "That step is no longer in the workflow." };
  if (slot.parentId !== null && !graph.steps.some((s) => s.id === slot.parentId)) return { kind: "refused", reason: "That place is no longer in the workflow." };
  if (slot.parentId === from.parentId && slot.key === from.key) return { kind: "same" };
  const outputs = outputsOf(step);
  if (movesWithSubtree(step)) {
    if (slot.parentId !== null && subtreeIds(graph, id).includes(slot.parentId)) {
      return { kind: "refused", reason: `${STEP_INFO[step.type].label} steps move with the steps below them, so they can't go inside their own paths.` };
    }
    const below = childAt(graph, slot);
    if (below && !firstOpenSlot(graph, id)) {
      return { kind: "refused", reason: "Every path below this step already ends, so the steps after this point would have nowhere to go. Drop it where a path ends." };
    }
    return { kind: "ok" };
  }
  // On its own: dropping it just below itself changes nothing.
  if (slot.parentId === id) return { kind: "same" };
  // End, go to and "move to another workflow" finish a path, so they only go where a path ends.
  if (outputs.length === 0 && childAt(graph, slot)) return { kind: "refused", reason: `${STEP_INFO[step.type].label} finishes a path, so it can only go where a path ends.` };
  return { kind: "ok" };
}

/**
 * Moves step `id` to `slot` (a "+" on the canvas, also in another path).
 * A one-output step moves on its own: its old path closes up and whatever
 * was in the slot continues after it. A step with several paths moves with
 * everything below it: its old place becomes the end of that path, and
 * whatever was in the slot continues from the moved steps' first open path.
 * Returns the new graph, or why the move is refused (the graph unchanged).
 */
export function moveToSlot(graph: Graph, id: string, slot: Slot): { graph: Graph; problem: string | null } {
  const check = checkMove(graph, id, slot);
  if (check.kind === "same") return { graph, problem: null };
  if (check.kind === "refused") return { graph, problem: check.reason };
  const step = graph.steps.find((s) => s.id === id) as WorkflowStep;
  const from = slotOf(graph, id) as Slot;
  let out: Graph;
  if (movesWithSubtree(step)) {
    out = setSlot(graph, from, null);
    const below = childAt(out, slot);
    out = setSlot(out, slot, id);
    if (below) {
      const open = firstOpenSlot(out, id);
      if (!open) return { graph, problem: "Every path below this step already ends. Drop it where a path ends." };
      out = setSlot(out, open, below);
    }
  } else {
    const key = outputsOf(step)[0];
    const after = key ? (step.next[key] ?? null) : null;
    // Take it out: the path closes up.
    out = setSlot(graph, from, after);
    if (key) out = setSlot(out, { parentId: id, key }, null);
    const below = childAt(out, slot);
    out = setSlot(out, slot, id);
    if (key) out = setSlot(out, { parentId: id, key }, below);
    else if (below) return { graph, problem: `${STEP_INFO[step.type].label} finishes a path, so it can only go where a path ends.` };
  }
  const broken = structureProblem(out);
  if (broken) return { graph, problem: `That move would break the workflow: ${broken}` };
  return { graph: out, problem: null };
}

/**
 * Changes a step's settings. When its outputs change (a wait becomes
 * "until they open", a split loses a path), the first output keeps what
 * was below the old first output and steps on outputs that are gone are
 * deleted.
 */
export function updateStep(graph: Graph, id: string, patch: Partial<Pick<WorkflowStep, "name" | "config">>): Graph {
  const step = graph.steps.find((s) => s.id === id);
  if (!step) return graph;
  const updated = { ...step, ...patch } as WorkflowStep;
  const before = outputsOf(step);
  const after = outputsOf(updated);
  if (before.join() === after.join()) return { ...graph, steps: graph.steps.map((s) => (s.id === id ? updated : s)) };
  const next: Record<string, string | null> = Object.fromEntries(after.map((k) => [k, step.next[k] ?? null]));
  const firstBefore = before[0];
  const firstAfter = after[0];
  if (firstAfter && firstBefore && !(firstAfter in step.next)) next[firstAfter] = step.next[firstBefore] ?? null;
  const keptChildren = new Set(Object.values(next).filter(Boolean));
  const dropped = Object.values(step.next).filter((child): child is string => Boolean(child) && !keptChildren.has(child));
  let out: Graph = { ...graph, steps: graph.steps.map((s) => (s.id === id ? { ...updated, next } : s)) };
  for (const child of dropped) out = removeIds(out, subtreeIds(graph, child));
  return out;
}

/** Steps a settings change would delete because an output goes away. */
export function droppedByUpdate(graph: Graph, id: string, config: WorkflowStep["config"]): number {
  const step = graph.steps.find((s) => s.id === id);
  if (!step) return 0;
  return graph.steps.length - updateStep(graph, id, { config }).steps.length;
}

// --- checks ----------------------------------------------------------------------

/** What is wrong with the shape of the tree, or null. The API refuses to save such a graph. */
export function structureProblem(graph: Graph): string | null {
  if (graph.steps.length > MAX_STEPS) return `A workflow has at most ${MAX_STEPS} steps.`;
  const ids = new Set<string>();
  for (const s of graph.steps) {
    if (!UUID_RE.test(s.id)) return "A step has an id that is not a UUID.";
    if (ids.has(s.id)) return "Two steps have the same id.";
    ids.add(s.id);
  }
  if (graph.rootId !== null && !ids.has(graph.rootId)) return "The first step does not exist.";
  if (graph.rootId === null && graph.steps.length > 0) return "Some steps are not connected to the trigger.";
  const parents = new Map<string, number>();
  for (const s of graph.steps) {
    const outputs = outputsOf(s);
    const keys = Object.keys(s.next);
    if (keys.length !== outputs.length || outputs.some((k) => !(k in s.next))) return "A step's paths do not match its type.";
    for (const child of Object.values(s.next)) {
      if (child === null) continue;
      if (!ids.has(child)) return "A step leads to a step that does not exist.";
      if (child === graph.rootId) return "The first step cannot also come after another step.";
      parents.set(child, (parents.get(child) ?? 0) + 1);
    }
  }
  if ([...parents.values()].some((n) => n > 1)) return "A step can only follow one other step.";
  const reached = graph.rootId ? new Set(subtreeIds(graph, graph.rootId)) : new Set<string>();
  if (reached.size !== graph.steps.length) return "Some steps are not connected to the trigger, or loop back on themselves.";
  return null;
}

export interface CheckContext {
  /** The workflow has a sending domain and a sender address. */
  canSend?: boolean;
  listId?: string;
  /** Lists of the workflow's organisation, when known. */
  listIds?: string[];
  /** Domains of the organisation, for team notifications, when known. */
  orgDomains?: string[];
  /** Other workflows of the organisation, when known. */
  workflowIds?: string[];
  workflowId?: string;
}

export function triggerProblems(trigger: WorkflowTrigger): string[] {
  const out: string[] = [];
  switch (trigger.type) {
    case "tag_added":
      if (!trigger.tag?.trim()) out.push("Choose the tag that starts the workflow.");
      else if (trigger.tag.trim().length > 50) out.push("Tag names are at most 50 characters.");
      break;
    case "field_changed":
      if (!FIELD_KEY_RE.test(trigger.field ?? "")) out.push("Choose the field to watch.");
      break;
    case "date":
      if (!FIELD_KEY_RE.test(trigger.dateField ?? "")) out.push("Choose the field that holds the date.");
      if (!CLOCK_RE.test(trigger.time ?? "")) out.push("Choose the time of day, such as 09:00.");
      if (Math.abs(trigger.offsetDays ?? 0) > 365) out.push("Choose at most 365 days before or after.");
      break;
    case "event":
      if (!EVENT_NAME_RE.test(trigger.eventName ?? "")) out.push("Enter the event name: letters, digits, dots, dashes or underscores.");
      break;
    default:
      break;
  }
  return out;
}

function conditionsProblems(config: ConditionConfig, graph: Graph, stepId: string): string[] {
  if (!config.conditions || config.conditions.length === 0) return ["Add at least one condition."];
  const out: string[] = [];
  config.conditions.forEach((c, i) => {
    const problem = workflowConditionProblem(c, graph, stepId);
    if (problem) out.push(`Condition ${i + 1}: ${problem}`);
  });
  return out;
}

/** An email step above `stepId` on its path, or a message saying what is wrong. */
function earlierEmailProblem(graph: Graph, stepId: string, refId: string): string | null {
  if (!refId) return "Choose an email step above this one.";
  const ref = graph.steps.find((s) => s.id === refId);
  if (!ref || ref.type !== "email") return "Choose an email step above this one.";
  if (!ancestorIds(graph, stepId).includes(refId)) return "The email must be above this step on the same path.";
  return null;
}

export function workflowConditionProblem(c: WorkflowCondition, graph: Graph, stepId: string): string | null {
  if (c.field === "event") {
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(c.key ?? "")) return "Enter the event property's name.";
    if (c.op === "is_empty" || c.op === "is_not_empty") return null;
    return (c.value ?? "").trim() ? null : "Enter the text to compare with.";
  }
  if (c.field === "activity") return earlierEmailProblem(graph, stepId, c.stepId);
  return conditionProblem(c as SegmentCondition);
}

function waitProblems(config: WaitConfig, graph: Graph, stepId: string): string[] {
  switch (config.kind) {
    case "duration": {
      const minutes = durationMinutes(config.amount, config.unit);
      if (!Number.isInteger(config.amount) || minutes < 1) return ["Wait at least one minute."];
      if (minutes > 366 * 1440) return ["Wait at most 366 days."];
      return [];
    }
    case "weekday":
      return CLOCK_RE.test(config.time) ? [] : ["Choose the time of day, such as 09:00."];
    case "date": {
      const out: string[] = [];
      if (!FIELD_KEY_RE.test(config.field)) out.push("Choose the field that holds the date.");
      if (!CLOCK_RE.test(config.time)) out.push("Choose the time of day, such as 09:00.");
      if (Math.abs(config.offsetDays) > 365) out.push("Choose at most 365 days before or after.");
      return out;
    }
    case "activity": {
      const out: string[] = [];
      const ref = earlierEmailProblem(graph, stepId, config.stepId);
      if (ref) out.push(ref);
      if (!Number.isInteger(config.maxDays) || config.maxDays < 1 || config.maxDays > 90) out.push("Wait from 1 to 90 days at most.");
      return out;
    }
  }
}

/** Problems with one step, in plain words. The API makes the same checks. */
export function stepProblems(step: WorkflowStep, graph: Graph, ctx: CheckContext = {}): string[] {
  switch (step.type) {
    case "email": {
      const c = step.config as EmailConfig;
      const out: string[] = [];
      if (!c.subject.trim()) out.push("This email has no subject.");
      if (!c.html.trim() && !c.text.trim()) out.push("This email has no message.");
      if (ctx.canSend === false) out.push("Choose a sending domain and sender address in Settings.");
      return out;
    }
    case "wait":
      return waitProblems(step.config as WaitConfig, graph, step.id);
    case "branch":
      return conditionsProblems(step.config as ConditionConfig, graph, step.id);
    case "goal":
      return conditionsProblems(step.config as GoalConfig, graph, step.id);
    case "split": {
      const paths = (step.config as StepConfigs["split"]).paths;
      if (paths.length < 2 || paths.length > 4) return ["Use 2 to 4 paths."];
      if (paths.some((p) => !Number.isInteger(p.percent) || p.percent < 1 || p.percent > 99)) return ["Give each path 1 to 99 percent."];
      const total = paths.reduce((sum, p) => sum + p.percent, 0);
      return total === 100 ? [] : [`The paths add up to ${total}%. Make them add up to 100%.`];
    }
    case "tag": {
      const tag = (step.config as StepConfigs["tag"]).tag.trim();
      return !tag ? ["Enter the tag's name."] : tag.length > 50 ? ["Tag names are at most 50 characters."] : [];
    }
    case "list": {
      const c = step.config as StepConfigs["list"];
      if (!c.listId) return ["Choose a list."];
      if (ctx.listIds && !ctx.listIds.includes(c.listId)) return ["Choose one of this organisation's lists."];
      if (c.action === "add" && ctx.listId && c.listId === ctx.listId) return ["Everyone in this workflow is already on its list. Choose another list."];
      return [];
    }
    case "field": {
      const c = step.config as StepConfigs["field"];
      if (!FIELD_KEY_RE.test(c.key)) return ["Enter the field's name: letters, digits, _ or -, starting with a letter."];
      return c.value.length > 500 ? ["Keep the value under 500 characters."] : [];
    }
    case "webhook": {
      const url = (step.config as StepConfigs["webhook"]).url.trim();
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" || !parsed.hostname) return ["Enter a web address that starts with https://."];
        if (parsed.username || parsed.password) return ["Leave the user name and password out of the address."];
      } catch {
        return ["Enter a web address that starts with https://."];
      }
      return [];
    }
    case "notify": {
      const c = step.config as StepConfigs["notify"];
      const out: string[] = [];
      const to = c.to.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) out.push("Enter the team member's email address.");
      else if (ctx.orgDomains && !ctx.orgDomains.some((d) => to.endsWith(`@${d.toLowerCase()}`)))
        out.push("Notifications go only to addresses on this organisation's own domains.");
      if (!c.subject.trim()) out.push("Give the notification a subject.");
      return out;
    }
    case "workflow": {
      const c = step.config as StepConfigs["workflow"];
      if (!c.workflowId) return ["Choose the workflow to start."];
      if (ctx.workflowId && c.workflowId === ctx.workflowId) return ["Choose another workflow, not this one."];
      if (ctx.workflowIds && !ctx.workflowIds.includes(c.workflowId)) return ["Choose a workflow of this organisation."];
      return [];
    }
    case "goto": {
      const target = (step.config as StepConfigs["goto"]).stepId;
      if (!target || target === step.id || !graph.steps.some((s) => s.id === target)) return ["Choose another step to go to."];
      return [];
    }
    case "end":
      return [];
  }
}

/** Every problem, with the step it belongs to: what the API returns as `problems`. */
export function graphProblems(graph: Graph, trigger: WorkflowTrigger, ctx: CheckContext = {}): GraphProblem[] {
  const out: GraphProblem[] = triggerProblems(trigger).map((message) => ({ stepId: null, message }));
  if (graph.steps.length === 0) out.push({ stepId: null, message: "Add at least one step." });
  for (const step of orderedSteps(graph)) for (const message of stepProblems(step, graph, ctx)) out.push({ stepId: step.id, message });
  return out;
}

// --- words ------------------------------------------------------------------------

export const TRIGGER_LABEL: Record<TriggerType, string> = {
  list_join: "Joins the list",
  tag_added: "Gets a tag",
  field_changed: "A field changes",
  link_clicked: "Clicks a link in a campaign",
  campaign_opened: "Opens a campaign",
  date: "A date in a field",
  event: "An event from your app",
  manual: "Added by hand",
};

export const TRIGGER_HELP: Record<TriggerType, string> = {
  list_join: "Someone becomes subscribed to the list: they confirm the sign-up form, or are added by hand or through the API.",
  tag_added: "Someone on the list gets a tag, by hand, by import, through the API or from another workflow.",
  field_changed: "A merge field of someone on the list changes, or becomes a value you choose.",
  link_clicked: "Someone on the list clicks a link in a campaign. Needs click counting on the campaign.",
  campaign_opened: "Someone on the list opens a campaign. Opens are an estimate: many mail apps block or preload the image that counts them.",
  date: "A date in a field comes round, such as a birthday or a renewal date.",
  event: "Your app posts an event, such as signed_up or order_paid, to POST /campaign-events with an API token.",
  manual: "You add people from a subscriber or a segment with “Add these people to a workflow”.",
};

/** The trigger in a sentence, such as "Gets the tag customer". */
export function describeTrigger(trigger: WorkflowTrigger, names: { list?: string; campaign?: (id: string) => string | undefined } = {}): string {
  switch (trigger.type) {
    case "list_join":
      return `Joins ${names.list ?? "the list"}${trigger.includeImports ? ", imports included" : ""}`;
    case "tag_added":
      return trigger.tag ? `Gets the tag ${trigger.tag}` : "Gets a tag";
    case "field_changed":
      if (!trigger.field) return "A field changes";
      return trigger.value ? `${trigger.field} becomes ${trigger.value}` : `${trigger.field} changes`;
    case "link_clicked": {
      const campaign = trigger.campaignId ? (names.campaign?.(trigger.campaignId) ?? "a chosen campaign") : "any campaign";
      return `Clicks ${trigger.url ? `a link containing “${trigger.url}”` : "a link"} in ${campaign}`;
    }
    case "campaign_opened":
      return `Opens ${trigger.campaignId ? (names.campaign?.(trigger.campaignId) ?? "a chosen campaign") : "any campaign"}`;
    case "date": {
      const offset = trigger.offsetDays ?? 0;
      const when = offset === 0 ? "On" : offset < 0 ? `${plural(-offset, "day")} before` : `${plural(offset, "day")} after`;
      return `${when} the date in ${trigger.dateField || "a field"}${trigger.repeat === "once" ? "" : ", every year"}${trigger.time ? `, at ${trigger.time}` : ""}`;
    }
    case "event":
      return trigger.eventName ? `The event ${trigger.eventName} is posted` : "An event is posted";
    case "manual":
      return "Added by hand";
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const UNIT_MINUTES: Record<DurationUnit, number> = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };

export function durationMinutes(amount: number, unit: DurationUnit): number {
  return Math.round(amount) * (UNIT_MINUTES[unit] ?? 1);
}

export function durationLabel(amount: number, unit: DurationUnit): string {
  return plural(amount, unit.slice(0, -1), unit);
}

export const WEEKDAYS: { value: number; short: string; label: string }[] = [
  { value: 1, short: "Mon", label: "Monday" },
  { value: 2, short: "Tue", label: "Tuesday" },
  { value: 3, short: "Wed", label: "Wednesday" },
  { value: 4, short: "Thu", label: "Thursday" },
  { value: 5, short: "Fri", label: "Friday" },
  { value: 6, short: "Sat", label: "Saturday" },
  { value: 0, short: "Sun", label: "Sunday" },
];

function daysText(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.length === 7) return "any day";
  if (sorted.join() === "1,2,3,4,5") return "a weekday";
  if (sorted.join() === "0,6") return "the weekend";
  return sorted.map((d) => WEEKDAYS.find((w) => w.value === d)?.label ?? "").join(" or ");
}

export interface SummaryNames {
  step?: (id: string) => string | undefined;
  list?: (id: string) => string | undefined;
  workflow?: (id: string) => string | undefined;
}

/** One line about what a step does, for its card. */
export function describeStep(step: WorkflowStep, names: SummaryNames = {}): string {
  const c = step.config as unknown as Record<string, unknown>;
  switch (step.type) {
    case "email":
      return (c.subject as string)?.trim() || "No subject yet";
    case "wait": {
      const w = step.config as WaitConfig;
      if (w.kind === "duration") return `Wait ${durationLabel(w.amount, w.unit)}`;
      if (w.kind === "weekday") return `Wait until ${daysText(w.days)} at ${w.time}`;
      if (w.kind === "date") {
        const when = w.offsetDays === 0 ? "the date" : w.offsetDays < 0 ? `${plural(-w.offsetDays, "day")} before the date` : `${plural(w.offsetDays, "day")} after the date`;
        return `Wait until ${when} in ${w.field || "a field"}, ${w.time}`;
      }
      const email = names.step?.(w.stepId) ?? "an earlier email";
      return `Wait until they ${w.activity === "click" ? "click" : "open"} ${email}, at most ${plural(w.maxDays, "day")}`;
    }
    case "branch":
    case "goal": {
      const cfg = step.config as ConditionConfig;
      const text = cfg.conditions.map((x) => describeWorkflowCondition(x, names)).join(cfg.match === "all" ? " and " : " or ");
      return step.type === "goal" ? `Goal: ${text || "no condition yet"}` : text || "No condition yet";
    }
    case "split":
      return (step.config as StepConfigs["split"]).paths.map((p) => `${p.label || p.key.toUpperCase()} ${p.percent}%`).join(" · ");
    case "end":
      return "They leave the workflow";
    case "tag": {
      const t = step.config as StepConfigs["tag"];
      return t.tag ? `${t.action === "add" ? "Add" : "Remove"} the tag ${t.tag}` : "No tag chosen yet";
    }
    case "list": {
      const l = step.config as StepConfigs["list"];
      const name = (l.listId && names.list?.(l.listId)) || "a list";
      return l.action === "add" ? `Add to ${name}` : l.action === "remove" ? `Remove from ${name}` : `Unsubscribe from ${name}`;
    }
    case "field": {
      const f = step.config as StepConfigs["field"];
      if (!f.key) return "No field chosen yet";
      return f.value ? `Set ${f.key} to ${f.value}` : `Clear ${f.key}`;
    }
    case "webhook":
      return `POST to ${hostOf((step.config as StepConfigs["webhook"]).url)}`;
    case "notify": {
      const n = step.config as StepConfigs["notify"];
      return n.to ? `Email ${n.to}` : "No address yet";
    }
    case "workflow": {
      const w = step.config as StepConfigs["workflow"];
      const name = (w.workflowId && names.workflow?.(w.workflowId)) || "another workflow";
      return w.mode === "move" ? `Move to ${name}` : `Start ${name}`;
    }
    case "goto": {
      const target = (step.config as StepConfigs["goto"]).stepId;
      return target ? `Go to ${names.step?.(target) ?? "another step"}` : "No step chosen yet";
    }
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || "an address";
  } catch {
    return "an address";
  }
}

export function describeWorkflowCondition(c: WorkflowCondition, names: SummaryNames = {}): string {
  if (c.field === "event") {
    const op = { is: "is", is_not: "is not", contains: "contains", is_empty: "is empty", is_not_empty: "is not empty" }[c.op] ?? c.op;
    return `event ${c.key || "property"} ${op}${c.op === "is_empty" || c.op === "is_not_empty" ? "" : ` ${c.value ?? ""}`}`;
  }
  if (c.field === "activity") {
    const email = names.step?.(c.stepId) ?? "an earlier email";
    const verb = { opened: "opened", not_opened: "did not open", clicked: "clicked", not_clicked: "did not click" }[c.op];
    return `${verb} ${email}${c.value && c.op.endsWith("clicked") ? ` (links containing “${c.value}”)` : ""}`;
  }
  const text = describeCondition(c as SegmentCondition);
  return text.charAt(0).toLowerCase() + text.slice(1);
}

export const EXIT_REASON_LABEL: Record<ExitReason, string> = {
  "": "Finished",
  ended: "Reached an end step",
  goal: "Reached a goal",
  moved: "Moved to another workflow",
  unsubscribed: "Unsubscribed",
  bounced: "Address bounced",
  complained: "Reported spam",
  suppressed: "On the suppression list",
  removed: "Removed from the list",
  left_segment: "Left the segment",
  turned_off: "Workflow turned off",
  removed_by_admin: "Removed by an administrator",
  loop_limit: "Passed the same step too often",
};

export function exitReasonLabel(reason: string): string {
  return EXIT_REASON_LABEL[reason as ExitReason] ?? reason;
}

/** Problems with a sending window as typed, or null when it can be saved. */
export function checkWindow(start: string, end: string, timeZone: string): string | null {
  if (!CLOCK_RE.test(start) || !CLOCK_RE.test(end)) return "Use times such as 09:00 and 17:00.";
  const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
  if (minutes(end) - minutes(start) < 15) return "The window must close at least 15 minutes after it opens, on the same day.";
  if (!timeZone.trim()) return "Choose a time zone.";
  return null;
}

/** Time zones the browser knows, with the one given first if it is missing. */
export function timeZones(current?: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const all = intl.supportedValuesOf ? intl.supportedValuesOf("timeZone") : ["UTC", "Europe/London", "America/New_York"];
  const list = all.includes("UTC") ? all : ["UTC", ...all];
  return current && !list.includes(current) ? [current, ...list] : list;
}

export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Email steps above a step on its path: what activity waits and conditions may look at. */
export function earlierEmails(graph: Graph, stepId: string | null): WorkflowStep[] {
  if (!stepId) return [];
  const map = stepMap(graph);
  return ancestorIds(graph, stepId)
    .map((id) => map.get(id) as WorkflowStep)
    .filter((s) => s.type === "email");
}

/** Split paths with new percentages spread evenly, the first paths taking any remainder. */
export function evenPaths(count: number): StepConfigs["split"]["paths"] {
  const n = Math.min(4, Math.max(2, count));
  const base = Math.floor(100 / n);
  return Array.from({ length: n }, (_v, i) => {
    const key = String.fromCharCode(97 + i);
    return { key, label: key.toUpperCase(), percent: base + (i < 100 - base * n ? 1 : 0) };
  });
}
