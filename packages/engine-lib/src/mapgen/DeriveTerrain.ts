import { findBodies, largestBody, type Runs, runsBetween } from "./Bodies";
import {
  IMPASSABLE_MAGNITUDE,
  KIND_WATER,
  LAND_BIT,
  MAGNITUDE_MASK,
  OCEAN_BIT,
  SHORELINE_BIT,
} from "./TerrainBytes";
import { anyImpassable, fourOf, wordsOf } from "./TerrainWords";

// Depth is half the distance and caps at 31, so anything beyond is the same.
const FAR = 2 * MAGNITUDE_MASK + 1;
const FOUR_FAR = fourOf(FAR);
// The distance of land beside water. Being the shoreline bit, it can be copied
// into the terrain four tiles at a time.
const SHORE_LAND = SHORELINE_BIT;
const IMPASSABLE_NEIGHBOR_DEPTH = 10;

export interface DeriveOptions {
  /**
   * The terrain this map was downscaled from (downscaleTerrain), and its
   * width: water with no coast takes its first water source's depth, as
   * the generator's createMiniMap copies it.
   */
  source?: { terrain: Uint8Array; width: number };
  /**
   * Writes the tile's new byte. By default the terrain array is written in
   * place; the engine passes its own to record the changes.
   */
  set?: (tile: number, value: number) => void;
}

// Each *Words is the same memory as the array before it (TerrainWords).
interface Derivation {
  w: number;
  terrain: Uint8Array;
  terrainWords: Int32Array;
  /** To passable land, through water. Impassable terrain is FAR. */
  distance: Uint8Array;
  distanceWords: Int32Array;
  /** The terrain itself, unless the caller passed `set`. */
  out: Uint8Array;
  outWords: Int32Array;
}

/**
 * Derives the shoreline bit, ocean bit and water depth of every tile of a
 * w x h map from the authored part of its terrain, by the map generator's
 * rules:
 *
 * - shoreline: land next to water, or water next to passable land;
 * - ocean: the largest body of water, on a tie the one the generator finds
 *   first scanning column by column (holding the smallest x * h + y);
 * - depth: floor(distance to passable land / 2), capped at 31; 10 next to
 *   impassable terrain; 0 in a body of water with no coast, or on a
 *   downscaled map its first water source's depth.
 */
export function deriveTerrain(
  terrain: Uint8Array,
  w: number,
  h: number,
  { source, set }: DeriveOptions = {},
): void {
  const total = w * h;
  const distance = new Uint8Array(total);
  const out = set === undefined ? terrain : new Uint8Array(total);
  const map: Derivation = {
    w,
    terrain,
    terrainWords: wordsOf(terrain),
    distance,
    distanceWords: wordsOf(distance),
    out,
    outWords: wordsOf(out),
  };
  const water = findBodies(terrain, w, h, KIND_WATER);
  const land = runsBetween(water, total);

  let hasImpassable = false;
  for (let run = 0; run < land.first.length; run++) {
    if (markImpassable(map, land.first[run], land.last[run])) {
      hasImpassable = true;
    }
  }
  measureDistance(map, water, hasImpassable);
  const hasCoast = new Uint8Array(water.body.length);
  for (let run = 0; run < water.body.length; run++) {
    if (markCoast(map, water.first[run], water.last[run])) {
      hasCoast[water.body[run]] = 1;
    }
  }

  for (let run = 0; run < land.first.length; run++) {
    writeLand(map, land.first[run], land.last[run]);
  }
  const ocean = largestBody(water);
  for (let run = 0; run < water.body.length; run++) {
    const first = water.first[run];
    const last = water.last[run];
    const body = water.body[run];
    const oceanBit = body === ocean ? OCEAN_BIT : 0;
    if (hasCoast[body] === 1) {
      writeWater(map, first, last, oceanBit);
    } else {
      for (let t = first; t <= last; t++) {
        out[t] = oceanBit | (source ? sourceDepth(source, t, w) : 0);
      }
    }
  }
  if (hasImpassable) {
    for (let run = 0; run < land.first.length; run++) {
      writeBesideImpassable(map, land.first[run], land.last[run]);
    }
  }

  if (set !== undefined) {
    for (let t = 0; t < total; t++) {
      if (out[t] !== terrain[t]) set(t, out[t]);
    }
  }
}

// The functions below take one run at a time so that they get optimized early.
// Don't create closures in them: under tsx that made loading twice as slow.

