import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  type KeyboardCoordinateGetter,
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
import { OffloaderTreePanel } from "@/components/offloader-tree-panel";
import { useOffloaderTree, type OffloaderTree } from "@/lib/use-offloader-tree";
import {
  getDescendantIds,
  hasUndoneChildren,
  idsWithUndoneDescendants,
  keyboardDepthOffset,
  type Flat,
} from "@/lib/offloader-tree";
import type { OffloaderItem } from "@/lib/offloader.functions";
import { cn } from "@/lib/utils";

const BLOCKED_TITLE = "Blocked: has un-done sub-tasks";

/** Horizontal step per tier in the list, in px; also the unit a drag's
 * sideways offset turns into depth with. The list panel publishes it as
 * the `--offloader-indent` custom property, which every indent below is
 * drawn with, so the e2e drag helpers read it from the page. */
const INDENT_WIDTH = 28;
/** `n` tiers of indent, as a CSS length. */
const indent = (n: number) => `calc(var(--offloader-indent) * ${n})`;

/** PointerSensor for mouse and pen only, leaving touch to TouchSensor's long
 * press. Browsers fire `pointerdown` before `touchstart`, and dnd-kit hands
 * a gesture to the first sensor that claims it, so a stock PointerSensor
 * took every touch: it picked a row up after 4px with no press-and-hold,
 * then lost it to `pointercancel` as the browser took the gesture for a
 * scroll, and TouchSensor never ran. */
class MouseAndPenSensor extends PointerSensor {
  static activators: typeof PointerSensor.activators = [
    {
      eventName: "onPointerDown",
      handler: (event, options) =>
        event.nativeEvent.pointerType !== "touch" &&
        PointerSensor.activators[0].handler(event, options),
    },
  ];
}

/** What the keyboard drag needs of the list's current state. */
type KeyboardDragState = Pick<OffloaderTree, "rows" | "items" | "drag">;

/** `sortableKeyboardCoordinates`, made tree-aware: the stock getter moves
 * between rows on Up/Down but has no sideways motion for the list's rows,
 * which all share one left edge, so a keyboard drag could never change
 * depth. Here Left/Right move the drag one indent, only as far as the
 * slot's neighbours allow, so each press visibly changes the projected
 * depth; Up/Down keep the offset at the depth drawn. Reads `state` through
 * a ref, so the sensor needn't be rebuilt as the list changes. As in
 * dnd-kit's SortableTree example. */
function treeKeyboardCoordinates(state: RefObject<KeyboardDragState>): KeyboardCoordinateGetter {
  return (event, args) => {
    const { rows, items, drag } = state.current;
    if (!drag?.overId) return sortableKeyboardCoordinates(event, args);
    const { activeId, overId, offsetX } = drag;
    const offsetFor = (direction: -1 | 0 | 1) =>
      keyboardDepthOffset(rows, items, activeId, overId, offsetX, INDENT_WIDTH, direction);
    const { currentCoordinates } = args;
    // Where the drag started, horizontally: the offset is measured from it.
    const originX = currentCoordinates.x - offsetX;

    const sideways = event.code === "ArrowLeft" ? -1 : event.code === "ArrowRight" ? 1 : 0;
    if (sideways) {
      event.preventDefault();
      const offset = offsetFor(sideways);
      return offset === null ? undefined : { ...currentCoordinates, x: originX + offset };
    }
    const next = sortableKeyboardCoordinates(event, args);
    return next && { ...next, x: originX + (offsetFor(0) ?? 0) };
  };
}

type PanelTab = "list" | "tree";

const PANEL_TABS: { id: PanelTab; label: string }[] = [
  { id: "list", label: "List" },
  { id: "tree", label: "Tree" },
];

