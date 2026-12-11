/**
 * Selection rules for the message list: a click toggles one row; a
 * Shift-click selects every row between the last clicked row and this one.
 */

export interface SelectInput {
  /** Row ids in the order shown. */
  order: string[];
  current: Set<string>;
  /** The row clicked last without Shift, where a range starts. */
  anchor: string | null;
  target: string;
  shift: boolean;
}

export function selectRows({ order, current, anchor, target, shift }: SelectInput): { selected: Set<string>; anchor: string } {
  const next = new Set(current);
  const from = anchor ? order.indexOf(anchor) : -1;
  const to = order.indexOf(target);
  if (shift && from !== -1 && to !== -1) {
    // The range takes the state of the row it started from: select all, or clear all.
    const selecting = current.has(anchor!) || current.size === 0;
    const [lo, hi] = from < to ? [from, to] : [to, from];
    for (let i = lo; i <= hi; i += 1) {
      if (selecting) next.add(order[i]!);
      else next.delete(order[i]!);
    }
    return { selected: next, anchor: anchor! };
  }
  if (next.has(target)) next.delete(target);
  else next.add(target);
  return { selected: next, anchor: target };
}
