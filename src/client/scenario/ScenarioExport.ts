/**
 * Exports a scenario as a bundle (docs/ScenarioEditor.md, "Finalising for
 * export" and "Publishing as a map"). The editing engine writes its terrain
 * out as map files; for a scenario, a second engine on those files replays
 * the rest of the document, is finalised and snapshotted, and is discarded.
 * A map needs only the files, with the map's nations in its manifest.
 * The editing engine and the document are left as they were, so editing
 * carries on.
 */

import type { EditorCommand } from "@openfront/engine-api/EditorCommands";
import { GameMode } from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import {
  type MapManifest,
  MapManifestSchema,
} from "@openfront/engine-api/game/MapManifest";
import type { GameStartInfo } from "@openfront/engine-api/Schemas";
import { thumbnailPixels as mapThumbnailPixels } from "@openfront/engine-lib/mapgen/Thumbnail";
import { WorkerClient } from "../WorkerClient";
import { editorStartInfo } from "./EditorEngine";
import {
  type BundleKind,
  encodeScenarioBundle,
  type ScenarioBundleHeader,
} from "./ScenarioBundle";
import type { MapNation, ScenarioDocument } from "./ScenarioDocument";
import { replayDocument } from "./ScenarioReplay";

/** The engine export finalises: a worker in the page, a GameRunner in tests. */
export interface ExportEngine {
  command(command: EditorCommand): Promise<unknown>;
  snapshot(gitCommit: string): Promise<Uint8Array>;
  close(): void;
}

/**
 * The gzipped bundle of the document as it is now, to play as `kinds`.
 * `editing` sends a command to the editing engine and resolves with what it
 * returned. `gitCommit` is this build's. Edits made while it runs go only
 * into the live document and engine. A map takes the document's name, which
 * must be one isMapName allows. The header names the scenario's nations, or
 * a map's alone its map nations; a bundle that is both needs the two lists
 * alike (mapNationsMatch).
 */
export async function exportScenario(
  doc: ScenarioDocument,
  editing: (command: EditorCommand) => Promise<MapFiles | undefined>,
  {
    scenario,
    gitCommit,
    kinds = ["scenario"],
    startEngine = startWorkerEngine,
    renderThumbnail = renderScenarioThumbnail,
  }: {
    scenario: ScenarioBundleHeader["scenario"];
    gitCommit: string;
    kinds?: BundleKind[];
    startEngine?: (
      start: GameStartInfo,
      files: MapFiles,
    ) => Promise<ExportEngine>;
    renderThumbnail?: (files: MapFiles) => Promise<Uint8Array>;
  },
): Promise<Uint8Array> {
  // In one step, so the copy holds exactly the edits the files do.
  const copy = structuredClone(doc);
  if (kinds.includes("map") && !isMapName(copy.meta.name)) {
    throw new Error(`"${copy.meta.name}" can't be a map's name`);
  }
  if (kinds.length > 1 && !mapNationsMatch(copy)) {
    throw new Error("the map's nations aren't the scenario's");
  }
  const files = await editing({ type: "export_terrain" });
  if (files === undefined) throw new Error("export_terrain wrote no files");

  let snapshot: Uint8Array | null = null;
  if (kinds.includes("scenario")) {
    const engine = await startEngine(exportStartInfo(copy), copyFiles(files));
    try {
      const applied: Promise<unknown>[] = [];
      replayDocument(copy, (c) => applied.push(engine.command(c)), {
        terrain: false,
      });
      applied.push(engine.command({ type: "finalize" }));
      await Promise.all(applied);
      snapshot = await engine.snapshot(gitCommit);
    } finally {
      engine.close();
    }
  }

  return encodeScenarioBundle({
    header: {
      scenario,
      engineCommit: gitCommit,
      nations: kinds.includes("scenario")
        ? copy.nations.map(({ id, name, flag, playable, team }) => ({
            id,
            name,
            flag,
            playable,
            team,
          }))
        : placedMapNations(copy).map(({ id, name, flag }) => ({
            id,
            name,
            flag,
            playable: false,
            team: null,
          })),
      playerTeams: kinds.includes("scenario")
        ? copy.config.playerTeams
        : undefined,
      kinds,
    },
    files: kinds.includes("map")
      ? { ...files, manifest: mapManifest(copy, files.manifest) }
      : files,
    snapshot,
    thumbnail: await renderThumbnail(files),
  });
}

