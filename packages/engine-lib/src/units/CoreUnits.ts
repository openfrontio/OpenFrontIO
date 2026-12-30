import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { UnitDef } from "./UnitRegistry";

/** The units the game ships with. Durations are in ticks. */
export const CORE_UNITS = {
  [UnitType.TransportShip]: {},
  [UnitType.Warship]: {
    maxHealth: 1000,
    cost: { base: 250_000, increase: 250_000, max: 1_000_000 },
  },
  [UnitType.Shell]: { damage: 250 },
  [UnitType.SAMMissile]: {},
  [UnitType.Port]: {
    constructionDuration: 5 * 10,
    upgradable: true,
    cost: {
      base: 125_000,
      increase: "double",
      max: 1_000_000,
      counts: [UnitType.Port, UnitType.Factory],
    },
  },
  [UnitType.AtomBomb]: { cost: { base: 750_000 } },
  [UnitType.HydrogenBomb]: { cost: { base: 5_000_000 } },
  [UnitType.TradeShip]: {},
  [UnitType.MissileSilo]: {
    constructionDuration: 10 * 10,
    upgradable: true,
    cost: { base: 1_000_000 },
  },
  [UnitType.DefensePost]: {
    constructionDuration: 5 * 10,
    cost: { base: 50_000, increase: 50_000, max: 250_000 },
  },
  [UnitType.SAMLauncher]: {
    constructionDuration: 30 * 10,
    upgradable: true,
    cost: { base: 1_500_000, increase: 1_500_000, max: 3_000_000 },
  },
  [UnitType.City]: {
    constructionDuration: 2 * 10,
    upgradable: true,
    cost: { base: 125_000, increase: "double", max: 1_000_000 },
  },
  [UnitType.MIRV]: {
    cost: {
      base: 25_000_000,
      increase: 15_000_000,
      counts: "mirvsLaunched",
    },
  },
  [UnitType.MIRVWarhead]: {},
  [UnitType.Train]: {},
  [UnitType.Factory]: {
    constructionDuration: 2 * 10,
    upgradable: true,
    cost: {
      base: 125_000,
      increase: "double",
      max: 1_000_000,
      counts: [UnitType.Factory, UnitType.Port],
    },
  },
} as const satisfies Record<UnitType, UnitDef>;
