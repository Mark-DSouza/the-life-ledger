import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  Circle,
  CornerDownRight,
  Plus,
  Trash2,
} from "lucide-react";
import { PageHeader } from "@/components/require-auth";
import { InlineEdit } from "@/components/inline-edit";
import { Button } from "@/components/ui/button";
import { useOffloaderItems } from "@/lib/use-offloader-items";
import {
  flattenTree,
  hasUndoneChildren,
  hideCollapsed,
  idsWithUndoneDescendants,
  type Flat,
} from "@/lib/offloader-tree";
import type { OffloaderItem } from "@/lib/offloader.functions";
import { cn } from "@/lib/utils";

/** Horizontal step per tier. Shared with the drag projection when #47 lands,
 * which turns a horizontal drag offset into a depth in these units. */
const INDENT_WIDTH = 28;

const BLOCKED_TITLE = "Blocked: has un-done sub-tasks";

export function OffloaderPage() {
  const { items, loading, isPending, addItem, editContent, setDone, deleteItem } =
    useOffloaderItems();
  const [draft, setDraft] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [replyingTo, setReplyingTo] = useState<string | null>(null);

  const flat = useMemo(() => flattenTree(items), [items]);
  const rows = useMemo(() => hideCollapsed(flat, collapsed), [flat, collapsed]);
  const parentIds = useMemo(() => new Set(items.map((i) => i.parentId)), [items]);
  const deleteBlockedIds = useMemo(() => idsWithUndoneDescendants(items), [items]);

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

  const submitReply = (parentId: string, content: string) => {
    addItem(parentId, content);
    setReplyingTo(null);
    // A reply into a collapsed thread would otherwise vanish on submit.
    setCollapsed((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      return next;
    });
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
          <ul className="space-y-1">
            {rows.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                hasChildren={parentIds.has(item.id)}
                isCollapsed={collapsed.has(item.id)}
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
        )}
      </div>
    </>
  );
}

function ItemRow({
  item,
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
  return (
    <li aria-level={item.depth + 1} style={{ paddingLeft: item.depth * INDENT_WIDTH }}>
      <div className="flex items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-sm">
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
