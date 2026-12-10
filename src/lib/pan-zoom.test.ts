/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import {
  FIT_MIN_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  pinchView,
  startView,
  zoomAround,
  type View,
} from "./pan-zoom";

/** Where a drawing-space point lands on screen under `view`. */
const toScreen = (v: View, x: number, y: number) => [x * v.scale + v.x, y * v.scale + v.y];

describe("zoomAround", () => {
  test("keeps the point zoomed about where it was on screen", () => {
    const view = { x: 40, y: 10, scale: 1 };
    // Drawing point (60, 90) is on screen at (100, 100).
    const zoomed = zoomAround(view, 2, { x: 100, y: 100 });
    expect(zoomed.scale).toBe(2);
    expect(toScreen(zoomed, 60, 90)).toEqual([100, 100]);
  });

  test("stops at the scale limits, and doesn't drift once it is pinned there", () => {
    const view = { x: 0, y: 0, scale: 2 };
    const zoomed = zoomAround(view, 4, { x: 100, y: 100 });
    expect(zoomed.scale).toBe(MAX_SCALE);
    expect(toScreen(zoomed, 50, 50)).toEqual([100, 100]);

    const pinned = { x: 7, y: 9, scale: MIN_SCALE };
    expect(zoomAround(pinned, 0.5, { x: 100, y: 100 })).toEqual(pinned);
  });
});

describe("pinchView", () => {
  test("spreading two fingers zooms about the point between them", () => {
    const view = { x: 0, y: 0, scale: 1 };
    // Fingers 100px apart, centred on (100, 100), spread to 200px apart.
    const pinched = pinchView(
      view,
      [
        { x: 50, y: 100 },
        { x: 150, y: 100 },
      ],
      [
        { x: 0, y: 100 },
        { x: 200, y: 100 },
      ],
    );
    expect(pinched.scale).toBe(2);
    // Drawing point (100, 100) was between the fingers and still is.
    expect(toScreen(pinched, 100, 100)).toEqual([100, 100]);
  });

  test("the point between the fingers follows them as they pinch and move", () => {
    const view = { x: 20, y: -10, scale: 1.5 };
    // Drawing point (40, 60) is on screen at (80, 80), between the fingers.
    // They close to half their spread while sliding to centre on (130, 50).
    const pinched = pinchView(
      view,
      [
        { x: 40, y: 80 },
        { x: 120, y: 80 },
      ],
      [
        { x: 110, y: 50 },
        { x: 150, y: 50 },
      ],
    );
    expect(pinched.scale).toBe(0.75);
    expect(toScreen(pinched, 40, 60)).toEqual([130, 50]);
  });

  test("fingers on one spot pan without zooming, rather than breaking the view", () => {
    const view = { x: 5, y: 5, scale: 1 };
    const spot = { x: 50, y: 50 };
    const moved = { x: 60, y: 70 };
    expect(pinchView(view, [spot, spot], [moved, moved])).toEqual({ x: 15, y: 25, scale: 1 });
  });
});

describe("startView", () => {
  test("is 100% at the origin when the drawing fits the frame's width", () => {
    expect(startView(400, 430)).toEqual({ x: 0, y: 0, scale: 1 });
  });

  test("zooms out until a drawing wider than the frame fits it", () => {
    expect(startView(400, 300)).toEqual({ x: 0, y: 0, scale: 0.75 });
  });

  test("zooms out no further than FIT_MIN_SCALE, however wide the drawing", () => {
    expect(startView(10_000, 300).scale).toBe(FIT_MIN_SCALE);
  });

  test("is 100% for a frame with no size yet, such as a hidden tab", () => {
    expect(startView(400, 0).scale).toBe(1);
  });
});
