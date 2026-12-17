import {
  CustomGameMap,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import {
  GameStartInfo,
  IntentSchema,
  LobbyScenario,
  Turn,
} from "@openfront/engine-api/Schemas";
import type { ReplayedWinner } from "@openfront/engine/WinnerReplay";
import { PartialGameRecord } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../../src/server/Client";
import { GameServer } from "../../src/server/GameServer";
import {
  cid,
  makeClient,
  makeGame,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// A private lobby's host picks a published map (docs/ScenarioEditor.md,
// "Playing a map"). The server only names the version in the config; every
// client downloads the bundle. Driven through the real lobby, like
// ScenarioLobby.test.ts.

const CREATOR = "11111111-1111-4111-8111-111111111111";
const HOST = cid("host");

const MAP = { id: "MAP00001", version: 2, hash: "cd".repeat(32) };
// What the host sends: the version plus its manifest's nation count.
const PICK = { ...MAP, nationCount: 20 };
const SCENARIO: LobbyScenario = {
  id: "SCEN0001",
  version: 3,
  hash: "ab".repeat(32),
  nations: ["NATION01", "NATION02", "NATION03"],
};

describe("custom-map lobbies", () => {
  let archive: ReturnType<
    typeof vi.fn<(r: PartialGameRecord) => Promise<void>>
  >;
  let replayWinner: ReturnType<
    typeof vi.fn<
      (g: GameStartInfo, t: Turn[]) => Promise<ReplayedWinner | null>
    >
  >;

  beforeEach(() => {
    vi.useFakeTimers();
    archive = vi.fn(async () => {});
    replayWinner = vi.fn(async () => null);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function lobby(opts: { scenarioEditor?: boolean } = {}): {
    game: GameServer;
    host: Client;
  } {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMap: GameMapType.Europe,
        gameMapSize: GameMapSize.Compact,
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 20,
      },
      creatorPersistentID: CREATOR,
      deps: { archive, replayWinner },
    });
    const host = makeClient({
      clientID: HOST,
      persistentID: CREATOR,
      scenarioEditor: opts.scenarioEditor ?? true,
    });
    expect(game.joinClient(host)).toBe("joined");
    return { game, host };
  }

  const asHost = (client: Client) => ({
    clientID: client.clientID,
    isLobbyCreator: client.clientID === HOST,
    isAdmin: false,
    isAdminBot: false,
  });

  const setMap = (
    game: GameServer,
    client: Client,
    customMap: typeof PICK | null,
  ) =>
    game.handleIntent({ type: "set_lobby_map", customMap }, asHost(client))
      .status;

  const update = (game: GameServer, config: object) =>
    game.handleIntent(
      { type: "update_game_config", config },
      asHost(makeClient({ clientID: HOST })),
    ).status;

  const setScenario = (game: GameServer, scenario: LobbyScenario | null) =>
    game.handleIntent(
      { type: "set_lobby_scenario", scenario },
      asHost(makeClient({ clientID: HOST })),
    ).status;

  it("moves the lobby to the map and keeps its size, cap and teams", async () => {
    const { game, host } = lobby();
    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "set_lobby_map", customMap: PICK },
    });

    expect(game.gameConfig.gameMap).toBe(CustomGameMap);
    expect(game.gameConfig.customMap).toEqual(MAP);
    expect(game.gameConfig.gameMapSize).toBe(GameMapSize.Compact);
    expect(game.gameConfig.maxPlayers).toBe(20);
    expect(game.gameConfig.gameMode).toBe(GameMode.Team);
    expect(game.gameConfig.playerTeams).toBe(2);

    // Joiners see which version to fetch.
    vi.advanceTimersByTime(1000);
    const infos = mockWsOf(host)
      .sent()
      .filter((m) => m.type === "lobby_info");
    const info = infos[infos.length - 1];
    expect(info?.type === "lobby_info" && info.lobby.gameConfig).toMatchObject({
      gameMap: CustomGameMap,
      customMap: MAP,
    });
  });

  it("is the host's alone, and needs the scenario editor", () => {
    const { game, host } = lobby({ scenarioEditor: false });
    expect(setMap(game, host, PICK)).toBe(403);
    const player = makeClient({ clientID: cid("p2"), scenarioEditor: true });
    game.joinClient(player);
    expect(setMap(game, player, PICK)).toBe(403);
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
    expect(game.gameConfig.customMap).toBeUndefined();
  });

  it("gives the lobby back its stock map when cleared", () => {
    const { game, host } = lobby();
    expect(setMap(game, host, PICK)).toBe(200);
    // Switching maps keeps what the lobby had before the first.
    expect(setMap(game, host, { ...PICK, version: 3 })).toBe(200);
    expect(game.gameConfig.customMap?.version).toBe(3);

    expect(setMap(game, host, null)).toBe(200);
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
    expect(game.gameConfig.customMap).toBeUndefined();
    expect(game.gameConfig.gameMapSize).toBe(GameMapSize.Compact);
  });

  it("ends when the host picks a stock map, and not on other settings", () => {
    const { game, host } = lobby();
    setMap(game, host, PICK);
    expect(update(game, { bots: 7, gameMapSize: GameMapSize.Normal })).toBe(
      200,
    );
    expect(game.gameConfig.customMap).toEqual(MAP);
    expect(game.gameConfig.gameMap).toBe(CustomGameMap);
    expect(game.gameConfig.bots).toBe(7);

    expect(update(game, { gameMap: GameMapType.World })).toBe(200);
    expect(game.gameConfig.gameMap).toBe(GameMapType.World);
    expect(game.gameConfig.customMap).toBeUndefined();
  });

  it("counts the map's nations when it sizes teams", () => {
    const { game, host } = lobby();
    setMap(game, host, { ...PICK, nationCount: 0 });
    const clan = [1, 2, 3, 4].map((i) =>
      makeClient({ clientID: cid(`clan${i}`), clanTag: "CLAN" }),
    );
    for (const c of clan) game.joinClient(c);
    game.joinClient(makeClient({ clientID: cid("other") }));
    // 6 players and no nations: two teams of 3 can't hold the clan of 4.
    expect(
      clan.filter((c) => c.spectatorReason === "clan_overflow"),
    ).toHaveLength(1);

    // With the map's 20 nations, teams of 13 hold all of them.
    expect(setMap(game, host, PICK)).toBe(200);
    expect(clan.every((c) => !c.spectator)).toBe(true);
  });

  it("can't be set through the config intent", () => {
    const { game } = lobby();
    // customMap isn't among the keys a patch copies.
    expect(update(game, { customMap: MAP })).toBe(200);
    expect(game.gameConfig.customMap).toBeUndefined();
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
    // And a patch names only stock maps.
    expect(
      IntentSchema.safeParse({
        type: "update_game_config",
        config: { gameMap: CustomGameMap },
      }).success,
    ).toBe(false);
  });

  it("replaces a scenario, and a scenario replaces it", () => {
    const { game, host } = lobby();
    update(game, { gameMode: GameMode.FFA });
    expect(setScenario(game, SCENARIO)).toBe(200);
    expect(setMap(game, host, PICK)).toBe(200);
    expect(game.hasScenario()).toBe(false);
    expect(game.gameConfig.customMap).toEqual(MAP);
    // The scenario's cap is gone with it.
    expect(game.gameConfig.maxPlayers).toBe(20);

    expect(setScenario(game, SCENARIO)).toBe(200);
    expect(game.hasScenario()).toBe(true);
    expect(game.gameConfig.customMap).toBeUndefined();
    expect(game.gameConfig.gameMap).toBe(CustomGameMap);

    // Clearing the scenario gives back the stock map, not the custom one.
    expect(setScenario(game, null)).toBe(200);
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
    expect(game.gameConfig.customMap).toBeUndefined();
  });

  it("can be listed, and then not changed", () => {
    const { game, host } = lobby();
    setMap(game, host, PICK);
    game.setListed(true);
    expect(game.isListed()).toBe(true);
    expect(game.gameInfo().gameConfig?.customMap).toEqual(MAP);

    expect(setMap(game, host, null)).toBe(409);
    expect(setMap(game, host, { ...PICK, version: 3 })).toBe(409);
    expect(game.gameConfig.customMap).toEqual(MAP);
  });

  it("can't be set once the game has started", () => {
    const { game, host } = lobby();
    startGame(game);
    expect(setMap(game, host, PICK)).toBe(409);
  });

  it("names the map in the start info and the record, and isn't replayed on the server", async () => {
    const { game, host } = lobby();
    setMap(game, host, PICK);
    const p2 = makeClient({ clientID: cid("p2") });
    game.joinClient(p2);
    startGame(game);

    const start = mockWsOf(p2)
      .sent()
      .find((m) => m.type === "start");
    if (start?.type !== "start") throw new Error("no start frame");
    expect(start.gameStartInfo.config.gameMap).toBe(CustomGameMap);
    expect(start.gameStartInfo.config.customMap).toEqual(MAP);

    // A lone vote: a stock game would be replayed to check it.
    await mockWsOf(host).emit({
      type: "winner",
      winner: ["player", HOST],
      allPlayersStats: {},
    });
    await mockWsOf(p2).trigger("close");
    await vi.waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
    expect(replayWinner).not.toHaveBeenCalled();
    const { info } = archive.mock.calls[0][0];
    expect(info.config.customMap).toEqual(MAP);
    expect(info.statsAgreed).toBe(false);
  });
});
