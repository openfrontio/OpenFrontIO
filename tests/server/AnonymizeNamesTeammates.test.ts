import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GameStartInfo } from "@openfront/engine-api/Schemas";
import { ServerLobbyInfoMessage } from "@openfront/shared/WireSchemas";
import { Client } from "../../src/server/Client";
import { GameServer } from "../../src/server/GameServer";
import { NameVisibility } from "../../src/server/NameVisibility";
import {
  makeClient as harnessClient,
  mockLogger,
  mockWsOf,
} from "../util/GameServerHarness";
import { testGameConfig } from "../util/Wire";

// clanTag and friends are populated on purpose. An earlier version of this file
// left them null/empty, which made the "team-assignment inputs stay blank"
// assertion pass for the wrong reason — it would have passed even if the server
// leaked them.
function makeClient(
  clientID: string,
  username: string,
  publicId: string,
  clanTag: string | null = "CLAN",
  friends: string[] = [],
) {
  return harnessClient({
    clientID,
    persistentID: `${clientID}-pid`,
    username,
    clanTag,
    publicId,
    friends,
    cosmetics: { verified: true },
  });
}

// alice+bob are one pinned team, carol+dave the other. Bob is friends with carol,
// an OPPONENT — so a friends leak to alice would expose a third party.
function makeGame(matchmakingTeams?: string[][]) {
  const logger = mockLogger();
  const game = new GameServer({
    id: "g1",
    log: logger,
    createdAt: Date.now(),
    gameConfig: testGameConfig({
      gameType: GameType.Private,
      anonymizeNames: true,
    }),
    creatorPersistentID: "creator-pid",
    matchmakingTeams,
  });
  roster().forEach((c) => game.joinClient(c));
  return game;
}

function roster(): Client[] {
  return [
    makeClient("alice", "AliceReal", "alice-pub", "AAA"),
    makeClient("bob", "BobReal", "bob-pub", "BBB", ["carol-pub"]),
    makeClient("carol", "CarolReal", "carol-pub", "CCC"),
    makeClient("dave", "DaveReal", "dave-pub", "DDD"),
  ];
}

const TEAMS = [
  ["alice-pub", "bob-pub"],
  ["carol-pub", "dave-pub"],
];
const REAL = ["AliceReal", "BobReal", "CarolReal", "DaveReal"];
const byId = (info: any, id: string) =>
  info.clients.find((c: any) => c.clientID === id);
const player = (info: any, id: string) =>
  info.players.find((p: any) => p.clientID === id);

describe("lobby info carries the pinned team slot", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("sends each client its pinned team index", () => {
    // Without this the lobby preview cannot see the pins at all, so it
    // re-derives teams the server will overrule at start — showing partners
    // apart, or everyone alone.
    const info = makeGame(TEAMS).gameInfo("alice");
    expect(byId(info, "alice").teamIndex).toBe(0);
    expect(byId(info, "bob").teamIndex).toBe(0);
    expect(byId(info, "carol").teamIndex).toBe(1);
    expect(byId(info, "dave").teamIndex).toBe(1);
  });

  it("sends it on anonymized entries too — the grouping is not the identity", () => {
    // carol/dave are hidden from alice, but their pairing is what the preview
    // must render; the names stay fake.
    const info = makeGame(TEAMS).gameInfo("alice");
    expect(REAL).not.toContain(byId(info, "carol").username);
    expect(byId(info, "carol").teamIndex).toBe(1);
  });

  it("omits it entirely when the game is not matchmade", () => {
    const info = makeGame().gameInfo("alice");
    for (const id of ["alice", "bob", "carol", "dave"]) {
      expect(byId(info, id).teamIndex).toBeUndefined();
    }
  });
});

