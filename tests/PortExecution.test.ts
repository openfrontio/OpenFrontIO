import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  PortExecution,
  WeightedPort,
} from "@openfront/engine/execution/PortExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";

const totalWeight = (ports: WeightedPort[]) =>
  ports.reduce((sum, p) => sum + p.weight, 0);

let game: Game;
let player: Player;
let other: Player;

describe("PortExecution", () => {
  beforeEach(async () => {
    game = await setup("half_land_half_ocean", { instantBuild: true }, [
      new PlayerInfo("player", PlayerType.Human, null, "player_id"),
      new PlayerInfo("other", PlayerType.Human, null, "other_id"),
    ]);

    player = game.player("player_id");
    player.addGold(BigInt(1000000));
    other = game.player("other_id");

    game.config().structureMinDist = () => 10;
  });

  test("Destination ports chances scale with level", () => {
    game.config().proximityBonusPortsNb = () => 0;
    game.config().tradeShipShortRangeDebuff = () => 0;

    player.conquer(game.ref(7, 10));
    const spawn = player.canBuild(UnitType.Port, game.ref(7, 10));
    if (spawn === false) {
      throw new Error("Unable to build port for test");
    }
    const port = player.buildUnit(UnitType.Port, spawn, {});
    const execution = new PortExecution(port);
    execution.init(game, 0);
    execution.tick(0);

    other.conquer(game.ref(0, 0));
    const otherPort = other.buildUnit(UnitType.Port, game.ref(0, 0), {});
    otherPort.increaseLevel();
    otherPort.increaseLevel();

    const ports = execution.tradingPorts();

    expect(totalWeight(ports)).toBe(3);
  });

  test("Trade ship proximity bonus", () => {
    game.config().proximityBonusPortsNb = () => 10;
    game.config().tradeShipShortRangeDebuff = () => 0;

    player.conquer(game.ref(7, 10));
    const spawn = player.canBuild(UnitType.Port, game.ref(7, 10));
    if (spawn === false) {
      throw new Error("Unable to build port for test");
    }
    const port = player.buildUnit(UnitType.Port, spawn, {});
    const execution = new PortExecution(port);
    execution.init(game, 0);
    execution.tick(0);

    other.conquer(game.ref(0, 0));
    other.buildUnit(UnitType.Port, game.ref(0, 0), {});

    const ports = execution.tradingPorts();

    expect(totalWeight(ports)).toBe(2);
  });

  test("Trade ship short range debuff", () => {
    game.config().proximityBonusPortsNb = () => 10;
    // Short range debuff cancels out the proximity bonus.
    game.config().tradeShipShortRangeDebuff = () => 100;

    player.conquer(game.ref(7, 10));
    const spawn = player.canBuild(UnitType.Port, game.ref(7, 10));
    if (spawn === false) {
      throw new Error("Unable to build port for test");
    }
    const port = player.buildUnit(UnitType.Port, spawn, {});
    const execution = new PortExecution(port);
    execution.init(game, 0);
    execution.tick(0);

    other.conquer(game.ref(0, 0));
    other.buildUnit(UnitType.Port, game.ref(0, 0), {});

    const ports = execution.tradingPorts();

    expect(totalWeight(ports)).toBe(1);
  });

  test("Very high level ports are weighted without expanding a list", () => {
    game.config().proximityBonusPortsNb = () => 10;
    game.config().tradeShipShortRangeDebuff = () => 0;

    player.conquer(game.ref(7, 10));
    const port = player.buildUnit(UnitType.Port, game.ref(7, 10), {});
    const execution = new PortExecution(port);
    execution.init(game, 0);

    other.conquer(game.ref(0, 0));
    const otherPort = other.buildUnit(UnitType.Port, game.ref(0, 0), {});
    vi.spyOn(otherPort, "level").mockReturnValue(1_000_000);

    const ports = execution.tradingPorts();
    expect(ports).toEqual([{ port: otherPort, weight: 2_000_000 }]);
    expect(execution.pickTradingPort(ports)).toBe(otherPort);
  });

  test("pickTradingPort honours weights and skips empty lists", () => {
    player.conquer(game.ref(7, 10));
    const port = player.buildUnit(UnitType.Port, game.ref(7, 10), {});
    const execution = new PortExecution(port);
    execution.init(game, 0);

    expect(execution.pickTradingPort([])).toBeNull();

    other.conquer(game.ref(0, 0));
    const a = other.buildUnit(UnitType.Port, game.ref(0, 0), {});
    const picks = new Set<unknown>();
    for (let i = 0; i < 50; i++) {
      picks.add(
        execution.pickTradingPort([
          { port: a, weight: 0 },
          { port, weight: 5 },
        ]),
      );
    }
    expect([...picks]).toEqual([port]);
  });

  test("shouldSpawnTradeShip recomputes spawn rate per level with updated rejection count", () => {
    player.conquer(game.ref(7, 10));
    const port = player.buildUnit(UnitType.Port, game.ref(7, 10), {});
    port.increaseLevel(); // level 2
    const execution = new PortExecution(port);
    execution.init(game, 0);

    const rejections: number[] = [];
    game.config().tradeShipSpawnRate = (r) => (rejections.push(r), 1000000);
    expect(execution.shouldSpawnTradeShip()).toBe(false);
    expect(rejections).toEqual([0, 1]);

    game.config().tradeShipSpawnRate = (r) => (rejections.push(r), 1);
    expect(execution.shouldSpawnTradeShip()).toBe(true);
    expect(rejections).toEqual([0, 1, 2]);

    game.config().tradeShipSpawnRate = (r) => (rejections.push(r), 1000000);
    expect(execution.shouldSpawnTradeShip()).toBe(false);
    expect(rejections).toEqual([0, 1, 2, 0, 1]);
  });

  test("shouldSpawnTradeShip resets the pity when the throttle drops the ship", () => {
    player.conquer(game.ref(7, 10));
    const port = player.buildUnit(UnitType.Port, game.ref(7, 10), {});
    const execution = new PortExecution(port);
    execution.init(game, 0);

    const rejections: number[] = [];
    game.config().tradeShipSpawnRate = (r) => (rejections.push(r), 1);
    execution.tradeShipKeepChance = () => 0;
    expect(execution.shouldSpawnTradeShip()).toBe(false);
    expect(execution.shouldSpawnTradeShip()).toBe(false);
    expect(rejections).toEqual([0, 0]);
  });
});

