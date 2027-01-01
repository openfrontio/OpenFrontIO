import {
  OMAP_HEADER_SIZE,
  OmapLevels,
  unpackOmap,
} from "@openfront/engine-lib/mapgen/MapCodec";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { inflateRawSync } from "zlib";

const MAPS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../resources/maps",
);

/** The terrain of a map in resources/maps, by its folder's name. */
export function readShippedTerrain(
  name: string,
  { mapsDir = MAPS, lossless = false } = {},
): OmapLevels {
  const file = new Uint8Array(
    fs.readFileSync(
      path.join(mapsDir, name, lossless ? "map.lossless.omap" : "map.omap"),
    ),
  );
  return unpackOmap(
    file,
    new Uint8Array(inflateRawSync(file.subarray(OMAP_HEADER_SIZE))),
  );
}
