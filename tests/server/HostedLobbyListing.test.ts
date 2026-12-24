import {
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  Trios,
} from "@openfront/engine-api/game/GameTypes";
import { LOBBY_LABEL_MAX } from "@openfront/engine-lib/Util";
import { CloseCode } from "@openfront/shared/CloseCodes";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { sanitizeLobbyLabel } from "@openfront/shared/SharedUtil";
import {
  FEATURED_LOBBY_AUTO_START_MS,
  HOSTED_LOBBY_AUTO_START_MS,
  LobbyLabelSchema,
  MAX_HOSTED_LOBBIES,
  MAX_HOSTED_LOBBY_PLAYERS,
} from "@openfront/shared/WireSchemas";
import EventEmitter from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { GameManager } from "../../src/server/GameManager";
import {
  GamePhase,
  GameServer,
  hashPersistentID,
  HOST_RECONNECT_GRACE_MS,
} from "../../src/server/GameServer";
import {
  InternalGameInfo,
  InternalPublicGames,
} from "../../src/server/IPCBridgeSchema";
import * as jwtModule from "../../src/server/jwt";
import { MasterLobbyService } from "../../src/server/MasterLobbyService";
import { ServerEnv } from "../../src/server/ServerEnv";
import {
  getListingEligibilityError,
  registerListingRoute,
} from "../../src/server/Worker";
import { WorkerLobbyService } from "../../src/server/WorkerLobbyService";
import {
  makeClient as harnessClient,
  mockLogger as harnessLogger,
  makeMockWs,
  MockWs,
  startGame,
} from "../util/GameServerHarness";
import { decodeSentLobbyMessage, testGameConfig } from "../util/Wire";

vi.mock("../../src/server/Logger", () => ({
  logger: {
    child: () => ({
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    }),
  },
}));

vi.mock("../../src/server/PollingLoop", () => ({
  startPolling: vi.fn(),
}));

const mockLogger = harnessLogger();

const CREATOR = "11111111-1111-4111-8111-111111111111";
const OTHER_CREATOR = "22222222-2222-4222-8222-222222222222";

const TWO_NATIONS = {
  id: "SCEN0001",
  version: 1,
  hash: "a".repeat(64),
  nations: ["NATION01", "NATION02"],
};

function makeGame(
  id = "test-game",
  creatorPersistentID: string | undefined = CREATOR,
  config: Record<string, unknown> = {},
) {
  return new GameServer({
    id,
    log: mockLogger,
    createdAt: Date.now(),
    gameConfig: testGameConfig({ gameType: GameType.Private, ...config }),
    creatorPersistentID,
  });
}

