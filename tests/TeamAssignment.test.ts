import {
  ColoredTeams,
  Duos,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Quads,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  adjustForTeams,
  assignTeams,
  humanTeams,
  isValidTeamPin,
  namedTeamSize,
  packPinsAndClans,
  resolveTeamBounds,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";

const teams = [ColoredTeams.Red, ColoredTeams.Blue];

describe("assignTeams", () => {
  const createPlayer = (id: string, clan?: string): PlayerInfo => {
    return new PlayerInfo(
      `Player ${id}`,
      PlayerType.Human,
      null, // clientID (null for testing)
      id,
      false,
      clan,
    );
  };

  // Friend grouping is keyed on clientID. By default we pass clientID = id
  // for brevity, but tests can override clientID to verify the lookup uses
  // clientID rather than PlayerInfo.id.
  const createPlayerWithFriends = (
    id: string,
    friends: string[],
    clan?: string,
    clientID: string = id,
  ): PlayerInfo => {
    return new PlayerInfo(
      `Player ${id}`,
      PlayerType.Human,
      clientID,
      id, // PlayerInfo.id
      false,
      clan,
      friends,
    );
  };

  it("should assign players to teams when no clans are present", () => {
    const players = [
      createPlayer("1"),
      createPlayer("2"),
      createPlayer("3"),
      createPlayer("4"),
    ];

    const result = assignTeams(players, teams, false);

    // Check that players are assigned alternately
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[2])).toEqual(ColoredTeams.Red);
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
  });

  it("should keep clan members together on the same team", () => {
    const players = [
      createPlayer("1", "CLANA"),
      createPlayer("2", "CLANA"),
      createPlayer("3", "CLANB"),
      createPlayer("4", "CLANB"),
    ];

    const result = assignTeams(players, teams, false);

    // Check that clan members are on the same team
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
  });

  it("should handle mixed clan and non-clan players", () => {
    const players = [
      createPlayer("1", "CLANA"),
      createPlayer("2", "CLANA"),
      createPlayer("3"),
      createPlayer("4"),
    ];

    const result = assignTeams(players, teams, false);

    // Check that clan members are together and non-clan players balance teams
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
  });

  it("should kick players when teams are full", () => {
    const players = [
      createPlayer("1", "CLANA"),
      createPlayer("2", "CLANA"),
      createPlayer("3", "CLANA"),
      createPlayer("4", "CLANA"),
      createPlayer("5", "CLANB"),
      createPlayer("6", "CLANB"),
    ];

    const result = assignTeams(players, teams, false);

    // Check that players are kicked when teams are full
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Red);

    expect(result.get(players[3])).toEqual("kicked");

    expect(result.get(players[4])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[5])).toEqual(ColoredTeams.Blue);
  });

  it("should handle empty player list", () => {
    const result = assignTeams([], teams, false);
    expect(result.size).toBe(0);
  });

  it("should handle single player", () => {
    const players = [createPlayer("1")];
    const result = assignTeams(players, teams, false);
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
  });

  it("should handle multiple clans with different sizes", () => {
    const players = [
      createPlayer("1", "CLANA"),
      createPlayer("2", "CLANA"),
      createPlayer("3", "CLANA"),
      createPlayer("4", "CLANB"),
      createPlayer("5", "CLANB"),
      createPlayer("6", "CLANC"),
    ];

    const result = assignTeams(players, teams, false);

    // Check that larger clans are assigned first
    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Red);
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[4])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[5])).toEqual(ColoredTeams.Blue);
  });

  it("should distribute players among a larger number of teams", () => {
    const players = [
      createPlayer("1", "CLANA"),
      createPlayer("2", "CLANA"),
      createPlayer("3", "CLANA"),
      createPlayer("4", "CLANB"),
      createPlayer("5", "CLANB"),
      createPlayer("6", "CLANC"),
      createPlayer("7"),
      createPlayer("8"),
      createPlayer("9"),
      createPlayer("10"),
      createPlayer("11"),
      createPlayer("12"),
      createPlayer("13"),
      createPlayer("14"),
    ];

    const result = assignTeams(
      players,
      [
        ColoredTeams.Red,
        ColoredTeams.Blue,
        ColoredTeams.Yellow,
        ColoredTeams.Green,
        ColoredTeams.Purple,
        ColoredTeams.Orange,
        ColoredTeams.Teal,
      ],
      false,
    );

    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual("kicked");
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[4])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[5])).toEqual(ColoredTeams.Yellow);
    expect(result.get(players[6])).toEqual(ColoredTeams.Green);
    expect(result.get(players[7])).toEqual(ColoredTeams.Purple);
    expect(result.get(players[8])).toEqual(ColoredTeams.Orange);
    expect(result.get(players[9])).toEqual(ColoredTeams.Teal);
    expect(result.get(players[10])).toEqual(ColoredTeams.Yellow);
    expect(result.get(players[11])).toEqual(ColoredTeams.Green);
    expect(result.get(players[12])).toEqual(ColoredTeams.Purple);
    expect(result.get(players[13])).toEqual(ColoredTeams.Orange);
  });

  it("should keep two friends on the same team", () => {
    const players = [
      createPlayerWithFriends("1", ["2"]),
      createPlayerWithFriends("2", ["1"]),
      createPlayerWithFriends("3", []),
      createPlayerWithFriends("4", []),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(result.get(players[1]));
    expect(result.get(players[2])).not.toEqual(result.get(players[0]));
    expect(result.get(players[3])).not.toEqual(result.get(players[0]));
  });

  it("should group a chain of friends transitively", () => {
    // 6 players, 2 teams → maxTeamSize = 3 (enough room for a 3-friend chain)
    const players = [
      createPlayerWithFriends("1", ["2"]),
      createPlayerWithFriends("2", ["3"]),
      createPlayerWithFriends("3", []),
      createPlayerWithFriends("4", []),
      createPlayerWithFriends("5", []),
      createPlayerWithFriends("6", []),
    ];

    const result = assignTeams(players, teams, false);

    const teamOf1 = result.get(players[0]);
    expect(result.get(players[1])).toEqual(teamOf1);
    expect(result.get(players[2])).toEqual(teamOf1);
  });

  it("should treat one-directional friendship as a group", () => {
    const players = [
      createPlayerWithFriends("1", ["2"]),
      createPlayerWithFriends("2", []), // doesn't list 1 back
      createPlayerWithFriends("3", []),
      createPlayerWithFriends("4", []),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(result.get(players[1]));
  });

  it("should merge friend and clan groups when they overlap", () => {
    // 1 and 2 share clan CLANA, 2 is friends with 3 (no clan)
    // → all three end up on the same team. 6 players, maxTeamSize = 3.
    const players = [
      createPlayerWithFriends("1", [], "CLANA"),
      createPlayerWithFriends("2", ["3"], "CLANA"),
      createPlayerWithFriends("3", [], undefined),
      createPlayerWithFriends("4", [], undefined),
      createPlayerWithFriends("5", [], undefined),
      createPlayerWithFriends("6", [], undefined),
    ];

    const result = assignTeams(players, teams, false);

    const teamOf1 = result.get(players[0]);
    expect(result.get(players[1])).toEqual(teamOf1);
    expect(result.get(players[2])).toEqual(teamOf1);
  });

  it("should spill friend-group overflow to other teams (no kicks)", () => {
    // 4-player friend group + 2 strangers, maxTeamSize = ceil(6/2) = 3.
    // Friend overflow spills to the other team rather than getting kicked.
    const players = [
      createPlayerWithFriends("1", ["2", "3", "4"]),
      createPlayerWithFriends("2", []),
      createPlayerWithFriends("3", []),
      createPlayerWithFriends("4", []),
      createPlayerWithFriends("5", []),
      createPlayerWithFriends("6", []),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Red);
    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[4])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[5])).toEqual(ColoredTeams.Blue);
  });

  it("should key friend grouping on clientID, not PlayerInfo.id", () => {
    // clientID and PlayerInfo.id are distinct. The friends list references
    // clientIDs ("client-2", "client-1"). If grouping ever regressed to
    // keying on PlayerInfo.id ("player-1"/"player-2"), no edges would form
    // and these two would land on opposite teams.
    const players = [
      createPlayerWithFriends("player-1", ["client-2"], undefined, "client-1"),
      createPlayerWithFriends("player-2", ["client-1"], undefined, "client-2"),
      createPlayerWithFriends("player-3", [], undefined, "client-3"),
      createPlayerWithFriends("player-4", [], undefined, "client-4"),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(result.get(players[1]));
    expect(result.get(players[2])).not.toEqual(result.get(players[0]));
    expect(result.get(players[3])).not.toEqual(result.get(players[0]));
  });

  // Public Duos/Trios/Quads pack the fullest open team first. Placing one
  // friend at a time let the first friend take the last seat beside a
  // stranger, so the second friend found that team full and was split off.
  const duoTeams = [ColoredTeams.Red, ColoredTeams.Blue, ColoredTeams.Yellow];

  it("should keep duo friends together when a stranger joined first", () => {
    const players = [
      createPlayerWithFriends("s1", []),
      createPlayerWithFriends("a", ["b"]),
      createPlayerWithFriends("b", ["a"]),
      createPlayerWithFriends("s2", []),
      createPlayerWithFriends("s3", []),
      createPlayerWithFriends("s4", []),
    ];

    const result = assignTeams(players, duoTeams, true);

    expect(result.get(players[1])).toEqual(result.get(players[2]));
    expect(result.get(players[0])).not.toEqual(result.get(players[1]));
  });

  it("should keep duo friends together when they joined far apart", () => {
    const players = [
      createPlayerWithFriends("a", ["b"]),
      createPlayerWithFriends("s1", []),
      createPlayerWithFriends("s2", []),
      createPlayerWithFriends("b", ["a"]),
      createPlayerWithFriends("s3", []),
      createPlayerWithFriends("s4", []),
    ];

    const result = assignTeams(players, duoTeams, true);

    expect(result.get(players[0])).toEqual(result.get(players[3]));
  });

  it("should seat a friend group on a team with room for all of them", () => {
    // A lone clan member already holds Red, so the trio of friends must
    // start on an empty team rather than the fullest one.
    const players = [
      createPlayerWithFriends("c1", [], "CLANA"),
      createPlayerWithFriends("a", ["b", "c"]),
      createPlayerWithFriends("b", []),
      createPlayerWithFriends("c", []),
      createPlayerWithFriends("s1", []),
      createPlayerWithFriends("s2", []),
    ];

    const result = assignTeams(players, teams, true, 3);

    expect(result.get(players[1])).toEqual(result.get(players[2]));
    expect(result.get(players[1])).toEqual(result.get(players[3]));
    expect(result.get(players[0])).not.toEqual(result.get(players[1]));
  });

  it("should seat a clan member's friend before an unrelated friend group", () => {
    // Clan member c already holds Red. If the a/b pair were seated first it
    // would take Red (the fuller team) and leave no seat for c's friend f,
    // though everyone fits: Red c, f, s1 / Blue a, b, s2.
    const players = [
      createPlayerWithFriends("c", [], "CLANA"),
      createPlayerWithFriends("f", ["c"]),
      createPlayerWithFriends("a", ["b"]),
      createPlayerWithFriends("b", ["a"]),
      createPlayerWithFriends("s1", []),
      createPlayerWithFriends("s2", []),
    ];

    const result = assignTeams(players, teams, true, 3);

    expect(result.get(players[1])).toEqual(result.get(players[0]));
    expect(result.get(players[3])).toEqual(result.get(players[2]));
  });

  // Matchmade games: the server pins each player to a team slot via
  // PlayerInfo.teamIndex and the matcher's split must be honored verbatim.
  const createPinnedPlayer = (
    id: string,
    teamIndex: number | null,
    clan?: string,
    friends: string[] = [],
  ): PlayerInfo => {
    return new PlayerInfo(
      `Player ${id}`,
      PlayerType.Human,
      id, // clientID
      id,
      false,
      clan,
      friends,
      teamIndex,
    );
  };

  it("should honor pinned teamIndex exactly (matchmade 2v2)", () => {
    const players = [
      createPinnedPlayer("1", 0),
      createPinnedPlayer("2", 1),
      createPinnedPlayer("3", 1),
      createPinnedPlayer("4", 0),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[2])).toEqual(ColoredTeams.Blue);
    expect(result.get(players[3])).toEqual(ColoredTeams.Red);
  });

  it("should let pins override clan grouping", () => {
    // Two clanmates matched onto opposite teams stay split: the matcher's
    // balancing is authoritative over the clan all-on-one-team rule.
    const players = [
      createPinnedPlayer("1", 0, "CLANA"),
      createPinnedPlayer("2", 1, "CLANA"),
      createPinnedPlayer("3", 1),
      createPinnedPlayer("4", 0),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Blue);
  });

  it("should balance unpinned players around pinned ones", () => {
    // Red already holds two pinned players (at capacity for 4 players /
    // 2 teams), so the unpinned player must land on Blue.
    const players = [
      createPinnedPlayer("1", 0),
      createPinnedPlayer("2", 0),
      createPinnedPlayer("3", 1),
      createPinnedPlayer("4", null),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[3])).toEqual(ColoredTeams.Blue);
  });

  it("should treat an out-of-range teamIndex as unpinned", () => {
    const players = [
      createPinnedPlayer("1", 7),
      createPinnedPlayer("2", null),
      createPinnedPlayer("3", null),
      createPinnedPlayer("4", null),
    ];

    const result = assignTeams(players, teams, false);

    for (const p of players) {
      expect([ColoredTeams.Red, ColoredTeams.Blue]).toContain(result.get(p));
    }
  });

  it("should pull an unpinned friend toward a pinned player's team", () => {
    const players = [
      createPinnedPlayer("1", 0),
      createPinnedPlayer("2", null, undefined, ["1"]),
      createPinnedPlayer("3", null),
      createPinnedPlayer("4", null),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
  });

  it("should honor pins even past maxTeamSize (trust the matcher)", () => {
    const players = [
      createPinnedPlayer("1", 0),
      createPinnedPlayer("2", 0),
      createPinnedPlayer("3", 0),
    ];

    const result = assignTeams(players, teams, false);

    expect(result.get(players[0])).toEqual(ColoredTeams.Red);
    expect(result.get(players[1])).toEqual(ColoredTeams.Red);
    expect(result.get(players[2])).toEqual(ColoredTeams.Red);
  });

  // In duos/trios/quads mode humans pack onto a team and nations fill the rest.
  const createNation = (id: string): PlayerInfo => {
    return new PlayerInfo(`Nation ${id}`, PlayerType.Nation, null, id, false);
  };

  for (const mode of [
    { name: "duos", size: 2 },
    { name: "trios", size: 3 },
    { name: "quads", size: 4 },
  ]) {
    it(`should fill one team with humans before putting nations on the other (${mode.name})`, () => {
      const humans = Array.from({ length: mode.size }, (_, i) =>
        createPlayer(`${i + 1}`),
      );
      const nations = Array.from({ length: mode.size }, (_, i) =>
        createNation(`${i + 1}`),
      );
      const players = [...humans, ...nations];

      const result = assignTeams(players, teams, true, mode.size);

      for (const h of humans) {
        expect(result.get(h)).toEqual(ColoredTeams.Red);
      }
      for (const n of nations) {
        expect(result.get(n)).toEqual(ColoredTeams.Blue);
      }
    });
  }

  it("should fill team gaps with humans before placing nations (trios)", () => {
    // 4 humans + 2 nations, 2 teams, maxTeamSize 3.
    // Red packs to 3 humans, Blue holds 1 human + 2 nations.
    const humans = Array.from({ length: 4 }, (_, i) =>
      createPlayer(`${i + 1}`),
    );
    const nations = Array.from({ length: 2 }, (_, i) =>
      createNation(`${i + 1}`),
    );
    const players = [...humans, ...nations];

    const result = assignTeams(players, teams, true, 3);

    const redHumans = humans.filter((h) => result.get(h) === ColoredTeams.Red);
    const blueHumans = humans.filter(
      (h) => result.get(h) === ColoredTeams.Blue,
    );
    expect(redHumans.length).toBe(3);
    expect(blueHumans.length).toBe(1);
    for (const n of nations) {
      expect(result.get(n)).toEqual(ColoredTeams.Blue);
    }
  });
});

