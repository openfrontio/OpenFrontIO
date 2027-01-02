import { GameMapId, GameMapSize } from "@openfront/engine-api/game/GameTypes";
import { MapFiles, MapManifest } from "@openfront/engine-api/game/MapFiles";
import { terrainHash } from "@openfront/engine-lib/game/GameMapImpl";

/** Where a host gets a map's files, its thumbnail and its layer images. */
export interface GameMapLoader {
  /**
   * `lossless` asks for the map as it was before maps were smooth
   * (mapgen/MapCodec), which only games saved then need.
   */
  getMapData(map: GameMapId, lossless?: boolean): MapData;
}

export interface MapData {
  mapBin: () => Promise<Uint8Array>;
  map4xBin: () => Promise<Uint8Array>;
  map16xBin: () => Promise<Uint8Array>;
  manifest: () => Promise<MapManifest>;
  webpPath: string;
  /**
   * Load a map layer image by layer id. `compact` selects the map4x-sized
   * variant (`<id>.4x.webp`; ids cannot contain dots, so it never collides
   * with another layer), which Compact games draw on directly.
   */
  layerImage: (layerId: string, compact: boolean) => Promise<ImageBitmap>;
}

/**
 * Loads the files a game on this map and size reads (see MapFiles). A saved
 * game restores only onto the terrain it was saved on: `savedTerrain` is its
 * snapshot's terrainHash, and picks the lossless map if that is the one.
 */
export async function loadMapFiles(
  loader: GameMapLoader,
  map: GameMapId,
  mapSize: GameMapSize,
  savedTerrain?: number,
): Promise<MapFiles> {
  const files = await readMapFiles(loader.getMapData(map), map, mapSize);
  if (savedTerrain === undefined) return files;
  // The terrain the game runs on: a Compact game's is the 1/4 size.
  const playedTerrain = files.mapBin ?? files.map4xBin!;
  if (terrainHash(playedTerrain) === savedTerrain) return files;
  try {
    return await readMapFiles(loader.getMapData(map, true), map, mapSize);
  } catch (err) {
    // Newer maps have no lossless file.
    throw new Error(
      `${map} has changed since the game was saved, or its old version failed to load (${err})`,
    );
  }
}

async function readMapFiles(
  data: MapData,
  map: GameMapId,
  mapSize: GameMapSize,
): Promise<MapFiles> {
  if (mapSize === GameMapSize.Normal) {
    const [manifest, mapBin, map4xBin] = await Promise.all([
      data.manifest(),
      data.mapBin(),
      data.map4xBin(),
    ]);
    return { map, mapSize, manifest, mapBin, map4xBin };
  }
  const [manifest, map4xBin, map16xBin] = await Promise.all([
    data.manifest(),
    data.map4xBin(),
    data.map16xBin(),
  ]);
  return { map, mapSize, manifest, map4xBin, map16xBin };
}

/** The files' buffers, to move them to a worker instead of copying them. */
export function mapFilesTransfer(files: MapFiles): ArrayBuffer[] {
  return [files.mapBin, files.map4xBin, files.map16xBin].flatMap((bin) =>
    bin === undefined ? [] : [bin.buffer as ArrayBuffer],
  );
}
