import { deriveTerrain } from "@openfront/engine-lib/mapgen/DeriveTerrain";
import {
  generateMap,
  imageTerrain,
} from "@openfront/engine-lib/mapgen/GenerateMap";
import { removeSmallBodies } from "@openfront/engine-lib/mapgen/SmallBodies";
import {
  downscaleTerrain,
  IMPASSABLE_BYTE,
  KIND_IMPASSABLE,
  KIND_LAND,
  KIND_WATER,
  terrainKind,
} from "@openfront/engine-lib/mapgen/TerrainBytes";
import { thumbnailPixels } from "@openfront/engine-lib/mapgen/Thumbnail";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { describe, expect, test } from "vitest";

const W = 0; // water
const L = 0x80; // land at elevation 0
const X = IMPASSABLE_BYTE;

/** A map from rows of authored bytes. */
function grid(rows: number[][]): { terrain: Uint8Array; w: number; h: number } {
  return {
    terrain: Uint8Array.from(rows.flat()),
    w: rows[0].length,
    h: rows.length,
  };
}

/** deriveTerrain's rules without a source, one tile at a time. */
function deriveSlowly(terrain: Uint8Array, w: number, h: number): number[] {
  const near = (t: number) =>
    [
      ...(t >= w ? [t - w] : []),
      ...(t < (h - 1) * w ? [t + w] : []),
      ...(t % w > 0 ? [t - 1] : []),
      ...(t % w < w - 1 ? [t + 1] : []),
    ].map((n) => ({ n, kind: terrainKind(terrain[n]) }));
  const beside = (t: number, kind: number) =>
    near(t).some((tile) => tile.kind === kind);
  /** The water within reach of `from`, and its distance. */
  const flood = (from: number[]) => {
    const reached = new Map(from.map((t) => [t, 1]));
    for (const [t, d] of reached) {
      for (const { n, kind } of near(t)) {
        if (kind === KIND_WATER && !reached.has(n)) reached.set(n, d + 1);
      }
    }
    return reached;
  };
  const tiles = [...terrain.keys()];
  const water = tiles.filter((t) => terrainKind(terrain[t]) === KIND_WATER);
  const distance = flood(water.filter((t) => beside(t, KIND_LAND)));
  const column = (t: number) => (t % w) * h + Math.floor(t / w);
  let ocean = new Map<number, number>();
  const seen = new Set<number>();
  // In the generator's order, so the first of the largest bodies is kept.
  for (const t of water.sort((a, b) => column(a) - column(b))) {
    if (seen.has(t)) continue;
    const body = flood([t]);
    for (const tile of body.keys()) seen.add(tile);
    if (body.size > ocean.size) ocean = body;
  }
  return tiles.map((t) => {
    if (terrain[t] !== W) {
      const shore = terrain[t] !== X && beside(t, KIND_WATER);
      return terrain[t] | (shore ? 0x40 : 0);
    }
    const depth = beside(t, KIND_IMPASSABLE)
      ? 10
      : Math.min(31, Math.floor((distance.get(t) ?? 0) / 2));
    return (
      depth | (ocean.has(t) ? 0x20 : 0) | (beside(t, KIND_LAND) ? 0x40 : 0)
    );
  });
}

describe("imageTerrain", () => {
  test("reads water, impassable and land elevation from the colour", () => {
    const pix = Uint8Array.from([
      ...[0, 0, 200, 19], // alpha < 20: water
      ...[0, 0, 106, 255], // blue 106: water
      ...[0, 0, 0, 255], // black: impassable
      ...[0, 0, 141, 255], // elevation 0.5, rounded up
      ...[0, 0, 250, 255], // blue clamped to 200: elevation 30
      ...[0, 0, 255, 128], // premultiplied blue 128, clamped to 140: 0
    ]);
    const { terrain, elevation } = imageTerrain(
      { kind: "nrgba8", width: 6, height: 1, pix },
      6,
      1,
    );
    expect([...terrain]).toEqual([0, 0, X, 0x81, 0x80 | 30, 0x80]);
    expect([...elevation]).toEqual([0, 0, 0, 1, 60, 0]);
  });

  test("takes the high byte of 16-bit premultiplied colour", () => {
    const pix = Uint16Array.from([0, 0, 0x8dff, 0xffff]);
    const { terrain } = imageTerrain(
      { kind: "rgba64", width: 1, height: 1, pix },
      1,
      1,
    );
    expect([...terrain]).toEqual([0x81]);
  });
});