describe("resolveTeamsList", () => {
  it("derives the team count from attendance for named modes", () => {
    expect(resolveTeamsList(Duos, 10)).toHaveLength(5);
    expect(resolveTeamsList(Trios, 9)).toHaveLength(3);
    expect(resolveTeamsList(Quads, 12)).toHaveLength(3);
  });

  // Public lobbies start on their countdown regardless of attendance, so
  // named modes must never resolve below 2 teams: with 0-2 players a Duos
  // game used to throw "Too few teams" and no client could construct the
  // game at all.
  for (const { config, size } of [
    { config: Duos, size: 2 },
    { config: Trios, size: 3 },
    { config: Quads, size: 4 },
  ]) {
    it(`clamps ${config} to 2 teams when attendance can't fill two`, () => {
      for (const totalPlayers of [0, 1, size]) {
        expect(resolveTeamsList(config, totalPlayers)).toEqual([
          ColoredTeams.Red,
          ColoredTeams.Blue,
        ]);
      }
    });
  }

  it("always resolves HumansVsNations to its two fixed teams", () => {
    expect(resolveTeamsList(HumansVsNations, 0)).toEqual([
      ColoredTeams.Humans,
      ColoredTeams.Nations,
    ]);
  });

  it("keeps numeric configs verbatim, independent of attendance", () => {
    expect(resolveTeamsList(7, 3)).toHaveLength(7);
  });

  it("still rejects a numeric config below 2 (misconfiguration)", () => {
    // A Team game with playerTeams unset resolves to 0 via
    // Config.playerTeams(); that must stay a loud error.
    expect(() => resolveTeamsList(0, 50)).toThrow("Too few teams: 0");
    expect(() => resolveTeamsList(1, 50)).toThrow("Too few teams: 1");
  });
});

