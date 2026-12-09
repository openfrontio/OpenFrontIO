/**
 * Starting a singleplayer game from a scenario bundle (docs/ScenarioEditor.md,
 * "Starting a game from a bundle"). It takes the bundle's bytes, whether
 * they come from the editor's export or a download, and checks them as any
 * untrusted bundle is checked. The engine checks the nation when it
 * restores the snapshot. Also the editor's test play of a map, which starts
 * a game on the map as the Solo modal's Custom maps do.
 */

import {
  CustomGameMap,
  Difficulty,
  GameMapSize,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import {
  generateID,
  generateSingleplayerGameID,
} from "@openfront/shared/SharedUtil";
import type { PlayerCosmetics } from "@openfront/shared/WireSchemas";
import type { JoinLobbyEvent } from "../Main";
import { readSnapshotHeader, UnreadableSnapshotError } from "../WorkerClient";
import {
  checkSnapshotNations,
  loadMapBundle,
  loadScenarioBundle,
  type ScenarioBundle,
  ScenarioBundleError,
  useScenarioMap,
} from "./ScenarioBundle";

/** Who plays the scenario's nation. */
export interface ScenarioPlayer {
  username: string;
  clanTag: string | null;
  cosmetics?: PlayerCosmetics;
}

/**
 * The join-lobby event for playing `nationID` in the bundle. A download
 * passes the hash its listing names, so a bundle that isn't that version is
 * refused. The game's map loader answers for the bundle's map from here on.
 */
export async function scenarioGameStart(
  gzipped: Uint8Array,
  nationID: string,
  player: ScenarioPlayer,
  expectedHash?: string,
): Promise<JoinLobbyEvent> {
  const bundle = await loadScenarioBundle(gzipped, expectedHash);
  const detail = await scenarioBundleGameStart(bundle, nationID, player);
  useScenarioMap(bundle);
  return detail;
}

/**
 * As scenarioGameStart, for a bundle already loaded (and checked against its
 * listing), but it leaves the map loader alone: the caller installs the
 * bundle's map with useScenarioMap once it is sure to start. Throws a ScenarioBundleError if this build can't read the
 * snapshot, as when a newer build exported it, it isn't a singleplayer
 * game, or its players aren't the header's nations.
 */
export async function scenarioBundleGameStart(
  bundle: ScenarioBundle,
  nationID: string,
  player: ScenarioPlayer,
): Promise<JoinLobbyEvent> {
  const { header, snapshot } = bundle;
  const snapshotHeader = await readSnapshotHeader(snapshot).catch(
    (e: unknown) => {
      // Only a snapshot the worker can't decode; a worker that fails to
      // load or times out is no sign the scenario is from a newer build.
      if (!(e instanceof UnreadableSnapshotError)) throw e;
      throw new ScenarioBundleError(
        "format",
        `this build can't read the scenario's snapshot: ${String(e)}`,
      );
    },
  );
  if (snapshotHeader.gameConfig.gameType !== GameType.Singleplayer) {
    throw new ScenarioBundleError(
      "malformed",
      "the scenario's snapshot is not a singleplayer game",
    );
  }
  checkSnapshotNations(header, snapshotHeader);
  const gameID = generateSingleplayerGameID();
  const clientID = generateID();
  return {
    gameID,
    gameStartInfo: {
      gameID,
      lobbyCreatedAt: Date.now(),
      config: snapshotHeader.gameConfig,
      players: [{ clientID, ...player }],
      scenario: {
        ...header.scenario,
        hash: header.hash,
        assignments: [{ clientID, nationID }],
      },
    },
    snapshot,
    source: "singleplayer",
  };
}

/**
 * The join-lobby event for a singleplayer game on the map in a bundle
 * exported as one, with the Solo modal's default settings. `id` is the
 * draft's: the game's customMap names it at version 0, so the game is
 * never archived, as a game on a published map isn't. The game's map
 * loader answers for the bundle's map from here on.
 */
export async function mapGameStart(
  gzipped: Uint8Array,
  id: string,
  player: ScenarioPlayer,
): Promise<JoinLobbyEvent> {
  const bundle = await loadMapBundle(gzipped);
  const gameID = generateSingleplayerGameID();
  const detail: JoinLobbyEvent = {
    gameID,
    gameStartInfo: {
      gameID,
      lobbyCreatedAt: Date.now(),
      config: {
        gameMap: CustomGameMap,
        customMap: { id, version: 0, hash: bundle.header.hash },
        gameMapSize: GameMapSize.Normal,
        gameType: GameType.Singleplayer,
        gameMode: GameMode.FFA,
        playerTeams: 2,
        difficulty: Difficulty.Easy,
        bots: 400,
        infiniteGold: false,
        donateGold: false,
        donateTroops: false,
        infiniteTroops: false,
        instantBuild: false,
        randomSpawn: false,
        disabledUnits: [],
        nations: "default",
      },
      players: [{ clientID: generateID(), ...player }],
    },
    source: "singleplayer",
  };
  useScenarioMap(bundle);
  return detail;
}
