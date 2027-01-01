/**
 * The map generator library against the shipped maps: generating a map
 * from its image.png gives the map.omap (once packed) and the manifest land
 * counts in resources/maps, or the .bin files in tests/testdata/maps for the
 * test maps, byte for byte. CI runs the small maps; MAPGEN_PARITY=all runs
 * every map (world10000 alone takes a few seconds and ~4 GB).
 */
import {
  type GeneratedMap,
  generateMap,
} from "@openfront/engine-lib/mapgen/GenerateMap";
import {
  type OmapLevels,
  packOmap,
  unpackOmap,
} from "@openfront/engine-lib/mapgen/MapCodec";
import { countLandTiles } from "@openfront/engine-lib/mapgen/TerrainBytes";
import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { decodePNG } from "../../../scripts/gen-maps/png";
import { readShippedTerrain } from "../../util/ShippedMap";

const ROOT = path.resolve(__dirname, "../../..");
const SMALL = new Set([
  "half_land_half_ocean",
  "ocean_and_land",
  "plains",
  "big_plains",
  "world",
  "sierpinski",
  "tutorial",
  "warshipwarship",
  "thebox",
  "onion",
]);
const ALL = process.env.MAPGEN_PARITY === "all";

function maps(isTest: boolean): string[] {
  const dir = path.join(
    ROOT,
    "map-generator/assets",
    isTest ? "test_maps" : "maps",
  );
  return fs
    .readdirSync(dir)
    .filter((name) => ALL || SMALL.has(name))
    .sort();
}

function rawLevels({ map, map4x, map16x }: GeneratedMap): OmapLevels {
  return { map: map.terrain, map4x: map4x.terrain, map16x: map16x.terrain };
}

/** The generated map as a game loads it: packed into map.omap and back. */
function omapLevels({ map }: GeneratedMap): OmapLevels {
  const packed = packOmap(map.terrain, map.width, map.height, "smooth");
  return unpackOmap(packed.header, packed.payload);
}

function readBins(dir: string): OmapLevels {
  const read = (file: string) => fs.readFileSync(path.join(dir, file));
  return {
    map: read("map.bin"),
    map4x: read("map4x.bin"),
    map16x: read("map16x.bin"),
  };
}

describe.each([false, true])("generateMap, test maps: %s", (isTest) => {
  test.each(maps(isTest))(
    "%s matches the shipped files",
    (name) => {
      const input = path.join(
        ROOT,
        "map-generator/assets",
        isTest ? "test_maps" : "maps",
        name,
      );
      const output = path.join(
        ROOT,
        isTest ? "tests/testdata/maps" : "resources/maps",
        name,
      );
      const generated = generateMap(
        decodePNG(fs.readFileSync(path.join(input, "image.png"))),
        { removeSmall: !isTest },
      );
      const manifest = JSON.parse(
        fs.readFileSync(path.join(output, "manifest.json"), "utf8"),
      );
      const actual = isTest ? rawLevels(generated) : omapLevels(generated);
      const shipped = isTest ? readBins(output) : readShippedTerrain(name);
      for (const level of ["map", "map4x", "map16x"] as const) {
        const { width, height, numLandTiles } = generated[level];
        expect({ width, height, num_land_tiles: numLandTiles }).toEqual(
          manifest[level],
        );
        // Not toEqual: its diff of a multi-megabyte array never finishes.
        expect(Buffer.compare(actual[level], shipped[level]), level).toBe(0);
        // Smoothing the elevation mustn't change the manifest's land count.
        expect(countLandTiles(shipped[level])).toBe(numLandTiles);
      }
    },
    120_000,
  );
});
