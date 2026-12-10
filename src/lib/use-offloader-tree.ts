import { useMemo, useState } from "react";
import { useOffloaderItems } from "./use-offloader-items";
import {
  flattenTree,
  getProjection,
  hiddenCounts,
  hideCollapsed,
  moveItem,
  type Flat,
  type Projection,
} from "./offloader-tree";
import type { OffloaderItem } from "./offloader.functions";

/** Horizontal step per tier in the list, and the unit the drag projection
 * turns a sideways drag offset into depth with. */
export const INDENT_WIDTH = 28;

export type Drag = { activeId: string; overId: string | null; offsetX: number };

/**
 * The one tree-state instance the Offloader page shares between its panels:
 * the persisted items plus the view state over them (collapsed threads, the
 * in-flight drag) and everything derived from both. The list and the tree
 * diagram each read from the same instance, so they stay in sync by
 * construction — there is no second copy of the data to keep up to date.
 */
export function useOffloaderTree() {
  const persisted = useOffloaderItems();
  const { items, move } = persisted;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [drag, setDrag] = useState<Drag | null>(null);

  const flat = useMemo(() => flattenTree(items), [items]);
  // While dragging, the active item's subtree is folded away exactly as a
  // collapsed one is: it travels with the item rather than being a set of
  // places to drop it. getProjection relies on that to make dropping an
  // item into its own subtree impossible rather than merely rejected.
  const rows = useMemo(() => {
    const folded = drag ? new Set(collapsed).add(drag.activeId) : collapsed;
    return hideCollapsed(flat, folded);
  }, [flat, collapsed, drag]);

  const projection = useMemo<Projection | null>(
    () =>
      drag?.overId
        ? getProjection(rows, items, drag.activeId, drag.overId, drag.offsetX, INDENT_WIDTH)
        : null,
    [rows, items, drag],
  );

  // What the tree diagram draws: the tree as it would be if the drag were
  // dropped right now, so its branches redraw live mid-drag. The active item
  // takes the projection's parent (and position) before flattening, its
  // subtree following by parent id. The projected parent is drawn expanded,
  // as the drop will leave it. A collapsed node keeps a count of what it
  // hides, so the diagram can mark it rather than drop its subtree silently.
  const diagram = useMemo<{
    rows: Flat<OffloaderItem>[];
    hiddenCounts: Map<string, number>;
  }>(() => {
    let source = flat;
    let folded = collapsed;
    if (drag && projection) {
      source = flattenTree(moveItem(items, drag.activeId, projection));
      if (projection.parentId !== null) {
        const unfolded = new Set(collapsed);
        unfolded.delete(projection.parentId);
        folded = unfolded;
      }
    }
    return { rows: hideCollapsed(source, folded), hiddenCounts: hiddenCounts(source, folded) };
  }, [flat, items, collapsed, drag, projection]);

  const toggleCollapsed = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const expand = (id: string) =>
    setCollapsed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });

  const startDrag = (id: string) => setDrag({ activeId: id, overId: id, offsetX: 0 });
  const dragTo = (offsetX: number) => setDrag((d) => d && { ...d, offsetX });
  const dragOver = (overId: string | null) => setDrag((d) => d && { ...d, overId });
  const cancelDrag = () => setDrag(null);
  const drop = () => {
    if (drag && projection) {
      const { parentId, beforeSiblingId, afterSiblingId } = projection;
      move(drag.activeId, { parentId, beforeSiblingId, afterSiblingId });
      // Dropped into a collapsed thread, it would vanish on release.
      if (parentId !== null) expand(parentId);
    }
    setDrag(null);
  };

  return {
    ...persisted,
    flat,
    rows,
    diagramRows: diagram.rows,
    diagramHiddenCounts: diagram.hiddenCounts,
    collapsed,
    drag,
    projection,
    toggleCollapsed,
    expand,
    startDrag,
    dragTo,
    dragOver,
    drop,
    cancelDrag,
  } as const;
}

export type OffloaderTree = ReturnType<typeof useOffloaderTree>;
