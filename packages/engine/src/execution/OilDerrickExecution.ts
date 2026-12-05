// GrosFront: an oil derrick is a train station that sends oil trains (see
// TrainStationExecution and TrainStation: they pay more at every stop).
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { zRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { TrainStationExecution } from "./TrainStationExecution";

export class OilDerrickExecution implements Execution {
  private active: boolean = true;
  private game: Game;
  private stationCreated = false;

  constructor(private derrick: Unit) {}

  init(mg: Game, ticks: number): void {
    this.game = mg;
  }

  tick(ticks: number): void {
    if (!this.stationCreated) {
      this.createStation();
      this.stationCreated = true;
    }
    if (!this.derrick.isActive()) {
      this.active = false;
      return;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  private createStation(): void {
    const structures = this.game.nearbyUnits(
      this.derrick.tile()!,
      this.game.config().trainStationMaxRange(),
      [UnitType.City, UnitType.Port, UnitType.Factory, UnitType.OilDerrick],
    );

    this.game.addExecution(new TrainStationExecution(this.derrick, true));
    for (const { unit } of structures) {
      if (!unit.hasTrainStation()) {
        this.game.addExecution(new TrainStationExecution(unit));
      }
    }
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return OilDerrickExecutionSnapshot.write({
      active: this.active,
      initialized: this.game !== undefined,
      stationCreated: this.stationCreated,
      derrick: w.unit(this.derrick),
    });
  }

  restoreSnapshot(s: OilDerrickState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.game = r.game;
    this.stationCreated = s.stationCreated;
    this.derrick = r.unit(s.derrick);
  }
}

const OilDerrickStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  stationCreated: z.boolean(),
  derrick: zRef(),
});
type OilDerrickState = z.infer<typeof OilDerrickStateSchema>;

export const OilDerrickExecutionSnapshot = execSnapshotType({
  name: "OilDerrick",
  version: 1,
  schema: OilDerrickStateSchema,
  cls: () => OilDerrickExecution,
});