describe("GameServer listing", () => {
  it("is unlisted by default and toggles via setListed", () => {
    const game = makeGame();
    expect(game.isListed()).toBe(false);
    expect(game.getVisibleAt()).toBeUndefined();

    game.setListed(true);
    expect(game.isListed()).toBe(true);
    const visibleAt = game.getVisibleAt();
    expect(visibleAt).toBeTypeOf("number");

    game.setListed(false);
    expect(game.isListed()).toBe(false);
    expect(game.getVisibleAt()).toBe(visibleAt);
  });

  it("does not stamp visibleAt when private game countdown starts", () => {
    const game = makeGame();
    expect(game.getVisibleAt()).toBeUndefined();
    game.setStartsAt(Date.now() + 5000);
    expect(game.getVisibleAt()).toBeUndefined();
  });

  it("stamps visibleAt when public game countdown starts", () => {
    const game = makeGame("public-game", CREATOR, {
      gameType: GameType.Public,
    });
    expect(game.getVisibleAt()).toBeUndefined();
    game.setStartsAt(Date.now() + 5000);
    expect(game.getVisibleAt()).toBeTypeOf("number");
  });

  it("cannot be listed through update_game_config", () => {
    const game = makeGame();
    const result = game.handleIntent(
      { type: "update_game_config", config: { listed: true } } as any,
      {
        clientID: "c1",
        isLobbyCreator: true,
        isAdmin: false,
        isAdminBot: false,
      },
    );
    expect(result.status).toBe(200);
    expect(game.isListed()).toBe(false);
  });

  it("identifies its creator", () => {
    const game = makeGame();
    expect(game.isCreator(CREATOR)).toBe(true);
    expect(game.isCreator(OTHER_CREATOR)).toBe(false);
  });

  it("never matches a creator when created without one", () => {
    const game = new GameServer({
      id: "no-creator",
      log: mockLogger,
      createdAt: Date.now(),
      gameConfig: { gameType: GameType.Private } as any,
    });
    expect(game.isCreator(CREATOR)).toBe(false);
    expect(game.hashedCreatorID()).toBeUndefined();
  });

  it("exposes a stable hash of the creator id, not the raw id", () => {
    const game = makeGame();
    const hashed = game.hashedCreatorID();
    expect(hashed).toBe(hashPersistentID(CREATOR));
    expect(hashed).not.toContain(CREATOR);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reports a join whitelist only when non-empty", () => {
    expect(makeGame().hasJoinWhitelist()).toBe(false);
    expect(
      makeGame("g", CREATOR, { allowedPublicIds: [] }).hasJoinWhitelist(),
    ).toBe(false);
    expect(
      makeGame("g", CREATOR, { allowedPublicIds: ["p1"] }).hasJoinWhitelist(),
    ).toBe(true);
  });

  it("exposes the listed flag in gameInfo for private lobbies only", () => {
    const game = makeGame();
    expect(game.gameInfo().listed).toBe(false);
    game.setListed(true);
    expect(game.gameInfo().listed).toBe(true);

    const pub = new GameServer({
      id: "pub",
      log: mockLogger,
      createdAt: Date.now(),
      gameConfig: { gameType: GameType.Public } as any,
    });
    expect(pub.gameInfo().listed).toBeUndefined();
  });

  describe("getListingEligibilityError", () => {
    it("returns null for a valid, private lobby with no cheats or whitelist", () => {
      const game = makeGame();
      expect(getListingEligibilityError(game, 10)).toBeNull();
    });

    it("rejects public games or already started games", () => {
      const pub = new GameServer({
        id: "pub",
        log: mockLogger,
        createdAt: Date.now(),
        gameConfig: testGameConfig({ gameType: GameType.Public }),
      });
      expect(getListingEligibilityError(pub)).toBe("Game cannot be listed");

      const started = makeGame();
      started.prestart();
      expect(getListingEligibilityError(started)).toBe("Game cannot be listed");
    });

    it("rejects lobbies with an active join whitelist", () => {
      const game = makeGame("g", CREATOR, { allowedPublicIds: ["p1"] });
      expect(getListingEligibilityError(game)).toBe(
        "listing_whitelist_enabled",
      );
    });

    it("rejects lobbies with host cheats enabled", () => {
      const game = makeGame("g", CREATOR, {
        hostCheats: { infiniteGold: true },
      });
      expect(getListingEligibilityError(game)).toBe(
        "listing_host_cheats_enabled",
      );
    });

    it("checks a scenario lobby against its nations, not the dialog's cap", () => {
      const game = makeGame();
      const host = harnessClient({
        clientID: "HOST0001",
        persistentID: CREATOR,
        scenarioEditor: true,
      });
      game.joinClient(host);
      game.handleIntent(
        { type: "set_lobby_scenario", scenario: TWO_NATIONS },
        {
          clientID: host.clientID,
          isLobbyCreator: true,
          isAdmin: false,
          isAdminBot: false,
        },
      );
      // The lobby seats two, so neither a cap of one nor one past the
      // maximum matters: the server applies the nation count.
      expect(getListingEligibilityError(game, 1)).toBeNull();
      expect(
        getListingEligibilityError(game, MAX_HOSTED_LOBBY_PLAYERS + 1),
      ).toBeNull();

      // Every nation taken: no seat left to list.
      game.joinClient(harnessClient({ clientID: "GUEST001" }));
      expect(getListingEligibilityError(game, 50)).toBe(
        "listing_max_players_too_low",
      );
    });

    it("rejects when player count meets or exceeds maxPlayers cap", () => {
      const game = makeGame();
      expect(getListingEligibilityError(game, 0)).toBe(
        "listing_max_players_too_low",
      );
    });

    it("checks the effective team cap against player count", () => {
      const game = makeGame("team-eligibility", CREATOR, {
        gameMode: GameMode.Team,
        playerTeams: Trios,
      });
      game.joinClient(makeClient("p1", "c1", fakeWs()));
      game.joinClient(makeClient("p2", "c2", fakeWs()));
      game.joinClient(makeClient("p3", "c3", fakeWs()));
      expect(getListingEligibilityError(game, 5)).toBe(
        "listing_max_players_too_low",
      );
      expect(getListingEligibilityError(game, 6)).toBeNull();

      game.gameConfig.maxPlayers = 3;
      expect(getListingEligibilityError(game)).toBe(
        "listing_max_players_too_low",
      );
    });

    it("skips stored maxPlayers cap check when lobby is already listed and request omits maxPlayers", () => {
      const game = makeGame("listed-game", CREATOR);
      game.joinClient(makeClient("p1", "c1", fakeWs()));
      game.joinClient(makeClient("p2", "c2", fakeWs()));
      game.setListed(true, { maxPlayers: 2 });
      expect(game.isListed()).toBe(true);
      expect(game.numPlayers()).toBe(2);

      // Omitting maxPlayers on relist skips the stored cap check even when full.
      expect(getListingEligibilityError(game)).toBeNull();

      // Passing explicit maxPlayers <= numPlayers still rejects.
      expect(getListingEligibilityError(game, 2)).toBe(
        "listing_max_players_too_low",
      );
    });

    it("rejects a stored cap above the listing maximum when the request omits one", () => {
      const game = makeGame("big-game", CREATOR, {
        maxPlayers: MAX_HOSTED_LOBBY_PLAYERS + 1,
      });
      expect(getListingEligibilityError(game)).toBe(
        "listing_max_players_too_high",
      );
      expect(
        getListingEligibilityError(game, MAX_HOSTED_LOBBY_PLAYERS),
      ).toBeNull();
    });

    it("rejects when waiting clan_overflow spectators would promote under effectiveCap and fill all slots", () => {
      const game = makeGame("overflow-promote-eligibility", CREATOR, {
        gameMode: GameMode.Team,
        playerTeams: 6,
        nations: "disabled",
      });
      const a1 = harnessClient({ clanTag: "AAA" });
      const b1 = harnessClient({ clanTag: "BBB" });
      const a2 = harnessClient({ clanTag: "AAA" });
      const b2 = harnessClient({ clanTag: "BBB" });
      for (const c of [a1, b1, a2, b2]) game.joinClient(c);

      game.updateGameConfig({ playerTeams: 3, maxPlayers: 2 });
      expect(game.numPlayers()).toBe(2);
      expect(a2.spectatorReason).toBe("clan_overflow");
      expect(b2.spectatorReason).toBe("clan_overflow");

      // Under maxPlayers = 4, a2 and b2 both promote (projected = 4 >= 4),
      // leaving zero open public slots even though numPlayers() is only 2.
      expect(getListingEligibilityError(game, 4)).toBe(
        "listing_max_players_too_low",
      );
      expect(game.numPlayers()).toBe(2);
      expect(a2.spectator).toBe(true);
      expect(b2.spectator).toBe(true);
    });

    it("allows listing when waiting clan_overflow spectators cannot promote under effectiveCap", () => {
      const game = makeGame("overflow-blocked-eligibility", CREATOR, {
        gameMode: GameMode.Team,
        playerTeams: Trios,
        nations: "disabled",
      });
      const c1 = harnessClient({ clanTag: "CLAN" });
      const c2 = harnessClient({ clanTag: "CLAN" });
      const c3 = harnessClient({ clanTag: "CLAN" });
      const c4 = harnessClient({ clanTag: "CLAN" });
      const solos = Array.from({ length: 3 }, () => harnessClient());
      for (const c of [c1, c2, c3, c4, ...solos]) game.joinClient(c);

      expect(game.numPlayers()).toBe(6);
      expect(c4.spectator).toBe(true);
      expect(c4.spectatorReason).toBe("clan_overflow");

      // Clan is already at 3 in Trios, so c4 cannot promote under cap 9;
      // 3 public slots remain open and setListed must not auto-start.
      expect(getListingEligibilityError(game, 9)).toBeNull();
      game.setListed(true, { maxPlayers: 9 });
      expect(game.isListed()).toBe(true);
      expect(game.numPlayers()).toBe(6);
      expect(c4.spectator).toBe(true);
      expect(game.phase()).toBe(GamePhase.Lobby);
    });
  });

  describe("app.post('/api/game/:id/listing') interleaving", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("rejects listing when lobby settings change to enable host cheats while getUserMe is pending", async () => {
      let routeHandler!: (req: any, res: any) => Promise<any>;
      const mockApp = {
        post(path: string, handler: any) {
          if (path === "/api/game/:id/listing") {
            routeHandler = handler;
          }
        },
      };

      const game = makeGame("test-interleaving", CREATOR);
      const mockGm: any = {
        game: vi.fn((id: string) => (id === "test-interleaving" ? game : null)),
      };
      const mockLobbyService: any = {
        creatorHasListedLobby: vi.fn().mockReturnValue(false),
        hostedLobbyCount: vi.fn().mockReturnValue(0),
      };

      registerListingRoute({
        app: mockApp as any,
        gm: mockGm,
        lobbyService: mockLobbyService,
        log: mockLogger as any,
      });

      vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
        type: "success",
        persistentId: CREATOR,
        claims: null,
      });

      vi.spyOn(ServerEnv, "env").mockReturnValue(GameEnv.Prod);

      let resolveUserMe!: (val: any) => void;
      const userMePromise = new Promise((resolve) => {
        resolveUserMe = resolve;
      });
      const getUserMeSpy = vi
        .spyOn(jwtModule, "getUserMe")
        .mockImplementation(() => userMePromise as any);

      const req: any = {
        headers: { authorization: "Bearer test-token" },
        params: { id: "test-interleaving" },
        body: { listed: true },
      };
      const res: any = {
        statusCode: 200,
        body: undefined,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          this.body = data;
          return this;
        },
      };

      const listingPromise = routeHandler(req, res);

      // Wait until the handler passes preError validation and is suspended on getUserMe
      await vi.waitFor(() => expect(getUserMeSpy).toHaveBeenCalled());

      // Mutate the lobby config while getUserMe is pending
      game.updateGameConfig({ hostCheats: { infiniteGold: true } });

      resolveUserMe({
        type: "success",
        response: { player: { canCreatePublicLobbies: true } },
      });

      await listingPromise;

      expect(res.statusCode).toBe(409);
      expect(res.body).toEqual({ error: "listing_host_cheats_enabled" });
      expect(game.isListed()).toBe(false);
    });

    it("lists a scenario lobby at its nation count and freezes its scenario", async () => {
      let routeHandler!: (req: any, res: any) => Promise<any>;
      registerListingRoute({
        app: {
          post(path: string, handler: any) {
            if (path === "/api/game/:id/listing") routeHandler = handler;
          },
        } as any,
        gm: { game: () => game } as any,
        lobbyService: {
          creatorHasListedLobby: () => false,
          hostedLobbyCount: () => 0,
        } as any,
        log: mockLogger as any,
      });
      vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
        type: "success",
        persistentId: CREATOR,
        claims: null,
      });
      vi.spyOn(ServerEnv, "env").mockReturnValue(GameEnv.Prod);
      vi.spyOn(jwtModule, "getUserMe").mockResolvedValue({
        type: "success",
        response: { player: { canCreatePublicLobbies: true } },
      } as any);

      const game = makeGame("scenario-listing", CREATOR, { maxPlayers: 20 });
      const host = harnessClient({
        clientID: "HOST0001",
        persistentID: CREATOR,
        scenarioEditor: true,
      });
      game.joinClient(host);
      const setScenario = (scenario: typeof TWO_NATIONS | null) =>
        game.handleIntent(
          { type: "set_lobby_scenario", scenario },
          {
            clientID: host.clientID,
            isLobbyCreator: true,
            isAdmin: false,
            isAdminBot: false,
          },
        ).status;
      expect(setScenario(TWO_NATIONS)).toBe(200);

      const res: any = {
        statusCode: 200,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          this.body = data;
          return this;
        },
      };
      // The dialog's cap is ignored: the lobby seats one player per nation.
      await routeHandler(
        {
          headers: { authorization: "Bearer test-token" },
          params: { id: game.id },
          body: { listed: true, maxPlayers: 50 },
        },
        res,
      );
      expect(res.statusCode).toBe(200);
      expect(game.isListed()).toBe(true);
      expect(game.gameConfig.maxPlayers).toBe(2);
      expect(game.gameInfo().scenario?.id).toBe(TWO_NATIONS.id);

      // Players joined for this scenario: the host can't switch or drop it.
      expect(setScenario({ ...TWO_NATIONS, id: "SCEN0002" })).toBe(409);
      expect(setScenario(null)).toBe(409);
      expect(game.gameInfo().scenario?.id).toBe(TWO_NATIONS.id);
      expect(game.gameConfig.maxPlayers).toBe(2);
    });

    it("rejects POST /api/game/:id/listing when waiting clan_overflow spectators would promote to fill effectiveCap", async () => {
      let routeHandler!: (req: any, res: any) => Promise<any>;
      const mockApp = {
        post(path: string, handler: any) {
          if (path === "/api/game/:id/listing") {
            routeHandler = handler;
          }
        },
      };

      const game = makeGame("test-overflow-route-reject", CREATOR, {
        gameMode: GameMode.Team,
        playerTeams: 6,
        nations: "disabled",
      });
      const clanA = Array.from({ length: 5 }, () =>
        harnessClient({ clanTag: "AAA" }),
      );
      const clanB = Array.from({ length: 5 }, () =>
        harnessClient({ clanTag: "BBB" }),
      );
      for (const c of [...clanA, ...clanB]) game.joinClient(c);
      game.updateGameConfig({ playerTeams: 2, maxPlayers: 6 });

      expect(game.numPlayers()).toBe(6);
      expect(clanA[3].spectatorReason).toBe("clan_overflow");
      expect(clanB[3].spectatorReason).toBe("clan_overflow");

      const setListedSpy = vi.spyOn(game, "setListed");
      const mockGm: any = {
        game: vi.fn((id: string) =>
          id === "test-overflow-route-reject" ? game : null,
        ),
      };
      const mockLobbyService: any = {
        creatorHasListedLobby: vi.fn().mockReturnValue(false),
        hostedLobbyCount: vi.fn().mockReturnValue(0),
      };

      registerListingRoute({
        app: mockApp as any,
        gm: mockGm,
        lobbyService: mockLobbyService,
        log: mockLogger as any,
      });

      vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
        type: "success",
        persistentId: CREATOR,
        claims: null,
      });
      vi.spyOn(ServerEnv, "env").mockReturnValue(GameEnv.Dev);

      const req: any = {
        headers: { authorization: "Bearer test-token" },
        params: { id: "test-overflow-route-reject" },
        body: { listed: true, maxPlayers: 10 },
      };
      const res: any = {
        statusCode: 200,
        body: undefined,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          this.body = data;
          return this;
        },
      };

      await routeHandler(req, res);

      expect(res.statusCode).toBe(409);
      expect(res.body).toEqual({ error: "listing_max_players_too_low" });
      expect(setListedSpy).not.toHaveBeenCalled();
      expect(game.isListed()).toBe(false);
      expect(game.phase()).toBe(GamePhase.Lobby);
    });

    it("allows POST /api/game/:id/listing when waiting clan_overflow spectators cannot promote under effectiveCap", async () => {
      let routeHandler!: (req: any, res: any) => Promise<any>;
      const mockApp = {
        post(path: string, handler: any) {
          if (path === "/api/game/:id/listing") {
            routeHandler = handler;
          }
        },
      };

      const game = makeGame("test-overflow-route-allow", CREATOR, {
        gameMode: GameMode.Team,
        playerTeams: Trios,
        nations: "disabled",
      });
      const clan = Array.from({ length: 4 }, () =>
        harnessClient({ clanTag: "CLAN" }),
      );
      const solos = Array.from({ length: 3 }, () => harnessClient());
      for (const c of [...clan, ...solos]) game.joinClient(c);

      expect(game.numPlayers()).toBe(6);
      expect(clan[3].spectatorReason).toBe("clan_overflow");

      const mockGm: any = {
        game: vi.fn((id: string) =>
          id === "test-overflow-route-allow" ? game : null,
        ),
      };
      const mockLobbyService: any = {
        creatorHasListedLobby: vi.fn().mockReturnValue(false),
        hostedLobbyCount: vi.fn().mockReturnValue(0),
      };

      registerListingRoute({
        app: mockApp as any,
        gm: mockGm,
        lobbyService: mockLobbyService,
        log: mockLogger as any,
      });

      vi.spyOn(jwtModule, "verifyClientToken").mockResolvedValue({
        type: "success",
        persistentId: CREATOR,
        claims: null,
      });
      vi.spyOn(ServerEnv, "env").mockReturnValue(GameEnv.Dev);

      const req: any = {
        headers: { authorization: "Bearer test-token" },
        params: { id: "test-overflow-route-allow" },
        body: { listed: true, maxPlayers: 12 },
      };
      const res: any = {
        statusCode: 200,
        body: undefined,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          this.body = data;
          return this;
        },
      };

      await routeHandler(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ listed: true });
      expect(game.isListed()).toBe(true);
      expect(game.numPlayers()).toBe(6);
      expect(clan[3].spectator).toBe(true);
      expect(game.phase()).toBe(GamePhase.Lobby);
    });
  });
});

