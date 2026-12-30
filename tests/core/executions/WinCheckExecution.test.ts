import {
  ColoredTeams,
  GameMode,
  PlayerInfo,
  PlayerType,
  RankedType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { WinCheckExecution } from "@openfront/engine/execution/WinCheckExecution";
import { Player } from "@openfront/engine/game/Game";
import { playerInfo, setup } from "../../util/Setup";

describe("WinCheckExecution", () => {
  let mg: any;
  let winCheck: WinCheckExecution;

  beforeEach(async () => {
    mg = await setup("big_plains", {
      infiniteGold: true,
      gameMode: GameMode.FFA,
      maxTimerValue: 5,
      instantBuild: true,
    });
    mg.setWinner = vi.fn();
    winCheck = new WinCheckExecution();
    winCheck.init(mg, 0);
  });

  it("should call checkWinnerFFA in FFA mode", () => {
    const spy = vi.spyOn(winCheck as any, "checkWinnerFFA");
    winCheck.tick(10);
    expect(spy).toHaveBeenCalled();
  });

  it("should call checkWinnerTeam in non-FFA mode", () => {
    mg.config = vi.fn(() => ({
      gameConfig: vi.fn(() => ({
        maxTimerValue: 5,
        gameMode: GameMode.Team,
      })),
      percentageTilesOwnedToWin: vi.fn(() => 50),
      percentageTilesOwnedToWinTenths: vi.fn(() => 500),
    }));
    winCheck.init(mg, 0);
    const spy = vi.spyOn(winCheck as any, "checkWinnerTeam");
    winCheck.tick(10);
    expect(spy).toHaveBeenCalled();
  });

  it("should set winner in FFA if percentage is reached", () => {
    const player = {
      numTilesOwned: vi.fn(() => 81),
      name: vi.fn(() => "P1"),
    };
    mg.players = vi.fn(() => [player]);
    mg.numLandTiles = vi.fn(() => 100);
    mg.numTilesWithFallout = vi.fn(() => 0);
    winCheck.checkWinnerFFA();
    expect(mg.setWinner).toHaveBeenCalledWith(player, expect.anything());
  });

  it("should set winner in FFA if timer is 0", () => {
    const player = {
      numTilesOwned: vi.fn(() => 10),
      name: vi.fn(() => "P1"),
    };
    mg.players = vi.fn(() => [player]);
    mg.numLandTiles = vi.fn(() => 100);
    mg.numTilesWithFallout = vi.fn(() => 0);
    mg.stats = vi.fn(() => ({ stats: () => ({ mocked: true }) }));
    mg.endSpawnPhase();
    const threshold = (mg.config().gameConfig().maxTimerValue ?? 0) * 600;
    while (mg.ticks() < threshold) {
      mg.executeNextTick();
    }
    winCheck.checkWinnerFFA();
    expect(mg.setWinner).toHaveBeenCalledWith(player, expect.any(Object));
  });

  it("should not set winner if no players", () => {
    mg.players = vi.fn(() => []);
    winCheck.checkWinnerFFA();
    expect(mg.setWinner).not.toHaveBeenCalled();
  });

  it("should return false for activeDuringSpawnPhase", () => {
    expect(winCheck.activeDuringSpawnPhase()).toBe(false);
  });
});

describe("WinCheckExecution - Nation Winners", () => {
  test("should set Nation as winner when reaching 80% territory", async () => {
    // Setup game
    const game = await setup("big_plains", {
      infiniteGold: true,
      gameMode: GameMode.FFA,
      instantBuild: true,
    });

    // Create Nation player
    const nationInfo = new PlayerInfo(
      "TestNation",
      PlayerType.Nation,
      null,
      "nation_id",
    );
    game.addPlayer(nationInfo);
    const nation = game.player("nation_id");

    // Skip spawn phase

    // Assign 81% of land to Nation
    const totalLand = game.numLandTiles();
    const targetTiles = Math.ceil(totalLand * 0.81);
    let assigned = 0;

    game.map().forEachTile((tile) => {
      if (assigned >= targetTiles) return;
      if (!game.map().isLand(tile)) return;
      nation.conquer(tile);
      assigned++;
    });

    // Verify territory ownership
    expect(nation.numTilesOwned()).toBeGreaterThanOrEqual(targetTiles);

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify Nation declared winner
    expect(setWinnerSpy).toHaveBeenCalledWith(nation, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });

  test("should set Nation as winner when timer expires with most territory", async () => {
    // Setup game with timer
    const game = await setup("big_plains", {
      infiniteGold: true,
      gameMode: GameMode.FFA,
      instantBuild: true,
      maxTimerValue: 5,
    });

    // Create human player
    const humanInfo = new PlayerInfo(
      "HumanPlayer",
      PlayerType.Human,
      null,
      "human_id",
    );
    game.addPlayer(humanInfo);
    const human = game.player("human_id");

    // Create Nation player
    const nationInfo = new PlayerInfo(
      "TestNation",
      PlayerType.Nation,
      null,
      "nation_id",
    );
    game.addPlayer(nationInfo);
    const nation = game.player("nation_id");

    game.endSpawnPhase();

    // Give Nation 60% territory (below 80% threshold)
    // Give human 30% territory
    const totalLand = game.numLandTiles();
    const nationTiles = Math.ceil(totalLand * 0.6);
    const humanTiles = Math.ceil(totalLand * 0.3);
    let nationAssigned = 0;
    let humanAssigned = 0;

    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;

      if (nationAssigned < nationTiles) {
        nation.conquer(tile);
        nationAssigned++;
      } else if (humanAssigned < humanTiles) {
        human.conquer(tile);
        humanAssigned++;
      }
    });

    // Verify territory distribution
    expect(nation.numTilesOwned()).toBeGreaterThan(human.numTilesOwned());

    // Fast-forward game ticks past timer expiration
    const threshold = (game.config().gameConfig().maxTimerValue ?? 0) * 600;
    while (game.ticks() < threshold) {
      game.executeNextTick();
    }

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, game.ticks());
    winCheck.checkWinnerFFA();

    // Verify Nation declared winner (has most territory when timer expires)
    expect(setWinnerSpy).toHaveBeenCalledWith(nation, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });

  test("should set correct Nation as winner among multiple Nations", async () => {
    // Setup game
    const game = await setup("big_plains", {
      infiniteGold: true,
      gameMode: GameMode.FFA,
      instantBuild: true,
    });

    // Create 3 Nation players
    const nation1Info = new PlayerInfo(
      "Nation1",
      PlayerType.Nation,
      null,
      "nation1_id",
    );
    game.addPlayer(nation1Info);
    const nation1 = game.player("nation1_id");

    const nation2Info = new PlayerInfo(
      "Nation2",
      PlayerType.Nation,
      null,
      "nation2_id",
    );
    game.addPlayer(nation2Info);
    const nation2 = game.player("nation2_id");

    const nation3Info = new PlayerInfo(
      "Nation3",
      PlayerType.Nation,
      null,
      "nation3_id",
    );
    game.addPlayer(nation3Info);
    const nation3 = game.player("nation3_id");

    // Skip spawn phase

    // Assign territories: Nation1 (85%), Nation2 (10%), Nation3 (5%)
    const totalLand = game.numLandTiles();
    const nation1Tiles = Math.ceil(totalLand * 0.85);
    const nation2Tiles = Math.ceil(totalLand * 0.1);
    let nation1Assigned = 0;
    let nation2Assigned = 0;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    let nation3Assigned = 0;

    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;

      if (nation1Assigned < nation1Tiles) {
        nation1.conquer(tile);
        nation1Assigned++;
      } else if (nation2Assigned < nation2Tiles) {
        nation2.conquer(tile);
        nation2Assigned++;
      } else {
        nation3.conquer(tile);
        nation3Assigned++;
      }
    });

    // Verify territory distribution
    expect(nation1.numTilesOwned()).toBeGreaterThan(nation2.numTilesOwned());
    expect(nation2.numTilesOwned()).toBeGreaterThan(nation3.numTilesOwned());

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify Nation1 (highest territory) declared winner
    expect(setWinnerSpy).toHaveBeenCalledWith(nation1, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });

  test("should not set winner for bot team in Team mode", async () => {
    // Setup Team mode game
    const game = await setup("big_plains", {
      infiniteGold: true,
      gameMode: GameMode.Team,
      instantBuild: true,
      playerTeams: 2,
    });

    // Create 2 bot players (auto-assigned to Bot team)
    const bot1Info = new PlayerInfo("Bot1", PlayerType.Bot, null, "bot1_id");
    game.addPlayer(bot1Info);
    const bot1 = game.player("bot1_id");

    const bot2Info = new PlayerInfo("Bot2", PlayerType.Bot, null, "bot2_id");
    game.addPlayer(bot2Info);
    const bot2 = game.player("bot2_id");

    // Verify bots are on Bot team
    expect(bot1.team()).toBe(ColoredTeams.Bot);
    expect(bot2.team()).toBe(ColoredTeams.Bot);

    // Skip spawn phase

    // Assign 96% of land to bot team (above the 80% win threshold)
    const totalLand = game.numLandTiles();
    const botTeamTiles = Math.ceil(totalLand * 0.96);
    let bot1Assigned = 0;
    let bot2Assigned = 0;

    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      const totalAssigned = bot1Assigned + bot2Assigned;
      if (totalAssigned >= botTeamTiles) return;

      // Alternate between bots
      if (bot1Assigned <= bot2Assigned) {
        bot1.conquer(tile);
        bot1Assigned++;
      } else {
        bot2.conquer(tile);
        bot2Assigned++;
      }
    });

    // Verify territory ownership (bot team is above the 80% win threshold)
    const botTeamTotal = bot1.numTilesOwned() + bot2.numTilesOwned();
    expect(botTeamTotal / totalLand).toBeGreaterThan(0.8);

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerTeam();

    // Verify no winner declared (bot teams excluded)
    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });
});

