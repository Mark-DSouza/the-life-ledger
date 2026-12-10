import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { layoutTree } from "@/lib/offloader-layout";
import { pinchView, startView, zoomAround, type Point, type View } from "@/lib/pan-zoom";
import type { OffloaderTree } from "@/lib/use-offloader-tree";
import { cn } from "@/lib/utils";

// The "Distrowatch classic" diagram: thin dot nodes, smooth bezier branch
// lines, tiers flowing left to right, no time axis. Sized so a four-tier
// tree, labels included, fits the desktop two-column panel at 100%; a
// deeper one opens zoomed out to fit (see `startView`).
const TIER_WIDTH = 100;
const ROW_HEIGHT = 28;
/** Room above, below and left of the drawn points. */
const PADDING = 16;
/** A label is at most LABEL_CHARS long at LABEL_FONT_SIZE: about 80px,
 * which with its 9px offset and its halo stays short of the next tier's
 * dot. */
const LABEL_CHARS = 15;
const LABEL_FONT_SIZE = 10;
/** Room right of the deepest tier, for its labels. */
const LABEL_ROOM = 96;

/** One zoom-button press. */
const ZOOM_STEP = 1.2;

function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** Where a pointer or wheel event lands in `el`'s own coordinates. */
function pointIn(el: Element, e: { clientX: number; clientY: number }): Point {
  const rect = el.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

/** Drag-to-pan, pinch and wheel zoom over a frame whose content is moved by
 * a CSS transform. One pointer down pans; a second turns the gesture into a
 * pinch. `zoomBy` is exported for the on-screen buttons, which zoom about
 * the frame's centre.
 *
 * The view starts at `startView` for the drawing's width, worked out the
 * first time there is both a drawing and a frame with a width to fit it to
 * (a hidden tab has none until it is shown); `reset` returns there. */
function usePanZoom(contentWidth: number, hasContent: boolean) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<View | null>(null);
  const [view, setView] = useState<View>(() => startView(0, 0));
  /** Each pointer down on the frame, at its last position in the frame's
   * own coordinates. */
  const pointers = useRef(new Map<number, Point>());

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !hasContent || start) return;
    const fit = () => {
      if (frame.clientWidth === 0) return false;
      const fitted = startView(contentWidth, frame.clientWidth);
      setStart(fitted);
      setView(fitted);
      return true;
    };
    if (fit()) return;
    const observer = new ResizeObserver(() => {
      if (fit()) observer.disconnect();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [contentWidth, hasContent, start]);

  // A native listener, because React's wheel handler is passive and can't
  // stop the page scrolling under the zoom.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const origin = pointIn(frame, e);
      setView((v) => zoomAround(v, Math.exp(-e.deltaY * 0.0015), origin));
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const frame = frameRef.current;
    const origin = frame ? { x: frame.clientWidth / 2, y: frame.clientHeight / 2 } : { x: 0, y: 0 };
    setView((v) => zoomAround(v, factor, origin));
  };

  const release = (e: PointerEvent<HTMLDivElement>) => pointers.current.delete(e.pointerId);

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      // A third finger has no part in a pan or a pinch.
      if (e.button !== 0 || pointers.current.size >= 2) return;
      pointers.current.set(e.pointerId, pointIn(e.currentTarget, e));
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const active = pointers.current;
      const from = active.get(e.pointerId);
      if (!from) return;
      const to = pointIn(e.currentTarget, e);
      const other = [...active].find(([id]) => id !== e.pointerId)?.[1];
      active.set(e.pointerId, to);
      if (other) {
        setView((v) => pinchView(v, [from, other], [to, other]));
      } else {
        setView((v) => ({ ...v, x: v.x + to.x - from.x, y: v.y + to.y - from.y }));
      }
    },
    onPointerUp: release,
    onPointerCancel: release,
  };

  const reset = () => setView(start ?? startView(0, 0));

  return { frameRef, view, handlers, zoomBy, reset };
}

/** The tree diagram: the same items as the list, from the same tree-state
 * instance, drawn left to right. Mid-drag it draws the drop's projected
 * result (`diagramRows`), so the branches move before the item lands. */