/** Whether a document's name can be a map's, as its manifest needs. */
export function isMapName(name: string): boolean {
  return MapManifestSchema.shape.name.safeParse(name).success;
}

/**
 * Whether the map's nations are the scenario's, in order, by name and flag,
 * as a bundle that is both a scenario and a map needs: its header names the
 * scenario's, and checkMapNations wants the manifest's to be those.
 */
export function mapNationsMatch(doc: ScenarioDocument): boolean {
  return (
    doc.mapNations.length === doc.nations.length &&
    doc.mapNations.every(
      (n, i) =>
        n.name === doc.nations[i].name && n.flag === doc.nations[i].flag,
    )
  );
}

/**
 * Whether publishing a document as `kinds` leaves nobody a nation to play:
 * a scenario needs a playable one, a map alone has none by design.
 */
export function lacksPlayableNation(
  doc: ScenarioDocument,
  kinds: BundleKind[],
): boolean {
  return kinds.includes("scenario") && !doc.nations.some((n) => n.playable);
}

/**
 * The map's nations a map bundle has: those with a spawn. Publishing needs
 * them all placed; a test play leaves out those that aren't.
 */
function placedMapNations(
  doc: ScenarioDocument,
): (MapNation & { spawn: number })[] {
  return doc.mapNations.flatMap((n) =>
    n.spawn === null ? [] : [{ ...n, spawn: n.spawn }],
  );
}

/**
 * The manifest of the document published as a map: its name, and the map's
 * nations at their spawns.
 */
function mapManifest(
  doc: ScenarioDocument,
  manifest: MapManifest,
): MapManifest {
  return {
    ...manifest,
    name: doc.meta.name,
    nations: placedMapNations(doc).map((n) => ({
      name: n.name,
      coordinates: [n.spawn % doc.width, Math.floor(n.spawn / doc.width)],
      ...(n.flag !== null ? { flag: n.flag } : {}),
    })),
  };
}

/**
 * The editor's game with the document's settings, which the snapshot keeps:
 * a team game when the scenario has teams.
 */
export function exportStartInfo(doc: ScenarioDocument): GameStartInfo {
  const start = editorStartInfo();
  const config = { ...start.config, ...doc.config };
  if (doc.config.playerTeams !== undefined) config.gameMode = GameMode.Team;
  return { ...start, config };
}

async function startWorkerEngine(
  start: GameStartInfo,
  files: MapFiles,
): Promise<ExportEngine> {
  const worker = new WorkerClient(start, undefined, undefined, files);
  await worker.initialize();
  return {
    command: (command) => worker.editorCommand(command),
    snapshot: (gitCommit) => worker.snapshot(gitCommit),
    close: () => worker.cleanup(),
  };
}

/** A copy for an engine to take over, as a worker's init transfers them. */
function copyFiles(files: MapFiles): MapFiles {
  return {
    ...files,
    mapBin: files.mapBin?.slice(),
    map4xBin: files.map4xBin?.slice(),
    map16xBin: files.map16xBin?.slice(),
  };
}

/**
 * The thumbnail's RGBA pixels, as the map generator draws a stock map's
 * (mapgen/Thumbnail): half the 4x map's size, one pixel per other tile,
 * impassable transparent. Unlike a stock map's, water is opaque, so
 * impassable terrain the author drew (a wall between islands) shows as the
 * gap the game draws, not as more water.
 */
export function thumbnailPixels(files: MapFiles): ImageData["data"] {
  const { width, height } = files.manifest.map4x;
  const { rgba } = mapThumbnailPixels(
    files.map4xBin!,
    width,
    height,
    undefined,
    true,
  );
  return new Uint8ClampedArray(rgba.buffer);
}

/** The thumbnail as webp, at the generator's quality. */
export async function renderScenarioThumbnail(
  files: MapFiles,
): Promise<Uint8Array> {
  const pixels = thumbnailPixels(files);
  const w = Math.max(1, Math.floor(files.manifest.map4x.width / 2));
  const canvas = new OffscreenCanvas(w, pixels.length / 4 / w);
  canvas
    .getContext("2d")!
    .putImageData(new ImageData(pixels, w, canvas.height), 0, 0);
  const blob = await canvas.convertToBlob({
    type: "image/webp",
    quality: 0.45,
  });
  // A browser that can't encode webp (Safari) gives a PNG instead.
  if (blob.type !== "image/webp") {
    throw new Error("this browser can't encode a webp thumbnail");
  }
  return new Uint8Array(await blob.arrayBuffer());
}
