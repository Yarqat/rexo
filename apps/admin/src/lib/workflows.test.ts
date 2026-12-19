import { describe, expect, it } from "vitest";
import type { WorkflowStep, WorkflowTrigger } from "./api/workflows-types";
import {
  ROOT_SLOT,
  ancestorIds,
  canMove,
  checkMove,
  checkWindow,
  copySubtree,
  deleteCount,
  deleteStep,
  deleteSubtree,
  describeStep,
  describeTrigger,
  droppedByUpdate,
  duplicateStep,
  earlierEmails,
  evenPaths,
  graphProblems,
  insertStep,
  makeStep,
  moveStep,
  moveToSlot,
  newId,
  orderedSteps,
  outputLabel,
  outputsOf,
  pasteSubtree,
  stepNumbers,
  stepProblems,
  structureProblem,
  subtreeIds,
  triggerProblems,
  updateStep,
  type Graph,
} from "./workflows";

const EMPTY: Graph = { rootId: null, steps: [] };

function email(subject: string): WorkflowStep {
  const step = makeStep("email");
  step.config = { subject, preheader: "", html: "<p>Hi</p>", text: "", design: null };
  return step;
}

/** A chain of steps built by inserting each at the end. */
function chain(...steps: WorkflowStep[]): Graph {
  let g = EMPTY;
  let slot = ROOT_SLOT;
  for (const s of steps) {
    g = insertStep(g, slot, s);
    const outputs = outputsOf(s);
    slot = { parentId: s.id, key: outputs[0] ?? "next" };
  }
  return g;
}

const names = (g: Graph) => orderedSteps(g).map((s) => (s.type === "email" ? (s.config as { subject: string }).subject : s.type));

