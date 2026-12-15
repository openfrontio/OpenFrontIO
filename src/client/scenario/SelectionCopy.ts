/**
 * The select tool (docs/ScenarioEditor.md, "Select and copy"): a box of
 * tiles, and copying its terrain elsewhere, as one undo step.
 */

import type { DocumentEditor } from "./DocumentEditor";

/** A box of whole tiles on the map. */
export interface TileRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The box with corners at tiles (ax, ay) and (bx, by), both in it, clipped
 * to a `width` x `height` map; null if none of it is on the map.
 */
export function rectBetween(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  height: number,
): TileRect | null {
  return clipRect(
    {
      x: Math.min(ax, bx),
      y: Math.min(ay, by),
      width: Math.abs(bx - ax) + 1,
      height: Math.abs(by - ay) + 1,
    },
    width,
    height,
  );
}

/** The part of the box on a `width` x `height` map, or null if none is. */
export function clipRect(
  r: TileRect,
  width: number,
  height: number,
): TileRect | null {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(width, r.x + r.width);
  const y1 = Math.min(height, r.y + r.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function inRect(r: TileRect, x: number, y: number): boolean {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

/**
 * Copies the box's terrain (land, water, impassable and elevation) to
 * (dx, dy) tiles away; the original stays. What lands off the map is lost.
 * Territory, structures, warships and spawns stay where they are: a copied
 * tile that turns from land to water or back loses them, as under the
 * terrain brush. One undo step. Returns whether anything changed.
 */
export function copySelection(
  editor: DocumentEditor,
  box: TileRect,
  dx: number,
  dy: number,
): boolean {
  const doc = editor.doc;
  const { width: w, height: h } = doc;
  const from = clipRect(box, w, h);
  if (from === null || (dx === 0 && dy === 0)) return false;
  const to = clipRect({ ...from, x: from.x + dx, y: from.y + dy }, w, h);
  if (to === null) return false;
  // Read before anything is written: the boxes may overlap.
  const tiles: number[] = [];
  const terrain: number[] = [];
  for (let y = to.y; y < to.y + to.height; y++) {
    for (let x = to.x; x < to.x + to.width; x++) {
      const value = doc.terrain[(y - dy) * w + (x - dx)];
      if (value === doc.terrain[y * w + x]) continue;
      tiles.push(y * w + x);
      terrain.push(value);
    }
  }
  if (tiles.length === 0) return false;
  editor.apply({ type: "set_terrain", tiles, terrain });
  editor.commit();
  return true;
}