describe("GameManager.listedLobbies", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("returns only listed private lobbies still in the lobby phase", () => {
    const gm = new GameManager(mockLogger);
    const unlisted = gm.createGame("g-unlisted", undefined, CREATOR)!;
    const listed = gm.createGame("g-listed", undefined, CREATOR)!;
    listed.setListed(true);

    expect(gm.listedLobbies().map((g) => g.id)).toEqual(["g-listed"]);
    expect(gm.publicLobbies()).toEqual([]);
    expect(unlisted.isListed()).toBe(false);
  });

  it("excludes public games even if flagged listed", () => {
    const gm = new GameManager(mockLogger);
    const pub = gm.createGame(
      "g-public",
      testGameConfig({ gameType: GameType.Public }),
      undefined,
    )!;
    pub.setListed(true);

    expect(gm.listedLobbies()).toEqual([]);
    expect(gm.publicLobbies().map((g) => g.id)).toEqual(["g-public"]);
  });

  it("drops a listed lobby once its game starts", () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-started", undefined, CREATOR)!;
    game.setListed(true);
    expect(gm.listedLobbies()).toHaveLength(1);

    startGame(game);
    expect(gm.listedLobbies()).toEqual([]);
  });
});

describe("listed lobby auto-start", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("tracks the deadline from when the lobby was listed", () => {
    const game = makeGame();
    expect(game.autoStartAt()).toBeUndefined();

    game.setListed(true);
    const deadline = Date.now() + HOSTED_LOBBY_AUTO_START_MS;
    expect(game.autoStartAt()).toBe(deadline);
    expect(game.gameInfo().autoStartAt).toBe(deadline);

    // A duplicate toggle must not extend the deadline...
    vi.setSystemTime(Date.now() + 60_000);
    game.setListed(true);
    expect(game.autoStartAt()).toBe(deadline);

    // ...unlisting cancels it, and relisting starts a fresh one.
    game.setListed(false);
    expect(game.autoStartAt()).toBeUndefined();
    game.setListed(true);
    expect(game.autoStartAt()).toBe(Date.now() + HOSTED_LOBBY_AUTO_START_MS);
  });

  it("arms the start countdown only once the deadline passes", () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame(
      "g-auto-start",
      { startDelay: 30 } as any,
      CREATOR,
    )!;
    game.setListed(true);

    vi.setSystemTime(Date.now() + HOSTED_LOBBY_AUTO_START_MS - 1000);
    gm.tick();
    expect(game.gameInfo().startsAt).toBeUndefined();

    vi.setSystemTime(Date.now() + 2000);
    gm.tick();
    expect(game.gameInfo().startsAt).toBe(Date.now() + 30_000);
    // Still listed while the start countdown runs (the phase change on
    // start delists).
    expect(gm.listedLobbies()).toHaveLength(1);
  });

  it("applies the host's start time and player cap", () => {
    const game = makeGame();
    game.joinClient(makeClient("host", CREATOR, fakeWs()));
    game.setListed(true, { autoStartMs: 2 * 60_000, maxPlayers: 2 });
    expect(game.autoStartAt()).toBe(Date.now() + 2 * 60_000);
    expect(game.gameInfo().gameConfig?.maxPlayers).toBe(2);
    expect(game.phase()).toBe(GamePhase.Lobby);

    // Relisting can't change the advertised cap.
    game.setListed(true, { maxPlayers: 50 });
    expect(game.gameInfo().gameConfig?.maxPlayers).toBe(2);

    // Filling to the cap starts the game before the deadline.
    game.joinClient(makeClient("guest", OTHER_CREATOR, fakeWs()));
    expect(game.phase()).toBe(GamePhase.Active);
  });

  it("adjusts the listing player cap for team games", () => {
    const game = makeGame("team-game", CREATOR, {
      gameMode: GameMode.Team,
      playerTeams: Trios,
    });
    game.joinClient(makeClient("host", CREATOR, fakeWs()));
    game.setListed(true, { maxPlayers: 100 });
    expect(game.gameInfo().gameConfig?.maxPlayers).toBe(99);

    // Adjusts unaligned stored maxPlayers when options omit maxPlayers.
    const game2 = makeGame("team-game-no-opts", CREATOR, {
      gameMode: GameMode.Team,
      playerTeams: Trios,
      maxPlayers: 100,
    });
    game2.joinClient(makeClient("host", CREATOR, fakeWs()));
    game2.setListed(true);
    expect(game2.gameInfo().gameConfig?.maxPlayers).toBe(99);

    // Enforces at least a full team size when cap is smaller than team size.
    const game3 = makeGame("team-game-small", CREATOR, {
      gameMode: GameMode.Team,
      playerTeams: Trios,
    });
    game3.joinClient(makeClient("host", CREATOR, fakeWs()));
    game3.setListed(true, { maxPlayers: 2 });
    expect(game3.gameInfo().gameConfig?.maxPlayers).toBe(3);

    // Leaves configured cap unchanged for numeric team counts.
    const game4 = makeGame("team-game-numeric", CREATOR, {
      gameMode: GameMode.Team,
      playerTeams: 3,
    });
    game4.joinClient(makeClient("host", CREATOR, fakeWs()));
    game4.setListed(true, { maxPlayers: 5 });
    expect(game4.gameInfo().gameConfig?.maxPlayers).toBe(5);
  });

  it("never auto-starts an unlisted lobby", () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-manual", undefined, CREATOR)!;

    vi.setSystemTime(Date.now() + HOSTED_LOBBY_AUTO_START_MS * 2);
    gm.tick();
    expect(game.gameInfo().startsAt).toBeUndefined();
  });
});