describe("workflow step types", () => {
  it("gives each type its outputs", () => {
    expect(outputsOf(makeStep("email"))).toEqual(["next"]);
    expect(outputsOf(makeStep("branch"))).toEqual(["yes", "no"]);
    expect(outputsOf(makeStep("split"))).toEqual(["a", "b"]);
    expect(outputsOf(makeStep("end"))).toEqual([]);
    expect(outputsOf(makeStep("goto"))).toEqual([]);
    const wait = makeStep("wait");
    expect(outputsOf(wait)).toEqual(["next"]);
    wait.config = { kind: "activity", activity: "open", stepId: "", maxDays: 3 };
    expect(outputsOf(wait)).toEqual(["yes", "no"]);
    expect(outputLabel(wait, "yes")).toBe("Opened");
    expect(outputLabel(wait, "no")).toBe("Not opened");
    const move = makeStep("workflow");
    move.config = { workflowId: "x", mode: "move" };
    expect(outputsOf(move)).toEqual([]);
    expect(outputLabel(makeStep("split"), "b")).toBe("B · 50%");
    expect(makeStep("branch").next).toEqual({ yes: null, no: null });
  });

  it("makes ids that are UUIDs", () => {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("spreads split percentages evenly", () => {
    expect(evenPaths(3).map((p) => p.percent)).toEqual([34, 33, 33]);
    expect(evenPaths(4).map((p) => p.key)).toEqual(["a", "b", "c", "d"]);
    expect(evenPaths(9)).toHaveLength(4);
  });
});

describe("editing the tree", () => {
  it("inserts at the start, in the middle and at the end", () => {
    const a = email("A");
    const c = email("C");
    let g = chain(a, c);
    expect(names(g)).toEqual(["A", "C"]);
    const b = email("B");
    g = insertStep(g, { parentId: a.id, key: "next" }, b);
    expect(names(g)).toEqual(["A", "B", "C"]);
    const first = email("First");
    g = insertStep(g, ROOT_SLOT, first);
    expect(names(g)).toEqual(["First", "A", "B", "C"]);
    expect(g.rootId).toBe(first.id);
    expect(structureProblem(g)).toBeNull();
  });

  it("puts what was below a new branch on its yes path", () => {
    const a = email("A");
    const b = email("B");
    let g = chain(a, b);
    const branch = makeStep("branch");
    g = insertStep(g, { parentId: a.id, key: "next" }, branch);
    const inserted = g.steps.find((s) => s.id === branch.id) as WorkflowStep;
    expect(inserted.next).toEqual({ yes: b.id, no: null });
    expect(structureProblem(g)).toBeNull();
  });

  it("closes the path when a one-output step is deleted", () => {
    const [a, b, c] = [email("A"), email("B"), email("C")];
    let g = chain(a, b, c);
    g = deleteStep(g, b.id);
    expect(names(g)).toEqual(["A", "C"]);
    g = deleteStep(g, a.id);
    expect(g.rootId).toBe(c.id);
    expect(structureProblem(g)).toBeNull();
  });

  it("deletes a branch with all its paths, or keeps one path", () => {
    const a = email("A");
    const branch = makeStep("branch");
    let g = chain(a, branch);
    const yes = email("Yes 1");
    const no = email("No 1");
    g = insertStep(g, { parentId: branch.id, key: "yes" }, yes);
    g = insertStep(g, { parentId: branch.id, key: "no" }, no);
    g = insertStep(g, { parentId: no.id, key: "next" }, email("No 2"));
    expect(deleteCount(g, branch.id)).toBe(4);
    expect(deleteCount(g, branch.id, "no")).toBe(2);
    const keptNo = deleteStep(g, branch.id, "no");
    expect(names(keptNo)).toEqual(["A", "No 1", "No 2"]);
    expect(structureProblem(keptNo)).toBeNull();
    const all = deleteStep(g, branch.id);
    expect(names(all)).toEqual(["A"]);
    expect(deleteSubtree(g, a.id)).toEqual({ rootId: null, steps: [] });
  });

  it("duplicates one step right below it", () => {
    const [a, b] = [email("A"), email("B")];
    const g = chain(a, b);
    const { graph, id } = duplicateStep(g, a.id);
    expect(names(graph)).toEqual(["A", "A", "B"]);
    expect(id).not.toBe(a.id);
    expect(structureProblem(graph)).toBeNull();
    expect(duplicateStep(chain(makeStep("end")), graph.rootId ?? "").id).toBeNull();
  });

  it("copies a path with everything below it and pastes it with new ids", () => {
    const split = makeStep("split");
    let g = chain(split);
    const first = email("Path A 1");
    g = insertStep(g, { parentId: split.id, key: "a" }, first);
    const wait = makeStep("wait");
    wait.config = { kind: "activity", activity: "click", stepId: first.id, maxDays: 3 };
    g = insertStep(g, { parentId: first.id, key: "next" }, wait);
    const clip = copySubtree(g, first.id);
    expect(clip?.steps).toHaveLength(2);
    const pasted = pasteSubtree(g, { parentId: split.id, key: "b" }, clip!);
    expect(pasted.graph.steps).toHaveLength(5);
    expect(structureProblem(pasted.graph)).toBeNull();
    const copyRoot = pasted.graph.steps.find((s) => s.id === pasted.id) as WorkflowStep;
    const copyWait = pasted.graph.steps.find((s) => s.id === copyRoot.next.next) as WorkflowStep;
    // The copied wait looks at the copied email, not the original.
    expect((copyWait.config as { stepId: string }).stepId).toBe(copyRoot.id);
    expect(stepProblems(copyWait, pasted.graph)).toEqual([]);
  });

  it("pastes in the middle of a path, continuing from the copy's first open output", () => {
    const [a, b] = [email("A"), email("B")];
    const g = chain(a, b);
    const clip = copySubtree(chain(email("X"), email("Y")), "") ?? null;
    expect(clip).toBeNull();
    const source = chain(email("X"), email("Y"));
    const pasted = pasteSubtree(g, { parentId: a.id, key: "next" }, copySubtree(source, source.rootId as string)!);
    expect(names(pasted.graph)).toEqual(["A", "X", "Y", "B"]);
  });

  it("moves one-output steps up and down, around branches too", () => {
    const [a, b, c] = [email("A"), email("B"), email("C")];
    let g = chain(a, b, c);
    expect(canMove(g, a.id, "up")).toBe(false);
    expect(canMove(g, c.id, "down")).toBe(false);
    g = moveStep(g, b.id, "up");
    expect(names(g)).toEqual(["B", "A", "C"]);
    g = moveStep(g, b.id, "down");
    expect(names(g)).toEqual(["A", "B", "C"]);
    g = moveStep(g, b.id, "down");
    expect(names(g)).toEqual(["A", "C", "B"]);
    expect(structureProblem(g)).toBeNull();

    // Down past a branch goes onto its first path; up past it comes back.
    const branch = makeStep("branch");
    const x = email("X");
    let h = chain(x, branch);
    h = insertStep(h, { parentId: branch.id, key: "yes" }, email("Yes"));
    h = moveStep(h, x.id, "down");
    expect(h.rootId).toBe(branch.id);
    expect((h.steps.find((s) => s.id === branch.id) as WorkflowStep).next.yes).toBe(x.id);
    expect(names(h)).toEqual(["branch", "X", "Yes"]);
    h = moveStep(h, x.id, "up");
    expect(names(h)).toEqual(["X", "branch", "Yes"]);
    expect(canMove(h, branch.id, "down")).toBe(false);

    // A step does not move below an end.
    const end = makeStep("end");
    expect(canMove(chain(email("Q"), end), (chain(email("Q"), end).rootId as string), "down")).toBe(false);
  });

  it("drags a one-output step to any + on its own, closing up the path it left", () => {
    const [a, b, c, d] = [email("A"), email("B"), email("C"), email("D")];
    const g = chain(a, b, c, d);
    // Down past two steps, up to the very top, and to the end of the path.
    expect(names(moveToSlot(g, b.id, { parentId: d.id, key: "next" }).graph)).toEqual(["A", "C", "D", "B"]);
    expect(names(moveToSlot(g, c.id, ROOT_SLOT).graph)).toEqual(["C", "A", "B", "D"]);
    expect(names(moveToSlot(g, a.id, { parentId: c.id, key: "next" }).graph)).toEqual(["B", "C", "A", "D"]);
    // Its own place, or just below itself: nothing changes.
    expect(checkMove(g, b.id, { parentId: a.id, key: "next" })).toEqual({ kind: "same" });
    expect(checkMove(g, b.id, { parentId: b.id, key: "next" })).toEqual({ kind: "same" });
    expect(moveToSlot(g, b.id, { parentId: b.id, key: "next" }).graph).toBe(g);
    for (const slot of [ROOT_SLOT, { parentId: d.id, key: "next" }]) expect(structureProblem(moveToSlot(g, b.id, slot).graph)).toBeNull();
  });

  it("drags a step into another branch, and keeps ids and settings", () => {
    const [a, x] = [email("A"), email("X")];
    const branch = makeStep("branch");
    let g = chain(a, branch);
    g = insertStep(g, { parentId: branch.id, key: "yes" }, x);
    g = insertStep(g, { parentId: branch.id, key: "no" }, email("No"));
    // A from above the branch onto the "no" path, above "No".
    const moved = moveToSlot(g, a.id, { parentId: branch.id, key: "no" });
    expect(moved.problem).toBeNull();
    expect(moved.graph.rootId).toBe(branch.id);
    expect(names(moved.graph)).toEqual(["branch", "X", "A", "No"]);
    expect(moved.graph.steps.find((s) => s.id === a.id)?.config).toEqual(a.config);
    // X from the "yes" path to the end of the "no" path: "yes" is left empty.
    const noEnd = (moved.graph.steps.find((s) => names({ rootId: s.id, steps: moved.graph.steps })[0] === "No") as WorkflowStep).id;
    const across = moveToSlot(moved.graph, x.id, { parentId: noEnd, key: "next" });
    expect((across.graph.steps.find((s) => s.id === branch.id) as WorkflowStep).next.yes).toBeNull();
    expect(names(across.graph)).toEqual(["branch", "A", "No", "X"]);
    expect(structureProblem(across.graph)).toBeNull();
  });

  it("moves a step with several paths together with everything below it, never into its own paths", () => {
    const [a, b, yes, no] = [email("A"), email("B"), email("Yes"), email("No")];
    const branch = makeStep("branch");
    let g = chain(a, branch);
    g = insertStep(g, { parentId: branch.id, key: "yes" }, yes);
    g = insertStep(g, { parentId: branch.id, key: "no" }, no);
    g = insertStep(g, { parentId: yes.id, key: "next" }, b);
    // Into its own paths: refused with a reason, nothing changes.
    for (const slot of [
      { parentId: branch.id, key: "no" },
      { parentId: yes.id, key: "next" },
      { parentId: b.id, key: "next" },
    ]) {
      const check = checkMove(g, branch.id, slot);
      expect(check.kind).toBe("refused");
      const result = moveToSlot(g, branch.id, slot);
      expect(result.graph).toBe(g);
      expect(result.problem).toMatch(/can't go inside their own paths/);
    }
    // Above A: the whole branch moves to the top and A continues from its first open path (below B on "yes").
    const top = moveToSlot(g, branch.id, ROOT_SLOT);
    expect(top.problem).toBeNull();
    expect(top.graph.rootId).toBe(branch.id);
    expect(names(top.graph)).toEqual(["branch", "Yes", "B", "A", "No"]);
    expect(top.graph.steps).toHaveLength(g.steps.length);
    expect(structureProblem(top.graph)).toBeNull();
  });

  it("refuses drops that would leave steps nowhere to go", () => {
    const [a, b] = [email("A"), email("B")];
    const end = makeStep("end");
    let g = chain(a, b, end);
    // An end only goes where a path ends.
    expect(checkMove(g, end.id, ROOT_SLOT)).toMatchObject({ kind: "refused" });
    expect(moveToSlot(g, end.id, { parentId: a.id, key: "next" }).problem).toMatch(/only go where a path ends/);
    // A branch whose paths all end cannot go above other steps.
    const branch = makeStep("branch");
    g = chain(a, b);
    g = insertStep(g, { parentId: b.id, key: "next" }, branch);
    g = insertStep(g, { parentId: branch.id, key: "yes" }, makeStep("end"));
    g = insertStep(g, { parentId: branch.id, key: "no" }, makeStep("end"));
    expect(moveToSlot(g, branch.id, ROOT_SLOT).problem).toMatch(/nowhere to go/);
    // ... but can go to the end of a path.
    const other = makeStep("split");
    let h = chain(email("P"), other);
    h = insertStep(h, { parentId: other.id, key: "a" }, email("Q"));
    const q = h.steps.find((s) => names({ rootId: s.id, steps: h.steps })[0] === "Q") as WorkflowStep;
    expect(checkMove(h, q.id, { parentId: other.id, key: "b" })).toEqual({ kind: "ok" });
    expect(checkMove(h, "missing", ROOT_SLOT)).toMatchObject({ kind: "refused" });
  });

  it("keeps the first path when a step's outputs change, and says what a change would delete", () => {
    const wait = makeStep("wait");
    const after = email("After");
    let g = chain(wait, after);
    g = updateStep(g, wait.id, { config: { kind: "activity", activity: "open", stepId: "", maxDays: 3 } });
    let w = g.steps.find((s) => s.id === wait.id) as WorkflowStep;
    expect(w.next).toEqual({ yes: after.id, no: null });
    g = insertStep(g, { parentId: wait.id, key: "no" }, email("Reminder"));
    expect(droppedByUpdate(g, wait.id, { kind: "duration", amount: 2, unit: "days" })).toBe(1);
    g = updateStep(g, wait.id, { config: { kind: "duration", amount: 2, unit: "days" } });
    w = g.steps.find((s) => s.id === wait.id) as WorkflowStep;
    expect(w.next).toEqual({ next: after.id });
    expect(names(g)).toEqual(["wait", "After"]);
    expect(structureProblem(g)).toBeNull();

    const split = makeStep("split");
    split.config = { paths: evenPaths(3) };
    split.next = { a: null, b: null, c: null };
    let s = chain(split);
    s = insertStep(s, { parentId: split.id, key: "c" }, email("C path"));
    s = updateStep(s, split.id, { config: { paths: evenPaths(2) } });
    expect(s.steps).toHaveLength(1);
    expect(s.steps[0]?.next).toEqual({ a: null, b: null });
  });

  it("finds ancestors, subtrees, numbers and earlier emails", () => {
    const a = email("A");
    const branch = makeStep("branch");
    let g = chain(a, branch);
    const yes = makeStep("wait");
    g = insertStep(g, { parentId: branch.id, key: "yes" }, yes);
    expect(ancestorIds(g, yes.id)).toEqual([a.id, branch.id]);
    expect(subtreeIds(g, branch.id)).toEqual([branch.id, yes.id]);
    expect(stepNumbers(g).get(yes.id)).toBe(3);
    expect(earlierEmails(g, yes.id).map((s) => s.id)).toEqual([a.id]);
  });
});

describe("checks", () => {
  it("finds broken shapes", () => {
    const a = email("A");
    const b = email("B");
    expect(structureProblem(chain(a, b))).toBeNull();
    expect(structureProblem({ rootId: null, steps: [a] })).toMatch(/not connected/);
    expect(structureProblem({ rootId: a.id, steps: [{ ...a, next: { next: a.id } }] })).toMatch(/first step cannot/);
    expect(structureProblem({ rootId: a.id, steps: [{ ...a, next: { next: "nope" } }] })).toMatch(/does not exist/);
    expect(structureProblem({ rootId: a.id, steps: [{ ...a, next: {} }] })).toMatch(/paths do not match/);
    const c = email("C");
    expect(structureProblem({ rootId: a.id, steps: [{ ...a, next: { next: b.id } }, { ...b, next: { next: c.id } }, { ...c, next: { next: b.id } }] })).toMatch(
      /only follow one/,
    );
    expect(structureProblem({ rootId: a.id, steps: [{ ...a, id: "x" }] })).toMatch(/UUID/);
  });

  it("checks triggers", () => {
    const t = (trigger: WorkflowTrigger) => triggerProblems(trigger);
    expect(t({ type: "list_join" })).toEqual([]);
    expect(t({ type: "tag_added", tag: " " })).toEqual(["Choose the tag that starts the workflow."]);
    expect(t({ type: "field_changed", field: "1bad" })).toHaveLength(1);
    expect(t({ type: "date", dateField: "birthday", time: "25:00" })).toEqual(["Choose the time of day, such as 09:00."]);
    expect(t({ type: "date", dateField: "birthday", time: "09:00", offsetDays: -400 })).toHaveLength(1);
    expect(t({ type: "event", eventName: "order paid" })).toHaveLength(1);
    expect(t({ type: "event", eventName: "order.paid" })).toEqual([]);
  });

  it("checks each step type the way the API does", () => {
    const blank = makeStep("email");
    expect(stepProblems(blank, chain(blank))).toEqual(["This email has no subject.", "This email has no message."]);
    const ok = email("Hi");
    expect(stepProblems(ok, chain(ok), { canSend: false })).toEqual(["Choose a sending domain and sender address in Settings."]);

    const wait = makeStep("wait");
    wait.config = { kind: "duration", amount: 0, unit: "minutes" };
    expect(stepProblems(wait, chain(wait))).toEqual(["Wait at least one minute."]);
    wait.config = { kind: "duration", amount: 53, unit: "weeks" };
    expect(stepProblems(wait, chain(wait))).toEqual(["Wait at most 366 days."]);

    // An activity wait must look at an email above it on the same path.
    const first = email("First");
    const activity = makeStep("wait");
    activity.config = { kind: "activity", activity: "open", stepId: first.id, maxDays: 5 };
    expect(stepProblems(activity, chain(first, activity))).toEqual([]);
    const later = email("Later");
    const ahead = makeStep("wait");
    ahead.config = { kind: "activity", activity: "open", stepId: later.id, maxDays: 91 };
    expect(stepProblems(ahead, chain(ahead, later))).toEqual(["The email must be above this step on the same path.", "Wait from 1 to 90 days at most."]);

    const split = makeStep("split");
    split.config = { paths: [{ key: "a", label: "A", percent: 60 }, { key: "b", label: "B", percent: 30 }] };
    expect(stepProblems(split, chain(split))).toEqual(["The paths add up to 90%. Make them add up to 100%."]);

    const branch = makeStep("branch");
    branch.config = { match: "all", conditions: [] };
    expect(stepProblems(branch, chain(branch))).toEqual(["Add at least one condition."]);
    branch.config = { match: "all", conditions: [{ field: "tag", op: "has", value: "" }, { field: "event", op: "is", key: "plan", value: "" }] };
    expect(stepProblems(branch, chain(branch))).toEqual(["Condition 1: Enter the tag's name.", "Condition 2: Enter the text to compare with."]);

    const list = makeStep("list");
    list.config = { action: "add", listId: "own" };
    expect(stepProblems(list, chain(list), { listId: "own" })).toHaveLength(1);
    expect(stepProblems(list, chain(list), { listIds: ["other"] })).toEqual(["Choose one of this organisation's lists."]);

    const hook = makeStep("webhook");
    hook.config = { url: "http://example.com", allowInternal: false };
    expect(stepProblems(hook, chain(hook))).toEqual(["Enter a web address that starts with https://."]);
    hook.config = { url: "https://hooks.example.com/x", allowInternal: false };
    expect(stepProblems(hook, chain(hook))).toEqual([]);

    const notify = makeStep("notify");
    notify.config = { to: "sales@elsewhere.com", subject: "", message: "" };
    expect(stepProblems(notify, chain(notify), { orgDomains: ["example.org"] })).toEqual([
      "Notifications go only to addresses on this organisation's own domains.",
      "Give the notification a subject.",
    ]);

    const goto = makeStep("goto");
    expect(stepProblems(goto, chain(goto))).toEqual(["Choose another step to go to."]);

    const wf = makeStep("workflow");
    wf.config = { workflowId: "self", mode: "start" };
    expect(stepProblems(wf, chain(wf), { workflowId: "self" })).toEqual(["Choose another workflow, not this one."]);

    const field = makeStep("field");
    expect(stepProblems(field, chain(field))).toHaveLength(1);
  });

  it("lists every problem with its step", () => {
    expect(graphProblems(EMPTY, { type: "tag_added" })).toEqual([
      { stepId: null, message: "Choose the tag that starts the workflow." },
      { stepId: null, message: "Add at least one step." },
    ]);
    const blank = makeStep("email");
    expect(graphProblems(chain(blank), { type: "list_join" }).map((p) => p.stepId)).toEqual([blank.id, blank.id]);
  });

  it("checks sending windows", () => {
    expect(checkWindow("09:00", "17:00", "UTC")).toBeNull();
    expect(checkWindow("9", "17:00", "UTC")).toMatch(/times such as/);
    expect(checkWindow("09:00", "09:10", "UTC")).toMatch(/15 minutes/);
  });
});

describe("words", () => {
  it("describes triggers and steps", () => {
    expect(describeTrigger({ type: "list_join", includeImports: true }, { list: "Newsletter" })).toBe("Joins Newsletter, imports included");
    expect(describeTrigger({ type: "tag_added", tag: "customer" })).toBe("Gets the tag customer");
    expect(describeTrigger({ type: "date", dateField: "birthday", offsetDays: -3, repeat: "yearly", time: "09:00" })).toBe(
      "3 days before the date in birthday, every year, at 09:00",
    );
    expect(describeTrigger({ type: "field_changed", field: "plan", value: "pro" })).toBe("plan becomes pro");
    expect(describeTrigger({ type: "link_clicked", campaignId: null, url: "pricing" })).toBe("Clicks a link containing “pricing” in any campaign");

    const wait = makeStep("wait");
    expect(describeStep(wait)).toBe("Wait 1 day");
    wait.config = { kind: "weekday", days: [1, 2, 3, 4, 5], time: "09:00" };
    expect(describeStep(wait)).toBe("Wait until a weekday at 09:00");
    const tag = makeStep("tag");
    tag.config = { action: "remove", tag: "trial" };
    expect(describeStep(tag)).toBe("Remove the tag trial");
    const branch = makeStep("branch");
    branch.config = {
      match: "any",
      conditions: [
        { field: "tag", op: "has", value: "vip" },
        { field: "activity", op: "clicked", stepId: "x", value: "pricing" },
      ],
    };
    expect(describeStep(branch, { step: () => "Welcome" })).toBe("has the tag vip or clicked Welcome (links containing “pricing”)");
    const hook = makeStep("webhook");
    hook.config = { url: "https://crm.example.com/hook", allowInternal: false };
    expect(describeStep(hook)).toBe("POST to crm.example.com");
  });
});