describe("humanTeams", () => {
  const human = (i: number, clan: string | null = null) =>
    new PlayerInfo(`p${i}`, PlayerType.Human, `c${i}`, `id${i}`, false, clan);

  it("matches assignTeams over humans and nations together", () => {
    const humans = [
      human(0, "AAA"),
      human(1),
      human(2, "AAA"),
      human(3),
      human(4),
    ];
    const nations = [0, 1, 2].map(
      (i) => new PlayerInfo(`n${i}`, PlayerType.Nation, null, `n${i}`),
    );
    const teams = resolveTeamsList(3, humans.length + nations.length);
    const all = assignTeams([...humans, ...nations], teams, false);
    expect(humanTeams(humans, 3, nations.length)).toEqual(
      humans.map((h) => all.get(h)),
    );
  });

  it("leaves kicked clan overflow players without a team", () => {
    const humans = [0, 1, 2, 3].map((i) => human(i, "AAA"));
    // 4 players, 2 teams of 2: half the clan doesn't fit.
    expect(humanTeams(humans, 2, 0)).toEqual([
      ColoredTeams.Red,
      ColoredTeams.Red,
      undefined,
      undefined,
    ]);
  });

  it("puts every human on Humans in Humans vs Nations", () => {
    expect(humanTeams([human(0), human(1, "AAA")], HumansVsNations, 9)).toEqual(
      [ColoredTeams.Humans, ColoredTeams.Humans],
    );
  });

  it("throws, as the game does, for a team config below 2 teams", () => {
    expect(() => humanTeams([human(0)], 0, 0)).toThrow("Too few teams: 0");
  });
});

