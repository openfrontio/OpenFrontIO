/**
 * Golden-value tests for the trade-ship and train economy formulas:
 * `EngineConfig.tradeShipGold`, `EngineConfig.tradeShipSaturation`,
 * `EngineConfig.tradeShipSpawnRate`, `EngineConfig.tradeShipPortCurve`,
 * `EngineConfig.trainGold`, `EngineConfig.trainSaturation`,
 * `EngineConfig.trainSpawnRate` and the long-term alliance fatigue multipliers.
 *
 * These pin the *exact* numeric output of each formula across a grid of
 * inputs, the same way AttackLogicGolden.test.ts pins the attack formula.
 * They exist so the formulas can be refactored with confidence (a pure
 * restructuring must leave the snapshot untouched) and so that any
 * deliberate balance change shows up as a reviewable diff of numbers rather
 * than a vague "it feels different".
 *
 * This is a test of the formulas, not of the simulation. See
 * TradeTrainScenarios.test.ts for end-to-end numbers on real maps.
 */
import { GameConfig } from "@openfront/engine-api/Schemas";
import {
  EngineConfig,
  FACTORY_SMALL_ECONOMY_BOOST,
} from "@openfront/engine/configuration/EngineConfig";
import { Player } from "@openfront/engine/game/Game";

function makeConfig(gameConfig: Partial<GameConfig> = {}): EngineConfig {
  return new EngineConfig(gameConfig as GameConfig, false);
}

const config = makeConfig();

// Enough port levels to be past smallEconomySpawnBoost.
const BIG_ECONOMY = 10;

function player(isLobbyCreator = false): Player {
  return { isLobbyCreator: () => isLobbyCreator } as unknown as Player;
}

const DISTANCES = [
  0, 10, 50, 100, 150, 200, 250, 300, 350, 400, 500, 750, 1_000, 1_500, 2_000,
  5_000,
];

function sig(x: number): number {
  return Number(x.toPrecision(4));
}

describe("trade ship golden values", () => {
  test("tradeShipGold: distance sweep", () => {
    const table: Record<string, bigint> = {};
    for (const dist of DISTANCES) {
      table[`dist=${dist}`] = config.tradeShipGold(dist, player());
    }
    expect(table).toMatchSnapshot();
  });

  test("tradeShipGold: gold multipliers", () => {
    const table: Record<string, bigint> = {};
    for (const mult of [0.5, 2, 10]) {
      const c = makeConfig({ goldMultiplier: mult });
      for (const dist of [100, 500, 2_000]) {
        table[`mult=${mult} dist=${dist}`] = c.tradeShipGold(dist, player());
      }
    }
    const hostCheat = makeConfig({ hostCheats: { goldMultiplier: 5 } });
    table["hostCheat=5 creator dist=500"] = hostCheat.tradeShipGold(
      500,
      player(true),
    );
    table["hostCheat=5 non-creator dist=500"] = hostCheat.tradeShipGold(
      500,
      player(false),
    );
    expect(table).toMatchSnapshot();
  });

  test("tradeShipSaturation: fleet-size sweep", () => {
    // 1 while the world fleet is small, damping past the ~330-ship
    // capacity midpoint onto the 0.25 plateau (~415+ ships), which the
    // ~800-ship hard cap collapses. The pity timer square-roots the
    // realized spawn-frequency effect.
    const table: Record<string, number> = {};
    for (const ships of [
      0, 25, 50, 100, 150, 200, 250, 300, 400, 500, 700, 800, 1_000, 1_500,
    ]) {
      table[`ships=${ships}`] = sig(config.tradeShipSaturation(ships));
    }
    expect(table).toMatchSnapshot();
  });

  test("tradeShipSpawnRate: rejections × active trade ships grid", () => {
    // Probability of a spawn per check is 1 / tradeShipSpawnRate.
    const rejections = [0, 1, 2, 5, 10, 50];
    const numTradeShips = [0, 10, 50, 100, 200, 300, 400, 500, 700, 1_000];
    const table: Record<string, number> = {};
    for (const rej of rejections)
      for (const ships of numTradeShips) {
        table[`rejections=${rej} ships=${ships}`] = config.tradeShipSpawnRate(
          rej,
          ships,
          BIG_ECONOMY,
        );
      }
    expect(table).toMatchSnapshot();
  });

  test("tradeShipPortCurve: port level sweep", () => {
    // Share of won spawn rolls a player keeps, by its total port levels.
    const table: Record<string, number> = {};
    for (const levels of [0, 1, 2, 10, 50, 100, 200, 300, 500, 1_000]) {
      table[`portLevels=${levels}`] = sig(config.tradeShipPortCurve(levels));
    }
    expect(table).toMatchSnapshot();
  });
});

