/** Reads the still picture of a boat wake back, for the tests. */

import { expect } from "vitest";
import type { BoatWakeStill } from "../../src/client/render/preview/BoatWakeStill";

/** What each place has, by the middle of its quarter of a tile. */
export function placesOf({ layers }: Pick<BoatWakeStill, "layers">) {
  const places = new Map<string, { color: string; opacity: number }>();
  for (const { color, opacity, d } of layers) {
    const boxes = [
      ...d.matchAll(/M(-?[\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-([\d.]+)z/g),
    ];
    expect(boxes.map(([box]) => box).join("")).toBe(d);
    for (const [, x, y, width, height, back] of boxes) {
      expect(width).toBe(back);
      for (let i = 0.125; i < Number(width); i += 0.25) {
        for (let j = 0.125; j < Number(height); j += 0.25) {
          const at = `${Number(x) + i},${Number(y) + j}`;
          expect(places.has(at), at).toBe(false);
          places.set(at, { color, opacity });
        }
      }
    }
  }
  return places;
}