describe("removeSmallBodies", () => {
  test("replaces a small island with what most of its neighbours are", () => {
    const { terrain, w, h } = grid([
      [W, W, W, X],
      [W, L, L, X],
      [W, W, X, X],
    ]);
    const elevation = new Uint8Array(w * h).fill(9);
    const removed = removeSmallBodies(terrain, w, h, KIND_LAND, 3, {
      elevation,
    });
    // 4 water neighbours to 2 impassable.
    expect(removed).toEqual([
      { kind: KIND_LAND, x: 1, y: 1, size: 2, replacement: KIND_WATER },
    ]);
    expect(terrain[w + 1]).toBe(W);
    expect(elevation[w + 1]).toBe(0);
  });

  test("breaks a tie as water, then impassable, then land", () => {
    const { terrain, w, h } = grid([[X, L, W]]);
    removeSmallBodies(terrain, w, h, KIND_LAND, 2);
    expect(terrain[1]).toBe(W);
    const lake = grid([[X, W, L]]);
    removeSmallBodies(lake.terrain, lake.w, lake.h, KIND_WATER, 2);
    expect(lake.terrain[1]).toBe(X);
  });

  test("keeps the ocean, the largest body of water, however small", () => {
    const { terrain, w, h } = grid([
      [W, W, L, W],
      [L, L, L, L],
    ]);
    const removed = removeSmallBodies(terrain, w, h, KIND_WATER, 10, {
      keepOcean: true,
    });
    expect(removed.map((b) => [b.x, b.y, b.replacement])).toEqual([
      [3, 0, KIND_LAND],
    ]);
    expect([...terrain.subarray(0, 4)]).toEqual([W, W, L, L]);
  });
});

describe("deriveTerrain", () => {
  test("sets the shoreline and ocean bits and the depth", () => {
    // A 1 x 8 strip: land, then water 7 tiles out.
    const { terrain, w, h } = grid([[L, W, W, W, W, W, W, W]]);
    deriveTerrain(terrain, w, h);
    // Land next to water is shoreline; depth is floor(distance to land / 2).
    expect([...terrain]).toEqual([
      L | 0x40,
      0x20 | 0x40,
      0x20 | 1,
      0x20 | 1,
      0x20 | 2,
      0x20 | 2,
      0x20 | 3,
      0x20 | 3,
    ]);
  });

  test("the ocean is the largest body, on a tie the first by column", () => {
    const { terrain, w, h } = grid([
      [L, L, W],
      [W, L, W],
      [W, L, L],
    ]);
    deriveTerrain(terrain, w, h);
    // Both bodies have 2 tiles; (0,1) comes before (2,0) column by column.
    expect(terrain[3] & 0x20).toBe(0x20);
    expect(terrain[2] & 0x20).toBe(0);
  });

  test("water by impassable terrain is depth 10, coastless water 0", () => {
    const { terrain, w, h } = grid([
      [X, X, X, X],
      [X, W, W, W],
      [X, W, W, W],
    ]);
    deriveTerrain(terrain, w, h);
    expect([...terrain.subarray(4)]).toEqual([
      ...[X, 0x20 | 10, 0x20 | 10, 0x20 | 10],
      ...[X, 0x20 | 10, 0x20, 0x20],
    ]);
  });

  test("downscaled coastless water takes its first water source's depth", () => {
    const terrain = Uint8Array.from([W]);
    deriveTerrain(terrain, 1, 1, {
      source: { terrain: Uint8Array.from([X, 0x06, 0x04, 0x02]), width: 2 },
    });
    // (0,0) is impassable; (0,1), second in createMiniMap's order, is the
    // first water.
    expect(terrain[0]).toBe(0x20 | 0x04);
  });

  test("follows its rules, applied tile by tile, on random maps", () => {
    const random = new PseudoRandom(1);
    for (let i = 0; i < 300; i++) {
      const w = random.nextInt(1, 24);
      const h = random.nextInt(1, 24);
      const impassable = i % 2 === 0 ? 0 : 3;
      // Mostly the same as the tile before, so there are bodies of all sizes.
      const terrain = new Uint8Array(w * h);
      for (let t = 0; t < terrain.length; t++) {
        const kind = random.nextInt(0, 20);
        terrain[t] =
          t >= w && random.nextInt(0, 10) < 8
            ? terrain[random.chance(2) ? t - 1 : t - w]
            : kind < impassable
              ? X
              : kind < 14
                ? W
                : L | random.nextInt(0, 31);
      }
      const expected = deriveSlowly(terrain, w, h);
      deriveTerrain(terrain, w, h);
      expect([...terrain]).toEqual(expected);
    }
  });

  test.each([199, 200])("follows them on open water, width %i", (w) => {
    const h = 190;
    const random = new PseudoRandom(w);
    const terrain = new Uint8Array(w * h);
    // Islands and impassable walls on the left, open water to the right.
    for (let i = 0; i < 12; i++) {
      const x = random.nextInt(0, 60);
      const y = random.nextInt(0, h - 20);
      const wall = i % 3 === 0;
      for (let dy = 0; dy < 20; dy++) {
        const start = (y + dy) * w + x;
        terrain.fill(wall ? X : L | 7, start, start + (wall ? 2 : 13));
      }
    }
    const expected = deriveSlowly(terrain, w, h);
    deriveTerrain(terrain, w, h);
    expect(Buffer.from(terrain).equals(Buffer.from(expected))).toBe(true);
    expect(terrain[w * h - 1]).toBe(0x20 | 31);
  });

  test("reports each changed tile through `set` instead of writing", () => {
    const { terrain, w, h } = grid([[L, W]]);
    const writes: [number, number][] = [];
    deriveTerrain(terrain, w, h, { set: (t, v) => writes.push([t, v]) });
    expect(writes).toEqual([
      [0, L | 0x40],
      [1, 0x60],
    ]);
    expect([...terrain]).toEqual([L, W]);
  });
});