const fakeWs = makeMockWs;

function makeClient(clientID: string, persistentID: string, ws: MockWs) {
  return harnessClient({
    clientID,
    persistentID,
    ip: "1.2.3.4",
    username: `user_${clientID}`,
    ws,
  });
}

describe("host-left lobby teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("ends and prunes an unlisted lobby when the host leaves", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-host-leaves", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    expect(game.joinClient(makeClient("host", CREATOR, hostWs))).toBe("joined");
    expect(game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs))).toBe(
      "joined",
    );

    await hostWs.trigger("close", CloseCode.Left);

    // Remaining players are kicked...
    expect(guestWs.close).toHaveBeenCalled();
    expect(guestWs.sent()).toContainEqual({
      type: "error",
      error: "kick_reason.host_left",
    });
    expect(game.phase()).toBe(GamePhase.Finished);

    // ...and the next manager tick prunes the game entirely.
    gm.tick();
    expect(gm.game("g-host-leaves")).toBeNull();
  });

  // Lets time pass the way it does for connected clients: each still pings
  // every 5s, so only the host's absence is being tested, not the stale-ping
  // prune.
  async function passTime(ms: number, ...live: MockWs[]) {
    for (let left = ms; left > 0; left -= 5000) {
      vi.advanceTimersByTime(Math.min(5000, left));
      for (const ws of live) await ws.emit({ type: "ping", sentAt: 0 });
    }
  }

  // OPE-1113: a host on a phone switches to another app to share the link,
  // the OS suspends theirs and the connection drops (1006, no close frame).
  it("holds an unlisted lobby for a host whose connection drops", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-host-drops", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    await hostWs.trigger("close", 1006);
    expect(guestWs.close).not.toHaveBeenCalled();
    expect(game.phase()).toBe(GamePhase.Lobby);

    // A friend follows the invite link while the host is away...
    await passTime(20_000, guestWs);
    const friendWs = fakeWs();
    expect(
      game.joinClient(
        makeClient("friend", "33333333-3333-4333-8333-333333333333", friendWs),
      ),
    ).toBe("joined");

    // ...and the host's client reconnects when the app comes back. Its
    // reconnect mapping went with the drop, so it joins afresh.
    await passTime(30_000, guestWs, friendWs);
    const hostBackWs = fakeWs();
    expect(game.joinClient(makeClient("hostback", CREATOR, hostBackWs))).toBe(
      "joined",
    );

    // Long past the grace, the lobby is still open, everyone is still in it,
    // and the host is still its host.
    await passTime(HOST_RECONNECT_GRACE_MS, guestWs, friendWs, hostBackWs);
    gm.tick();
    expect(gm.game("g-host-drops")).toBe(game);
    expect(game.phase()).toBe(GamePhase.Lobby);
    expect(game.activeClients().map((c) => c.clientID)).toEqual([
      "guest",
      "friend",
      "hostback",
    ]);
    expect(game.gameInfo().lobbyCreatorClientID).toBe("hostback");
  });

  it("closes the lobby when a dropped host does not come back", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-host-gone", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    await hostWs.trigger("close", 1006);
    await passTime(HOST_RECONNECT_GRACE_MS - 5000, guestWs);
    gm.tick();
    expect(guestWs.close).not.toHaveBeenCalled();
    expect(gm.game("g-host-gone")).toBe(game);

    await passTime(5000, guestWs);
    gm.tick();
    expect(guestWs.sent()).toContainEqual({
      type: "error",
      error: "kick_reason.host_left",
    });
    expect(guestWs.close).toHaveBeenCalled();
    expect(gm.game("g-host-gone")).toBeNull();
  });

  it("gives a host who drops again a fresh grace period", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-host-twice", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    await hostWs.trigger("close", 1006);
    await passTime(HOST_RECONNECT_GRACE_MS - 10_000, guestWs);
    const hostBackWs = fakeWs();
    game.joinClient(makeClient("hostback", CREATOR, hostBackWs));
    await hostBackWs.trigger("close", 1006);

    await passTime(HOST_RECONNECT_GRACE_MS - 10_000, guestWs);
    gm.tick();
    expect(guestWs.close).not.toHaveBeenCalled();
    await passTime(10_000, guestWs);
    gm.tick();
    expect(guestWs.close).toHaveBeenCalled();
  });

  it("keeps a listed lobby going when the host leaves", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-listed-host-leaves", undefined, CREATOR)!;
    game.setListed(true);

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    await hostWs.trigger("close");

    // The guest keeps their seat, the lobby stays listed, and it still
    // starts on its listing deadline.
    expect(guestWs.close).not.toHaveBeenCalled();
    expect(game.phase()).toBe(GamePhase.Lobby);
    expect(gm.listedLobbies()).toEqual([game]);
    expect(game.autoStartAt()).toBeDefined();
  });

  it("closes the lobby at once when a dropped host is kicked", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-kicked-while-away", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    await hostWs.trigger("close", 1006);
    expect(game.phase()).toBe(GamePhase.Lobby);
    game.kickClient("host", "kick_reason.admin");

    expect(guestWs.close).toHaveBeenCalled();
    expect(game.phase()).toBe(GamePhase.Finished);
  });

  it("stops the start countdown when the host drops", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-countdown-drop", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));
    game.setStartsAt(Date.now() + 10_000);

    await hostWs.trigger("close", 1006);
    await passTime(20_000, guestWs);
    gm.tick();
    expect(game.phase()).toBe(GamePhase.Lobby);
    expect(game.gameInfo().startsAt).toBeUndefined();
  });

  it("keeps a lobby listed after its host dropped going past the grace", async () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-listed-after-drop", undefined, CREATOR)!;

    const hostWs = fakeWs();
    const guestWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.joinClient(makeClient("guest", OTHER_CREATOR, guestWs));

    // The host drops while their Public request is still in flight, and the
    // listing lands afterwards.
    await hostWs.trigger("close", 1006);
    game.setListed(true);

    await passTime(HOST_RECONNECT_GRACE_MS + 5000, guestWs);
    gm.tick();
    expect(guestWs.close).not.toHaveBeenCalled();
    expect(game.phase()).toBe(GamePhase.Lobby);
    expect(gm.listedLobbies()).toEqual([game]);
  });

  it("tears down even when the host socket was already dead on join", () => {
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-dead-socket", undefined, CREATOR)!;

    const hostWs = fakeWs();
    hostWs.readyState = WebSocket.CLOSED;
    game.joinClient(makeClient("host", CREATOR, hostWs));

    // No close frame to read, so it counts as a drop.
    expect(game.phase()).toBe(GamePhase.Lobby);
    vi.advanceTimersByTime(HOST_RECONNECT_GRACE_MS);
    gm.tick();
    expect(game.phase()).toBe(GamePhase.Finished);
  });

  it("rejects joins into an ended lobby before it is pruned", async () => {
    const game = makeGame();
    await game.end();
    expect(game.joinClient({} as any)).toBe("ended");
  });

  it("does not tear down when the host disconnects during prestart", async () => {
    // During the lobby -> game transition the host modal closes and sockets
    // churn; a starting game (e.g. listed-lobby auto-start) must survive it.
    const gm = new GameManager(mockLogger);
    const game = gm.createGame("g-prestart", undefined, CREATOR)!;
    game.setListed(true);

    const hostWs = fakeWs();
    game.joinClient(makeClient("host", CREATOR, hostWs));
    game.prestart();

    await hostWs.trigger("close");

    expect(game.phase()).not.toBe(GamePhase.Finished);
  });
});

