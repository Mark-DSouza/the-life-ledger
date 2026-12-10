/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  flattenTree,
  getDescendantIds,
  getProjection,
  hasUndoneChildren,
  hiddenCounts,
  hideCollapsed,
  idsWithUndoneDescendants,
  isAlreadyThere,
  keyboardDepthOffset,
  moveItem,
  nextSiblingPosition,
  positionBetween,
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

describe("hiddenCounts", () => {
  const flat = flattenTree(items);

  test("counts every row a collapsed item hides, at any depth", () => {
    expect(hiddenCounts(flat, new Set(["b"]))).toEqual(new Map([["b", 3]]));
  });

  test("names each visible collapsed item separately", () => {
    expect(hiddenCounts(flat, new Set(["a2", "b1"]))).toEqual(
      new Map([
        ["a2", 1],
        ["b1", 2],
      ]),
    );
  });

  test("leaves out a collapsed item that is itself hidden", () => {
    expect(hiddenCounts(flat, new Set(["b", "b1i"]))).toEqual(new Map([["b", 3]]));
  });

  test("leaves out a collapsed leaf, which hides nothing", () => {
    expect(hiddenCounts(flat, new Set(["b1ii"]))).toEqual(new Map());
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

describe("positionBetween", () => {
  test("is the midpoint of two neighbours", () => {
    expect(positionBetween(1, 2)).toBe(1.5);
  });

  test("goes one past the last sibling when dropped at the end", () => {
    expect(positionBetween(3, null)).toBe(4);
  });

  test("goes one before the first sibling when dropped at the start", () => {
    expect(positionBetween(null, 0)).toBe(-1);
  });

  test("is 0 in an empty sibling group, as the server's computeMidpoint is", () => {
    expect(positionBetween(null, null)).toBe(0);
  });
});

describe("getProjection", () => {
  const INDENT = 28;
  // The list as rendered while `activeId` is dragged: its own subtree is
  // folded away exactly as a collapsed one is, so none of it is droppable.
  const dragRows = (activeId: string, collapsed: string[] = []) =>
    hideCollapsed(flattenTree(items), new Set([...collapsed, activeId]));
  const project = (activeId: string, overId: string, offsetX = 0, collapsed: string[] = []) =>
    getProjection(dragRows(activeId, collapsed), items, activeId, overId, offsetX, INDENT);

  test("dropped above its sibling, an item reorders within its tier", () => {
    expect(project("a2", "a1")).toEqual({
      depth: 1,
      parentId: "a",
      beforeSiblingId: null,
      afterSiblingId: "a1",
    });
  });

  test("dragged three indents left, a depth-3 item is promoted to a root after its thread", () => {
    expect(project("b1ii", "b1ii", -3 * INDENT)).toEqual({
      depth: 0,
      parentId: null,
      beforeSiblingId: "b",
      afterSiblingId: null,
    });
  });

  test("dragged into another thread and one indent right, an item becomes a first child there", () => {
    // a2 (carrying a2x) dropped just below b1, nudged one tier deeper.
    expect(project("a2", "b1", INDENT)).toEqual({
      depth: 2,
      parentId: "b1",
      beforeSiblingId: null,
      afterSiblingId: "b1i",
    });
  });

  test("an offset of under half an indent changes nothing", () => {
    expect(project("a2", "a1", INDENT / 2 - 1)?.depth).toBe(1);
    expect(project("a2", "a1", -(INDENT / 2 - 1))?.depth).toBe(1);
  });

  test("depth is clamped to one below the row above the slot", () => {
    expect(project("a1", "a1", 10 * INDENT)).toMatchObject({ depth: 1, parentId: "a" });
  });

  test("depth is clamped to no shallower than the row below the slot", () => {
    // a1 stays above a2, so it can't leave a's children.
    expect(project("a1", "a1", -10 * INDENT)).toMatchObject({ depth: 1, parentId: "a" });
  });

  test("dropped below a deep subtree at a shallow depth, the parent is found by walking back up", () => {
    expect(project("a1", "b1ii")).toEqual({
      depth: 1,
      parentId: "b",
      beforeSiblingId: "b1",
      afterSiblingId: null,
    });
  });

  test("an item's own descendants are not drop slots", () => {
    expect(project("a", "a2x")).toBeNull();
    expect(project("b", "b1ii")).toBeNull();
  });

  test("a sibling hidden inside a collapsed subtree is still the next neighbour", () => {
    // b collapsed: dropping a1 under b, as its first visible child, must land
    // before b's hidden b1, not collide with it at the same position.
    expect(project("a1", "b", 0, ["b"])).toEqual({
      depth: 1,
      parentId: "b",
      beforeSiblingId: null,
      afterSiblingId: "b1",
    });
  });
});

describe("keyboardDepthOffset", () => {
  const INDENT = 28;
  const dragRows = (activeId: string) => hideCollapsed(flattenTree(items), new Set([activeId]));
  const step = (activeId: string, overId: string, offsetX: number, direction: -1 | 0 | 1) =>
    keyboardDepthOffset(dragRows(activeId), items, activeId, overId, offsetX, INDENT, direction);

  test("a step left or right moves the projected depth by one tier", () => {
    // b1ii, held in its own slot at depth 3, can rise all the way to a root.
    expect(step("b1ii", "b1ii", 0, -1)).toBe(-INDENT);
    expect(step("b1ii", "b1ii", -INDENT, -1)).toBe(-2 * INDENT);
    // a2 under a1 can go one deeper, as a1's child.
    expect(step("a2", "a2", 0, 1)).toBe(INDENT);
  });

  test("is null where the neighbours allow no further", () => {
    // Above a1, a2 can only be a's child: no deeper, no shallower.
    expect(step("a2", "a1", 0, 1)).toBeNull();
    expect(step("a2", "a1", 0, -1)).toBeNull();
  });

  test("steps from the depth drawn, not from an offset dragged past the limit", () => {
    // Five indents right projects depth 3 still, the deepest the slot allows.
    expect(step("b1ii", "b1ii", 5 * INDENT, -1)).toBe(-INDENT);
  });

  test("with no step, snaps the offset to the depth drawn", () => {
    expect(step("b1ii", "b1ii", 5 * INDENT, 0)).toBe(0);
    expect(step("b1ii", "b1ii", -1.4 * INDENT, 0)).toBe(-INDENT);
  });
});

describe("moveItem", () => {
  const order = (list: TreeNode[]) =>
    flattenTree(list).map((r) => `${"  ".repeat(r.depth)}${r.id}`);

  test("reparenting carries the whole subtree, keeping its shape", () => {
    const moved = moveItem(items, "a2", {
      parentId: "b1",
      beforeSiblingId: null,
      afterSiblingId: "b1i",
    });
    expect(order(moved)).toEqual([
      "a",
      "  a1",
      "b",
      "  b1",
      "    a2",
      "      a2x",
      "    b1i",
      "      b1ii",
    ]);
  });

  test("reordering lands the item between the named siblings", () => {
    const moved = moveItem(items, "a2", {
      parentId: "a",
      beforeSiblingId: null,
      afterSiblingId: "a1",
    });
    expect(order(moved).slice(0, 4)).toEqual(["a", "  a2", "    a2x", "  a1"]);
    expect(moved.find((i) => i.id === "a2")?.position).toBe(-1);
  });

  test("leaves the input untouched", () => {
    const before = structuredClone(items);
    moveItem(items, "a2", { parentId: null, beforeSiblingId: "b", afterSiblingId: null });
    expect(items).toEqual(before);
  });
});

describe("isAlreadyThere", () => {
  test("is true for the item's own parent and current neighbours", () => {
    expect(
      isAlreadyThere(items, "a2", { parentId: "a", beforeSiblingId: "a1", afterSiblingId: null }),
    ).toBe(true);
    expect(
      isAlreadyThere(items, "a", { parentId: null, beforeSiblingId: null, afterSiblingId: "b" }),
    ).toBe(true);
  });

  test("is false for another slot among the same siblings", () => {
    expect(
      isAlreadyThere(items, "a2", { parentId: "a", beforeSiblingId: null, afterSiblingId: "a1" }),
    ).toBe(false);
  });

  test("is false for another parent, even one with no children to stand between", () => {
    expect(
      isAlreadyThere(items, "a1", { parentId: "a2x", beforeSiblingId: null, afterSiblingId: null }),
    ).toBe(false);
  });

  test("is false for an id that isn't in the list", () => {
    expect(
      isAlreadyThere(items, "zz", { parentId: null, beforeSiblingId: null, afterSiblingId: null }),
    ).toBe(false);
  });
});
