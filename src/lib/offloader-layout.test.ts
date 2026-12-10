/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { flattenTree, hideCollapsed, type TreeNode } from "./offloader-tree";
import { layoutTree } from "./offloader-layout";

const OPTS = { tierWidth: 100, rowHeight: 20 };

function item(id: string, parentId: string | null, position: number): TreeNode {
  return { id, parentId, position, done: false };
}

/** Each node's `[x, y]`, keyed by id. */
function coords(items: TreeNode[]) {
  const { nodes } = layoutTree(flattenTree(items), OPTS);
  return Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y]]));
}

describe("layoutTree", () => {
  test("each child gets one branch from its parent's point to its own", () => {
    const { edges } = layoutTree(
      flattenTree([item("a", null, 0), item("b", "a", 0), item("c", "a", 1), item("d", null, 1)]),
      OPTS,
    );
    expect(edges).toEqual([
      { parentId: "a", childId: "b", x1: 0, y1: 10, x2: 100, y2: 0 },
      { parentId: "a", childId: "c", x1: 0, y1: 10, x2: 100, y2: 20 },
    ]);
  });

  test("a lone root sits at the origin", () => {
    expect(coords([item("a", null, 0)])).toEqual({ a: [0, 0] });
  });

  test("leaves take the next row down, in position order", () => {
    expect(coords([item("b", null, 1), item("c", null, 2), item("a", null, 0)])).toEqual({
      a: [0, 0],
      b: [0, 20],
      c: [0, 40],
    });
  });

  test("a parent sits a tier left of its children, midway between the first and last", () => {
    // a ─┬─ b ─┬─ c
    //    │     └─ d
    //    └─ e
    expect(
      coords([
        item("a", null, 0),
        item("b", "a", 0),
        item("c", "b", 0),
        item("d", "b", 1),
        item("e", "a", 1),
      ]),
    ).toEqual({
      c: [200, 0],
      d: [200, 20],
      e: [100, 40],
      b: [100, 10],
      // Midway between b (10) and e (40): its children, not its leaves.
      a: [0, 25],
    });
  });

  test("reports the furthest point right and down, for sizing the drawing", () => {
    const layout = layoutTree(
      flattenTree([item("a", null, 0), item("b", "a", 0), item("c", "b", 0), item("d", null, 1)]),
      OPTS,
    );
    expect([layout.width, layout.height]).toEqual([200, 20]);
    expect(layoutTree([], OPTS)).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
  });

  test("a collapsed parent, its subtree hidden, takes a row of its own like a leaf", () => {
    const items = [item("a", null, 0), item("b", "a", 0), item("c", "a", 1), item("d", null, 1)];
    const { nodes, edges } = layoutTree(hideCollapsed(flattenTree(items), new Set(["a"])), OPTS);
    expect(nodes.map((n) => [n.id, n.x, n.y])).toEqual([
      ["a", 0, 0],
      ["d", 0, 20],
    ]);
    expect(edges).toEqual([]);
  });

  test("lays out a chain far deeper than the call stack", () => {
    const depth = 100_000;
    const chain = Array.from({ length: depth }, (_, i) =>
      item(`n${i}`, i === 0 ? null : `n${i - 1}`, 0),
    );
    const layout = layoutTree(flattenTree(chain), OPTS);
    expect(layout.width).toBe((depth - 1) * 100);
    expect(layout.nodes.every((n) => n.y === 0)).toBe(true);
  });

  test("an only child sits level with its parent", () => {
    expect(coords([item("a", null, 0), item("b", "a", 0), item("c", null, 1)])).toEqual({
      a: [0, 0],
      b: [100, 0],
      c: [0, 20],
    });
  });
});
