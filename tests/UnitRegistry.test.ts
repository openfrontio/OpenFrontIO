import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { CORE_UNITS } from "@openfront/engine-lib/units/CoreUnits";
import {
  unitPrice,
  UnitRegistry,
} from "@openfront/engine-lib/units/UnitRegistry";
import { EngineConfig } from "@openfront/engine/configuration/EngineConfig";
import { Game, Player } from "@openfront/engine/game/Game";
import { describe, expect, it } from "vitest";

const config = (c: Partial<GameConfig> = {}) =>
  new EngineConfig(c as GameConfig, false);

function buyer(
  owned: Partial<Record<UnitType, number>>,
  constructed: Partial<Record<UnitType, number>> = owned,
): Player {
  return {
    type: () => PlayerType.Human,
    isLobbyCreator: () => false,
    unitsOwned: (t: UnitType) => owned[t] ?? 0,
    unitsConstructed: (t: UnitType) => constructed[t] ?? 0,
  } as unknown as Player;
}

const gameWith = (mirvsLaunched: number) =>
  ({ mirvsLaunched: () => mirvsLaunched }) as unknown as Game;

describe("unitPrice", () => {
  it("is flat without an increase", () => {
    expect(unitPrice({ base: 5 }, 100)).toBe(5);
  });

  it("adds the increase per counted unit, up to the max", () => {
    const cost = { base: 10, increase: 3, max: 17 };
    expect([0, 1, 2, 3, 4].map((n) => unitPrice(cost, n))).toEqual([
      10, 13, 16, 17, 17,
    ]);
  });

  it("rises without limit when there is no max", () => {
    expect(unitPrice({ base: 10, increase: 3 }, 1000)).toBe(3010);
  });

  it("doubles per counted unit, up to the max", () => {
    const cost = { base: 10, increase: "double", max: 70 } as const;
    expect([0, 1, 2, 3, 5000].map((n) => unitPrice(cost, n))).toEqual([
      10, 20, 40, 70, 70,
    ]);
  });
});

describe("core units", () => {
  it("define every unit type", () => {
    const registry = new UnitRegistry(CORE_UNITS);
    for (const type of Object.values(UnitType)) {
      expect(registry.get(type)).toBe(CORE_UNITS[type]);
    }
  });

  it.each([
    [UnitType.City, [125_000n, 250_000n, 500_000n, 1_000_000n, 1_000_000n]],
    [UnitType.Port, [125_000n, 250_000n, 500_000n, 1_000_000n, 1_000_000n]],
    [UnitType.Factory, [125_000n, 250_000n, 500_000n, 1_000_000n, 1_000_000n]],
    [UnitType.Warship, [250_000n, 500_000n, 750_000n, 1_000_000n, 1_000_000n]],
    [UnitType.DefensePost, [50_000n, 100_000n, 150_000n, 200_000n, 250_000n]],
    [
      UnitType.SAMLauncher,
      [1_500_000n, 3_000_000n, 3_000_000n, 3_000_000n, 3_000_000n],
    ],
    [
      UnitType.MissileSilo,
      [1_000_000n, 1_000_000n, 1_000_000n, 1_000_000n, 1_000_000n],
    ],
    [UnitType.AtomBomb, [750_000n, 750_000n, 750_000n, 750_000n, 750_000n]],
    [
      UnitType.HydrogenBomb,
      [5_000_000n, 5_000_000n, 5_000_000n, 5_000_000n, 5_000_000n],
    ],
    [UnitType.TransportShip, [0n, 0n, 0n, 0n, 0n]],
  ])("prices a %s by how many the player has", (type, prices) => {
    const { cost } = config().unitInfo(type);
    const actual = prices.map((_, n) =>
      cost(gameWith(0), buyer({ [type]: n })),
    );
    expect(actual).toEqual(prices);
  });
});

describe("unit costs", () => {
  it("count ports and factories together", () => {
    const player = buyer({ [UnitType.Port]: 1, [UnitType.Factory]: 1 });
    for (const type of [UnitType.Port, UnitType.Factory]) {
      expect(config().unitInfo(type).cost(gameWith(0), player)).toBe(500_000n);
    }
  });

  it("ignore captured units and lost ones", () => {
    const { cost } = config().unitInfo(UnitType.City);
    const captured = buyer({ [UnitType.City]: 3 }, { [UnitType.City]: 1 });
    const lost = buyer({ [UnitType.City]: 1 }, { [UnitType.City]: 3 });
    expect(cost(gameWith(0), captured)).toBe(250_000n);
    expect(cost(gameWith(0), lost)).toBe(250_000n);
  });

  it("price extra units as if the player already had them", () => {
    const { cost } = config().unitInfo(UnitType.City);
    expect(cost(gameWith(0), buyer({ [UnitType.City]: 1 }), 1)).toBe(500_000n);
  });

  it("price a MIRV by the launches in the game, not the player's own", () => {
    const { cost } = config().unitInfo(UnitType.MIRV);
    const player = buyer({ [UnitType.MIRV]: 5 });
    expect(cost(gameWith(0), player)).toBe(25_000_000n);
    expect(cost(gameWith(2), player)).toBe(55_000_000n);
  });

  it("are zero with infinite gold", () => {
    const free = config({ infiniteGold: true });
    for (const type of Object.values(UnitType)) {
      expect(free.unitInfo(type).cost(gameWith(3), buyer({}))).toBe(0n);
    }
  });
});

describe("Config.unitInfo", () => {
  it("builds at once with instantBuild, without changing the definition", () => {
    const instant = new Config({ instantBuild: true } as GameConfig, false);
    const normal = new Config({ instantBuild: false } as GameConfig, false);
    expect(instant.unitInfo(UnitType.City).constructionDuration).toBe(0);
    expect(normal.unitInfo(UnitType.City).constructionDuration).toBe(20);
    expect(
      instant.unitInfo(UnitType.Warship).constructionDuration,
    ).toBeUndefined();
  });

  it("throws for a type the game doesn't have", () => {
    expect(() => config().unitInfo("Zeppelin" as UnitType)).toThrow(
      "Unknown unit type: Zeppelin",
    );
  });
});
