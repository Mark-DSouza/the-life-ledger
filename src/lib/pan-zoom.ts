// Pan/zoom math for a drawing shown through a CSS transform,
// `translate(x, y) scale(scale)`: a drawing point (px, py) lands on screen
// at (px * scale + x, py * scale + y). Pure, so every input that zooms —
// wheel, the on-screen buttons, and later a pinch — shares one rule.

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