describe("adjustForTeams", () => {
  it("does not change configured cap for numeric team counts", () => {
    expect(adjustForTeams(5, 3)).toBe(5);
    expect(adjustForTeams(10, 4)).toBe(10);
  });

  it("does not change cap for undefined or HumansVsNations or count <= 0", () => {
    expect(adjustForTeams(5, undefined)).toBe(5);
    expect(adjustForTeams(5, HumansVsNations)).toBe(5);
    expect(adjustForTeams(0, Trios)).toBe(0);
    expect(adjustForTeams(-1, Trios)).toBe(-1);
  });

  it("adjusts to multiples of team size and enforces at least one full team", () => {
    expect(adjustForTeams(2, Trios)).toBe(3);
    expect(adjustForTeams(3, Trios)).toBe(3);
    expect(adjustForTeams(4, Trios)).toBe(3);
    expect(adjustForTeams(5, Trios)).toBe(3);
    expect(adjustForTeams(6, Trios)).toBe(6);
    expect(adjustForTeams(1, Duos)).toBe(2);
    expect(adjustForTeams(5, Duos)).toBe(4);
    expect(adjustForTeams(2, Quads)).toBe(4);
  });
});

describe("namedTeamSize", () => {
  it("returns team size for named configs and undefined otherwise", () => {
    expect(namedTeamSize(Duos)).toBe(2);
    expect(namedTeamSize(Trios)).toBe(3);
    expect(namedTeamSize(Quads)).toBe(4);
    expect(namedTeamSize(HumansVsNations)).toBeUndefined();
    expect(namedTeamSize(2)).toBeUndefined();
    expect(namedTeamSize(8)).toBeUndefined();
  });
});

