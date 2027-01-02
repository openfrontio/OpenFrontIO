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
    it("answers anyone while no preview key is configured", async () => {
      const game = makeGame();
      seat(game);
      expect((await get(game)).statusCode).toBe(200);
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

      it("401s a request with no credentials", async () => {
        const game = makeGame();
        seat(game);
        const res = await get(game);
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({ error: "Unauthorized" });
      });

      it("401s a wrong key", async () => {
        const game = makeGame();
        const res = await get(game, { "x-lobby-preview-key": "nope" });
        expect(res.statusCode).toBe(401);
      });

      it("401s an empty key header", async () => {
        const game = makeGame();
        const res = await get(game, { "x-lobby-preview-key": "" });
        expect(res.statusCode).toBe(401);
      });

      it("answers the site Worker's key", async () => {
        const game = makeGame();
        seat(game);
        const res = await get(game, { "x-lobby-preview-key": KEY });
        expect(res.statusCode).toBe(200);
        expect(res.body.gameID).toBe("lobby-info-game");
      });

      it("answers a spectator in the game, which is deliberate: the answer has no roster", async () => {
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
        expect(res.body.clients).toBeUndefined();
      });

      it("answers a player in the game", async () => {
        const game = makeGame();
        const { player } = seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "success",
          persistentId: player.persistentID,
          claims: null,
        });
        const res = await get(game, { authorization: "Bearer play-token" });
        expect(res.statusCode).toBe(200);
      });

      it("401s a valid token that is not in the game", async () => {
        const game = makeGame();
        seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "success",
          persistentId: "99999999-9999-4999-8999-999999999999",
          claims: null,
        });
        const res = await get(game, { authorization: "Bearer play-token" });
        expect(res.statusCode).toBe(401);
      });

      it("401s an invalid token", async () => {
        const game = makeGame();
        seat(game);
        vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
          type: "error",
          message: "bad token",
        });
        const res = await get(game, { authorization: "Bearer junk" });
        expect(res.statusCode).toBe(401);
      });
    });
  });
});

async function getExists(
  game: GameServer | null,
  headers: Record<string, string> = {},
) {
  let handler!: (req: any, res: any) => Promise<unknown>;
  registerLobbyInfoRoute({
    app: {
      get(path: string, h: typeof handler) {
        if (path === "/api/game/:id/exists") handler = h;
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

describe("GET /api/game/:id/exists", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports exists: false for an unknown game", async () => {
    const res = await getExists(null);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ exists: false });
  });

  it("reports exists: true without archived for a live unarchived game", async () => {
    const game = makeGame();
    seat(game);
    const res = await getExists(game);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ exists: true });
  });

  it("reports archived: true for an archived game when caller is not on the roster", async () => {
    const game = makeGame();
    seat(game);
    (game as any).archived = true;

    expect((await getExists(game)).body).toEqual({
      exists: true,
      archived: true,
    });

    vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
      type: "success",
      persistentId: "99999999-9999-4999-8999-999999999999",
      claims: null,
    });
    expect(
      (await getExists(game, { authorization: "Bearer other-player" })).body,
    ).toEqual({ exists: true, archived: true });
  });

  it("omits archived for a rostered player reloading during Keep Playing", async () => {
    const game = makeGame();
    const { player } = seat(game);
    (game as any).archived = true;

    vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
      type: "success",
      persistentId: player.persistentID,
      claims: null,
    });
    const res = await getExists(game, { authorization: "Bearer play-token" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ exists: true });
  });
});