describe("listed lobby host powers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const asHost = {
    clientID: "host",
    isLobbyCreator: true,
    isAdmin: false,
    isAdminBot: false,
  };
  const asBot = {
    clientID: "bot",
    isLobbyCreator: false,
    isAdmin: true,
    isAdminBot: true,
  };

  it("freezes the host's config once listed", () => {
    const game = makeGame();
    const bots = { type: "update_game_config", config: { bots: 7 } } as any;
    game.setListed(true);
    expect(game.handleIntent(bots, asHost).status).toBe(409);
    expect(game.gameInfo().gameConfig?.bots).not.toBe(7);
  });

  it("reports host cheats only when a cheat is actually granted", () => {
    expect(makeGame().hasHostCheats()).toBe(false);
    expect(makeGame("g", CREATOR, { hostCheats: {} }).hasHostCheats()).toBe(
      false,
    );
    expect(
      makeGame("g", CREATOR, {
        hostCheats: { infiniteGold: false, infiniteTroops: false },
      }).hasHostCheats(),
    ).toBe(false);
    expect(
      makeGame("g", CREATOR, {
        hostCheats: { infiniteGold: true },
      }).hasHostCheats(),
    ).toBe(true);
    expect(
      makeGame("g", CREATOR, {
        hostCheats: { goldMultiplier: 2 },
      }).hasHostCheats(),
    ).toBe(true);
  });

  it("blocks host kicks while listed; admins still can", () => {
    const game = makeGame("g-kick");
    game.joinClient(makeClient("host", CREATOR, fakeWs()));
    game.joinClient(makeClient("guest", OTHER_CREATOR, fakeWs()));
    game.setListed(true);

    const kick = { type: "kick_player", targetClientID: "guest" } as any;
    expect(game.handleIntent(kick, asHost).status).toBe(403);

    // Unlisting restores the host's kick power.
    game.setListed(false);
    expect(game.handleIntent(kick, asHost).status).toBe(200);
  });

  it("blocks host pause controls while listed", () => {
    const game = makeGame("g-pause");
    startGame(game);
    game.setListed(true);

    const pause = { type: "toggle_pause", paused: true } as any;
    expect(game.handleIntent(pause, asHost)).toEqual({
      status: 403,
      error: "the host cannot pause a publicly listed game",
    });
    expect(game.isPaused()).toBe(false);

    // Unlisting restores the host's pause control.
    game.setListed(false);
    expect(game.handleIntent(pause, asHost).status).toBe(200);
    expect(game.isPaused()).toBe(true);
  });

  it("lets admins kick in a listed lobby", () => {
    const game = makeGame("g-admin-kick");
    game.joinClient(makeClient("host", CREATOR, fakeWs()));
    game.joinClient(makeClient("guest", OTHER_CREATOR, fakeWs()));
    game.setListed(true);

    const asAdmin = {
      clientID: "admin",
      isLobbyCreator: false,
      isAdmin: true,
      isAdminBot: false,
    };
    expect(
      game.handleIntent(
        { type: "kick_player", targetClientID: "guest" } as any,
        asAdmin,
      ).status,
    ).toBe(200);
  });

  it("rejects a join whitelist while listed instead of delisting", () => {
    const game = makeGame();
    game.setListed(true);

    const empty = {
      type: "update_game_config",
      config: { allowedPublicIds: [] },
    } as any;
    expect(game.handleIntent(empty, asBot).status).toBe(200);
    expect(game.isListed()).toBe(true);

    const whitelist = {
      type: "update_game_config",
      config: { allowedPublicIds: ["p1"] },
    } as any;
    expect(game.handleIntent(whitelist, asBot).status).toBe(409);
    expect(game.isListed()).toBe(true);
    expect(game.hasJoinWhitelist()).toBe(false);
  });

  it("rejects enabling host cheats while listed", () => {
    const game = makeGame();
    game.setListed(true);

    const cheats = {
      type: "update_game_config",
      config: { hostCheats: { infiniteGold: true } },
    } as any;
    expect(game.handleIntent(cheats, asBot).status).toBe(409);
    expect(game.hasHostCheats()).toBe(false);

    // A neutral hostCheats block still goes through (the client always
    // sends the field), as do real cheats once the lobby is unlisted.
    expect(
      game.handleIntent(
        { type: "update_game_config", config: { hostCheats: {} } } as any,
        asBot,
      ).status,
    ).toBe(200);
    game.setListed(false);
    expect(game.handleIntent(cheats, asHost).status).toBe(200);
    expect(game.hasHostCheats()).toBe(true);
  });
});

