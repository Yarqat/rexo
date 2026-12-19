"use client";

import {
  ArrowDown,
  ArrowUp,
  BellRing,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleStop,
  ClipboardPaste,
  Clock,
  Copy,
  CopyPlus,
  CornerUpLeft,
  Flag,
  GitBranch,
  GripVertical,
  ListPlus,
  LogOut,
  Mail,
  Maximize2,
  PenLine,
  Plus,
  Redo2,
  Save,
  Split,
  Tag,
  Trash2,
  TriangleAlert,
  Undo2,
  Webhook,
  Workflow as WorkflowIcon,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import type { GraphProblem, StepStats, StepType, Workflow, WorkflowStep, WorkflowTrigger } from "@/lib/api/workflows-types";
import { formatCount } from "@/lib/format";
import { useAction } from "@/lib/hooks";
import {
  type CheckContext,
  type Clipboard,
  type Graph,
  GROUP_LABEL,
  MAX_STEPS,
  STEP_INFO,
  STEP_ORDER,
  type Slot,
  ROOT_SLOT,
  type StepGroup,
  canMove,
  checkMove,
  childAt,
  copySubtree,
  deleteCount,
  deleteStep,
  describeStep,
  describeTrigger,
  duplicateStep,
  graphProblems,
  insertStep,
  makeStep,
  moveStep,
  moveToSlot,
  movesWithSubtree,
  outputLabel,
  outputsOf,
  pasteSubtree,
  stepMap,
  stepNumbers,
  subtreeIds,
  updateStep,
} from "@/lib/workflows";
import { Dialog } from "../../dialog";
import { useToast } from "../../toast";
import { Button, FormError, IconButton, Notice, cx, type Tone } from "../../ui";
import { type EditorContext, StepEditor, TriggerEditor } from "./step-editor";

interface Doc {
  trigger: WorkflowTrigger;
  graph: Graph;
}

type Selection = "trigger" | string | null;

const STEP_ICON: Record<StepType, LucideIcon> = {
  email: Mail,
  notify: BellRing,
  wait: Clock,
  branch: GitBranch,
  split: Split,
  goal: Flag,
  goto: CornerUpLeft,
  end: CircleStop,
  tag: Tag,
  list: ListPlus,
  field: PenLine,
  webhook: Webhook,
  workflow: WorkflowIcon,
};

const GROUP_TONE: Record<StepGroup, Tone> = { messages: "brand", timing: "sky", logic: "violet", actions: "mint" };
const TONE_CLASS: Record<string, string> = {
  brand: "bg-brand-tint text-brand-text",
  sky: "bg-sky-tint text-sky",
  violet: "bg-violet-tint text-violet",
  mint: "bg-mint-tint text-mint",
  neutral: "bg-blush text-muted",
};

const ZOOMS = [0.4, 0.5, 0.6, 0.75, 0.9, 1, 1.15, 1.3];

/** True on screens at least `px` wide; false while rendering on the server. */
function useWide(px: number): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      const query = window.matchMedia(`(min-width: ${px}px)`);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    [px],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(`(min-width: ${px}px)`).matches,
    () => true,
  );
}

// --- shared state for the canvas -----------------------------------------------------

interface Flow {
  graph: Graph;
  map: Map<string, WorkflowStep>;
  numbers: Map<string, number>;
  selected: Selection;
  select: (id: Selection) => void;
  editable: boolean;
  collapsed: Set<string>;
  toggleCollapse: (id: string) => void;
  menu: string | null;
  setMenu: (key: string | null) => void;
  insert: (slot: Slot, type: StepType) => void;
  paste: (slot: Slot) => void;
  clipboard: Clipboard | null;
  problems: Map<string, string[]>;
  stats: Record<string, StepStats>;
  showStats: boolean;
  names: { step: (id: string) => string | undefined; list: (id: string) => string | undefined; workflow: (id: string) => string | undefined };
  act: (action: "up" | "down" | "duplicate" | "copy" | "delete", id: string) => void;
  /** The step being dragged, if any, and the steps that move with it. */
  dragging: string | null;
  draggedIds: Set<string>;
  setDragging: (id: string | null) => void;
  /** The "+" the dragged step is over (slotKey). */
  dropKey: string | null;
  setDropKey: (key: string | null) => void;
  moveTo: (id: string, slot: Slot) => void;
}

const FlowContext = createContext<Flow | null>(null);

function useFlow(): Flow {
  const flow = useContext(FlowContext);
  if (!flow) throw new Error("useFlow outside the builder");
  return flow;
}

const slotKey = (slot: Slot) => `${slot.parentId ?? "root"}:${slot.key}`;

function docOf(workflow: Workflow): Doc {
  return { trigger: workflow.trigger, graph: { rootId: workflow.rootId, steps: workflow.steps } };
}

// --- the builder ---------------------------------------------------------------------

