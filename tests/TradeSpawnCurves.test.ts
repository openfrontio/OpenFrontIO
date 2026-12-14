import { PlayerInfo, PlayerType } from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import {
  EngineConfig,
  FACTORY_SMALL_ECONOMY_BOOST,
} from "@openfront/engine/configuration/EngineConfig";
import { setup } from "./util/Setup";

const config = new EngineConfig({} as GameConfig, false);

/** trainSpawnRate before the factory midpoint moved from 20 to 30. */
const oldTrainRate = (levels: number) => ((levels + 20) * 165) / 21;

describe("tradeShipPortCurve", () => {
  test("keeps every spawn at 1 port level", () => {
    expect(config.tradeShipPortCurve(1)).toBe(1);
  });

  test("keeps about half at 200 port levels", () => {
    expect(config.tradeShipPortCurve(200)).toBeCloseTo(201 / 400, 10);
    expect(config.tradeShipPortCurve(200)).toBeCloseTo(0.5025, 4);
  });

  test("invalid levels (0 or negative) keep every spawn", () => {
    expect(config.tradeShipPortCurve(0)).toBe(1);
    expect(config.tradeShipPortCurve(-500)).toBe(1);
  });

  test("never rises with port levels and stays within [0, 1]", () => {
    let prev = Infinity;
    for (let levels = -10; levels <= 5_000; levels += 7) {
      const curve = config.tradeShipPortCurve(levels);
      expect(curve).toBeLessThanOrEqual(prev);
      expect(curve).toBeGreaterThanOrEqual(0);
      expect(curve).toBeLessThanOrEqual(1);
      prev = curve;
    }
  });
});

describe("trainSpawnRate", () => {
  test("1 factory level keeps the 165 rate, with the 1.25 boost", () => {
    expect(config.smallEconomySpawnBoost(1, FACTORY_SMALL_ECONOMY_BOOST)).toBe(
      1.25,
    );
    const sat = config.trainSaturation(0);
    expect(config.trainSpawnRate(1, 0)).toBe(Math.floor(165 / (1.25 * sat)));
  });

  test("30 factory levels give a rate of about 319 before saturation", () => {
    // (30 + 30) * 165 / 31 = 319.35; no boost past 6 levels.
    const sat = config.trainSaturation(0);
    expect(config.trainSpawnRate(30, 0)).toBe(
      Math.floor((60 * 165) / 31 / sat),
    );
  });

  test("high levels lose less per level than the old curve", () => {
    let prevRatio = 1;
    for (const levels of [6, 10, 20, 30, 50, 100, 500]) {
      const ratio = config.trainSpawnRate(levels, 0) / oldTrainRate(levels);
      expect(ratio).toBeLessThan(prevRatio);
      prevRatio = ratio;
    }
  });
});

describe("smallEconomySpawnBoost", () => {
  test("the default strength keeps today's values", () => {
    expect(config.smallEconomySpawnBoost(1)).toBe(1.5);
    expect(config.smallEconomySpawnBoost(2)).toBeCloseTo(1.2, 10);
    expect(config.smallEconomySpawnBoost(6)).toBe(1);
    expect(config.smallEconomySpawnBoost(20)).toBe(1);
  });

  test("strength 0.25 halves the extra", () => {
    expect(config.smallEconomySpawnBoost(1, 0.25)).toBe(1.25);
    expect(config.smallEconomySpawnBoost(2, 0.25)).toBeCloseTo(1.1, 10);
    expect(config.smallEconomySpawnBoost(3, 0.25)).toBeCloseTo(1.05, 10);
    expect(config.smallEconomySpawnBoost(6, 0.25)).toBe(1);
  });

  test("ports still use the full boost", () => {
    // 1 port level: base 100 / 1.5² = 44.4.
    expect(config.tradeShipSpawnRate(0, 0, 1)).toBe(Math.floor(100 / 2.25));
  });
});

describe("trainGold", () => {
  test("an own-city stop pays 15k before the cities-visited penalty", async () => {
    const game = await setup("plains", {}, [
      new PlayerInfo("p1", PlayerType.Human, null, "p1"),
    ]);
    const p1 = game.player("p1");
    expect(game.config().trainGold("self", 0, p1)).toBe(15_000n);
    expect(game.config().trainGold("self", 9, p1)).toBe(15_000n);
    expect(game.config().trainGold("self", 10, p1)).toBe(10_000n);
  });
});