describe("WinCheckExecution - 1v1 Ranked Mode", () => {
  test("should set winner when only one human remains connected", async () => {
    // Setup game with 1v1 ranked mode and two human players
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        rankedType: RankedType.OneVOne,
      },
      [
        playerInfo("Player1", PlayerType.Human),
        playerInfo("Player2", PlayerType.Human),
      ],
    );

    const human1 = game.player("Player1");
    const human2 = game.player("Player2");

    // Skip spawn phase

    // Assign some territory to both players
    let human1Count = 0;
    let human2Count = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      if (human1Count < 10) {
        human1.conquer(tile);
        human1Count++;
      } else if (human2Count < 10) {
        human2.conquer(tile);
        human2Count++;
      }
    });

    // Mark player 2 as disconnected
    human2.markDisconnected(true);

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify the remaining connected human is declared winner
    expect(setWinnerSpy).toHaveBeenCalledWith(human1, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });

  test("a casual (matchmade, unrated) 1v1 ends when the opponent leaves", async () => {
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        matchmade: true,
      },
      [
        playerInfo("Player1", PlayerType.Human),
        playerInfo("Player2", PlayerType.Human),
      ],
    );
    const human1 = game.player("Player1");
    const human2 = game.player("Player2");
    let n = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile) || n >= 20) return;
      (n < 10 ? human1 : human2).conquer(tile);
      n++;
    });
    human2.markDisconnected(true);
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    expect(setWinnerSpy).toHaveBeenCalledWith(human1, expect.anything());
  });

  test("should not set winner when multiple humans are still connected", async () => {
    // Setup game with 1v1 ranked mode and two human players
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        rankedType: RankedType.OneVOne,
      },
      [
        playerInfo("Player1", PlayerType.Human),
        playerInfo("Player2", PlayerType.Human),
      ],
    );

    const human1 = game.player("Player1");
    const human2 = game.player("Player2");

    // Skip spawn phase

    // Assign territory to both players
    let human1Count = 0;
    let human2Count = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      if (human1Count < 10) {
        human1.conquer(tile);
        human1Count++;
      } else if (human2Count < 10) {
        human2.conquer(tile);
        human2Count++;
      }
    });

    // Both players remain connected
    expect(human1.isDisconnected()).toBe(false);
    expect(human2.isDisconnected()).toBe(false);

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify no winner declared yet (both players still connected)
    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("should not set winner when no humans remain connected", async () => {
    // Setup game with 1v1 ranked mode and two human players
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        rankedType: RankedType.OneVOne,
      },
      [
        playerInfo("Player1", PlayerType.Human),
        playerInfo("Player2", PlayerType.Human),
      ],
    );

    const human1 = game.player("Player1");
    const human2 = game.player("Player2");

    // Skip spawn phase

    // Both players disconnect
    human1.markDisconnected(true);
    human2.markDisconnected(true);

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify no winner declared (no connected humans)
    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("should ignore bots and nations in 1v1 ranked mode", async () => {
    // Setup game with 1v1 ranked mode, one human, one bot, and one nation
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        rankedType: RankedType.OneVOne,
      },
      [
        playerInfo("HumanPlayer", PlayerType.Human),
        playerInfo("BotPlayer", PlayerType.Bot),
        playerInfo("NationPlayer", PlayerType.Nation),
      ],
    );

    const human = game.player("HumanPlayer");
    const bot = game.player("BotPlayer");
    const nation = game.player("NationPlayer");

    // Skip spawn phase

    // Assign territory to all players
    let humanCount = 0;
    let botCount = 0;
    let nationCount = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      if (humanCount < 10) {
        human.conquer(tile);
        humanCount++;
      } else if (botCount < 10) {
        bot.conquer(tile);
        botCount++;
      } else if (nationCount < 10) {
        nation.conquer(tile);
        nationCount++;
      }
    });

    // Mock setWinner to capture calls
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;

    // Initialize and run win check
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();

    // Verify human is declared winner (only one human player)
    expect(setWinnerSpy).toHaveBeenCalledWith(human, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });
});

