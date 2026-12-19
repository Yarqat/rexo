/**
 * The designer's editing state: where blocks are, the changes people make
 * (insert, move, update, remove, duplicate), and undo/redo. Pure functions
 * with no React, so they are unit tested on their own (state.test.ts).
 */

import {
  type Block,
  type BlockType,
  COLUMN_CHILD_TYPES,
  type ColumnChild,
  type ColumnsBlock,
  type DesignStyle,
  type EmailDesign,
} from "./email-design";

/** Where a list of blocks lives: the message itself, or one column of a columns block. */
export type ContainerRef = { kind: "root" } | { kind: "column"; blockId: string; column: number };

export const ROOT: ContainerRef = { kind: "root" };

export interface Location {
  container: ContainerRef;
  index: number;
}

export function containerKey(ref: ContainerRef): string {
  return ref.kind === "root" ? "root" : `${ref.blockId}:${ref.column}`;
}

export function sameContainer(a: ContainerRef, b: ContainerRef): boolean {
  return containerKey(a) === containerKey(b);
}

/** A short random id, unique enough within one design. */
export function makeId(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return `b${Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10)}`;
}

/** The blocks of a container, or null when it does not exist (any more). */
export function blocksIn(design: EmailDesign, ref: ContainerRef): Block[] | null {
  if (ref.kind === "root") return design.blocks;
  const parent = design.blocks.find((b) => b.id === ref.blockId);
  if (!parent || parent.type !== "columns") return null;
  return parent.columns[ref.column] ?? null;
}

export interface Found {
  block: Block;
  container: ContainerRef;
  index: number;
}

export function findBlock(design: EmailDesign, id: string): Found | null {
  for (let i = 0; i < design.blocks.length; i++) {
    const block = design.blocks[i]!;
    if (block.id === id) return { block, container: ROOT, index: i };
    if (block.type === "columns") {
      for (let c = 0; c < block.columns.length; c++) {
        const index = block.columns[c]!.findIndex((child) => child.id === id);
        if (index !== -1) return { block: block.columns[c]![index]!, container: { kind: "column", blockId: block.id, column: c }, index };
      }
    }
  }
  return null;
}

/** Whether a block of this type may go into this container. The footer never moves; columns do not nest. */
export function canDrop(type: BlockType, ref: ContainerRef): boolean {
  if (type === "footer") return false;
  if (ref.kind === "root") return true;
  return COLUMN_CHILD_TYPES.includes(type);
}

function withContainer(design: EmailDesign, ref: ContainerRef, change: (blocks: Block[]) => Block[]): EmailDesign {
  if (ref.kind === "root") return { ...design, blocks: change(design.blocks) };
  return {
    ...design,
    blocks: design.blocks.map((b) => {
      if (b.id !== ref.blockId || b.type !== "columns") return b;
      const columns = b.columns.map((col, i) => (i === ref.column ? (change(col) as ColumnChild[]) : col));
      return { ...b, columns };
    }),
  };
}

/** The footer stays last: nothing is placed after it. */
function clampIndex(design: EmailDesign, ref: ContainerRef, index: number): number {
  const list = blocksIn(design, ref) ?? [];
  const max = ref.kind === "root" ? list.filter((b) => b.type !== "footer").length : list.length;
  return Math.max(0, Math.min(index, max));
}

export function insertBlock(design: EmailDesign, block: Block, at: Location): EmailDesign {
  if (!canDrop(block.type, at.container) || !blocksIn(design, at.container)) return design;
  const index = clampIndex(design, at.container, at.index);
  return withContainer(design, at.container, (blocks) => [...blocks.slice(0, index), block, ...blocks.slice(index)]);
}

export function removeBlock(design: EmailDesign, id: string): EmailDesign {
  const found = findBlock(design, id);
  if (!found || found.block.type === "footer") return design;
  return withContainer(design, found.container, (blocks) => blocks.filter((b) => b.id !== id));
}

/**
 * Moves a block to a place. `to.index` counts positions in the target list as
 * it is before the move (what a drop indicator shows).
 */
export function moveBlock(design: EmailDesign, id: string, to: Location): EmailDesign {
  const found = findBlock(design, id);
  if (!found || found.block.type === "footer") return design;
  if (!canDrop(found.block.type, to.container)) return design;
  if (to.container.kind === "column" && to.container.blockId === id) return design;
  if (!blocksIn(design, to.container)) return design;
  let index = to.index;
  if (sameContainer(found.container, to.container)) {
    if (index === found.index || index === found.index + 1) return design;
    if (index > found.index) index--;
  }
  const without = removeBlock(design, id);
  return insertBlock(without, found.block, { container: to.container, index });
}

/** One step up or down within its own list (keyboard and the block toolbar). */
export function moveBy(design: EmailDesign, id: string, delta: -1 | 1): EmailDesign {
  const found = findBlock(design, id);
  if (!found) return design;
  const target = found.index + delta;
  const list = blocksIn(design, found.container) ?? [];
  const neighbour = list[target];
  if (!neighbour || neighbour.type === "footer") return design;
  return moveBlock(design, id, { container: found.container, index: delta === 1 ? target + 1 : target });
}

