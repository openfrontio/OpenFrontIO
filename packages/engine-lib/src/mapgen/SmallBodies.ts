import { findBodies, largestBody } from "./Bodies";
import {
  IMPASSABLE_BYTE,
  KIND,
  KIND_IMPASSABLE,
  KIND_LAND,
  KIND_WATER,
  LAND_BIT,
} from "./TerrainBytes";

const AUTHORED_BYTE: Record<number, number> = {
  [KIND_WATER]: 0,
  [KIND_LAND]: LAND_BIT,
  [KIND_IMPASSABLE]: IMPASSABLE_BYTE,
};

/** A body of land or water removeSmallBodies replaced. */
export interface RemovedBody {
  kind: number;
  /** Where the generator's column-by-column scan finds it first. */
  x: number;
  y: number;
  size: number;
  /** The kind it became. */
  replacement: number;
}

/**
 * Replaces each body of `kind` (KIND_LAND or KIND_WATER) smaller than
 * `minSize` tiles with the kind most of the tiles around it are, on a tie
 * water, then impassable, then land; at elevation 0 if it becomes land.
 * With `keepOcean`, the largest body of water is kept whatever its size
 * (the ocean, chosen as DeriveTerrain chooses it). `elevation`, if given,
 * is zeroed on the replaced tiles. Returns the bodies replaced, in the
 * order the generator's column-by-column scan finds them.
 */
export function removeSmallBodies(
  terrain: Uint8Array,
  w: number,
  h: number,
  kind: typeof KIND_WATER | typeof KIND_LAND,
  minSize: number,
  options: { keepOcean?: boolean; elevation?: Uint8Array } = {},
): RemovedBody[] {
  const bodies = findBodies(terrain, w, h, kind);
  const ocean = options.keepOcean ? largestBody(bodies) : -1;
  const tilesOf = new Map<number, number[]>();
  for (let run = 0; run < bodies.body.length; run++) {
    const id = bodies.body[run];
    if (id === ocean || bodies.size[id] >= minSize) continue;
    let tiles = tilesOf.get(id);
    if (tiles === undefined) tilesOf.set(id, (tiles = []));
    for (let t = bodies.first[run]; t <= bodies.last[run]; t++) tiles.push(t);
  }
  const small = [...tilesOf].sort(([a], [b]) => bodies.key[a] - bodies.key[b]);

  // Bodies of one kind never touch, so replacing one doesn't change what
  // is around another.
  return small.map(([id, tiles]) => {
    const replacement = mostCommonKindAround(terrain, w, h, kind, tiles);
    for (const tile of tiles) {
      terrain[tile] = AUTHORED_BYTE[replacement];
      if (options.elevation) options.elevation[tile] = 0;
    }
    const key = bodies.key[id];
    return {
      kind,
      x: Math.floor(key / h),
      y: key % h,
      size: bodies.size[id],
      replacement,
    };
  });
}

function mostCommonKindAround(
  terrain: Uint8Array,
  w: number,
  h: number,
  kind: number,
  body: number[],
): number {
  const counts = [0, 0, 0];
  const seen = new Set<number>();
  const count = (tile: number) => {
    const kindThere = KIND[terrain[tile]];
    if (kindThere === kind || seen.has(tile)) return;
    seen.add(tile);
    counts[kindThere]++;
  };
  for (const tile of body) {
    const x = tile % w;
    if (x > 0) count(tile - 1);
    if (x < w - 1) count(tile + 1);
    if (tile >= w) count(tile - w);
    if (tile < (h - 1) * w) count(tile + w);
  }
  // This order decides the ties.
  let mostCommon = KIND_WATER;
  for (const other of [KIND_IMPASSABLE, KIND_LAND]) {
    if (counts[other] > counts[mostCommon]) mostCommon = other;
  }
  return mostCommon;
}
