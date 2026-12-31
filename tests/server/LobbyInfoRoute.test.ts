import { GameType } from "@openfront/engine-api/game/GameTypes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameServer } from "../../src/server/GameServer";
import * as jwtModule from "../../src/server/jwt";
import { registerLobbyInfoRoute } from "../../src/server/LobbyInfoRoute";
import {
  makeClient,
  mockLogger as harnessLogger,
} from "../util/GameServerHarness";
import { testGameConfig } from "../util/Wire";

vi.mock("../../src/server/Logger", () => ({
  logger: {
    child: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
  },
}));

vi.mock("../../src/server/PollingLoop", () => ({ startPolling: vi.fn() }));

const mockLogger = harnessLogger();

const KEY = "preview-secret";
const HOST_PID = "11111111-1111-4111-8111-111111111111";

function makeGame(config: Record<string, unknown> = {}) {
  return new GameServer({
    id: "lobby-info-game",
    log: mockLogger,
    createdAt: Date.now(),
    gameConfig: testGameConfig({ gameType: GameType.Public, ...config }),
    creatorPersistentID: HOST_PID,
  });
}

// Seats a host (with the details a preview must not leak) and one player.
function seat(game: GameServer) {
  const host = makeClient({
    persistentID: HOST_PID,
    username: "TheHost",
    clanTag: "HST",
    levelBadge: { level: 42, prestige: 0, legend: false },
  });
  const player = makeClient({ username: "StreamerGuy", clanTag: "STR" });
  game.joinClient(host);
  game.joinClient(player);
  return { host, player };
}

async function get(
  game: GameServer | null,
  headers: Record<string, string> = {},
) {
  let handler!: (req: any, res: any) => Promise<unknown>;
  registerLobbyInfoRoute({
    app: {
      get(path: string, h: typeof handler) {
        if (path === "/api/game/:id") handler = h;
      },
    } as any,
    gm: { game: () => game } as any,
    log: mockLogger as any,
  });
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await handler({ headers, params: { id: "lobby-info-game" } }, res);
  return res as { statusCode: number; body: any };
}