export function WorkflowBuilder({
  workflow,
  onSaved,
  onReload,
  active,
  lists,
  workflows,
  canAllowInternal,
  internalAllowed,
}: {
  workflow: Workflow;
  onSaved: (workflow: Workflow) => void;
  /** Loads the workflow again, dropping unsaved changes. */
  onReload: () => void;
  /** The Builder tab is showing (keyboard shortcuts only then). */
  active: boolean;
  lists: { id: string; name: string }[];
  workflows: { id: string; name: string; status: string }[];
  canAllowInternal: boolean;
  internalAllowed: boolean;
}) {
  const toast = useToast();
  const wide = useWide(640);
  const large = useWide(1280);
  const editable = wide;
  // The saved version the edits started from. A newer version from a reload replaces it only while nothing is changed here.
  const [synced, setSynced] = useState(() => ({ version: workflow.version, doc: docOf(workflow) }));
  const [doc, setDoc] = useState<Doc>(synced.doc);
  const initial = synced.doc;
  if (workflow.version !== synced.version && doc === synced.doc) {
    const fresh = docOf(workflow);
    setSynced({ version: workflow.version, doc: fresh });
    setDoc(fresh);
  }
  const [past, setPast] = useState<Doc[]>([]);
  const [future, setFuture] = useState<Doc[]>([]);
  // "#step-<id>" (or "#trigger") in the address opens that step, for links from reports and problem lists.
  const [selected, setSelected] = useState<Selection>(() => {
    const hash = typeof window === "undefined" ? "" : window.location.hash;
    return hash === "#trigger" ? "trigger" : hash.startsWith("#step-") ? hash.slice(6) : null;
  });
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [zoom, setZoom] = useState(1);
  const [deleting, setDeleting] = useState<WorkflowStep | null>(null);
  const [conflict, setConflict] = useState(false);
  const [dragging, setDraggingState] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const save = useAction(api.workflows.saveGraph);
  const dirty = doc !== initial;
  const { graph, trigger } = doc;

  /** Applies an edit. Edits with the same `coalesce` key within a moment (typing) make one undo step. */
  const apply = useCallback(
    (next: Doc, coalesce?: string) => {
      if (next === doc) return;
      const now = Date.now();
      const same = coalesce && lastEdit.current?.key === coalesce && now - lastEdit.current.at < 1500;
      if (!same) setPast((p) => [...p.slice(-49), doc]);
      lastEdit.current = coalesce ? { key: coalesce, at: now } : null;
      setFuture([]);
      setDoc(next);
    },
    [doc],
  );

  const undo = useCallback(() => {
    const previous = past.at(-1);
    if (!previous) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [doc, ...f]);
    setDoc(previous);
    lastEdit.current = null;
  }, [past, doc]);

  const redo = useCallback(() => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast((p) => [...p, doc]);
    setDoc(next);
    lastEdit.current = null;
  }, [future, doc]);

  const setGraph = useCallback((g: Graph, coalesce?: string) => apply({ ...doc, graph: g }, coalesce), [apply, doc]);

  const map = useMemo(() => stepMap(graph), [graph]);
  const numbers = useMemo(() => stepNumbers(graph), [graph]);
  const listName = useCallback((id: string) => lists.find((l) => l.id === id)?.name, [lists]);
  const workflowName = useCallback((id: string) => workflows.find((w) => w.id === id)?.name, [workflows]);
  const stepLabel = useCallback(
    (id: string) => {
      const step = map.get(id);
      if (!step) return "a deleted step";
      const text = step.name || describeStep(step, { list: listName, workflow: workflowName });
      return `Step ${numbers.get(id) ?? "?"}: ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
    },
    [map, numbers, listName, workflowName],
  );

  const check: CheckContext = useMemo(
    () => ({
      canSend: Boolean(workflow.sendingDomainId && workflow.fromLocalPart),
      listId: workflow.listId,
      listIds: lists.length ? lists.map((l) => l.id) : undefined,
      workflowIds: workflows.length ? workflows.map((w) => w.id) : undefined,
      workflowId: workflow.id,
    }),
    [workflow, lists, workflows],
  );

  const problemList: GraphProblem[] = useMemo(() => {
    const local = graphProblems(graph, trigger, check);
    if (dirty) return local;
    const seen = new Set(local.map((p) => `${p.stepId}:${p.message}`));
    return [...local, ...workflow.problems.filter((p) => !seen.has(`${p.stepId}:${p.message}`))];
  }, [graph, trigger, check, dirty, workflow.problems]);

  const problems = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const p of problemList) {
      const key = p.stepId ?? "trigger";
      out.set(key, [...(out.get(key) ?? []), p.message]);
    }
    return out;
  }, [problemList]);

  const showStats = Object.values(workflow.stats).some((s) => s.entered > 0 || s.waiting > 0);

  const insert = useCallback(
    (slot: Slot, type: StepType) => {
      if (graph.steps.length >= MAX_STEPS) {
        toast(`A workflow has at most ${MAX_STEPS} steps.`, "error");
        return;
      }
      const step = makeStep(type);
      setGraph(insertStep(graph, slot, step));
      setSelected(step.id);
      setMenu(null);
    },
    [graph, setGraph, toast],
  );

  const paste = useCallback(
    (slot: Slot) => {
      if (!clipboard) return;
      const result = pasteSubtree(graph, slot, clipboard);
      if (!result.id) {
        toast(`That would make more than ${MAX_STEPS} steps.`, "error");
        return;
      }
      setGraph(result.graph);
      setSelected(result.id);
      setMenu(null);
    },
    [clipboard, graph, setGraph, toast],
  );

  const removeStep = useCallback(
    (step: WorkflowStep) => {
      const outputs = outputsOf(step);
      const filled = outputs.filter((k) => step.next[k]);
      if (outputs.length > 1 && filled.length > 0) {
        setDeleting(step);
        return;
      }
      setGraph(deleteStep(graph, step.id));
      setSelected(null);
    },
    [graph, setGraph],
  );

  const act = useCallback(
    (action: "up" | "down" | "duplicate" | "copy" | "delete", id: string) => {
      const step = map.get(id);
      if (!step) return;
      if (action === "up" || action === "down") setGraph(moveStep(graph, id, action));
      if (action === "duplicate") {
        const result = duplicateStep(graph, id);
        if (result.id) {
          setGraph(result.graph);
          setSelected(result.id);
        }
      }
      if (action === "copy") {
        const clip = copySubtree(graph, id);
        if (clip) {
          setClipboard(clip);
          toast(`Copied ${clip.steps.length === 1 ? "the step" : `${clip.steps.length} steps`}. Use + and “Paste” to put the copy somewhere.`);
        }
      }
      if (action === "delete") removeStep(step);
    },
    [map, graph, setGraph, toast, removeStep],
  );

  const setDragging = useCallback((id: string | null) => {
    setDraggingState(id);
    setDropKey(null);
    if (id) setMenu(null);
  }, []);

  /** Drops a dragged step on a "+": one undo step; a refused drop says why and changes nothing. */
  const moveTo = useCallback(
    (id: string, slot: Slot) => {
      const result = moveToSlot(graph, id, slot);
      if (result.problem) {
        toast(result.problem, "error");
        return;
      }
      if (result.graph === graph) return;
      setGraph(result.graph);
      setSelected(id);
    },
    [graph, setGraph, toast],
  );

  const draggedIds = useMemo(() => {
    const step = dragging ? map.get(dragging) : undefined;
    if (!step) return new Set<string>();
    return new Set(movesWithSubtree(step) ? subtreeIds(graph, step.id) : [step.id]);
  }, [dragging, map, graph]);

  const doSave = useCallback(async () => {
    if (!dirty || save.busy) return;
    const result = await save.run(workflow.id, { version: synced.version, trigger, rootId: graph.rootId, steps: graph.steps });
    if (result.ok) {
      // The server's copy (with HTML rendered from designs) becomes the saved state; undo still steps back through the edits.
      const saved = docOf(result.value);
      setSynced({ version: result.value.version, doc: saved });
      setDoc(saved);
      toast("The workflow was saved.");
      onSaved(result.value);
    } else if (result.error.code === "workflow_changed") {
      setConflict(true);
    }
  }, [dirty, save, workflow.id, synced.version, trigger, graph, toast, onSaved]);

  // Keyboard: undo, redo, save, delete, escape.
  useEffect(() => {
    if (!active || !editable) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void doSave();
        return;
      }
      if (typing) return;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if (event.key === "Escape") {
        setMenu(null);
        setSelected(null);
      } else if ((event.key === "Delete" || event.key === "Backspace") && selected && selected !== "trigger") {
        const step = map.get(selected);
        if (step) {
          event.preventDefault();
          removeStep(step);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, editable, doSave, undo, redo, selected, map, removeStep]);

  // Warn before leaving the page with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // Ctrl or Cmd with the wheel zooms; the plain wheel scrolls.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((z) => {
        const next = Math.min(1.3, Math.max(0.4, z * (event.deltaY > 0 ? 0.9 : 1.1)));
        return Math.round(next * 100) / 100;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // A step chosen from outside the canvas (a link, the problem list, a go-to marker) is brought into view.
  useEffect(() => {
    if (!selected || selected === "trigger") return;
    const view = viewport.current;
    const card = view?.querySelector(`[data-step="${CSS.escape(selected)}"]`);
    if (!view || !card) return;
    // Scrolls the canvas only, never the page.
    const v = view.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    if (c.top < v.top || c.bottom > v.bottom) view.scrollBy({ top: c.top - v.top - 48, behavior: "smooth" });
    if (c.left < v.left || c.right > v.right) view.scrollBy({ left: c.left + c.width / 2 - (v.left + v.width / 2), behavior: "smooth" });
  }, [selected]);

  // Start with the trigger in the middle of the view when the tree is wider than it.
  useEffect(() => {
    const view = viewport.current;
    if (view && view.scrollWidth > view.clientWidth) view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
  }, [active]);

  const fit = useCallback(() => {
    const view = viewport.current;
    const inner = content.current?.firstElementChild;
    if (!view || !inner) return;
    // The tree's drawn size at this zoom, back to its natural size, plus the canvas padding.
    const box = inner.getBoundingClientRect();
    const width = box.width / zoom + 80;
    const height = box.height / zoom + 128;
    const next = Math.min(1, (view.clientWidth - 16) / width, (view.clientHeight - 16) / height);
    setZoom(Math.max(0.4, Math.round(next * 100) / 100));
    view.scrollTo({ left: 0, top: 0 });
  }, [zoom]);

  const stepZoom = (direction: 1 | -1) => {
    const index = ZOOMS.findIndex((z) => z >= zoom - 0.001);
    const at = index === -1 ? ZOOMS.length - 1 : index;
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, at + direction))] ?? 1;
    setZoom(next);
  };

  // Dragging the background pans the canvas.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    dragged.current = false;
    if (event.button !== 0 || event.pointerType === "touch" || !target.closest("[data-pan]") || target.closest("button, a, input, [role=button], [data-no-pan]")) return;
    const view = viewport.current;
    if (!view) return;
    drag.current = { x: event.clientX, y: event.clientY, left: view.scrollLeft, top: view.scrollTop };
    view.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const view = viewport.current;
    if (!drag.current || !view) return;
    if (Math.abs(event.clientX - drag.current.x) + Math.abs(event.clientY - drag.current.y) > 4) dragged.current = true;
    view.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
    view.scrollTop = drag.current.top - (event.clientY - drag.current.y);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    viewport.current?.releasePointerCapture?.(event.pointerId);
  };

  const flow: Flow = {
    graph,
    map,
    numbers,
    selected,
    select: (id) => {
      setSelected(id);
      setMenu(null);
    },
    editable,
    collapsed,
    toggleCollapse: (id) =>
      setCollapsed((c) => {
        const next = new Set(c);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    menu,
    setMenu,
    insert,
    paste,
    clipboard,
    problems,
    stats: workflow.stats,
    showStats,
    names: { step: (id) => (numbers.has(id) ? `step ${numbers.get(id)}` : undefined), list: listName, workflow: workflowName },
    act,
    dragging,
    draggedIds,
    setDragging,
    dropKey,
    setDropKey,
    moveTo,
  };
  const draggedStep = dragging ? map.get(dragging) : undefined;

  const ctx: EditorContext = {
    workflow,
    graph,
    trigger,
    check,
    stepLabel,
    lists,
    workflows,
    canAllowInternal,
    internalAllowed,
  };

  const selectedStep = selected && selected !== "trigger" ? map.get(selected) : undefined;
  const panelOpen = selected === "trigger" || Boolean(selectedStep);

  const panel = (
    <BuilderPanel
      selected={selected}
      step={selectedStep}
      ctx={ctx}
      editable={editable}
      problems={problemList}
      onSelect={setSelected}
      onClose={() => setSelected(null)}
      onTrigger={(t) => apply({ ...doc, trigger: t }, "trigger")}
      onStep={(id, patch) => setGraph(updateStep(graph, id, patch), `step:${id}`)}
      onDelete={(step) => removeStep(step)}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      {conflict ? (
        <Notice tone="warn" icon={CircleAlert} title="Someone else saved this workflow in the meantime">
          <p>Your changes were not saved. Load their version to carry on; your changes since your last save will be lost.</p>
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={onReload}>
              Load the latest version
            </Button>
          </div>
        </Notice>
      ) : null}
      {!editable ? <Notice tone="sky">This is a read-only view. Open the workflow on a larger screen to change it.</Notice> : null}
      <FormError error={save.error && save.error.code !== "workflow_changed" ? save.error : undefined} />

      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Builder tools">
        {editable ? (
          <>
            <IconButton icon={Undo2} label="Undo (Ctrl+Z)" disabled={past.length === 0} onClick={undo} />
            <IconButton icon={Redo2} label="Redo (Ctrl+Shift+Z)" disabled={future.length === 0} onClick={redo} />
            <span className="mx-1 h-6 w-px bg-line" aria-hidden />
          </>
        ) : null}
        <IconButton icon={ZoomOut} label="Zoom out" disabled={zoom <= 0.4} onClick={() => stepZoom(-1)} />
        <button type="button" className="min-w-14 rounded-full px-2 py-1 text-sm font-semibold tabular-nums hover:bg-blush" onClick={() => setZoom(1)} title="Back to 100%">
          {Math.round(zoom * 100)}%
        </button>
        <IconButton icon={ZoomIn} label="Zoom in" disabled={zoom >= 1.3} onClick={() => stepZoom(1)} />
        <IconButton icon={Maximize2} label="Fit the whole workflow" onClick={fit} />
        {collapsed.size > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => setCollapsed(new Set())}>
            Show all paths
          </Button>
        ) : null}
        {clipboard && editable ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-blush py-1 pl-3 pr-1 text-xs text-muted">
            {clipboard.steps.length === 1 ? "1 step copied" : `${clipboard.steps.length} steps copied`}
            <button type="button" aria-label="Forget the copied steps" className="grid size-6 place-items-center rounded-full hover:bg-surface" onClick={() => setClipboard(null)}>
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ) : null}
        {editable ? (
          <div className="ml-auto flex items-center gap-2">
            {dirty ? (
              <>
                <span className="text-sm font-semibold text-warn" role="status">
                  Unsaved changes
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPast((p) => [...p, doc]);
                    setDoc(initial);
                    setFuture([]);
                  }}
                >
                  Discard
                </Button>
              </>
            ) : (
              <span className="text-sm text-muted" role="status">
                All changes saved
              </span>
            )}
            <Button icon={Save} size="sm" busy={save.busy} disabled={!dirty} onClick={() => void doSave()}>
              Save
            </Button>
          </div>
        ) : null}
      </div>
      {workflow.status !== "draft" && dirty && problemList.length > 0 ? (
        <Notice tone="warn" icon={TriangleAlert}>
          This workflow is on, so it can only be saved without problems. Fix the steps marked on the canvas first.
        </Notice>
      ) : null}

      <div className={cx("grid min-w-0 gap-4", large && panelOpen ? "grid-cols-[minmax(0,1fr)_25rem]" : "grid-cols-[minmax(0,1fr)]")}>
        <FlowContext.Provider value={flow}>
          <div className="relative min-w-0">
          {draggedStep ? (
            <p
              role="status"
              className="pointer-events-none absolute left-1/2 top-3 z-20 max-w-[90%] -translate-x-1/2 rounded-full border border-brand/40 bg-surface px-4 py-1.5 text-center text-sm font-semibold text-brand-text shadow-md"
            >
              Moving step {numbers.get(draggedStep.id)}
              {movesWithSubtree(draggedStep) ? " with the steps below it" : ""}. Drop it on a highlighted +, or press Esc to cancel.
            </p>
          ) : null}
          <div
            ref={viewport}
            data-pan
            className="relative h-[72vh] min-h-[26rem] cursor-grab touch-pan-x touch-pan-y overflow-auto rounded-2xl border border-line bg-blush active:cursor-grabbing"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onClick={(event) => {
              if (dragged.current) return;
              if (event.target === event.currentTarget || (event.target as HTMLElement).hasAttribute("data-pan")) {
                setSelected(null);
                setMenu(null);
              }
            }}
          >
            {/* w-max with mx-auto (not justify-center) so a workflow wider than the view can still be scrolled to its left edge. */}
            <div ref={content} data-pan className="flex w-max px-10 pb-24 pt-8" style={{ zoom, minWidth: `${100 / zoom}%` }}>
              <div data-pan className="mx-auto flex flex-col items-center">
                <TriggerCard trigger={trigger} listName={workflow.listName} />
                <PathView slot={ROOT_SLOT} />
              </div>
            </div>
          </div>
          </div>
        </FlowContext.Provider>
        {large && panelOpen ? <aside className="max-h-[72vh] overflow-y-auto rounded-2xl border border-line bg-surface">{panel}</aside> : null}
      </div>
      {!large && panelOpen ? (
        <div className="fixed inset-0 z-40 flex justify-end bg-ink/20" onClick={(e) => e.target === e.currentTarget && setSelected(null)}>
          <aside className="h-full w-full max-w-md overflow-y-auto border-l border-line bg-surface shadow-xl" aria-label="Step settings">
            {panel}
          </aside>
        </div>
      ) : null}
      {large && !panelOpen && problemList.length > 0 && editable ? (
        <ProblemList problems={problemList} stepLabel={stepLabel} onSelect={setSelected} />
      ) : null}

      <DeleteDialog
        step={deleting}
        graph={graph}
        onClose={() => setDeleting(null)}
        onDelete={(keep) => {
          if (!deleting) return;
          setGraph(deleteStep(graph, deleting.id, keep));
          setDeleting(null);
          setSelected(null);
        }}
      />
    </div>
  );
}

// --- canvas pieces -----------------------------------------------------------------

function TriggerCard({ trigger, listName }: { trigger: WorkflowTrigger; listName: string }) {
  const flow = useFlow();
  const problems = flow.problems.get("trigger") ?? [];
  const selected = flow.selected === "trigger";
  return (
    <div
      role="button"
      tabIndex={0}
      data-no-pan
      aria-pressed={selected}
      onClick={() => flow.select("trigger")}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), flow.select("trigger"))}
      className={cx(
        "w-64 cursor-pointer rounded-2xl border-2 bg-surface p-3 text-left shadow-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand",
        selected ? "border-brand" : "border-ink/70 hover:border-brand",
      )}
    >
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-lg bg-ink text-bg" aria-hidden>
          <Zap className="size-4" />
        </span>
        <span className="label text-[0.6875rem] text-muted">Trigger</span>
        {problems.length ? <ProblemBadge count={problems.length} /> : null}
      </div>
      <p className="mt-2 text-sm font-semibold">{describeTrigger(trigger, { list: listName })}</p>
    </div>
  );
}

function ProblemBadge({ count }: { count: number }) {
  return (
    <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-warn-tint px-2 py-0.5 text-[0.6875rem] font-semibold text-warn" title={`${count} to fix`}>
      <TriangleAlert className="size-3" aria-hidden />
      {count}
      <span className="sr-only"> to fix</span>
    </span>
  );
}

function Line({ className }: { className?: string }) {
  return <div className={cx("w-0.5 bg-line-strong", className)} aria-hidden />;
}

/** A connector with a + to insert a step, then what hangs from the slot. */
function PathView({ slot }: { slot: Slot }) {
  const flow = useFlow();
  const child = childAt(flow.graph, slot);
  const step = child ? flow.map.get(child) : undefined;
  return (
    <div className="flex flex-col items-center">
      <Connector slot={slot} />
      {step ? <NodeView step={step} /> : <PathEnd />}
    </div>
  );
}

function Connector({ slot }: { slot: Slot }) {
  const flow = useFlow();
  const key = slotKey(slot);
  const open = flow.menu === key;
  if (!flow.editable) return <Line className="h-8" />;
  if (flow.dragging) return <DropTarget slot={slot} dragging={flow.dragging} />;
  return (
    <div className="relative flex flex-col items-center">
      <Line className="h-4" />
      <button
        type="button"
        data-no-pan
        aria-label="Add a step here"
        aria-expanded={open}
        title="Add a step here"
        onClick={() => flow.setMenu(open ? null : key)}
        className={cx(
          "grid size-7 place-items-center rounded-full border bg-surface text-muted shadow-sm transition-colors hover:border-brand hover:text-brand-text",
          open ? "border-brand text-brand-text" : "border-line-strong",
        )}
      >
        <Plus className="size-4" aria-hidden />
      </button>
      <Line className="h-4" />
      {open ? <InsertMenu slot={slot} /> : null}
    </div>
  );
}

/**
 * A "+" while a step is dragged: where it can go is highlighted, the one
 * under the pointer most of all; where it can't go says why. Same size as
 * the "+" so nothing shifts under the pointer.
 */
function DropTarget({ slot, dragging }: { slot: Slot; dragging: string }) {
  const flow = useFlow();
  const key = slotKey(slot);
  const check = checkMove(flow.graph, dragging, slot);
  const over = flow.dropKey === key;
  const ok = check.kind === "ok";
  const onOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (ok) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    } else event.dataTransfer.dropEffect = "none";
    if (!over) flow.setDropKey(key);
  };
  return (
    <div
      data-no-pan
      data-drop-target={ok ? "ok" : check.kind}
      className="relative flex w-44 flex-col items-center"
      onDragEnter={onOver}
      onDragOver={onOver}
      onDragLeave={(event) => {
        if (over && !event.currentTarget.contains(event.relatedTarget as Node | null)) flow.setDropKey(null);
      }}
      onDrop={(event) => {
        event.preventDefault();
        flow.setDragging(null);
        if (ok) flow.moveTo(dragging, slot);
      }}
    >
      <Line className={cx("h-4", ok && over && "bg-brand")} />
      {ok ? (
        <span
          className={cx(
            "flex h-7 items-center justify-center gap-1 rounded-full border-2 text-xs font-semibold transition-all",
            over ? "w-36 border-brand bg-brand text-white shadow-md" : "w-7 border-dashed border-brand bg-brand-tint text-brand-text",
          )}
        >
          <Plus className="size-4 shrink-0" aria-hidden />
          {over ? "Move here" : <span className="sr-only">Move here</span>}
        </span>
      ) : (
        <span className={cx("grid size-7 place-items-center rounded-full border border-line-strong bg-surface text-muted", check.kind === "refused" ? "opacity-40" : "opacity-60")}>
          <Plus className="size-4" aria-hidden />
        </span>
      )}
      <Line className={cx("h-4", ok && over && "bg-brand")} />
      {over && check.kind === "refused" ? (
        <span role="status" className="pointer-events-none absolute left-[calc(50%+1.25rem)] top-1/2 z-30 w-60 -translate-y-1/2 rounded-xl bg-ink px-3 py-2 text-xs text-bg shadow-lg">
          {check.reason}
        </span>
      ) : null}
    </div>
  );
}

function InsertMenu({ slot }: { slot: Slot }) {
  const flow = useFlow();
  const ref = useRef<HTMLDivElement>(null);
  const occupied = childAt(flow.graph, slot) !== null;
  const setMenu = flow.setMenu;
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node) && !(event.target as HTMLElement).closest("[aria-label='Add a step here']")) setMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [setMenu]);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, []);
  const groups: StepGroup[] = ["messages", "timing", "logic", "actions"];
  return (
    <div
      ref={ref}
      data-no-pan
      role="menu"
      aria-label="Add a step"
      onKeyDown={(e) => e.key === "Escape" && flow.setMenu(null)}
      className="absolute left-1/2 top-[calc(50%+1rem)] z-30 w-[19rem] -translate-x-1/2 rounded-2xl border border-line bg-surface p-2 shadow-xl"
    >
      {flow.clipboard ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => flow.paste(slot)}
          className="mb-1 flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm font-semibold hover:bg-blush"
        >
          <ClipboardPaste className="size-4 text-brand-text" aria-hidden />
          Paste {flow.clipboard.steps.length === 1 ? "the copied step" : `${flow.clipboard.steps.length} copied steps`}
        </button>
      ) : null}
      {groups.map((group) => (
        <div key={group} className="py-1">
          <p className="label px-2.5 pb-1 text-[0.625rem] text-muted">{GROUP_LABEL[group]}</p>
          <div className="grid grid-cols-1">
            {STEP_ORDER.filter((t) => STEP_INFO[t].group === group).map((type) => {
              const Icon = STEP_ICON[type];
              const ends = type === "end" || type === "goto";
              const disabled = ends && occupied;
              return (
                <button
                  key={type}
                  type="button"
                  role="menuitem"
                  disabled={disabled}
                  title={disabled ? "Only at the end of a path" : STEP_INFO[type].help}
                  onClick={() => flow.insert(slot, type)}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-sm hover:bg-blush disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className={cx("grid size-6 shrink-0 place-items-center rounded-md", TONE_CLASS[type === "end" ? "neutral" : GROUP_TONE[group]])} aria-hidden>
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block font-medium">{STEP_INFO[type].label}</span>
                    {disabled ? <span className="block text-xs text-muted">Only at the end of a path</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function PathEnd() {
  return (
    <div className="flex flex-col items-center gap-1" aria-label="End of this path">
      <span className="size-2.5 rounded-full border-2 border-line-strong bg-surface" aria-hidden />
      <span className="text-[0.6875rem] text-muted">Finished</span>
    </div>
  );
}

function NodeView({ step }: { step: WorkflowStep }) {
  const flow = useFlow();
  const outputs = outputsOf(step);
  const collapsed = flow.collapsed.has(step.id);
  return (
    <div className="flex flex-col items-center">
      <StepCard step={step} />
      {outputs.length === 0 ? (
        <Terminal step={step} />
      ) : outputs.length === 1 ? (
        <PathView slot={{ parentId: step.id, key: outputs[0] as string }} />
      ) : collapsed ? (
        <div className="flex flex-col items-center">
          <Line className="h-5" />
          <button
            type="button"
            data-no-pan
            onClick={() => flow.toggleCollapse(step.id)}
            className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-xs font-semibold hover:border-brand"
          >
            <ChevronRight className="size-3.5" aria-hidden />
            {subtreeIds(flow.graph, step.id).length - 1} steps on {outputs.length} paths hidden
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center">
          <Line className="h-4" />
          <div className="flex items-start">
            {outputs.map((key, i) => (
              <div key={key} className="relative flex flex-col items-center px-4">
                <span
                  className="absolute top-0 h-0.5 bg-line-strong"
                  style={{ left: i === 0 ? "50%" : 0, right: i === outputs.length - 1 ? "50%" : 0 }}
                  aria-hidden
                />
                <Line className="h-3" />
                <span className="rounded-full border border-line-strong bg-surface px-2.5 py-0.5 text-[0.6875rem] font-semibold text-ink">{outputLabel(step, key)}</span>
                <PathView slot={{ parentId: step.id, key }} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Terminal({ step }: { step: WorkflowStep }) {
  const flow = useFlow();
  if (step.type === "goto") {
    const target = (step.config as { stepId: string }).stepId;
    return (
      <div className="flex flex-col items-center">
        <Line className="h-4" />
        <button
          type="button"
          data-no-pan
          disabled={!flow.map.has(target)}
          onClick={() => flow.select(target)}
          className="inline-flex items-center gap-1.5 rounded-full border border-violet/40 bg-violet-tint px-3 py-1 text-xs font-semibold text-violet disabled:opacity-60"
        >
          <CornerUpLeft className="size-3.5" aria-hidden />
          {flow.map.has(target) ? `Continues at step ${flow.numbers.get(target)}` : "No step chosen"}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center">
      <Line className="h-4" />
      <span className="inline-flex items-center gap-1.5 rounded-full bg-ink px-3 py-1 text-xs font-semibold text-bg">
        <LogOut className="size-3.5" aria-hidden />
        {step.type === "workflow" ? "Leaves for the other workflow" : "Leaves the workflow"}
      </span>
    </div>
  );
}

function StepCard({ step }: { step: WorkflowStep }) {
  const flow = useFlow();
  const info = STEP_INFO[step.type];
  const Icon = STEP_ICON[step.type];
  const selected = flow.selected === step.id;
  const problems = flow.problems.get(step.id) ?? [];
  const summary = describeStep(step, flow.names);
  const stats = flow.stats[step.id];
  const outputs = outputsOf(step);
  const tone = step.type === "end" ? "neutral" : GROUP_TONE[info.group];
  const moving = flow.draggedIds.has(step.id);
  return (
    <div
      className={cx(
        "w-64 rounded-2xl border bg-surface text-left shadow-sm transition-colors",
        selected ? "border-brand ring-2 ring-brand/25" : problems.length ? "border-warn/60" : "border-line-strong hover:border-ink/40",
        flow.editable && "cursor-grab active:cursor-grabbing",
        moving && "opacity-50",
      )}
      data-no-pan
      data-step={step.id}
      draggable={flow.editable}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Some browsers only start a drag with data attached.
        event.dataTransfer.setData("application/x-rexo-workflow-step", step.id);
        // After the browser has taken its picture of the card: changing the page during dragstart can cancel the drag.
        window.setTimeout(() => flow.setDragging(step.id), 0);
      }}
      onDragEnd={() => window.setTimeout(() => flow.setDragging(null), 0)}
    >
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`Step ${flow.numbers.get(step.id)}: ${info.label}. ${summary}${problems.length ? `. ${problems.length} to fix` : ""}`}
        onClick={() => flow.select(step.id)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), flow.select(step.id))}
        className="cursor-pointer rounded-2xl p-3 outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        <div className="flex items-center gap-2">
          <span className={cx("grid size-7 shrink-0 place-items-center rounded-lg", TONE_CLASS[tone])} aria-hidden>
            <Icon className="size-4" />
          </span>
          <span className="label min-w-0 truncate text-[0.6875rem] text-muted">
            {flow.numbers.get(step.id)}. {info.label}
          </span>
          {problems.length ? <ProblemBadge count={problems.length} /> : null}
          {flow.editable ? (
            <span className={cx("text-muted/70", problems.length ? "" : "ml-auto")} title={movesWithSubtree(step) ? "Drag to move, with the steps below it" : "Drag to move"} aria-hidden>
              <GripVertical className="size-4" />
            </span>
          ) : null}
        </div>
        <p className="mt-2 line-clamp-2 break-words text-sm font-semibold">{step.name || summary}</p>
        {step.name ? <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted">{summary}</p> : null}
        {flow.showStats && stats ? <CardStats stats={stats} email={step.type === "email"} /> : null}
      </div>
      {selected && flow.editable ? (
        <div className="flex items-center gap-0.5 border-t border-line px-1.5 py-1">
          <IconButton icon={ArrowUp} label="Move up" className="size-8" disabled={!canMove(flow.graph, step.id, "up")} onClick={() => flow.act("up", step.id)} />
          <IconButton icon={ArrowDown} label="Move down" className="size-8" disabled={!canMove(flow.graph, step.id, "down")} onClick={() => flow.act("down", step.id)} />
          <IconButton icon={CopyPlus} label="Duplicate this step" className="size-8" disabled={outputs.length === 0} onClick={() => flow.act("duplicate", step.id)} />
          <IconButton icon={Copy} label="Copy with the steps below" className="size-8" onClick={() => flow.act("copy", step.id)} />
          {outputs.length > 1 ? (
            <IconButton icon={ChevronDown} label="Hide the paths below" className="size-8" onClick={() => flow.toggleCollapse(step.id)} />
          ) : null}
          <IconButton icon={Trash2} label="Delete" className="ml-auto size-8" onClick={() => flow.act("delete", step.id)} />
        </div>
      ) : null}
    </div>
  );
}

function CardStats({ stats, email }: { stats: StepStats; email: boolean }) {
  const items: { label: string; value: string }[] = [
    { label: "here now", value: formatCount(stats.waiting) },
    { label: "entered", value: formatCount(stats.entered) },
  ];
  if (email) {
    items.push({ label: "sent", value: formatCount(stats.sent) });
    if (stats.opened !== null) items.push({ label: "opened", value: formatCount(stats.opened) });
    if (stats.clicked !== null) items.push({ label: "clicked", value: formatCount(stats.clicked) });
  }
  return (
    <dl className="mt-2.5 grid grid-cols-3 gap-x-2 gap-y-1 border-t border-line pt-2">
      {items.map((i) => (
        <div key={i.label} className="min-w-0">
          <dd className="text-sm font-semibold tabular-nums">{i.value}</dd>
          <dt className="truncate text-[0.625rem] text-muted">{i.label}</dt>
        </div>
      ))}
    </dl>
  );
}

// --- side panel -----------------------------------------------------------------

function BuilderPanel({
  selected,
  step,
  ctx,
  editable,
  problems,
  onSelect,
  onClose,
  onTrigger,
  onStep,
  onDelete,
}: {
  selected: Selection;
  step: WorkflowStep | undefined;
  ctx: EditorContext;
  editable: boolean;
  problems: GraphProblem[];
  onSelect: (id: Selection) => void;
  onClose: () => void;
  onTrigger: (t: WorkflowTrigger) => void;
  onStep: (id: string, patch: Partial<Pick<WorkflowStep, "name" | "config">>) => void;
  onDelete: (step: WorkflowStep) => void;
}) {
  const title = selected === "trigger" ? "Trigger" : step ? `${ctx.stepLabel(step.id).split(":")[0]}: ${STEP_INFO[step.type].label}` : "";
  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-surface px-5 py-3.5">
        <h2 className="heading min-w-0 flex-1 truncate text-base">{title}</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      <div className="p-5">
        {!editable ? (
          <ReadOnly selected={selected} step={step} ctx={ctx} problems={problems} />
        ) : selected === "trigger" ? (
          <TriggerEditor trigger={ctx.trigger} onChange={onTrigger} ctx={ctx} />
        ) : step ? (
          <StepEditor key={step.id} step={step} ctx={ctx} onChange={(patch) => onStep(step.id, patch)} onDelete={() => onDelete(step)} />
        ) : (
          <button type="button" onClick={() => onSelect(null)}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}

function ReadOnly({ selected, step, ctx, problems }: { selected: Selection; step: WorkflowStep | undefined; ctx: EditorContext; problems: GraphProblem[] }) {
  const mine = problems.filter((p) => (selected === "trigger" ? p.stepId === null : p.stepId === step?.id));
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="font-semibold">{selected === "trigger" ? describeTrigger(ctx.trigger, { list: ctx.workflow.listName }) : step ? describeStep(step) : ""}</p>
      {step ? <p className="text-muted">{STEP_INFO[step.type].help}</p> : null}
      {mine.length ? (
        <ul className="list-disc pl-4 text-warn">
          {mine.map((p) => (
            <li key={p.message}>{p.message}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ProblemList({ problems, stepLabel, onSelect }: { problems: GraphProblem[]; stepLabel: (id: string) => string; onSelect: (id: Selection) => void }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <TriangleAlert className="size-4 text-warn" aria-hidden />
        {problems.length === 1 ? "1 thing to fix before turning it on" : `${problems.length} things to fix before turning it on`}
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {problems.slice(0, 12).map((p, i) => (
          <li key={`${p.stepId}:${p.message}:${i}`}>
            <button type="button" className="text-left text-sm hover:underline" onClick={() => onSelect(p.stepId ?? "trigger")}>
              <span className="text-muted">{p.stepId ? stepLabel(p.stepId).split(":")[0] : "Trigger"}:</span> {p.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DeleteDialog({ step, graph, onClose, onDelete }: { step: WorkflowStep | null; graph: Graph; onClose: () => void; onDelete: (keep?: string) => void }) {
  const outputs = step ? outputsOf(step) : [];
  return (
    <Dialog
      open={step !== null}
      onClose={onClose}
      title={`Delete this ${step ? STEP_INFO[step.type].label.toLowerCase() : "step"}?`}
      description="It has steps below it. Keep one path in its place, or delete everything below it too."
      footer={
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      }
    >
      {step ? (
        <div className="flex flex-col gap-2">
          {outputs
            .filter((k) => step.next[k])
            .map((k) => (
              <Button key={k} variant="outline" className="justify-start" onClick={() => onDelete(k)}>
                Keep the {outputLabel(step, k)} path ({deleteCount(graph, step.id, k) === 1 ? "deletes 1 step" : `deletes ${deleteCount(graph, step.id, k)} steps`})
              </Button>
            ))}
          <Button variant="outline" className="justify-start" icon={Trash2} onClick={() => onDelete()}>
            Delete it and everything below ({deleteCount(graph, step.id)} steps)
          </Button>
        </div>
      ) : null}
    </Dialog>
  );
}