export function updateBlock(design: EmailDesign, id: string, patch: Partial<Block>): EmailDesign {
  const found = findBlock(design, id);
  if (!found) return design;
  // The id and type never change through an update.
  const { id: _id, type: _type, ...rest } = patch as Partial<Block> & { id?: string; type?: string };
  void _id;
  void _type;
  return withContainer(design, found.container, (blocks) => blocks.map((b) => (b.id === id ? ({ ...b, ...rest } as Block) : b)));
}

/** A copy of a block (and the blocks in its columns) with new ids. */
export function cloneBlock<T extends Block>(block: T, newId: () => string): T {
  if (block.type === "columns") {
    const id = newId();
    const columns = (block as ColumnsBlock).columns.map((col) => col.map((child) => cloneBlock(child, newId)));
    return { ...block, id, columns } as T;
  }
  return { ...block, id: newId() };
}

/** Puts a copy right after the original. */
export function duplicateBlock(design: EmailDesign, id: string, copy: Block): EmailDesign {
  const found = findBlock(design, id);
  if (!found || found.block.type === "footer") return design;
  return insertBlock(design, copy, { container: found.container, index: found.index + 1 });
}

/** Changes the number of columns, keeping blocks: a removed column's blocks move into the last one kept. */
export function setColumnCount(design: EmailDesign, id: string, count: 2 | 3): EmailDesign {
  const found = findBlock(design, id);
  if (!found || found.block.type !== "columns") return design;
  const block = found.block;
  let columns = block.columns.map((c) => [...c]);
  if (count > columns.length) while (columns.length < count) columns.push([]);
  else if (count < columns.length) {
    const extra = columns.slice(count).flat();
    columns = columns.slice(0, count);
    columns[count - 1] = [...(columns[count - 1] ?? []), ...extra];
  }
  return updateBlock(design, id, { columns, layout: count === 3 ? "equal" : block.layout } as Partial<Block>);
}

// --- undo and redo -------------------------------------------------------------

export interface History {
  past: EmailDesign[];
  present: EmailDesign;
  future: EmailDesign[];
  /** Changes with the same group close together (typing in one field) undo as one step. */
  group: string | null;
  at: number;
}

export type Action =
  | { type: "reset"; design: EmailDesign }
  | { type: "replace"; design: EmailDesign }
  | { type: "insert"; block: Block; at: Location }
  | { type: "move"; id: string; to: Location }
  | { type: "moveBy"; id: string; delta: -1 | 1 }
  | { type: "remove"; id: string }
  | { type: "duplicate"; id: string; copy: Block }
  | { type: "update"; id: string; patch: Partial<Block>; group?: string }
  | { type: "columns"; id: string; count: 2 | 3 }
  | { type: "style"; patch: Partial<DesignStyle>; group?: string }
  | { type: "undo" }
  | { type: "redo" };

export const HISTORY_LIMIT = 100;
/** Typing pauses longer than this start a new undo step. */
export const GROUP_WINDOW_MS = 1200;

export function initialHistory(design: EmailDesign): History {
  return { past: [], present: design, future: [], group: null, at: 0 };
}

function apply(design: EmailDesign, action: Action): EmailDesign {
  switch (action.type) {
    case "replace":
      return action.design;
    case "insert":
      return insertBlock(design, action.block, action.at);
    case "move":
      return moveBlock(design, action.id, action.to);
    case "moveBy":
      return moveBy(design, action.id, action.delta);
    case "remove":
      return removeBlock(design, action.id);
    case "duplicate":
      return duplicateBlock(design, action.id, action.copy);
    case "update":
      return updateBlock(design, action.id, action.patch);
    case "columns":
      return setColumnCount(design, action.id, action.count);
    case "style":
      return { ...design, style: { ...design.style, ...action.patch } };
    default:
      return design;
  }
}

export function historyReducer(state: History, action: Action, now: number = Date.now()): History {
  switch (action.type) {
    case "reset":
      return initialHistory(action.design);
    case "undo": {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return { past: state.past.slice(0, -1), present: previous, future: [state.present, ...state.future], group: null, at: now };
    }
    case "redo": {
      const next = state.future[0];
      if (!next) return state;
      return { past: [...state.past, state.present], present: next, future: state.future.slice(1), group: null, at: now };
    }
    default: {
      const present = apply(state.present, action);
      if (present === state.present) return state;
      const group = action.type === "update" || action.type === "style" ? (action.group ?? null) : null;
      if (group && group === state.group && now - state.at < GROUP_WINDOW_MS) {
        return { ...state, present, future: [], at: now };
      }
      return { past: [...state.past, state.present].slice(-HISTORY_LIMIT), present, future: [], group, at: now };
    }
  }
}
