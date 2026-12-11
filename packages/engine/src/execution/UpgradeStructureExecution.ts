import { MAX_UPGRADE_AMOUNT } from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zNum,
  zPlayerRef,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export class UpgradeStructureExecution implements Execution {
  private structure: Unit | undefined;
  private cost: bigint;

  /** `allOrNothing`: buy no level unless the gold pays for all `amount`. */
  constructor(
    private player: Player,
    private unitId: number,
    private amount: number = 1,
    private allOrNothing = false,
  ) {}

  init(mg: Game, ticks: number): void {
    this.structure = mg.unit(this.unitId);
    if (this.structure && this.structure.owner() !== this.player) {
      console.warn(`structure not owned by player`);
      this.structure = undefined;
    }

    if (this.structure === undefined) {
      console.warn(`structure is undefined`);
      return;
    }

    if (this.allOrNothing) {
      // Each level costs what the next would after the ones before it
      const cost = mg.unitInfo(this.structure.type()).cost;
      let total = 0n;
      for (let i = 0; i < this.amount; i++) {
        total += cost(mg, this.player, i);
        if (total > this.player.gold()) return;
      }
    }

    for (let i = 0; i < this.amount; i++) {
      if (!this.player.canUpgradeUnit(this.structure)) {
        if (i === 0) {
          console.warn(
            `[UpgradeStructureExecution] unit type ${this.structure.type()} cannot be upgraded`,
          );
        }
        break;
      }
      this.player.upgradeUnit(this.structure);
    }
    return;
  }

  tick(ticks: number): void {
    return;
  }

  isActive(): boolean {
    return false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return UpgradeStructureExecutionSnapshot.write({
      structure: this.structure === undefined ? null : w.unit(this.structure),
      player: w.player(this.player),
      unitId: this.unitId,
      amount: this.amount,
      allOrNothing: this.allOrNothing,
    });
  }

  restoreSnapshot(s: UpgradeStructureState, r: SnapshotReader): void {
    if (s.structure !== null) this.structure = r.unit(s.structure);
    this.player = r.player(s.player);
    this.unitId = s.unitId;
    this.amount = s.amount;
    this.allOrNothing = s.allOrNothing;
  }
}

// cost is declared but never assigned, so there is nothing to store for it.
const UpgradeStructureStateSchema = z.object({
  structure: zRef().nullable(),
  player: zPlayerRef(),
  unitId: zNum(),
  amount: zInt().min(1).max(MAX_UPGRADE_AMOUNT),
  allOrNothing: z.boolean(),
});
type UpgradeStructureState = z.infer<typeof UpgradeStructureStateSchema>;

export const UpgradeStructureExecutionSnapshot = execSnapshotType({
  name: "UpgradeStructure",
  version: 2,
  schema: UpgradeStructureStateSchema,
  cls: () => UpgradeStructureExecution,
  migrations: {
    1: (d) => ({ ...d, allOrNothing: false }),
  },
});
