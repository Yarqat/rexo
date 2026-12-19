/**
 * Would making `groupId` contain `nestedIds` create a circle? `edges` maps
 * each group id to the ids of the groups it currently contains. Returns the
 * circle as a list of ids (starting and ending at `groupId`), or null.
 */
export function findGroupLoop(groupId: string, nestedIds: string[], edges: ReadonlyMap<string, readonly string[]>): string[] | null {
  for (const start of nestedIds) {
    if (start === groupId) return [groupId, groupId];
    // Depth-first search from each new member, remembering the path.
    const stack: Array<{ id: string; path: string[] }> = [{ id: start, path: [groupId, start] }];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const { id, path } = stack.pop() as { id: string; path: string[] };
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of edges.get(id) ?? []) {
        if (next === groupId) return [...path, groupId];
        if (!seen.has(next)) stack.push({ id: next, path: [...path, next] });
      }
    }
  }
  return null;
}
