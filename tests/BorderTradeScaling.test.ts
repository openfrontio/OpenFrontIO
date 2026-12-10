import {
  ColoredTeams,
  GameMode,
  PlayerInfo,
  PlayerType,
  Team,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import { PortExecution } from "@openfront/engine/execution/PortExecution";
import { TrainStationExecution } from "@openfront/engine/execution/TrainStationExecution";
import {
  MIN_ACTIVE_BORDER_TILES,
  MIN_MAJOR_FACTION_TILES,
} from "@openfront/engine/game/BorderTracker";
import { Game, Player } from "@openfront/engine/game/Game";
import { createGame, GameImpl } from "@openfront/engine/game/GameImpl";
import { setup } from "./util/Setup";
import { TestConfig } from "./util/TestConfig";

const LAND = 0b10000000;
const IMPASSABLE = 0b10000000 | 31;
const WATER = 0;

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

/** A 40x40 map whose columns are given by `column(x)`, the same top to bottom. */
function makeColumnGame(
  players: PlayerInfo[],
  column: (x: number) => number,
): Game {
  const w = 40;
  const h = 40;
  const terrain = new Uint8Array(w * h);
  let numLand = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      terrain[y * w + x] = column(x);
      if (column(x) === LAND) numLand++;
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

/** A river of `width` water tiles starting at x = 15. */
function makeRiverGame(players: PlayerInfo[], width = 3): Game {
  return makeColumnGame(players, (x) =>
    x >= 15 && x < 15 + width ? WATER : LAND,
  );
}

const westEast = () => [
  new PlayerInfo("west", PlayerType.Human, null, "west"),
  new PlayerInfo("east", PlayerType.Human, null, "east"),
];

describe("Border trade scaling (#5511)", () => {
  test("ignores small enclaves, tiny neighbors (<50 tiles), and Bots", async () => {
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
    // bot owns 100 tiles and touches p1 along 10 border tiles, but is a Bot.
    conquerRect(game, bot, 35, 10, 4, 25);

    expect(p1.activeBorderCount()).toBe(0);
    expect(game.majorFactionCount()).toBe(2); // p1 + enclave only
  });

  test("a border counts only when both sides touch with 20+ tiles", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
      new PlayerInfo("strip", PlayerType.Human, null, "strip"),
    ]);
    const p1 = game.player("p1");
    const strip = game.player("strip");

    conquerRect(game, p1, 10, 10, 30, 10);
    // A 10x1 strip inside p1: 22 of p1's tiles touch it, only 10 of its own
    // touch p1. Its other 60 tiles, far away, make it major.
    conquerRect(game, strip, 20, 15, 10, 1);
    conquerRect(game, strip, 60, 60, 10, 6);
    expect(strip.numTilesOwned()).toBeGreaterThanOrEqual(
      MIN_MAJOR_FACTION_TILES,
    );
    expect(p1.activeBorderCount()).toBe(0);
    expect(strip.activeBorderCount()).toBe(0);

    // Widening it to a 20x1 strip gets both sides to 20+.
    conquerRect(game, strip, 15, 15, 5, 1);
    conquerRect(game, strip, 30, 15, 5, 1);
    expect(p1.activeBorderCount()).toBe(1);
    expect(strip.activeBorderCount()).toBe(1);
  });

  test("updates as soon as the 20th border tile is conquered", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
      new PlayerInfo("p2", PlayerType.Human, null, "p2"),
      new PlayerInfo("n1", PlayerType.Nation, null, "n1"),
    ]);
    const p1 = game.player("p1");
    const p2 = game.player("p2");
    const n1 = game.player("n1");

    conquerRect(game, p1, 10, 10, 25, 10);
    conquerRect(game, p2, 10, 20, MIN_ACTIVE_BORDER_TILES - 1, 3);
    expect(p1.activeBorderCount()).toBe(0);

    p2.conquer(game.ref(10 + MIN_ACTIVE_BORDER_TILES - 1, 20));
    expect(p1.activeBorderCount()).toBe(1);

    // Nations count like humans.
    conquerRect(game, n1, 10, 8, 25, 2);
    expect(p1.activeBorderCount()).toBe(2);
    expect(game.majorFactionCount()).toBe(3);
  });

  test("a team counts as one: teammates never, any member's border for all", async () => {
    const game = (await setup("plains", {
      instantBuild: true,
      gameMode: GameMode.Team,
      playerTeams: 2,
    })) as GameImpl;
    const add = (id: string, type: PlayerType, team: Team) =>
      game.addPlayer(new PlayerInfo(id, type, null, id), team);
    const r1 = add("r1", PlayerType.Human, ColoredTeams.Red);
    const r2 = add("r2", PlayerType.Nation, ColoredTeams.Red);
    const b1 = add("b1", PlayerType.Human, ColoredTeams.Blue);
    const bot = add("bot", PlayerType.Bot, ColoredTeams.Bot);

    // r1 only touches its teammate r2; r2 touches b1; the Bot touches r1.
    conquerRect(game, r1, 10, 10, 30, 10);
    conquerRect(game, r2, 10, 20, 30, 10);
    conquerRect(game, b1, 10, 30, 30, 10);
    conquerRect(game, bot, 10, 0, 30, 10);

    expect(r1.activeBorderCount()).toBe(1);
    expect(r2.activeBorderCount()).toBe(1);
    expect(b1.activeBorderCount()).toBe(1);
    expect(bot.activeBorderCount()).toBe(0);
    // Red and Blue; the Bot team never counts.
    expect(game.majorFactionCount()).toBe(2);
  });

  test.each([
    [1, 1],
    [3, 1],
    [4, 1],
    [5, 0],
  ])("a river %i tiles wide gives %i border", (width, expected) => {
    const game = makeRiverGame(westEast(), width);
    const west = game.player("west");
    const east = game.player("east");
    conquerRect(game, west, 10, 5, 5, 25);
    conquerRect(game, east, 15 + width, 5, 5, 25);
    expect(west.activeBorderCount()).toBe(expected);
    expect(east.activeBorderCount()).toBe(expected);
  });

  test("does not reach past land on the far side of the water", () => {
    // water at x = 15, unowned land at 16, then east from 17: a jump of a
    // fixed distance would find east; the walk stops at the unowned land.
    const game = makeColumnGame(westEast(), (x) => (x === 15 ? WATER : LAND));
    const west = game.player("west");
    const east = game.player("east");
    conquerRect(game, west, 10, 5, 5, 25);
    conquerRect(game, east, 17, 5, 5, 25);
    expect(west.activeBorderCount()).toBe(0);
  });

  test("does not reach across impassable terrain", () => {
    const game = makeColumnGame(westEast(), (x) =>
      x === 15 ? IMPASSABLE : LAND,
    );
    const west = game.player("west");
    const east = game.player("east");
    conquerRect(game, west, 10, 5, 5, 25);
    conquerRect(game, east, 16, 5, 5, 25);
    expect(west.activeBorderCount()).toBe(0);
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
    // Factory level 1 + port level 3 => economyLevels = 4, borderMult = 0.75.
    // Ignoring ports on the train path would give 1.
    const port = p1.buildUnit(UnitType.Port, game.ref(18, 8), {});
    port.increaseLevel();
    port.increaseLevel();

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

  test("a mito bordering only its host caps its own economy", async () => {
    const game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("host", PlayerType.Human, null, "host"),
      new PlayerInfo("mito", PlayerType.Human, null, "mito"),
      new PlayerInfo("o1", PlayerType.Human, null, "o1"),
      new PlayerInfo("o2", PlayerType.Human, null, "o2"),
      new PlayerInfo("o3", PlayerType.Nation, null, "o3"),
      new PlayerInfo("o4", PlayerType.Nation, null, "o4"),
    ]);
    const [host, mito, o1, o2, o3, o4] = [
      "host",
      "mito",
      "o1",
      "o2",
      "o3",
      "o4",
    ].map((id) => game.player(id));
    conquerRect(game, host, 10, 30, 50, 10);
    // The mito sits on the host's left half; o1 on its right half touches
    // the mito on 10 tiles only.
    conquerRect(game, mito, 10, 20, 20, 10);
    conquerRect(game, o1, 30, 20, 30, 10);
    conquerRect(game, o2, 10, 40, 50, 10);
    conquerRect(game, o3, 70, 70, 10, 10);
    conquerRect(game, o4, 85, 85, 10, 10);
    expect(game.majorFactionCount()).toBe(6);
    expect(mito.activeBorderCount()).toBe(1);
    expect(host.activeBorderCount()).toBe(3);

    const config = game.config();
    const mult = (p: Player, levels: number) =>
      config.borderSpawnMultiplier(
        p.activeBorderCount(),
        game.majorFactionCount(),
        levels,
      );
    // 1 of 5 borders: extra levels run at 0.6x.
    expect(mult(mito, 2)).toBe(1);
    expect(mult(mito, 4)).toBeCloseTo((2 + 2 * 0.6) / 4, 10);
    expect(mult(mito, 10)).toBeCloseTo((2 + 8 * 0.6) / 10, 10);
    // 3 of 5: 0.8x.
    expect(mult(host, 10)).toBeCloseTo((2 + 8 * 0.8) / 10, 10);
  });

  test("borderSpawnMultiplier edge cases", async () => {
    const game = await setup("plains", { instantBuild: true });
    const config = game.config();
    // Up to 2 levels always run at full rate.
    for (const levels of [0, 1, 2]) {
      expect(config.borderSpawnMultiplier(0, 10, levels)).toBe(1);
    }
    // At most 1 border is required, even with 0 or 1 major players alive.
    for (const alive of [0, 1, 2]) {
      expect(config.borderSpawnMultiplier(0, alive, 4)).toBeCloseTo(0.75, 10);
      expect(config.borderSpawnMultiplier(1, alive, 4)).toBe(1);
    }
    // At most 5 borders are required, and more do not add anything.
    expect(config.borderSpawnMultiplier(5, 20, 4)).toBe(1);
    expect(config.borderSpawnMultiplier(9, 20, 4)).toBe(1);
    expect(config.borderSpawnMultiplier(4, 20, 4)).toBeCloseTo(
      (2 + 2 * 0.9) / 4,
      10,
    );
  });

  test("PortExecution counts factory levels toward the protected 2", () => {
    const game = makeRiverGame(westEast());
    const west = game.player("west");
    const east = game.player("east");
    conquerRect(game, west, 0, 0, 10, 6);
    conquerRect(game, east, 0, 25, 10, 6);

    const port = west.buildUnit(UnitType.Port, game.ref(9, 2), {});
    const exec = new PortExecution(port);
    exec.init(game, 0);
    const seen: number[] = [];
    const orig = game.config().tradeShipSpawnRate.bind(game.config());
    game.config().tradeShipSpawnRate = (rej, ships, levels, mult = 1) => {
      seen.push(mult);
      return orig(rej, ships, levels, mult);
    };

    const factory = west.buildUnit(UnitType.Factory, game.ref(2, 2), {});
    exec.shouldSpawnTradeShip();
    expect(seen[seen.length - 1]).toBe(1); // 1 port + 1 factory
    factory.increaseLevel();
    exec.shouldSpawnTradeShip();
    // 1 port + 2 factory levels, 0 of 1 borders.
    expect(seen[seen.length - 1]).toBeCloseTo((2 + 0.5) / 3, 10);
  });
});
