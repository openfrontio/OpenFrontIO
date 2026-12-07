import {
  GameMode,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import { PortExecution } from "@openfront/engine/execution/PortExecution";
import { TrainStationExecution } from "@openfront/engine/execution/TrainStationExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { createGame } from "@openfront/engine/game/GameImpl";
import {
  MIN_ACTIVE_BORDER_NEIGHBOR_TILES,
  MIN_ACTIVE_BORDER_TILES,
} from "@openfront/engine/game/PlayerImpl";
import { setup } from "./util/Setup";
import { TestConfig } from "./util/TestConfig";

function conquerRect(
  game: Game,
  player: Player,
  x0: number,
  y0: number,
  w: number,
  h: number,
): void {
  for (let x = x0; x < x0 + w; x++) {
    for (let y = y0; y < y0 + h; y++) {
      player.conquer(game.ref(x, y));
    }
  }
}

function makeRiverGame(players: PlayerInfo[]): Game {
  const w = 40;
  const h = 40;
  const terrain = new Uint8Array(w * h);
  let numLand = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // 3-tile-wide vertical river at x = 15, 16, 17 (within 5-step shore scan).
      if (x >= 15 && x <= 17) continue;
      const isShore = x === 14 || x === 18;
      terrain[y * w + x] = isShore ? 0b11000000 : 0b10000000;
      numLand++;
    }
  }
  const map = new GameMapImpl(w, h, terrain, numLand);
  const mini = new GameMapImpl(10, 10, new Uint8Array(100), 0);
  const cfg = new TestConfig(
    { instantBuild: true, gameMode: GameMode.FFA } as GameConfig,
    false,
  );
  return createGame(players, [], map, mini, cfg);
}

