// Pure reconciliation for Offloader's optimistic updates. Several mutations
// can be in flight at once, each applied to local state before its server
// fn resolves, so neither a server snapshot nor a pre-mutation snapshot can
// simply replace local state: either would wipe out the mutations that
// landed in between.

type Keyed = { id: string };

/** `current` with each item's position taken from `fresh`, a server
 * snapshot, and nothing else changed. */
export function mergePositions<T extends Keyed & { position: number }>(
  current: T[],
  fresh: T[],
): T[] {
  const positionOf = new Map(fresh.map((i) => [i.id, i.position]));
  return current.map((i) => {
    const position = positionOf.get(i.id);
    return position === undefined || position === i.position ? i : { ...i, position };
  });
}

/**
 * Undoes one failed optimistic transform, `before` -> `after`, on `current`,
 * the state as it is now, leaving every other change since alone: only the
 * items the transform touched, and of those only the fields it changed.
 *
 * - An item it added is removed.
 * - An item it removed comes back, unless something has since put it back.
 * - A field it changed returns to its old value, but only if it still holds
 *   the value the transform gave it; a later change to the same field wins.
 */
export function revertOptimistic<T extends Keyed>(current: T[], before: T[], after: T[]): T[] {
  const beforeById = new Map(before.map((i) => [i.id, i]));
  const afterById = new Map(after.map((i) => [i.id, i]));

  const added = new Set(after.filter((i) => !beforeById.has(i.id)).map((i) => i.id));
  const currentIds = new Set(current.map((i) => i.id));
  const removed = before.filter((i) => !afterById.has(i.id) && !currentIds.has(i.id));

  const reverted = current
    .filter((i) => !added.has(i.id))
    .map((i) => {
      const was = beforeById.get(i.id);
      const became = afterById.get(i.id);
      if (!was || !became || was === became) return i;
      let next = i;
      for (const key of Object.keys(was) as (keyof T)[]) {
        if (was[key] === became[key] || i[key] !== became[key]) continue;
        if (next === i) next = { ...i };
        next[key] = was[key];
      }
      return next;
    });
  return removed.length ? [...reverted, ...removed] : reverted;
}