describe("train golden values", () => {
  test("trainGold: relationship × trade stops grid", () => {
    const rels = ["self", "team", "ally", "other"] as const;
    const stops = [0, 1, 5, 9, 10, 11, 12, 13, 14, 15, 20, 50];
    const table: Record<string, bigint> = {};
    for (const rel of rels)
      for (const visited of stops) {
        table[`rel=${rel} stops=${visited}`] = config.trainGold(
          rel,
          visited,
          player(),
        );
      }
    expect(table).toMatchSnapshot();
  });

  test("trainGold: gold multipliers", () => {
    const table: Record<string, bigint> = {};
    for (const mult of [0.5, 2, 10]) {
      const c = makeConfig({ goldMultiplier: mult });
      for (const rel of ["self", "other"] as const) {
        table[`mult=${mult} rel=${rel}`] = c.trainGold(rel, 0, player());
      }
    }
    const hostCheat = makeConfig({ hostCheats: { goldMultiplier: 5 } });
    table["hostCheat=5 creator rel=self"] = hostCheat.trainGold(
      "self",
      0,
      player(true),
    );
    table["hostCheat=5 non-creator rel=self"] = hostCheat.trainGold(
      "self",
      0,
      player(false),
    );
    expect(table).toMatchSnapshot();
  });

  test("trainSaturation: global train sweep", () => {
    // Counted in Train units (~7 per train). 1 while the world has few
    // trains, damping past the ~560-unit capacity midpoint onto the ~0.25
    // plateau (~810+ units), which the ~900-unit hard cap collapses.
    const table: Record<string, number> = {};
    for (const units of [
      0, 7, 35, 70, 140, 250, 400, 600, 800, 900, 1_200, 1_600,
    ]) {
      table[`trainUnits=${units}`] = sig(config.trainSaturation(units));
    }
    expect(table).toMatchSnapshot();
  });

  test("trainSpawnRate: factory count × global trains grid", () => {
    // Probability of a spawn per check is 1 / trainSpawnRate, per station
    // level. Expected trains ≈ numFactories / trainSpawnRate(numFactories).
    const table: Record<string, number> = {};
    for (const factories of [0, 1, 2, 5, 10, 20, 50, 100, 500]) {
      for (const trainUnits of [0, 35, 300]) {
        table[`factories=${factories} trainUnits=${trainUnits}`] =
          config.trainSpawnRate(factories, trainUnits);
      }
    }
    expect(table).toMatchSnapshot();
  });

  test("smallEconomySpawnBoost: trade and train rates by levels owned", () => {
    // 1.5x per unit at 1 level, fading out by 6 levels.
    const table: Record<string, number> = {};
    for (const levels of [0, 1, 2, 3, 4, 5, 6, 10]) {
      table[`levels=${levels} boost`] = config.smallEconomySpawnBoost(levels);
      table[`levels=${levels} factory boost`] = config.smallEconomySpawnBoost(
        levels,
        FACTORY_SMALL_ECONOMY_BOOST,
      );
      table[`levels=${levels} tradeShipSpawnRate(0 rejections, 0 ships)`] =
        config.tradeShipSpawnRate(0, 0, levels);
      table[`levels=${levels} trainSpawnRate(0 train units)`] =
        config.trainSpawnRate(levels, 0);
    }
    expect(table).toMatchSnapshot();
  });

  test("trainSpawnRate: more levels still lower the per-level odds", () => {
    for (const trainUnits of [0, 300]) {
      for (const levels of [6, 10, 20, 40]) {
        expect(config.trainSpawnRate(levels * 2, trainUnits)).toBeGreaterThan(
          config.trainSpawnRate(levels, trainUnits),
        );
      }
    }
  });

  test("smallEconomySpawnBoost: every level built still adds spawns", () => {
    // levels × per-unit multiplier must rise strictly, or building another
    // port/factory would lower a small player's total income.
    for (const maxExtra of [0.5, FACTORY_SMALL_ECONOMY_BOOST]) {
      let prev = 0;
      for (let levels = 1; levels <= 12; levels++) {
        const total = levels * config.smallEconomySpawnBoost(levels, maxExtra);
        expect(total).toBeGreaterThan(prev);
        prev = total;
      }
    }
  });

  test("borderSpawnMultiplier: borders × alive players × economy levels grid", () => {
    const table: Record<string, number> = {};
    for (const alive of [2, 4, 6, 15]) {
      for (const borders of [0, 1, 2, 3, 5]) {
        for (const levels of [1, 2, 4, 8, 20]) {
          table[`alive=${alive} borders=${borders} levels=${levels}`] = sig(
            config.borderSpawnMultiplier(borders, alive, levels),
          );
        }
      }
    }
    expect(table).toMatchSnapshot();
  });

  test("borderSpawnMultiplier: every level built still adds spawns", () => {
    // Combined with smallEconomySpawnBoost, total effective spawns must rise
    // strictly with every added level for any border count and lobby size.
    for (const alive of [2, 4, 6, 20]) {
      for (const borders of [0, 1, 2, 3, 5]) {
        let prev = 0;
        for (let levels = 1; levels <= 20; levels++) {
          const total =
            levels *
            config.smallEconomySpawnBoost(levels) *
            config.borderSpawnMultiplier(borders, alive, levels);
          expect(total).toBeGreaterThan(prev);
          prev = total;
        }
      }
    }
  });
});

