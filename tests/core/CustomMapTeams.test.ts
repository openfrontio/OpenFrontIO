/**
 * A team game on a custom map (OPE-920): the map's files come with the game
 * start, so its nation count isn't in Maps.gen. Teams still form, nations
 * join them, and the game record gets the same teams from the lobby's count.
 */

import {
  CustomGameMap,
  Duos,
  GameMapType,
  GameMode,
  GameType,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { createGameRunner } from "@openfront/engine/GameRunner";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import {
  createPartialGameRecord,
  toWireGameStartInfo,
} from "@openfront/shared/SharedUtil";
import { PlayerRecord } from "@openfront/shared/WireSchemas";
import { config, human, mapLoader } from "../client/replay/util/ArchiveGame";

test("a Duos game on a custom map puts humans and nations on teams, and records them", async () => {
  const start = toWireGameStartInfo({
    gameID: "customTm",
    lobbyCreatedAt: 1_700_000_000_000,
    config: config({
      gameMap: CustomGameMap,
      customMap: { id: "MAPTEST1", version: 1, hash: "ab".repeat(32) },
      gameType: GameType.Private,
      gameMode: GameMode.Team,
      playerTeams: Duos,
      bots: 0,
    }),
    players: [
      human(1, { clanTag: "AAA" }),
      human(2),
      human(3, { clanTag: "AAA" }),
      human(4),
    ],
  });
  // The custom map's files: any map's, as a published map's would be.
  const map = await loadMapFiles(
    mapLoader,
    GameMapType.Onion,
    start.config.gameMapSize,
  );
  const runner = await createGameRunner(start, undefined, map, () => {});
  const game = runner.game;
  // Nations join as they spawn.
  for (let t = 0; t < 20; t++) {
    runner.addTurn({ turnNumber: t, intents: [] });
    expect(runner.executeNextTick()).toBe(true);
  }

  const nations = game.players().filter((p) => p.type() === PlayerType.Nation);
  expect(nations).toHaveLength(map.manifest.nations.length);
  expect(nations.every((n) => n.team() !== null)).toBe(true);
  const played = start.players.map(
    (p) => game.playerByClientID(p.clientID)?.team() ?? undefined,
  );
  expect(played.every((t) => t !== undefined)).toBe(true);
  // Clanmates share a team.
  expect(played[0]).toBe(played[2]);

  const players: PlayerRecord[] = start.players.map((p) => ({
    ...p,
    persistentID: null,
    stats: undefined,
  }));
  const record = createPartialGameRecord(
    start.gameID,
    start.config,
    players,
    [],
    0,
    1000,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    // What the host's lobby reported (GameServer.customMapNations).
    map.manifest.nations.length,
  );
  expect(record.info.players.map((p) => p.team)).toEqual(played);
}, 60_000);
