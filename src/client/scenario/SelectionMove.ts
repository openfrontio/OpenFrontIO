/**
 * The select tool (docs/ScenarioEditor.md, "Select and move"): a box of
 * tiles, and moving everything in it, as one undo step.
 */

import type { DocumentEditor, Edit } from "./DocumentEditor";
import { WATER } from "./ScenarioDocument";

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
 * Moves everything in the box by (dx, dy) tiles: terrain, territory,
 * structures, warships and map nations' spawns. What it moves replaces what
 * was there; the tiles it leaves become water. What moves off the map is
 * lost, and so is a port the move leaves with no shore. One undo step.
 * Returns whether anything changed.
 */
export function moveSelection(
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
  const inFrom = (t: number) => inRect(from, t % w, Math.floor(t / w));
  const inTo = (t: number) =>
    to !== null && inRect(to, t % w, Math.floor(t / w));
  const touched = (t: number) => inFrom(t) || inTo(t);
  // Where a tile in `to` comes from.
  const source = (t: number) => t - dy * w - dx;

  // What moves, read before anything changes.
  const owners = new Map<number, string>();
  for (let y = from.y; y < from.y + from.height; y++) {
    for (let x = from.x; x < from.x + from.width; x++) {
      const o = doc.owners[y * w + x];
      if (o !== 0) owners.set(y * w + x, doc.nations[o - 1].id);
    }
  }
  const structures = doc.structures.filter((s) => inFrom(s.tile));
  const warships = doc.warships.filter((s) => inFrom(s.tile));
  const spawns = doc.mapNations.filter(
    (n) => n.spawn !== null && inFrom(n.spawn),
  );

  // Every tile the move touches, in the union of the two boxes.
  const tiles: number[] = [];
  const bx0 = Math.min(from.x, to?.x ?? from.x);
  const by0 = Math.min(from.y, to?.y ?? from.y);
  const bx1 = Math.max(from.x + from.width, (to?.x ?? 0) + (to?.width ?? 0));
  const by1 = Math.max(from.y + from.height, (to?.y ?? 0) + (to?.height ?? 0));
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      if (touched(y * w + x)) tiles.push(y * w + x);
    }
  }

  const edits: Edit[] = [];
  // Clear what was under both boxes. Unowned land takes its structures.
  const owned = tiles.filter((t) => doc.owners[t] !== 0);
  if (owned.length > 0) {
    edits.push({ type: "set_owner", tiles: owned, owner: null });
  }
  for (const s of doc.warships) {
    if (touched(s.tile)) edits.push({ type: "remove_warship", tile: s.tile });
  }
  for (const n of doc.mapNations) {
    if (n.spawn !== null && touched(n.spawn)) {
      edits.push({ type: "set_map_nation", id: n.id, spawn: null });
    }
  }

  // The terrain, then what stands on it.
  const changed: number[] = [];
  const terrain: number[] = [];
  for (const t of tiles) {
    const value = inTo(t) ? doc.terrain[source(t)] : WATER;
    if (value === doc.terrain[t]) continue;
    changed.push(t);
    terrain.push(value);
  }
  if (changed.length > 0) {
    edits.push({ type: "set_terrain", tiles: changed, terrain });
  }
  // Where a tile in `from` goes, or null off the map.
  const moved = (t: number) => {
    const x = (t % w) + dx;
    const y = Math.floor(t / w) + dy;
    return to !== null && inRect(to, x, y) ? y * w + x : null;
  };
  const byOwner = new Map<string, number[]>();
  for (const [t, owner] of owners) {
    const at = moved(t);
    if (at === null) continue;
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner)!.push(at);
  }
  for (const [owner, ownerTiles] of byOwner) {
    edits.push({ type: "set_owner", tiles: ownerTiles, owner });
  }
  const placed: Edit[] = [];
  for (const s of structures) {
    const at = moved(s.tile);
    if (at !== null) {
      placed.push({ type: "place_structure", structure: { ...s, tile: at } });
    }
  }
  for (const s of warships) {
    const at = moved(s.tile);
    if (at !== null) {
      placed.push({ type: "place_warship", warship: { ...s, tile: at } });
    }
  }
  for (const n of spawns) {
    const at = moved(n.spawn!);
    if (at !== null) {
      edits.push({ type: "set_map_nation", id: n.id, spawn: at });
    }
  }

  if (edits.length === 0) return false;
  for (const edit of edits) editor.apply(edit);
  for (const edit of placed) {
    // A port whose shore was outside the box may have none now; an edit
    // that can't apply changes nothing.
    try {
      editor.apply(edit);
    } catch {
      continue;
    }
  }
  editor.commit();
  return true;
}
