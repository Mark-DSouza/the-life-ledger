/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { mergePositions, revertOptimistic } from "./optimistic-items";

type Item = { id: string; parentId: string | null; position: number; content: string };

const item = (
  id: string,
  position: number,
  content = id,
  parentId: string | null = null,
): Item => ({
  id,
  parentId,
  position,
  content,
});

describe("mergePositions", () => {
  test("takes the server's positions for the items both lists have", () => {
    const current = [item("a", 1.5), item("b", 1.75), item("c", 2)];
    const fresh = [item("a", 0), item("b", 1), item("c", 2)];
    expect(mergePositions(current, fresh)).toEqual([item("a", 0), item("b", 1), item("c", 2)]);
  });

  test("keeps an optimistic create the snapshot doesn't have yet", () => {
    const current = [item("a", 1.5), item("tmp", 3)];
    const fresh = [item("a", 0)];
    expect(mergePositions(current, fresh)).toEqual([item("a", 0), item("tmp", 3)]);
  });

  test("keeps local edits still in flight rather than the snapshot's older fields", () => {
    const current = [item("a", 1.5, "edited locally", "p")];
    const fresh = [item("a", 0, "as the server had it", null)];
    expect(mergePositions(current, fresh)).toEqual([item("a", 0, "edited locally", "p")]);
  });

  test("doesn't bring back an item deleted locally since the snapshot was taken", () => {
    const current = [item("a", 1.5)];
    const fresh = [item("a", 0), item("gone", 1)];
    expect(mergePositions(current, fresh)).toEqual([item("a", 0)]);
  });
});

describe("revertOptimistic", () => {
  test("undoes a failed field change", () => {
    const before = [item("a", 0, "old")];
    const after = [item("a", 0, "new")];
    expect(revertOptimistic(after, before, after)).toEqual(before);
  });

  test("keeps a change to another item that landed while the failed one was in flight", () => {
    const before = [item("a", 0, "old"), item("b", 1)];
    const after = [item("a", 0, "new"), item("b", 1)];
    const current = [item("a", 0, "new"), item("b", 1, "b edited since")];
    expect(revertOptimistic(current, before, after)).toEqual([
      item("a", 0, "old"),
      item("b", 1, "b edited since"),
    ]);
  });

  test("keeps another field of the same item that changed since", () => {
    // A failed move, while an edit to the same item went through.
    const before = [item("a", 0, "old")];
    const after = [item("a", 5, "old", "p")];
    const current = [item("a", 5, "edited since", "p")];
    expect(revertOptimistic(current, before, after)).toEqual([item("a", 0, "edited since")]);
  });

  test("leaves a field that a later change has overwritten", () => {
    const before = [item("a", 0, "first")];
    const after = [item("a", 0, "second")];
    const current = [item("a", 0, "third")];
    expect(revertOptimistic(current, before, after)).toEqual([item("a", 0, "third")]);
  });

  test("removes an item the transform added, and nothing added since", () => {
    const before = [item("a", 0)];
    const after = [item("a", 0), item("tmp", 1)];
    const current = [item("a", 0), item("tmp", 1), item("tmp2", 2)];
    expect(revertOptimistic(current, before, after)).toEqual([item("a", 0), item("tmp2", 2)]);
  });

  test("brings back every item a failed delete removed", () => {
    const before = [item("a", 0), item("a1", 0, "a1", "a"), item("b", 1)];
    const after = [item("b", 1)];
    const current = [item("b", 1, "b edited since")];
    expect(revertOptimistic(current, before, after)).toEqual([
      item("b", 1, "b edited since"),
      item("a", 0),
      item("a1", 0, "a1", "a"),
    ]);
  });
});