function hostedLobby(
  gameID: string,
  creatorID: string | undefined,
  extra: Partial<InternalGameInfo> = {},
): InternalGameInfo {
  return {
    gameID,
    numClients: 0,
    publicGameType: "hosted",
    creatorID,
    ...extra,
  };
}

describe("MasterLobbyService hosted lobbies", () => {
  function createService() {
    // Scheduling mints game ids under the own instance letter, which resolves
    // through DOMAIN against the dev-default cluster map.
    vi.stubEnv("DOMAIN", "localhost");
    vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(2);
    vi.spyOn(ServerEnv, "workerIndex").mockReturnValue(1);
    vi.spyOn(ServerEnv, "gameCreationRate").mockReturnValue(60_000);
    const playlist = {
      gameConfig: vi.fn().mockResolvedValue({ gameType: GameType.Public }),
    };
    const log = { info: vi.fn(), error: vi.fn() } as any;
    const service = new MasterLobbyService(playlist as any, log);

    const workers = [1, 2].map((id) => {
      const worker = new EventEmitter();
      (worker as any).send = vi.fn();
      service.registerWorker(id, worker as any);
      return worker;
    });
    return { service, workers };
  }

  function sentMessages(worker: EventEmitter): any[] {
    return ((worker as any).send as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0],
    );
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("aggregates hosted lobbies and dedupes by creator across workers", () => {
    const { service, workers } = createService();
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [
        hostedLobby("bbb", "creator-a"),
        hostedLobby("ccc", "creator-b"),
      ],
    });
    // Same creator listed a second lobby on another worker before the first
    // broadcast landed; only the stable-sort winner may survive.
    workers[1].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("aaa", "creator-a")],
    });

    (service as any).broadcastLobbies();

    const broadcast = sentMessages(workers[0]).find(
      (m) => m.type === "lobbiesBroadcast",
    );
    expect(broadcast).toBeDefined();
    const hosted = broadcast.publicGames.games.hosted;
    expect(hosted.map((l: InternalGameInfo) => l.gameID)).toEqual([
      "aaa",
      "ccc",
    ]);
  });

  it("keeps the valid lobbies when a report contains a malformed entry", () => {
    const { service, workers } = createService();
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [
        // Missing publicGameType, like a matchmaking game reported by
        // mistake. It must be dropped without discarding the whole report.
        { gameID: "bad", numClients: 0 },
        hostedLobby("ok", "creator-a"),
      ],
    });

    (service as any).broadcastLobbies();

    const broadcast = sentMessages(workers[0]).find(
      (m) => m.type === "lobbiesBroadcast",
    );
    const hosted = broadcast.publicGames.games.hosted;
    expect(hosted.map((l: InternalGameInfo) => l.gameID)).toEqual(["ok"]);
  });

  it("delists a dedup loser only after two consecutive losing broadcasts", () => {
    const { service, workers } = createService();
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("bbb", "creator-a")],
    });
    workers[1].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("aaa", "creator-a")],
    });

    (service as any).broadcastLobbies();
    (service as any).broadcastLobbies();

    const broadcasts = sentMessages(workers[0]).filter(
      (m) => m.type === "lobbiesBroadcast",
    );
    // First loss could be a stale worker report; only the second in a row
    // triggers the delist.
    expect(broadcasts[0].delistGameIDs).toBeUndefined();
    expect(broadcasts[1].delistGameIDs).toEqual(["bbb"]);
  });

  it("caps hosted lobbies at MAX_HOSTED_LOBBIES and delists the overflow", () => {
    const { service, workers } = createService();
    const lobbies = Array.from({ length: MAX_HOSTED_LOBBIES + 1 }, (_, i) =>
      hostedLobby(`g${String(i).padStart(2, "0")}`, `creator-${i}`),
    );
    workers[0].emit("message", { type: "lobbyList", lobbies });

    (service as any).broadcastLobbies();
    (service as any).broadcastLobbies();

    const broadcasts = sentMessages(workers[0]).filter(
      (m) => m.type === "lobbiesBroadcast",
    );
    expect(broadcasts[0].publicGames.games.hosted).toHaveLength(
      MAX_HOSTED_LOBBIES,
    );
    // The sort loser (highest gameID) is dropped from the broadcast and,
    // after two consecutive losing cycles, delisted.
    expect(broadcasts[0].delistGameIDs).toBeUndefined();
    expect(broadcasts[1].delistGameIDs).toEqual([`g${MAX_HOSTED_LOBBIES}`]);
  });

  it("keeps a featured lobby listed when the cap overflows", () => {
    // Delisting is permanent — the worker clears listedAt — so an announced
    // event that loses the cap never comes back and its audience arrives to
    // nothing. The featured lobby here sorts LAST by gameID, so without
    // priority it is exactly the one the overflow would drop.
    const { service, workers } = createService();
    const ordinary = Array.from({ length: MAX_HOSTED_LOBBIES }, (_, i) =>
      hostedLobby(`g${String(i).padStart(2, "0")}`, `creator-${i}`),
    );
    const featured = hostedLobby("zzz", "creator-adminbot", {
      featured: true,
      label: "Europe — OFM Scrims",
    });
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [...ordinary, featured],
    });

    (service as any).broadcastLobbies();
    (service as any).broadcastLobbies();

    const broadcasts = sentMessages(workers[0]).filter(
      (m) => m.type === "lobbiesBroadcast",
    );
    const hosted = broadcasts[0].publicGames.games.hosted;
    expect(hosted).toHaveLength(MAX_HOSTED_LOBBIES);
    expect(hosted[0].gameID).toBe("zzz");
    // An ordinary lobby takes the overflow instead.
    expect(broadcasts[1].delistGameIDs).toEqual([
      `g${String(MAX_HOSTED_LOBBIES - 1).padStart(2, "0")}`,
    ]);
  });

  it("does not delist when the duplicate disappears after one broadcast", () => {
    const { service, workers } = createService();
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("bbb", "creator-a")],
    });
    workers[1].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("aaa", "creator-a")],
    });
    (service as any).broadcastLobbies();

    // The losing entry was stale: the next report no longer contains it.
    workers[0].emit("message", { type: "lobbyList", lobbies: [] });
    (service as any).broadcastLobbies();

    for (const msg of sentMessages(workers[0])) {
      if (msg.type === "lobbiesBroadcast") {
        expect(msg.delistGameIDs).toBeUndefined();
      }
    }
  });

  it("never schedules or sets countdowns on hosted lobbies", async () => {
    const { service, workers } = createService();
    workers[0].emit("message", {
      type: "lobbyList",
      lobbies: [hostedLobby("hosted1", "creator-a")],
    });

    await (service as any).maybeScheduleLobby();

    for (const worker of workers) {
      for (const msg of sentMessages(worker)) {
        if (msg.type === "updateLobby") {
          expect(msg.gameID).not.toBe("hosted1");
        }
        if (msg.type === "createGame") {
          expect(msg.publicGameType).not.toBe("hosted");
        }
      }
    }
    // The scheduled types still get their replacement lobbies.
    const created = workers.flatMap((w) =>
      sentMessages(w).filter((m) => m.type === "createGame"),
    );
    expect(created.map((m) => m.publicGameType).sort()).toEqual([
      "ffa",
      "special",
      "team",
    ]);
  });
});