describe("WinCheckExecution - FFA Ranked Mode", () => {
  // Four humans holding 10 tiles each; `extra` players are added after them
  // and take `extraTiles` each.
  async function rankedFfaGame(
    extra: PlayerInfo[] = [],
    extraTiles = 0,
    maxTimerValue?: number,
  ) {
    const names = ["Player1", "Player2", "Player3", "Player4"];
    const game = await setup(
      "big_plains",
      {
        infiniteGold: true,
        gameMode: GameMode.FFA,
        instantBuild: true,
        rankedType: RankedType.FreeForAll,
        maxTimerValue,
      },
      [...names.map((name) => playerInfo(name, PlayerType.Human)), ...extra],
    );
    const players = [...names, ...extra.map((p) => p.name)].map((name) =>
      game.player(name),
    );
    const quota = players.map((_, i) => (i < names.length ? 10 : extraTiles));
    const counts = players.map(() => 0);
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      const i = counts.findIndex((c, j) => c < quota[j]);
      if (i === -1) return;
      players[i].conquer(tile);
      counts[i]++;
    });
    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    return { game, players, setWinnerSpy, winCheck };
  }

  test("sets the winner when only one human remains connected", async () => {
    const { players, setWinnerSpy, winCheck } = await rankedFfaGame();
    players.slice(1).forEach((p) => p.markDisconnected(true));

    winCheck.checkWinnerFFA();

    expect(setWinnerSpy).toHaveBeenCalledWith(players[0], expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });

  test("keeps going while two humans are still connected", async () => {
    const { players, setWinnerSpy, winCheck } = await rankedFfaGame();
    players.slice(2).forEach((p) => p.markDisconnected(true));

    winCheck.checkWinnerFFA();

    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("gives the timer win to the largest human, not a larger bot", async () => {
    const { game, players, setWinnerSpy, winCheck } = await rankedFfaGame(
      [playerInfo("BotPlayer", PlayerType.Bot)],
      50,
      1,
    );
    vi.spyOn(game, "elapsedGameSeconds").mockReturnValue(60);

    winCheck.checkWinnerFFA();

    const bot = players[4];
    expect(bot.numTilesOwned()).toBeGreaterThan(players[0].numTilesOwned());
    expect(setWinnerSpy).toHaveBeenCalledTimes(1);
    expect(setWinnerSpy.mock.calls[0][0]).not.toBe(bot);
    expect(setWinnerSpy.mock.calls[0][0].type()).toBe(PlayerType.Human);
  });
});

describe("WinCheckExecution - Overtime", () => {
  test("win threshold decays after the start minute", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      overtime: { enabled: true, startMinutes: 1 },
    });
    const config = game.config();
    expect(config.percentageTilesOwnedToWin(0)).toBe(80);
    // Unchanged up to and including the start minute.
    expect(config.percentageTilesOwnedToWin(60)).toBe(80);
    // Whole percentage points only: 2%/min -> one 1% step every 30 seconds.
    expect(config.percentageTilesOwnedToWin(89)).toBe(80);
    expect(config.percentageTilesOwnedToWin(90)).toBe(79);
    expect(config.percentageTilesOwnedToWin(119)).toBe(79);
    expect(config.percentageTilesOwnedToWin(60 + 5 * 60)).toBe(70);
    // No floor: clamps at 0 so the leader always qualifies eventually.
    expect(config.percentageTilesOwnedToWin(60 + 41 * 60)).toBe(0);
  });

  test("a configured drop rate replaces the 2%/min default", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      overtime: { enabled: true, startMinutes: 1, dropPercentPerMinute: 4 },
    });
    const config = game.config();
    expect(config.percentageTilesOwnedToWin(60)).toBe(80);
    // 4%/min -> one 1% step every 15 seconds.
    expect(config.percentageTilesOwnedToWin(74)).toBe(80);
    expect(config.percentageTilesOwnedToWin(75)).toBe(79);
    expect(config.percentageTilesOwnedToWin(60 + 5 * 60)).toBe(60);
    expect(config.percentageTilesOwnedToWin(60 + 20 * 60)).toBe(0);
  });

  test("threshold never decays when the mode is off", async () => {
    const game = await setup("big_plains", { gameMode: GameMode.FFA });
    expect(game.config().percentageTilesOwnedToWin(10_000)).toBe(80);
  });

  test("team games use the same base and decay as FFA", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.Team,
      playerTeams: 2,
      overtime: { enabled: true, startMinutes: 1 },
    });
    expect(game.config().percentageTilesOwnedToWin(0)).toBe(80);
    expect(game.config().percentageTilesOwnedToWin(60 + 5 * 60)).toBe(70);
  });

  test("a null maxTimerValue is no timer, not a zero-minute one", async () => {
    // Host lobbies send null when the max-timer toggle is off.
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      maxTimerValue: null,
    });
    const nationInfo = new PlayerInfo(
      "TestNation",
      PlayerType.Nation,
      null,
      "nation_id",
    );
    game.addPlayer(nationInfo);
    const nation = game.player("nation_id");
    let assigned = 0;
    game.map().forEachTile((tile) => {
      if (assigned >= 10) return;
      if (!game.map().isLand(tile)) return;
      nation.conquer(tile);
      assigned++;
    });

    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();
    expect(game.getWinner()).toBeNull();
    expect(winCheck.isActive()).toBe(true);
  });

  test("leader wins once the shrinking bar drops below their share", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      overtime: { enabled: true, startMinutes: 1 },
    });

    // 79% of the land: under the 80% base, so no win until the bar shrinks.
    const nationInfo = new PlayerInfo(
      "TestNation",
      PlayerType.Nation,
      null,
      "nation_id",
    );
    game.addPlayer(nationInfo);
    const nation = game.player("nation_id");
    const totalLand = game.numLandTiles();
    const targetTiles = Math.floor(totalLand * 0.79);
    let assigned = 0;
    game.map().forEachTile((tile) => {
      if (assigned >= targetTiles) return;
      if (!game.map().isLand(tile)) return;
      nation.conquer(tile);
      assigned++;
    });

    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);

    winCheck.checkWinnerFFA();
    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);

    // Two game-minutes in, the bar is 78% — below the nation's 79%.
    while (game.elapsedGameSeconds() < 120) {
      game.executeNextTick();
    }
    winCheck.checkWinnerFFA();
    expect(setWinnerSpy).toHaveBeenCalledWith(nation, expect.anything());
    expect(winCheck.isActive()).toBe(false);
  });
});

