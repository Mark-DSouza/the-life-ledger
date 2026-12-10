// Pan/zoom math for a drawing shown through a CSS transform,
// `translate(x, y) scale(scale)`: a drawing point (px, py) lands on screen
// at (px * scale + x, py * scale + y). Pure, so every input that zooms —
// wheel, the on-screen buttons, and a pinch — shares one rule.

export type View = { x: number; y: number; scale: number };

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 3;

/** `view` zoomed by `factor` about `origin`, a point in the frame's own
 * coordinates, which stays where it is on screen. The scale is clamped to
 * [MIN_SCALE, MAX_SCALE]. */
export function zoomAround(view: View, factor: number, origin: { x: number; y: number }): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const k = scale / view.scale;
  return {
    scale,
    x: origin.x - (origin.x - view.x) * k,
    y: origin.y - (origin.y - view.y) * k,
  };
}

type Point = { x: number; y: number };

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** `view` after two fingers move from `from` to `to`, points in the frame's
 * own coordinates: the drawing point that was midway between the fingers
 * ends midway between them again, scaled by how far they spread or closed.
 * Applied once per move event, so the gesture accumulates in `view` and
 * needs no state of its own. */
export function pinchView(view: View, from: [Point, Point], to: [Point, Point]): View {
  const before = midpoint(...from);
  const after = midpoint(...to);
  // Fingers on one spot have no spread to scale from: pan only.
  const spread = distance(...from);
  const zoomed = zoomAround(view, spread > 0 ? distance(...to) / spread : 1, before);
  return { ...zoomed, x: zoomed.x + after.x - before.x, y: zoomed.y + after.y - before.y };
}
