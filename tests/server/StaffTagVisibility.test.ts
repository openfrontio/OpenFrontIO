import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import { GameStartInfo } from "@openfront/engine-api/Schemas";
import { GameServer } from "../../src/server/GameServer";
import {
  NameVisibility,
  withoutStaffTrackers,
  cardForJoin,
} from "../../src/server/NameVisibility";
import { staffRoleForJoin } from "../../src/server/Privilege";
import { makeClient, mockLogger } from "../util/GameServerHarness";
import { testGameConfig } from "../util/Wire";

// The staff tag stands where the clan tag would. It hides with the clan tag
// for anonymity (anonymous names, a teammate-only reveal), but not for
// disableClanTags: it isn't a team marker.

function roster() {
  return [
    makeClient({
      clientID: "alice",
      username: "AliceReal",
      clanTag: "AAA",
      publicId: "alice-pub",
    }),
    makeClient({
      clientID: "bob",
      username: "BobReal",
      clanTag: "BBB",
      publicId: "bob-pub",
      cosmetics: { staff: "mod" },
    }),
    makeClient({
      clientID: "carol",
      username: "CarolReal",
      clanTag: "CCC",
      publicId: "carol-pub",
    }),
    makeClient({
      clientID: "dave",
      username: "DaveReal",
      clanTag: "DDD",
      publicId: "dave-pub",
    }),
  ];
}

const TEAMS = [
  ["alice-pub", "bob-pub"],
  ["carol-pub", "dave-pub"],
];

function makeGame(
  config: { anonymizeNames?: boolean; disableClanTags?: boolean },
  matchmakingTeams?: string[][],
) {
  const game = new GameServer({
    id: "g1",
    log: mockLogger(),
    createdAt: Date.now(),
    gameConfig: testGameConfig({ gameType: GameType.Private, ...config }),
    creatorPersistentID: "creator-pid",
    matchmakingTeams,
  });
  roster().forEach((c) => game.joinClient(c));
  return game;
}

const byId = (info: any, id: string) =>
  info.clients.find((c: any) => c.clientID === id);

describe("staff tag in the lobby roster", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shows the staff role beside the real name", () => {
    const info = makeGame({}).gameInfo("alice");
    expect(byId(info, "bob").staff).toBe("mod");
    expect(byId(info, "alice").staff).toBeUndefined();
  });

  it("keeps it when the lobby disables clan tags", () => {
    const info = makeGame({ disableClanTags: true }).gameInfo("alice");
    expect(byId(info, "bob").clanTag).toBeNull();
    expect(byId(info, "bob").staff).toBe("mod");
  });

  it("hides it behind an anonymous name", () => {
    const info = makeGame({ anonymizeNames: true }).gameInfo("alice");
    expect(byId(info, "bob").username).not.toBe("BobReal");
    expect(byId(info, "bob").staff).toBeUndefined();
  });

  it("hides it on a teammate-only reveal, like the clan tag", () => {
    const info = makeGame({ anonymizeNames: true }, TEAMS).gameInfo("alice");
    expect(byId(info, "bob").username).toBe("BobReal");
    expect(byId(info, "bob").clanTag).toBeNull();
    expect(byId(info, "bob").staff).toBeUndefined();
  });

  it("still shows it to the player themselves in an anonymous lobby", () => {
    const info = makeGame({ anonymizeNames: true }, TEAMS).gameInfo("bob");
    expect(byId(info, "bob").staff).toBe("mod");
  });
});

