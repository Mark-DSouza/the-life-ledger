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

/** For each collapsed row `hideCollapsed` would still show, how many rows
 * beneath it, at any depth, it hides — what a "+N" marker on it counts. A
 * collapsed leaf hides nothing and is left out. Same depth-first reliance
 * as `hideCollapsed`. */
export function hiddenCounts<T extends TreeNode>(
  flat: Flat<T>[],
  collapsed: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < flat.length; i++) {
    if (!collapsed.has(flat[i].id)) continue;
    let end = i + 1;
    while (end < flat.length && flat[end].depth > flat[i].depth) end++;
    if (end > i + 1) counts.set(flat[i].id, end - i - 1);
    // Whatever it hides, a collapsed row among it included, is not shown.
    i = end - 1;
  }
  return counts;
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

/** Where a move puts an item: its new parent, and the siblings it lands
 * between — the arguments `reorderOffloaderItem`/`reparentOffloaderItem`
 * take. */
export type MoveTarget = {
  parentId: string | null;
  beforeSiblingId: string | null;
  afterSiblingId: string | null;
};

/** Where an in-flight drag would put the active item: its move target, and
 * the depth it would be drawn at there. */
export type Projection = MoveTarget & { depth: number };

/** `parentId`'s children nearest `position` on either side, leaving out
 * `exceptId`: the last one before it and the first one after it, by
 * position (null where there is none). */
function siblingsAround<T extends TreeNode>(
  items: T[],
  parentId: string | null,
  position: number,
  exceptId: string,
): { before: T | null; after: T | null } {
  let before: T | null = null;
  let after: T | null = null;
  for (const i of items) {
    if (i.parentId !== parentId || i.id === exceptId) continue;
    if (i.position < position && (!before || i.position > before.position)) before = i;
    if (i.position > position && (!after || i.position < after.position)) after = i;
  }
  return { before, after };
}

/** Whether moving `id` to `to` would leave it exactly where it is — same
 * parent, same neighbours on both sides — so there is nothing to write. A
 * drag let go where it started projects that. */
export function isAlreadyThere(items: TreeNode[], id: string, to: MoveTarget): boolean {
  const current = items.find((i) => i.id === id);
  if (!current || current.parentId !== to.parentId) return false;
  const { before, after } = siblingsAround(items, current.parentId, current.position, id);
  return (before?.id ?? null) === to.beforeSiblingId && (after?.id ?? null) === to.afterSiblingId;
}

/**
 * Projects a drag of `activeId` over `overId`, `offsetX` pixels sideways, in
 * the dnd-kit sortable-tree manner: the vertical slot comes from the row
 * being hovered, the depth from the horizontal offset in `indentWidth`
 * steps, clamped to what the neighbours in that slot allow.
 *
 * `rows` is the list as rendered for the drag, and must already leave out
 * the active item's descendants (`hideCollapsed` with the active id added
 * to the collapsed set does that). That omission is what makes dropping an
 * item into its own subtree impossible: a descendant is never a slot, so
 * there is nothing to reject. Hovering an id that isn't in `rows` projects
 * nothing. `items` is the full list, so a sibling hidden inside a collapsed
 * subtree still counts as a neighbour.
 */
export function getProjection<T extends TreeNode>(
  rows: Flat<T>[],
  items: TreeNode[],
  activeId: string,
  overId: string,
  offsetX: number,
  indentWidth: number,
): Projection | null {
  const activeIndex = rows.findIndex((r) => r.id === activeId);
  const overIndex = rows.findIndex((r) => r.id === overId);
  if (activeIndex === -1 || overIndex === -1) return null;
  const active = rows[activeIndex];

  // The list with the active row lifted out; dropping it into the hovered
  // slot puts it between withoutActive[overIndex - 1] and
  // withoutActive[overIndex].
  const withoutActive = rows.filter((_, i) => i !== activeIndex);
  const previous = withoutActive[overIndex - 1];
  const next = withoutActive[overIndex];
  const maxDepth = previous ? previous.depth + 1 : 0;
  const minDepth = next ? next.depth : 0;
  const wanted = active.depth + Math.round(offsetX / indentWidth);
  const depth = Math.min(Math.max(wanted, minDepth), maxDepth);

  // Walking back up from the slot, the first row at `depth` is the sibling
  // just before it; a row shallower than `depth` first means there is none,
  // and that row is the parent. Rows are depth-first, so it is depth - 1.
  let parentId: string | null = null;
  let before: Flat<T> | null = null;
  for (let i = overIndex - 1; i >= 0; i--) {
    const row = withoutActive[i];
    if (row.depth === depth) {
      before = row;
      parentId = row.parentId;
      break;
    }
    if (row.depth < depth) {
      parentId = row.id;
      break;
    }
  }

  // With no sibling before the slot, it is the first: everything is after.
  const { after } = siblingsAround(items, parentId, before?.position ?? -Infinity, activeId);

  return {
    depth,
    parentId,
    beforeSiblingId: before?.id ?? null,
    afterSiblingId: after?.id ?? null,
  };
}

/**
 * The sideways drag offset for a keyboard drag, which has no pointer to
 * take one from: `direction` tiers from the depth `offsetX` currently
 * projects (-1 shallower, 1 deeper, 0 the same), as a whole number of
 * `indentWidth`s. Null when the slot's neighbours allow no further that
 * way. Starting from the projected depth rather than `offsetX` itself means
 * an offset past the slot's limits never has to be walked back first.
 * Arguments as `getProjection`'s.
 */
export function keyboardDepthOffset<T extends TreeNode>(
  rows: Flat<T>[],
  items: TreeNode[],
  activeId: string,
  overId: string,
  offsetX: number,
  indentWidth: number,
  direction: -1 | 0 | 1,
): number | null {
  const active = rows.find((r) => r.id === activeId);
  const current = getProjection(rows, items, activeId, overId, offsetX, indentWidth);
  if (!active || !current) return null;
  const depth = current.depth + direction;
  const offset = (depth - active.depth) * indentWidth;
  const reached = getProjection(rows, items, activeId, overId, offset, indentWidth);
  return reached?.depth === depth ? offset : null;
}

/** The optimistic local side of a drop: one item gets a new parent and a
 * position between the named siblings, and nothing else changes — its
 * descendants point at it by id, so the subtree moves with it as is. */
export function moveItem<T extends TreeNode>(items: T[], id: string, to: MoveTarget): T[] {
  const positionOf = (siblingId: string | null) =>
    items.find((i) => i.id === siblingId)?.position ?? null;
  const position = positionBetween(positionOf(to.beforeSiblingId), positionOf(to.afterSiblingId));
  return items.map((i) => (i.id === id ? { ...i, parentId: to.parentId, position } : i));
}

/** Where a moved item lands between its new neighbours' positions (null for
 * no neighbour on that side), for the optimistic update. Mirrors the
 * server's `computeMidpoint` exactly, and is exact in floating point too:
 * positions start as integers and only ever halve or step by one, so each
 * is a dyadic rational a double holds without rounding until well past the
 * server's renormalize threshold of 20 decimal places (20 halvings). */
export function positionBetween(before: number | null, after: number | null): number {
  if (before !== null && after !== null) return (before + after) / 2;
  if (before !== null) return before + 1;
  if (after !== null) return after - 1;
  return 0;
}