describe("isValidTeamPin", () => {
  it("accepts integer indices in [0, numTeams)", () => {
    expect(isValidTeamPin(0, 2)).toBe(true);
    expect(isValidTeamPin(1, 2)).toBe(true);
    expect(isValidTeamPin(3, 4)).toBe(true);
  });

  it("rejects negative, out-of-range, null, undefined, NaN, and non-integers", () => {
    expect(isValidTeamPin(-1, 2)).toBe(false);
    expect(isValidTeamPin(2, 2)).toBe(false);
    expect(isValidTeamPin(5, 2)).toBe(false);
    expect(isValidTeamPin(0, 0)).toBe(false);
    expect(isValidTeamPin(null, 2)).toBe(false);
    expect(isValidTeamPin(undefined, 2)).toBe(false);
    expect(isValidTeamPin(NaN, 2)).toBe(false);
    expect(isValidTeamPin(Infinity, 2)).toBe(false);
    expect(isValidTeamPin(1.5, 2)).toBe(false);
  });
});

describe("resolveTeamBounds", () => {
  it("returns null for HumansVsNations, numeric < 2, non-finite/non-integer, and unknown configs", () => {
    expect(resolveTeamBounds(HumansVsNations, 10)).toBeNull();
    expect(resolveTeamBounds(0, 10)).toBeNull();
    expect(resolveTeamBounds(1, 10)).toBeNull();
    expect(resolveTeamBounds(-2, 10)).toBeNull();
    expect(resolveTeamBounds(NaN, 10)).toBeNull();
    expect(resolveTeamBounds(Infinity, 10)).toBeNull();
    expect(resolveTeamBounds(2.5, 10)).toBeNull();
    expect(
      resolveTeamBounds("Unknown" as unknown as TeamCountConfig, 10),
    ).toBeNull();
  });

  it("resolves named configs with >= 2 teams and getMaxTeamSize(totalPlayers, numTeams)", () => {
    expect(resolveTeamBounds(Duos, 0)).toEqual({ numTeams: 2, maxTeamSize: 0 });
    expect(resolveTeamBounds(Duos, 5)).toEqual({ numTeams: 3, maxTeamSize: 2 });
    expect(resolveTeamBounds(Trios, 9)).toEqual({
      numTeams: 3,
      maxTeamSize: 3,
    });
    expect(resolveTeamBounds(Quads, 0)).toEqual({
      numTeams: 2,
      maxTeamSize: 0,
    });
    expect(resolveTeamBounds(Quads, 9)).toEqual({
      numTeams: 3,
      maxTeamSize: 3,
    });
    expect(resolveTeamBounds(Quads, 10)).toEqual({
      numTeams: 3,
      maxTeamSize: 4,
    });
  });

  it("resolves numeric configs >= 2 with ceil(totalPlayers / numTeams)", () => {
    expect(resolveTeamBounds(2, 0)).toEqual({ numTeams: 2, maxTeamSize: 0 });
    expect(resolveTeamBounds(3, 7)).toEqual({ numTeams: 3, maxTeamSize: 3 });
    expect(resolveTeamBounds(4, 8)).toEqual({ numTeams: 4, maxTeamSize: 2 });
  });
});

