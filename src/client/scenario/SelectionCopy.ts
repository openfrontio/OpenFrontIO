/**
 * The select tool (docs/ScenarioEditor.md, "Select and copy"): a box of
 * tiles, the oval in it or a circle, copying or moving its terrain
 * elsewhere, and turning a circle's, each as one undo step.
 */

import type { DocumentEditor } from "./DocumentEditor";
import { WATER } from "./ScenarioDocument";

/**
 * All of the box, or the oval that fits in it. A circle is an oval in a
 * square box with a centre tile (circleAround), which can turn.
 */
export type SelectionShape = "rectangle" | "oval" | "circle";

/** A box of whole tiles. */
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

/**
 * The circle centred on tile (cx, cy) reaching the tile `radius` away,
 * unclipped, so it keeps its shape past the map's edge.
 */
export function circleAround(cx: number, cy: number, radius: number): TileRect {
  return {
    x: cx - radius,
    y: cy - radius,
    width: 2 * radius + 1,
    height: 2 * radius + 1,
  };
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
 * Whether tile (x, y) is in the shape: in the box, and for an oval or a
 * circle, its centre in the oval that fits the box.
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

/**
 * The terrain under the box, row by row, with water past the map's edge:
 * what turnCircle turns.
 */
export function readTerrain(editor: DocumentEditor, box: TileRect): Uint8Array {
  const { width: w, height: h, terrain } = editor.doc;
  const out = new Uint8Array(box.width * box.height).fill(WATER);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const mx = box.x + x;
      const my = box.y + y;
      if (mx >= 0 && my >= 0 && mx < w && my < h) {
        out[y * box.width + x] = terrain[my * w + mx];
      }
    }
  }
  return out;
}

/**
 * Sets the circle in `box` (from circleAround) to `base` (readTerrain of
 * the box) turned `degrees` clockwise about its centre tile. Each tile
 * takes the nearest tile it turned from, so quarter turns are exact. What
 * turns past the map's edge is lost, and what turns in from past it is
 * water. Applies one edit without ending the step, so a drag can turn it
 * again from the same `base`. Returns whether anything changed.
 */
export function turnCircle(
  editor: DocumentEditor,
  box: TileRect,
  base: Uint8Array,
  degrees: number,
): boolean {
  const doc = editor.doc;
  const w = doc.width;
  const on = clipRect(box, w, doc.height);
  if (on === null) return false;
  const r = (box.width - 1) / 2;
  const cx = box.x + r;
  const cy = box.y + r;
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tiles: number[] = [];
  const terrain: number[] = [];
  for (let y = on.y; y < on.y + on.height; y++) {
    for (let x = on.x; x < on.x + on.width; x++) {
      if (!inShape(box, "circle", x, y)) continue;
      // Where this tile turned from: the inverse turn.
      const fx = x - cx;
      const fy = y - cy;
      const tx = fx * cos + fy * sin;
      const ty = fy * cos - fx * sin;
      let sx = cx + Math.round(tx);
      let sy = cy + Math.round(ty);
      // Rounding can step just outside the circle; rounding toward the
      // centre can't.
      if (!inShape(box, "circle", sx, sy)) {
        sx = cx + Math.trunc(tx);
        sy = cy + Math.trunc(ty);
      }
      const value = base[(sy - box.y) * box.width + (sx - box.x)];
      if (value === doc.terrain[y * w + x]) continue;
      tiles.push(y * w + x);
      terrain.push(value);
    }
  }
  if (tiles.length === 0) return false;
  editor.apply({ type: "set_terrain", tiles, terrain });
  return true;
}

/** How near, in degrees, a turn snaps to a quarter turn. */
const SNAP_DEGREES = 5;

/** A turn in whole degrees from 0 to 359, near a quarter turn snapped to it. */
export function snapTurn(degrees: number): number {
  const d = ((Math.round(degrees) % 360) + 360) % 360;
  const quarter = Math.round(d / 90) * 90;
  return Math.abs(d - quarter) <= SNAP_DEGREES ? quarter % 360 : d;
}
