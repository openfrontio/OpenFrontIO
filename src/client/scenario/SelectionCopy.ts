/**
 * The select tool (docs/ScenarioEditor.md, "Select and copy"): a box of
 * tiles, or the oval in it, and copying or moving its terrain elsewhere, as
 * one undo step.
 */

import type { DocumentEditor } from "./DocumentEditor";
import { WATER } from "./ScenarioDocument";

/** All of the box, or the oval that fits in it. */
export type SelectionShape = "rectangle" | "oval";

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
 * Whether tile (x, y) is in the shape: in the box, and for an oval, its
 * centre in the oval that fits the box.
 */
export function inShape(
  r: TileRect,
  shape: SelectionShape,
  x: number,
  y: number,
): boolean {
  if (!inRect(r, x, y)) return false;
  if (shape === "rectangle") return true;
  const nx = (2 * (x - r.x) + 1) / r.width - 1;
  const ny = (2 * (y - r.y) + 1) / r.height - 1;
  return nx * nx + ny * ny <= 1;
}

/**
 * Copies the terrain (land, water, impassable and elevation) of the box's
 * shape, the part of it on the map, to (dx, dy) tiles away. A copy leaves
 * the original; a move leaves water where the shape was and the copy
 * doesn't land. What lands off the map is lost. Territory, structures, warships and spawns stay where they
 * are: a tile that turns from land to water or back loses them, as under
 * the terrain brush. One undo step. Returns whether anything changed.
 */
export function copySelection(
  editor: DocumentEditor,
  box: TileRect,
  dx: number,
  dy: number,
  {
    shape = "rectangle",
    move = false,
  }: {
    shape?: SelectionShape;
    move?: boolean;
  } = {},
): boolean {
  const doc = editor.doc;
  const { width: w, height: h } = doc;
  const from = clipRect(box, w, h);
  if (from === null || (dx === 0 && dy === 0)) return false;
  // Every tile is read before anything is written: the boxes may overlap.
  const tiles: number[] = [];
  const terrain: number[] = [];
  const set = (x: number, y: number, value: number) => {
    if (value === doc.terrain[y * w + x]) return;
    tiles.push(y * w + x);
    terrain.push(value);
  };
  // Where the source's shape lands: the copy.
  const to = clipRect({ ...from, x: from.x + dx, y: from.y + dy }, w, h);
  if (to !== null) {
    for (let y = to.y; y < to.y + to.height; y++) {
      for (let x = to.x; x < to.x + to.width; x++) {
        if (inShape(box, shape, x - dx, y - dy)) {
          set(x, y, doc.terrain[(y - dy) * w + (x - dx)]);
        }
      }
    }
  }
  // A move empties what the copy didn't land on.
  if (move) {
    for (let y = from.y; y < from.y + from.height; y++) {
      for (let x = from.x; x < from.x + from.width; x++) {
        // The copy landed here if this tile's source is on the map.
        const covered =
          inRect(from, x - dx, y - dy) && inShape(box, shape, x - dx, y - dy);
        if (inShape(box, shape, x, y) && !covered) set(x, y, WATER);
      }
    }
  }
  if (tiles.length === 0) return false;
  editor.apply({ type: "set_terrain", tiles, terrain });
  editor.commit();
  return true;
}
