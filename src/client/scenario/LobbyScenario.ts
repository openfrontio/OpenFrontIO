/**
 * A multiplayer lobby's scenario or custom map (docs/ScenarioEditor.md,
 * "Multiplayer" and "Playing a map"): every client in the lobby downloads the
 * version lobby_info names and checks it against the lobby's hash while it
 * waits, so the start doesn't wait on the download. Only the lobby's current
 * scenario and current map are kept.
 */

import type { SnapshotHeader } from "@openfront/engine-api/game/SnapshotHeader";
import type { GameConfig, ScenarioStart } from "@openfront/engine-api/Schemas";
import type { WireGameStartInfo } from "@openfront/shared/WireSchemas";
import {
  checkSnapshotNations,
  loadMapBundle,
  loadScenarioBundle,
  type MapBundle,
  type ScenarioBundle,
  ScenarioBundleError,
} from "./ScenarioBundle";
import { type ScenarioPlayError, scenarioPlayErrorKey } from "./ScenarioPicker";
import { downloadScenarioBundle } from "./ScenariosApi";

/** A published version and the hash its bundle must have. */
export type LobbyScenarioRef = Pick<ScenarioStart, "id" | "version" | "hash">;

export interface LoadedLobbyScenario {
  bundle: ScenarioBundle;
  /** The snapshot's own config: what the engine plays the game to. */
  gameConfig: GameConfig;
}

export class LobbyScenarioError extends Error {
  constructor(
    readonly problem: ScenarioPlayError,
    message: string,
  ) {
    super(message);
  }
}

interface Slot<T> {
  current: { key: string; load: Promise<T>; failed: boolean } | null;
}

const scenarioSlot: Slot<LoadedLobbyScenario> = { current: null };
const mapSlot: Slot<MapBundle> = { current: null };

function refKey(ref: LobbyScenarioRef): string {
  return `${ref.id}:${ref.version}:${ref.hash}`;
}

/**
 * The lobby's scenario, downloaded and checked: one download per version and
 * hash, however often it is asked for. Asking for another drops the last one.
 * Rejects with a LobbyScenarioError when the download fails, the bundle isn't
 * the one the hash names, this build can't read it, or its snapshot's
 * players aren't its header's nations. A failure stands, so lobby updates
 * don't download it over and over, until asked to `retry`.
 */
export function loadLobbyScenario(
  ref: LobbyScenarioRef,
  retry = false,
): Promise<LoadedLobbyScenario> {
  return load(scenarioSlot, ref, retry, fetchLobbyScenario);
}

/**
 * The lobby's custom map (gameConfig.customMap), downloaded and checked like
 * loadLobbyScenario: one download per version and hash, a failure stands
 * until asked to `retry`. Rejects with a LobbyScenarioError when the download
 * fails, the bundle isn't the one the hash names, or it isn't a map.
 */
export function loadLobbyMap(
  ref: LobbyScenarioRef,
  retry = false,
): Promise<MapBundle> {
  return load(mapSlot, ref, retry, fetchLobbyMap);
}

function load<T>(
  slot: Slot<T>,
  ref: LobbyScenarioRef,
  retry: boolean,
  fetch: (ref: LobbyScenarioRef) => Promise<T>,
): Promise<T> {
  const key = refKey(ref);
  if (slot.current?.key === key && !(retry && slot.current.failed)) {
    return slot.current.load;
  }
  return remember(slot, key, fetch(ref));
}

/**
 * The host's: the bundle the picker already downloaded and checked against
 * the published hash, kept as the lobby's so it isn't downloaded again once
 * lobby_info names it.
 */
export function rememberLobbyScenario(
  ref: LobbyScenarioRef,
  bundle: ScenarioBundle,
): void {
  void remember(
    scenarioSlot,
    refKey(ref),
    withGameConfig(bundle, `scenario ${ref.id} v${ref.version}`),
  );
}

/** The host's map, as rememberLobbyScenario. */
export function rememberLobbyMap(
  ref: LobbyScenarioRef,
  bundle: MapBundle,
): void {
  void remember(mapSlot, refKey(ref), Promise.resolve(bundle));
}

function remember<T>(slot: Slot<T>, key: string, load: Promise<T>): Promise<T> {
  const entry = { key, load, failed: false };
  slot.current = entry;
  entry.load.catch(() => {
    entry.failed = true;
  });
  return entry.load;
}

async function fetchLobbyScenario({
  id,
  version,
  hash,
}: LobbyScenarioRef): Promise<LoadedLobbyScenario> {
  const name = `scenario ${id} v${version}`;
  const gzipped = await downloadScenarioBundle(id, version);
  if (typeof gzipped === "string") {
    throw new LobbyScenarioError(gzipped, `${name}: download failed`);
  }
  let bundle: ScenarioBundle;
  try {
    bundle = await loadScenarioBundle(gzipped, hash);
  } catch (e) {
    throw new LobbyScenarioError(
      e instanceof ScenarioBundleError ? e.problem : "malformed",
      `${name}: ${String(e)}`,
    );
  }
  return withGameConfig(bundle, name);
}

async function fetchLobbyMap({
  id,
  version,
  hash,
}: LobbyScenarioRef): Promise<MapBundle> {
  const name = `map ${id} v${version}`;
  const gzipped = await downloadScenarioBundle(id, version);
  if (typeof gzipped === "string") {
    throw new LobbyScenarioError(gzipped, `${name}: download failed`);
  }
  try {
    return await loadMapBundle(gzipped, hash);
  } catch (e) {
    throw new LobbyScenarioError(
      e instanceof ScenarioBundleError ? e.problem : "malformed",
      `${name}: ${String(e)}`,
    );
  }
}

async function withGameConfig(
  bundle: ScenarioBundle,
  name: string,
): Promise<LoadedLobbyScenario> {
  // Not a static import: the lobby modals use this, and the worker client
  // belongs to the game client's chunk.
  const { readSnapshotHeader, UnreadableSnapshotError } =
    await import("../WorkerClient");
  let header: SnapshotHeader;
  try {
    header = await readSnapshotHeader(bundle.snapshot);
  } catch (e) {
    // Only a snapshot the worker can't decode says a newer build made it.
    if (!(e instanceof UnreadableSnapshotError)) throw e;
    throw new LobbyScenarioError(
      "format",
      `${name}: this build can't read its snapshot: ${String(e)}`,
    );
  }
  try {
    checkSnapshotNations(bundle.header, header);
  } catch (e) {
    if (!(e instanceof ScenarioBundleError)) throw e;
    throw new LobbyScenarioError(e.problem, `${name}: ${e.message}`);
  }
  return { bundle, gameConfig: header.gameConfig };
}

/** The translation key for why the lobby's scenario or map can't be played. */
export function lobbyScenarioErrorKey(error: unknown): string {
  return error instanceof LobbyScenarioError
    ? scenarioPlayErrorKey(error.problem)
    : "scenario_picker.error.start_failed";
}

/**
 * The start info as the engine plays it: the snapshot's config, in the
 * lobby's game type (createGameRunnerFromSnapshot), so the client's rules
 * match the worker's.
 */
export function scenarioStartInfo(
  start: WireGameStartInfo,
  gameConfig: GameConfig,
): WireGameStartInfo {
  return {
    ...start,
    config: { ...gameConfig, gameType: start.config.gameType },
  };
}
