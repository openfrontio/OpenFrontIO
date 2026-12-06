// GrosFront: a cargo plane flies straight from one airport to another. On
// arrival both owners are paid. An enemy fighter that catches it hijacks it:
// the plane then flies to the nearest airport of the fighter's owner, who is
// the only one paid.
import { TileRef } from "@openfront/engine-api/game/GameMap";
import { MessageType, UnitType } from "@openfront/engine-api/game/GameTypes";
import { renderNumber } from "@openfront/engine-lib/Format";
import {
  zInt,
  zPlayerRef,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { PathFinding } from "../pathfinding/PathFinder";
import { PathStatus, SteppingPathFinder } from "../pathfinding/types";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import {
  AirPathFinderSchema,
  airPathFinderState,
  restoreAirPathFinder,
} from "../snapshot/PathfinderSnapshots";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export class CargoPlaneExecution implements Execution {
  private active = true;
  private mg: Game;
  private pathFinder: SteppingPathFinder<TileRef>;
  private plane: Unit | undefined;
  private tilesTraveled = 0;
  /** Set once an enemy fighter has taken the plane over. */
  private hijacker: Player | null = null;

  constructor(
    private origOwner: Player,
    private srcAirport: Unit,
    private dstAirport: Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.pathFinder = PathFinding.Air(mg);
  }

  tick(ticks: number): void {
    if (this.plane === undefined) {
      if (!this.srcAirport.isActive()) {
        this.active = false;
        return;
      }
      this.plane = this.origOwner.buildUnit(
        UnitType.CargoPlane,
        this.srcAirport.tile(),
        { targetUnit: this.dstAirport },
      );
    }

    if (!this.plane.isActive()) {
      this.active = false;
      return;
    }

    // A fighter took the plane over (FighterJetExecution): send it to the
    // hijacker's nearest airport.
    if (this.hijacker === null && this.plane.owner() !== this.origOwner) {
      this.hijacker = this.plane.owner() as Player;
      this.mg.displayMessage(
        "events_display.cargo_plane_hijacked",
        MessageType.UNIT_DESTROYED,
        this.origOwner.id(),
        undefined,
        { name: this.hijacker.displayName() },
        this.plane.id(),
        this.hijacker.id(),
      );
      const home = this.nearestAirportOf(this.hijacker);
      if (home === null) {
        this.plane.delete(false);
        this.active = false;
        return;
      }
      this.dstAirport = home;
    }

    if (this.hijacker !== null) {
      if (this.plane.owner() !== this.hijacker || !this.dstAirport.isActive()) {
        const home = this.nearestAirportOf(this.plane.owner() as Player);
        if (home === null) {
          this.plane.delete(false);
          this.active = false;
          return;
        }
        this.hijacker = this.plane.owner() as Player;
        this.dstAirport = home;
      }
    } else {
      const dstOwner = this.dstAirport.owner();
      if (
        !this.dstAirport.isActive() ||
        dstOwner === this.origOwner ||
        !this.origOwner.canTrade(dstOwner)
      ) {
        this.plane.delete(false);
        this.active = false;
        return;
      }
    }

    const dst = this.dstAirport.tile();
    const steps = this.mg.config().planeTilesPerTick();
    for (let i = 0; i < steps; i++) {
      const result = this.pathFinder.next(this.plane.tile(), dst);
      if (result.status === PathStatus.COMPLETE) {
        this.complete();
        return;
      }
      if (result.status === PathStatus.NEXT) {
        this.plane.move(result.node);
        this.tilesTraveled++;
      } else {
        this.plane.delete(false);
        this.active = false;
        return;
      }
    }
  }

  /** The finished airport of `owner` closest to the plane. */
  private nearestAirportOf(owner: Player): Unit | null {
    const from = this.plane!.tile();
    let best: Unit | null = null;
    let bestDist = Infinity;
    for (const a of owner.units(UnitType.Airport)) {
      if (!a.isActive() || a.isUnderConstruction()) continue;
      const d = this.mg.euclideanDistSquared(from, a.tile());
      if (
        d < bestDist ||
        (d === bestDist && best !== null && a.id() < best.id())
      ) {
        best = a;
        bestDist = d;
      }
    }
    return best;
  }

  private complete(): void {
    this.active = false;
    this.plane!.delete(false);
    if (this.hijacker !== null) {
      const stolen = this.mg
        .config()
        .cargoPlaneGold(this.tilesTraveled, this.hijacker);
      this.hijacker.addGold(stolen, this.dstAirport.tile());
      this.hijacker.addPiracyGold(stolen);
      this.mg.displayMessage(
        "events_display.received_gold_from_hijacked_plane",
        MessageType.CAPTURED_ENEMY_UNIT,
        this.hijacker.id(),
        stolen,
        { gold: renderNumber(stolen), name: this.origOwner.displayName() },
        undefined,
        this.origOwner.id(),
      );
      return;
    }
    const gold = this.mg
      .config()
      .cargoPlaneGold(this.tilesTraveled, this.origOwner);
    const dstOwner = this.dstAirport.owner();
    this.origOwner.addGold(gold, this.srcAirport.tile());
    dstOwner.addGold(gold, this.dstAirport.tile());
    this.origOwner.addTradeGold(gold);
    dstOwner.addTradeGold(gold);
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return CargoPlaneExecutionSnapshot.write({
      active: this.active,
      pathFinder:
        this.mg === undefined ? null : airPathFinderState(this.pathFinder),
      plane: this.plane === undefined ? null : w.unit(this.plane),
      tilesTraveled: this.tilesTraveled,
      hijacker: this.hijacker === null ? null : w.player(this.hijacker),
      origOwner: w.player(this.origOwner),
      srcAirport: w.unit(this.srcAirport),
      dstAirport: w.unit(this.dstAirport),
    });
  }

  restoreSnapshot(s: CargoPlaneState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.pathFinder !== null) {
      this.mg = r.game;
      this.pathFinder = restoreAirPathFinder(r.game, s.pathFinder);
    }
    this.plane = s.plane === null ? undefined : r.unit(s.plane);
    this.tilesTraveled = s.tilesTraveled;
    this.hijacker = s.hijacker === null ? null : r.player(s.hijacker);
    this.origOwner = r.player(s.origOwner);
    this.srcAirport = r.unit(s.srcAirport);
    this.dstAirport = r.unit(s.dstAirport);
  }
}

const CargoPlaneStateSchema = z.object({
  active: z.boolean(),
  /** Null before init(). */
  pathFinder: AirPathFinderSchema.nullable(),
  plane: zRef().nullable(),
  tilesTraveled: zInt(),
  hijacker: zPlayerRef().nullable(),
  origOwner: zPlayerRef(),
  srcAirport: zRef(),
  dstAirport: zRef(),
});
type CargoPlaneState = z.infer<typeof CargoPlaneStateSchema>;

export const CargoPlaneExecutionSnapshot = execSnapshotType({
  name: "CargoPlane",
  version: 2,
  schema: CargoPlaneStateSchema,
  cls: () => CargoPlaneExecution,
  migrations: {
    1: (d) => ({ ...d, hijacker: null }),
  },
});