/** Ships per 1000 checks for a port of `level`, with the throttles stubbed. */
function shipsPer1000(
  level: number,
  borderMult: number,
  saturation: number,
): number {
  const owner = game.player("player_id");
  owner.conquer(game.ref(7, 10));
  const port = owner.buildUnit(UnitType.Port, game.ref(7, 10), {});
  for (let i = 1; i < level; i++) port.increaseLevel();
  // A fleet of 500 at sea, saturated to `saturation`. The per-level roll
  // asks for 0 ships and should stay unthrottled.
  const unitCount = game.unitCount.bind(game);
  game.unitCount = (type) =>
    type === UnitType.TradeShip ? 500 : unitCount(type);
  game.config().tradeShipSaturation = (n) => (n === 0 ? 1 : saturation);
  const execution = new PortExecution(port);
  execution.init(game, 0);
  execution.borderSpawnMultiplier = () => borderMult;
  let ships = 0;
  const checks = 20000;
  for (let i = 0; i < checks; i++) {
    if (execution.shouldSpawnTradeShip()) ships++;
  }
  port.delete();
  return (ships * 1000) / checks;
}

/** The roll before the fix: both throttles inside the per-level odds. */
function oldShipsPer1000(level: number, saturation: number): number {
  const config = game.config();
  const random = new PseudoRandom(0);
  let rejections = 0;
  let ships = 0;
  const checks = 20000;
  for (let i = 0; i < checks; i++) {
    for (let l = 0; l < level; l++) {
      const boost = config.smallEconomySpawnBoost(level);
      const rate = Math.max(
        1,
        Math.floor(100 / (boost * boost) / (rejections + 1) / saturation),
      );
      if (random.chance(rate)) {
        rejections = 0;
        ships++;
        break;
      }
      rejections++;
    }
  }
  return (ships * 1000) / checks;
}

describe("PortExecution trade ship throttles", () => {
  beforeEach(async () => {
    game = await setup("half_land_half_ocean", { instantBuild: true }, [
      new PlayerInfo("player", PlayerType.Human, null, "player_id"),
    ]);
  });

  test.each([1, 20, 100, 200])(
    "border 0.5 halves ships at port level %i",
    (level) => {
      const full = shipsPer1000(level, 1, 1);
      expect(shipsPer1000(level, 0.5, 1) / full).toBeCloseTo(0.5, 1);
    },
  );

  test.each([1, 20, 100, 200])(
    "a saturated fleet halves ships at port level %i",
    (level) => {
      const full = shipsPer1000(level, 1, 1);
      // sqrt(0.25) = 0.5
      expect(shipsPer1000(level, 1, 0.25) / full).toBeCloseTo(0.5, 1);
    },
  );

  test("a player with many port levels keeps fewer won rolls", () => {
    const owner = game.player("player_id");
    owner.conquer(game.ref(7, 10));
    const port = owner.buildUnit(UnitType.Port, game.ref(7, 10), {});
    game.config().tradeShipSaturation = () => 1;
    // Every first roll wins, so the kept share is the keep chance.
    game.config().tradeShipSpawnRate = () => 1;
    const execution = new PortExecution(port);
    execution.init(game, 0);
    execution.borderSpawnMultiplier = () => 1;
    const keptPer1000 = () => {
      let ships = 0;
      for (let i = 0; i < 20000; i++) {
        if (execution.shouldSpawnTradeShip()) ships++;
      }
      return ships / 20;
    };

    const oneLevel = keptPer1000();
    expect(oneLevel).toBe(1000);

    // Same port, saturation and border multiplier: only the owner's total
    // port levels change.
    const unitCount = owner.unitCount.bind(owner);
    owner.unitCount = (type) =>
      type === UnitType.Port ? 200 : unitCount(type);
    const manyLevels = keptPer1000();
    expect(manyLevels).toBeLessThan(oneLevel);
    expect(manyLevels / 1000).toBeCloseTo(0.5025, 1);
  });

  test.each([1, 0.25])(
    "a level-1 port spawns about as often as before at saturation %d",
    (saturation) => {
      const ratio =
        shipsPer1000(1, 1, saturation) / oldShipsPer1000(1, saturation);
      expect(ratio).toBeGreaterThan(0.9);
      expect(ratio).toBeLessThan(1.1);
    },
  );
});
