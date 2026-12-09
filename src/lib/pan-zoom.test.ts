/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { MAX_SCALE, MIN_SCALE, zoomAround, type View } from "./pan-zoom";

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