describe("WinCheckExecution - 2v2 Ranked Team Elimination", () => {
  async function setup2v2(rankedType?: RankedType, matchmade?: boolean) {
    const game = await setup(
      "big_plains",
      {
        gameMode: GameMode.Team,
        playerTeams: 2,
        maxPlayers: 4,
        rankedType,
        matchmade,
      },
      [
        playerInfo("P1", PlayerType.Human),
        playerInfo("P2", PlayerType.Human),
        playerInfo("P3", PlayerType.Human),
        playerInfo("P4", PlayerType.Human),
      ],
    );

    // Group the humans by their assigned team.
    const byTeam = new Map<Team, Player[]>();
    for (const id of ["P1", "P2", "P3", "P4"]) {
      const player = game.player(id);
      const team = player.team()!;
      byTeam.set(team, [...(byTeam.get(team) ?? []), player]);
    }
    const [teamA, teamB] = Array.from(byTeam.values());
    expect(teamA).toHaveLength(2);
    expect(teamB).toHaveLength(2);

    // Give every player territory so they are all alive.
    const all = [...teamA, ...teamB];
    let assigned = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      if (assigned >= all.length * 10) return;
      all[Math.floor(assigned / 10)].conquer(tile);
      assigned++;
    });

    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    return { teamA, teamB, setWinnerSpy, winCheck };
  }

  function kill(player: Player) {
    player.tiles().forEach((t) => player.relinquish(t));
    expect(player.isAlive()).toBe(false);
  }

  test("should set winning team when the other team's players disconnect", async () => {
    const { teamA, teamB, setWinnerSpy, winCheck } = await setup2v2(
      RankedType.TwoVTwo,
    );

    teamA.forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).toHaveBeenCalledWith(
      teamB[0].team(),
      expect.anything(),
    );
    expect(winCheck.isActive()).toBe(false);
  });

  test("a casual (matchmade, unrated) 2v2 ends when the other team disconnects", async () => {
    const { teamA, teamB, setWinnerSpy, winCheck } = await setup2v2(
      undefined,
      true,
    );

    teamA.forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).toHaveBeenCalledWith(
      teamB[0].team(),
      expect.anything(),
    );
  });

  test("should set winning team when the other team is dead or disconnected", async () => {
    const { teamA, teamB, setWinnerSpy, winCheck } = await setup2v2(
      RankedType.TwoVTwo,
    );

    kill(teamA[0]);
    teamA[1].markDisconnected(true);
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).toHaveBeenCalledWith(
      teamB[0].team(),
      expect.anything(),
    );
    expect(winCheck.isActive()).toBe(false);
  });

  test("should not set winner while both teams have an active player", async () => {
    const { teamA, setWinnerSpy, winCheck } = await setup2v2(
      RankedType.TwoVTwo,
    );

    // One team is down a player but not fully out.
    kill(teamA[0]);
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("should not set winner when no team has an active player", async () => {
    const { teamA, teamB, setWinnerSpy, winCheck } = await setup2v2(
      RankedType.TwoVTwo,
    );

    [...teamA, ...teamB].forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("should not eliminate teams in unranked team games", async () => {
    const { teamA, setWinnerSpy, winCheck } = await setup2v2();

    teamA.forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });
});

describe("WinCheckExecution - Clan Wars Team Elimination", () => {
  // Three teams of two: a clan wars match can have more than two sides, and
  // it is not over until one is left.
  async function setupClanWars() {
    const ids = ["P1", "P2", "P3", "P4", "P5", "P6"];
    const game = await setup(
      "big_plains",
      {
        gameMode: GameMode.Team,
        playerTeams: 3,
        maxPlayers: 6,
        rankedType: RankedType.ClanWars,
      },
      ids.map((id) => playerInfo(id, PlayerType.Human)),
    );

    const byTeam = new Map<Team, Player[]>();
    for (const id of ids) {
      const player = game.player(id);
      const team = player.team()!;
      byTeam.set(team, [...(byTeam.get(team) ?? []), player]);
    }
    const teams = Array.from(byTeam.values());
    expect(teams.map((t) => t.length)).toEqual([2, 2, 2]);

    const all = teams.flat();
    let assigned = 0;
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      if (assigned >= all.length * 10) return;
      all[Math.floor(assigned / 10)].conquer(tile);
      assigned++;
    });

    const setWinnerSpy = vi.fn();
    game.setWinner = setWinnerSpy;
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    return { teams, setWinnerSpy, winCheck };
  }

  test("keeps going while two teams have an active player", async () => {
    const { teams, setWinnerSpy, winCheck } = await setupClanWars();

    teams[0].forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).not.toHaveBeenCalled();
    expect(winCheck.isActive()).toBe(true);
  });

  test("sets the last team with an active player as the winner", async () => {
    const { teams, setWinnerSpy, winCheck } = await setupClanWars();

    teams[0].forEach((p) => p.markDisconnected(true));
    teams[2].forEach((p) => p.markDisconnected(true));
    winCheck.checkWinnerTeam();

    expect(setWinnerSpy).toHaveBeenCalledWith(
      teams[1][0].team(),
      expect.anything(),
    );
    expect(winCheck.isActive()).toBe(false);
  });
});