describe("WorkerLobbyService hosted lobbies", () => {
  let service: WorkerLobbyService;
  let gm: any;
  let sendToMaster: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    gm = {
      publicLobbies: vi.fn().mockReturnValue([]),
      listedLobbies: vi.fn().mockReturnValue([]),
      game: vi.fn().mockReturnValue(null),
      activeGames: vi.fn().mockReturnValue(0),
    };
    const server = new EventEmitter();
    service = new WorkerLobbyService(
      server as any,
      { handleUpgrade: vi.fn() } as any,
      gm,
      mockLogger,
    );
    // Never touch the real process IPC channel: vitest forks use it.
    sendToMaster = vi.fn();
    (service as any).sendToMaster = sendToMaster;
  });

  function emitBroadcast(
    games: InternalPublicGames["games"],
    serverTime = 1000,
    delistGameIDs?: string[],
  ) {
    (service as any).handleMasterMessage({
      type: "lobbiesBroadcast",
      publicGames: { serverTime, games },
      delistGameIDs,
    });
  }

  function connectClient() {
    const ws = {
      send: vi.fn(),
      on: vi.fn(),
      readyState: WebSocket.OPEN,
    };
    (service as any).lobbiesWss.emit("connection", ws);
    return ws;
  }

  function sentPayloads(ws: { send: ReturnType<typeof vi.fn> }): any[] {
    return ws.send.mock.calls.map((c) => decodeSentLobbyMessage(c[0]));
  }

  it("reports listed lobbies to master as hosted, with creatorID and without host-only config", () => {
    const game = makeGame("hosted-g1", CREATOR, {
      allowedPublicIds: ["p1"],
      nameReveals: ["c1"],
      nameRevealPublicIds: ["p2"],
      hostCheats: { infiniteGold: true },
      pool: { id: "pool-1", siblings: ["aaaa1111", "bbbb2222"] },
    });
    game.setListed(true);
    gm.listedLobbies.mockReturnValue([game]);

    emitBroadcast({ ffa: [], team: [], special: [], hosted: [] });

    const lobbyList = sendToMaster.mock.calls
      .map((c: any[]) => c[0])
      .find((m: any) => m.type === "lobbyList");
    expect(lobbyList.lobbies).toHaveLength(1);
    const reported = lobbyList.lobbies[0];
    expect(reported.publicGameType).toBe("hosted");
    expect(reported.creatorID).toBe(hashPersistentID(CREATOR));
    expect(reported.gameConfig.allowedPublicIds).toBeUndefined();
    expect(reported.gameConfig.nameReveals).toBeUndefined();
    expect(reported.gameConfig.nameRevealPublicIds).toBeUndefined();
    expect(reported.gameConfig.hostCheats).toBeUndefined();
    // A listed pool advertises its entry point, not the sibling ids.
    expect(reported.gameConfig.pool).toBeUndefined();
    expect(reported.autoStartAt).toBe(game.autoStartAt());
  });

  it("reports a listed lobby's scenario, so the browser can show it", () => {
    const game = makeGame("hosted-scenario");
    game.joinClient(
      harnessClient({
        clientID: "HOST0001",
        persistentID: CREATOR,
        scenarioEditor: true,
      }),
    );
    game.handleIntent(
      { type: "set_lobby_scenario", scenario: TWO_NATIONS },
      {
        clientID: "HOST0001",
        isLobbyCreator: true,
        isAdmin: false,
        isAdminBot: false,
      },
    );
    game.setListed(true);
    gm.listedLobbies.mockReturnValue([game]);

    emitBroadcast({ ffa: [], team: [], special: [], hosted: [] });

    const lobbyList = sendToMaster.mock.calls
      .map((c: any[]) => c[0])
      .find((m: any) => m.type === "lobbyList");
    expect(lobbyList.lobbies[0].scenario).toEqual({
      id: TWO_NATIONS.id,
      version: TWO_NATIONS.version,
      hash: TWO_NATIONS.hash,
    });
  });

  it("excludes matchmaking games (Public but no publicGameType) from the report", () => {
    const ranked = new GameServer({
      id: "ranked-g1",
      log: mockLogger,
      createdAt: Date.now(),
      gameConfig: testGameConfig({
        gameType: GameType.Public,
        allowedPublicIds: ["p1", "p2"],
      }),
      startsAt: Date.now() + 7000,
      // matchmaking games are created without a publicGameType
    });
    const ffa = new GameServer({
      id: "ffa-g1",
      log: mockLogger,
      createdAt: Date.now(),
      gameConfig: { gameType: GameType.Public } as any,
      publicGameType: "ffa",
    });
    gm.publicLobbies.mockReturnValue([ranked, ffa]);

    emitBroadcast({ ffa: [], team: [], special: [], hosted: [] });

    const lobbyList = sendToMaster.mock.calls
      .map((c: any[]) => c[0])
      .find((m: any) => m.type === "lobbyList");
    expect(lobbyList.lobbies.map((l: any) => l.gameID)).toEqual(["ffa-g1"]);
  });

  it("does not count spectators in reported lobby numClients", () => {
    const game = makeGame("hosted-spec", CREATOR);
    game.setListed(true);
    game.joinClient(
      harnessClient({ clientID: "p1" as any, persistentID: "p1" }),
    );
    game.joinClient(
      harnessClient({
        clientID: "s1" as any,
        persistentID: "s1",
        spectator: true,
      }),
    );
    gm.listedLobbies.mockReturnValue([game]);
    emitBroadcast({ ffa: [], team: [], special: [], hosted: [] });
    const list = sendToMaster.mock.calls.find(
      (c: any) => c[0].type === "lobbyList",
    )![0];
    expect(
      list.lobbies.find((l: any) => l.gameID === "hosted-spec").numClients,
    ).toBe(1);
  });

  it("reports the game manager's live game count to the master", () => {
    gm.activeGames.mockReturnValue(7);
    // Drop the stub so the real sendToMaster runs: assert on the message that
    // actually leaves the worker. Anything that is not ours is forwarded
    // untouched, since vitest's fork pool talks to its parent on this channel.
    delete (service as any).sendToMaster;
    const realSend = process.send;
    const sent: any[] = [];
    process.send = ((msg: any, ...rest: any[]) => {
      if (msg?.type === "lobbyList" || msg?.type === "workerReady") {
        sent.push(msg);
        return true;
      }
      return (realSend as any)?.apply(process, [msg, ...rest]) ?? true;
    }) as any;
    try {
      emitBroadcast({ ffa: [], team: [], special: [], hosted: [] });
    } finally {
      process.send = realSend;
    }

    const lobbyList = sent.find((m) => m.type === "lobbyList");
    expect(lobbyList).toBeDefined();
    expect(lobbyList.liveGames).toBe(7);
  });

  it("strips creatorID from broadcasts and primed snapshots sent to clients", () => {
    const ws = connectClient();
    emitBroadcast({
      ffa: [],
      team: [],
      special: [],
      hosted: [hostedLobby("g1", "secret-hash")],
    });

    const full = sentPayloads(ws).find((p) => p.type === "full");
    expect(full.games.hosted[0].gameID).toBe("g1");
    expect(full.games.hosted[0].creatorID).toBeUndefined();

    // A client connecting after the broadcast gets the primed snapshot,
    // which must be sanitized too.
    const lateWs = connectClient();
    const primed = sentPayloads(lateWs)[0];
    expect(primed.type).toBe("full");
    expect(primed.games.hosted[0].creatorID).toBeUndefined();
  });

  it("carries a hosted lobby's auto-start deadline to clients", () => {
    const ws = connectClient();
    emitBroadcast({
      ffa: [],
      team: [],
      special: [],
      hosted: [hostedLobby("g1", "hash", { autoStartAt: 123_456 })],
    });

    const full = sentPayloads(ws).find((p) => p.type === "full");
    expect(full.games.hosted[0].autoStartAt).toBe(123_456);
  });

  it("re-sends a full when a hosted lobby's config changes without a gameID change", () => {
    const ws = connectClient();
    // A schema-valid config: an invalid one would be rejected by the IPC
    // message parse and the broadcast silently dropped.
    const games = (gameMap: GameMapType) => ({
      ffa: [],
      team: [],
      special: [],
      hosted: [
        hostedLobby("g1", "hash", {
          gameConfig: {
            gameMap,
            difficulty: Difficulty.Easy,
            donateGold: false,
            donateTroops: false,
            gameType: GameType.Private,
            gameMode: GameMode.FFA,
            gameMapSize: GameMapSize.Normal,
            nations: "default",
            bots: 0,
            infiniteGold: false,
            infiniteTroops: false,
            instantBuild: false,
            randomSpawn: false,
          } as any,
        }),
      ],
    });

    emitBroadcast(games(GameMapType.World), 1000);
    emitBroadcast(games(GameMapType.World), 2000); // unchanged -> counts delta
    emitBroadcast(games(GameMapType.Europe), 3000); // host changed map -> fresh full

    const types = sentPayloads(ws).map((p) => p.type);
    expect(types).toEqual(["full", "counts", "full"]);
  });

  describe("creatorHasListedLobby", () => {
    it("finds other lobbies by the same creator in the master broadcast", () => {
      emitBroadcast({
        ffa: [],
        team: [],
        special: [],
        hosted: [hostedLobby("g1", "hash-a")],
      });

      expect(service.creatorHasListedLobby("hash-a", "other-game")).toBe(true);
      // The lobby being toggled itself does not count.
      expect(service.creatorHasListedLobby("hash-a", "g1")).toBe(false);
      expect(service.creatorHasListedLobby("hash-b", "other-game")).toBe(false);
    });

    it("also checks this worker's own lobbies, ahead of the broadcast", () => {
      const game = makeGame("local-g1", CREATOR);
      game.setListed(true);
      gm.listedLobbies.mockReturnValue([game]);

      const hash = hashPersistentID(CREATOR);
      expect(service.creatorHasListedLobby(hash, "other-game")).toBe(true);
      expect(service.creatorHasListedLobby(hash, "local-g1")).toBe(false);
    });

    it("ignores stale broadcast entries for own games no longer listed", () => {
      // The lobby was just delisted on this worker, but the master broadcast
      // still contains it for a round-trip or two. Local state wins so the
      // creator can immediately list a new lobby.
      const game = makeGame("stale-g1", CREATOR);
      game.setListed(false);
      gm.game.mockImplementation((id: string) =>
        id === "stale-g1" ? game : null,
      );
      const hash = hashPersistentID(CREATOR);
      emitBroadcast({
        ffa: [],
        team: [],
        special: [],
        hosted: [hostedLobby("stale-g1", hash)],
      });

      expect(service.creatorHasListedLobby(hash, "other-game")).toBe(false);

      game.setListed(true);
      expect(service.creatorHasListedLobby(hash, "other-game")).toBe(true);
    });
  });

  it("counts broadcast lobbies plus local listed ones not yet reported", () => {
    const local = makeGame("local-g1", CREATOR);
    local.setListed(true);
    gm.listedLobbies.mockReturnValue([local]);

    emitBroadcast({
      ffa: [],
      team: [],
      special: [],
      hosted: [hostedLobby("g1", "hash-a"), hostedLobby("g2", "hash-b")],
    });
    expect(service.hostedLobbyCount()).toBe(3);

    // Once the local lobby reaches the broadcast it only counts once.
    emitBroadcast({
      ffa: [],
      team: [],
      special: [],
      hosted: [hostedLobby("g1", "hash-a"), hostedLobby("local-g1", "hash-c")],
    });
    expect(service.hostedLobbyCount()).toBe(2);
  });

  it("clears the listed flag when the master delists a duplicate", () => {
    const game = makeGame("dup-g1", CREATOR);
    game.setListed(true);
    gm.game.mockImplementation((id: string) => (id === "dup-g1" ? game : null));

    emitBroadcast({ ffa: [], team: [], special: [], hosted: [] }, 1000, [
      "dup-g1",
      "not-mine",
    ]);

    expect(game.isListed()).toBe(false);
  });
});

