import { UnitInfo, UnitType } from "@openfront/engine-api/game/GameTypes";
import { pow2 } from "../DetMath";

/** A price that depends on how many units are counted when it is asked for. */
export type UnitCost = {
  base: number;
  /** What to count. Defaults to the units of this type the buyer has built and still owns. */
  counts?: readonly UnitType[] | "mirvsLaunched";
} & (
  | { increase?: undefined }
  /** Added to the base for each unit counted. */
  | { increase: number; max?: number }
  /** Doubles the base for each unit counted. */
  | { increase: "double"; max: number }
);

/** Everything about a unit type that is plain data. */
export interface UnitDef extends UnitInfo {
  /** Free if absent. */
  cost?: UnitCost;
}

export function unitPrice(cost: UnitCost, counted: number): number {
  if (cost.increase === undefined) return cost.base;
  if (cost.increase === "double") {
    return Math.min(cost.max, pow2(counted) * cost.base);
  }
  return Math.min(cost.max ?? Infinity, cost.base + counted * cost.increase);
}

/** The unit types of one game. */
export class UnitRegistry {
  private readonly defs: ReadonlyMap<string, UnitDef>;

  constructor(defs: Readonly<Record<string, UnitDef>>) {
    this.defs = new Map(Object.entries(defs));
  }

  get(type: UnitType): UnitDef {
    const def = this.defs.get(type);
    if (def === undefined) throw new Error(`Unknown unit type: ${type}`);
    return def;
  }
}
