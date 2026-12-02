import {
  CrowdControlGameEffect,
  CrowdControlGameEffects,
} from "@openfront/engine-api/Schemas";
import { zPlayerRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { assertNever } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Execution, Game, Player } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export const CROWD_CONTROL_GIFT_GOLD_MIN = 50_000n;

export class CrowdControlExecution implements Execution {
  constructor(
    private player: Player,
    private effect: CrowdControlGameEffect,
  ) {}

  init(mg: Game, ticks: number): void {
    if (mg.config().gameConfig().crowdControl !== true) {
      console.warn(`crowd_control intent in a game without crowdControl`);
      return;
    }
    if (!this.player.isAlive()) return;

    switch (this.effect) {
      case "gift_gold": {
        const quarter = this.player.gold() / 4n;
        this.player.addGold(
          quarter > CROWD_CONTROL_GIFT_GOLD_MIN
            ? quarter
            : CROWD_CONTROL_GIFT_GOLD_MIN,
        );
        break;
      }
      case "tax_gold":
        this.player.removeGold(this.player.gold() / 4n);
        break;
      case "reinforcements": {
        const room = mg.config().maxTroops(this.player) - this.player.troops();
        const added = Math.min(Math.floor(this.player.troops() / 4), room);
        if (added > 0) this.player.addTroops(added);
        break;
      }
      case "plague":
        this.player.removeTroops(Math.floor(this.player.troops() / 4));
        break;
      default:
        assertNever(this.effect);
    }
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
    return CrowdControlExecutionSnapshot.write({
      player: w.player(this.player),
      effect: this.effect,
    });
  }

  restoreSnapshot(s: CrowdControlState, r: SnapshotReader): void {
    this.player = r.player(s.player);
    this.effect = s.effect;
  }
}

const CrowdControlStateSchema = z.object({
  player: zPlayerRef(),
  effect: z.enum(CrowdControlGameEffects),
});
type CrowdControlState = z.infer<typeof CrowdControlStateSchema>;

export const CrowdControlExecutionSnapshot = execSnapshotType({
  name: "CrowdControl",
  version: 1,
  schema: CrowdControlStateSchema,
  cls: () => CrowdControlExecution,
});