export function OffloaderTreePanel({
  tree,
  id,
  className,
}: {
  tree: OffloaderTree;
  id: string;
  className?: string;
}) {
  const { diagramRows, diagramHiddenCounts, drag, loading } = tree;
  const layout = useMemo(
    () => layoutTree(diagramRows, { tierWidth: TIER_WIDTH, rowHeight: ROW_HEIGHT }),
    [diagramRows],
  );
  const drawingWidth = PADDING + layout.width + LABEL_ROOM;
  const { frameRef, view, handlers, zoomBy, reset } = usePanZoom(
    drawingWidth,
    !loading && layout.nodes.length > 0,
  );

  return (
    <section
      id={id}
      aria-label="Tree diagram"
      className={cn(
        // Its own grid backdrop, apart from the list panel's.
        "synthwave-grid flex flex-col rounded-xl border border-border p-4",
        // As a tab, the panel runs to the foot of the screen: the height
        // left under the app bar, page header and tab bar.
        "max-lg:h-[calc(100dvh-17rem)] max-lg:min-h-80",
        className,
      )}
    >
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="synthwave-neon-text text-sm font-semibold">Tree</h2>
        <span className="text-xs text-tertiary" aria-live="polite">
          {Math.round(view.scale * 100)}%
        </span>
      </div>

      {/* No fill of its own: the panel's grid backdrop shows through. */}
      <div className="relative h-[28rem] overflow-hidden rounded-lg border border-border max-lg:h-auto max-lg:flex-1">
        <div
          ref={frameRef}
          {...handlers}
          // Touches here pan and pinch the drawing, not the page.
          className="absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing"
        >
          {loading ? null : layout.nodes.length === 0 ? (
            <div className="grid h-full place-items-center text-sm text-tertiary">
              The tree draws itself as you add items.
            </div>
          ) : (
            <div
              style={{
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                transformOrigin: "0 0",
              }}
            >
              <svg
                width={drawingWidth}
                height={layout.height + PADDING * 2}
                className="block overflow-visible"
              >
                <g transform={`translate(${PADDING}, ${PADDING})`}>
                  {layout.edges.map((e) => {
                    const midX = (e.x1 + e.x2) / 2;
                    return (
                      <path
                        key={e.childId}
                        d={`M ${e.x1} ${e.y1} C ${midX} ${e.y1}, ${midX} ${e.y2}, ${e.x2} ${e.y2}`}
                        fill="none"
                        className="stroke-primary-light"
                        strokeOpacity={0.6}
                        strokeWidth={1.5}
                      />
                    );
                  })}
                  {layout.nodes.map((node) => {
                    const isActive = node.id === drag?.activeId;
                    // Collapsed in the list: its subtree isn't drawn, so the
                    // node says so — a hollow ring rather than a dot, and a
                    // count of what it hides after its label.
                    const hidden = diagramHiddenCounts.get(node.id);
                    return (
                      <g
                        key={node.id}
                        data-node-id={node.id}
                        data-parent-id={node.parentId ?? undefined}
                        data-depth={node.depth}
                        transform={`translate(${node.x}, ${node.y})`}
                      >
                        <title>{node.content}</title>
                        <circle
                          r={isActive ? 6 : 4}
                          className={
                            hidden ? "fill-background stroke-primary-muted" : "fill-primary-muted"
                          }
                          strokeWidth={hidden ? 1.5 : undefined}
                          opacity={node.done ? 0.4 : 1}
                        />
                        <text
                          x={9}
                          y={4}
                          fontSize={LABEL_FONT_SIZE}
                          // A halo in the panel's background colour (the grid
                          // backdrop's lines are drawn over --background),
                          // painted under the glyphs, so a branch or grid
                          // line passing behind a label is cut away around
                          // it rather than struck through it.
                          paintOrder="stroke"
                          strokeWidth={4}
                          strokeLinejoin="round"
                          // Done is dimmed, not struck through: the halo would
                          // paint over a line-through too.
                          className={cn(
                            "fill-current stroke-background",
                            node.done ? "text-tertiary" : "text-foreground",
                          )}
                        >
                          {truncate(node.content, LABEL_CHARS)}
                          {hidden ? (
                            <tspan dx={5} className="fill-primary-light">
                              +{hidden}
                            </tspan>
                          ) : null}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>
          )}
        </div>

        <div className="absolute bottom-2 right-2 flex flex-col gap-1 rounded-md border border-border bg-card p-1">
          <ZoomButton label="Zoom in" onClick={() => zoomBy(ZOOM_STEP)}>
            <Plus className="h-3.5 w-3.5" />
          </ZoomButton>
          <ZoomButton label="Zoom out" onClick={() => zoomBy(1 / ZOOM_STEP)}>
            <Minus className="h-3.5 w-3.5" />
          </ZoomButton>
          <ZoomButton label="Reset view" onClick={reset}>
            <RotateCcw className="h-3.5 w-3.5" />
          </ZoomButton>
        </div>
      </div>
    </section>
  );
}

function ZoomButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="grid h-7 w-7 place-items-center rounded text-tertiary hover:bg-muted hover:text-foreground"
    >
      {children}
    </button>
  );
}