describe("staff tag in the in-game start payload", () => {
  function startInfoFor(
    viewer: string,
    config: { anonymizeNames?: boolean; disableClanTags?: boolean },
    matchmakingTeams?: string[][],
  ) {
    const clients = roster();
    const names = new NameVisibility({
      gameID: "g1",
      config: () => ({ gameMode: GameMode.Team, ...config }),
      clients: () => new Map(clients.map((c) => [c.clientID, c])),
      teamIndex: (c) => {
        const i = (matchmakingTeams ?? []).findIndex(
          (t) => c.publicId !== undefined && t.includes(c.publicId),
        );
        return i === -1 ? undefined : i;
      },
    });
    const real = {
      gameID: "g1",
      lobbyCreatedAt: 0,
      config: {},
      players: clients.map((c) => ({
        clientID: c.clientID,
        username: c.username,
        clanTag: c.clanTag,
        cosmetics: c.cosmetics,
        ...(c.clientID === "bob"
          ? {
              card: {
                background: "bg",
                publicId: "bob-pub",
                trackers: [
                  { stat: "cases_reviewed", value: 42 },
                  { stat: "players_banned", value: 7 },
                  { stat: "wins", value: 3 },
                ],
              },
            }
          : {}),
      })),
    } as unknown as GameStartInfo;
    const wire = JSON.parse(JSON.stringify(real)) as GameStartInfo;
    const info = names.startInfoFor(viewer, false, real, wire);
    return (id: string) => info.players.find((p) => p.clientID === id)! as any;
  }

  it("keeps it with clan tags disabled", () => {
    const player = startInfoFor("alice", { disableClanTags: true });
    expect(player("bob").cosmetics?.staff).toBe("mod");
  });

  it("drops it on a teammate-only reveal", () => {
    const player = startInfoFor("alice", { anonymizeNames: true }, TEAMS);
    expect(player("bob").username).toBe("BobReal");
    expect(player("bob").cosmetics?.staff).toBeUndefined();
  });

  it("drops it (with all cosmetics) behind an anonymous name", () => {
    const player = startInfoFor("carol", { anonymizeNames: true }, TEAMS);
    expect(player("bob").username).not.toBe("BobReal");
    expect(player("bob").cosmetics?.staff).toBeUndefined();
  });

  it("keeps it for the player themselves", () => {
    const player = startInfoFor("bob", { anonymizeNames: true }, TEAMS);
    expect(player("bob").cosmetics?.staff).toBe("mod");
    expect(player("bob").card.trackers).toHaveLength(3);
  });

  it("drops the staff-only trackers (Cases, Players banned) from the card on a teammate-only reveal", () => {
    const player = startInfoFor("alice", { anonymizeNames: true }, TEAMS);
    expect(player("bob").card).toEqual({
      background: "bg",
      trackers: [{ stat: "wins", value: 3 }],
    });
  });

  it("keeps the staff trackers where the tag shows", () => {
    const player = startInfoFor("alice", {});
    expect(player("bob").card.trackers.map((t: any) => t.stat)).toEqual([
      "cases_reviewed",
      "players_banned",
      "wins",
    ]);
  });
});

describe("staffRoleForJoin", () => {
  it("wears the account's role", () => {
    expect(staffRoleForJoin({ staffRole: "lead_mod" })).toBe("lead_mod");
    expect(staffRoleForJoin({ staffRole: "mod", showStaffTag: true })).toBe(
      "mod",
    );
  });

  it("wears none when the player hides the tag", () => {
    expect(
      staffRoleForJoin({ staffRole: "mod", showStaffTag: false }),
    ).toBeNull();
  });

  it("wears none for a player who isn't staff or has no account", () => {
    expect(staffRoleForJoin({ staffRole: null })).toBeNull();
    expect(staffRoleForJoin({})).toBeNull();
    expect(staffRoleForJoin(null)).toBeNull();
  });
});

describe("withoutStaffTrackers", () => {
  it("takes out only staff trackers, and hands back an unchanged card as is", () => {
    const plain = { trackers: [{ stat: "wins", value: 1 }] };
    expect(withoutStaffTrackers(plain)).toBe(plain);
    expect(
      withoutStaffTrackers({
        background: "bg",
        trackers: [
          { stat: "cases_reviewed", value: 9 },
          { stat: "players_banned", value: 4 },
          { stat: "wins" },
        ],
      }),
    ).toEqual({ background: "bg", trackers: [{ stat: "wins" }] });
    expect(withoutStaffTrackers(undefined)).toBeUndefined();
  });
});

describe("cardForJoin", () => {
  const card = {
    background: "bg",
    trackers: [
      { stat: "cases_reviewed", value: 9 },
      { stat: "players_banned", value: 4 },
      { stat: "wins", value: 1 },
    ],
  };
  const stats = (c: typeof card | undefined) => c?.trackers.map((t) => t.stat);

  it("keeps the staff trackers while the tag shows", () => {
    expect(cardForJoin(card, { anonymized: false, staffRole: "mod" })).toBe(
      card,
    );
  });

  it('drops them when the player turned "Show staff tag" off', () => {
    expect(
      stats(cardForJoin(card, { anonymized: false, staffRole: null })),
    ).toEqual(["wins"]);
  });

  it("drops them when the player plays anonymised", () => {
    expect(
      stats(cardForJoin(card, { anonymized: true, staffRole: "admin" })),
    ).toEqual(["wins"]);
  });
});
