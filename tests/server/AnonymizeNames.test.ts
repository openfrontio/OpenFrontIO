import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GameStartInfo, UsernameSchema } from "@openfront/engine-api/Schemas";
import { Client } from "../../src/server/Client";
import { GameServer } from "../../src/server/GameServer";
import { NameVisibility } from "../../src/server/NameVisibility";
import {
  makeClient as harnessClient,
  mockLogger,
} from "../util/GameServerHarness";
import { testGameConfig } from "../util/Wire";

function makeClient(
  clientID: string,
  persistentID: string,
  username: string,
  clanTag: string | null,
  role: string | null = null,
  publicId: string | undefined = undefined,
  friends: string[] = [],
  cosmetics: { verified?: boolean } | undefined = undefined,
): Client {
  return harnessClient({
    clientID,
    persistentID,
    username,
    clanTag,
    role,
    publicId,
    friends,
    cosmetics,
  });
}

// creator = lobby host, admin = admin role, alice + bob = regular players.
function roster(): Client[] {
  return [
    makeClient("creator", "creator-pid", "CreatorReal", "HOST"),
    makeClient("admin", "admin-pid", "AdminReal", "ADM", "admin"),
    makeClient(
      "alice",
      "alice-pid",
      "AliceReal",
      "AAA",
      null,
      "alice-pub",
      ["bob-pub"],
      // Join-time resolved cosmetics (resolveVerifiedJoin already ran).
      { verified: true },
    ),
    makeClient("bob", "bob-pid", "BobReal", "BBB", null, "bob-pub"),
  ];
}

function makeGame(
  anonymizeNames: boolean,
  disableClanTags = false,
  nameReveals: string[] = [],
  nameRevealPublicIds: string[] = [],
) {
  const logger = mockLogger();
  const game = new GameServer({
    id: "g1",
    log: logger,
    createdAt: Date.now(),
    gameConfig: testGameConfig({
      gameType: GameType.Private,
      anonymizeNames,
      disableClanTags,
      nameReveals,
      nameRevealPublicIds,
    }),
    creatorPersistentID: "creator-pid",
  });
  roster().forEach((c) => game.joinClient(c));
  return game;
}

const REAL_NAMES = ["CreatorReal", "AdminReal", "AliceReal", "BobReal"];
const byId = (info: any, id: string) =>
  info.clients.find((c: any) => c.clientID === id);

describe("anonymizeNames: gameInfo (lobby / HTTP / preview)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("off: everyone sees real names and clan tags", () => {
    const info = makeGame(false).gameInfo("alice");
    expect(byId(info, "bob").username).toBe("BobReal");
    expect(byId(info, "creator").clanTag).toBe("HOST");
  });

  it("on: a regular player sees themselves but not others", () => {
    const info = makeGame(true).gameInfo("alice");
    expect(byId(info, "alice").username).toBe("AliceReal"); // self
    const bob = byId(info, "bob");
    expect(bob.username).not.toBe("BobReal");
    expect(REAL_NAMES).not.toContain(bob.username);
    expect(bob.clanTag).toBeNull();
    expect(bob.friends).toBeUndefined();
    expect(UsernameSchema.safeParse(bob.username).success).toBe(true);
  });

  it("on: nobody is exempt by default, not even the host", () => {
    const info = makeGame(true).gameInfo("creator");
    expect(byId(info, "creator").username).toBe("CreatorReal"); // own name
    const bob = byId(info, "bob");
    expect(bob.username).not.toBe("BobReal"); // host does NOT see others
    expect(REAL_NAMES).not.toContain(bob.username);
  });

  it("on: a granted viewer (nameReveals) sees everyone's real names", () => {
    const info = makeGame(true, false, ["alice"]).gameInfo("alice");
    for (const id of ["creator", "admin", "bob"]) {
      expect(REAL_NAMES).toContain(byId(info, id).username);
    }
  });

  it("on: a non-granted viewer still sees only themselves", () => {
    const info = makeGame(true, false, ["alice"]).gameInfo("bob");
    expect(byId(info, "bob").username).toBe("BobReal"); // self
    expect(REAL_NAMES).not.toContain(byId(info, "alice").username);
  });

  it("on: a viewer granted by account (nameRevealPublicIds) sees everyone's real names", () => {
    // alice's clientID is "alice", her account publicId is "alice-pub" — the grant
    // is keyed by publicId and resolved back to her clientID at lookup.
    const info = makeGame(true, false, [], ["alice-pub"]).gameInfo("alice");
    for (const id of ["creator", "admin", "bob"]) {
      expect(REAL_NAMES).toContain(byId(info, id).username);
    }
  });

  it("on: a viewer NOT in nameRevealPublicIds still sees only themselves", () => {
    const info = makeGame(true, false, [], ["alice-pub"]).gameInfo("bob");
    expect(byId(info, "bob").username).toBe("BobReal"); // self
    expect(REAL_NAMES).not.toContain(byId(info, "alice").username);
  });

  it("on: no viewer (HTTP / preview) anonymizes everyone", () => {
    const info = makeGame(true).gameInfo();
    for (const id of ["creator", "admin", "alice", "bob"]) {
      expect(REAL_NAMES).not.toContain(byId(info, id).username);
      expect(byId(info, id).clanTag).toBeNull();
    }
  });

  it("on: a viewer's view of a player is stable across calls", () => {
    const game = makeGame(true);
    expect(byId(game.gameInfo("alice"), "bob").username).toBe(
      byId(game.gameInfo("alice"), "bob").username,
    );
  });
});