describe("alliance trade fatigue golden values", () => {
  const MIN = 60 * 10;

  test("allianceTradeFatigueMultiplier: allied time sweep", () => {
    // Full for the first alliance cycle (5 min), then linear to 0.65 at 25 min.
    const table: Record<string, number> = {};
    for (const minutes of [0, 5, 6, 10, 15, 20, 25, 30, 60]) {
      table[`allied=${minutes}min`] = sig(
        config.allianceTradeFatigueMultiplier(minutes * MIN),
      );
    }
    expect(table).toMatchSnapshot();
  });

  test("unalliedTradeShipMultiplier: allied time × time since it ended", () => {
    // Starts at max(25/35, the allied rate at the end) and recovers 3x as
    // fast as it decayed.
    const table: Record<string, number> = {};
    for (const allied of [5, 10, 15, 25, 60]) {
      for (const since of [0, 1, 2, 4, 6, 7]) {
        table[`allied=${allied}min since=${since}min`] = sig(
          config.unalliedTradeShipMultiplier(allied * MIN, since * MIN),
        );
      }
    }
    expect(table).toMatchSnapshot();
  });

  test("allied payouts at the floor", () => {
    const floor = config.allianceTradeFatigueMultiplier(25 * MIN);
    const table: Record<string, bigint> = {};
    for (const stops of [0, 10, 12]) {
      table[`trainGold ally stops=${stops}`] = config.trainGold(
        "ally",
        stops,
        player(),
        floor,
      );
    }
    for (const dist of [100, 500, 2_000]) {
      table[`tradeShipGold dist=${dist}`] = config.tradeShipGold(
        dist,
        player(),
        floor,
      );
    }
    expect(table).toMatchSnapshot();
  });
});
