// Hand-rolled left-to-right layout for the Offloader tree diagram, per
// https://github.com/Mark-DSouza/the-life-ledger/blob/research/offloader-tree-layout/docs/research/offloader-tree-layout.md
// (on its research branch, not this one): x is a pure function of depth, y a
// single post-order pass (leaves take the next row on a running cursor, a
// parent the midpoint of its first and last child). The tree is strict — one
// parent each, order already fixed by `position` — so there is nothing for
// d3-hierarchy, dagre or elkjs's generality to do.
import type { Flat, TreeNode } from "./offloader-tree";

export type LayoutOptions = {
  /** Horizontal distance between one tier and the next. */
  tierWidth: number;
  /** Vertical distance between one leaf and the next. */
  rowHeight: number;
};

export type PositionedNode<T extends TreeNode> = Flat<T> & { x: number; y: number };

/** A branch line, from the parent's point (x1, y1) to the child's (x2, y2). */
export type TreeEdge = {
  parentId: string;
  childId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type TreeLayout<T extends TreeNode> = {
  nodes: PositionedNode<T>[];
  edges: TreeEdge[];
  /** The largest node x and y: the points' extent, before any room for
   * dots or labels, which is the renderer's to add. */
  width: number;
  height: number;
};

/** Positions every row of a `flattenTree` result (optionally passed through
 * `hideCollapsed`: a collapsed parent is then laid out as a leaf). Relies on
 * that depth-first order, and is iterative over it, so depth is bounded by
 * memory rather than the call stack. */
export function layoutTree<T extends TreeNode>(
  flat: Flat<T>[],
  { tierWidth, rowHeight }: LayoutOptions,
): TreeLayout<T> {
  const y = new Array<number>(flat.length);

  // Leaves, top to bottom. `flat` is depth-first, so a row is a leaf exactly
  // when the row after it is no deeper, and its leaves are already in the
  // order a post-order walk would reach them.
  let cursor = 0;
  flat.forEach((row, i) => {
    const next = flat[i + 1];
    if (!next || next.depth <= row.depth) y[i] = cursor++ * rowHeight;
  });

  // Parents, bottom to top, so every child is placed before its parent is
  // reached. Walking backwards, a parent's last child is the first of them
  // seen and its first child the last.
  const childSpan = new Map<string, { first: number; last: number }>();
  for (let i = flat.length - 1; i >= 0; i--) {
    const row = flat[i];
    const span = childSpan.get(row.id);
    if (span) y[i] = (span.first + span.last) / 2;
    if (row.parentId === null) continue;
    const parentSpan = childSpan.get(row.parentId);
    if (parentSpan) parentSpan.first = y[i];
    else childSpan.set(row.parentId, { first: y[i], last: y[i] });
  }

  const nodes = flat.map((n, i) => ({ ...n, x: n.depth * tierWidth, y: y[i] }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges: TreeEdge[] = [];
  for (const child of nodes) {
    const parent = child.parentId === null ? undefined : byId.get(child.parentId);
    if (!parent) continue;
    edges.push({
      parentId: parent.id,
      childId: child.id,
      x1: parent.x,
      y1: parent.y,
      x2: child.x,
      y2: child.y,
    });
  }

  let width = 0;
  for (const n of nodes) width = Math.max(width, n.x);
  // The bottom node is always the last leaf placed.
  const height = cursor > 0 ? (cursor - 1) * rowHeight : 0;

  return { nodes, edges, width, height };
}
