import {
  GameMode,
  GameType,
  Quads,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import { PoolConfig } from "@openfront/engine-api/Schemas";
import {
  ServerLobbyInfoMessage,
  ServerStartGameMessage,
} from "@openfront/shared/WireSchemas";
import { createGameWireContext } from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createLogger } from "winston";
import type WebSocket from "ws";
import { Client } from "../../src/server/Client";
import { GameServer } from "../../src/server/GameServer";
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

const TURN_MS = 100;

type ClientSpec = {
  id: string;
  clan?: string | null;
  spectator?: boolean;
  publicId?: string;
  trusted?: boolean;
  pid?: string;
  scenarioEditor?: boolean;
};

function joinRoster(game: GameServer, specs: readonly ClientSpec[]): Client[] {
  return specs.map((s) => {
    const client = makeClient({
      clientID: cid(s.id),
      persistentID: s.pid ?? `pid-${s.id}`,
      clanTag: s.clan ?? null,
      spectator: s.spectator,
      publicId: s.publicId,
      trusted: s.trusted,
      scenarioEditor: s.scenarioEditor,
    });
    game.joinClient(client);
    return client;
  });
}

function lobbyInfos(client: Client): ServerLobbyInfoMessage[] {
  return mockWsOf(client)
    .sent()
    .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
}

function latestLobbyInfo(client: Client): ServerLobbyInfoMessage | undefined {
  const msgs = lobbyInfos(client);
  return msgs[msgs.length - 1];
}

async function sendSpectate(client: Client, spectator: boolean): Promise<void> {
  await mockWsOf(client).emit({ type: "spectate", spectator });
}

