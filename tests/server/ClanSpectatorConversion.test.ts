import {
  Duos,
  GameMapType,
  GameMode,
  GameType,
  PlayerInfo,
  PlayerType,
  Quads,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import { PoolConfig, TeamCountConfig } from "@openfront/engine-api/Schemas";
import { nationCountForGame } from "@openfront/engine-lib/game/NationCount";
import {
  assignTeamsLobbyPreview,
  resolveTeamsList,
} from "@openfront/engine-lib/game/TeamAssignment";
import {
  ServerLobbyInfoMessage,
  ServerStartGameMessage,
} from "@openfront/shared/WireSchemas";
import { createGameWireContext } from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createLogger } from "winston";
import type WebSocket from "ws";
import { Client } from "../../src/server/Client";
import { GamePhase, GameServer } from "../../src/server/GameServer";
import { Gatekeeper, noopGatekeeper } from "../../src/server/Gatekeeper";
import { poolIndexFor } from "../../src/server/PoolRouting";
import {
  cid,
  makeClient,
  makeGame,
  makeMockWs,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// One turn of the server clock; ServerEnv.turnIntervalMs().
const TURN_MS = 100;

describe("GameServer - Clan Overflow Spectator Conversion", () => {
  // start() schedules a 100 ms turn interval that only end() clears, and no
  // test here ends its game -- every one of them used to leave a live timer
  // behind. When one fired after the run it encoded a turn against gone
  // fixtures and failed the whole job from outside any test. Faking the clock
  // makes the leak structurally impossible rather than something each test has
  // to remember to clean up.
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  test("Clan members overflowing maxTeamSize are converted to spectators", () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const clients = [
      makeClient({ clientID: cid("c1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c4"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c5"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c6"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("c7"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("c8"), clanTag: "OTHER" }),
    ];

    for (const c of clients) {
      game.joinClient(c);
    }

    // 8 players, 2 teams -> maxTeamSize = ceil(8 / 2) = 4
    startGame(game);

    const startMsg = mockWsOf(clients[0])
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();

    const startPlayers = startMsg!.gameStartInfo.players;

    // Exactly 4 CLAN members in start info
    const clanPlayers = startPlayers.filter((p) => p.clanTag === "CLAN");
    expect(clanPlayers).toHaveLength(4);

    // 5th CLAN member converted to spectator
    expect(clients[4].spectator).toBe(true);

    // First 4 remain players
    expect(clients.slice(0, 4).every((c) => !c.spectator)).toBe(true);
  });

  test("Matchmaking games exempt clan members from spectator conversion", () => {
    // In matchmade games, the matchmaker already placed clients and balanced teams.
    const game = makeGame({
      matchmakingTeams: [
        [cid("ma"), cid("mb"), cid("mc"), cid("md"), cid("me")],
        [cid("mf"), cid("mg"), cid("mh"), cid("mi"), cid("mj")],
      ],
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const clients = [
      makeClient({ clientID: cid("ma"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("mb"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("mc"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("md"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("me"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("mf"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("mg"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("mh"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("mi"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("mj"), clanTag: "OTHER" }),
    ];

    for (const c of clients) {
      game.joinClient(c);
    }

    startGame(game);

    // All 5 CLAN members remain players because matchmaker assigned them
    expect(clients.every((c) => !c.spectator)).toBe(true);
  });

  test("Clan overflow spectators are blocked on join and mid-lobby demotions prune queued intents", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const clients = [
      makeClient({ clientID: cid("c1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c4"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c5"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("c6"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("c7"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("c8"), clanTag: "OTHER" }),
    ];

    for (const c of clients) {
      game.joinClient(c);
    }

    // c5 is already converted to a clan_overflow spectator on join/reconcile
    // (before startGame), while c1..c4 remain active players.
    expect(clients[4].spectator).toBe(true);
    expect(clients[4].spectatorReason).toBe("clan_overflow");
    expect(clients[3].spectator).toBe(false);

    // Queue intents from c1 (kept), c4 (currently playing, about to be demoted),
    // and c5 (already spectating, so ingress drops it immediately).
    await mockWsOf(clients[0]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 1 },
    });
    await mockWsOf(clients[3]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 3 },
    });
    await mockWsOf(clients[4]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 2 },
    });

    // c8 disconnects -> 6 playing (4 CLAN, 2 OTHER), maxTeamSize = 3 -> c4 is
    // demoted in the lobby and its already-queued intent must be pruned.
    await mockWsOf(clients[7]).trigger("close");
    expect(clients[3].spectator).toBe(true);
    expect(clients[3].spectatorReason).toBe("clan_overflow");

    startGame(game);

    const startMsg = mockWsOf(clients[0])
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();
    const ctx = createGameWireContext(startMsg!.gameStartInfo.players);

    vi.advanceTimersByTime(TURN_MS);

    const turn = mockWsOf(clients[0])
      .sent(ctx)
      .find((m) => m.type === "turn");
    expect(turn?.type).toBe("turn");
    if (turn?.type !== "turn") return;

    const intentClientIDs = turn.turn.intents.map((i) => i.clientID);
    // Neither c4 (demoted after queuing) nor c5 (demoted on join) reaches turn 0...
    expect(intentClientIDs).not.toContain(cid("c4"));
    expect(intentClientIDs).not.toContain(cid("c5"));
    // ...while the kept player's does.
    expect(intentClientIDs).toContain(cid("c1"));
  });

  test("Pinned matchmaking players seeded by index are exempt from conversion", () => {
    const game = makeGame({
      matchmakingTeams: [
        [cid("p1"), cid("p2"), cid("p3")],
        [cid("p4"), cid("p5"), cid("p6")],
      ],
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const clients = [
      makeClient({ clientID: cid("p1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("p2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("p3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("p4"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("p5"), clanTag: "OTHER" }),
      makeClient({ clientID: cid("p6"), clanTag: "OTHER" }),
    ];

    for (const c of clients) game.joinClient(c);
    startGame(game);

    expect(clients.every((c) => !c.spectator)).toBe(true);
  });

  test("Fixed playerTeams config (Duos, Trios, Quads) strictly limits clan size", () => {
    // Quads: team size = 4
    const quadsGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Quads,
      },
    });
    const quadsClients = [
      makeClient({ clientID: cid("q1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("q2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("q3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("q4"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("q5"), clanTag: "CLAN" }),
    ];
    for (const c of quadsClients) quadsGame.joinClient(c);
    startGame(quadsGame);

    expect(quadsClients.slice(0, 4).every((c) => !c.spectator)).toBe(true);
    expect(quadsClients[4].spectator).toBe(true);

    // Trios: team size = 3
    const triosGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Trios,
      },
    });
    const triosClients = [
      makeClient({ clientID: cid("t1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("t2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("t3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("t4"), clanTag: "CLAN" }),
    ];
    for (const c of triosClients) triosGame.joinClient(c);
    startGame(triosGame);

    expect(triosClients.slice(0, 3).every((c) => !c.spectator)).toBe(true);
    expect(triosClients[3].spectator).toBe(true);

    // Duos: team size = 2
    const duosGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Duos,
      },
    });
    const duosClients = [
      makeClient({ clientID: cid("d1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("d2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("d3"), clanTag: "CLAN" }),
    ];
    for (const c of duosClients) duosGame.joinClient(c);
    startGame(duosGame);

    expect(duosClients.slice(0, 2).every((c) => !c.spectator)).toBe(true);
    expect(duosClients[2].spectator).toBe(true);
  });

  test("Variable player size with nations accounts for nation slider count", () => {
    // 5 clan players with 201 nations in 2 teams -> capacity ceil((5+201)/2) = 103 -> none converted
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: 201,
      },
    });
    const clients = [
      makeClient({ clientID: cid("n1"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("n2"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("n3"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("n4"), clanTag: "CLAN" }),
      makeClient({ clientID: cid("n5"), clanTag: "CLAN" }),
    ];
    for (const c of clients) game.joinClient(c);
    startGame(game);

    for (const c of clients) {
      expect(c.spectator).toBe(false);
    }
  });

  test("Clan overflow accounts for default map nation count in variable team sizing", () => {
    // World map has 72 default nations.
    // Case A: 10 players in clan CLAN (total = 10 + 72 = 82):
    // maxTeamSize = ceil(82 / 2) = 41.
    // All 10 clan members should remain active players.
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "default",
        gameMap: GameMapType.World,
      },
    });
    const clients = Array.from({ length: 10 }, (_, i) =>
      makeClient({ clientID: cid(`d${i}`), clanTag: "CLAN" }),
    );
    for (const c of clients) game.joinClient(c);
    startGame(game);

    for (const c of clients) {
      expect(c.spectator).toBe(false);
    }

    // Case B: Map with 0 default nations (e.g. BaikalNukeWars) and 2 teams:
    // 5 clan members and 3 opposing players on BaikalNukeWars with 2 teams ->
    // total = 8. maxTeamSize = ceil(8 / 2) = 4.
    // First 4 fit, 5th is converted to spectator!
    const zeroNationsGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "default",
        gameMap: GameMapType.BaikalNukeWars,
      },
    });
    const clanClients = Array.from({ length: 5 }, (_, i) =>
      makeClient({ clientID: cid(`z${i}`), clanTag: "CLAN" }),
    );
    const otherClients = Array.from({ length: 3 }, (_, i) =>
      makeClient({ clientID: cid(`o${i}`), clanTag: "OTHER" }),
    );
    for (const c of [...clanClients, ...otherClients]) {
      zeroNationsGame.joinClient(c);
    }
    startGame(zeroNationsGame);

    expect(clanClients.slice(0, 4).every((c) => !c.spectator)).toBe(true);
    expect(clanClients[4].spectator).toBe(true);
    expect(otherClients.every((c) => !c.spectator)).toBe(true);
  });

  test("disableClanTags exempts clan members from conversion, while anonymizeNames still converts overflow", async () => {
    const disabledClanTagsGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        disableClanTags: true,
      },
    });
    const clientsA = Array.from({ length: 5 }, (_, i) =>
      makeClient({ clientID: cid(`a${i}`), clanTag: "CLAN" }),
    );
    const opponentsA = Array.from({ length: 3 }, (_, i) =>
      makeClient({ clientID: cid(`oa${i}`), clanTag: "OTHER" }),
    );
    for (const c of [...clientsA, ...opponentsA]) {
      disabledClanTagsGame.joinClient(c);
    }
    startGame(disabledClanTagsGame);
    expect(clientsA.every((c) => !c.spectator)).toBe(true);

    const anonymizeGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: true,
      },
    });
    const clientsB = Array.from({ length: 5 }, (_, i) =>
      makeClient({ clientID: cid(`b${i}`), clanTag: "CLAN" }),
    );
    const opponentsB = Array.from({ length: 3 }, (_, i) =>
      makeClient({ clientID: cid(`ob${i}`), clanTag: "OTHER" }),
    );
    for (const c of [...clientsB, ...opponentsB]) {
      anonymizeGame.joinClient(c);
    }
    await mockWsOf(clientsB[0]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 1 },
    });
    await mockWsOf(clientsB[4]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 2 },
    });

    startGame(anonymizeGame);
    expect(clientsB.slice(0, 4).every((c) => !c.spectator)).toBe(true);
    expect(clientsB[4].spectator).toBe(true);
    expect(opponentsB.every((c) => !c.spectator)).toBe(true);

    const startMsg = mockWsOf(clientsB[0])
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();
    const ctx = createGameWireContext(startMsg!.gameStartInfo.players);
    vi.advanceTimersByTime(TURN_MS);
    const turn = mockWsOf(clientsB[0])
      .sent(ctx)
      .find((m) => m.type === "turn");
    expect(turn?.type).toBe("turn");
    if (turn?.type !== "turn") return;
    const intentClientIDs = turn.turn.intents.map((i) => i.clientID);
    expect(intentClientIDs).toContain(cid("b0"));
    expect(intentClientIDs).not.toContain(cid("b4"));
  });

  test("Small roster Quads dynamically caps team size below 4", () => {
    // 9 players on BaikalNukeWars (0 nations) with Quads:
    // Math.ceil(9 / 4) = 3 teams. maxTeamSize = Math.ceil(9 / 3) = 3 (< 4).
    // Clan of 4 gets 1 member benched to spectator.
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Quads,
        nations: "default",
        gameMap: GameMapType.BaikalNukeWars,
      },
    });
    const clanClients = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`q${i}`), clanTag: "CLAN" }),
    );
    const soloClients = Array.from({ length: 5 }, (_, i) =>
      makeClient({ clientID: cid(`s${i}`) }),
    );
    for (const c of [...clanClients, ...soloClients]) game.joinClient(c);
    startGame(game);

    expect(clanClients.slice(0, 3).every((c) => !c.spectator)).toBe(true);
    expect(clanClients[3].spectator).toBe(true);
    expect(soloClients.every((c) => !c.spectator)).toBe(true);
  });

  test("Auto-promotes earliest clan_overflow spectator when solo players join or clanmates leave", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({ clientID: cid("ap1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("ap2"), clanTag: "CLAN" });
    const c3 = makeClient({ clientID: cid("ap3"), clanTag: "CLAN" });
    const s1 = makeClient({ clientID: cid("aps1") });
    const s2 = makeClient({ clientID: cid("aps2") });

    // c1 plays; c2 and c3 immediately become clan_overflow spectators.
    game.joinClient(c1);
    game.joinClient(c2);
    game.joinClient(c3);
    expect(c1.spectator).toBe(false);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");
    expect(game.numPlayers()).toBe(1);

    // Solo s1 joins -> total can reach 3 (maxTeamSize = 2), so earliest
    // overflow spectator (c2) is auto-promoted while c3 remains spectating.
    game.joinClient(s1);
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");
    expect(game.numPlayers()).toBe(3);

    // Clanmate c1 leaves -> c3 is immediately auto-promoted to take the clan slot.
    await mockWsOf(c1).trigger("close");
    expect(c2.spectator).toBe(false);
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();
    expect(game.numPlayers()).toBe(3);

    // Another solo joins without disturbing playing clients.
    game.joinClient(s2);
    expect(game.numPlayers()).toBe(4);
  });

  test("Blocks manual un-spectate for clan_overflow spectators and emits clanOverflowBlocked only to them", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({ clientID: cid("cl1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("cl2"), clanTag: "CLAN" });
    const vol = makeClient({
      clientID: cid("clv"),
      clanTag: "OTHER",
      spectator: true,
    });
    const s1 = makeClient({ clientID: cid("cls1") });

    game.joinClient(c1);
    game.joinClient(vol);
    game.joinClient(c2);

    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
    expect(vol.spectatorReason).toBe("voluntary");

    const latestLobbyInfo = (client: typeof c1) => {
      const msgs = mockWsOf(client)
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
      return msgs[msgs.length - 1];
    };

    // Only c2 receives clanOverflowBlocked: true immediately; advance 1s for existing clients' interval tick.
    expect(latestLobbyInfo(c2)?.clanOverflowBlocked).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(latestLobbyInfo(c1)?.clanOverflowBlocked).toBeUndefined();
    expect(latestLobbyInfo(vol)?.clanOverflowBlocked).toBeUndefined();

    // Shared lobby.clients reflects spectator status without leaking clanOverflowBlocked.
    const c2Entry = latestLobbyInfo(c1)?.lobby.clients?.find(
      (x) => x.clientID === cid("cl2"),
    );
    expect(c2Entry?.spectator).toBe(true);

    // c2 attempting to click Play is silently refused.
    await mockWsOf(c2).emit({ type: "spectate", spectator: false });
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    // Once solo s1 joins, c2 is auto-promoted and clanOverflowBlocked clears.
    game.joinClient(s1);
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
    expect(latestLobbyInfo(c2)?.clanOverflowBlocked).toBeUndefined();
  });

  test("Voluntary spectators stay unpromoted when slots open and still respect clan caps when clicking Play", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({ clientID: cid("vl1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("vl2"), clanTag: "CLAN" });
    const c3 = makeClient({ clientID: cid("vl3"), clanTag: "CLAN" });
    const s1 = makeClient({ clientID: cid("vls1") });
    const s2 = makeClient({ clientID: cid("vls2") });

    game.joinClient(c1);
    game.joinClient(s1);
    // 2 players (c1 CLAN, s1 solo): maxTeamSize = 1 -> c2 fits only if 3 players (ceil(3/2)=2).
    game.joinClient(c2);
    expect(c2.spectator).toBe(false);

    // c2 voluntarily switches to spectator; c3 (joined after) joins and takes the seat.
    await mockWsOf(c2).emit({ type: "spectate", spectator: true });
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("voluntary");

    game.joinClient(c3);
    expect(c3.spectator).toBe(false);

    // Another solo joins, raising capacity -> voluntary spectator c2 is NOT auto-promoted.
    game.joinClient(s2);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("voluntary");

    // A voluntary clan spectator who clicks Play when their clan is already at cap
    // is reconciled against the clan cap immediately.
    const c4Vol = makeClient({
      clientID: cid("vl4"),
      clanTag: "CLAN",
      spectator: true,
    });
    game.joinClient(c4Vol);
    // Currently playing: c1, c3 (2 CLAN) + s1, s2 (2 solo) = 4 (maxTeamSize = 2).
    // c4Vol clicking Play makes 3 CLAN + 2 solo = 5 -> maxTeamSize = 3 -> fits!
    // Add one more voluntary clan spectator c5Vol to exceed cap (4 CLAN + 2 solo = 6, maxTeamSize = 3).
    const c5Vol = makeClient({
      clientID: cid("vl5"),
      clanTag: "CLAN",
      spectator: true,
    });
    game.joinClient(c5Vol);

    await mockWsOf(c4Vol).emit({ type: "spectate", spectator: false });
    expect(c4Vol.spectator).toBe(false);
    expect(c4Vol.spectatorReason).toBeNull();

    await mockWsOf(c5Vol).emit({ type: "spectate", spectator: false });
    expect(c5Vol.spectator).toBe(true);
    expect(c5Vol.spectatorReason).toBe("clan_overflow");
  });

  test("Fixed-point stability when maxPlayers, allowlist/trust gates, and clan caps interact", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Public,
        gameMode: GameMode.Team,
        playerTeams: Duos,
        nations: "disabled",
        maxPlayers: 4,
      },
    });

    const c1 = makeClient({
      clientID: cid("mp1"),
      publicId: "mp1-pub",
      clanTag: "CLAN",
      trusted: true,
    });
    const c2 = makeClient({
      clientID: cid("mp2"),
      publicId: "mp2-pub",
      clanTag: "CLAN",
      trusted: false,
    });
    const c3 = makeClient({
      clientID: cid("mp3"),
      publicId: "mp3-pub",
      clanTag: "CLAN",
      trusted: true,
    });
    const s1 = makeClient({ clientID: cid("mps1"), trusted: true });
    const s2 = makeClient({ clientID: cid("mps2"), trusted: true });
    const s3 = makeClient({ clientID: cid("mps3"), trusted: true });

    // c1 plays; c2 and c3 overflow to spectators and do NOT inflate playerCount().
    game.joinClient(c1);
    game.joinClient(c2);
    game.joinClient(c3);
    expect(game.numPlayers()).toBe(1);

    // Enable trusted gate before s1 joins: untrusted c2 must be skipped in favor of trusted c3!
    game.updateGameConfig({ trusted: true });
    expect(game.joinClient(s1)).toBe("joined");
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();
    expect(game.numPlayers()).toBe(3);

    // s2 takes the 4th seat (reaching maxPlayers = 4); a 5th non-spectator is rejected.
    expect(game.joinClient(s2)).toBe("joined");
    expect(game.numPlayers()).toBe(4);
    expect(game.joinClient(s3)).toBe("rejected");

    // Switching to FFA while at maxPlayers never exceeds maxPlayers AND clears
    // clanOverflowBlocked immediately (no clan teams in FFA); raising maxPlayers
    // promotes c2 only once trust gate allows it.
    game.updateGameConfig({ gameMode: GameMode.FFA });
    expect(game.numPlayers()).toBe(4);
    expect(c2.spectator).toBe(true);
    const c2FfaInfos = mockWsOf(c2)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(
      c2FfaInfos[c2FfaInfos.length - 1]?.clanOverflowBlocked,
    ).toBeUndefined();

    game.updateGameConfig({ trusted: false, maxPlayers: 5 });
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
    expect(game.numPlayers()).toBe(5);
  });

  test("Config changes and matchmaking pins trigger live clan-overflow reconciliation", () => {
    const game = makeGame({
      matchmakingTeams: [[], []],
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({
      clientID: cid("uc1"),
      publicId: "uc1-pub",
      clanTag: "CLAN",
    });
    const c2 = makeClient({
      clientID: cid("uc2"),
      publicId: "uc2-pub",
      clanTag: "CLAN",
    });
    const c3 = makeClient({
      clientID: cid("uc3"),
      publicId: "uc3-pub",
      clanTag: "CLAN",
    });

    game.joinClient(c1);
    game.joinClient(c2);
    game.joinClient(c3);
    expect(c1.spectator).toBe(false);
    expect(c2.spectator).toBe(true);
    expect(c3.spectator).toBe(true);

    // Pinning c2 to team 1 exempts c2 from clan overflow and auto-promotes c2.
    expect(game.addMatchmakingPin("uc2-pub", 1).ok).toBe(true);
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
    // 2 CLAN unpinned (c1, c3) + 1 pinned (c2) = 3 total -> maxTeamSize = 2,
    // so c3 also fits on the emptiest team alongside c1!
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();

    // Increasing team count to 3 shrinks maxTeamSize from 2 to 1 -> c3 demoted live.
    game.updateGameConfig({ playerTeams: 3 });
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");

    // Adding nations widens maxTeamSize -> c3 is immediately promoted back to player.
    game.updateGameConfig({ nations: 10 });
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();

    // Disabling nations re-demotes c3, and switching to FFA promotes c3 immediately.
    game.updateGameConfig({ nations: "disabled" });
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");

    game.updateGameConfig({ gameMode: GameMode.FFA });
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();
  });

  test("anonymizeNames runs identical live reconciliation while keeping clanTag null in lobby_info", () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: true,
      },
    });

    const c1 = makeClient({ clientID: cid("an1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("an2"), clanTag: "CLAN" });
    const s1 = makeClient({ clientID: cid("ans1") });

    game.joinClient(c1);
    game.joinClient(c2);

    // c2 is converted live even with anonymizeNames enabled.
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
    vi.advanceTimersByTime(1_000);

    const c1Infos = mockWsOf(c1)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    const c2Infos = mockWsOf(c2)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    const lastC1 = c1Infos[c1Infos.length - 1];
    const lastC2 = c2Infos[c2Infos.length - 1];

    expect(lastC2.clanOverflowBlocked).toBe(true);
    expect(lastC1.clanOverflowBlocked).toBeUndefined();
    // c1 sees c2 anonymized (clanTag null) and flagged as spectator.
    const c2FromC1 = lastC1.lobby.clients?.find(
      (x) => x.clientID === cid("an2"),
    );
    expect(c2FromC1?.spectator).toBe(true);
    expect(c2FromC1?.clanTag).toBeNull();

    // Solo join auto-promotes c2 and clears clanOverflowBlocked.
    game.joinClient(s1);
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
  });

  test("Non-monotonic Quads boundary terminates cleanly without oscillation", () => {
    // 8 players in Quads (0 nations) -> 2 teams of 4 (maxTeamSize = 4).
    // 9 players -> 3 teams of 3 (maxTeamSize = 3).
    // Promoting a 9th player who would shrink maxTeamSize to 3 and kick a clan
    // member must roll back rather than oscillate.
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Quads,
        nations: "default",
        gameMap: GameMapType.BaikalNukeWars,
      },
    });

    const clanA = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`qda${i}`), clanTag: "CLANA" }),
    );
    const clanB = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`qdb${i}`), clanTag: "CLANB" }),
    );
    const solo = makeClient({ clientID: cid("qds0") });

    for (const c of [...clanA, ...clanB]) game.joinClient(c);
    // 8 playing (4 CLANA + 4 CLANB), all fit in 2 teams of 4.
    expect(game.numPlayers()).toBe(8);

    // 9th player (solo) joins -> total 9 -> maxTeamSize drops to 3 ->
    // 4th member of both clans demoted -> 7 playing (3 CLANA + 3 CLANB + 1 solo),
    // maxTeamSize = ceil(7/2) = 4 -> earliest overflow (qda3) promotes to 8
    // (4 CLANA + 3 CLANB + 1 solo, maxTeamSize = 4); qdb3 cannot promote without
    // pushing total to 9 (maxTeamSize = 3), so loop settles cleanly at 8!
    game.joinClient(solo);
    expect(game.numPlayers()).toBe(8);
    expect(clanA.every((c) => !c.spectator)).toBe(true);
    expect(clanB.slice(0, 3).every((c) => !c.spectator)).toBe(true);
    expect(clanB[3].spectator).toBe(true);
    expect(clanB[3].spectatorReason).toBe("clan_overflow");
    expect(solo.spectator).toBe(false);

    // 10th player (solo2) joins -> at 9 playing maxTeamSize dips to 3 (demoting
    // qda3), then batch promotion sees that seating [qda3, qdb3] together reaches
    // 10 playing (3 teams, maxTeamSize = ceil(10/3) = 4) -> all 10 play!
    const solo2 = makeClient({ clientID: cid("qds1") });
    game.joinClient(solo2);
    expect(game.numPlayers()).toBe(10);
    expect(clanA.every((c) => !c.spectator)).toBe(true);
    expect(clanB.every((c) => !c.spectator)).toBe(true);
    expect(solo2.spectator).toBe(false);
  });

  test("Multi-team lobbies batch-promote waiting clan pairs across capacity thresholds and respect maxPlayers", () => {
    // 3 teams, 0 nations: N=1..3 -> maxTeamSize=1; N=4 -> maxTeamSize=2.
    // Two clans of 2 joining sequentially must all end up playing (N=4),
    // not stuck at N=2 with two overflow spectators.
    const game3 = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 3,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("m3a1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("m3a2"), clanTag: "AAA" });
    const b1 = makeClient({ clientID: cid("m3b1"), clanTag: "BBB" });
    const b2 = makeClient({ clientID: cid("m3b2"), clanTag: "BBB" });

    game3.joinClient(a1);
    game3.joinClient(a2);
    expect(a2.spectator).toBe(true);
    game3.joinClient(b1);
    expect(game3.numPlayers()).toBe(2);
    game3.joinClient(b2);
    expect(game3.numPlayers()).toBe(4);
    expect([a1, a2, b1, b2].every((c) => !c.spectator)).toBe(true);

    // 3 teams with maxPlayers=4 and an extra AAA overflow spectator:
    // seated [a1, b1], waiting [a2, a3, b2] -> drops a3 (clan overflow),
    // batch-promotes [a2, b2] to hit maxPlayers=4 cleanly.
    const gameCap = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 3,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const cA1 = makeClient({ clientID: cid("mc1"), clanTag: "AAA" });
    const cA2 = makeClient({ clientID: cid("mc2"), clanTag: "AAA" });
    const cA3 = makeClient({ clientID: cid("mc3"), clanTag: "AAA" });
    const cB1 = makeClient({ clientID: cid("mc4"), clanTag: "BBB" });
    const cB2 = makeClient({ clientID: cid("mc5"), clanTag: "BBB" });
    for (const c of [cA1, cA2, cA3, cB1, cB2]) gameCap.joinClient(c);
    expect(gameCap.numPlayers()).toBe(4);
    expect(cA1.spectator).toBe(false);
    expect(cA2.spectator).toBe(false);
    expect(cB1.spectator).toBe(false);
    expect(cB2.spectator).toBe(false);
    expect(cA3.spectator).toBe(true);
    expect(cA3.spectatorReason).toBe("clan_overflow");

    // 2 teams with maxPlayers=4: seated [dA1, dB1] (2), waiting [dA2, dA3, dB2] (3).
    // Batch pass trims dB2 (5 > 4) then dA3 (clan cap 2 at N=4), landing at 3 seated
    // [dA1, dA2, dB1]; greedy fallback then skips clan-full dA3 and promotes dB2 to 4!
    const gameFallback = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 4,
        nations: "disabled",
      },
    });
    const dA1 = makeClient({ clientID: cid("fb1"), clanTag: "AAA" });
    const dA2 = makeClient({ clientID: cid("fb2"), clanTag: "AAA" });
    const dA3 = makeClient({ clientID: cid("fb3"), clanTag: "AAA" });
    const dB1 = makeClient({ clientID: cid("fb4"), clanTag: "BBB" });
    const dB2 = makeClient({ clientID: cid("fb5"), clanTag: "BBB" });
    for (const c of [dA1, dA2, dA3, dB1, dB2]) gameFallback.joinClient(c);
    // In 4 teams (0 nations), N=5 has maxTeamSize=2 -> dA1, dA2, dB1, dB2 play, dA3 spectates.
    // Switching to 6 teams shrinks maxTeamSize to 1 -> dA2, dA3, dB2 are all clan_overflow!
    gameFallback.updateGameConfig({ playerTeams: 6 });
    expect(gameFallback.numPlayers()).toBe(2);
    expect([dA2, dA3, dB2].every((c) => c.spectator)).toBe(true);

    gameFallback.updateGameConfig({ playerTeams: 2, maxPlayers: 4 });
    expect(gameFallback.numPlayers()).toBe(4);
    expect(dA1.spectator).toBe(false);
    expect(dA2.spectator).toBe(false);
    expect(dB1.spectator).toBe(false);
    expect(dB2.spectator).toBe(false);
    expect(dA3.spectator).toBe(true);
    expect(dA3.spectatorReason).toBe("clan_overflow");
  });

  test("rejoinClient clanTag updates reconcile overflow and clear clanOverflowBlocked when tag removed at maxPlayers", () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });

    const c1 = makeClient({
      clientID: cid("rj1"),
      persistentID: "p-rj1",
      clanTag: "CLAN",
    });
    const c2 = makeClient({
      clientID: cid("rj2"),
      persistentID: "p-rj2",
      clanTag: "CLAN",
    });
    const c3 = makeClient({
      clientID: cid("rj3"),
      persistentID: "p-rj3",
      clanTag: "CLAN",
    });
    const s1 = makeClient({ clientID: cid("rjs1"), persistentID: "p-rjs1" });
    const s2 = makeClient({ clientID: cid("rjs2"), persistentID: "p-rjs2" });

    game.joinClient(c1);
    game.joinClient(c2);
    // c2 is clan_overflow; removing c2's clanTag on rejoin promotes c2 immediately.
    expect(c2.spectator).toBe(true);
    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-rj2", 0, {
        username: "SoloC2",
        clanTag: null,
      }),
    ).toBe(true);
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();

    // Playing client c2 rejoining with CLAN tag when CLAN is at cap gets demoted live.
    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-rj2", 0, {
        username: "[CLAN] C2",
        clanTag: "CLAN",
      }),
    ).toBe(true);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    // Fill lobby to maxPlayers=4 (c1, c2, s1, s2 playing; c3 clan_overflow).
    game.joinClient(c3);
    game.joinClient(s1);
    game.joinClient(s2);
    expect(game.numPlayers()).toBe(4);
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");

    // c3 removes clanTag while at maxPlayers: cannot exceed maxPlayers, but
    // clanOverflowBlocked must clear immediately on lobby_info!
    const freshWs = makeMockWs();
    expect(
      game.rejoinClient(freshWs as unknown as WebSocket, "p-rj3", 0, {
        username: "SoloC3",
        clanTag: null,
      }),
    ).toBe(true);
    expect(game.numPlayers()).toBe(4);
    expect(c3.spectator).toBe(true);
    const c3Infos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(c3Infos.length).toBeGreaterThan(0);
    expect(c3Infos[c3Infos.length - 1]?.clanOverflowBlocked).toBeUndefined();
  });

  test("kickClient and pruneStaleClients auto-promote earliest clan_overflow spectator", () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({ clientID: cid("kp1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("kp2"), clanTag: "CLAN" });
    const c3 = makeClient({ clientID: cid("kp3"), clanTag: "CLAN" });
    game.joinClient(c1);
    game.joinClient(c2);
    game.joinClient(c3);
    expect(c1.spectator).toBe(false);
    expect(c2.spectator).toBe(true);
    expect(c3.spectator).toBe(true);

    // Kicking seated c1 promotes earliest overflow spectator c2.
    game.kickClient(cid("kp1"));
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();
    expect(c3.spectator).toBe(true);

    // Stale-pruning seated c2 promotes c3.
    vi.advanceTimersByTime(61_000);
    c3.lastPing = Date.now();
    game.pruneStaleClients();
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();
  });

  test("poolTargetForClient blocks auto-promotion for clan_overflow spectators routed elsewhere", () => {
    const here = cid("game");
    const poolId = "pool-overflow";
    const siblings = [here, "bbbb2222", "cccc3333", "dddd4444"];
    const pool: PoolConfig = { id: poolId, siblings };
    const findPublicIdFor = (targetIdx: number): string => {
      for (let i = 0; i < 10_000; i++) {
        const candidate = `pool-pub-${i}`;
        if (
          poolIndexFor(`${poolId}:${candidate}`, siblings.length) === targetIdx
        )
          return candidate;
      }
      throw new Error("no matching publicId");
    };
    const stays = findPublicIdFor(0);
    const moves = findPublicIdFor(2);

    // Admit `moves` initially via allowedPublicIds override, then remove allowlist
    // so poolTargetForClient(moves) points at another sibling.
    const game = makeGame({
      id: here,
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        pool,
        allowedPublicIds: [stays, moves],
      },
    });

    const c1 = makeClient({
      clientID: cid("pl1"),
      publicId: stays,
      clanTag: "CLAN",
    });
    const c2 = makeClient({
      clientID: cid("pl2"),
      publicId: moves,
      clanTag: "CLAN",
    });
    const c3 = makeClient({
      clientID: cid("pl3"),
      publicId: stays,
      clanTag: "CLAN",
    });
    const s1 = makeClient({ clientID: cid("pls1"), publicId: stays });

    expect(game.joinClient(c1)).toBe("joined");
    expect(game.joinClient(c2)).toBe("joined");
    expect(game.joinClient(c3)).toBe("joined");
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
    expect(c3.spectator).toBe(true);
    expect(c3.spectatorReason).toBe("clan_overflow");

    // Lift allowlist -> c2 is now routed elsewhere by the pool, while c3 stays here.
    game.updateGameConfig({ allowedPublicIds: [] });
    expect(game.joinClient(s1)).toBe("joined");
    expect(c2.spectator).toBe(true);
    expect(c3.spectator).toBe(false);
    expect(c3.spectatorReason).toBeNull();
  });

  test("Only net clan-overflow demotions emit spectator conversion logs", async () => {
    const childLog = createLogger({ silent: true });
    const infoSpy = vi.spyOn(childLog, "info");
    const rootLog = createLogger({ silent: true });
    vi.spyOn(rootLog, "child").mockReturnValue(childLog);

    const baseConfig = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Quads,
        nations: "default",
        gameMap: GameMapType.BaikalNukeWars,
      },
    }).gameConfig;

    const game = new GameServer({
      id: cid("logq"),
      log: rootLog,
      createdAt: Date.now(),
      gameConfig: baseConfig,
    });

    const clanA = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`lqa${i}`), clanTag: "CLANA" }),
    );
    const clanB = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`lqb${i}`), clanTag: "CLANB" }),
    );
    for (const c of [...clanA, ...clanB]) game.joinClient(c);
    expect(game.numPlayers()).toBe(8);

    const demotionLogs = (): readonly (readonly unknown[])[] => {
      const calls: readonly (readonly unknown[])[] = infoSpy.mock.calls;
      return calls.filter(
        ([msg]) => msg === "Converted clan overflow player to spectator",
      );
    };

    // Clear logs from the initial ramp-up (lqa1..lqa3 overflowed before clanB joined).
    infoSpy.mockClear();

    // Queue spawn intents for both lqa3 (transiently demoted) and lqb3 (net demoted).
    await mockWsOf(clanA[3]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 10 },
    });
    await mockWsOf(clanB[3]).emit({
      type: "intent",
      intent: { type: "spawn", tile: 11 },
    });

    // 9th player (solo) joins: lqa3 is transiently demoted then immediately
    // re-promoted, while lqb3 is the only net demotion.
    game.joinClient(makeClient({ clientID: cid("lqs0") }));
    expect(demotionLogs()).toHaveLength(1);
    expect(demotionLogs()[0][1]).toEqual({
      clientID: cid("lqb3"),
      clanTag: "CLANB",
    });

    infoSpy.mockClear();

    // 10th player (solo2) joins: lqa3 is transiently demoted then batch-promoted
    // with lqb3 to reach 10 playing; zero net demotions must be logged.
    game.joinClient(makeClient({ clientID: cid("lqs1") }));
    expect(game.numPlayers()).toBe(10);
    expect(demotionLogs()).toHaveLength(0);

    // Transiently demoted lqa3 keeps its queued spawn intent, while net-demoted
    // lqb3's pre-demotion spawn intent was pruned.
    startGame(game);
    const startMsg = mockWsOf(clanA[0])
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();
    const ctx = createGameWireContext(startMsg!.gameStartInfo.players);
    vi.advanceTimersByTime(TURN_MS);
    const turn = mockWsOf(clanA[0])
      .sent(ctx)
      .find((m) => m.type === "turn");
    expect(turn?.type).toBe("turn");
    if (turn?.type !== "turn") return;
    const spawnClientIDs = turn.turn.intents
      .filter((i) => i.type === "spawn")
      .map((i) => i.clientID);
    expect(spawnClientIDs).toContain(cid("lqa3"));
    expect(spawnClientIDs).not.toContain(cid("lqb3"));
  });

  test("joinClient and rejoinClient broadcast lobby_info once and only after attach/gatekeeper", () => {
    const gatekeeperJoined = vi.fn();
    const gatekeeper: Gatekeeper = {
      matchOpened(ctx) {
        const inner = noopGatekeeper.matchOpened(ctx);
        return {
          ...inner,
          clientJoined(client) {
            gatekeeperJoined(client.clientID);
            inner.clientJoined(client);
          },
        };
      },
    };

    const baseConfig = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    }).gameConfig;

    const game = new GameServer(
      {
        id: cid("ord1"),
        log: createLogger({ silent: true }),
        createdAt: Date.now(),
        gameConfig: baseConfig,
      },
      { gatekeeper },
    );

    const c1 = makeClient({
      clientID: cid("oc1"),
      persistentID: "p-oc1",
      clanTag: "CLAN",
    });
    const c2 = makeClient({
      clientID: cid("oc2"),
      persistentID: "p-oc2",
      clanTag: "CLAN",
    });

    game.joinClient(c1);

    const c2OnSpy = vi.spyOn(c2.ws, "on");
    let disconnectedAtSend: boolean | undefined;
    const c2SendSpy = mockWsOf(c2).send;
    type SendFn = (data: unknown) => void;
    const origSend = c2SendSpy.getMockImplementation() as SendFn | undefined;
    c2SendSpy.mockImplementation((data: unknown) => {
      disconnectedAtSend ??= game.isClientDisconnected(cid("oc2"));
      origSend?.(data);
    });
    gatekeeperJoined.mockClear();

    game.joinClient(c2);

    const c2LobbyInfos = mockWsOf(c2)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(c2LobbyInfos).toHaveLength(1);
    expect(c2LobbyInfos[0].clanOverflowBlocked).toBe(true);
    expect(disconnectedAtSend).toBe(false);
    expect(gatekeeperJoined).toHaveBeenCalledWith(cid("oc2"));
    expect(gatekeeperJoined.mock.invocationCallOrder[0]).toBeLessThan(
      c2SendSpy.mock.invocationCallOrder[0],
    );
    expect(c2OnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      c2SendSpy.mock.invocationCallOrder[0],
    );

    // Rejoining while lobbyInfoIntervalId !== null with a clanTag removal
    // changes state (promotes c2) — must send ONE lobby_info frame, after attach.
    const activeRejoinWs = makeMockWs();
    const activeOnSpy = vi.spyOn(activeRejoinWs, "on");
    const activeSendSpy = vi.spyOn(activeRejoinWs, "send");
    expect(
      game.rejoinClient(activeRejoinWs as unknown as WebSocket, "p-oc2", 0, {
        username: "SoloC2",
        clanTag: null,
      }),
    ).toBe(true);
    const activeRejoinInfos = activeRejoinWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(activeRejoinInfos).toHaveLength(1);
    expect(activeRejoinInfos[0].clanOverflowBlocked).toBeUndefined();
    expect(activeOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      activeSendSpy.mock.invocationCallOrder[0],
    );

    // Re-add CLAN tag so c2 returns to clan_overflow before pruning both clients.
    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-oc2", 0, {
        username: "[CLAN] C2",
        clanTag: "CLAN",
      }),
    ).toBe(true);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    // Prune both clients and tick the lobby broadcast interval so it stops
    // (lobbyInfoIntervalId === null) while c2 stays a clan_overflow spectator.
    vi.advanceTimersByTime(61_000);
    game.pruneStaleClients();
    vi.advanceTimersByTime(1_000);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    // Rejoining into the empty lobby promotes c2 (state changed) and restarts
    // the broadcast loop — must send only ONE lobby_info frame, after attach.
    const freshWs = makeMockWs();
    const freshOnSpy = vi.spyOn(freshWs, "on");
    const freshSendSpy = vi.spyOn(freshWs, "send");

    expect(game.rejoinClient(freshWs as unknown as WebSocket, "p-oc2", 0)).toBe(
      true,
    );
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();

    const rejoinInfos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(rejoinInfos).toHaveLength(1);
    expect(rejoinInfos[0].clanOverflowBlocked).toBeUndefined();
    expect(freshOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      freshSendSpy.mock.invocationCallOrder[0],
    );

    // Periodic lobby_info interval restarted cleanly after empty-lobby rejoin.
    vi.advanceTimersByTime(1_000);
    const afterTickInfos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(afterTickInfos).toHaveLength(2);
  });

  test("prestart empty-lobby rejoin freezes seats while broadcasting lobby_info once after attach and restarting interval", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({
      clientID: cid("ps1"),
      persistentID: "p-ps1",
      clanTag: "CLAN",
    });
    const c2 = makeClient({
      clientID: cid("ps2"),
      persistentID: "p-ps2",
      clanTag: "CLAN",
    });

    game.joinClient(c1);
    game.joinClient(c2);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    // Enter prestart, then drop both sockets (reconnect mappings stay alive
    // during prestart and seats remain frozen).
    game.prestart();
    await mockWsOf(c1).trigger("close");
    await mockWsOf(c2).trigger("close");
    // Advance 1s so the lobby_info broadcast interval stops on empty roster.
    vi.advanceTimersByTime(1_000);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    const freshWs = makeMockWs();
    const freshOnSpy = vi.spyOn(freshWs, "on");
    const freshSendSpy = vi.spyOn(freshWs, "send");

    expect(game.rejoinClient(freshWs as unknown as WebSocket, "p-ps2", 0)).toBe(
      true,
    );
    // Fix 4: c2 stays clan_overflow during prestart (cannot steal c1's seat).
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    const rejoinInfos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(rejoinInfos).toHaveLength(1);
    expect(rejoinInfos[0].clanOverflowBlocked).toBe(true);
    expect(freshOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      freshSendSpy.mock.invocationCallOrder[0],
    );

    vi.advanceTimersByTime(1_000);
    const afterTickInfos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(afterTickInfos).toHaveLength(2);

    // c1 reconnects and starts the game: c1 plays, c2 remains spectator.
    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-ps1", 0),
    ).toBe(true);
    startGame(game);
    expect(c1.spectator).toBe(false);
    expect(c2.spectator).toBe(true);
  });

  test("Fix 1: spectator host can send lobby control intents, non-host spectator is rejected, and toggle_pause is dropped at ingress", async () => {
    const game = makeGame({
      creatorPersistentID: "f1-host-pid",
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const host = makeClient({
      clientID: cid("f1h"),
      persistentID: "f1-host-pid",
      clanTag: "CLAN",
      spectator: true,
    });
    const p1 = makeClient({ clientID: cid("f1p1"), persistentID: "f1-p1-pid" });
    const otherSpec = makeClient({
      clientID: cid("f1s2"),
      persistentID: "f1-s2-pid",
      spectator: true,
    });

    game.joinClient(host);
    game.joinClient(p1);
    game.joinClient(otherSpec);

    // Non-host spectator is rejected by authorizeIntent.
    await mockWsOf(otherSpec).emit({
      type: "intent",
      intent: { type: "update_game_config", config: { nations: 99 } },
    });
    expect(game.gameConfig.nations).toBe("disabled");
    await mockWsOf(otherSpec).emit({
      type: "intent",
      intent: { type: "toggle_game_start_timer" },
    });
    expect(game.gameInfo().startsAt).toBeUndefined();

    // Spectator host succeeds on update_game_config, toggle_game_start_timer, kick_player.
    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "update_game_config", config: { nations: 5 } },
    });
    expect(game.gameConfig.nations).toBe(5);

    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "toggle_game_start_timer" },
    });
    expect(game.gameInfo().startsAt).toBeDefined();

    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "kick_player", targetClientID: cid("f1p1") },
    });
    expect(game.numPlayers()).toBe(0);
    expect(game.numClients()).toBe(2);

    // After start, spectator host's toggle_pause is dropped at SocketIngress.
    startGame(game);
    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "toggle_pause", paused: true },
    });
    expect(game.isPaused()).toBe(false);
  });

  test("Fix 2: voluntary spectator clicking Play bumps seatOrder to back and cannot displace seated clanmates or cut earlier waiters", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 3,
        nations: "disabled",
      },
    });

    const c1 = makeClient({ clientID: cid("f2c1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("f2c2"), clanTag: "CLAN" });
    const s1 = makeClient({ clientID: cid("f2s1") });
    const s2 = makeClient({ clientID: cid("f2s2") });
    const c3 = makeClient({ clientID: cid("f2c3"), clanTag: "CLAN" });
    const c4 = makeClient({ clientID: cid("f2c4"), clanTag: "CLAN" });

    game.joinClient(c1);
    game.joinClient(c2);
    game.joinClient(s1);
    game.joinClient(s2);
    expect([c1, c2, s1, s2].every((c) => !c.spectator)).toBe(true);

    // c1 voluntarily spectates; c3 joins and takes the CLAN seat; c4 waits in clan_overflow.
    await mockWsOf(c1).emit({ type: "spectate", spectator: true });
    expect(c1.spectatorReason).toBe("voluntary");
    game.joinClient(c3);
    expect(c3.spectator).toBe(false);
    game.joinClient(c4);
    expect(c4.spectator).toBe(true);
    expect(c4.spectatorReason).toBe("clan_overflow");

    // c1 clicks Play: seatOrder bumps behind c3 and c4, cannot displace c2/c3,
    // enters clan_overflow, and receives clanOverflowBlocked: true.
    await mockWsOf(c1).emit({ type: "spectate", spectator: false });
    expect(c2.spectator).toBe(false);
    expect(c3.spectator).toBe(false);
    expect(c1.spectator).toBe(true);
    expect(c1.spectatorReason).toBe("clan_overflow");
    const c1Infos = mockWsOf(c1)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(c1Infos[c1Infos.length - 1]?.clanOverflowBlocked).toBe(true);

    // When c2 leaves, earlier waiter c4 promotes ahead of c1.
    await mockWsOf(c2).trigger("close");
    expect(c4.spectator).toBe(false);
    expect(c4.spectatorReason).toBeNull();
    expect(c1.spectator).toBe(true);
    expect(c1.spectatorReason).toBe("clan_overflow");
  });

  test("Fix 3a & 3b: batch promotion falls back by clanTag and bounds candidates to available maxPlayers slots", () => {
    // Fix 3a: dropOneBatchCandidate falls back to matching clanTag in seatedCandidates
    // when kicks names an already-seated clanmate with higher seatOrder.
    const game3a = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 4,
        nations: "disabled",
      },
    });
    const a1 = makeClient({
      clientID: cid("f3a1"),
      clanTag: "AAA",
      trusted: true,
    });
    const a2 = makeClient({
      clientID: cid("f3a2"),
      clanTag: "AAA",
      trusted: false,
    });
    const c1 = makeClient({
      clientID: cid("f3c1"),
      clanTag: "CCC",
      trusted: true,
    });
    const c2 = makeClient({
      clientID: cid("f3c2"),
      clanTag: "CCC",
      trusted: false,
    });
    const s1 = makeClient({ clientID: cid("f3s1"), trusted: true });
    const a3 = makeClient({
      clientID: cid("f3a3"),
      clanTag: "AAA",
      trusted: true,
    });
    const s2 = makeClient({ clientID: cid("f3s2"), trusted: true });
    const s3 = makeClient({ clientID: cid("f3s3"), trusted: true });

    game3a.joinClient(a1);
    game3a.joinClient(a2);
    game3a.joinClient(c1);
    game3a.joinClient(c2);
    game3a.updateGameConfig({ trusted: true });
    game3a.joinClient(s1);
    game3a.joinClient(a3);
    game3a.joinClient(s2);
    game3a.joinClient(s3);
    // Seated: a1, c1, s1, s2, a3, s3 (N=6, maxTeamSize=2). Waiting: a2, c2.
    expect(a3.spectator).toBe(false);
    expect(a2.spectator).toBe(true);
    expect(c2.spectator).toBe(true);

    // Lifting trust gate runs batch promotion with seatedCandidates=[a2, c2];
    // kicks=[a3] (already seated), so fallback drops a2 (AAA) and promotes c2 (CCC).
    game3a.updateGameConfig({ trusted: false });
    expect(c2.spectator).toBe(false);
    expect(a3.spectator).toBe(false);
    expect(a2.spectator).toBe(true);
    expect(a2.spectatorReason).toBe("clan_overflow");

    // Fix 3b: maxPlayers bounding prevents late large clan from crowding out earlier waiters.
    const game3b = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 10,
        nations: "disabled",
      },
    });
    const e1 = makeClient({ clientID: cid("f3e1"), clanTag: "AAA" });
    const e2 = makeClient({ clientID: cid("f3e2"), clanTag: "BBB" });
    const e3 = makeClient({ clientID: cid("f3e3"), clanTag: "CCC" });
    const e4 = makeClient({ clientID: cid("f3e4"), clanTag: "DDD" });
    const wA = makeClient({ clientID: cid("f3wa"), clanTag: "AAA" });
    const wC = makeClient({ clientID: cid("f3wc"), clanTag: "CCC" });
    const lateB = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`f3b${i}`), clanTag: "BBB" }),
    );
    for (const c of [e1, e2, e3, e4, wA, wC, ...lateB]) {
      game3b.joinClient(c);
    }
    // Seated: e1..e4 (4, maxTeamSize=1 for N<=10). Waiting: wA, wC, b0..b3.
    expect(game3b.numPlayers()).toBe(4);

    game3b.updateGameConfig({ playerTeams: 3, maxPlayers: 6 });
    expect(game3b.numPlayers()).toBe(6);
    expect([e1, e2, e3, e4, wA, wC].every((c) => !c.spectator)).toBe(true);
    expect(lateB.every((c) => c.spectator)).toBe(true);
  });

  test("Fix 4: 3s reconnect grace restores seatOrder before expiry and drops after; voluntary spectator keeps no priority; prestart freezes seats", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });

    const c1 = makeClient({
      clientID: cid("g4c1"),
      persistentID: "p-g4c1",
      clanTag: "CLAN",
    });
    const s1 = makeClient({
      clientID: cid("g4s1"),
      persistentID: "p-g4s1",
    });
    const c2 = makeClient({
      clientID: cid("g4c2"),
      persistentID: "p-g4c2",
      clanTag: "CLAN",
    });
    const c3 = makeClient({
      clientID: cid("g4c3"),
      persistentID: "p-g4c3",
      clanTag: "CLAN",
    });
    const vol = makeClient({
      clientID: cid("g4v1"),
      persistentID: "p-g4v1",
      clanTag: "CLAN",
      spectator: true,
    });

    game.joinClient(c1); // seatOrder 1
    game.joinClient(s1); // seatOrder 2
    game.joinClient(c2); // seatOrder 3
    game.joinClient(c3); // seatOrder 4 (clan_overflow)
    game.joinClient(vol); // seatOrder 5 (voluntary)
    expect(c3.spectator).toBe(true);

    // Voluntary spectator disconnects and rejoins within 1s as non-spectator -> gets new seatOrder at back.
    await mockWsOf(vol).trigger("close");
    vi.advanceTimersByTime(500);
    const volBack = makeClient({
      clientID: cid("g4v2"),
      persistentID: "p-g4v1",
      clanTag: "CLAN",
    });
    game.joinClient(volBack);
    expect(volBack.seatOrder).toBeGreaterThan(c3.seatOrder);
    expect(volBack.spectator).toBe(true);

    // c1 disconnects (c3 promotes) and reconnects within < 3000ms -> restores seatOrder 1 and keeps seat over c3.
    await mockWsOf(c1).trigger("close");
    expect(c3.spectator).toBe(false);
    vi.advanceTimersByTime(2_000);
    const c1Back = makeClient({
      clientID: cid("g4c1b"),
      persistentID: "p-g4c1",
      clanTag: "CLAN",
    });
    game.joinClient(c1Back);
    expect(c1Back.seatOrder).toBe(1);
    expect(c1Back.spectator).toBe(false);
    expect(c3.spectator).toBe(true);

    // c1Back disconnects and waits > 3000ms -> grace expired, loses priority behind c3.
    await mockWsOf(c1Back).trigger("close");
    expect(c3.spectator).toBe(false);
    vi.advanceTimersByTime(3_001);
    const c1Late = makeClient({
      clientID: cid("g4c1c"),
      persistentID: "p-g4c1",
      clanTag: "CLAN",
    });
    game.joinClient(c1Late);
    expect(c1Late.seatOrder).toBeGreaterThan(c3.seatOrder);
    expect(c1Late.spectator).toBe(true);
    expect(c3.spectator).toBe(false);

    // Prestart Seat Freeze: maxPlayers=2 prevents maxPlayers+1 launch when a player disconnects during prestart,
    // freezes un-spectating, while still allowing genuinely open slots to fill and markFullIfAutoStarting.
    const preGame = makeGame({
      startsAt: Date.now() + 10_000,
      config: {
        gameType: GameType.Public,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    const p1 = makeClient({ clientID: cid("pf1"), persistentID: "p-pf1" });
    const p2 = makeClient({ clientID: cid("pf2"), persistentID: "p-pf2" });
    const p3 = makeClient({ clientID: cid("pf3"), persistentID: "p-pf3" });
    const spec = makeClient({
      clientID: cid("pfs"),
      persistentID: "p-pfs",
      spectator: true,
    });

    preGame.joinClient(p1);
    preGame.joinClient(p2);
    preGame.joinClient(spec);
    preGame.prestart();

    await mockWsOf(p1).trigger("close");
    expect(preGame.numPlayers()).toBe(2);
    expect(preGame.joinClient(p3)).toBe("rejected");
    await mockWsOf(spec).emit({ type: "spectate", spectator: false });
    expect(spec.spectator).toBe(true);

    // Open slot in prestart still fills and marks full.
    const openPreGame = makeGame({
      startsAt: Date.now() + 10_000,
      config: {
        gameType: GameType.Public,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    openPreGame.joinClient(makeClient({ clientID: cid("op1") }));
    openPreGame.prestart();
    expect(openPreGame.phase()).toBe(GamePhase.Active);
    expect(openPreGame.joinClient(makeClient({ clientID: cid("op2") }))).toBe(
      "joined",
    );
    expect(openPreGame.numPlayers()).toBe(2);
    expect(openPreGame.joinClient(makeClient({ clientID: cid("op3") }))).toBe(
      "rejected",
    );
  });

  test("Fix 5: projectedPlayerCountForMaxPlayers simulates batch promotion without mutating clients or broadcasting", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 6,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("pj1"), clanTag: "AAA" });
    const b1 = makeClient({ clientID: cid("pj2"), clanTag: "BBB" });
    const a2 = makeClient({ clientID: cid("pj3"), clanTag: "AAA" });
    const b2 = makeClient({ clientID: cid("pj4"), clanTag: "BBB" });

    // Join under 6 teams so a2, b2 wait in clan_overflow, then switch to 3 teams with maxPlayers=2.
    for (const c of [a1, b1, a2, b2]) game.joinClient(c);
    game.updateGameConfig({ playerTeams: 3, maxPlayers: 2 });
    expect(game.numPlayers()).toBe(2);
    expect(a2.spectator).toBe(true);
    expect(b2.spectator).toBe(true);

    const sentBefore = mockWsOf(a1).sent().length;
    expect(game.projectedPlayerCountForMaxPlayers(4)).toBe(4);
    expect(game.projectedPlayerCountForMaxPlayers(3)).toBe(2);
    // Real state and broadcasts untouched.
    expect(game.numPlayers()).toBe(2);
    expect(a2.spectator).toBe(true);
    expect(b2.spectator).toBe(true);
    expect(mockWsOf(a1).sent().length).toBe(sentBefore);
  });

  test("Fix 6: toggling disableClanTags promotes and re-demotes clan_overflow spectators live", () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const c1 = makeClient({ clientID: cid("f6c1"), clanTag: "CLAN" });
    const c2 = makeClient({ clientID: cid("f6c2"), clanTag: "CLAN" });
    game.joinClient(c1);
    game.joinClient(c2);
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    game.updateGameConfig({ disableClanTags: true });
    expect(c2.spectator).toBe(false);
    expect(c2.spectatorReason).toBeNull();

    game.updateGameConfig({ disableClanTags: false });
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");
  });

  test("Fix 7: lightweight clan kick helper matches assignTeamsLobbyPreview across configs and handles large queues synchronously", () => {
    const makePlayers = (
      game: GameServer,
      specs: { id: string; clan?: string; pin?: number }[],
    ) => {
      const clients = specs.map((s) =>
        makeClient({
          clientID: cid(s.id),
          publicId: `${s.id}-pub`,
          clanTag: s.clan ?? null,
        }),
      );
      for (const c of clients) game.joinClient(c);
      for (const s of specs) {
        if (s.pin !== undefined) {
          game.addMatchmakingPin(`${s.id}-pub`, s.pin);
        }
      }
      return clients;
    };

    const configs: {
      playerTeams: TeamCountConfig;
      nations: "disabled" | number;
      disableClanTags?: boolean;
      pins?: number;
    }[] = [
      { playerTeams: 2, nations: "disabled", pins: 2 },
      { playerTeams: 3, nations: "disabled", pins: 3 },
      { playerTeams: 4, nations: 5, pins: 4 },
      { playerTeams: Duos, nations: "disabled" },
      { playerTeams: Trios, nations: 4 },
      { playerTeams: Quads, nations: "disabled" },
      { playerTeams: 2, nations: "disabled", disableClanTags: true },
    ];

    configs.forEach((cfg, idx) => {
      const game = makeGame({
        matchmakingTeams: cfg.pins
          ? Array.from({ length: cfg.pins }, () => [] as string[])
          : undefined,
        config: {
          gameMode: GameMode.Team,
          playerTeams: cfg.playerTeams,
          nations: cfg.nations,
          disableClanTags: cfg.disableClanTags,
        },
      });
      const clients = makePlayers(game, [
        { id: `e${idx}p1`, clan: "AAA", pin: cfg.pins ? 0 : undefined },
        { id: `e${idx}p2`, clan: "AAA" },
        { id: `e${idx}p3`, clan: "AAA" },
        { id: `e${idx}p4`, clan: "AAA" },
        { id: `e${idx}p5`, clan: "BBB", pin: cfg.pins ? 1 : undefined },
        { id: `e${idx}p6`, clan: "BBB" },
        { id: `e${idx}p7`, clan: "BBB" },
        { id: `e${idx}p8`, clan: "CCC" },
        { id: `e${idx}p9`, clan: "CCC" },
        { id: `e${idx}s1` },
      ]);
      // Force all active clients playing so the live clan kick check inspects full roster.
      for (const c of clients) {
        c.spectator = false;
        c.spectatorReason = null;
      }

      const playing = clients
        .filter((c) => !c.spectator)
        .sort((a, b) => a.seatOrder - b.seatOrder);
      const fastKicks = game as unknown as {
        buildSeatEntries(cs: readonly Client[]): unknown[];
        findClanOverflowKicksForEntries(
          entries: unknown[],
          t: TeamCountConfig,
        ): { client: Client }[];
      };
      const fastKickIDs = fastKicks
        .findClanOverflowKicksForEntries(
          fastKicks.buildSeatEntries(playing),
          cfg.playerTeams,
        )
        .map((e) => e.client.clientID);
      const fastKicksSorted = playing
        .filter((c) => fastKickIDs.includes(c.clientID))
        .map((c) => c.clientID);
      const mapInfo = maps.find((m) => m.type === game.gameConfig.gameMap);
      const nationCount = nationCountForGame(
        game.gameConfig,
        mapInfo?.defaultNationCount ?? 0,
        playing.length,
      );
      const teams = resolveTeamsList(
        cfg.playerTeams,
        playing.length + nationCount,
      );
      const pinOf = (c: Client): number | null => {
        if (!cfg.pins) return null;
        if (c.clientID === cid(`e${idx}p1`)) return 0;
        if (c.clientID === cid(`e${idx}p5`)) return 1;
        return null;
      };
      const infos = playing.map(
        (c) =>
          new PlayerInfo(
            c.username,
            PlayerType.Human,
            c.clientID,
            c.clientID,
            false,
            cfg.disableClanTags ? null : c.clanTag,
            [],
            pinOf(c),
          ),
      );
      const ref = assignTeamsLobbyPreview(
        infos,
        teams,
        cfg.playerTeams,
        nationCount,
      );
      const refKicks: string[] = [];
      for (const [info, assignment] of ref.entries()) {
        if (
          assignment === "kicked" &&
          info.clanTag &&
          info.teamIndex === null &&
          info.clientID !== null
        ) {
          refKicks.push(info.clientID);
        }
      }
      expect(fastKicksSorted).toEqual(refKicks);
    });

    // Large-queue synchronous performance sanity check (200 same-clan + 50 others).
    const perfGame = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: Duos,
        nations: "disabled",
      },
    });
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < 200; i++) {
      perfGame.joinClient(makeClient({ clanTag: "MASS" }));
    }
    for (let i = 0; i < 50; i++) {
      perfGame.joinClient(makeClient({ clanTag: "OPPS" }));
    }
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    expect(perfGame.numPlayers()).toBe(4);
    expect(elapsedMs).toBeLessThan(2_000);
  });

  test("Fix 8a & 8b: isClanOverflowBlocked distinguishes clan cap vs pool/maxPlayers, and Spectate opts out to voluntary", async () => {
    const latestInfo = (c: Client) => {
      const msgs = mockWsOf(c)
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
      return msgs[msgs.length - 1];
    };

    // 1. Blocked by trust gate -> clanOverflowBlocked is undefined.
    const trustGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const tc1 = makeClient({
      clientID: cid("t8c1"),
      clanTag: "CLAN",
      trusted: true,
    });
    const tc2 = makeClient({
      clientID: cid("t8c2"),
      clanTag: "CLAN",
      trusted: false,
    });
    trustGame.joinClient(tc1);
    trustGame.joinClient(tc2);
    expect(latestInfo(tc2)?.clanOverflowBlocked).toBe(true);
    trustGame.updateGameConfig({ trusted: true });
    expect(latestInfo(tc2)?.clanOverflowBlocked).toBeUndefined();

    // 2. Blocked by allowlist -> clanOverflowBlocked is undefined.
    const allowGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const ac1 = makeClient({
      clientID: cid("a8c1"),
      publicId: "a8-1",
      clanTag: "CLAN",
    });
    const ac2 = makeClient({
      clientID: cid("a8c2"),
      publicId: "a8-2",
      clanTag: "CLAN",
    });
    allowGame.joinClient(ac1);
    allowGame.joinClient(ac2);
    expect(latestInfo(ac2)?.clanOverflowBlocked).toBe(true);
    allowGame.updateGameConfig({ allowedPublicIds: ["a8-1"] });
    expect(latestInfo(ac2)?.clanOverflowBlocked).toBeUndefined();

    // 3. Blocked by pool -> clanOverflowBlocked is undefined.
    const here = cid("g8pl");
    const poolId = "pool-8a";
    const siblings = [here, "bbbb8888", "cccc8888", "dddd8888"];
    const findPubFor = (targetIdx: number): string => {
      for (let i = 0; i < 10_000; i++) {
        const cand = `p8-${i}`;
        if (poolIndexFor(`${poolId}:${cand}`, siblings.length) === targetIdx)
          return cand;
      }
      throw new Error("no pub");
    };
    const stayPub = findPubFor(0);
    const movePub = findPubFor(2);
    const poolGame = makeGame({
      id: here,
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        pool: { id: poolId, siblings },
        allowedPublicIds: [stayPub, movePub],
      },
    });
    const pc1 = makeClient({
      clientID: cid("p8c1"),
      publicId: stayPub,
      clanTag: "CLAN",
    });
    const pc2 = makeClient({
      clientID: cid("p8c2"),
      publicId: movePub,
      clanTag: "CLAN",
    });
    poolGame.joinClient(pc1);
    poolGame.joinClient(pc2);
    expect(latestInfo(pc2)?.clanOverflowBlocked).toBe(true);
    poolGame.updateGameConfig({ allowedPublicIds: [] });
    expect(latestInfo(pc2)?.clanOverflowBlocked).toBeUndefined();

    // 4. maxPlayers reached with 0 clanmates vs partial clan vs clan at cap.
    const capGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const m1 = makeClient({
      clientID: cid("m8c1"),
      clanTag: "CLAN",
      trusted: true,
    });
    const m2 = makeClient({
      clientID: cid("m8c2"),
      clanTag: "CLAN",
      trusted: false,
    });
    const ms1 = makeClient({ clientID: cid("m8s1"), trusted: true });
    const ms2 = makeClient({ clientID: cid("m8s2"), trusted: true });
    const ms3 = makeClient({ clientID: cid("m8s3"), trusted: true });
    const ms4 = makeClient({ clientID: cid("m8s4"), trusted: true });

    capGame.joinClient(m1);
    capGame.joinClient(m2);
    capGame.updateGameConfig({ trusted: true });
    capGame.joinClient(ms1);
    capGame.joinClient(ms2);
    capGame.joinClient(ms3);
    // Seated: m1(CLAN), ms1, ms2, ms3 (4 = maxPlayers). maxTeamSizeAtCap = 2.
    // Partial clan (1 < 2): lifting trust leaves m2 blocked by maxPlayers, NOT clan cap.
    capGame.updateGameConfig({ trusted: false });
    expect(m2.spectatorReason).toBe("clan_overflow");
    expect(latestInfo(m2)?.clanOverflowBlocked).toBeUndefined();

    // 0 clanmates seated at maxPlayers: m1 leaves, ms4 takes the 4th seat while m2 is trusted-blocked.
    capGame.updateGameConfig({ trusted: true });
    await mockWsOf(m1).trigger("close");
    capGame.joinClient(ms4);
    capGame.updateGameConfig({ trusted: false });
    expect(capGame.numPlayers()).toBe(4);
    expect(m2.spectatorReason).toBe("clan_overflow");
    expect(latestInfo(m2)?.clanOverflowBlocked).toBeUndefined();

    // Clan at cap at maxPlayers -> clanOverflowBlocked IS true, and Fix 8b opt-out works!
    const optGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const oc1 = makeClient({ clientID: cid("o8c1"), clanTag: "CLAN" });
    const oc2 = makeClient({ clientID: cid("o8c2"), clanTag: "CLAN" });
    const oc3 = makeClient({ clientID: cid("o8c3"), clanTag: "CLAN" });
    const os1 = makeClient({ clientID: cid("o8s1") });
    const os2 = makeClient({ clientID: cid("o8s2") });
    const os3 = makeClient({ clientID: cid("o8s3") });

    optGame.joinClient(oc1);
    optGame.joinClient(os1);
    optGame.joinClient(oc2);
    optGame.joinClient(oc3);
    optGame.joinClient(os2);
    expect(optGame.numPlayers()).toBe(4);
    expect(oc3.spectator).toBe(true);
    expect(oc3.spectatorReason).toBe("clan_overflow");
    expect(latestInfo(oc3)?.clanOverflowBlocked).toBe(true);

    // Fix 8b: clan_overflow spectator sends spectate: true -> switches to voluntary and clears block.
    await mockWsOf(oc3).emit({ type: "spectate", spectator: true });
    expect(oc3.spectator).toBe(true);
    expect(oc3.spectatorReason).toBe("voluntary");
    expect(latestInfo(oc3)?.clanOverflowBlocked).toBeUndefined();

    // Even when cap widens and another waiter joins, voluntary oc3 stays spectating.
    const oc4 = makeClient({ clientID: cid("o8c4"), clanTag: "CLAN" });
    optGame.updateGameConfig({ maxPlayers: 6, playerTeams: 3 });
    optGame.joinClient(oc4);
    expect(oc4.spectator).toBe(true);
    expect(oc4.spectatorReason).toBe("clan_overflow");
    expect(oc3.spectator).toBe(true);
    expect(oc3.spectatorReason).toBe("voluntary");

    // Clicking Play later bumps oc3 to the back (behind oc4) and enters clan_overflow.
    await mockWsOf(oc3).emit({ type: "spectate", spectator: false });
    expect(oc3.spectator).toBe(true);
    expect(oc3.spectatorReason).toBe("clan_overflow");
    expect(oc3.seatOrder).toBeGreaterThan(oc4.seatOrder);

    // When a seated clanmate leaves, oc4 promotes ahead of oc3; when a solo pushes capacity to 7, oc3 promotes.
    await mockWsOf(oc1).trigger("close");
    expect(oc4.spectator).toBe(false);
    expect(oc3.spectator).toBe(true);
    optGame.updateGameConfig({ maxPlayers: 8 });
    optGame.joinClient(os3);
    optGame.joinClient(makeClient({ clientID: cid("o8s4") }));
    optGame.joinClient(makeClient({ clientID: cid("o8s5") }));
    expect(oc3.spectator).toBe(false);
    expect(oc3.spectatorReason).toBeNull();
  });

  test("setSpectator(true) is a no-op during prestart and started", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const p1 = makeClient({ clientID: cid("sp1") });
    const p2 = makeClient({ clientID: cid("sp2") });
    game.joinClient(p1);
    game.joinClient(p2);
    expect(game.numPlayers()).toBe(2);

    game.prestart();
    await mockWsOf(p1).emit({ type: "spectate", spectator: true });
    expect(p1.spectator).toBe(false);
    expect(p1.spectatorReason).toBeNull();
    expect(game.numPlayers()).toBe(2);

    startGame(game);
    await mockWsOf(p1).emit({ type: "spectate", spectator: true });
    expect(p1.spectator).toBe(false);
    expect(p1.spectatorReason).toBeNull();
    expect(game.numPlayers()).toBe(2);
  });

  test("setListed(true, { maxPlayers }) broadcasts updated clanOverflowBlocked when maxPlayers changes block state without changing spectator", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: Quads,
        nations: "disabled",
      },
    });

    const clanA = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`sla${i}`), clanTag: "CLANA" }),
    );
    const clanB = Array.from({ length: 4 }, (_, i) =>
      makeClient({ clientID: cid(`slb${i}`), clanTag: "CLANB" }),
    );
    const solo = makeClient({ clientID: cid("sls0") });

    for (const c of [...clanA, ...clanB, solo]) game.joinClient(c);
    const b3 = clanB[3];
    expect(game.numPlayers()).toBe(8);
    expect(b3.spectator).toBe(true);
    expect(b3.spectatorReason).toBe("clan_overflow");

    const latestInfo = (c: Client) => {
      const msgs = mockWsOf(c)
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
      return msgs[msgs.length - 1];
    };
    expect(latestInfo(b3)?.clanOverflowBlocked).toBe(true);
    const sentBefore = mockWsOf(b3).sent().length;

    // Listing with maxPlayers=8 leaves b3 as clan_overflow spectator (cannot
    // exceed cap), while clearing clanOverflowBlocked because 3 CLANB fit in
    // maxTeamSize=4 at cap=8.
    game.setListed(true, { maxPlayers: 8 });
    expect(b3.spectator).toBe(true);
    expect(b3.spectatorReason).toBe("clan_overflow");
    expect(mockWsOf(b3).sent().length).toBeGreaterThan(sentBefore);
    expect(latestInfo(b3)?.clanOverflowBlocked).toBeUndefined();
  });

  test("overflowing clan joiner arriving during prestart is immediately converted without inflating playerCount", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const a1 = makeClient({ clientID: cid("psa1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("psa2"), clanTag: "AAA" });
    const s1 = makeClient({ clientID: cid("pss1") });
    game.joinClient(a1);
    game.joinClient(a2);
    game.joinClient(s1);
    expect(game.numPlayers()).toBe(3);

    game.prestart();

    // Overflowing clanmate joining during prestart must not consume the 4th seat.
    const a3 = makeClient({ clientID: cid("psa3"), clanTag: "AAA" });
    expect(game.joinClient(a3)).toBe("joined");
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");
    expect(game.numPlayers()).toBe(3);

    // A solo player arriving next during prestart still gets the 4th slot.
    const s2 = makeClient({ clientID: cid("pss2") });
    expect(game.joinClient(s2)).toBe("joined");
    expect(s2.spectator).toBe(false);
    expect(game.numPlayers()).toBe(4);
  });

  test("isClanOverflowBlocked stays true during prestart socket churn at maxPlayers", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    const a1 = makeClient({
      clientID: cid("pca1"),
      persistentID: "pca1-pid",
      clanTag: "AAA",
    });
    const a2 = makeClient({
      clientID: cid("pca2"),
      persistentID: "pca2-pid",
      clanTag: "AAA",
    });
    const s1 = makeClient({
      clientID: cid("pcs1"),
      persistentID: "pcs1-pid",
    });
    game.joinClient(a1);
    game.joinClient(a2); // overflowed at 1/1
    game.joinClient(s1); // lobby now 2/2 (maxPlayers)
    expect(a2.spectator).toBe(true);
    expect(a2.spectatorReason).toBe("clan_overflow");
    expect(game.numPlayers()).toBe(2);

    game.prestart();
    // a1 briefly drops socket during prestart (held in reconnectable).
    await mockWsOf(a1).trigger("close");
    expect(game.activeClients()).not.toContain(a1);
    expect(game.numPlayers()).toBe(2);

    // Advance 1s lobby_info broadcast tick: a2 must still see clanOverflowBlocked.
    vi.advanceTimersByTime(1000);
    const msgs = mockWsOf(a2)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(msgs[msgs.length - 1]?.clanOverflowBlocked).toBe(true);
  });

  test("pruneStaleClients followed by rejoinClient at maxPlayers refuses stale seat reclaim", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    const a1 = makeClient({
      clientID: cid("sta1"),
      persistentID: "sta1-pid",
      clanTag: "AAA",
    });
    const a2 = makeClient({
      clientID: cid("sta2"),
      persistentID: "sta2-pid",
      clanTag: "AAA",
    });
    const s1 = makeClient({
      clientID: cid("sts1"),
      persistentID: "sts1-pid",
    });
    game.joinClient(a1);
    game.joinClient(a2); // clan_overflow
    game.joinClient(s1); // 2/2
    expect(game.numPlayers()).toBe(2);
    expect(a2.spectator).toBe(true);

    // a1 goes stale while a2 and s1 keep pinging.
    vi.advanceTimersByTime(61_000);
    a2.lastPing = Date.now();
    s1.lastPing = Date.now();
    game.pruneStaleClients();

    // a2 auto-promoted into a1's seat, keeping the lobby full at 2/2.
    expect(a2.spectator).toBe(false);
    expect(game.numPlayers()).toBe(2);

    // a1 attempting rejoinClient while lobby is full must be refused so maxPlayers is not exceeded.
    const reconnectWs = makeMockWs();
    expect(
      game.rejoinClient(reconnectWs as unknown as WebSocket, "sta1-pid"),
    ).toBe(false);
    expect(game.numPlayers()).toBe(2);
  });

  test("start() stays demote-only and does not promote clan_overflow spectators during prestart", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const a1 = makeClient({
      clientID: cid("stpa1"),
      persistentID: "stpa1-pid",
      clanTag: "AAA",
    });
    const a2 = makeClient({
      clientID: cid("stpa2"),
      persistentID: "stpa2-pid",
      clanTag: "AAA",
    });
    const a3 = makeClient({
      clientID: cid("stpa3"),
      persistentID: "stpa3-pid",
      clanTag: "AAA",
    });
    const s1 = makeClient({
      clientID: cid("stps1"),
      persistentID: "stps1-pid",
    });
    game.joinClient(a1);
    game.joinClient(a2);
    game.joinClient(s1);
    game.joinClient(a3); // 3 seated (a1, a2, s1), maxTeamSize=2 -> a3 is clan_overflow
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");

    game.prestart();
    // Solo s2 joins during prestart and a1 drops right before start(): at
    // start(), [AAA] only has a2 (1/2), so full reconcile would promote a3;
    // start() must remain demote-only so a3 stays a spectator.
    const s2 = makeClient({
      clientID: cid("stps2"),
      persistentID: "stps2-pid",
    });
    expect(game.joinClient(s2)).toBe("joined");
    await mockWsOf(a1).trigger("close");

    game.start();
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");

    const startMsg = mockWsOf(s1)
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();
    const startPlayerIDs = startMsg!.gameStartInfo.players.map(
      (p) => p.clientID,
    );
    expect(startPlayerIDs).not.toContain(a3.clientID);
    expect(startPlayerIDs).toEqual([a2.clientID, s1.clientID, s2.clientID]);
  });

  test("newcomer of clan B does not displace an earlier-seated member of clan C", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("ncA1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("ncA2"), clanTag: "AAA" });
    const a3 = makeClient({ clientID: cid("ncA3"), clanTag: "AAA" });
    const b1 = makeClient({ clientID: cid("ncB1"), clanTag: "BBB" });
    const b2 = makeClient({ clientID: cid("ncB2"), clanTag: "BBB" });
    const c1 = makeClient({ clientID: cid("ncC1"), clanTag: "CCC" });
    const c2 = makeClient({ clientID: cid("ncC2"), clanTag: "CCC" });
    for (const c of [a1, a2, a3, b1, b2, c1, c2]) game.joinClient(c);
    expect(game.numPlayers()).toBe(7);

    // B3 joins last: benching B3 leaves A(3) / B(2)+C(2) valid, so C2 keeps their seat.
    const b3 = makeClient({ clientID: cid("ncB3"), clanTag: "BBB" });
    game.joinClient(b3);
    expect(b3.spectator).toBe(true);
    expect(b3.spectatorReason).toBe("clan_overflow");
    expect(c2.spectator).toBe(false);
    expect(game.numPlayers()).toBe(7);
  });

  test("overflow join sends immediate lobby_info only to the newcomer when interval is already running", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: Duos,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("ovA1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("ovA2"), clanTag: "AAA" });
    game.joinClient(a1);
    game.joinClient(a2);
    const beforeCount = mockWsOf(a1)
      .sent()
      .filter((m) => m.type === "lobby_info").length;

    const a3 = makeClient({ clientID: cid("ovA3"), clanTag: "AAA" });
    game.joinClient(a3);
    expect(a3.spectator).toBe(true);
    const a3Frames = mockWsOf(a3)
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(a3Frames).toHaveLength(1);
    expect(a3Frames[0].clanOverflowBlocked).toBe(true);
    // Existing client a1 did not receive an extra out-of-band broadcast.
    expect(
      mockWsOf(a1)
        .sent()
        .filter((m) => m.type === "lobby_info").length,
    ).toBe(beforeCount);
  });

  test("stale-pruned client rejoining past SEAT_ORDER_GRACE_MS gets a fresh seatOrder", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: Duos,
        nations: "disabled",
      },
    });
    const a1 = makeClient({
      clientID: cid("prA1"),
      persistentID: "prA1-pid",
      clanTag: "AAA",
    });
    const a2 = makeClient({
      clientID: cid("prA2"),
      persistentID: "prA2-pid",
      clanTag: "AAA",
    });
    const a3 = makeClient({
      clientID: cid("prA3"),
      persistentID: "prA3-pid",
      clanTag: "AAA",
    });
    const s1 = makeClient({ clientID: cid("prS1"), persistentID: "prS1-pid" });
    const s2 = makeClient({ clientID: cid("prS2"), persistentID: "prS2-pid" });
    for (const c of [a1, a2, s1, s2, a3]) game.joinClient(c);
    expect(a3.spectator).toBe(true);

    // Prune a1 after 61s of no pings -> a3 is promoted.
    vi.advanceTimersByTime(61_000);
    for (const c of [a2, s1, s2, a3]) c.lastPing = Date.now();
    game.pruneStaleClients();
    expect(a3.spectator).toBe(false);

    // Advance past 3s grace window and rejoin a1 -> a1 gets a fresh seatOrder and cannot bump a3.
    vi.advanceTimersByTime(4_000);
    const newWs = mockWsOf(makeClient({ clientID: cid("prNew") }));
    expect(game.rejoinClient(newWs as never, "prA1-pid", 0)).toBe(true);
    expect(a3.spectator).toBe(false);
    expect(a1.spectator).toBe(true);
    expect(a1.spectatorReason).toBe("clan_overflow");
  });

  test("solo joiner during prestart is not marked clan_overflow when offline solos leave a clan above cap", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("psA1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("psA2"), clanTag: "AAA" });
    const a3 = makeClient({ clientID: cid("psA3"), clanTag: "AAA" });
    const s1 = makeClient({ clientID: cid("psS1") });
    const s2 = makeClient({ clientID: cid("psS2") });
    for (const c of [a1, a2, a3, s1, s2]) game.joinClient(c);
    expect([a1, a2, a3, s1, s2].every((c) => !c.spectator)).toBe(true);

    // Enter prestart and disconnect both solos so AAA (3) exceeds the 2-team
    // half-cap of the 4 remaining connected players.
    game.prestart();
    await mockWsOf(s1).trigger("close");
    await mockWsOf(s2).trigger("close");

    // A new solo player joining during prestart must stay seated (not clan_overflow).
    const s3 = makeClient({ clientID: cid("psS3") });
    expect(game.joinClient(s3)).toBe("joined");
    expect(s3.spectator).toBe(false);
    expect(s3.spectatorReason).toBeNull();
  });

  test("clan_overflow spectator reconnecting to a full lobby is re-admitted as clan_overflow instead of full-lobby", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 4,
        nations: "disabled",
      },
    });
    const a1 = makeClient({ clientID: cid("flA1"), clanTag: "AAA" });
    const a2 = makeClient({ clientID: cid("flA2"), clanTag: "AAA" });
    const a3 = makeClient({
      clientID: cid("flA3"),
      persistentID: "flA3-pid",
      clanTag: "AAA",
    });
    const s1 = makeClient({ clientID: cid("flS1") });
    const s2 = makeClient({ clientID: cid("flS2") });
    // a3 joins before the lobby hits maxPlayers so it is demoted to clan_overflow,
    // then s1 and s2 fill the remaining player seats up to maxPlayers (4).
    for (const c of [a1, a2, a3, s1, s2]) game.joinClient(c);
    expect(game.numPlayers()).toBe(4);
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");
    const origSeatOrder = a3.seatOrder;

    // a3 disconnects and reconnects within 3s with spectator:false while lobby is at maxPlayers (4).
    await mockWsOf(a3).trigger("close");
    vi.advanceTimersByTime(1_000);
    const a3Back = makeClient({
      clientID: cid("flA3b"),
      persistentID: "flA3-pid",
      clanTag: "AAA",
    });
    expect(game.joinClient(a3Back)).toBe("joined");
    expect(a3Back.spectator).toBe(true);
    expect(a3Back.spectatorReason).toBe("clan_overflow");
    expect(a3Back.seatOrder).toBe(origSeatOrder);
  });

  test("changing clan tag on lobby reconnect resets seatOrder so the tag-changer yields instead of benching a seated clanmate", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: Duos,
        nations: "disabled",
      },
    });
    const x = makeClient({
      clientID: cid("tcX"),
      persistentID: "tcX-pid",
      clanTag: null,
    });
    const y = makeClient({ clientID: cid("tcY"), clanTag: "BBB" });
    const z = makeClient({ clientID: cid("tcZ"), clanTag: "BBB" });
    const w = makeClient({ clientID: cid("tcW"), clanTag: null });
    const u = makeClient({ clientID: cid("tcU"), clanTag: null });
    for (const c of [x, y, z, w, u]) game.joinClient(c);
    expect([x, y, z, w, u].every((c) => !c.spectator)).toBe(true);

    // Path 1: rejoinClient with a changed clan tag to BBB -> x yields, z keeps seat.
    const newWs = mockWsOf(makeClient({ clientID: cid("tcX2") }));
    expect(
      game.rejoinClient(newWs as never, "tcX-pid", 0, {
        username: "[BBB] x",
        clanTag: "BBB",
      }),
    ).toBe(true);
    expect(z.spectator).toBe(false);
    expect(y.spectator).toBe(false);
    expect(x.spectator).toBe(true);
    expect(x.spectatorReason).toBe("clan_overflow");

    // Path 2: w disconnects (u keeps y+z seated at 3 players, cap=2), switches tag
    // to BBB, and rejoins within 3s -> w yields, z keeps seat.
    await mockWsOf(w).trigger("close");
    expect(z.spectator).toBe(false);
    vi.advanceTimersByTime(1_000);
    const wBack = makeClient({
      clientID: cid("tcW2"),
      persistentID: w.persistentID,
      clanTag: "BBB",
    });
    expect(game.joinClient(wBack)).toBe("joined");
    expect(z.spectator).toBe(false);
    expect(y.spectator).toBe(false);
    expect(wBack.spectator).toBe(true);
    expect(wBack.spectatorReason).toBe("clan_overflow");
  });

  test("set_lobby_scenario raising maxPlayers promotes waiting clan_overflow spectators", () => {
    const host = makeClient({
      clientID: cid("scHost"),
      clanTag: "ABC",
      scenarioEditor: true,
    });
    const game = makeGame({
      creatorPersistentID: host.persistentID,
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 10,
        nations: "disabled",
      },
    });
    game.joinClient(host);
    const clanRest = Array.from({ length: 6 }, (_, i) =>
      makeClient({ clientID: cid(`scA${i}`), clanTag: "ABC" }),
    );
    const solos = Array.from({ length: 5 }, (_, i) =>
      makeClient({ clientID: cid(`scS${i}`) }),
    );
    for (const c of [...clanRest, ...solos]) game.joinClient(c);

    expect(game.numPlayers()).toBe(10);
    const waiting = clanRest.filter((c) => c.spectator);
    expect(waiting).toHaveLength(2);
    expect(waiting.every((c) => c.spectatorReason === "clan_overflow")).toBe(
      true,
    );

    // Switch to FFA while full (10/10): waiting clan_overflow spectators still cannot fit.
    game.updateGameConfig({
      gameMode: GameMode.FFA,
      playerTeams: undefined,
    });
    expect(waiting.every((c) => c.spectator)).toBe(true);

    // Pick a 12-nation scenario: maxPlayers becomes 12 and both waiters promote.
    const outcome = game.handleIntent(
      {
        type: "set_lobby_scenario",
        scenario: {
          id: "SCEN12",
          version: 1,
          hash: "cd".repeat(32),
          nations: Array.from({ length: 12 }, (_, i) => `NAT${i}`),
        },
      },
      {
        clientID: host.clientID,
        isLobbyCreator: true,
        isAdmin: false,
        isAdminBot: false,
      },
    );
    expect(outcome.status).toBe(200);
    expect(game.numPlayers()).toBe(12);
    expect(
      waiting.every((c) => !c.spectator && c.spectatorReason === null),
    ).toBe(true);
  });
});
