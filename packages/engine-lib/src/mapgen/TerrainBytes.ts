// The terrain byte, as map.bin stores it and GameMapImpl reads it: bit 7
// land, bit 6 shoreline, bit 5 ocean, bits 0-4 the magnitude (elevation on
// land, depth in water). Land with magnitude 31 is impassable. The authored
// part (EditorCommands.authoredTerrain) is the land bit and the magnitude
// on land; the rest is derived from it (DeriveTerrain).

import { allWater, wordsOf } from "./TerrainWords";

export const LAND_BIT = 0x80;
export const SHORELINE_BIT = 0x40;
export const OCEAN_BIT = 0x20;
export const MAGNITUDE_MASK = 0x1f;
export const IMPASSABLE_MAGNITUDE = 31;
/** The authored byte of impassable terrain. */
export const IMPASSABLE_BYTE = LAND_BIT | IMPASSABLE_MAGNITUDE;

export const KIND_WATER = 0;
export const KIND_LAND = 1;
export const KIND_IMPASSABLE = 2;

/** KIND_WATER, KIND_LAND or KIND_IMPASSABLE. */
export function terrainKind(b: number): number {
  if ((b & LAND_BIT) === 0) return KIND_WATER;
  return (b & MAGNITUDE_MASK) === IMPASSABLE_MAGNITUDE
    ? KIND_IMPASSABLE
    : KIND_LAND;
}

/** terrainKind of every byte, for the loops over whole maps. */
export const KIND = Uint8Array.from({ length: 256 }, (_, b) => terrainKind(b));

/**
 * The map generator's downscale (createMiniMap) of a map of width w: the
 * authored byte of the tile (mx, my) of the map half its size. Water if any
 * of its four tiles is, else impassable if any is, else land at the
 * elevation of the last, (1,1).
 */
export function downscaledTile(
  terrain: Uint8Array,
  w: number,
  mx: number,
  my: number,
): number {
  const topLeft = 2 * my * w + 2 * mx;
  const a = terrain[topLeft];
  const b = terrain[topLeft + 1];
  const c = terrain[topLeft + w];
  const d = terrain[topLeft + w + 1];
  const allFourLand = (a & b & c & d & LAND_BIT) !== 0;
  if (!allFourLand) return 0;
  if (
    KIND[a] === KIND_IMPASSABLE ||
    KIND[b] === KIND_IMPASSABLE ||
    KIND[c] === KIND_IMPASSABLE ||
    KIND[d] === KIND_IMPASSABLE
  ) {
    return IMPASSABLE_BYTE;
  }
  return d & (LAND_BIT | MAGNITUDE_MASK);
}

/**
 * downscaledTile of every tile: a w x h map's authored terrain at
 * (w >> 1) x (h >> 1). DeriveTerrain derives the rest.
 */
export function downscaleTerrain(
  terrain: Uint8Array,
  w: number,
  h: number,
): Uint8Array {
  const mw = w >> 1;
  const mh = h >> 1;
  const out = new Uint8Array(mw * mh);
  const words = wordsOf(terrain);
  const wordsPerRow = w >> 2;
  // Otherwise the words of one row don't line up with those of the next.
  const byWords = w % 4 === 0 && words.length > 0;
  for (let my = 0; my < mh; my++) {
    for (let mx = 0; mx < mw; mx++) {
      if (byWords && mx % 2 === 0) {
        const top = 2 * my * wordsPerRow + (mx >> 1);
        if (allWater(words[top] | words[top + wordsPerRow])) {
          mx++; // two tiles of water, which is what out already holds
          continue;
        }
      }
      out[my * mw + mx] = downscaledTile(terrain, w, mx, my);
    }
  }
  return out;
}

/** The tiles that are land, not impassable: the manifest's num_land_tiles. */
export function countLandTiles(terrain: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < terrain.length; i++) {
    if (KIND[terrain[i]] === KIND_LAND) n++;
  }
  return n;
}
