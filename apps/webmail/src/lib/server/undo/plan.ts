import type { MessageAction } from "@/lib/shared/types";

/**
 * How to reverse a message action, worked out when the action is done so
 * that undo puts things back exactly: only the messages the action really
 * changed, and, after a move, the UIDs the messages have in their new folder
 * (from the server's COPYUID answer, RFC 4315).
 */
export type UndoPlan =
  /** Set (`add`) or clear a flag on these messages again. */
  | { kind: "flags"; folder: string; uids: number[]; flag: UndoFlag; add: boolean }
  /** Move these messages from `folder` back to `target`. */
  | { kind: "move"; folder: string; uids: number[]; target: string }
  /** Move snoozed messages from the Snoozed `folder` back to `target`, and forget their snooze. */
  | { kind: "unsnooze"; folder: string; uids: number[]; target: string }
  /** Remove these copies. */
  | { kind: "delete"; folder: string; uids: number[] };

/** A label keyword: `$rexo_` and the label's id. */
export type LabelKeyword = `$rexo_${string}`;
export type UndoFlag = "\\Seen" | "\\Flagged" | "$RexoPinned" | LabelKeyword;
export const LABEL_KEYWORD = /^\$rexo_[a-z0-9]{8}$/;

export const FLAG_CHANGES = {
  read: { flag: "\\Seen", add: true },
  unread: { flag: "\\Seen", add: false },
  flag: { flag: "\\Flagged", add: true },
  unflag: { flag: "\\Flagged", add: false },
} as const satisfies Partial<Record<MessageAction, { flag: "\\Seen" | "\\Flagged"; add: boolean }>>;

export type FlagAction = keyof typeof FLAG_CHANGES;

export function isFlagAction(action: MessageAction): action is FlagAction {
  return action in FLAG_CHANGES;
}

function has(flags: Iterable<string> | undefined, flag: string): boolean {
  for (const f of flags ?? []) if (f.toLowerCase() === flag.toLowerCase()) return true;
  return false;
}

/**
 * Undo for marking read/unread or starring. Messages that already had the
 * new state are left alone by the undo, so "mark all read, undo" does not
 * mark unread the ones you had already read.
 */
export function undoForFlags(action: FlagAction, folder: string, before: Array<{ uid: number; flags?: Iterable<string> }>): UndoPlan | null {
  const { flag, add } = FLAG_CHANGES[action];
  return undoForFlagChange(flag, add, folder, before);
}

/** The same for any flag or label keyword that was set (`add`) or cleared. */
export function undoForFlagChange(flag: UndoFlag, add: boolean, folder: string, before: Array<{ uid: number; flags?: Iterable<string> }>): UndoPlan | null {
  const changed = before.filter((m) => has(m.flags, flag) !== add).map((m) => m.uid);
  if (changed.length === 0) return null;
  return { kind: "flags", folder, uids: [...new Set(changed)].sort((a, b) => a - b), flag, add: !add };
}

/** Undo for a move (archive, delete to Trash, junk, not junk, move): move them back from where they went. */
export function undoForMove(source: string, destination: string, uids: number[], uidMap: Map<number, number> | undefined): UndoPlan | null {
  if (!uidMap || source === destination) return null;
  const moved = uids.map((u) => uidMap.get(u)).filter((u): u is number => typeof u === "number" && Number.isInteger(u) && u > 0);
  if (moved.length === 0) return null;
  return { kind: "move", folder: destination, uids: [...new Set(moved)].sort((a, b) => a - b), target: source };
}

/** Undo for a copy: remove the copies again. The originals were never touched. */
export function undoForCopy(destination: string, uids: number[], uidMap: Map<number, number> | undefined): UndoPlan | null {
  const plan = undoForMove("", destination, uids, uidMap);
  return plan ? { kind: "delete", folder: destination, uids: plan.uids } : null;
}

const MAX_UIDS = 1000;

/** Checks a plan read back from storage before anything is done with it. */
export function isUndoPlan(value: unknown): value is UndoPlan {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  const folderOk = (f: unknown) => typeof f === "string" && f.length > 0 && f.length <= 500 && !/[\u0000-\u001f]/.test(f);
  const uidsOk =
    Array.isArray(p.uids) && p.uids.length > 0 && p.uids.length <= MAX_UIDS && p.uids.every((u) => typeof u === "number" && Number.isInteger(u) && u > 0 && u <= 0xffffffff);
  if (!folderOk(p.folder) || !uidsOk) return false;
  if (p.kind === "flags") return (p.flag === "\\Seen" || p.flag === "\\Flagged" || p.flag === "$RexoPinned" || (typeof p.flag === "string" && LABEL_KEYWORD.test(p.flag))) && typeof p.add === "boolean";
  if (p.kind === "move" || p.kind === "unsnooze") return folderOk(p.target) && p.target !== p.folder;
  return p.kind === "delete";
}