describe("featured lobbies", () => {
  beforeEach(() => {
    // The deadline assertions compare absolute timestamps, so time must not
    // advance mid-test (the same reason the listing suite fakes timers).
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("is not featured by default and carries no label", () => {
    const game = makeGame();
    expect(game.isFeatured()).toBe(false);
    expect(game.lobbyLabel()).toBeUndefined();
  });

  it("extends the auto-start deadline to the featured window", () => {
    const game = makeGame();
    game.setListed(true);
    expect(game.autoStartAt()).toBe(Date.now() + HOSTED_LOBBY_AUTO_START_MS);
    game.setFeatured({ label: "Europe — OFM Scrims" });
    expect(game.autoStartAt()).toBe(Date.now() + FEATURED_LOBBY_AUTO_START_MS);
  });

  it("has no deadline at all while unlisted", () => {
    const game = makeGame();
    game.setFeatured({ label: "Europe — OFM Scrims" });
    expect(game.autoStartAt()).toBeUndefined();
  });

  it("keeps emoji but strips control characters and bidi overrides", () => {
    // A bidi override renders following text right-to-left, which is how a
    // label gets to claim it is something it is not.
    expect(sanitizeLobbyLabel("🏆 OFM\u202E evil\u0000")).toBe("🏆 OFM evil");
  });

  it("strips U+061C but keeps the ZWJ that emoji sequences need", () => {
    // ARABIC LETTER MARK is zero-width and bidi-active, so it goes. U+200D is
    // what joins 👨‍👩‍👧 into one glyph, so it must stay.
    expect(sanitizeLobbyLabel("OFM\u061C Scrims")).toBe("OFM Scrims");
    expect(sanitizeLobbyLabel("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe(
      "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
    );
  });

  it("accepts a label of exactly LOBBY_LABEL_MAX emoji", () => {
    // 48 emoji is 96 UTF-16 code units: a z.string().max() cap would reject a
    // label the sanitiser considers perfectly legal.
    const label = "\u{1F3C6}".repeat(LOBBY_LABEL_MAX);
    expect(LobbyLabelSchema.safeParse(label).success).toBe(true);
    expect(Array.from(sanitizeLobbyLabel(label))).toHaveLength(LOBBY_LABEL_MAX);
    expect(
      LobbyLabelSchema.safeParse("\u{1F3C6}".repeat(LOBBY_LABEL_MAX + 1))
        .success,
    ).toBe(false);
  });

  it("collapses whitespace and caps length", () => {
    expect(sanitizeLobbyLabel("  a\n\n  b  ")).toBe("a b");
    expect(sanitizeLobbyLabel("x".repeat(200))).toHaveLength(LOBBY_LABEL_MAX);
  });

  it("turns a line break into a space instead of eating it", () => {
    // Newline and tab are C0 controls, but they are also word separators:
    // dropping them the way the other controls are dropped welds the words
    // together. Note the words here are NOT flanked by spaces — a stray space
    // either side would hide the bug behind the collapse step.
    expect(sanitizeLobbyLabel("Europe\nOFM Scrims")).toBe("Europe OFM Scrims");
    expect(sanitizeLobbyLabel("Europe\tOFM")).toBe("Europe OFM");
    expect(sanitizeLobbyLabel("Europe\r\n\r\nOFM")).toBe("Europe OFM");
  });

  it("stores a sanitised label, never the raw one", () => {
    const game = makeGame();
    game.setFeatured({ label: "  OFM\u0007  Scrims  ", accent: "gold" });
    expect(game.lobbyLabel()).toBe("OFM Scrims");
    expect(game.lobbyAccent()).toBe("gold");
  });

  it("drops a label that sanitises away to nothing", () => {
    const game = makeGame();
    game.setFeatured({ label: "\u0000\u202E   " });
    expect(game.lobbyLabel()).toBeUndefined();
    expect(game.isFeatured()).toBe(true);
  });

  it("cannot be featured through update_game_config", () => {
    const game = makeGame();
    const result = game.handleIntent(
      {
        type: "update_game_config",
        config: { featured: true, label: "Official Event" },
      } as any,
      {
        clientID: "c1",
        isLobbyCreator: true,
        isAdmin: false,
        isAdminBot: false,
      },
    );
    expect(result.status).toBe(200);
    expect(game.isFeatured()).toBe(false);
    expect(game.lobbyLabel()).toBeUndefined();
  });
});