describe("anonymizeNames: a team shares one view of everyone else", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("gives teammates the SAME fake name for a given opponent", () => {
    // The point of the team: they can call a target. Seeding the rotation per
    // viewer meant alice and bob saw the same opponent under different names,
    // so neither could tell the other who to attack.
    const game = makeGame(TEAMS);
    const alice = game.gameInfo("alice");
    const bob = game.gameInfo("bob");
    for (const opponent of ["carol", "dave"]) {
      expect(byId(alice, opponent).username).toBe(byId(bob, opponent).username);
      expect(REAL).not.toContain(byId(alice, opponent).username);
    }
  });

  it("still shows the OTHER team a different set of names", () => {
    // Anti-teaming holds across the boundary: sharing inside a team must not
    // become one mapping for the whole lobby.
    //
    // dave gets a team of his own so BOTH viewers anonymize him. Against the
    // two-team fixture carol would be his teammate and see his real name, and
    // the comparison would pass even if every team shared one seed.
    const game = makeGame([
      ["alice-pub", "bob-pub"],
      ["carol-pub"],
      ["dave-pub"],
    ]);
    const alice = game.gameInfo("alice");
    const carol = game.gameInfo("carol");
    expect(REAL).not.toContain(byId(alice, "dave").username);
    expect(REAL).not.toContain(byId(carol, "dave").username);
    expect(byId(alice, "dave").username).not.toBe(byId(carol, "dave").username);
  });

  it("keeps per-viewer names when the game is not matchmade", () => {
    // No pins, no teams — nothing to share a seed with, so the original
    // per-viewer rotation is unchanged.
    const game = makeGame();
    const alice = game.gameInfo("alice");
    const bob = game.gameInfo("bob");
    expect(byId(alice, "dave").username).not.toBe(byId(bob, "dave").username);
  });
});

describe("anonymizeNames: pinned teammates see each other (lobby)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shows a teammate's real name", () => {
    const info = makeGame(TEAMS).gameInfo("alice");
    expect(byId(info, "bob").username).toBe("BobReal");
  });

  it("still hides the other team", () => {
    const info = makeGame(TEAMS).gameInfo("alice");
    for (const id of ["carol", "dave"]) {
      expect(REAL).not.toContain(byId(info, id).username);
    }
  });

  it("does NOT leak a teammate's clanTag", () => {
    // clanTag feeds assignTeams and is exactly the kind of identity the host
    // chose to hide; coordinating needs the name, not the tag.
    expect(byId(makeGame(TEAMS).gameInfo("alice"), "bob").clanTag).toBeNull();
  });

  it("does NOT leak a teammate's friends — that names a THIRD party", () => {
    // Bob is friends with carol, who is on the opposing team and still
    // anonymized. Revealing it would tell alice something about carol that the
    // host never granted.
    expect(
      byId(makeGame(TEAMS).gameInfo("alice"), "bob").friends,
    ).toBeUndefined();
  });

  it("still gives the viewer their OWN clanTag, and never includes friends on any LobbyClient", () => {
    // The teammate narrowing must not regress the pre-existing self reveal,
    // while friends are never placed on LobbyClient entries.
    const info = makeGame(TEAMS).gameInfo("bob");
    expect(byId(info, "bob").clanTag).toBe("BBB");
    for (const c of info.clients ?? []) {
      expect("friends" in c).toBe(false);
    }
  });

  it("hides everyone when the game is not matchmade", () => {
    // Without pins the server has no team to compare — teams are resolved on the
    // clients from clanTag/friends — so nothing is revealed.
    const info = makeGame(undefined).gameInfo("alice");
    expect(byId(info, "alice").username).toBe("AliceReal"); // self, as before
    for (const id of ["bob", "carol", "dave"]) {
      expect(REAL).not.toContain(byId(info, id).username);
    }
  });

  it("reveals nothing to a player who is in no pinned team", () => {
    const info = makeGame([["carol-pub", "dave-pub"]]).gameInfo("alice");
    for (const id of ["bob", "carol", "dave"]) {
      expect(REAL).not.toContain(byId(info, id).username);
    }
  });

  it("is symmetric — the teammate sees back", () => {
    expect(byId(makeGame(TEAMS).gameInfo("bob"), "alice").username).toBe(
      "AliceReal",
    );
  });
});

