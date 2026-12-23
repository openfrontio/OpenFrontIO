import {
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import { getMaxTeamSize } from "@openfront/engine-lib/game/TeamAssignment";
import {
  PartialGameRecord,
  ServerLobbyInfoMessage,
  ServerStartGameMessage,
  WireGameStartInfo,
} from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../../src/server/Client";
import { nationCountForConfig } from "../../src/server/LobbyTeams";
import {
  cid,
  makeClient,
  makeGame,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

function lobbyInfoMessages(c: Client): ServerLobbyInfoMessage[] {
  return mockWsOf(c)
    .sent()
    .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
}

function lastLobbyInfo(c: Client): ServerLobbyInfoMessage {
  const msgs = lobbyInfoMessages(c);
  if (msgs.length === 0) throw new Error(`No lobby_info sent to ${c.clientID}`);
  return msgs[msgs.length - 1];
}

function startMessage(c: Client): ServerStartGameMessage {
  const msg = mockWsOf(c)
    .sent()
    .find((m): m is ServerStartGameMessage => m.type === "start");
  if (!msg) throw new Error(`No start message sent to ${c.clientID}`);
  return msg;
}

describe("anonymizeNames, Team mode, and myFriends privacy", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("broadcastLobbyInfo sends myFriends only for recipient's own playing friends and respects spectator asymmetry", () => {
    const game = makeGame({
      config: { gameType: GameType.Private, anonymizeNames: false },
    });
    const A = cid("atfa");
    const B = cid("atfb");
    const C = cid("atfc");
    const SPEC = cid("atfs");

    // A has no friends; B <-> C are friends; B also has SPEC in friends,
    // while SPEC has A in friends.
    const a = makeClient({
      clientID: A,
      username: "PlayerA",
      publicId: "pub-a",
      friends: [],
    });
    const b = makeClient({
      clientID: B,
      username: "PlayerB",
      publicId: "pub-b",
      friends: ["pub-c", "pub-spec"],
    });
    const c = makeClient({
      clientID: C,
      username: "PlayerC",
      publicId: "pub-c",
      friends: ["pub-b"],
    });
    const spec = makeClient({
      clientID: SPEC,
      username: "SpectatorS",
      publicId: "pub-spec",
      friends: ["pub-a"],
      spectator: true,
    });

    for (const client of [a, b, c, spec]) game.joinClient(client);
    vi.advanceTimersByTime(1000);

    // A has no friends and never sees B<->C.
    expect(lastLobbyInfo(a).myFriends).toBeUndefined();
    // B sees playing friend C, never spectator SPEC.
    expect(lastLobbyInfo(b).myFriends).toEqual([C]);
    // C sees playing friend B.
    expect(lastLobbyInfo(c).myFriends).toEqual([B]);
    // Spectator receives myFriends for playing friends when !anonymizeNames.
    expect(lastLobbyInfo(spec).myFriends).toEqual([A]);

    // No LobbyClient entry ever exposes friends.
    for (const client of [a, b, c, spec]) {
      for (const entry of lastLobbyInfo(client).lobby.clients ?? []) {
        expect("friends" in entry).toBe(false);
      }
    }

    // When anonymizeNames is turned on and viewerSeesAllNames is false,
    // even spectators omit myFriends.
    game.updateGameConfig({ anonymizeNames: true });
    vi.advanceTimersByTime(1000);
    for (const client of [a, b, c, spec]) {
      expect(lastLobbyInfo(client).myFriends).toBeUndefined();
    }
  });

  it("toggling anonymizeNames off -> on -> off dynamically clears and restores myFriends", () => {
    const game = makeGame({
      config: { gameType: GameType.Private, anonymizeNames: false },
    });
    const A = cid("toga");
    const B = cid("togb");
    const a = makeClient({
      clientID: A,
      publicId: "tog-pub-a",
      friends: ["tog-pub-b"],
    });
    const b = makeClient({
      clientID: B,
      publicId: "tog-pub-b",
      friends: ["tog-pub-a"],
    });
    game.joinClient(a);
    game.joinClient(b);

    vi.advanceTimersByTime(1000);
    expect(lastLobbyInfo(a).myFriends).toEqual([B]);
    expect(lastLobbyInfo(b).myFriends).toEqual([A]);

    game.updateGameConfig({ anonymizeNames: true });
    vi.advanceTimersByTime(1000);
    expect(lastLobbyInfo(a).myFriends).toBeUndefined();
    expect(lastLobbyInfo(b).myFriends).toBeUndefined();

    game.updateGameConfig({ anonymizeNames: false });
    vi.advanceTimersByTime(1000);
    expect(lastLobbyInfo(a).myFriends).toEqual([B]);
    expect(lastLobbyInfo(b).myFriends).toEqual([A]);
  });

  it("gameInfo() with viewer === undefined contains zero friends data", () => {
    const game = makeGame({
      config: { gameType: GameType.Private, anonymizeNames: false },
    });
    const a = makeClient({
      clientID: cid("puba"),
      publicId: "pub-a",
      friends: ["pub-b"],
    });
    const b = makeClient({
      clientID: cid("pubb"),
      publicId: "pub-b",
      friends: ["pub-a"],
    });
    game.joinClient(a);
    game.joinClient(b);

    const httpLobby = game.gameInfo();
    for (const entry of httpLobby.clients ?? []) {
      expect("friends" in entry).toBe(false);
    }
  });

  it("start() in anonymizeNames + Team mode: keeps teams hidden in lobby, converts clan overflow, groups by clan & friends, stamps teamIndex, strips wire friends, and reveals teammates in-game only", async () => {
    const archive = vi.fn(async (_r: PartialGameRecord) => {});
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: true,
      },
      deps: { archive },
    });

    // 5 CLAN + 2 friend solos (f1, f2) + 1 solo (s1) = 8 humans, 2 teams ->
    // maxTeamSize = 4, so c5 overflows and converts to spectator; remaining 4 CLAN
    // take one team and {f1, f2, s1} take the other team.
    const c1 = makeClient({
      clientID: cid("ac1"),
      username: "ClanOne",
      clanTag: "CLAN",
      publicId: "p-ac1",
      ip: "1.1.1.1",
    });
    const c2 = makeClient({
      clientID: cid("ac2"),
      username: "ClanTwo",
      clanTag: "CLAN",
      publicId: "p-ac2",
      ip: "1.1.1.2",
    });
    const c3 = makeClient({
      clientID: cid("ac3"),
      username: "ClanThree",
      clanTag: "CLAN",
      publicId: "p-ac3",
      ip: "1.1.1.3",
    });
    const c4 = makeClient({
      clientID: cid("ac4"),
      username: "ClanFour",
      clanTag: "CLAN",
      publicId: "p-ac4",
      ip: "1.1.1.4",
    });
    const c5 = makeClient({
      clientID: cid("ac5"),
      username: "ClanFive",
      clanTag: "CLAN",
      publicId: "p-ac5",
      ip: "1.1.1.5",
    });
    const f1 = makeClient({
      clientID: cid("af1"),
      username: "FriendOne",
      publicId: "p-af1",
      friends: ["p-af2"],
      ip: "1.1.1.6",
    });
    const f2 = makeClient({
      clientID: cid("af2"),
      username: "FriendTwo",
      publicId: "p-af2",
      friends: ["p-af1"],
      ip: "1.1.1.7",
    });
    const s1 = makeClient({
      clientID: cid("as1"),
      username: "SoloOne",
      publicId: "p-as1",
      ip: "1.1.1.8",
    });

    for (const c of [c1, c2, c3, c4, c5, f1, f2, s1]) game.joinClient(c);

    // Before start(): no teamIndex in lobby_info, no myFriends, teammates anonymized.
    vi.advanceTimersByTime(1000);
    const preLobby = lastLobbyInfo(c1);
    expect(preLobby.myFriends).toBeUndefined();
    for (const entry of preLobby.lobby.clients ?? []) {
      expect(entry.teamIndex).toBeUndefined();
    }
    const c2InPreLobby = preLobby.lobby.clients?.find(
      (e) => e.clientID === c2.clientID,
    );
    expect(c2InPreLobby?.username).not.toBe("ClanTwo");

    startGame(game);

    // matchmakingTeams remains undefined (not a matchmade game).
    expect(game.addMatchmakingPin("p-ac1", 0)).toEqual({
      ok: false,
      status: 400,
      error: "game_not_matchmade",
    });

    // Overflow conversion ran first.
    expect(c5.spectator).toBe(true);
    expect([c1, c2, c3, c4, f1, f2, s1].every((c) => !c.spectator)).toBe(true);

    const c1Start = startMessage(c1).gameStartInfo;
    const f1Start = startMessage(f1).gameStartInfo;

    const c1Team = c1Start.players.find(
      (p) => p.clientID === c1.clientID,
    )?.teamIndex;
    const f1Team = f1Start.players.find(
      (p) => p.clientID === f1.clientID,
    )?.teamIndex;
    expect(c1Team).toBeDefined();
    expect(f1Team).toBeDefined();
    expect(c1Team).not.toBe(f1Team);

    // Clan grouped onto c1Team; friends + solo grouped onto f1Team.
    for (const cidMember of [
      c1.clientID,
      c2.clientID,
      c3.clientID,
      c4.clientID,
    ]) {
      expect(
        c1Start.players.find((p) => p.clientID === cidMember)?.teamIndex,
      ).toBe(c1Team);
    }
    for (const cidOther of [f1.clientID, f2.clientID, s1.clientID]) {
      expect(
        f1Start.players.find((p) => p.clientID === cidOther)?.teamIndex,
      ).toBe(f1Team);
    }

    // Wire start payloads strip friends for all players and clanTag for everyone except self / nameReveals.
    for (const p of c1Start.players) {
      expect(p.friends).toBeUndefined();
      expect(p.clanTag).toBe(p.clientID === c1.clientID ? "CLAN" : null);
    }

    // In-game start reveals teammates' real usernames, keeps opponents anonymized.
    expect(
      c1Start.players.find((p) => p.clientID === c2.clientID)?.username,
    ).toBe("ClanTwo");
    expect(
      c1Start.players.find((p) => p.clientID === f1.clientID)?.username,
    ).not.toBe("FriendOne");
    expect(
      f1Start.players.find((p) => p.clientID === f2.clientID)?.username,
    ).toBe("FriendTwo");
    expect(
      f1Start.players.find((p) => p.clientID === c1.clientID)?.username,
    ).not.toBe("ClanOne");

    // Teammates share the same opponent alias seed in-game.
    const c2Start = startMessage(c2).gameStartInfo;
    expect(
      c1Start.players.find((p) => p.clientID === f1.clientID)?.username,
    ).toBe(c2Start.players.find((p) => p.clientID === f1.clientID)?.username);

    // Archived record preserves clanTag and teamIndex, and omits friends so
    // public game records do not expose third-party friendships.
    await game.end();
    expect(archive).toHaveBeenCalledOnce();
    const archivedPlayers = archive.mock.calls[0][0].info.players;
    expect(
      archivedPlayers.find((p) => p.clientID === f1.clientID)?.friends,
    ).toBeUndefined();
    expect(
      archivedPlayers.find((p) => p.clientID === c1.clientID)?.clanTag,
    ).toBe("CLAN");
    expect(
      archivedPlayers.find((p) => p.clientID === c1.clientID)?.teamIndex,
    ).toBe(c1Team);
  });

  it("disableClanTags: true ignores clanTag during start team assignment while still grouping friends", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: true,
        disableClanTags: true,
      },
    });
    // 4 players sharing CLAN + 2 friends; with disableClanTags: true, CLAN is
    // not treated as a clan group (so no overflow conversion, and clan members
    // are balanced across teams instead of pinned together).
    const c1 = makeClient({ clientID: cid("dc1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("dc2"), clanTag: "CLAN" });
    const c3 = makeClient({ clientID: cid("dc3"), clanTag: "CLAN" });
    const c4 = makeClient({ clientID: cid("dc4"), clanTag: "CLAN" });
    const f1 = makeClient({
      clientID: cid("df1"),
      publicId: "p-df1",
      friends: ["p-df2"],
    });
    const f2 = makeClient({
      clientID: cid("df2"),
      publicId: "p-df2",
      friends: ["p-df1"],
    });

    for (const c of [c1, c2, c3, c4, f1, f2]) game.joinClient(c);
    startGame(game);

    const start = startMessage(f1).gameStartInfo;
    const f1Team = start.players.find(
      (p) => p.clientID === f1.clientID,
    )?.teamIndex;
    const f2Team = start.players.find(
      (p) => p.clientID === f2.clientID,
    )?.teamIndex;
    expect(f1Team).toBeDefined();
    expect(f1Team).toBe(f2Team);

    // Without clan grouping: c4 is NOT converted to spectator, f1 and f2
    // share a team, and the 4 CLAN players split across both teams.
    expect([c1, c2, c3, c4].every((c) => !c.spectator)).toBe(true);
    const clanTeams = [c1, c2, c3, c4].map(
      (c) => start.players.find((p) => p.clientID === c.clientID)?.teamIndex,
    );
    expect(new Set(clanTeams).size).toBe(2);
  });

  it("aligns Public Compact nation scaling via nationCountForGame during overflow conversion and team assignment", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Public,
        gameMap: GameMapType.World,
        gameMapSize: GameMapSize.Compact,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "default",
        anonymizeNames: true,
      },
    });
    // Each clan member joins a lobby capped at ceil((humans + nations) / 2)
    // per team, with nations scaled from the World manifest. The clan is as
    // large as the first member who no longer fits that cap, so only the
    // last one is converted to a spectator, whatever World's nation count.
    const nations = nationCountForConfig(game.gameConfig, 0);
    let clanSize = 1;
    while (getMaxTeamSize(clanSize + nations, 2) >= clanSize) clanSize++;
    const clan = Array.from({ length: clanSize }, (_, i) =>
      makeClient({
        clientID: cid(`pc${String(i).padStart(2, "0")}`),
        clanTag: "COMP",
        publicId: `pub-pc-${i}`,
      }),
    );
    for (const c of clan) game.joinClient(c);
    startGame(game);

    expect(clan.slice(0, -1).every((c) => !c.spectator)).toBe(true);
    expect(clan[clanSize - 1].spectator).toBe(true);
  });

  it("partially-pinned matchmakingTeams lobby resolves unpinned friends/clans into teamIndex and keeps replayWinner wireGameStartInfo stripped", async () => {
    const replayWinner = vi.fn(async (_startInfo: WireGameStartInfo) => ({
      winner: ["player", cid("pp1")] as ["player", string],
      allPlayersStats: {},
      tick: 10,
    }));
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: false,
      },
      matchmakingTeams: [["pub-pp1"], ["pub-pp2"]],
      deps: { replayWinner },
    });

    const p1 = makeClient({
      clientID: cid("pp1"),
      publicId: "pub-pp1",
      ip: "1.1.1.1",
    });
    const p2 = makeClient({
      clientID: cid("pp2"),
      publicId: "pub-pp2",
      ip: "1.1.1.2",
    });
    const f1 = makeClient({
      clientID: cid("pf1"),
      publicId: "pub-pf1",
      friends: ["pub-pf2"],
      ip: "1.1.1.3",
    });
    const f2 = makeClient({
      clientID: cid("pf2"),
      publicId: "pub-pf2",
      friends: ["pub-pf1"],
      ip: "1.1.1.4",
    });
    const s1 = makeClient({
      clientID: cid("ps1"),
      publicId: "pub-ps1",
      ip: "1.1.1.5",
    });
    const s2 = makeClient({
      clientID: cid("ps2"),
      publicId: "pub-ps2",
      ip: "1.1.1.6",
    });

    for (const c of [p1, p2, f1, f2, s1, s2]) game.joinClient(c);
    startGame(game);

    const startInfo = startMessage(p1).gameStartInfo;
    const teamOf = (c: Client) =>
      startInfo.players.find((p) => p.clientID === c.clientID)?.teamIndex;
    expect(teamOf(p1)).toBe(0);
    expect(teamOf(p2)).toBe(1);
    expect(teamOf(f1)).toBeDefined();
    expect(teamOf(f1)).toBe(teamOf(f2));
    expect(teamOf(s1)).toBeDefined();
    expect(teamOf(s2)).toBeDefined();

    // Trigger lone-voter replayWinner and verify replayWinner receives the same
    // stripped friends and stamped teamIndex as clients.
    await mockWsOf(p1).emit({
      type: "winner",
      winner: ["player", p1.clientID],
      allPlayersStats: {},
    });
    await game.end();
    expect(replayWinner).toHaveBeenCalledTimes(1);
    const replayStartInfo = replayWinner.mock.calls[0][0];
    for (const p of replayStartInfo.players) {
      expect(p.friends).toBeUndefined();
      expect(p.teamIndex).toBeDefined();
    }
  });

  it("omits teamIndex for an overflowing clan when convertClanOverflowToSpectators is skipped (rankedType)", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        rankedType: RankedType.TwoVTwo,
        anonymizeNames: false,
      },
    });
    const c1 = makeClient({ clientID: cid("rc1"), clanTag: "OVER" });
    const c2 = makeClient({ clientID: cid("rc2"), clanTag: "OVER" });
    const c3 = makeClient({ clientID: cid("rc3"), clanTag: "OVER" });
    const s1 = makeClient({ clientID: cid("rs1") });

    for (const c of [c1, c2, c3, s1]) game.joinClient(c);
    startGame(game);

    // rankedType skipped spectator conversion, so c3 was "kicked" by assignTeams.
    // All OVER clan members stay unpinned so GameImpl kicks c3 rather than
    // seating c3 against c1/c2 on the opposing team.
    const start = startMessage(c1).gameStartInfo;
    expect(
      start.players.find((p) => p.clientID === c1.clientID)?.teamIndex,
    ).toBeUndefined();
    expect(
      start.players.find((p) => p.clientID === c2.clientID)?.teamIndex,
    ).toBeUndefined();
    expect(
      start.players.find((p) => p.clientID === c3.clientID)?.teamIndex,
    ).toBeUndefined();
  });

  it("non-anonymized Team lobby broadcasts identical server-computed preview teamIndex to all players matching start()", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: false,
      },
    });
    const alice = makeClient({
      clientID: cid("prva"),
      username: "Alice",
      publicId: "prv-a",
      friends: ["prv-d"],
    });
    const bob = makeClient({
      clientID: cid("prvb"),
      username: "Bob",
      publicId: "prv-b",
    });
    const carol = makeClient({
      clientID: cid("prvc"),
      username: "Carol",
      publicId: "prv-c",
    });
    const dave = makeClient({
      clientID: cid("prvd"),
      username: "Dave",
      publicId: "prv-d",
      friends: ["prv-a"],
    });

    for (const c of [alice, bob, carol, dave]) game.joinClient(c);
    vi.advanceTimersByTime(1000);

    const aliceLobby = lastLobbyInfo(alice).lobby.clients ?? [];
    const bobLobby = lastLobbyInfo(bob).lobby.clients ?? [];
    // Bob sees the exact same teamIndex assignments as Alice, with no friends arrays.
    expect(bobLobby.map((c) => [c.clientID, c.teamIndex])).toEqual(
      aliceLobby.map((c) => [c.clientID, c.teamIndex]),
    );
    for (const entry of bobLobby) {
      expect("friends" in entry).toBe(false);
    }

    startGame(game);
    const start = startMessage(bob).gameStartInfo;
    // Preview teamIndex matches start() teamIndex for every player.
    expect(start.players.map((p) => [p.clientID, p.teamIndex])).toEqual(
      bobLobby.map((c) => [c.clientID, c.teamIndex]),
    );
  });

  it("friendsLookup excludes a client's own clientID from myFriends", () => {
    const game = makeGame({
      config: { gameType: GameType.Private, anonymizeNames: false },
    });
    const self = makeClient({
      clientID: cid("self1"),
      publicId: "pub-self",
      friends: ["pub-self"],
    });
    game.joinClient(self);
    vi.advanceTimersByTime(1000);

    expect(lastLobbyInfo(self).myFriends).toBeUndefined();
  });
});