function markImpassable(
  { terrain, terrainWords, distance }: Derivation,
  first: number,
  last: number,
): boolean {
  let found = false;
  for (let t = first; t <= last; t++) {
    if (startsPassableWord(terrainWords, t)) {
      t += 3;
    } else if ((terrain[t] & MAGNITUDE_MASK) === IMPASSABLE_MAGNITUDE) {
      distance[t] = FAR;
      found = true;
    }
  }
  return found;
}

function startsPassableWord(terrainWords: Int32Array, tile: number): boolean {
  const word = tile >> 2;
  return (
    tile % 4 === 0 &&
    word < terrainWords.length &&
    !anyImpassable(terrainWords[word])
  );
}

/**
 * A pass down and one up are enough unless water has to go around impassable
 * terrain. Then a third finds the few tiles still too far from land, and the
 * shorter distance spreads from those.
 */
function measureDistance(
  map: Derivation,
  { first, last }: Runs,
  hasImpassable: boolean,
): void {
  for (let run = 0; run < first.length; run++) {
    measureRunDown(map, first[run], last[run]);
  }
  for (let run = first.length - 1; run >= 0; run--) {
    measureRunUp(map, first[run], last[run]);
  }
  if (!hasImpassable) return;
  const shortened: number[] = [];
  for (let run = 0; run < first.length; run++) {
    remeasureRunDown(map, first[run], last[run], shortened);
  }
  spreadDistance(map, shortened);
}

function measureRunDown(
  { w, distance, distanceWords }: Derivation,
  first: number,
  last: number,
): void {
  const wordsPerRow = w >> 2;
  // The words above only line up if a row is a whole number of them.
  const byWords = w % 4 === 0 && first >= w;
  let left = first % w > 0 ? distance[first - 1] : FAR;
  for (let t = first; t <= last; t++) {
    if (byWords && left === FAR && t % 4 === 0) {
      while (
        t + 3 <= last &&
        distanceWords[(t >> 2) - wordsPerRow] === FOUR_FAR
      ) {
        distanceWords[t >> 2] = FOUR_FAR;
        t += 4;
      }
      if (t > last) return;
    }
    const above = t >= w ? distance[t - w] : FAR;
    left = Math.min(Math.min(above, left) + 1, FAR);
    distance[t] = left;
  }
}

function measureRunUp(
  { w, distance, distanceWords }: Derivation,
  first: number,
  last: number,
): void {
  const wordsPerRow = w >> 2;
  const lastRow = distance.length - w;
  const byWords = w % 4 === 0 && last < lastRow;
  let right = last % w < w - 1 ? distance[last + 1] : FAR;
  for (let t = last; t >= first; t--) {
    if (byWords && right === FAR && t % 4 === 3) {
      while (
        t - 3 >= first &&
        distanceWords[t >> 2] === FOUR_FAR &&
        distanceWords[(t >> 2) + wordsPerRow] === FOUR_FAR
      ) {
        t -= 4;
      }
      if (t < first) return;
    }
    const below = t < lastRow ? distance[t + w] : FAR;
    const viaNeighbor = Math.min(below, right) + 1;
    right = distance[t];
    if (viaNeighbor < right) distance[t] = right = viaNeighbor;
  }
}

function remeasureRunDown(
  { w, distance, distanceWords }: Derivation,
  first: number,
  last: number,
  shortened: number[],
): void {
  const wordsPerRow = w >> 2;
  const byWords = w % 4 === 0 && first >= w;
  let left = first % w > 0 ? distance[first - 1] : FAR;
  for (let t = first; t <= last; t++) {
    if (byWords && left === FAR && t % 4 === 0) {
      while (
        t + 3 <= last &&
        distanceWords[t >> 2] === FOUR_FAR &&
        distanceWords[(t >> 2) - wordsPerRow] === FOUR_FAR
      ) {
        t += 4;
      }
      if (t > last) return;
    }
    const above = t >= w ? distance[t - w] : FAR;
    const viaNeighbor = Math.min(above, left) + 1;
    left = distance[t];
    if (viaNeighbor < left) {
      distance[t] = left = viaNeighbor;
      shortened.push(t);
    }
  }
}