describe("packPinsAndClans", () => {
  it("returns empty structures when numTeams <= 0", () => {
    const entries = [{ item: "a", teamIndex: 0, clanTag: "CLAN" }];
    expect(packPinsAndClans(entries, 0, 2)).toEqual({
      assigned: new Map(),
      teamSizes: [],
      kicked: [],
    });
    expect(packPinsAndClans(entries, -1, 2)).toEqual({
      assigned: new Map(),
      teamSizes: [],
      kicked: [],
    });
  });

  it("honors valid pins (even past maxTeamSize), skips non-clan entries, and kicks clan overflow in input order", () => {
    const entries = [
      { item: "p1", teamIndex: 0, clanTag: "CLANA" },
      { item: "p2", teamIndex: 0, clanTag: null },
      { item: "p3", teamIndex: 0, clanTag: null }, // pins past maxTeamSize=2
      { item: "solo", teamIndex: null, clanTag: null },
      { item: "emptyClan", teamIndex: undefined, clanTag: "" },
      { item: "a1", teamIndex: -1, clanTag: "CLANA" }, // invalid pin -> clan
      { item: "a2", teamIndex: 99, clanTag: "CLANA" }, // invalid pin -> clan
      { item: "a3", teamIndex: 1.5, clanTag: "CLANA" }, // invalid pin -> clan
      { item: "b1", teamIndex: null, clanTag: "CLANB" },
    ];

    const res = packPinsAndClans(entries, 2, 2);

    // Team 0 has 3 pinned; Team 1 has 0 -> CLANA (size 3) picks Team 1, fits 2, kicks a3.
    // CLANB (size 1) picks Team 1 (size 2 < 3), overflows maxTeamSize=2, so b1 is kicked.
    expect(res.teamSizes).toEqual([3, 2]);
    expect(res.kicked).toEqual(["a3", "b1"]);
    expect(Array.from(res.assigned.entries())).toEqual([
      ["p1", 0],
      ["p2", 0],
      ["p3", 0],
      ["a1", 1],
      ["a2", 1],
      ["a3", "kicked"],
      ["b1", "kicked"],
    ]);
    expect(res.assigned.has("solo")).toBe(false);
    expect(res.assigned.has("emptyClan")).toBe(false);
  });

  it("uses stable tie-breaking for equal-sized clans and lowest team index on equal teamSizes", () => {
    const entries = [
      { item: "b1", teamIndex: null, clanTag: "B" },
      { item: "a1", teamIndex: null, clanTag: "A" },
      { item: "b2", teamIndex: null, clanTag: "B" },
      { item: "a2", teamIndex: null, clanTag: "A" },
      { item: "c1", teamIndex: null, clanTag: "C" },
    ];

    const res = packPinsAndClans(entries, 3, 2);

    // Clans B and A both have size 2; B was seen first so B gets team 0, A gets team 1, C gets team 2.
    expect(res.teamSizes).toEqual([2, 2, 1]);
    expect(res.kicked).toEqual([]);
    expect(Array.from(res.assigned.entries())).toEqual([
      ["b1", 0],
      ["b2", 0],
      ["a1", 1],
      ["a2", 1],
      ["c1", 2],
    ]);
  });
});