export function OffloaderPage() {
  // One instance, read by both panels: that sharing is what keeps them in sync.
  const tree = useOffloaderTree(INDENT_WIDTH);
  // Below `lg`, where AppShell folds its sidebar away, the panels are tabs
  // and this picks the one on screen. Both stay mounted, so the tree's
  // pan/zoom and a half-typed capture survive a switch.
  const [tab, setTab] = useState<PanelTab>("list");
  const hiddenUnlessOn = (id: PanelTab) => (tab === id ? undefined : "max-lg:hidden");

  return (
    <>
      <PageHeader
        title="Offload"
        subtitle="Dump a stray task or thought without derailing into a full section."
        titleClassName="synthwave-neon-text"
      />
      <div
        role="tablist"
        aria-label="Offloader view"
        className="mb-4 grid grid-cols-2 gap-1 rounded-lg border border-border bg-card p-1 lg:hidden"
      >
        {PANEL_TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`offloader-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`offloader-panel-${id}`}
            onClick={() => setTab(id)}
            className={cn(
              "rounded-md py-1.5 text-sm font-semibold transition-colors",
              tab === id
                ? "synthwave-glow-ring synthwave-neon-text bg-primary/10"
                : "text-tertiary hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {/* Explicit columns, `minmax(0, 1fr)`: an implicit track would widen
          to a row's auto-sized input and push the page past a phone's edge. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <OffloaderListPanel
          tree={tree}
          id="offloader-panel-list"
          className={hiddenUnlessOn("list")}
        />
        <OffloaderTreePanel
          tree={tree}
          id="offloader-panel-tree"
          className={hiddenUnlessOn("tree")}
        />
      </div>
    </>
  );
}

function OffloaderListPanel({
  tree,
  id,
  className,
}: {
  tree: OffloaderTree;
  id: string;
  className?: string;
}) {
  const {
    items,
    flat,
    rows,
    collapsed,
    drag,
    projection,
    loading,
    isPending,
    addItem,
    editContent,
    setDone,
    deleteItem,
    toggleCollapsed,
    expand,
  } = tree;
  const [draft, setDraft] = useState("");
  const [replyingTo, setReplyingTo] = useState<string | null>(null);

  const parentIds = useMemo(() => new Set(items.map((i) => i.parentId)), [items]);
  const deleteBlockedIds = useMemo(() => idsWithUndoneDescendants(items), [items]);
  const activeItem = drag ? flat.find((i) => i.id === drag.activeId) : undefined;
  const carriedCount = useMemo(
    () => (drag ? getDescendantIds(items, drag.activeId).size : 0),
    [items, drag],
  );

  const keyboardDragState = useRef<KeyboardDragState>({ rows, items, drag });
  useEffect(() => {
    keyboardDragState.current = { rows, items, drag };
  }, [rows, items, drag]);
  const coordinateGetter = useMemo(() => treeKeyboardCoordinates(keyboardDragState), []);

  const sensors = useSensors(
    useSensor(MouseAndPenSensor, { activationConstraint: { distance: 4 } }),
    // Long-press, so a touch that means to scroll the page still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const submit = () => {
    if (!draft.trim() || loading) return;
    addItem(null, draft);
    setDraft("");
  };

  const submitReply = (parentId: string, content: string) => {
    addItem(parentId, content);
    setReplyingTo(null);
    // A reply into a collapsed thread would otherwise vanish on submit.
    expand(parentId);
  };

  return (
    // Each panel, and the capture bar, carries its own grid backdrop: the
    // grid replaces the card gradient as the panel's background.
    <section
      id={id}
      aria-label="List"
      style={{ "--offloader-indent": `${INDENT_WIDTH}px` } as CSSProperties}
      className={cn("synthwave-grid rounded-xl border border-border p-4", className)}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        // The bar, not the bare input, takes the focus glow.
        className="synthwave-grid synthwave-capture mb-4 flex items-center gap-2 rounded-lg border border-border bg-card py-1.5 pl-3 pr-1.5 transition-shadow"
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="What's on your mind?"
          aria-label="Capture a new item"
          disabled={loading}
          className="flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-tertiary disabled:opacity-50"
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
          onDragStart={({ active }) => tree.startDrag(String(active.id))}
          onDragMove={({ delta }) => tree.dragTo(delta.x)}
          onDragOver={({ over }) => tree.dragOver(over ? String(over.id) : null)}
          onDragEnd={tree.drop}
          onDragCancel={tree.cancelDrag}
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
                style={{ marginLeft: indent(activeItem.depth) }}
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
    </section>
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
    paddingLeft: indent(depth),
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <li ref={setNodeRef} aria-level={item.depth + 1} style={style}>
      <div
        className={cn(
          "flex items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-sm",
          // The row left in place marks the drop slot, glowing like the ghost
          // above it but dimmed; every other row keeps the resting glow.
          isDragging ? "synthwave-dragging opacity-50" : "synthwave-glow-ring",
        )}
      >
        <button
          {...attributes}
          {...listeners}
          disabled={pending}
          // No `touch-none`: a quick swipe over the handle still scrolls the
          // page; only TouchSensor's long press picks a row up on touch.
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
        {/* Shrinks with the panel: the input keeps its auto-grown width only
            while there is room for it, so a deep row never pushes its
            controls out of the card. */}
        <div className="flex min-w-0 flex-1 [&>span]:min-w-0">
          <InlineEdit
            value={item.content}
            onChange={onEdit}
            className={cn("min-w-0 max-w-full", item.done && "text-tertiary line-through")}
          />
        </div>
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
      style={{ marginLeft: indent(1) }}
      className="synthwave-capture mt-1 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 transition-shadow"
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
