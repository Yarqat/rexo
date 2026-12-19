import { describe, expect, it } from "vitest";
import { type Block, type ColumnChild, type ColumnsBlock, type EmailDesign, defaultStyle, newBlock, normalizeDesign, renderDesign } from "./email-design";
import { STARTERS } from "./starters";
import {
  type Action,
  GROUP_WINDOW_MS,
  HISTORY_LIMIT,
  ROOT,
  canDrop,
  cloneBlock,
  findBlock,
  historyReducer,
  initialHistory,
  makeId,
  moveBlock,
  moveBy,
} from "./state";

function doc(...blocks: Block[]): EmailDesign {
  return { version: 1, style: defaultStyle(), blocks: [...blocks, newBlock("footer", "foot")] };
}
const ids = (d: EmailDesign) => d.blocks.map((b) => b.id);
const cols = (d: EmailDesign, id: string) => (d.blocks.find((b) => b.id === id) as ColumnsBlock).columns.map((c) => c.map((b) => b.id));

function run(design: EmailDesign, ...actions: Action[]) {
  let state = initialHistory(design);
  let now = 0;
  for (const action of actions) {
    now += GROUP_WINDOW_MS * 2;
    state = historyReducer(state, action, now);
  }
  return state;
}

describe("designer state", () => {
  const a = newBlock("heading", "a");
  const b = newBlock("text", "b");
  const c = newBlock("button", "c");
  const columns: ColumnsBlock = { ...(newBlock("columns", "cols") as ColumnsBlock), columns: [[newBlock("text", "x") as ColumnChild], []] };

  it("inserts blocks, but never after the footer and never a column block inside a column", () => {
    const s = run(doc(a), { type: "insert", block: b, at: { container: ROOT, index: 99 } });
    expect(ids(s.present)).toEqual(["a", "b", "foot"]);
    const nested = run(doc(columns), { type: "insert", block: newBlock("columns", "inner"), at: { container: { kind: "column", blockId: "cols", column: 1 }, index: 0 } });
    expect(nested.present).toBe(nested.present);
    expect(cols(nested.present, "cols")).toEqual([["x"], []]);
    expect(canDrop("footer", ROOT)).toBe(false);
    expect(canDrop("imageText", { kind: "column", blockId: "cols", column: 0 })).toBe(false);
    expect(canDrop("image", { kind: "column", blockId: "cols", column: 0 })).toBe(true);
  });

  it("reorders within a list using drop positions as the indicator shows them", () => {
    const d = doc(a, b, c);
    expect(ids(moveBlock(d, "a", { container: ROOT, index: 3 }))).toEqual(["b", "c", "a", "foot"]);
    expect(ids(moveBlock(d, "c", { container: ROOT, index: 0 }))).toEqual(["c", "a", "b", "foot"]);
    expect(moveBlock(d, "b", { container: ROOT, index: 1 })).toBe(d);
    expect(moveBlock(d, "b", { container: ROOT, index: 2 })).toBe(d);
    expect(moveBlock(d, "foot", { container: ROOT, index: 0 })).toBe(d);
  });

  it("moves blocks into, out of and between columns", () => {
    let d = doc(a, columns);
    d = moveBlock(d, "a", { container: { kind: "column", blockId: "cols", column: 1 }, index: 0 });
    expect(ids(d)).toEqual(["cols", "foot"]);
    expect(cols(d, "cols")).toEqual([["x"], ["a"]]);
    d = moveBlock(d, "x", { container: { kind: "column", blockId: "cols", column: 1 }, index: 1 });
    expect(cols(d, "cols")).toEqual([[], ["a", "x"]]);
    d = moveBlock(d, "a", { container: ROOT, index: 0 });
    expect(ids(d)).toEqual(["a", "cols", "foot"]);
    expect(findBlock(d, "x")?.container).toEqual({ kind: "column", blockId: "cols", column: 1 });
    // A columns block cannot go into its own column.
    expect(moveBlock(d, "cols", { container: { kind: "column", blockId: "cols", column: 0 }, index: 0 })).toBe(d);
  });

  it("moves one step with the keyboard, staying above the footer", () => {
    const d = doc(a, b);
    expect(ids(moveBy(d, "b", -1))).toEqual(["b", "a", "foot"]);
    expect(ids(moveBy(d, "a", 1))).toEqual(["b", "a", "foot"]);
    expect(moveBy(d, "a", -1)).toBe(d);
    expect(moveBy(d, "b", 1)).toBe(d);
  });

  it("duplicates with new ids, including the blocks inside columns", () => {
    let n = 0;
    const copy = cloneBlock(columns, () => `copy${++n}`);
    expect(copy.id).toBe("copy1");
    expect(copy.columns[0]?.[0]?.id).toBe("copy2");
    const s = run(doc(columns, a), { type: "duplicate", id: "cols", copy });
    expect(ids(s.present)).toEqual(["cols", "copy1", "a", "foot"]);
    const all = JSON.stringify(s.present).match(/"id":"[^"]+"/g) ?? [];
    expect(new Set(all).size).toBe(all.length);
  });

  it("never removes or duplicates the footer", () => {
    const d = doc(a);
    expect(run(d, { type: "remove", id: "foot" }).present).toBe(d);
    expect(run(d, { type: "duplicate", id: "foot", copy: newBlock("footer", "f2") }).present).toBe(d);
    expect(ids(run(d, { type: "remove", id: "a" }).present)).toEqual(["foot"]);
  });

  it("changes the number of columns without losing blocks", () => {
    const three = run(doc(columns), { type: "columns", id: "cols", count: 3 });
    expect(cols(three.present, "cols")).toEqual([["x"], [], []]);
    const withBlock = run(three.present, { type: "insert", block: c, at: { container: { kind: "column", blockId: "cols", column: 2 }, index: 0 } });
    const two = run(withBlock.present, { type: "columns", id: "cols", count: 2 });
    expect(cols(two.present, "cols")).toEqual([["x"], ["c"]]);
  });

  it("undoes and redoes, and a new change clears what could be redone", () => {
    let s = run(doc(a), { type: "insert", block: b, at: { container: ROOT, index: 1 } }, { type: "remove", id: "a" });
    expect(ids(s.present)).toEqual(["b", "foot"]);
    s = historyReducer(s, { type: "undo" });
    expect(ids(s.present)).toEqual(["a", "b", "foot"]);
    s = historyReducer(s, { type: "undo" });
    expect(ids(s.present)).toEqual(["a", "foot"]);
    expect(historyReducer(s, { type: "undo" }).present).toBe(s.present);
    s = historyReducer(s, { type: "redo" });
    expect(ids(s.present)).toEqual(["a", "b", "foot"]);
    s = historyReducer(s, { type: "insert", block: c, at: { container: ROOT, index: 0 } });
    expect(s.future).toEqual([]);
    expect(historyReducer(s, { type: "redo" })).toBe(s);
  });

  it("undoes a burst of typing in one field as one step", () => {
    let s = initialHistory(doc(a));
    s = historyReducer(s, { type: "update", id: "a", patch: { text: "H" }, group: "a.text" }, 1000);
    s = historyReducer(s, { type: "update", id: "a", patch: { text: "He" }, group: "a.text" }, 1300);
    s = historyReducer(s, { type: "update", id: "a", patch: { text: "Hey" }, group: "a.text" }, 1600);
    expect(s.past).toHaveLength(1);
    s = historyReducer(s, { type: "update", id: "a", patch: { text: "Hey!" }, group: "a.text" }, 1600 + GROUP_WINDOW_MS + 1);
    expect(s.past).toHaveLength(2);
    s = historyReducer(s, { type: "style", patch: { textColor: "#000000" }, group: "a.text" }, 1600 + GROUP_WINDOW_MS + 2);
    expect(s.past).toHaveLength(2);
    s = historyReducer(s, { type: "undo" });
    s = historyReducer(s, { type: "undo" });
    expect((s.present.blocks[0] as Extract<Block, { type: "heading" }>).text).toBe("A clear headline");
  });

  it("keeps a bounded history", () => {
    let s = initialHistory(doc(a));
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) s = historyReducer(s, { type: "style", patch: { fontSize: 13 + (i % 7) } }, i * GROUP_WINDOW_MS * 2);
    expect(s.past.length).toBe(HISTORY_LIMIT);
  });

  it("does not change ids or types through an update", () => {
    const s = run(doc(a), { type: "update", id: "a", patch: { id: "zzz", type: "text", text: "New" } as Partial<Block> });
    expect(s.present.blocks[0]).toMatchObject({ id: "a", type: "heading", text: "New" });
  });

  it("makes ids that are valid in a design", () => {
    const made = new Set(Array.from({ length: 200 }, () => makeId()));
    expect(made.size).toBe(200);
    for (const id of made) expect(id).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
  });

  it("has starter layouts that are valid designs and render", () => {
    for (const starter of STARTERS) {
      const design = starter.build(makeId);
      expect(normalizeDesign(design)).toEqual(design);
      const html = renderDesign(design);
      expect(html).toContain("{{ unsubscribe_url }}");
      expect(html).not.toMatch(/<script/i);
    }
  });
});
