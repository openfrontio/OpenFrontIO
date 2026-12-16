import {
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import { ADMIN_BOT_CLIENT_ID } from "@openfront/engine-api/Schemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { createGameWireContext } from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerAdminBotRoutes,
  requireAdminBotKey,
} from "../../src/server/AdminBotRoutes";
import { archive } from "../../src/server/Archive";
import { GameManager } from "../../src/server/GameManager";
import { GamePhase } from "../../src/server/GameServer";
import { Gatekeeper, MatchGatekeeper } from "../../src/server/Gatekeeper";
import { ServerEnv } from "../../src/server/ServerEnv";
import {
  makeClient,
  mockLogger,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// Prevent GameServer.end() on started games from hitting the network or
// scheduling Archive retry timers.
vi.mock("../../src/server/Archive", () => ({
  archive: vi.fn(async () => {}),
  finalizeGameRecord: vi.fn((record: unknown) => record),
}));

type RouteHandler = (req: any, res: any, next?: any) => void;

const BASE_CREATE = {
  gameMap: GameMapType.World,
  gameMode: GameMode.FFA,
};

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    ended: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
    end() {
      res.ended = true;
      return res;
    },
  };
  return res;
}

function makeSpyGatekeeper() {
  const matchEnded = vi.fn();
  const hooks: MatchGatekeeper = {
    clientJoined: vi.fn(),
    intentObserved: vi.fn(),
    turnCommitted: vi.fn(),
    matchEnded,
  };
  const gatekeeper: Gatekeeper = {
    matchOpened: vi.fn(() => hooks),
  };
  return { gatekeeper, hooks, matchEnded };
}

function setupServer(
  opts: { workerId?: number; gatekeeper?: Gatekeeper } = {},
) {
  const workerId = opts.workerId ?? 0;
  const postChains: Record<string, RouteHandler[]> = {};
  const app: any = {
    post(path: string, ...handlers: RouteHandler[]) {
      postChains[path] = handlers;
    },
    get() {},
  };
  const log = mockLogger();
  const gm = new GameManager(log, opts.gatekeeper);
  registerAdminBotRoutes({ app, gm, workerId, log });

  const callPost = (
    path: string,
    req: { params?: Record<string, string>; body?: unknown } = {},
  ) => {
    const chain = postChains[path];
    if (!chain || chain.length === 0) {
      throw new Error(`route not registered: POST ${path}`);
    }
    const handler = chain[chain.length - 1];
    const res = mockRes();
    handler(req, res);
    return res;
  };

  const createBotGame = (overrides: Record<string, unknown> = {}) => {
    const res = callPost("/api/adminbot/create_game", {
      body: { ...BASE_CREATE, ...overrides },
    });
    expect(res.statusCode).toBe(200);
    const gameID = res.body.gameID as string;
    const game = gm.game(gameID);
    if (!game)
      throw new Error(`created game ${gameID} missing from GameManager`);
    return { gameID, game, res };
  };

  const endGame = (id: string, body?: unknown) =>
    callPost("/api/adminbot/game/:id/end", {
      params: { id },
      ...(body !== undefined ? { body } : {}),
    });

  return {
    gm,
    log,
    postChains,
    callPost,
    createBotGame,
    endGame,
  };
}