describe("Border trade scaling (#5511)", () => {
  test("ignores 1px/small boat enclaves, tiny neighbors (<50 tiles), and Bots", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
      new PlayerInfo("enclave", PlayerType.Human, null, "enclave"),
      new PlayerInfo("tiny", PlayerType.Human, null, "tiny"),
      new PlayerInfo("bot", PlayerType.Bot, null, "bot"),
    ]);
    const p1 = game.player("p1");
    const enclave = game.player("enclave");
    const tiny = game.player("tiny");
    const bot = game.player("bot");

    // p1 owns a 25x10 block (250 tiles).
    conquerRect(game, p1, 10, 10, 25, 10);
    // enclave owns 60 tiles total, but only touches p1 along 10 border tiles (< 20).
    conquerRect(game, enclave, 10, 4, 10, 6);
    // tiny touches p1 along 25 border tiles (>= 20), but only owns 25 tiles (< 50).
    conquerRect(game, tiny, 10, 20, 25, 1);
    // bot owns 100 tiles and touches p1 along 25 border tiles, but is a Bot.
    conquerRect(game, bot, 35, 10, 4, 25);

    expect(p1.activeBorderCount()).toBe(0);
    expect(game.aliveMajorPlayerCount()).toBe(2); // p1 + enclave only
  });

  test("counts legitimate Human/Nation/teammate borders and invalidates cache on conquer", async () => {
    const game = await setup(
      "plains",
      { instantBuild: true, gameMode: GameMode.Team, playerTeams: 2 },
      [
        new PlayerInfo("p1", PlayerType.Human, null, "p1"),
        new PlayerInfo("p2", PlayerType.Human, null, "p2"),
        new PlayerInfo("n1", PlayerType.Nation, null, "n1"),
      ],
    );
    const p1 = game.player("p1");
    const p2 = game.player("p2");
    const n1 = game.player("n1");

    conquerRect(game, p1, 10, 10, 25, 10);
    // p2 touches p1 on 19 tiles initially (< MIN_ACTIVE_BORDER_TILES = 20).
    conquerRect(game, p2, 10, 20, MIN_ACTIVE_BORDER_TILES - 1, 3);
    expect(p2.numTilesOwned()).toBeGreaterThanOrEqual(
      MIN_ACTIVE_BORDER_NEIGHBOR_TILES,
    );
    expect(p1.activeBorderCount()).toBe(0);

    // Conquering the 20th border tile immediately invalidates the cache.
    p2.conquer(game.ref(10 + MIN_ACTIVE_BORDER_TILES - 1, 20));
    expect(p1.activeBorderCount()).toBe(1);

    // Nation touching p1 along 25 tiles with 50 tiles also counts.
    conquerRect(game, n1, 10, 8, 25, 2);
    expect(p1.activeBorderCount()).toBe(2);
    expect(game.aliveMajorPlayerCount()).toBe(3);
  });

  test("counts narrow-river neighbors once river frontage meets threshold", () => {
    const game = makeRiverGame([
      new PlayerInfo("west", PlayerType.Human, null, "west"),
      new PlayerInfo("east", PlayerType.Human, null, "east"),
    ]);
    const west = game.player("west");
    const east = game.player("east");

    // 25-tile shore on each side of the 3-tile river => >= 2 sampled hits (>= 20 weight).
    conquerRect(game, west, 10, 5, 5, 25);
    conquerRect(game, east, 18, 5, 5, 25);

    expect(west.activeBorderCount()).toBe(1);
    expect(east.activeBorderCount()).toBe(1);
  });

  test("PortExecution passes borderSpawnMultiplier to tradeShipSpawnRate", () => {
    const game = makeRiverGame([
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
      new PlayerInfo("p2", PlayerType.Human, null, "p2"),
    ]);
    const p1 = game.player("p1");
    const p2 = game.player("p2");

    // Both major (>= 50 tiles), far apart vertically => activeBorderCount = 0, aliveMajor = 2.
    conquerRect(game, p1, 0, 0, 10, 6);
    conquerRect(game, p2, 0, 25, 10, 6);

    const port = p1.buildUnit(UnitType.Port, game.ref(9, 2), {});
    const exec = new PortExecution(port);
    exec.init(game, 0);

    const seen: number[] = [];
    const orig = game.config().tradeShipSpawnRate.bind(game.config());
    game.config().tradeShipSpawnRate = (rej, ships, levels, mult = 1) => {
      seen.push(mult);
      return orig(rej, ships, levels, mult);
    };

    // At 1 port level (<= 2 protected), multiplier must be 1.
    exec.shouldSpawnTradeShip();
    expect(seen[seen.length - 1]).toBe(1);

    // At 4 port levels with 0 borders (required = 1), multiplier = (2 + 2 * 0.5) / 4 = 0.75.
    port.increaseLevel();
    port.increaseLevel();
    port.increaseLevel();
    exec.shouldSpawnTradeShip();
    expect(seen[seen.length - 1]).toBeCloseTo(0.75, 6);
  });

  test("TrainStationExecution passes combined port+factory borderSpawnMultiplier", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
      new PlayerInfo("p2", PlayerType.Human, null, "p2"),
    ]);
    const p1 = game.player("p1");
    const p2 = game.player("p2");

    // Non-touching major players => 0 borders, required = 1.
    conquerRect(game, p1, 5, 5, 30, 6);
    conquerRect(game, p2, 50, 50, 10, 6);

    const factory = p1.buildUnit(UnitType.Factory, game.ref(8, 8), {});
    const city = p1.buildUnit(UnitType.City, game.ref(28, 8), {});
    // Increase factory to level 4 => economyLevels = 4, borderMult = 0.75.
    factory.increaseLevel();
    factory.increaseLevel();
    factory.increaseLevel();

    game.addExecution(new TrainStationExecution(city));
    game.addExecution(new TrainStationExecution(factory, true));

    const seen: number[] = [];
    const orig = game.config().trainSpawnRate.bind(game.config());
    game.config().trainSpawnRate = (factories, trains, mult = 1) => {
      seen.push(mult);
      return orig(factories, trains, mult);
    };

    for (let i = 0; i < 15; i++) {
      game.executeNextTick();
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBeCloseTo(0.75, 6);
  });
});
