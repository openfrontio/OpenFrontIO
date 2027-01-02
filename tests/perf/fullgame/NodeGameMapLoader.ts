import { GameMapType } from "@openfront/engine-api/game/GameTypes";
import { MapManifest } from "@openfront/engine-api/game/MapFiles";
import { OmapLevels } from "@openfront/engine-lib/mapgen/MapCodec";
import { GameMapLoader, MapData } from "@openfront/shared/GameMapLoader";
import fs from "fs";
import path from "path";
import { readShippedTerrain } from "../../util/ShippedMap";

/**
 * Loads real production maps from resources/maps/ via the filesystem,
 * mirroring how BinaryLoaderGameMapLoader resolves map directories.
 */
export class NodeGameMapLoader implements GameMapLoader {
  constructor(private mapsDir: string) {}

  getMapData(map: GameMapType, lossless = false): MapData {
    const key = Object.keys(GameMapType).find(
      (k) => GameMapType[k as keyof typeof GameMapType] === map,
    );
    if (key === undefined) {
      throw new Error(`unknown map: ${map}`);
    }
    const dir = path.join(this.mapsDir, key.toLowerCase());
    let levels: OmapLevels | undefined;
    const level = (name: keyof OmapLevels) => async () => {
      levels ??= readShippedTerrain(key.toLowerCase(), {
        mapsDir: this.mapsDir,
        lossless,
      });
      return levels[name].slice();
    };
    return {
      mapBin: level("map"),
      map4xBin: level("map4x"),
      map16xBin: level("map16x"),
      manifest: async () =>
        JSON.parse(
          fs.readFileSync(path.join(dir, "manifest.json"), "utf8"),
        ) as MapManifest,
      webpPath: path.join(dir, "thumbnail.webp"),
      layerImage: async () => {
        throw new Error("Layer images are not supported in NodeGameMapLoader");
      },
    };
  }
}
