// Pure tree math over Offloader's flat, self-referencing item list (ADR
// 0002). The flat array is the single source of truth; every tree view — the
// indented list now, the tree diagram and drag projection later — is derived
// from it here rather than kept as a parallel structure.

/** The fields the tree math reads. `OffloaderItem` satisfies it. */
export type TreeNode = {
  id: string;
  parentId: string | null;
  position: number;
  done: boolean;
};

export type Flat<T extends TreeNode> = T & { depth: number };

function groupByParent<T extends TreeNode>(items: T[]): Map<string | null, T[]> {
  const byParent = new Map<string | null, T[]>();
  for (const item of items) {
    const siblings = byParent.get(item.parentId);
    if (siblings) siblings.push(item);
    else byParent.set(item.parentId, [item]);
  }
  return byParent;
}

/** Depth-first, position-ordered flattening, with depth derived from the
 * parent chain (there is no stored depth column). An item whose parent is
 * absent from `items` is unreachable from a root and is left out. */
export function flattenTree<T extends TreeNode>(items: T[]): Flat<T>[] {
  const byParent = groupByParent(items);
  for (const siblings of byParent.values()) siblings.sort((a, b) => a.position - b.position);

  const out: Flat<T>[] = [];
  // Iterative, so depth is bounded by memory rather than the call stack.
  const stack: { item: T; depth: number }[] = (byParent.get(null) ?? [])
    .map((item) => ({ item, depth: 0 }))
    .reverse();
  while (stack.length) {
    const { item, depth } = stack.pop()!;
    out.push({ ...item, depth });
    const children = byParent.get(item.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--)
      stack.push({ item: children[i], depth: depth + 1 });
  }
  return out;
}

/** Every id in `id`'s subtree, at any depth, not including `id` itself. */
export function getDescendantIds(items: TreeNode[], id: string): Set<string> {
  const byParent = groupByParent(items);
  const ids = new Set<string>();
  const frontier = [id];
  while (frontier.length) {
    for (const child of byParent.get(frontier.pop()!) ?? []) {
      ids.add(child.id);
      frontier.push(child.id);
    }
  }
  return ids;
}

/** The done gate, mirroring `toggleOffloaderItemDone`: marking an item done
 * is blocked while any *direct* child is un-done. Not a statement about the
 * whole subtree — a done child can still have un-done children of its own
 * (by a reply, or by un-marking the grandchild), which is why delete is
 * gated on `idsWithUndoneDescendants` instead. */
export function hasUndoneChildren(items: TreeNode[], id: string): boolean {
  return items.some((i) => i.parentId === id && !i.done);
}

/** The delete gate, mirroring `deleteOffloaderItem`: every item with an
 * un-done item anywhere beneath it. parent_id is ON DELETE CASCADE, so
 * deleting one of these would silently take that un-done work with it.
 * One pass for the whole list: each un-done item marks its ancestors, and
 * the walk stops at the first one already marked. */
export function idsWithUndoneDescendants(items: TreeNode[]): Set<string> {
  const parentOf = new Map(items.map((i) => [i.id, i.parentId]));
  const blocked = new Set<string>();
  for (const item of items) {
    if (item.done) continue;
    let ancestor = item.parentId;
    while (ancestor !== null && !blocked.has(ancestor) && parentOf.has(ancestor)) {
      blocked.add(ancestor);
      ancestor = parentOf.get(ancestor) ?? null;
    }
  }
  return blocked;
}

/** Drops the descendants of every collapsed row from a `flattenTree` result.
 * Relies on its depth-first order: a subtree is the run of rows after its
 * root that are deeper than it. */
export function hideCollapsed<T extends TreeNode>(flat: Flat<T>[], collapsed: ReadonlySet<string>) {
  const out: Flat<T>[] = [];
  let hideDeeperThan = Infinity;
  for (const row of flat) {
    if (row.depth > hideDeeperThan) continue;
    hideDeeperThan = collapsed.has(row.id) ? row.depth : Infinity;
    out.push(row);
  }
  return out;
}

/** Where a new item lands among `parentId`'s children: one past the last,
 * as `createOffloaderItem` does server-side. Used for the optimistic row,
 * which the server's response then replaces. */
export function nextSiblingPosition(items: TreeNode[], parentId: string | null): number {
  let max = 0;
  let any = false;
  for (const i of items) {
    if (i.parentId !== parentId) continue;
    if (!any || i.position > max) max = i.position;
    any = true;
  }
  return max + 1;
}
