/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  flattenTree,
  getDescendantIds,
  hasUndoneChildren,
  hideCollapsed,
  idsWithUndoneDescendants,
  nextSiblingPosition,
  type TreeNode,
} from "./offloader-tree";

function node(id: string, parentId: string | null, position: number, done = false): TreeNode {
  return { id, parentId, position, done };
}

// Deliberately shuffled, and siblings out of position order, so every test
// that reads order exercises the sort rather than the input's accident.
//
//   a            (0)
//   ├─ a2        (1)
//   │  └─ a2x    (0)
//   └─ a1        (0, done)
//   b            (1)
//   └─ b1        (0)
//      └─ b1i    (0)
//         └─ b1ii (0)
const items: TreeNode[] = [
  node("b1ii", "b1i", 0),
  node("a2", "a", 1),
  node("b", null, 1),
  node("a1", "a", 0, true),
  node("b1", "b", 0),
  node("a", null, 0),
  node("a2x", "a2", 0),
  node("b1i", "b1", 0),
];

describe("flattenTree", () => {
  test("is depth-first, with each sibling group in position order", () => {
    expect(flattenTree(items).map((i) => i.id)).toEqual([
      "a",
      "a1",
      "a2",
      "a2x",
      "b",
      "b1",
      "b1i",
      "b1ii",
    ]);
  });

  test("derives depth from the parent chain, with no limit on how deep it goes", () => {
    const depths = Object.fromEntries(flattenTree(items).map((i) => [i.id, i.depth]));
    expect(depths).toEqual({ a: 0, a1: 1, a2: 1, a2x: 2, b: 0, b1: 1, b1i: 2, b1ii: 3 });
  });

  test("keeps every field of the input item", () => {
    const [first] = flattenTree([{ ...node("x", null, 0), content: "hello" }]);
    expect(first).toEqual({
      id: "x",
      parentId: null,
      position: 0,
      done: false,
      content: "hello",
      depth: 0,
    });
  });

  test("returns nothing for an empty list", () => {
    expect(flattenTree([])).toEqual([]);
  });

  test("drops an item whose parent is not in the list rather than inventing a root for it", () => {
    expect(flattenTree([node("a", null, 0), node("orphan", "gone", 0)]).map((i) => i.id)).toEqual([
      "a",
    ]);
  });
});

describe("getDescendantIds", () => {
  test("returns the whole subtree, at every depth, excluding the item itself", () => {
    expect(getDescendantIds(items, "b")).toEqual(new Set(["b1", "b1i", "b1ii"]));
    expect(getDescendantIds(items, "a")).toEqual(new Set(["a1", "a2", "a2x"]));
  });

  test("is empty for a leaf", () => {
    expect(getDescendantIds(items, "b1ii").size).toBe(0);
  });

  test("is empty for an id that isn't in the list", () => {
    expect(getDescendantIds(items, "nope").size).toBe(0);
  });
});

describe("hasUndoneChildren", () => {
  test("is true while any direct child is un-done", () => {
    expect(hasUndoneChildren(items, "a")).toBe(true);
  });

  test("is false once every direct child is done", () => {
    const allDone = items.map((i) => (i.parentId === "a" ? { ...i, done: true } : i));
    expect(hasUndoneChildren(allDone, "a")).toBe(false);
  });

  test("is false for a leaf, since there is nothing left to finish", () => {
    expect(hasUndoneChildren(items, "a1")).toBe(false);
  });

  test("looks at direct children only, not deeper descendants", () => {
    // a2 is a direct child of a; a2x (un-done) is a grandchild. Marking a2
    // done leaves only the grandchild un-done, which must not block a.
    const childrenDone = items.map((i) => (i.id === "a2" ? { ...i, done: true } : i));
    expect(hasUndoneChildren(childrenDone, "a")).toBe(false);
  });

  test("is unblocked by removing the un-done child, not only by finishing it", () => {
    expect(
      hasUndoneChildren(
        items.filter((i) => i.id !== "a2"),
        "a",
      ),
    ).toBe(false);
  });

  test("doesn't count the item's own done state", () => {
    expect(hasUndoneChildren([node("solo", null, 0, false)], "solo")).toBe(false);
  });
});

describe("idsWithUndoneDescendants", () => {
  test("names every ancestor of an un-done item, at any distance", () => {
    // Un-done: a2, a2x, b, b1, b1i, b1ii. Their ancestors are what's blocked.
    expect(idsWithUndoneDescendants(items)).toEqual(new Set(["a", "a2", "b", "b1", "b1i"]));
  });

  test("blocks a parent whose only un-done item is a grandchild under a done child", () => {
    // The case the direct-children gate misses: deleting p would cascade
    // through the done child c and take the un-done g with it.
    const tree = [node("p", null, 0), node("c", "p", 0, true), node("g", "c", 0)];
    expect(hasUndoneChildren(tree, "p")).toBe(false);
    expect(idsWithUndoneDescendants(tree).has("p")).toBe(true);
  });

  test("names nothing once the whole subtree is done", () => {
    const allDone = items.map((i) => ({ ...i, done: true }));
    expect(idsWithUndoneDescendants(allDone).size).toBe(0);
  });

  test("never names a leaf", () => {
    expect(idsWithUndoneDescendants(items).has("b1ii")).toBe(false);
  });
});

describe("hideCollapsed", () => {
  const flat = flattenTree(items);
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  test("shows everything when nothing is collapsed", () => {
    expect(ids(hideCollapsed(flat, new Set()))).toEqual(ids(flat));
  });

  test("hides a collapsed item's whole subtree but keeps the item itself", () => {
    expect(ids(hideCollapsed(flat, new Set(["b1"])))).toEqual(["a", "a1", "a2", "a2x", "b", "b1"]);
  });

  test("leaves the rows after the collapsed subtree visible", () => {
    expect(ids(hideCollapsed(flat, new Set(["a"])))).toEqual(["a", "b", "b1", "b1i", "b1ii"]);
  });

  test("a collapsed item inside a collapsed subtree changes nothing further", () => {
    expect(ids(hideCollapsed(flat, new Set(["b", "b1i"])))).toEqual(["a", "a1", "a2", "a2x", "b"]);
  });

  test("collapsing a leaf hides nothing", () => {
    expect(ids(hideCollapsed(flat, new Set(["b1ii"])))).toEqual(ids(flat));
  });
});

describe("nextSiblingPosition", () => {
  test("goes one past the highest position among the new item's siblings", () => {
    expect(nextSiblingPosition(items, "a")).toBe(2);
    expect(nextSiblingPosition(items, null)).toBe(2);
  });

  test("is 1 for the first child, matching the server's append", () => {
    expect(nextSiblingPosition(items, "b1ii")).toBe(1);
  });
});