let minted: string[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  vi.mocked(archive).mockClear();
  minted = ["aaaa1111", "bbbb2222", "cccc3333", "dddd4444"];
  vi.spyOn(ServerEnv, "workerIndex").mockReturnValue(0);
  vi.spyOn(ServerEnv, "workerPath").mockReturnValue("w0");
  vi.spyOn(ServerEnv, "generateGameIdForWorker").mockImplementation(
    () => minted.shift() ?? null,
  );
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/adminbot/game/:id/end", () => {
  describe("route middleware & validation", () => {
    it("registers requireAdminBotKey ahead of the end handler", () => {
      const { postChains } = setupServer();
      const chain = postChains["/api/adminbot/game/:id/end"];
      expect(chain).toBeDefined();
      expect(chain.length).toBeGreaterThanOrEqual(2);
      expect(chain[0]).toBe(requireAdminBotKey);
      expect(chain[chain.length - 1]).not.toBe(requireAdminBotKey);
    });

    it("returns 400 on invalid game ID format", () => {
      const { endGame } = setupServer();

      const badChars = endGame("nope!");
      expect(badChars.statusCode).toBe(400);
      expect(badChars.body).toEqual({ error: "Invalid game ID" });

      const tooShort = endGame("abc");
      expect(tooShort.statusCode).toBe(400);
      expect(tooShort.body).toEqual({ error: "Invalid game ID" });
    });

    it("returns 400 when the game ID routes to a different worker", () => {
      const { endGame } = setupServer({ workerId: 0 });
      vi.spyOn(ServerEnv, "workerIndex").mockReturnValue(1);

      const res = endGame("aaaa1111");
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: "Worker, game id mismatch" });
    });

    it("returns 400 on invalid request body without ending the game", () => {
      const { createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      const invalidBodies: unknown[] = [
        { reason: "" },
        { reason: "   " },
        { reason: 123 },
        { reason: "x".repeat(129) },
        { reason: " ".repeat(128) + "a" },
        null,
        [],
        "host_closed",
        123,
      ];
      for (const body of invalidBodies) {
        const res = endGame(gameID, body);
        expect(res.statusCode).toBe(400);
        expect(typeof res.body?.error).toBe("string");
      }
      expect(game.hasEnded()).toBe(false);
    });

    it("accepts a missing body", () => {
      const { createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });
      expect(game.hasEnded()).toBe(true);
    });

    it("accepts an empty body object", () => {
      const { createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      const res = endGame(gameID, {});
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });
      expect(game.hasEnded()).toBe(true);
    });

    it("accepts a valid reason string and trims whitespace", () => {
      const { createBotGame, endGame, log } = setupServer();
      const { gameID, game } = createBotGame();

      const res = endGame(gameID, { reason: "  tournament_cancelled  " });
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });
      expect(game.hasEnded()).toBe(true);
      expect(log.info).toHaveBeenCalledWith(
        `admin bot ended game ${gameID}`,
        expect.objectContaining({
          gameID,
          reason: "tournament_cancelled",
          alreadyEnded: false,
        }),
      );
    });

    it("returns 404 when the game does not exist", () => {
      const { endGame } = setupServer();

      const res = endGame("missing1");
      expect(res.statusCode).toBe(404);
      expect(res.body).toEqual({ error: "Game not found" });
    });
  });

  describe("ownership restriction (adminBotCreated)", () => {
    it("returns 403 for a human-created private game", () => {
      const { gm, endGame } = setupServer();
      const game = gm.createGame(
        "human001",
        { gameType: GameType.Private },
        "human-creator-pid",
      )!;
      expect(game.isAdminBotCreated()).toBe(false);

      const res = endGame("human001");
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Game was not created by admin bot" });
      expect(game.hasEnded()).toBe(false);
    });

    it("returns 403 for a public game", () => {
      const { gm, endGame } = setupServer();
      const game = gm.createGame(
        "pubgm001",
        { gameType: GameType.Public },
        undefined,
        Date.now() + 30_000,
      )!;
      expect(game.isAdminBotCreated()).toBe(false);

      const res = endGame("pubgm001");
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Game was not created by admin bot" });
      expect(game.hasEnded()).toBe(false);
    });

    it("returns 403 for a matchmade game", () => {
      const { gm, endGame } = setupServer();
      const game = gm.createGame(
        "match001",
        { gameType: GameType.Public, maxPlayers: 2 },
        undefined,
        Date.now() + 30_000,
        undefined,
        [["pub-a"], ["pub-b"]],
        undefined,
        true,
      )!;
      expect(game.isAdminBotCreated()).toBe(false);

      const res = endGame("match001");
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Game was not created by admin bot" });
      expect(game.hasEnded()).toBe(false);
    });

    it("returns 200 on a game created via POST /api/adminbot/create_game", () => {
      const { createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();
      expect(game.isAdminBotCreated()).toBe(true);

      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });
      expect(game.hasEnded()).toBe(true);
    });

    it("returns 200 on every game created via POST /api/adminbot/create_pool", () => {
      const { gm, callPost, endGame } = setupServer();
      const poolRes = callPost("/api/adminbot/create_pool", {
        body: { ...BASE_CREATE, count: 3 },
      });
      expect(poolRes.statusCode).toBe(200);
      const lobbies = poolRes.body.lobbies as { gameID: string }[];
      expect(lobbies).toHaveLength(3);

      for (const { gameID } of lobbies) {
        const game = gm.game(gameID)!;
        expect(game.isAdminBotCreated()).toBe(true);

        const res = endGame(gameID);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ gameID, ended: true });
        expect(game.hasEnded()).toBe(true);
      }
    });
  });

  describe("graceful disconnect in Lobby phase", () => {
    it("closes connected clients with HostClosedLobby without kicking, delists immediately, and skips archive on tick", async () => {
      const { gm, createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame({ listed: true });

      const p1 = makeClient();
      const p2 = makeClient();
      expect(game.joinClient(p1)).toBe("joined");
      expect(game.joinClient(p2)).toBe("joined");
      expect(gm.listedLobbies().map((g) => g.id)).toContain(gameID);

      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });

      for (const client of [p1, p2]) {
        const ws = mockWsOf(client);
        expect(ws.sent()).toContainEqual({
          type: "error",
          error: CloseReason.HostClosedLobby,
        });
        expect(ws.close).toHaveBeenCalledWith(
          CloseCode.Normal,
          CloseReason.HostClosedLobby,
        );
        expect(game.wasAdmitted(client.persistentID)).toBe(true);
        expect(game.getClientIdForPersistentId(client.persistentID)).toBe(
          client.clientID,
        );
      }

      // Leaving the Lobby phase delists immediately — before GameManager.tick().
      expect(gm.listedLobbies().map((g) => g.id)).not.toContain(gameID);
      expect(game.hasEnded()).toBe(true);
      expect(game.phase()).toBe(GamePhase.Finished);

      gm.tick();
      await Promise.resolve();
      expect(archive).not.toHaveBeenCalled();
      expect(gm.game(gameID)).toBeNull();
    });
  });

  describe("mid-prestart cancellation", () => {
    it("sends HostClosedLobby (not HostEndedMatch), makes start() a no-op, and skips archive on tick", async () => {
      const { gm, createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      const p1 = makeClient();
      expect(game.joinClient(p1)).toBe("joined");

      game.prestart();
      expect(game.hasStarted()).toBe(true);

      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });

      const ws = mockWsOf(p1);
      const sent = ws.sent();
      expect(sent).toContainEqual({
        type: "error",
        error: CloseReason.HostClosedLobby,
      });
      expect(sent).not.toContainEqual({
        type: "error",
        error: CloseReason.HostEndedMatch,
      });
      expect(ws.close).toHaveBeenCalledWith(
        CloseCode.Normal,
        CloseReason.HostClosedLobby,
      );

      // Delayed start() landing after prestart cancellation must not start the game.
      game.start();
      expect(ws.sent().some((m) => m.type === "start")).toBe(false);
      expect(game.hasEnded()).toBe(true);
      expect(game.phase()).toBe(GamePhase.Finished);

      gm.tick();
      await Promise.resolve();
      expect(archive).not.toHaveBeenCalled();
      expect(gm.game(gameID)).toBeNull();
    });
  });

  describe("graceful disconnect in Active / running phase", () => {
    it("disconnects players and spectators with HostEndedMatch without kicking, archives, and prunes on tick", async () => {
      const { gatekeeper, matchEnded } = makeSpyGatekeeper();
      const { gm, createBotGame, endGame } = setupServer({ gatekeeper });
      const { gameID, game } = createBotGame();

      const player = makeClient();
      const spectator = makeClient({ spectator: true });
      expect(game.joinClient(player)).toBe("joined");
      expect(game.joinClient(spectator)).toBe("joined");

      startGame(game);
      expect(game.phase()).toBe(GamePhase.Active);
      const ctx = createGameWireContext([{ clientID: player.clientID }]);

      const endSpy = vi.spyOn(game, "end");
      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });

      for (const client of [player, spectator]) {
        const ws = mockWsOf(client);
        expect(ws.sent(ctx)).toContainEqual({
          type: "error",
          error: CloseReason.HostEndedMatch,
        });
        expect(ws.close).toHaveBeenCalledWith(
          CloseCode.Normal,
          CloseReason.HostEndedMatch,
        );
        expect(game.wasAdmitted(client.persistentID)).toBe(true);
        expect(game.getClientIdForPersistentId(client.persistentID)).toBe(
          client.clientID,
        );
      }

      expect(game.hasEnded()).toBe(true);
      expect(game.phase()).toBe(GamePhase.Finished);
      expect(endSpy).not.toHaveBeenCalled();
      expect(matchEnded).not.toHaveBeenCalled();

      gm.tick();
      await Promise.resolve();

      expect(endSpy).toHaveBeenCalledTimes(1);
      expect(archive).toHaveBeenCalledTimes(1);
      expect(matchEnded).toHaveBeenCalledTimes(1);
      expect(gm.game(gameID)).toBeNull();
      expect(gm.activeGames()).toBe(0);
    });
  });

  describe("resilience & ended-state guards", () => {
    it("still notifies and closes remaining clients if one ws.send() throws", () => {
      const { createBotGame, endGame, log } = setupServer();
      const { gameID, game } = createBotGame();

      const broken = makeClient();
      const healthy = makeClient();
      expect(game.joinClient(broken)).toBe("joined");
      expect(game.joinClient(healthy)).toBe("joined");

      const sendErr = new Error("socket write failed");
      mockWsOf(broken).send.mockImplementationOnce(() => {
        throw sendErr;
      });

      const res = endGame(gameID);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ gameID, ended: true });
      expect(game.hasEnded()).toBe(true);

      expect(log.warn).toHaveBeenCalledWith(
        "failed to close client on admin bot end",
        expect.objectContaining({
          gameID,
          clientID: broken.clientID,
          error: sendErr,
        }),
      );

      const healthyWs = mockWsOf(healthy);
      expect(healthyWs.sent()).toContainEqual({
        type: "error",
        error: CloseReason.HostClosedLobby,
      });
      expect(healthyWs.close).toHaveBeenCalledWith(
        CloseCode.Normal,
        CloseReason.HostClosedLobby,
      );
    });

    it("rejects handleIntent with 409 on an ended game before tick prunes it", () => {
      const { createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      expect(endGame(gameID).statusCode).toBe(200);

      const outcome = game.handleIntent(
        { type: "toggle_game_start_timer" },
        {
          clientID: ADMIN_BOT_CLIENT_ID,
          isLobbyCreator: false,
          isAdmin: true,
          isAdminBot: true,
        },
      );
      expect(outcome).toEqual({ status: 409, error: "game ended" });
    });
  });

  describe("idempotency & prune window", () => {
    it("returns 200 without duplicate error frames or re-closing sockets before tick, then 404 after tick", () => {
      const { gm, createBotGame, endGame } = setupServer();
      const { gameID, game } = createBotGame();

      const p1 = makeClient();
      expect(game.joinClient(p1)).toBe("joined");
      const ws = mockWsOf(p1);

      const first = endGame(gameID);
      expect(first.statusCode).toBe(200);
      expect(first.body).toEqual({ gameID, ended: true });

      const sendsAfterFirst = ws.send.mock.calls.length;
      const closesAfterFirst = ws.close.mock.calls.length;
      expect(closesAfterFirst).toBe(1);

      // Second call before GameManager.tick() prunes the game is idempotent.
      const second = endGame(gameID);
      expect(second.statusCode).toBe(200);
      expect(second.body).toEqual({ gameID, ended: true });
      expect(ws.send.mock.calls.length).toBe(sendsAfterFirst);
      expect(ws.close.mock.calls.length).toBe(closesAfterFirst);

      // Once tick() prunes the ended game, subsequent calls return 404.
      gm.tick();
      const afterPrune = endGame(gameID);
      expect(afterPrune.statusCode).toBe(404);
      expect(afterPrune.body).toEqual({ error: "Game not found" });
    });

    it("only invokes gatekeeper.matchEnded once when game.end() is called twice", async () => {
      const { gatekeeper, matchEnded } = makeSpyGatekeeper();
      const { createBotGame } = setupServer({ gatekeeper });
      const { game } = createBotGame();

      const p1 = makeClient();
      expect(game.joinClient(p1)).toBe("joined");
      startGame(game);

      await game.end();
      await game.end();

      expect(matchEnded).toHaveBeenCalledTimes(1);
    });
  });
});