// The start message is shaped from two start infos (the game's own and the
// shared wire copy), only built when the game starts; they are stubbed here
// as in AnonymizeNames.test.ts, and shaped by a NameVisibility over the same
// roster and pins the game has. clanTag and friends are populated so the
// "blank for everyone" assertion is meaningful.
function withStartInfo(
  matchmakingTeams?: string[][],
  reveals: { nameReveals?: string[]; nameRevealPublicIds?: string[] } = {},
) {
  const game = makeGame(matchmakingTeams);
  Object.assign(game.gameConfig, reveals);
  const names = new NameVisibility({
    gameID: "g1",
    config: () => game.gameConfig,
    clients: () => new Map(roster().map((c) => [c.clientID, c])),
    teamIndex: (c) => {
      const i = (matchmakingTeams ?? []).findIndex(
        (t) => c.publicId !== undefined && t.includes(c.publicId),
      );
      return i === -1 ? undefined : i;
    },
  });
  const players = [
    {
      clientID: "alice",
      username: "AliceReal",
      clanTag: "AAA",
      friends: ["bob"],
      card: { background: "bg_a", trackers: [], publicId: "pub-alice" },
    },
    {
      clientID: "bob",
      username: "BobReal",
      clanTag: "BBB",
      friends: ["carol"],
      card: { background: "bg_b", trackers: [], publicId: "pub-bob" },
    },
    { clientID: "carol", username: "CarolReal", clanTag: "CCC", friends: [] },
    { clientID: "dave", username: "DaveReal", clanTag: "DDD", friends: [] },
  ];
  const startInfo = {
    gameID: "g1",
    lobbyCreatedAt: 0,
    config: {},
    players,
  } as unknown as GameStartInfo;
  const wire = JSON.parse(JSON.stringify(startInfo)) as GameStartInfo;
  return {
    startInfoFor: (viewer: string) =>
      names.startInfoFor(viewer, false, startInfo, wire),
  };
}

describe("anonymizeNames: pinned teammates in the IN-GAME start payload", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // startInfoFor is the payload that actually fixes "can't coordinate mid-game",
  // so the invariant is locked in here and not only in the lobby view.
  it("reveals a teammate's real username", () => {
    const info = withStartInfo(TEAMS).startInfoFor("alice");
    expect(player(info, "bob").username).toBe("BobReal");
  });

  it("keeps the opposing team anonymized", () => {
    const info = withStartInfo(TEAMS).startInfoFor("alice");
    for (const id of ["carol", "dave"]) {
      expect(REAL).not.toContain(player(info, id).username);
    }
  });

  it("keeps friends undefined for everyone and clanTag null for teammates and opponents", () => {
    // Friends are never sent on the wire. In-game clanTag matches lobbyClients:
    // the viewer keeps their own tag when safe (FFA / resolved teamIndex),
    // while teammates (teammate-only reveal) and opponents receive null.
    const info = withStartInfo(TEAMS).startInfoFor("alice");
    expect(player(info, "alice").clanTag).toBe("AAA");
    expect(player(info, "alice").friends).toBeUndefined();
    for (const id of ["bob", "carol", "dave"]) {
      expect(player(info, id).clanTag).toBeNull();
      expect(player(info, id).friends).toBeUndefined();
    }
  });

  it("shows a teammate's card WITHOUT their publicId", () => {
    // The publicId opens the teammate's whole profile (clans, Discord, game
    // history): more than the identity needed to coordinate.
    const info = withStartInfo(TEAMS).startInfoFor("alice");
    const card = player(info, "bob").card;
    expect(card.background).toBe("bg_b");
    expect(card).not.toHaveProperty("publicId");
  });

  it("still gives the viewer their OWN card in full", () => {
    const info = withStartInfo(TEAMS).startInfoFor("alice");
    expect(player(info, "alice").card.publicId).toBe("pub-alice");
  });

  it("gives the opposing team no card at all", () => {
    const info = withStartInfo(TEAMS).startInfoFor("carol");
    expect(player(info, "alice").card).toBeUndefined();
    expect(player(info, "bob").card).toBeUndefined();
  });

  it("a host-granted reveal keeps the full card, publicId included", () => {
    // nameReveals / nameRevealPublicIds carry the full identity (the wider
    // reveal); only a teammate-only reveal drops the publicId.
    const byClient = withStartInfo(TEAMS, { nameReveals: ["carol"] });
    expect(player(byClient.startInfoFor("carol"), "bob").card.publicId).toBe(
      "pub-bob",
    );
    const byPublicId = withStartInfo(TEAMS, {
      nameRevealPublicIds: ["dave-pub"],
    });
    expect(player(byPublicId.startInfoFor("dave"), "alice").card.publicId).toBe(
      "pub-alice",
    );
    // A host-granted viewer on the same team still gets it: the wider reveal
    // wins over the teammate one.
    const teammate = withStartInfo(TEAMS, { nameReveals: ["alice"] });
    expect(player(teammate.startInfoFor("alice"), "bob").card.publicId).toBe(
      "pub-bob",
    );
  });
});

