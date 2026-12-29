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
  makeMockWs,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// A private lobby's host picks a scenario (docs/ScenarioEditor.md,
// "Multiplayer"). The server caps the lobby at the scenario's playable
// nations and hands each player a random one at start; it never reads the
// bundle. Driven through the real lobby: the host's intents arrive on its
// socket, and the start info is read off the start message and the archive.

const CREATOR = "11111111-1111-4111-8111-111111111111";
const HOST = cid("host");

const SCENARIO: LobbyScenario = {
  id: "SCEN0001",
  version: 3,
  hash: "ab".repeat(32),
  nations: ["NATION01", "NATION02", "NATION03"],
};

describe("scenario lobbies", () => {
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

  function lobby(
    opts: { scenarioEditor?: boolean; gameMode?: GameMode } = {},
  ): { game: GameServer; host: Client } {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMap: GameMapType.Europe,
        gameMapSize: GameMapSize.Compact,
        gameMode: opts.gameMode ?? GameMode.FFA,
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

  // What the server answers, as the websocket path would see it.
  const setScenario = (
    game: GameServer,
    client: Client,
    scenario: LobbyScenario | null,
  ) =>
    game.handleIntent(
      { type: "set_lobby_scenario", scenario },
      {
        clientID: client.clientID,
        isLobbyCreator: client.clientID === HOST,
        isAdmin: false,
        isAdminBot: false,
      },
    ).status;

  const join = (game: GameServer, tag: string, spectator = false) => {
    const client = makeClient({ clientID: cid(tag), spectator });
    return { client, result: game.joinClient(client) };
  };

  it("caps the lobby at the scenario's nations and moves it to the bundle's map", async () => {
    const { game, host } = lobby();
    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "set_lobby_scenario", scenario: SCENARIO },
    });

    expect(game.gameConfig.gameMap).toBe(CustomGameMap);
    expect(game.gameConfig.gameMapSize).toBe(GameMapSize.Normal);
    expect(game.gameConfig.maxPlayers).toBe(3);
    expect(join(game, "p2").result).toBe("joined");
    expect(join(game, "p3").result).toBe("joined");
    expect(join(game, "p4").result).toBe("rejected");
    // Spectators take no nation, so they take no seat.
    expect(join(game, "cast", true).result).toBe("joined");

    // Joiners see which version to fetch.
    vi.advanceTimersByTime(1000);
    const infos = mockWsOf(host)
      .sent()
      .filter((m) => m.type === "lobby_info");
    const info = infos[infos.length - 1];
    expect(info?.type === "lobby_info" && info.lobby.scenario).toEqual({
      id: SCENARIO.id,
      version: SCENARIO.version,
      hash: SCENARIO.hash,
    });
    expect(info?.type === "lobby_info" && info.lobby.gameConfig?.gameMap).toBe(
      CustomGameMap,
    );
  });

  it("is the host's alone, and needs the scenario editor", () => {
    const { game, host } = lobby({ scenarioEditor: false });
    expect(setScenario(game, host, SCENARIO)).toBe(403);
    const { client: player } = join(game, "p2");
    expect(setScenario(game, player, SCENARIO)).toBe(403);
    expect(game.hasScenario()).toBe(false);
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
  });

  it("refuses a scenario with fewer nations than players", () => {
    const { game, host } = lobby();
    join(game, "p2");
    join(game, "p3");
    expect(
      setScenario(game, host, {
        ...SCENARIO,
        nations: ["NATION01", "NATION02"],
      }),
    ).toBe(409);
    expect(setScenario(game, host, SCENARIO)).toBe(200);
  });

  it("refuses a team lobby", () => {
    const { game, host } = lobby({ gameMode: GameMode.Team });
    expect(setScenario(game, host, SCENARIO)).toBe(409);
    expect(game.hasScenario()).toBe(false);
  });

  it("keeps the scenario's map, mode and cap through the host's config updates", () => {
    const { game, host } = lobby();
    setScenario(game, host, SCENARIO);
    const update = (config: object) =>
      game.handleIntent(
        { type: "update_game_config", config },
        {
          clientID: HOST,
          isLobbyCreator: true,
          isAdmin: false,
          isAdminBot: false,
        },
      ).status;

    // The host's client sends its whole config on every change.
    expect(
      update({
        gameMap: GameMapType.World,
        gameMapSize: GameMapSize.Compact,
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 50,
        bots: 7,
      }),
    ).toBe(200);
    expect(game.gameConfig.gameMap).toBe(CustomGameMap);
    expect(game.gameConfig.gameMapSize).toBe(GameMapSize.Normal);
    expect(game.gameConfig.gameMode).toBe(GameMode.FFA);
    expect(game.gameConfig.maxPlayers).toBe(3);
    expect(game.gameConfig.bots).toBe(7);

    // The lobby seats exactly the scenario's nations.
    update({ maxPlayers: 2 });
    expect(game.gameConfig.maxPlayers).toBe(3);
    update({ maxPlayers: null });
    expect(game.gameConfig.maxPlayers).toBe(3);
  });

  it("gives the lobby back its map and cap when cleared", () => {
    const { game, host } = lobby();
    setScenario(game, host, SCENARIO);
    // Switching scenarios keeps what the lobby had before the first.
    setScenario(game, host, { ...SCENARIO, nations: ["NATION01"] });
    expect(game.gameConfig.maxPlayers).toBe(1);

    expect(setScenario(game, host, null)).toBe(200);
    expect(game.hasScenario()).toBe(false);
    expect(game.gameConfig.gameMap).toBe(GameMapType.Europe);
    expect(game.gameConfig.gameMapSize).toBe(GameMapSize.Compact);
    expect(game.gameConfig.maxPlayers).toBe(20);
    expect(game.gameInfo().scenario).toBeUndefined();
  });

  it("can't be set once the game has started", () => {
    const { game, host } = lobby();
    startGame(game);
    expect(setScenario(game, host, SCENARIO)).toBe(409);
  });

  it("can be listed and queued for the Special slot, keeping its scenario", () => {
    const { game, host } = lobby();
    setScenario(game, host, SCENARIO);
    game.setListed(true);
    game.queueForPublic();

    expect(game.isQueued()).toBe(true);
    expect(game.gameConfig.maxPlayers).toBe(3);
    expect(game.gameInfo().scenario).toEqual({
      id: SCENARIO.id,
      version: SCENARIO.version,
      hash: SCENARIO.hash,
    });
  });

  it("gives every player a distinct nation at start, and spectators none", async () => {
    const { game, host } = lobby();
    setScenario(game, host, SCENARIO);
    const { client: p2 } = join(game, "p2");
    const { client: cast } = join(game, "cast", true);
    startGame(game);

    const prestart = mockWsOf(host)
      .sent()
      .find((m) => m.type === "prestart");
    expect(prestart?.type === "prestart" && prestart.gameMap).toBe(
      CustomGameMap,
    );
    const start = mockWsOf(p2)
      .sent()
      .find((m) => m.type === "start");
    if (start?.type !== "start") throw new Error("no start frame");
    const { scenario, players } = start.gameStartInfo;
    expect(players.map((p) => p.clientID)).toEqual([HOST, p2.clientID]);
    expect(scenario).toMatchObject({
      id: SCENARIO.id,
      version: SCENARIO.version,
      hash: SCENARIO.hash,
    });
    expect(scenario!.assignments.map((a) => a.clientID)).toEqual([
      HOST,
      p2.clientID,
    ]);
    const nations = scenario!.assignments.map((a) => a.nationID);
    expect(new Set(nations).size).toBe(2);
    for (const n of nations) expect(SCENARIO.nations).toContain(n);

    // The record says which version and who took what. The server can't
    // replay the game without the bundle, so a lone vote stands unconfirmed.
    await mockWsOf(host).emit({
      type: "winner",
      winner: ["player", HOST],
      allPlayersStats: {},
    });
    await mockWsOf(p2).trigger("close");
    await mockWsOf(cast).trigger("close");
    await vi.waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
    expect(replayWinner).not.toHaveBeenCalled();
    const { info } = archive.mock.calls[0][0];
    expect(info.scenario).toEqual(scenario);
    expect(info.config.gameMap).toBe(CustomGameMap);
    expect(info.statsAgreed).toBe(false);
  });

  it("keeps a dropped player's seat during prestart so a new joiner cannot overfill nations", async () => {
    const { game, host } = lobby();
    setScenario(game, host, { ...SCENARIO, nations: ["NATION01", "NATION02"] });
    const { client: p2 } = join(game, "p2");
    game.prestart();
    // p2 drops during prestart: their seat stays reserved, so p3 is rejected
    // at maxPlayers and p2 reclaims their seat without overfilling nations.
    await mockWsOf(p2).trigger("close");
    const { result } = join(game, "p3");
    expect(result).toBe("rejected");
    expect(game.rejoinClient(makeMockWs() as any, p2.persistentID)).toBe(true);
    expect(game.numPlayers()).toBe(2);

    game.start();
    const start = mockWsOf(host)
      .sent()
      .find((m) => m.type === "start");
    if (start?.type !== "start") throw new Error("no start frame");
    const { players, scenario } = start.gameStartInfo;
    expect(players).toHaveLength(2);
    expect(players.map((p) => p.clientID)).toEqual([HOST, p2.clientID]);
    expect(scenario!.assignments.map((a) => a.clientID)).toEqual(
      players.map((p) => p.clientID),
    );
  });

  it("seats the host and watches the rest when start() sees more players than nations", () => {
    const { game, host } = lobby();
    setScenario(game, host, { ...SCENARIO, nations: ["NATION01", "NATION02"] });
    const { client: p2 } = join(game, "p2");
    // Bypass maxPlayers as a defensive guard test for convertScenarioOverflowToSpectators().
    game.gameConfig.maxPlayers = 3;
    const { client: p3, result } = join(game, "p3");
    expect(result).toBe("joined");
    expect(game.numPlayers()).toBe(3);

    game.start();
    const start = mockWsOf(host)
      .sent()
      .find((m) => m.type === "start");
    if (start?.type !== "start") throw new Error("no start frame");
    const { players, scenario } = start.gameStartInfo;
    expect(players).toHaveLength(2);
    expect(players.map((p) => p.clientID)).toContain(HOST);
    expect(p3.spectator).toBe(true);
    expect(p2.spectator).toBe(false);
    expect(scenario!.assignments.map((a) => a.clientID)).toEqual(
      players.map((p) => p.clientID),
    );
  });

  it("deals the nations at random", () => {
    const seen = new Set<string>();
    for (let run = 0; run < 30 && seen.size < 2; run++) {
      const { game, host } = lobby();
      setScenario(game, host, {
        ...SCENARIO,
        nations: ["NATION01", "NATION02"],
      });
      startGame(game);
      const start = mockWsOf(host)
        .sent()
        .find((m) => m.type === "start");
      if (start?.type !== "start") throw new Error("no start frame");
      seen.add(start.gameStartInfo.scenario!.assignments[0].nationID);
    }
    expect(seen.size).toBe(2);
  });

  it("deals a team scenario's seats evenly across its teams, and starts a team game", async () => {
    // Red has three nations and Blue one: two players are one on each.
    const TEAMS: LobbyScenario = {
      ...SCENARIO,
      nations: ["NATION01", "NATION02", "NATION03", "NATION04"],
      playerTeams: 2,
      teams: ["Red", "Red", "Red", "Blue"],
    };
    for (let run = 0; run < 10; run++) {
      const { game, host } = lobby();
      expect(setScenario(game, host, TEAMS)).toBe(200);
      // The lobby's own settings stay a free-for-all's.
      expect(game.gameConfig.gameMode).toBe(GameMode.FFA);
      join(game, "p2");
      startGame(game);
      const start = mockWsOf(host)
        .sent()
        .find((m) => m.type === "start");
      if (start?.type !== "start") throw new Error("no start frame");
      const { config, scenario } = start.gameStartInfo;
      expect(config.gameMode).toBe(GameMode.Team);
      expect(config.playerTeams).toBe(2);
      expect(scenario!.assignments.map((a) => a.nationID)).toContain(
        "NATION04",
      );
    }
  });

  it.each([
    ["no nations", { ...SCENARIO, nations: [] }],
    ["a nation twice", { ...SCENARIO, nations: ["NATION01", "NATION01"] }],
    [
      "more than 400 nations",
      {
        ...SCENARIO,
        nations: Array.from(
          { length: 401 },
          (_, i) => `N${String(i).padStart(7, "0")}`,
        ),
      },
    ],
    ["a bad hash", { ...SCENARIO, hash: "nothex" }],
    ["teams without a count", { ...SCENARIO, teams: ["Red", "Red", "Blue"] }],
    ["a count without teams", { ...SCENARIO, playerTeams: 2 }],
    [
      "a nation per team short",
      { ...SCENARIO, playerTeams: 2, teams: ["Red", "Blue"] },
    ],
    [
      "a team the count lacks",
      { ...SCENARIO, playerTeams: 2, teams: ["Red", "Blue", "Yellow"] },
    ],
    [
      "more than seven teams",
      { ...SCENARIO, playerTeams: 8, teams: ["Red", "Blue", "Red"] },
    ],
  ])("the intent schema refuses %s", (_, scenario) => {
    expect(
      IntentSchema.safeParse({ type: "set_lobby_scenario", scenario }).success,
    ).toBe(false);
  });
});
