import {
  CustomGameMap,
  GameMapId,
  GameMapType,
} from "@openfront/engine-api/game/GameTypes";
import { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { OmapLevels } from "@openfront/engine-lib/mapgen/MapCodec";
import { GameMapLoader, MapData } from "./GameMapLoader";
import { decodeOmap } from "./OmapFile";

export class FetchGameMapLoader implements GameMapLoader {
  private maps: Map<string, MapData>;
  private custom: MapData | null = null;
  private lastTerrain: {
    map: string;
    files: Map<string, Promise<OmapLevels>>;
  } | null = null;

  public constructor(
    private readonly pathResolver: string | ((path: string) => string),
    private readonly decode: typeof decodeOmap = decodeOmap,
  ) {
    this.maps = new Map<string, MapData>();
  }

  /**
   * Answers for the Custom map from a loaded scenario bundle's files and
   * thumbnail (docs/ScenarioEditor.md, "Custom map identity"), until the
   * next bundle. Each load gets its own copy of a file: a game takes over
   * the files it loads, and a worker is sent them by transfer.
   */
  public setCustomMap(files: MapFiles, webpPath: string): void {
    const copy = (bin: Uint8Array | undefined) => async () => {
      if (bin === undefined) throw new Error("the scenario lacks a map file");
      return bin.slice();
    };
    this.custom = {
      mapBin: copy(files.mapBin),
      map4xBin: copy(files.map4xBin),
      map16xBin: copy(files.map16xBin),
      manifest: async () => structuredClone(files.manifest),
      webpPath,
      layerImage: async () => {
        throw new Error("a scenario's map has no layers");
      },
    };
  }

  public getMapData(map: GameMapId, lossless = false): MapData {
    if (map === CustomGameMap) {
      if (this.custom === null) throw new Error("no scenario is loaded");
      return this.custom;
    }
    const file = lossless ? "map.lossless.omap" : "map.omap";
    const cacheKey = `${map}/${file}`;
    const cachedMap = this.maps.get(cacheKey);
    if (cachedMap) {
      return cachedMap;
    }

    const key = Object.keys(GameMapType).find(
      (k) => GameMapType[k as keyof typeof GameMapType] === map,
    );
    const fileName = key?.toLowerCase();

    if (!fileName) {
      throw new Error(`Unknown map: ${map}`);
    }

    // A copy each load: a worker is sent the files by transfer.
    const level = (name: keyof OmapLevels) => async () =>
      (await this.loadTerrain(fileName, file))[name].slice();
    const mapData = {
      mapBin: level("map"),
      map4xBin: level("map4x"),
      map16xBin: level("map16x"),
      manifest: () => this.loadJsonFromUrl(this.url(fileName, "manifest.json")),
      webpPath: this.url(fileName, "thumbnail.webp"),
      layerImage: (layerId: string, compact: boolean) =>
        this.loadImageBitmap(
          this.url(fileName, `${layerId}${compact ? ".4x" : ""}.webp`),
        ),
    } satisfies MapData;

    this.maps.set(cacheKey, mapData);
    return mapData;
  }

  private resolveUrl(path: string): string {
    if (typeof this.pathResolver === "function") {
      return this.pathResolver(path);
    }
    return `${this.pathResolver}/${path}`;
  }

  private url(map: string, path: string) {
    return this.resolveUrl(`${map}/${path}`);
  }

  /**
   * A map's terrain at its three sizes. The last map's is kept: a game loads
   * it twice, for the page and for the engine, and decoding takes a while.
   * An old save reads both of the map's files each time.
   */
  private loadTerrain(map: string, file: string): Promise<OmapLevels> {
    if (this.lastTerrain?.map !== map) {
      this.lastTerrain = { map, files: new Map() };
    }
    const { files } = this.lastTerrain;
    const loaded = files.get(file);
    if (loaded !== undefined) return loaded;
    const levels = this.loadOmapFromUrl(this.url(map, file));
    files.set(file, levels);
    // Not a failed one, or trying again would fail without fetching.
    levels.catch(() => files.delete(file));
    return levels;
  }

  private async loadOmapFromUrl(url: string): Promise<OmapLevels> {
    const startTime = performance.now();
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Failed to load ${url}: ${response.statusText}`);
    }

    const levels = await this.decode(
      new Uint8Array(await response.arrayBuffer()),
    );
    console.log(
      `[MapLoader] ${url}: ${(performance.now() - startTime).toFixed(0)}ms`,
    );
    return levels;
  }

  private async loadJsonFromUrl(url: string) {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Failed to load ${url}: ${response.statusText}`);
    }

    return response.json();
  }

  private async loadImageBitmap(url: string): Promise<ImageBitmap> {
    const startTime = performance.now();
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to load ${url}: ${response.statusText}`);
    }
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    console.log(
      `[MapLoader] ${url}: ${(performance.now() - startTime).toFixed(0)}ms`,
    );
    return bitmap;
  }
}