function spreadDistance(
  { w, terrain, distance }: Derivation,
  queue: number[],
): void {
  const shorten = (tile: number, d: number) => {
    const isWater = (terrain[tile] & LAND_BIT) === 0;
    if (!isWater || distance[tile] <= d) return;
    distance[tile] = d;
    queue.push(tile);
  };
  for (let head = 0; head < queue.length; head++) {
    const tile = queue[head];
    const x = tile % w;
    const d = distance[tile] + 1;
    if (tile >= w) shorten(tile - w, d);
    if (tile < distance.length - w) shorten(tile + w, d);
    if (x > 0) shorten(tile - 1, d);
    if (x < w - 1) shorten(tile + 1, d);
  }
}

function markCoast(
  { w, distance, distanceWords }: Derivation,
  first: number,
  last: number,
): boolean {
  let found = false;
  for (let t = first; t <= last; t++) {
    if (t % 4 === 0 && distanceWords[t >> 2] === FOUR_FAR) {
      t += 3;
      continue;
    }
    if (distance[t] !== 1) continue;
    found = true;
    if (t >= w) markIfLand(distance, t - w);
    if (t < distance.length - w) markIfLand(distance, t + w);
  }
  if (first % w > 0) markIfLand(distance, first - 1);
  if (last % w < w - 1) markIfLand(distance, last + 1);
  return found;
}

function markIfLand(distance: Uint8Array, tile: number): void {
  if (distance[tile] === 0) distance[tile] = SHORE_LAND;
}

function writeLand(
  { terrain, terrainWords, distance, distanceWords, out, outWords }: Derivation,
  first: number,
  last: number,
): void {
  const authored = LAND_BIT | MAGNITUDE_MASK;
  const fourAuthored = fourOf(authored);
  const fourShoreLand = fourOf(SHORE_LAND);
  const wordsEnd = 4 * Math.min(terrainWords.length, outWords.length);
  for (let t = first; t <= last; t++) {
    if (t % 4 === 0) {
      for (; t + 3 <= last && t < wordsEnd; t += 4) {
        const word = t >> 2;
        outWords[word] =
          (terrainWords[word] & fourAuthored) |
          (distanceWords[word] & fourShoreLand);
      }
      if (t > last) return;
    }
    out[t] = (terrain[t] & authored) | (distance[t] & SHORE_LAND);
  }
}

function writeWater(
  { distance, distanceWords, out, outWords }: Derivation,
  first: number,
  last: number,
  oceanBit: number,
): void {
  const fourDeepest = fourOf(oceanBit | (FAR >> 1));
  const wordsEnd = 4 * outWords.length;
  for (let t = first; t <= last; t++) {
    if (t % 4 === 0) {
      while (
        t + 3 <= last &&
        t < wordsEnd &&
        distanceWords[t >> 2] === FOUR_FAR
      ) {
        outWords[t >> 2] = fourDeepest;
        t += 4;
      }
      if (t > last) return;
    }
    const d = distance[t];
    out[t] = oceanBit | (d === 1 ? SHORELINE_BIT : d >> 1);
  }
}

function writeBesideImpassable(
  { w, terrain, terrainWords, out }: Derivation,
  first: number,
  last: number,
): void {
  for (let t = first; t <= last; t++) {
    if (startsPassableWord(terrainWords, t)) {
      t += 3;
      continue;
    }
    if ((terrain[t] & MAGNITUDE_MASK) !== IMPASSABLE_MAGNITUDE) continue;
    const x = t % w;
    if (t >= w) setDepthIfWater(out, t - w);
    if (t < out.length - w) setDepthIfWater(out, t + w);
    if (x > 0) setDepthIfWater(out, t - 1);
    if (x < w - 1) setDepthIfWater(out, t + 1);
  }
}

function setDepthIfWater(out: Uint8Array, tile: number): void {
  if ((out[tile] & LAND_BIT) !== 0) return;
  out[tile] = (out[tile] & ~MAGNITUDE_MASK) | IMPASSABLE_NEIGHBOR_DEPTH;
}

function sourceDepth(
  { terrain, width }: { terrain: Uint8Array; width: number },
  tile: number,
  w: number,
): number {
  const x = tile % w;
  const y = (tile - x) / w;
  const topLeft = 2 * y * width + 2 * x;
  // Column by column, like the generator's createMiniMap.
  for (const t of [
    topLeft,
    topLeft + width,
    topLeft + 1,
    topLeft + width + 1,
  ]) {
    if ((terrain[t] & LAND_BIT) === 0) return terrain[t] & MAGNITUDE_MASK;
  }
  return 0;
}
