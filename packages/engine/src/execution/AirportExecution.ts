// GrosFront: an airport launches cargo planes on its own, like a port launches
// trade ships, but only toward airports inside its range (which grows with its
// level). Paratroopers and fighters are launched by their own intents.
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  zInt,
  zRandom,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { CargoPlaneExecution } from "./CargoPlaneExecution";

export interface WeightedAirport {
  airport: Unit;
  weight: number;
}

export class AirportExecution implements Execution {
  private active = true;
  private mg: Game;
  private random: PseudoRandom;
  private checkOffset: number;
  private cargoPlaneSpawnRejections = 0;

  constructor(private airport: Unit) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.random = new PseudoRandom(mg.ticks());
    this.checkOffset = mg.ticks() % 10;
  }

  tick(ticks: number): void {
    if (!this.airport.isActive()) {
      this.active = false;
      return;
    }
    if (this.airport.isUnderConstruction()) return;
    if ((this.mg.ticks() + this.checkOffset) % 10 !== 0) return;
    if (!this.shouldSpawnCargoPlane()) return;

    const destination = this.pickTradingAirport(this.tradingAirports());
    if (destination === null) return;

    this.mg.addExecution(
      new CargoPlaneExecution(this.airport.owner(), this.airport, destination),
    );
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  shouldSpawnCargoPlane(): boolean {
    const numPlanes = this.mg.unitCount(UnitType.CargoPlane);
    for (let i = 0; i < this.airport.level(); i++) {
      const rate = this.mg
        .config()
        .cargoPlaneSpawnRate(this.cargoPlaneSpawnRejections, numPlanes);
      if (this.random.chance(rate)) {
        this.cargoPlaneSpawnRejections = 0;
        return true;
      }
      this.cargoPlaneSpawnRejections++;
    }
    return false;
  }

  /** Other players' finished airports inside this airport's range. */
  tradingAirports(): WeightedAirport[] {
    const owner = this.airport.owner();
    const range = this.mg.config().airportRange(this.airport.level());
    const rangeSq = range * range;
    return this.mg
      .players()
      .filter((p) => p !== owner && p.canTrade(owner))
      .flatMap((p) => p.units(UnitType.Airport))
      .filter(
        (a) =>
          a.isActive() &&
          !a.isUnderConstruction() &&
          this.mg.euclideanDistSquared(this.airport.tile(), a.tile()) <=
            rangeSq,
      )
      .sort((a, b) => a.id() - b.id())
      .map((a) => ({
        airport: a,
        weight: a.level() * (owner.isFriendly(a.owner()) ? 2 : 1),
      }));
  }

  pickTradingAirport(airports: WeightedAirport[]): Unit | null {
    let total = 0;
    for (const { weight } of airports) total += weight;
    if (total === 0) return null;
    let roll = this.random.nextInt(0, total);
    for (const { airport, weight } of airports) {
      if (roll < weight) return airport;
      roll -= weight;
    }
    throw new Error("unreachable: roll exceeded total weight");
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return AirportExecutionSnapshot.write({
      active: this.active,
      airport: w.unit(this.airport),
      init:
        this.mg !== undefined
          ? { random: w.random(this.random), checkOffset: this.checkOffset }
          : null,
      cargoPlaneSpawnRejections: this.cargoPlaneSpawnRejections,
    });
  }

  restoreSnapshot(s: AirportState, r: SnapshotReader): void {
    this.active = s.active;
    this.airport = r.unit(s.airport);
    if (s.init !== null) {
      this.mg = r.game;
      this.random = r.random(s.init.random);
      this.checkOffset = s.init.checkOffset;
    }
    this.cargoPlaneSpawnRejections = s.cargoPlaneSpawnRejections;
  }
}

const AirportStateSchema = z.object({
  active: z.boolean(),
  airport: zRef(),
  // Set by init.
  init: z.object({ random: zRandom(), checkOffset: zInt() }).nullable(),
  cargoPlaneSpawnRejections: zInt(),
});
type AirportState = z.infer<typeof AirportStateSchema>;

export const AirportExecutionSnapshot = execSnapshotType({
  name: "Airport",
  version: 1,
  schema: AirportStateSchema,
  cls: () => AirportExecution,
});
