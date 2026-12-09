import { useMemo, useState, type CSSProperties } from "react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  Circle,
  CornerDownRight,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-react";
import { PageHeader } from "@/components/require-auth";
import { InlineEdit } from "@/components/inline-edit";
import { Button } from "@/components/ui/button";
import { useOffloaderItems } from "@/lib/use-offloader-items";
import {
  flattenTree,
  getDescendantIds,
  getProjection,
  hasUndoneChildren,
  hideCollapsed,
  idsWithUndoneDescendants,
  type Flat,
} from "@/lib/offloader-tree";
import type { OffloaderItem } from "@/lib/offloader.functions";
import { cn } from "@/lib/utils";

/** Horizontal step per tier, and the unit the drag projection turns a
 * sideways drag offset into depth with. */
const INDENT_WIDTH = 28;

const BLOCKED_TITLE = "Blocked: has un-done sub-tasks";

type Drag = { activeId: string; overId: string | null; offsetX: number };

export function OffloaderPage() {
  const { items, loading, isPending, addItem, editContent, setDone, deleteItem, move } =
    useOffloaderItems();
  const [draft, setDraft] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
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
  const parentIds = useMemo(() => new Set(items.map((i) => i.parentId)), [items]);
  const deleteBlockedIds = useMemo(() => idsWithUndoneDescendants(items), [items]);

  const projection = useMemo(
    () =>
      drag?.overId
        ? getProjection(rows, items, drag.activeId, drag.overId, drag.offsetX, INDENT_WIDTH)
        : null,
    [rows, items, drag],
  );
  const activeItem = drag ? flat.find((i) => i.id === drag.activeId) : undefined;
  const carriedCount = useMemo(
    () => (drag ? getDescendantIds(items, drag.activeId).size : 0),
    [items, drag],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    // Long-press, so a touch that means to scroll the page still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const drop = () => {
    if (drag && projection) {
      const { parentId, beforeSiblingId, afterSiblingId } = projection;
      move(drag.activeId, { parentId, beforeSiblingId, afterSiblingId });
      // Dropped into a collapsed thread, it would vanish on release.
      if (parentId !== null) expand(parentId);
    }
    setDrag(null);
  };

  const submit = () => {
    if (!draft.trim() || loading) return;
    addItem(null, draft);
    setDraft("");
  };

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

  const submitReply = (parentId: string, content: string) => {
    addItem(parentId, content);
    setReplyingTo(null);
    // A reply into a collapsed thread would otherwise vanish on submit.
    expand(parentId);
  };

  return (
    <>
      <PageHeader
        title="Offload"
        subtitle="Dump a stray task or thought without derailing into a full section."
      />

      <div className="rounded-xl border border-border bg-gradient-card p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="mb-4 flex items-center gap-2"
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="What's on your mind?"
            aria-label="Capture a new item"
            disabled={loading}
            className="flex-1 rounded-md border border-border bg-card px-3 py-2 text-sm placeholder:text-tertiary focus:border-primary/40 focus:outline-none disabled:opacity-50"
          />
          <Button type="submit" size="sm" disabled={!draft.trim() || loading}>
            <Plus className="h-3.5 w-3.5" /> Add
          </Button>
        </form>

        {loading ? (
          <div className="py-8 text-center text-sm text-tertiary">Loading…</div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-sm text-tertiary">
            Nothing offloaded yet — dump your first stray task above.
          </div>
        ) : (
          <DndContext
            // A fixed id keeps dnd-kit's generated aria ids stable across SSR
            // and hydration.
            id="offloader-list"
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={({ active }) => {
              const id = String(active.id);
              setDrag({ activeId: id, overId: id, offsetX: 0 });
            }}
            onDragMove={({ delta }) => setDrag((d) => d && { ...d, offsetX: delta.x })}
            onDragOver={({ over }) =>
              setDrag((d) => d && { ...d, overId: over ? String(over.id) : null })
            }
            onDragEnd={drop}
            onDragCancel={() => setDrag(null)}
          >
            <SortableContext items={rows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
              <ul className="space-y-1">
                {rows.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    depth={item.id === drag?.activeId && projection ? projection.depth : item.depth}
                    hasChildren={parentIds.has(item.id)}
                    isCollapsed={collapsed.has(item.id) || item.id === drag?.activeId}
                    // The server gates only the move *to* done, so un-marking a
                    // done item that has since gained an un-done child stays allowed.
                    doneBlocked={!item.done && hasUndoneChildren(items, item.id)}
                    deleteBlocked={deleteBlockedIds.has(item.id)}
                    pending={isPending(item.id)}
                    isReplying={replyingTo === item.id}
                    onToggleCollapsed={() => toggleCollapsed(item.id)}
                    onToggleDone={() => setDone(item.id, !item.done)}
                    onEdit={(v) => editContent(item.id, v)}
                    onDelete={() => deleteItem(item.id)}
                    onStartReply={() => setReplyingTo(item.id)}
                    onCancelReply={() => setReplyingTo(null)}
                    onSubmitReply={(content) => submitReply(item.id, content)}
                  />
                ))}
              </ul>
            </SortableContext>

            <DragOverlay>
              {activeItem ? (
                <div
                  // The overlay takes the row's <li> box, indent included, so
                  // the ghost re-applies the indent to start where the card was.
                  // Sized to its content, so the slot row's projected indent
                  // stays visible beside it.
                  style={{ marginLeft: activeItem.depth * INDENT_WIDTH }}
                  className="synthwave-dragging flex w-fit max-w-md items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-sm"
                >
                  <GripVertical className="h-4 w-4 shrink-0 text-tertiary" />
                  <span className="truncate">{activeItem.content}</span>
                  {carriedCount > 0 ? (
                    <span className="shrink-0 rounded-full bg-primary/20 px-2 py-0.5 text-[10px] text-primary-light">
                      +{carriedCount} carried
                    </span>
                  ) : null}
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>
    </>
  );
}

function ItemRow({
  item,
  depth,
  hasChildren,
  isCollapsed,
  doneBlocked,
  deleteBlocked,
  pending,
  isReplying,
  onToggleCollapsed,
  onToggleDone,
  onEdit,
  onDelete,
  onStartReply,
  onCancelReply,
  onSubmitReply,
}: {
  item: Flat<OffloaderItem>;
  /** Rendered indent: `item.depth`, or for the row being dragged, the depth
   * the drop would give it. */
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  /** Marking done would be rejected: a direct child is un-done. */
  doneBlocked: boolean;
  /** Deleting would be rejected: something beneath, at any depth, is un-done. */
  deleteBlocked: boolean;
  /** Not yet confirmed by the server; its id is still the optimistic one. */
  pending: boolean;
  isReplying: boolean;
  onToggleCollapsed: () => void;
  onToggleDone: () => void;
  onEdit: (v: string) => void;
  onDelete: () => void;
  onStartReply: () => void;
  onCancelReply: () => void;
  onSubmitReply: (content: string) => void;
}) {
  // A row the server hasn't confirmed can't move: its id isn't real yet.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: pending,
  });
  const style: CSSProperties = {
    paddingLeft: depth * INDENT_WIDTH,
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <li ref={setNodeRef} aria-level={item.depth + 1} style={style}>
      <div
        className={cn(
          "flex items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-sm",
          // The row left in place marks the drop slot; the overlay is the ghost.
          isDragging && "synthwave-glow-ring opacity-50",
        )}
      >
        <button
          {...attributes}
          {...listeners}
          disabled={pending}
          // No `touch-none`: the browser keeps a touch drag on the handle as a
          // scroll, which cancels PointerSensor, leaving TouchSensor's long
          // press as the way to pick a row up on touch.
          className="shrink-0 cursor-grab text-tertiary hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
          aria-label={`Drag ${item.content}`}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        {hasChildren ? (
          <button
            onClick={onToggleCollapsed}
            className="text-tertiary hover:text-foreground"
            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${item.content}`}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        ) : (
          <span className="w-4 shrink-0" aria-hidden />
        )}
        <button
          onClick={onToggleDone}
          disabled={doneBlocked || pending}
          title={doneBlocked ? BLOCKED_TITLE : undefined}
          className="text-primary-light disabled:cursor-not-allowed disabled:opacity-40"
          aria-label={`Mark ${item.content} ${item.done ? "incomplete" : "complete"}`}
        >
          {item.done ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <Circle className="h-4 w-4 text-tertiary" />
          )}
        </button>
        <InlineEdit
          value={item.content}
          onChange={onEdit}
          className={cn("flex-1", item.done && "text-tertiary line-through")}
        />
        <div className="ml-auto flex items-center gap-1">
          <button
            onClick={onStartReply}
            disabled={pending}
            className="rounded p-1 text-tertiary hover:text-primary-light disabled:opacity-40"
            aria-label={`Reply to ${item.content}`}
          >
            <CornerDownRight className="h-4 w-4" />
          </button>
          <button
            onClick={onDelete}
            disabled={deleteBlocked || pending}
            title={deleteBlocked ? BLOCKED_TITLE : undefined}
            className="rounded p-1 text-tertiary hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-tertiary"
            aria-label={`Delete ${item.content}`}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {isReplying ? (
        <ReplyForm parentLabel={item.content} onSubmit={onSubmitReply} onCancel={onCancelReply} />
      ) : null}
    </li>
  );
}

function ReplyForm({
  parentLabel,
  onSubmit,
  onCancel,
}: {
  parentLabel: string;
  onSubmit: (content: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value);
      }}
      style={{ marginLeft: INDENT_WIDTH }}
      className="mt-1 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5"
    >
      <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-primary-light" />
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={() => !value.trim() && onCancel()}
        placeholder="Add a sub-task…"
        aria-label={`Sub-task under ${parentLabel}`}
        className="w-full bg-transparent text-sm outline-none placeholder:text-tertiary"
      />
    </form>
  );
}