describe("broadcastLobbyInfo: myFriends delivery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function makeBroadcastGame(opts: {
    anonymizeNames: boolean;
    nameReveals?: string[];
    nameRevealPublicIds?: string[];
  }) {
    const game = new GameServer({
      id: "g2",
      log: mockLogger(),
      createdAt: Date.now(),
      gameConfig: testGameConfig({
        gameType: GameType.Private,
        anonymizeNames: opts.anonymizeNames,
        nameReveals: opts.nameReveals ?? [],
        nameRevealPublicIds: opts.nameRevealPublicIds ?? [],
      }),
      creatorPersistentID: "alice-pid",
    });
    const clients = roster();
    clients.forEach((c) => game.joinClient(c));
    vi.advanceTimersByTime(1000);
    const lastLobbyInfo = (c: Client) => {
      const msgs = mockWsOf(c)
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
      return msgs[msgs.length - 1];
    };
    return { clients, lastLobbyInfo };
  }

  it("omits myFriends when anonymizeNames is true and viewer is not granted", () => {
    const { clients, lastLobbyInfo } = makeBroadcastGame({
      anonymizeNames: true,
    });
    for (const c of clients) {
      expect(lastLobbyInfo(c).myFriends).toBeUndefined();
    }
  });

  it("delivers myFriends when anonymizeNames is true and viewer is granted via nameReveals or nameRevealPublicIds", () => {
    const byIdGame = makeBroadcastGame({
      anonymizeNames: true,
      nameReveals: ["bob"],
    });
    expect(byIdGame.lastLobbyInfo(byIdGame.clients[1]).myFriends).toEqual([
      "carol",
    ]);
    expect(
      byIdGame.lastLobbyInfo(byIdGame.clients[0]).myFriends,
    ).toBeUndefined();

    const byPubGame = makeBroadcastGame({
      anonymizeNames: true,
      nameRevealPublicIds: ["bob-pub"],
    });
    expect(byPubGame.lastLobbyInfo(byPubGame.clients[1]).myFriends).toEqual([
      "carol",
    ]);
    expect(
      byPubGame.lastLobbyInfo(byPubGame.clients[0]).myFriends,
    ).toBeUndefined();
  });

  it("delivers myFriends to self only when anonymizeNames is false", () => {
    const { clients, lastLobbyInfo } = makeBroadcastGame({
      anonymizeNames: false,
    });
    expect(lastLobbyInfo(clients[1]).myFriends).toEqual(["carol"]);
    expect(lastLobbyInfo(clients[0]).myFriends).toBeUndefined();
    expect(lastLobbyInfo(clients[2]).myFriends).toBeUndefined();
    expect(lastLobbyInfo(clients[3]).myFriends).toBeUndefined();
  });
});
