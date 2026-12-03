// GrosFront: a paratrooper plane takes troops from the nearest airport whose
// range covers the drop tile, flies straight there and drops them. They land
// and attack like a boat landing, minus a jump loss, and need no coast. A
// fighter that shoots the plane down kills every trooper on board.
import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  MessageType,
  TerraNullius,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  zFinite,
  zPlayerRef,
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
import { AttackExecution } from "./AttackExecution";

export class ParatrooperExecution implements Execution {
  private active = true;
  private mg: Game;
  private pathFinder: SteppingPathFinder<TileRef>;
  private plane: Unit | undefined;

  constructor(
    private attacker: Player,
    private dst: TileRef,
    private troops: number | null,
  ) {}

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.pathFinder = PathFinding.Air(mg);
    if (!mg.isValidRef(this.dst)) {
      this.active = false;
      return;
    }

    const target = mg.owner(this.dst);
    if (target === this.attacker) {
      this.active = false;
      return;
    }
    if (target.isPlayer() && !this.attacker.canAttackPlayer(target)) {
      this.active = false;
      return;
    }

    const config = mg.config();
    if (
      this.attacker.unitCount(UnitType.ParatrooperPlane) >=
      config.paratrooperMaxPlanes()
    ) {
      mg.displayMessage(
        "events_display.no_paratrooper_planes_available",
        MessageType.ATTACK_FAILED,
        this.attacker.id(),
        undefined,
        { max: config.paratrooperMaxPlanes() },
      );
      this.active = false;
      return;
    }

    const src = this.attacker.canBuild(UnitType.ParatrooperPlane, this.dst);
    if (src === false) {
      this.active = false;
      return;
    }

    const troops = Math.floor(
      Math.min(
        this.troops ?? config.boatAttackAmount(this.attacker, target),
        this.attacker.troops(),
      ),
    );
    if (troops <= 0) {
      this.active = false;
      return;
    }
    this.troops = troops;

    // buildUnit removes the troops from the attacker.
    this.plane = this.attacker.buildUnit(UnitType.ParatrooperPlane, src, {
      troops,
      targetTile: this.dst,
    });

    if (target.isPlayer()) {
      mg.displayIncomingUnit(
        this.plane.id(),
        "events_display.paratroopers_inbound",
        MessageType.NAVAL_INVASION_INBOUND,
        target.id(),
      );
    }
  }

  tick(ticks: number): void {
    if (!this.active || this.plane === undefined) {
      this.active = false;
      return;
    }
    // Shot down: the troops on board are lost.
    if (!this.plane.isActive()) {
      this.active = false;
      return;
    }

    const steps = this.mg.config().planeTilesPerTick();
    for (let i = 0; i < steps; i++) {
      const result = this.pathFinder.next(this.plane.tile(), this.dst);
      if (result.status === PathStatus.COMPLETE) {
        this.land();
        return;
      }
      if (result.status === PathStatus.NEXT) {
        this.plane.move(result.node);
      } else {
        this.attacker.addTroops(this.plane.troops());
        this.plane.delete(false);
        this.active = false;
        return;
      }
    }
  }

  private land(): void {
    const plane = this.plane!;
    this.active = false;
    const onBoard = plane.troops();
    plane.delete(false);

    const target: Player | TerraNullius = this.mg.owner(this.dst);
    // The tile became ours or a friend's while in the air: troops come home.
    if (
      target === this.attacker ||
      (target.isPlayer() && !this.attacker.canAttackPlayer(target))
    ) {
      this.attacker.addTroops(onBoard);
      return;
    }

    const landed = Math.floor(
      onBoard * (1 - this.mg.config().paratrooperLandingLoss()),
    );
    if (landed <= 0) return;
    this.attacker.conquer(this.dst);
    this.mg.addExecution(
      new AttackExecution(landed, this.attacker, target.id(), this.dst, false),
    );
  }

  isActive(): boolean {
    return this.active;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return ParatrooperExecutionSnapshot.write({
      active: this.active,
      pathFinder:
        this.mg === undefined ? null : airPathFinderState(this.pathFinder),
      plane: this.plane === undefined ? null : w.unit(this.plane),
      attacker: w.player(this.attacker),
      dst: this.dst,
      troops: this.troops,
    });
  }

  restoreSnapshot(s: ParatrooperState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.pathFinder !== null) {
      this.mg = r.game;
      this.pathFinder = restoreAirPathFinder(r.game, s.pathFinder);
    }
    this.plane = s.plane === null ? undefined : r.unit(s.plane);
    this.attacker = r.player(s.attacker);
    this.dst = s.dst;
    this.troops = s.troops;
  }
}

const ParatrooperStateSchema = z.object({
  active: z.boolean(),
  /** Null before init(). */
  pathFinder: AirPathFinderSchema.nullable(),
  plane: zRef().nullable(),
  attacker: zPlayerRef(),
  dst: zTile(),
  troops: zFinite().nullable(),
});
type ParatrooperState = z.infer<typeof ParatrooperStateSchema>;

export const ParatrooperExecutionSnapshot = execSnapshotType({
  name: "Paratrooper",
  version: 1,
  schema: ParatrooperStateSchema,
  cls: () => ParatrooperExecution,
});