describe("verified badge in gameInfo", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("real entries carry verified from the join-validated cosmetics", () => {
    const info = makeGame(false).gameInfo("bob");
    expect(byId(info, "alice").verified).toBe(true);
    expect(byId(info, "bob").verified).toBeUndefined();
  });

  it("anonymized entries never carry verified", () => {
    const info = makeGame(true).gameInfo("bob");
    expect(byId(info, "alice").verified).toBeUndefined();
  });

  it("the anonymized player still sees their own badge", () => {
    const info = makeGame(true).gameInfo("alice");
    expect(byId(info, "alice").verified).toBe(true);
  });
});

describe("anonymizeNames: config updates propagate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("turning it off un-anonymizes (not stuck on)", () => {
    const game = makeGame(true);
    game.updateGameConfig({ anonymizeNames: false });
    expect(byId(game.gameInfo("alice"), "bob").username).toBe("BobReal");
  });

  it("clearing nameReveals revokes the grant", () => {
    const game = makeGame(true, false, ["alice"]);
    expect(byId(game.gameInfo("alice"), "bob").username).toBe("BobReal"); // granted
    game.updateGameConfig({ nameReveals: [] });
    expect(byId(game.gameInfo("alice"), "bob").username).not.toBe("BobReal"); // revoked
  });

  it("granting nameRevealPublicIds at runtime reveals by account; clearing revokes", () => {
    const game = makeGame(true);
    expect(byId(game.gameInfo("alice"), "bob").username).not.toBe("BobReal"); // not granted
    game.updateGameConfig({ nameRevealPublicIds: ["alice-pub"] });
    expect(byId(game.gameInfo("alice"), "bob").username).toBe("BobReal"); // granted by account
    game.updateGameConfig({ nameRevealPublicIds: [] });
    expect(byId(game.gameInfo("alice"), "bob").username).not.toBe("BobReal"); // revoked
  });
});

describe("anonymizeNames: startInfoFor (in-game start payload)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // The start message is shaped from two start infos: the game's own (real
  // identities, what gets archived) and the shared wire copy. Stubbed here as
  // start() would leave them, and shaped per viewer by a NameVisibility over
  // the same roster order and config the game uses.
  function withStartInfo(anonymizeNames: boolean) {
    const game = makeGame(anonymizeNames);
    const names = new NameVisibility({
      gameID: "g1",
      config: () => game.gameConfig,
      clients: () => new Map(roster().map((c) => [c.clientID, c])),
      teamIndex: () => undefined,
    });
    const players = [
      {
        clientID: "creator",
        username: "CreatorReal",
        clanTag: "HOST",
        isLobbyCreator: true,
        friends: [],
      },
      {
        clientID: "alice",
        username: "AliceReal",
        clanTag: "AAA",
        cosmetics: { flag: "fr" },
        friends: ["bob"],
      },
      { clientID: "bob", username: "BobReal", clanTag: "BBB", friends: [] },
    ];
    const startInfo = {
      gameID: "g1",
      lobbyCreatedAt: 0,
      config: {},
      players,
    } as unknown as GameStartInfo;
    const wire = JSON.parse(JSON.stringify(startInfo)) as GameStartInfo;
    const startInfoFor = (viewer: string) =>
      names.startInfoFor(viewer, false, startInfo, wire);
    return { game, startInfo, wire, startInfoFor };
  }

  const player = (info: any, id: string) =>
    info.players.find((x: any) => x.clientID === id);

  it("anonymizes others, keeps self, strips clan/cosmetics/friends", () => {
    const info = withStartInfo(true).startInfoFor("bob");
    expect(player(info, "bob").username).toBe("BobReal"); // self
    const alice = player(info, "alice");
    expect(alice.username).not.toBe("AliceReal");
    expect(UsernameSchema.safeParse(alice.username).success).toBe(true);
    expect(alice.clanTag).toBeNull();
    expect(alice.cosmetics).toBeUndefined();
    expect(alice.friends).toBeUndefined();
  });

  it("shows the same anonymized name in-game as in the lobby", () => {
    const { game, startInfoFor } = withStartInfo(true);
    const inGame = player(startInfoFor("bob"), "alice").username;
    expect(inGame).toBe(byId(game.gameInfo("bob"), "alice").username);
  });

  it("never mutates the real start info (the archived record stays real)", () => {
    const { startInfo, startInfoFor } = withStartInfo(true);
    startInfoFor("bob");
    const rec = player(startInfo, "alice");
    expect(rec.username).toBe("AliceReal");
    expect(rec.clanTag).toBe("AAA");
    expect(rec.cosmetics).toEqual({ flag: "fr" });
  });

  it("off: returns wire identities with friends stripped without mutating wire", () => {
    const { wire, startInfoFor } = withStartInfo(false);
    const info = startInfoFor("bob");
    expect(info).not.toBe(wire);
    expect(player(info, "alice").username).toBe("AliceReal");
    expect(player(info, "alice").clanTag).toBe("AAA");
    for (const p of info.players) {
      expect(p.friends).toBeUndefined();
    }
    expect(player(wire, "alice").friends).toEqual(["bob"]);
  });
});
