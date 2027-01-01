import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import { deriveTerrain } from "@openfront/engine-lib/mapgen/DeriveTerrain";
import { packOmap, unpackOmap } from "@openfront/engine-lib/mapgen/MapCodec";
import {
  IMPASSABLE_BYTE,
  LAND_BIT,
} from "@openfront/engine-lib/mapgen/TerrainBytes";
import { describe, expect, test } from "vitest";

const W = 44; // not whole blocks
const H = 32;

/** Land at `elevation`, with a sea on the left and an impassable edge. */
function terrainOf(elevation: (x: number, y: number) => number): Uint8Array {
  const terrain = Uint8Array.from({ length: W * H }, (_, t) => {
    const x = t % W;
    if (x < 9) return 0;
    if (x === W - 1) return IMPASSABLE_BYTE;
    return 0x80 | elevation(x, Math.floor(t / W));
  });
  deriveTerrain(terrain, W, H);
  return terrain;
}

function roundTrip(terrain: Uint8Array, mode: "smooth" | "lossless") {
  const { header, payload } = packOmap(terrain, W, H, mode);
  return unpackOmap(header, payload);
}

// GenerateMapParity.test.ts checks the shipped files against the generator.
describe("MapCodec", () => {
  const rough = terrainOf((x, y) => (x * 7 + y * 13) % 31);

  test("lossless gives back the terrain", () => {
    const levels = roundTrip(rough, "lossless");
    expect(levels.map).toEqual(rough);
    expect(levels.map4x.length).toBe((W / 2) * (H / 2));
    expect(levels.map16x.length).toBe((W / 4) * (H / 4));
  });

  test("smooth keeps every tile's terrain type", () => {
    const { map } = roundTrip(rough, "smooth");
    const types = (terrain: Uint8Array) => {
      const gameMap = new GameMapImpl(W, H, terrain, 0);
      return Array.from(terrain, (_, t) => gameMap.terrainType(t));
    };
    expect(new Set(types(rough)).size).toBe(5);
    expect(types(map)).toEqual(types(rough));
    // The rest of the byte, but for the land's elevation, is the same too.
    const derived = (terrain: Uint8Array) =>
      terrain.map((b) => ((b & LAND_BIT) !== 0 ? b & 0xe0 : b));
    expect(derived(map)).toEqual(derived(rough));
  });

  test("smooth keeps flat land exact and slopes in place", () => {
    const flat = terrainOf(() => 30);
    expect(roundTrip(flat, "smooth").map).toEqual(flat);

    const slope = terrainOf((x) => Math.floor(x / 2));
    const { map } = roundTrip(slope, "smooth");
    // Away from the coast and the edges, where a block's neighbour is missing.
    for (let y = 0; y < H; y++) {
      for (let x = 16; x < 36; x++) {
        const t = y * W + x;
        expect(Math.abs(map[t] - slope[t])).toBeLessThanOrEqual(1);
      }
    }
  });

  test("refuses terrain and files that aren't what they say", () => {
    expect(() => packOmap(rough, W, H - 1, "smooth")).toThrow(/tiles/);
    for (const mode of ["smooth", "lossless"] as const) {
      const { header, payload } = packOmap(rough, W, H, mode);
      expect(() => unpackOmap(new Uint8Array(16), payload)).toThrow(
        /not an \.omap/,
      );
      expect(() => unpackOmap(header.subarray(0, 8), payload)).toThrow(
        /not an \.omap/,
      );
      expect(() => unpackOmap(header, payload.subarray(1))).toThrow(
        /bytes|corrupt/,
      );
      header[4] = 2;
      expect(() => unpackOmap(header, payload)).toThrow(/version 2/);
    }
  });
});