test("downscaleTerrain: water first, then impassable, else the (1,1) land", () => {
  const { terrain, w, h } = grid([
    [L, L, L, X, 0x85, 0x81],
    [L, W, L, L, 0x82, 0x83],
  ]);
  expect([...downscaleTerrain(terrain, w, h)]).toEqual([W, X, 0x83]);
});

test("thumbnailPixels colours land by elevation and water by depth", () => {
  const tiles = [
    0x80 | 0x40, // land shoreline
    0x80 | 5,
    0x80 | 15,
    0x80 | 25,
    0x60, // water shoreline
    0x20 | 3,
    X,
    0x20 | 31,
  ];
  // One pixel per other tile: a 16 x 1 map4x gives an 8 x 1 thumbnail.
  const thumb = thumbnailPixels(
    Uint8Array.from(tiles.flatMap((b) => [b, 0])),
    16,
    1,
  );
  expect(thumb.width).toBe(8);
  expect([...thumb.rgba]).toEqual([
    ...[204, 203, 158, 255],
    ...[190, 210, 138, 255],
    ...[230, 213, 168, 255],
    ...[242, 242, 242, 255],
    ...[100, 143, 255, 0],
    ...[68, 130, 178, 0],
    ...[0, 0, 0, 0],
    ...[61, 123, 171, 0],
  ]);
  // The generator's half-step elevation, where it has one: 4.5 is still
  // plains, where the terrain byte's rounded-up 5 would be one shade darker.
  const half = thumbnailPixels(
    Uint8Array.from([0x80 | 5]),
    1,
    1,
    Uint8Array.from([9]),
  );
  expect([...half.rgba]).toEqual([190, 211, 138, 255]);
});

test("thumbnailPixels with opaqueWater keeps impassable terrain transparent", () => {
  const map4x = Uint8Array.from([X, 0, 0x20 | 3, 0]);
  expect([...thumbnailPixels(map4x, 4, 1, undefined, true).rgba]).toEqual([
    ...[0, 0, 0, 0],
    ...[68, 130, 178, 255],
  ]);
});

test("generateMap crops to a multiple of 4 and refuses a map with no land", () => {
  const image = (blue: number) => ({
    kind: "nrgba8" as const,
    width: 9,
    height: 6,
    pix: Uint8Array.from({ length: 9 * 6 * 4 }, (_, i) =>
      i % 4 === 2 ? blue : i % 4 === 3 ? 255 : 0,
    ),
  });
  const map = generateMap(image(150), { removeSmall: false });
  expect([map.map.width, map.map.height]).toEqual([8, 4]);
  expect([map.map16x.width, map.map16x.height]).toEqual([2, 1]);
  expect(map.map.numLandTiles).toBe(32);
  expect(() => generateMap(image(106), { removeSmall: false })).toThrow(
    "Map has 0 land tiles",
  );
});

test("generateMap removes more small islands than fit in one call's arguments", () => {
  // 199 columns of land, then 250,000 one-tile islands in open water.
  const width = 1200;
  const height = 1000;
  const pix = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 199 || (x % 2 === 0 && y % 2 === 0)) {
        pix.set([0, 0, 150, 255], (y * width + x) * 4);
      }
    }
  }
  const map = generateMap(
    { kind: "nrgba8", width, height, pix },
    { removeSmall: true },
  );
  expect(map.removed.length).toBe(250_000);
  expect(map.map.numLandTiles).toBe(199 * height);
});
