import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  listOffloaderItems,
  createOffloaderItem,
  updateOffloaderItemContent,
  toggleOffloaderItemDone,
  deleteOffloaderItem,
  reorderOffloaderItem,
  reparentOffloaderItem,
  type OffloaderItem,
} from "./offloader.functions";
import { useAuth } from "./auth";
import { getDescendantIds, moveItem, nextSiblingPosition, type Projection } from "./offloader-tree";
import { mergePositions, revertOptimistic } from "./optimistic-items";

/** Applies a local transform immediately, then fires the mutation; undoes
 * the transform if the mutation fails. Shared by every mutation here
 * that doesn't need the server's response (unlike addItem, which
 * replaces its optimistic placeholder with the created row on success).
 * The undo reverts only what this transform changed, not the whole list to
 * how it was, since other mutations may have landed while this one was in
 * flight. */
async function applyOptimistic(
  setItems: Dispatch<SetStateAction<OffloaderItem[]>>,
  transform: (prev: OffloaderItem[]) => OffloaderItem[],
  mutate: () => Promise<void>,
) {
  let before: OffloaderItem[] = [];
  let after: OffloaderItem[] = [];
  setItems((prev) => {
    before = prev;
    after = transform(prev);
    return after;
  });
  try {
    await mutate();
  } catch {
    setItems((current) => revertOptimistic(current, before, after));
  }
}

/** Whether a same-parent drop names the item's current neighbours, i.e. it
 * was let go where it started and there is nothing to write. */
function isWhereItIs(
  items: OffloaderItem[],
  current: OffloaderItem,
  to: Omit<Projection, "depth">,
): boolean {
  let before: OffloaderItem | null = null;
  let after: OffloaderItem | null = null;
  for (const i of items) {
    if (i.parentId !== current.parentId || i.id === current.id) continue;
    if (i.position < current.position && (!before || i.position > before.position)) before = i;
    if (i.position > current.position && (!after || i.position < after.position)) after = i;
  }
  return (before?.id ?? null) === to.beforeSiblingId && (after?.id ?? null) === to.afterSiblingId;
}

/**
 * Offloader is an unbounded, append-heavy flat list, not a bounded weekly
 * blob — so unlike every other section it does not use useUserData's
 * debounced whole-blob resave. Each mutation updates local state
 * optimistically and immediately fires its matching single-row server fn.
 */
export function useOffloaderItems() {
  const { user } = useAuth();
  const userId = user?.id;
  const [items, setItems] = useState<OffloaderItem[]>([]);
  const [loading, setLoading] = useState<boolean>(!!userId);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());

  const list = useServerFn(listOffloaderItems);
  const create = useServerFn(createOffloaderItem);
  const updateContent = useServerFn(updateOffloaderItemContent);
  const toggleDone = useServerFn(toggleOffloaderItemDone);
  const removeItem = useServerFn(deleteOffloaderItem);
  const reorder = useServerFn(reorderOffloaderItem);
  const reparent = useServerFn(reparentOffloaderItem);

  useEffect(() => {
    let cancelled = false;
    if (!userId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    list()
      .then((data) => {
        if (cancelled) return;
        setItems(data);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setItems([]);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Every mutation function below assumes the initial load has already
  // landed (editContent/setDone/deleteItem's controls only render once
  // `loading` is false anyway; addItem's capture-bar caller
  // is responsible for the same guard, since it's the one control visible
  // during the load). Without that, a mutation could fire against a still-
  // empty `items` before list() resolves, and the load's snapshot arriving
  // afterward would have no way to distinguish "nothing existed" from
  // "something new was just added" without discarding real server data.
  /** Appends an item under `parentId` (null for a new root thread). The
   * optimistic row carries a client-made id until the server's row replaces
   * it, so that id is reported by `isPending` meanwhile: a reply sent
   * against it would name a parent the database has never seen. */
  async function addItem(parentId: string | null, content: string) {
    const trimmed = content.trim();
    if (!trimmed || !userId || loading) return;
    if (parentId !== null && pendingIds.has(parentId)) return;
    const optimisticId = crypto.randomUUID();
    const now = new Date().toISOString();
    setPendingIds((prev) => new Set(prev).add(optimisticId));
    setItems((prev) => [
      ...prev,
      {
        id: optimisticId,
        parentId,
        content: trimmed,
        done: false,
        position: nextSiblingPosition(prev, parentId),
        createdAt: now,
        updatedAt: now,
      },
    ]);
    try {
      const created = await create({ data: { parentId, content: trimmed } });
      setItems((prev) => prev.map((it) => (it.id === optimisticId ? created : it)));
    } catch {
      setItems((prev) => prev.filter((it) => it.id !== optimisticId));
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(optimisticId);
        return next;
      });
    }
  }

  async function editContent(id: string, content: string) {
    const trimmed = content.trim();
    if (!trimmed) return;
    await applyOptimistic(
      setItems,
      (prev) => prev.map((it) => (it.id === id ? { ...it, content: trimmed } : it)),
      () => updateContent({ data: { id, content: trimmed } }),
    );
  }

  async function setDone(id: string, done: boolean) {
    await applyOptimistic(
      setItems,
      (prev) => prev.map((it) => (it.id === id ? { ...it, done } : it)),
      () => toggleDone({ data: { id, done } }),
    );
  }

  async function deleteItem(id: string) {
    await applyOptimistic(
      setItems,
      // parent_id is ON DELETE CASCADE, so the database also drops the
      // item's subtree (all done, or the server's delete gate would have
      // refused); mirror that locally rather than leaving orphaned rows.
      (prev) => {
        const gone = getDescendantIds(prev, id).add(id);
        return prev.filter((it) => !gone.has(it.id));
      },
      () => removeItem({ data: { id } }),
    );
  }

  /** Drops `id` where a drag projected it. Only the moved row is written;
   * its subtree follows because the children point at it by id. A move
   * that keeps the parent is a reorder, anything else a reparent — the two
   * server fns of ADR 0002. */
  async function move(id: string, to: Omit<Projection, "depth">) {
    // An optimistic id names a row the server hasn't created yet.
    const named = [id, to.parentId, to.beforeSiblingId, to.afterSiblingId];
    if (named.some((n) => n !== null && pendingIds.has(n))) return;
    const current = items.find((i) => i.id === id);
    if (!current) return;
    const sameParent = current.parentId === to.parentId;
    if (sameParent && isWhereItIs(items, current, to)) return;

    let renormalized = false;
    await applyOptimistic(
      setItems,
      (prev) => moveItem(prev, id, to),
      async () => {
        const { beforeSiblingId, afterSiblingId } = to;
        const result = sameParent
          ? await reorder({ data: { id, beforeSiblingId, afterSiblingId } })
          : await reparent({
              data: { id, newParentId: to.parentId, beforeSiblingId, afterSiblingId },
            });
        renormalized = result.renormalized;
      },
    );
    // The server renumbered the whole sibling group to make room, so every
    // local position there is stale, not just the moved one's. Only the
    // positions are taken from the reload: replacing the list with it would
    // drop creates and edits still in flight, and a create resolving later
    // would then find no optimistic row to swap its server row in for.
    // If that reload fails, the stale positions still order correctly
    // among themselves until the next load.
    if (renormalized) {
      await list().then(
        (fresh) => setItems((current) => mergePositions(current, fresh)),
        () => {},
      );
    }
  }

  const isPending = (id: string) => pendingIds.has(id);

  return { items, loading, isPending, addItem, editContent, setDone, deleteItem, move } as const;
}
