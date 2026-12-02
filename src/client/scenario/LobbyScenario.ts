/**
 * A multiplayer lobby's scenario (docs/ScenarioEditor.md, "Multiplayer"):
 * every client in the lobby downloads the version lobby_info names and checks
 * it against the lobby's hash while it waits, so the start doesn't wait on
 * the download. Only the lobby's current scenario is kept.
 */

import type { SnapshotHeader } from "@openfront/engine-api/game/SnapshotHeader";
import type { GameConfig, ScenarioStart } from "@openfront/engine-api/Schemas";
import type { WireGameStartInfo } from "@openfront/shared/WireSchemas";
import {
  checkSnapshotNations,
  loadScenarioBundle,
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

let current: {
  key: string;
  load: Promise<LoadedLobbyScenario>;
  failed: boolean;
} | null = null;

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
  const key = `${ref.id}:${ref.version}:${ref.hash}`;
  if (current?.key === key && !(retry && current.failed)) {
    return current.load;
  }
  return remember(key, fetchLobbyScenario(ref));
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
    `${ref.id}:${ref.version}:${ref.hash}`,
    withGameConfig(bundle, `scenario ${ref.id} v${ref.version}`),
  );
}

function remember(
  key: string,
  load: Promise<LoadedLobbyScenario>,
): Promise<LoadedLobbyScenario> {
  const entry = { key, load, failed: false };
  current = entry;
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
    checkSnapshotNations(bundle.header, header.players);
  } catch (e) {
    if (!(e instanceof ScenarioBundleError)) throw e;
    throw new LobbyScenarioError(e.problem, `${name}: ${e.message}`);
  }
  return { bundle, gameConfig: header.gameConfig };
}

/** The translation key for why the lobby's scenario can't be played. */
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