describe("WinCheckExecution - Custom win threshold", () => {
  // 1000 land tiles keeps the math readable: 1 tile = 0.1%.
  async function checkWithTiles(
    tiles: number,
    winThresholdTenths: number | null | undefined,
  ) {
    const game: any = await setup("big_plains", {
      gameMode: GameMode.FFA,
      winThresholdTenths,
    });
    const player = {
      numTilesOwned: vi.fn(() => tiles),
      name: vi.fn(() => "P1"),
      type: vi.fn(() => PlayerType.Human),
    };
    game.players = vi.fn(() => [player]);
    game.numLandTiles = vi.fn(() => 1000);
    game.numTilesWithFallout = vi.fn(() => 0);
    game.stats = vi.fn(() => ({ stats: () => ({}) }));
    game.setWinner = vi.fn();
    const winCheck = new WinCheckExecution();
    winCheck.init(game, 0);
    winCheck.checkWinnerFFA();
    return { game, player, won: game.setWinner.mock.calls.length > 0 };
  }

  test("defaults to 80% when no threshold is set", async () => {
    const game = await setup("big_plains", { gameMode: GameMode.FFA });
    expect(game.config().percentageTilesOwnedToWinTenths(0)).toBe(800);
    expect(game.config().percentageTilesOwnedToWin(0)).toBe(80);
  });

  test("null (host toggle off) falls back to the 80% default", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      winThresholdTenths: null,
    });
    expect(game.config().percentageTilesOwnedToWinTenths(0)).toBe(800);
  });

  test("a custom threshold keeps its decimal", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      winThresholdTenths: 755,
    });
    expect(game.config().percentageTilesOwnedToWinTenths(0)).toBe(755);
    expect(game.config().percentageTilesOwnedToWin(0)).toBe(75.5);
  });

  test("holding exactly the threshold does not win (strict >)", async () => {
    expect((await checkWithTiles(505, 505)).won).toBe(false);
  });

  test("one tile over a decimal threshold wins", async () => {
    expect((await checkWithTiles(506, 505)).won).toBe(true);
  });

  test("a low threshold lets a small share win", async () => {
    expect((await checkWithTiles(101, 100)).won).toBe(true);
    expect((await checkWithTiles(100, 100)).won).toBe(false);
  });

  test("the 99.9% maximum can still be won", async () => {
    expect((await checkWithTiles(1000, 999)).won).toBe(true);
    expect((await checkWithTiles(999, 999)).won).toBe(false);
  });

  test("overtime decays from the custom base in whole points", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      winThresholdTenths: 755,
      overtime: { enabled: true, startMinutes: 1 },
    });
    const config = game.config();
    expect(config.percentageTilesOwnedToWinTenths(60)).toBe(755);
    // 2%/min -> one whole point (10 tenths) every 30 seconds.
    expect(config.percentageTilesOwnedToWinTenths(90)).toBe(745);
    expect(config.percentageTilesOwnedToWinTenths(60 + 5 * 60)).toBe(655);
    expect(config.percentageTilesOwnedToWinTenths(60 + 60 * 60)).toBe(0);
  });
});
