import {
  CustomGameMap,
  Difficulty,
  Duos,
  GameMapSize,
  GameMode,
  GameType,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { GameMapType } from "@openfront/engine-api/game/Maps.gen";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { describe, expect, it } from "vitest";
import {
  indexAssignedTeams,
  LobbyTeamClient,
  nationCountForConfig,
  resolveTeamIndices,
  toTeamPlayerInfo,
} from "../../src/server/LobbyTeams";

function makeConfig(overrides: Partial<GameConfig> = {}): GameConfig {
  return {
    gameMap: GameMapType.Achiran,
    difficulty: Difficulty.Medium,
    donateGold: true,
    donateTroops: true,
    gameType: GameType.Private,
    gameMode: GameMode.Team,
    gameMapSize: GameMapSize.Normal,
    nations: "disabled",
    bots: 0,
    infiniteGold: false,
    infiniteTroops: false,
    instantBuild: false,
    randomSpawn: false,
    playerTeams: 2,
    ...overrides,
  };
}

function makeClient(
  id: string,
  overrides: Partial<LobbyTeamClient> = {},
): LobbyTeamClient {
  return {
    clientID: id,
    username: `Player-${id}`,
    clanTag: null,
    ...overrides,
  };
}

describe("nationCountForConfig", () => {
  it("returns explicit numeric nation count regardless of map", () => {
    const config = makeConfig({ nations: 12, gameMap: GameMapType.Achiran });
    expect(nationCountForConfig(config, 5)).toBe(12);
  });

  it("returns 0 when nations are disabled", () => {
    const config = makeConfig({ nations: "disabled" });
    expect(nationCountForConfig(config, 10)).toBe(0);
  });

  it("uses manifest defaultNationCount for default nations in private games", () => {
    // Achiran manifest defaultNationCount = 4
    const config = makeConfig({
      nations: "default",
      gameMap: GameMapType.Achiran,
      gameType: GameType.Private,
    });
    expect(nationCountForConfig(config, 3)).toBe(4);
  });

  it("scales compact public maps to 25% of manifest nations", () => {
    // ArchipelagoSea manifest defaultNationCount = 20 -> floor(20 * 0.25) = 5
    const config = makeConfig({
      nations: "default",
      gameMap: GameMapType.ArchipelagoSea,
      gameType: GameType.Public,
      gameMapSize: GameMapSize.Compact,
    });
    expect(nationCountForConfig(config, 10)).toBe(5);
  });

  it("matches human count for public HumansVsNations", () => {
    const config = makeConfig({
      nations: "default",
      gameType: GameType.Public,
      gameMode: GameMode.Team,
      playerTeams: HumansVsNations,
    });
    expect(nationCountForConfig(config, 7)).toBe(7);
  });

  it("falls back to 0 when the map is not in the manifest", () => {
    const config = makeConfig({
      nations: "default",
      gameMap: CustomGameMap,
    });
    expect(nationCountForConfig(config, 4)).toBe(0);
  });
});

describe("toTeamPlayerInfo", () => {
  it("preserves clanTag, friends, and teamIndex when disableClanTags is false", () => {
    const client = makeClient("c1", {
      username: "Alice",
      clanTag: "ALFA",
      teamIndex: 1,
    });
    const info = toTeamPlayerInfo(client, {
      disableClanTags: false,
      friends: ["c2", "c3"],
    });

    expect(info.name).toBe("Alice");
    expect(info.playerType).toBe(PlayerType.Human);
    expect(info.clientID).toBe("c1");
    expect(info.id).toBe("c1");
    expect(info.isLobbyCreator).toBe(false);
    expect(info.clanTag).toBe("ALFA");
    expect(info.displayName).toBe("[ALFA] Alice");
    expect(info.friends).toEqual(["c2", "c3"]);
    expect(info.teamIndex).toBe(1);
  });

  it("strips clanTag to null when disableClanTags is true", () => {
    const client = makeClient("c1", {
      username: "Alice",
      clanTag: "ALFA",
    });
    const info = toTeamPlayerInfo(client, { disableClanTags: true });

    expect(info.clanTag).toBeNull();
    expect(info.displayName).toBe("Alice");
    expect(info.friends).toEqual([]);
    expect(info.teamIndex).toBeNull();
  });
});

describe("indexAssignedTeams", () => {
  const teams = ["Red", "Blue"] as const;

  it("maps seated human players to team indices and skips kicked/null clientIDs", () => {
    const p1 = new PlayerInfo("A", PlayerType.Human, "c1", "c1", false, "TAG");
    const p2 = new PlayerInfo("B", PlayerType.Human, "c2", "c2", false, "TAG");
    const kicked = new PlayerInfo(
      "C",
      PlayerType.Human,
      "c3",
      "c3",
      false,
      "TAG",
    );
    const nation = new PlayerInfo("Bot", PlayerType.Nation, null, "n1");
    const solo = new PlayerInfo("D", PlayerType.Human, "c4", "c4", false, null);

    const assigned = new Map<PlayerInfo, string>([
      [p1, "Red"],
      [p2, "Red"],
      [kicked, "kicked"],
      [nation, "Blue"],
      [solo, "Blue"],
    ]);

    const preview = indexAssignedTeams(assigned, teams);
    expect(preview.get("c1")).toBe(0);
    expect(preview.get("c2")).toBe(0);
    expect(preview.has("c3")).toBe(false);
    expect(preview.get("c4")).toBe(1);
    expect(preview.size).toBe(3);

    const start = indexAssignedTeams(assigned, teams, {
      omitKickedClans: true,
    });
    expect(start.has("c1")).toBe(false);
    expect(start.has("c2")).toBe(false);
    expect(start.has("c3")).toBe(false);
    expect(start.get("c4")).toBe(1);
    expect(start.size).toBe(1);
  });
});

describe("resolveTeamIndices", () => {
  const noFriends = () => undefined;

  it("returns undefined without throwing for non-Team, HumansVsNations, empty, or invalid < 2", () => {
    const clients = [makeClient("c1"), makeClient("c2")];

    expect(
      resolveTeamIndices(
        clients,
        makeConfig({ gameMode: GameMode.FFA }),
        noFriends,
      ),
    ).toBeUndefined();

    expect(
      resolveTeamIndices(
        clients,
        makeConfig({ playerTeams: undefined }),
        noFriends,
      ),
    ).toBeUndefined();

    expect(
      resolveTeamIndices(
        clients,
        makeConfig({ playerTeams: HumansVsNations }),
        noFriends,
      ),
    ).toBeUndefined();

    expect(resolveTeamIndices([], makeConfig(), noFriends)).toBeUndefined();

    expect(
      resolveTeamIndices(clients, makeConfig({ playerTeams: 1 }), noFriends),
    ).toBeUndefined();

    expect(
      resolveTeamIndices(clients, makeConfig({ playerTeams: 0 }), noFriends),
    ).toBeUndefined();
  });

  it("assigns expected team indices for numeric teams and Duos with friends/nations", () => {
    const clients = [
      makeClient("c1"),
      makeClient("c2"),
      makeClient("c3"),
      makeClient("c4"),
    ];
    const friends = new Map<string, string[]>([
      ["c1", ["c3"]],
      ["c3", ["c1"]],
    ]);

    const duos = resolveTeamIndices(
      clients,
      makeConfig({ playerTeams: Duos, nations: "disabled" }),
      (c) => friends.get(c.clientID),
    );
    expect(duos).toBeDefined();
    expect(duos?.get("c1")).toBe(duos?.get("c3"));
    expect(duos?.get("c2")).toBe(duos?.get("c4"));
    expect(duos?.get("c1")).not.toBe(duos?.get("c2"));

    // 2 humans + 4 default Achiran nations = 6 totalPlayers -> Duos creates 3 teams (indices 0..2),
    // so a pin to teamIndex 2 is valid (and Duos fills that partially seated team with c2).
    const withNations = resolveTeamIndices(
      [makeClient("c1", { teamIndex: 2 }), makeClient("c2")],
      makeConfig({
        playerTeams: Duos,
        nations: "default",
        gameMap: GameMapType.Achiran,
      }),
      noFriends,
    );
    expect(withNations?.get("c1")).toBe(2);
    expect(withNations?.get("c2")).toBe(2);

    // Without nations, 2 humans on Duos only has 2 teams (0..1), so teamIndex 2 is ignored.
    const withoutNations = resolveTeamIndices(
      [makeClient("c1", { teamIndex: 2 }), makeClient("c2")],
      makeConfig({
        playerTeams: Duos,
        nations: "disabled",
      }),
      noFriends,
    );
    expect(withoutNations?.get("c1")).toBe(0);
    expect(withoutNations?.get("c2")).toBe(1);
  });

  it("handles kicked clans according to omitKickedClans", () => {
    // 4 players on 2 teams -> maxTeamSize = 2. 3-member clan overflows by 1.
    const clients = [
      makeClient("c1", { clanTag: "BIG" }),
      makeClient("c2", { clanTag: "BIG" }),
      makeClient("c3", { clanTag: "BIG" }),
      makeClient("c4", { clanTag: null }),
    ];
    const config = makeConfig({ playerTeams: 2, nations: "disabled" });

    const preview = resolveTeamIndices(clients, config, noFriends);
    expect(preview?.get("c1")).toBe(0);
    expect(preview?.get("c2")).toBe(0);
    expect(preview?.has("c3")).toBe(false);
    expect(preview?.get("c4")).toBe(1);

    const atStart = resolveTeamIndices(clients, config, noFriends, {
      omitKickedClans: true,
    });
    expect(atStart?.has("c1")).toBe(false);
    expect(atStart?.has("c2")).toBe(false);
    expect(atStart?.has("c3")).toBe(false);
    expect(atStart?.get("c4")).toBe(1);
  });

  it("ignores clan tags when disableClanTags is true", () => {
    const clients = [
      makeClient("c1", { clanTag: "BIG" }),
      makeClient("c2", { clanTag: "BIG" }),
      makeClient("c3", { clanTag: "BIG" }),
      makeClient("c4", { clanTag: null }),
    ];
    const config = makeConfig({
      playerTeams: 2,
      nations: "disabled",
      disableClanTags: true,
    });

    const indices = resolveTeamIndices(clients, config, noFriends, {
      omitKickedClans: true,
    });
    expect(indices?.size).toBe(4);
    expect(indices?.get("c1")).toBe(0);
    expect(indices?.get("c2")).toBe(1);
    expect(indices?.get("c3")).toBe(0);
    expect(indices?.get("c4")).toBe(1);
  });
});
