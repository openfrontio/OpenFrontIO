// GrosFront: a fighter jet takes off from an airport, patrols around its patrol
// tile (moved with the warship "move" intent, kept inside airport range) and
// shoots down enemy paratrooper planes and hijacks enemy cargo planes (see
// CargoPlaneExecution). Without any airport left it
// has nowhere to land and crashes.
import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  zInt,
  zPlayerRef,
  zRandom,
  zRef,
  zTile,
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

/** Radius (tiles) of the loop a fighter flies around its patrol tile. */
const PATROL_RADIUS = 25;
/** A fighter flies this many tiles per tick more than the planes it hunts. */
const FIGHTER_EXTRA_SPEED = 1;
/** Distance (tiles) from which a fighter can shoot its target. */
const FIRE_DISTANCE = 6;

export class FighterJetExecution implements Execution {
  private active = true;
  private mg: Game;
  private random: PseudoRandom;
  private pathFinder: SteppingPathFinder<TileRef>;
  private fighter: Unit | undefined;
  private waypoint: TileRef | null = null;
  private lastShotTick = -1_000_000;

  constructor(
    private owner: Player,
    private patrolTile: TileRef,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.random = new PseudoRandom(mg.ticks() + this.patrolTile);
    this.pathFinder = PathFinding.Air(mg);
    const spawn = this.owner.canBuild(UnitType.FighterJet, this.patrolTile);
    if (spawn === false) {
      this.active = false;
      return;
    }
    this.fighter = this.owner.buildUnit(UnitType.FighterJet, spawn, {
      patrolTile: this.patrolTile,
    });
  }

  tick(ticks: number): void {
    const fighter = this.fighter;
    if (fighter === undefined || !fighter.isActive()) {
      this.active = false;
      return;
    }
    // Nowhere left to land: the fighter crashes.
    if (fighter.owner().units(UnitType.Airport).length === 0) {
      fighter.delete(true);
      this.active = false;
      return;
    }

    const speed = this.mg.config().planeTilesPerTick() + FIGHTER_EXTRA_SPEED;
    const target = this.findTarget(fighter);
    if (target !== null) {
      this.waypoint = null;
      this.fly(fighter, target.tile(), speed);
      const close =
        this.mg.euclideanDistSquared(fighter.tile(), target.tile()) <=
        FIRE_DISTANCE * FIRE_DISTANCE;
      if (close && target.type() === UnitType.CargoPlane) {
        // Hijack: the plane changes sides and flies to our nearest airport.
        fighter.owner().captureUnit(target);
      } else if (
        close &&
        ticks - this.lastShotTick >= this.mg.config().fighterAttackRate()
      ) {
        this.lastShotTick = ticks;
        target.modifyHealth(-this.mg.config().fighterDamage(), fighter.owner());
      }
      return;
    }

    if (this.waypoint === null || fighter.tile() === this.waypoint) {
      this.waypoint = this.nextWaypoint(
        fighter.warshipState().patrolTile ?? this.patrolTile,
      );
    }
    this.fly(fighter, this.waypoint, speed - 1);
  }

  /** Nearest enemy plane in range; paratroopers before cargo planes. */
  private findTarget(fighter: Unit): Unit | null {
    const me = fighter.owner();
    const candidates = this.mg
      .nearbyUnits(
        fighter.tile(),
        this.mg.config().fighterRange(),
        [UnitType.ParatrooperPlane, UnitType.CargoPlane],
        ({ unit }) =>
          unit.owner() !== me && !me.isFriendly(unit.owner() as Player),
      )
      .sort((a, b) => {
        const pa = a.unit.type() === UnitType.ParatrooperPlane ? 0 : 1;
        const pb = b.unit.type() === UnitType.ParatrooperPlane ? 0 : 1;
        if (pa !== pb) return pa - pb;
        if (a.distSquared !== b.distSquared) {
          return a.distSquared - b.distSquared;
        }
        return a.unit.id() - b.unit.id();
      });
    return candidates[0]?.unit ?? null;
  }

  private nextWaypoint(center: TileRef): TileRef {
    const cx = this.mg.x(center);
    const cy = this.mg.y(center);
    const x = Math.min(
      this.mg.width() - 1,
      Math.max(0, cx + this.random.nextInt(-PATROL_RADIUS, PATROL_RADIUS + 1)),
    );
    const y = Math.min(
      this.mg.height() - 1,
      Math.max(0, cy + this.random.nextInt(-PATROL_RADIUS, PATROL_RADIUS + 1)),
    );
    return this.mg.ref(x, y);
  }

  private fly(fighter: Unit, dst: TileRef, steps: number): void {
    for (let i = 0; i < steps; i++) {
      if (fighter.tile() === dst) return;
      const result = this.pathFinder.next(fighter.tile(), dst);
      if (result.status !== PathStatus.NEXT) return;
      fighter.move(result.node);
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return FighterJetExecutionSnapshot.write({
      active: this.active,
      owner: w.player(this.owner),
      patrolTile: this.patrolTile,
      init:
        this.mg === undefined
          ? null
          : {
              random: w.random(this.random),
              pathFinder: airPathFinderState(this.pathFinder),
            },
      fighter: this.fighter === undefined ? null : w.unit(this.fighter),
      waypoint: this.waypoint,
      lastShotTick: this.lastShotTick,
    });
  }

  restoreSnapshot(s: FighterJetState, r: SnapshotReader): void {
    this.active = s.active;
    this.owner = r.player(s.owner);
    this.patrolTile = s.patrolTile;
    if (s.init !== null) {
      this.mg = r.game;
      this.random = r.random(s.init.random);
      this.pathFinder = restoreAirPathFinder(r.game, s.init.pathFinder);
    }
    this.fighter = s.fighter === null ? undefined : r.unit(s.fighter);
    this.waypoint = s.waypoint;
    this.lastShotTick = s.lastShotTick;
  }
}

const FighterJetStateSchema = z.object({
  active: z.boolean(),
  owner: zPlayerRef(),
  patrolTile: zTile(),
  init: z
    .object({ random: zRandom(), pathFinder: AirPathFinderSchema })
    .nullable(),
  fighter: zRef().nullable(),
  waypoint: zTile().nullable(),
  lastShotTick: zInt(),
});
type FighterJetState = z.infer<typeof FighterJetStateSchema>;

export const FighterJetExecutionSnapshot = execSnapshotType({
  name: "FighterJet",
  version: 1,
  schema: FighterJetStateSchema,
  cls: () => FighterJetExecution,
});