describe("GET /api/game/:id", () => {
  beforeEach(() => {
    delete process.env.LOBBY_PREVIEW_KEY;
  });

  afterEach(() => {
    delete process.env.LOBBY_PREVIEW_KEY;
    vi.restoreAllMocks();
  });

  it("404s an unknown game", async () => {
    const res = await get(null);
    expect(res.statusCode).toBe(404);
  });

  describe("what it returns", () => {
    it("has no roster for a public lobby", async () => {
      const game = makeGame();
      seat(game);
      const { statusCode, body } = await get(game);
      expect(statusCode).toBe(200);
      expect(body.clients).toBeUndefined();
      expect(body.lobbyCreatorClientID).toBeUndefined();
      expect(body.gameID).toBe("lobby-info-game");
      expect(body.gameConfig.gameType).toBe(GameType.Public);
      expect(JSON.stringify(body)).not.toContain("StreamerGuy");
      expect(JSON.stringify(body)).not.toContain("TheHost");
    });

    it("names only the host of a private lobby, without badge fields", async () => {
      const game = makeGame({ gameType: GameType.Private });
      const { host } = seat(game);
      const { body } = await get(game);
      expect(body.lobbyCreatorClientID).toBe(host.clientID);
      expect(body.clients).toEqual([
        { clientID: host.clientID, username: "TheHost", clanTag: "HST" },
      ]);
      expect(JSON.stringify(body)).not.toContain("StreamerGuy");
    });

    it("names nobody in a private lobby that anonymizes names", async () => {
      const game = makeGame({
        gameType: GameType.Private,
        anonymizeNames: true,
      });
      seat(game);
      const { body } = await get(game);
      expect(body.clients).toBeUndefined();
      expect(body.lobbyCreatorClientID).toBeUndefined();
    });

    it("reports whether a private lobby is listed", async () => {
      const game = makeGame({ gameType: GameType.Private });
      seat(game);
      expect((await get(game)).body.listed).toBe(false);
      game.setListed(true);
      expect((await get(game)).body.listed).toBe(true);
    });
  });

  describe("who may read it", () => {
    it("answers anyone with statusInfo and previewInfo while no preview key is configured", async () => {
      const game = makeGame({ gameType: GameType.Private, maxPlayers: 8 });
      seat(game);
      const res = await get(game);
      expect(res.statusCode).toBe(200);
      expect(res.body.started).toBe(false);
      expect(res.body.playerCount).toBe(2);
      expect(res.body.maxPlayers).toBe(8);
      expect(res.body.gameMode).toBe(game.gameConfig.gameMode);
      expect(res.body.gameMap).toBe(game.gameConfig.gameMap);
      expect(res.body.gameConfig).toBeDefined();
      expect(res.body.listed).toBe(false);
      expect(JSON.stringify(res.body)).not.toContain("StreamerGuy");
    });

    it("treats an empty key, as an unset deploy secret leaves it, as unset", async () => {
      process.env.LOBBY_PREVIEW_KEY = "";
      const game = makeGame();
      seat(game);
      const res = await get(game);
      expect(res.statusCode).toBe(200);
      expect(res.body.clients).toBeUndefined();
      // An empty secret counts as unset, so any header gets the trimmed answer.
      expect((await get(game, { "x-lobby-preview-key": "" })).statusCode).toBe(
        200,
      );
    });

    describe("with a preview key configured", () => {
      beforeEach(() => {
        process.env.LOBBY_PREVIEW_KEY = KEY;
      });

      it("returns status-only JSON for a request with no credentials", async () => {
        const game = makeGame({ gameType: GameType.Private, maxPlayers: 8 });
        seat(game);
        const spectator = makeClient({ spectator: true });
        game.joinClient(spectator);
        const res = await get(game);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
          gameID: "lobby-info-game",
          serverTime: expect.any(Number),
          started: false,
          playerCount: 2,
          maxPlayers: 8,
          gameMode: game.gameConfig.gameMode,
          gameMap: game.gameConfig.gameMap,
        });
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
        const raw = JSON.stringify(res.body);
        expect(raw).not.toContain("TheHost");
        expect(raw).not.toContain("HST");
        expect(raw).not.toContain("StreamerGuy");
        expect(raw).not.toContain("STR");
      });

      it("returns status-only JSON with started: true once the game starts", async () => {
        const game = makeGame({ gameType: GameType.Private });
        seat(game);
        (game as any).stage = "started";
        const res = await get(game);
        expect(res.statusCode).toBe(200);
        expect(res.body.started).toBe(true);
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
      });

      it("returns status-only JSON for a wrong key", async () => {
        const game = makeGame({ gameType: GameType.Private });
        seat(game);
        const res = await get(game, { "x-lobby-preview-key": "nope" });
        expect(res.statusCode).toBe(200);
        expect(res.body.started).toBe(false);
        expect(res.body.playerCount).toBe(2);
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("TheHost");
      });

      it("returns status-only JSON for an empty key header", async () => {
        const game = makeGame({ gameType: GameType.Private });
        seat(game);
        const res = await get(game, { "x-lobby-preview-key": "" });
        expect(res.statusCode).toBe(200);
        expect(res.body.started).toBe(false);
        expect(res.body.playerCount).toBe(2);
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("TheHost");
      });

      it("answers the site Worker's key with previewInfo", async () => {
        const game = makeGame({ gameType: GameType.Private });
        const { host } = seat(game);
        const res = await get(game, { "x-lobby-preview-key": KEY });
        expect(res.statusCode).toBe(200);
        expect(res.body.gameID).toBe("lobby-info-game");
        expect(res.body.gameConfig).toBeDefined();
        expect(res.body.lobbyCreatorClientID).toBe(host.clientID);
      });

      it("answers a spectator in the game with previewInfo (no roster)", async () => {
        const game = makeGame();
        seat(game);
        const spectator = makeClient({ spectator: true });
        game.joinClient(spectator);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "success",
          persistentId: spectator.persistentID,
          claims: null,
        });
        const res = await get(game, { authorization: "Bearer play-token" });
        expect(res.statusCode).toBe(200);
        expect(res.body.gameConfig).toBeDefined();
        expect(res.body.clients).toBeUndefined();
      });

      it("answers a player in the game with previewInfo", async () => {
        const game = makeGame();
        const { player } = seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "success",
          persistentId: player.persistentID,
          claims: null,
        });
        const res = await get(game, { authorization: "Bearer play-token" });
        expect(res.statusCode).toBe(200);
        expect(res.body.gameConfig).toBeDefined();
      });

      it("returns status-only JSON for a valid token that is not in the game", async () => {
        const game = makeGame({ gameType: GameType.Private });
        seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "success",
          persistentId: "99999999-9999-4999-8999-999999999999",
          claims: null,
        });
        const res = await get(game, { authorization: "Bearer play-token" });
        expect(res.statusCode).toBe(200);
        expect(res.body.started).toBe(false);
        expect(res.body.playerCount).toBe(2);
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("TheHost");
      });

      it("returns status-only JSON for an invalid token", async () => {
        const game = makeGame({ gameType: GameType.Private });
        seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "error",
          message: "bad token",
        });
        const res = await get(game, { authorization: "Bearer junk" });
        expect(res.statusCode).toBe(200);
        expect(res.body.started).toBe(false);
        expect(res.body.playerCount).toBe(2);
        expect(res.body.clients).toBeUndefined();
        expect(res.body.lobbyCreatorClientID).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("TheHost");
      });
    });
  });
});