describe("GameServer - Clan Overflow Spectator Conversion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  test("join overflow, auto-promotion on join/leave, intent pruning, startGame exclusion, and net-only logging", async () => {
    const log = createLogger({ silent: true });
    const infoSpy = vi.spyOn(log, "info");
    const baseConfig = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    }).gameConfig;
    const game = new GameServer({
      id: cid("core1"),
      log,
      createdAt: Date.now(),
      gameConfig: baseConfig,
    });

    const [c1, , , c4, c5, o1, o2, o3] = joinRoster(game, [
      { id: "c1", clan: "CLAN" },
      { id: "c2", clan: "CLAN" },
      { id: "c3", clan: "CLAN" },
      { id: "c4", clan: "CLAN" },
      { id: "c5", clan: "CLAN" },
      { id: "o1", clan: "OTHER" },
      { id: "o2", clan: "OTHER" },
      { id: "o3", clan: "OTHER" },
    ]);
    // 8 joined (5 CLAN, 3 OTHER) -> c1..c4 & o1..o3 seated, c5 clan_overflow
    expect(c5.spectator).toBe(true);
    expect(c5.spectatorReason).toBe("clan_overflow");
    expect(c4.spectator).toBe(false);

    // Queue intents from c1 (kept), c4 (about to be demoted), and c5 (already spectating)
    await mockWsOf(c1).emit({
      type: "intent",
      intent: { type: "spawn", tile: 1 },
    });
    await mockWsOf(c4).emit({
      type: "intent",
      intent: { type: "spawn", tile: 3 },
    });
    await mockWsOf(c5).emit({
      type: "intent",
      intent: { type: "spawn", tile: 2 },
    });

    const conversionLogs = () =>
      infoSpy.mock.calls.filter(
        ([msg]) =>
          String(msg) === "Converted clan overflow player to spectator",
      );
    const logsBefore = conversionLogs().length;

    // o3 leaves -> 6 playing (4 CLAN, 2 OTHER), maxTeamSize=3 -> c4 demoted & intent pruned
    await mockWsOf(o3).trigger("close");
    expect(c4.spectator).toBe(true);
    expect(c4.spectatorReason).toBe("clan_overflow");
    expect(conversionLogs().length).toBe(logsBefore + 1);

    // Solo joining raises maxTeamSize -> earliest waiter (c4) promotes without new demotion log
    const [s1] = joinRoster(game, [{ id: "s1" }]);
    expect(c4.spectator).toBe(false);
    expect(c4.spectatorReason).toBeNull();
    expect(c5.spectator).toBe(true);
    expect(conversionLogs().length).toBe(logsBefore + 1);

    // Re-demote c4 so we verify its pruned intent never reaches turn 0
    await mockWsOf(s1).trigger("close");
    expect(c4.spectator).toBe(true);

    startGame(game);
    const startMsg = mockWsOf(c1)
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg).toBeDefined();
    const playerIDs = startMsg!.gameStartInfo.players.map((p) => p.clientID);
    expect(playerIDs).not.toContain(c4.clientID);
    expect(playerIDs).not.toContain(c5.clientID);
    expect(playerIDs).toContain(c1.clientID);
    expect(playerIDs).toContain(o1.clientID);
    expect(playerIDs).toContain(o2.clientID);

    const ctx = createGameWireContext(startMsg!.gameStartInfo.players);
    vi.advanceTimersByTime(TURN_MS);
    const turn = mockWsOf(c1)
      .sent(ctx)
      .find((m) => m.type === "turn");
    expect(turn?.type).toBe("turn");
    if (turn?.type !== "turn") return;
    const intentIDs = turn.turn.intents.map((i) => i.clientID);
    expect(intentIDs).toContain(c1.clientID);
    expect(intentIDs).not.toContain(c4.clientID);
    expect(intentIDs).not.toContain(c5.clientID);
  });

  test("disableClanTags live toggle, anonymizeNames wire stripping, ranked exemption, and addMatchmakingPin", () => {
    // 1. Ranked games exempt clan members from conversion
    const ranked = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        rankedType: RankedType.TwoVTwo,
      },
    });
    const rankedClients = joinRoster(ranked, [
      { id: "rk1", clan: "CLAN" },
      { id: "rk2", clan: "CLAN" },
      { id: "rk3", clan: "CLAN" },
    ]);
    expect(rankedClients.every((c) => !c.spectator)).toBe(true);

    // 2. disableClanTags live toggle + anonymizeNames keeps clanTag null in lobby_info
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        anonymizeNames: true,
      },
      matchmakingTeams: [[], []],
    });
    const [a1, a2, a3, s1] = joinRoster(game, [
      { id: "da1", clan: "AAA", publicId: "pub-a1" },
      { id: "da2", clan: "AAA", publicId: "pub-a2" },
      { id: "da3", clan: "AAA", publicId: "pub-a3" },
      { id: "ds1", publicId: "pub-s1" },
    ]);
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");
    expect(
      latestLobbyInfo(a1)
        ?.lobby.clients?.filter((c) => c.clientID !== a1.clientID)
        .every((c) => !c.clanTag),
    ).toBe(true);

    // Toggling disableClanTags on promotes a3; toggling off re-demotes a3
    game.updateGameConfig({ disableClanTags: true });
    expect(a3.spectator).toBe(false);
    game.updateGameConfig({ disableClanTags: false });
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");

    // Pinning a3 via addMatchmakingPin promotes a3 live
    expect(game.addMatchmakingPin("pub-a3", 1).ok).toBe(true);
    expect(a3.spectator).toBe(false);
    expect([a1, a2, a3, s1].every((c) => !c.spectator)).toBe(true);
  });

  test("setListed(true, { maxPlayers }) broadcasts cleared clanOverflowBlocked and set_lobby_scenario promotes waiters", () => {
    // 1. setListed(true, { maxPlayers: 8 }) clears clanOverflowBlocked without changing spectator
    const listedGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: Quads,
        nations: "disabled",
      },
    });
    const clients = joinRoster(listedGame, [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `sla${i}`,
        clan: "CLANA",
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `slb${i}`,
        clan: "CLANB",
      })),
      { id: "sls0" },
    ]);
    const b3 = clients[7];
    expect(listedGame.numPlayers()).toBe(8);
    expect(b3.spectator).toBe(true);
    expect(b3.spectatorReason).toBe("clan_overflow");
    expect(latestLobbyInfo(b3)?.clanOverflowBlocked).toBe(true);

    const sentBefore = mockWsOf(b3).sent().length;
    listedGame.setListed(true, { maxPlayers: 8 });
    expect(b3.spectator).toBe(true);
    expect(b3.spectatorReason).toBe("clan_overflow");
    expect(mockWsOf(b3).sent().length).toBeGreaterThan(sentBefore);
    expect(latestLobbyInfo(b3)?.clanOverflowBlocked).toBeUndefined();

    // 2. set_lobby_scenario raising maxPlayers promotes waiting clan_overflow spectators
    const host = makeClient({
      clientID: cid("scHost"),
      clanTag: "ABC",
      scenarioEditor: true,
    });
    const scenGame = makeGame({
      creatorPersistentID: host.persistentID,
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 10,
        nations: "disabled",
      },
    });
    scenGame.joinClient(host);
    const rest = joinRoster(scenGame, [
      ...Array.from({ length: 6 }, (_, i) => ({ id: `scA${i}`, clan: "ABC" })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `scS${i}` })),
    ]);
    const waiting = rest.filter((c) => c.spectator);
    expect(waiting).toHaveLength(2);

    scenGame.updateGameConfig({
      gameMode: GameMode.FFA,
      playerTeams: undefined,
    });
    expect(waiting.every((c) => c.spectator)).toBe(true);

    const outcome = scenGame.handleIntent(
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
    expect(scenGame.numPlayers()).toBe(12);
    expect(
      waiting.every((c) => !c.spectator && c.spectatorReason === null),
    ).toBe(true);
  });

  test("admission gates (maxPlayers, allowlist, trusted, poolTargetForClient) block ineligible auto-promotion", () => {
    const here = cid("gateG");
    const poolId = "pool-overflow";
    const siblings = [here, "bbbb2222", "cccc3333", "dddd4444"];
    const pool: PoolConfig = { id: poolId, siblings };
    const findPublicIdFor = (targetIdx: number): string => {
      for (let i = 0; i < 10_000; i++) {
        const candidate = `pool-pub-${i}`;
        if (
          poolIndexFor(`${poolId}:${candidate}`, siblings.length) === targetIdx
        ) {
          return candidate;
        }
      }
      throw new Error("no matching publicId");
    };
    const stays = findPublicIdFor(0);
    const moves = findPublicIdFor(2);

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
    const [, c2, c3, c4] = joinRoster(game, [
      { id: "pl1", clan: "CLAN", publicId: stays, trusted: true },
      { id: "pl2", clan: "CLAN", publicId: moves, trusted: true },
      { id: "pl3", clan: "CLAN", publicId: stays, trusted: false },
      { id: "pl4", clan: "CLAN", publicId: stays, trusted: true },
    ]);
    expect(
      [c2, c3, c4].every((c) => c.spectatorReason === "clan_overflow"),
    ).toBe(true);

    // Lift allowlist (c2 now routed elsewhere by pool) and require trusted (c3 blocked)
    game.updateGameConfig({ allowedPublicIds: [], trusted: true });
    joinRoster(game, [{ id: "pls1", publicId: stays, trusted: true }]);
    expect(c2.spectator).toBe(true);
    expect(c3.spectator).toBe(true);
    expect(c4.spectator).toBe(false);
    expect(c4.spectatorReason).toBeNull();
  });

  test("Play/Spectate toggle: clanOverflowBlocked wire flag, Spectate opt-out, and voluntary seatOrder bump", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [a1, a2, a3, s1, vol] = joinRoster(game, [
      { id: "t1", clan: "AAA" },
      { id: "t2", clan: "AAA" },
      { id: "t3", clan: "AAA" },
      { id: "ts1" },
      { id: "tvol", clan: "AAA", spectator: true },
    ]);
    // 3 seated (a1, a2, s1), maxTeamSize=2 -> a3 is clan_overflow, vol is voluntary
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");
    expect(latestLobbyInfo(a3)?.clanOverflowBlocked).toBe(true);
    expect(latestLobbyInfo(a1)?.clanOverflowBlocked).toBeUndefined();
    expect(latestLobbyInfo(vol)?.clanOverflowBlocked).toBeUndefined();

    // Blocked clan_overflow spectator cannot un-spectate manually
    await sendSpectate(a3, false);
    expect(a3.spectator).toBe(true);

    // Clicking Spectate opts a3 out to "voluntary" and clears clanOverflowBlocked
    await sendSpectate(a3, true);
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("voluntary");
    expect(latestLobbyInfo(a3)?.clanOverflowBlocked).toBeUndefined();

    // Voluntary spectators stay unpromoted when a slot opens, and clicking Play bumps seatOrder to back
    const [a4] = joinRoster(game, [{ id: "t4", clan: "AAA" }]);
    expect(a4.spectatorReason).toBe("clan_overflow");
    await sendSpectate(a3, false);
    expect(a3.seatOrder).toBeGreaterThan(a4.seatOrder);
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");

    // When a2 leaves, earlier waiter a4 promotes ahead of bumped a3, while vol stays voluntary
    await mockWsOf(a2).trigger("close");
    expect(a4.spectator).toBe(false);
    expect(a3.spectator).toBe(true);
    expect(vol.spectator).toBe(true);
    expect(vol.spectatorReason).toBe("voluntary");
    expect(s1.spectator).toBe(false);
  });

  test("setSpectator(true) is a no-op during prestart and started", async () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [p1, p2] = joinRoster(game, [{ id: "nsp1" }, { id: "nsp2" }]);
    game.prestart();
    await sendSpectate(p1, true);
    expect(p1.spectator).toBe(false);

    startGame(game);
    await sendSpectate(p2, true);
    expect(p2.spectator).toBe(false);
    expect(game.numPlayers()).toBe(2);
  });

  test("rejoinClient clanTag updates reconcile overflow and clear clanOverflowBlocked when tag removed at maxPlayers", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const [, , a3] = joinRoster(game, [
      { id: "rj1", pid: "p-rj1", clan: "AAA" },
      { id: "rj2", pid: "p-rj2", clan: "AAA" },
      { id: "rj3", pid: "p-rj3", clan: "AAA" },
      { id: "rj4", pid: "p-rj4" },
      { id: "rj5", pid: "p-rj5" },
    ]);
    expect(game.numPlayers()).toBe(4);
    expect(a3.spectatorReason).toBe("clan_overflow");
    expect(latestLobbyInfo(a3)?.clanOverflowBlocked).toBe(true);

    // Removing clanTag while lobby is full keeps a3 spectating but clears clanOverflowBlocked immediately
    const ws = makeMockWs();
    expect(
      game.rejoinClient(ws as unknown as WebSocket, "p-rj3", 0, {
        username: "Solo3",
        clanTag: null,
      }),
    ).toBe(true);
    expect(a3.spectator).toBe(true);
    const infos = ws
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(infos.length).toBeGreaterThanOrEqual(1);
    expect(infos[infos.length - 1].clanOverflowBlocked).toBeUndefined();
  });

  test("kickClient and pruneStaleClients auto-promote earliest waiter, and stale rejoin at maxPlayers is refused", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    const [, a2, a3, s1] = joinRoster(game, [
      { id: "kp1", pid: "p-kp1", clan: "AAA" },
      { id: "kp2", pid: "p-kp2", clan: "AAA" },
      { id: "kp3", pid: "p-kp3", clan: "AAA" },
      { id: "kps1", pid: "p-kps1" },
    ]);
    expect(a2.spectatorReason).toBe("clan_overflow");
    expect(a3.spectatorReason).toBe("clan_overflow");

    // a1 goes stale while a2, a3 & s1 keep pinging -> a2 promotes into a1's seat (2/2)
    vi.advanceTimersByTime(61_000);
    a2.lastPing = Date.now();
    a3.lastPing = Date.now();
    s1.lastPing = Date.now();
    game.pruneStaleClients();
    expect(a2.spectator).toBe(false);
    expect(a3.spectator).toBe(true);
    expect(game.numPlayers()).toBe(2);

    // Stale a1 attempting rejoinClient at maxPlayers is refused
    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-kp1"),
    ).toBe(false);
    expect(game.numPlayers()).toBe(2);

    // Kicking a2 promotes waiting clanmate a3 naturally
    game.kickClient(a2.clientID);
    expect(a3.spectator).toBe(false);
    expect(a3.spectatorReason).toBeNull();
  });

  test("3s reconnect grace restores seatOrder before expiry and re-admits clan_overflow spectator in full lobby", async () => {
    // 1. c3 disconnects and reconnects within 3s to a full lobby -> re-admitted as clan_overflow (not full-lobby)
    const fullGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    const [, , , c3] = joinRoster(fullGame, [
      { id: "g1", pid: "p-g1", clan: "CLAN" },
      { id: "gs1", pid: "p-gs1" },
      { id: "g2", pid: "p-g2", clan: "CLAN" },
      { id: "g3", pid: "p-g3", clan: "CLAN" },
      { id: "gs2", pid: "p-gs2" },
    ]);
    expect(fullGame.numPlayers()).toBe(4);
    expect(c3.spectatorReason).toBe("clan_overflow");
    const c3SeatOrder = c3.seatOrder;

    await mockWsOf(c3).trigger("close");
    vi.advanceTimersByTime(1_000);
    const c3Back = makeClient({
      clientID: cid("g3b"),
      persistentID: "p-g3",
      clanTag: "CLAN",
    });
    expect(fullGame.joinClient(c3Back)).toBe("joined");
    expect(c3Back.spectator).toBe(true);
    expect(c3Back.spectatorReason).toBe("clan_overflow");
    expect(c3Back.seatOrder).toBe(c3SeatOrder);

    // 2. c1 disconnects (oc3 promotes), reconnects within 3s -> restores seatOrder 1 & keeps seat
    const openGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [oc1, , , oc3] = joinRoster(openGame, [
      { id: "og1", pid: "p-og1", clan: "CLAN" },
      { id: "ogs1", pid: "p-ogs1" },
      { id: "og2", pid: "p-og2", clan: "CLAN" },
      { id: "og3", pid: "p-og3", clan: "CLAN" },
    ]);
    expect(oc3.spectatorReason).toBe("clan_overflow");
    await mockWsOf(oc1).trigger("close");
    expect(oc3.spectator).toBe(false);
    vi.advanceTimersByTime(1_000);
    const oc1Back = makeClient({
      clientID: cid("og1b"),
      persistentID: "p-og1",
      clanTag: "CLAN",
    });
    expect(openGame.joinClient(oc1Back)).toBe("joined");
    expect(oc1Back.seatOrder).toBe(1);
    expect(oc1Back.spectator).toBe(false);
    expect(oc3.spectator).toBe(true);
  });

  test("prestart joiners and socket churn: clan joiner demoted, solo joiner stays playing, clanOverflowBlocked holds", async () => {
    // 1. Overflowing clan joiner during prestart does not inflate playerCount; solo still fits
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 4,
      },
    });
    joinRoster(game, [
      { id: "psa1", clan: "AAA" },
      { id: "psa2", clan: "AAA" },
      { id: "pss1" },
    ]);
    game.prestart();

    const [a3] = joinRoster(game, [{ id: "psa3", clan: "AAA" }]);
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");
    expect(game.numPlayers()).toBe(3);

    const [s2] = joinRoster(game, [{ id: "pss2" }]);
    expect(s2.spectator).toBe(false);
    expect(game.numPlayers()).toBe(4);

    // 2. Socket churn at maxPlayers during prestart keeps clanOverflowBlocked=true
    const churnGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
        maxPlayers: 2,
      },
    });
    const [ca1, ca2] = joinRoster(churnGame, [
      { id: "pca1", pid: "p-pca1", clan: "AAA" },
      { id: "pca2", pid: "p-pca2", clan: "AAA" },
      { id: "pcs1", pid: "p-pcs1" },
    ]);
    churnGame.prestart();
    await mockWsOf(ca1).trigger("close");
    expect(churnGame.numPlayers()).toBe(2);
    vi.advanceTimersByTime(1_000);
    expect(latestLobbyInfo(ca2)?.clanOverflowBlocked).toBe(true);

    // 3. Solo joiner during prestart is not marked clan_overflow when offline solos leave a clan above cap;
    //    a 3rd clanmate arriving while a seated clanmate briefly drops socket is still demoted.
    const soloGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [, , ss1, ss2] = joinRoster(soloGame, [
      { id: "sp1", clan: "AAA" },
      { id: "sp2", clan: "AAA" },
      { id: "sps1" },
      { id: "sps2" },
    ]);
    soloGame.prestart();
    await mockWsOf(ss1).trigger("close");
    await mockWsOf(ss2).trigger("close");
    const lateSolo = makeClient({ clientID: cid("sps3") });
    expect(soloGame.joinClient(lateSolo)).toBe("joined");
    expect(lateSolo.spectator).toBe(false);
    expect(lateSolo.spectatorReason).toBeNull();

    // 4. Dropped clanmate's reserved prestart seat still counts toward clan cap when a 3rd clanmate arrives
    const reservedGame = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [rp1] = joinRoster(reservedGame, [
      { id: "rp1", clan: "AAA" },
      { id: "rp2", clan: "AAA" },
      { id: "rps1" },
    ]);
    reservedGame.prestart();
    await mockWsOf(rp1).trigger("close");
    const lateClan = makeClient({ clientID: cid("rp3"), clanTag: "AAA" });
    expect(reservedGame.joinClient(lateClan)).toBe("joined");
    expect(lateClan.spectator).toBe(true);
    expect(lateClan.spectatorReason).toBe("clan_overflow");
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
    const [a1, a2, s1, a3] = joinRoster(game, [
      { id: "stpa1", clan: "AAA" },
      { id: "stpa2", clan: "AAA" },
      { id: "stps1" },
      { id: "stpa3", clan: "AAA" },
    ]);
    expect(a3.spectatorReason).toBe("clan_overflow");

    game.prestart();
    const [s2] = joinRoster(game, [{ id: "stps2" }]);
    await mockWsOf(a1).trigger("close");

    game.start();
    expect(a3.spectator).toBe(true);
    expect(a3.spectatorReason).toBe("clan_overflow");

    const startMsg = mockWsOf(s1)
      .sent()
      .find((m): m is ServerStartGameMessage => m.type === "start");
    expect(startMsg!.gameStartInfo.players.map((p) => p.clientID)).toEqual([
      a2.clientID,
      s1.clientID,
      s2.clientID,
    ]);
  });

  test("joinClient and rejoinClient broadcast lobby_info once after attach/gatekeeper, and overflow join notifies only newcomer", () => {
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

    const [c1] = joinRoster(game, [{ id: "oc1", pid: "p-oc1", clan: "CLAN" }]);
    const c1CountBefore = lobbyInfos(c1).length;

    const c2 = makeClient({
      clientID: cid("oc2"),
      persistentID: "p-oc2",
      clanTag: "CLAN",
    });
    const c2OnSpy = vi.spyOn(c2.ws, "on");
    let disconnectedAtSend: boolean | undefined;
    const c2SendSpy = mockWsOf(c2).send;
    const origSend = c2SendSpy.getMockImplementation() as
      | ((data: unknown) => void)
      | undefined;
    c2SendSpy.mockImplementation((data: unknown) => {
      disconnectedAtSend ??= game.isClientDisconnected(cid("oc2"));
      origSend?.(data);
    });
    gatekeeperJoined.mockClear();

    game.joinClient(c2);

    expect(lobbyInfos(c2)).toHaveLength(1);
    expect(lobbyInfos(c2)[0].clanOverflowBlocked).toBe(true);
    // Existing client c1 gets no extra broadcast when overflow newcomer joins while interval is running
    expect(lobbyInfos(c1)).toHaveLength(c1CountBefore);
    expect(disconnectedAtSend).toBe(false);
    expect(gatekeeperJoined).toHaveBeenCalledWith(cid("oc2"));
    expect(gatekeeperJoined.mock.invocationCallOrder[0]).toBeLessThan(
      c2SendSpy.mock.invocationCallOrder[0],
    );
    expect(c2OnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      c2SendSpy.mock.invocationCallOrder[0],
    );

    // Rejoining while interval runs (promoting c2) sends ONE lobby_info after attach
    const activeWs = makeMockWs();
    const activeOnSpy = vi.spyOn(activeWs, "on");
    const activeSendSpy = vi.spyOn(activeWs, "send");
    expect(
      game.rejoinClient(activeWs as unknown as WebSocket, "p-oc2", 0, {
        username: "SoloC2",
        clanTag: null,
      }),
    ).toBe(true);
    const activeInfos = activeWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(activeInfos).toHaveLength(1);
    expect(activeInfos[0].clanOverflowBlocked).toBeUndefined();
    expect(activeOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      activeSendSpy.mock.invocationCallOrder[0],
    );

    // Re-add tag, prune all clients so interval stops, then rejoin into empty lobby
    game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-oc2", 0, {
      username: "[CLAN] C2",
      clanTag: "CLAN",
    });
    vi.advanceTimersByTime(61_000);
    game.pruneStaleClients();
    vi.advanceTimersByTime(1_000);

    const freshWs = makeMockWs();
    const freshOnSpy = vi.spyOn(freshWs, "on");
    const freshSendSpy = vi.spyOn(freshWs, "send");
    expect(game.rejoinClient(freshWs as unknown as WebSocket, "p-oc2", 0)).toBe(
      true,
    );
    expect(c2.spectator).toBe(false);
    const freshInfos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(freshInfos).toHaveLength(1);
    expect(freshOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      freshSendSpy.mock.invocationCallOrder[0],
    );
    vi.advanceTimersByTime(1_000);
    expect(
      freshWs
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info"),
    ).toHaveLength(2);
  });

  test("prestart empty-lobby rejoin freezes seats while broadcasting lobby_info once after attach and restarting interval", async () => {
    const game = makeGame({
      config: {
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [c1, c2] = joinRoster(game, [
      { id: "ps1", pid: "p-ps1", clan: "CLAN" },
      { id: "ps2", pid: "p-ps2", clan: "CLAN" },
    ]);
    game.prestart();
    await mockWsOf(c1).trigger("close");
    await mockWsOf(c2).trigger("close");
    vi.advanceTimersByTime(1_000);

    const freshWs = makeMockWs();
    const freshOnSpy = vi.spyOn(freshWs, "on");
    const freshSendSpy = vi.spyOn(freshWs, "send");
    expect(game.rejoinClient(freshWs as unknown as WebSocket, "p-ps2", 0)).toBe(
      true,
    );
    expect(c2.spectator).toBe(true);
    expect(c2.spectatorReason).toBe("clan_overflow");

    const infos = freshWs
      .sent()
      .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info");
    expect(infos).toHaveLength(1);
    expect(infos[0].clanOverflowBlocked).toBe(true);
    expect(freshOnSpy.mock.invocationCallOrder[0]).toBeLessThan(
      freshSendSpy.mock.invocationCallOrder[0],
    );

    vi.advanceTimersByTime(1_000);
    expect(
      freshWs
        .sent()
        .filter((m): m is ServerLobbyInfoMessage => m.type === "lobby_info"),
    ).toHaveLength(2);

    expect(
      game.rejoinClient(makeMockWs() as unknown as WebSocket, "p-ps1", 0),
    ).toBe(true);
    startGame(game);
    expect(c1.spectator).toBe(false);
    expect(c2.spectator).toBe(true);
  });

  test("spectator host can send lobby control intents, non-host spectator is rejected, and toggle_pause is dropped at ingress", async () => {
    const game = makeGame({
      creatorPersistentID: "f1-host-pid",
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const [host, , otherSpec] = joinRoster(game, [
      { id: "f1h", pid: "f1-host-pid", clan: "CLAN", spectator: true },
      { id: "f1p1", pid: "f1-p1-pid" },
      { id: "f1s2", pid: "f1-s2-pid", spectator: true },
    ]);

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

    startGame(game);
    await mockWsOf(host).emit({
      type: "intent",
      intent: { type: "toggle_pause", paused: true },
    });
    expect(game.isPaused()).toBe(false);
  });

  test("projectedPlayerCountForMaxPlayers simulates batch promotion without mutating clients or broadcasting", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 6,
        nations: "disabled",
      },
    });
    const [a1, , a2, b2] = joinRoster(game, [
      { id: "prA1", clan: "AAA" },
      { id: "prB1", clan: "BBB" },
      { id: "prA2", clan: "AAA" },
      { id: "prB2", clan: "BBB" },
    ]);
    game.updateGameConfig({ playerTeams: 3, maxPlayers: 2 });
    expect(game.numPlayers()).toBe(2);
    expect([a2, b2].every((c) => c.spectatorReason === "clan_overflow")).toBe(
      true,
    );
    const sentBefore = mockWsOf(a1).sent().length;

    expect(game.projectedPlayerCountForMaxPlayers(4)).toBe(4);
    expect(game.projectedPlayerCountForMaxPlayers(3)).toBe(2);
    expect(game.numPlayers()).toBe(2);
    expect(a2.spectator).toBe(true);
    expect(b2.spectator).toBe(true);
    expect(mockWsOf(a1).sent().length).toBe(sentBefore);
  });
});
