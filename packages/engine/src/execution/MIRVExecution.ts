import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  MessageType,
  TerraNullius,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  SnapshotError,
  zInt,
  zNum,
  zPlayerRef,
  zRandom,
  zRef,
  zTile,
  zTiles,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { simpleHash } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { UniversalPathFinding } from "../pathfinding/PathFinder";
import {
  ParabolaUniversalPathFinder,
  getParabolaControlPoints,
} from "../pathfinding/PathFinder.Parabola";
import { PathStatus } from "../pathfinding/types";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import {
  ParabolaSchema,
  parabolaState,
  restoreParabola,
} from "../snapshot/PathfinderSnapshots";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { DistanceBasedBezierCurve } from "../utilities/Line";
import { NukeExecution } from "./NukeExecution";

// Nothing changes these after construction, so a snapshot must hold them as
// they are: they size the overlap grid restore builds.
const RANGE = 1500;
const MINIMUM_SPREAD = 55;
const WARHEAD_COUNT = 350;

export class MirvExecution implements Execution {
  private active = true;

  private mg: Game;

  private nuke: Unit | null = null;

  private range = RANGE;
  private rangeSquared = this.range * this.range;
  private minimumSpread = MINIMUM_SPREAD;
  private warheadCount = WARHEAD_COUNT;

  private static readonly MATH_SCALE = 100;
  private static readonly longFlightMult = 14;
  private static readonly longFlightLinearPercent = 10;
  private static readonly shortFlightMult = 10;

  private baseX: number;
  private baseY: number;
  private minX: number;
  private maxX: number;
  private minY: number;
  private maxY: number;

  private random: PseudoRandom;

  private pathFinder: ParabolaUniversalPathFinder;
  private fullPath: TileRef[] = [];
  private pathIndex = 0;

  private targetPlayer: Player | TerraNullius;

  private separateDst: TileRef;
  private spawnTile: TileRef;

  private speed: number = -1;

  private static readonly SATURATION_THRESHOLD = 1500;
  private consecutiveOverlapFailures = 0;
  private spatialGrid: Int32Array = new Int32Array(0);
  private gridWidth: number =
    Math.ceil((this.range * 2) / this.minimumSpread) + 2;

  private stagedTargets: TileRef[] = [];
  private warheadsSpawned = false;
  private warheadExecutions: NukeExecution[] = [];

  constructor(
    private player: Player,
    private dst: TileRef,
    private allowBetrayal: boolean = true,
  ) {}

  init(mg: Game, ticks: number): void {
    this.random = new PseudoRandom(mg.ticks() + simpleHash(this.player.id()));
    this.mg = mg;
    this.targetPlayer = this.mg.owner(this.dst);
    this.baseX = this.mg.x(this.dst);
    this.baseY = this.mg.y(this.dst);
    this.gridWidth = Math.ceil((this.range * 2) / this.minimumSpread) + 2;
    this.minX = Math.max(0, this.baseX - this.range);
    this.maxX = Math.min(this.mg.width() - 1, this.baseX + this.range);
    this.minY = Math.max(0, this.baseY - this.range);
    this.maxY = Math.min(this.mg.height() - 1, this.baseY + this.range);
    this.stagedTargets = [this.dst];
    this.spatialGrid = this.buildOverlapGrid(this.stagedTargets);
  }

  tick(ticks: number): void {
    if (this.nuke === null) {
      const spawn = this.player.canBuild(UnitType.MIRV, this.dst);
      if (spawn === false) {
        console.warn(`cannot build MIRV`);
        this.active = false;
        return;
      }
      if (!this.allowBetrayal) {
        const targetOwner = this.mg.owner(this.dst);
        if (
          targetOwner.isPlayer() &&
          this.player.isAlliedWith(targetOwner) &&
          !targetOwner.isTraitor() &&
          !targetOwner.isDisconnected()
        ) {
          this.mg.addUpdate({
            type: GameUpdateType.NukeLaunchBlocked,
            playerID: this.player.smallID(),
            tile: this.dst,
          });
          this.active = false;
          return;
        }
      }
      this.targetPlayer = this.mg.owner(this.dst);
      this.spawnTile = spawn;
      this.nuke = this.player.buildUnit(UnitType.MIRV, spawn, {
        targetTile: this.dst,
        targetPlayer: this.targetPlayer,
      });
      this.mg.recordMirvLaunch();
      this.mg.stats().bombLaunch(this.player, this.targetPlayer, UnitType.MIRV);

      // Betrayal on launch — only once the missile has actually spawned, so
      // a fizzled launch pays no diplomatic cost.
      if (this.targetPlayer.isPlayer()) {
        const alliance = this.player.allianceWith(this.targetPlayer);
        if (alliance !== null) {
          this.player.breakAlliance(alliance);
        }
        if (this.targetPlayer !== this.player) {
          this.targetPlayer.updateRelation(this.player, -100);
          this.player.updateRelation(this.targetPlayer, -100);
        }
      }
      const x = Math.floor((this.baseX + this.mg.x(this.nuke.tile())) / 2);
      const y = Math.max(0, this.baseY - 500) + 50;
      this.separateDst = this.mg.ref(x, y);

      this.speed = this.calculateDeterministicSpeed(
        this.spawnTile,
        this.separateDst,
      );
      this.pathFinder = UniversalPathFinding.Parabola(this.mg, {
        increment: this.speed,
      });

      let result = this.pathFinder.next(
        this.spawnTile,
        this.separateDst,
        this.speed,
      );
      while (result.status === PathStatus.NEXT) {
        this.fullPath.push(result.node);
        result = this.pathFinder.next(
          this.spawnTile,
          this.separateDst,
          this.speed,
        );
      }

      if (this.targetPlayer.isPlayer()) {
        this.mg.displayIncomingUnit(
          this.nuke.id(),
          "events_display.mirv_inbound_alarm",
          MessageType.MIRV_INBOUND,
          this.targetPlayer.id(),
        );
      }

      // after sending a nuke set the missilesilo on cooldown
      const silo = this.player
        .units(UnitType.MissileSilo)
        .find((silo) => silo.tile() === spawn);
      if (silo) {
        silo.launch();
      }
    }

    // make the MIRV inactive if it was destroyed or cancelled externally
    if (this.nuke !== null && !this.nuke.isActive()) {
      this.active = false;
      for (const warhead of this.warheadExecutions) {
        warhead.cancel();
      }
      this.warheadExecutions = [];
      return;
    }

    const remainingTicks = this.fullPath.length - this.pathIndex;

    // Stagger destination finding across ticks 20 down to 11 before separation
    if (remainingTicks <= 20 && remainingTicks > 10) {
      if (
        this.consecutiveOverlapFailures < MirvExecution.SATURATION_THRESHOLD &&
        this.stagedTargets.length < this.warheadCount
      ) {
        for (let attempt = 0; attempt < 100; attempt++) {
          if (this.stagedTargets.length >= this.warheadCount) break;

          const target = this.tryGenerateTarget();
          if (target) {
            this.stagedTargets.push(target);
            this.addToGrid(this.spatialGrid, target);
          }
          if (
            this.consecutiveOverlapFailures >=
            MirvExecution.SATURATION_THRESHOLD
          )
            break;
        }
      }
    }

    // At <= 10 ticks before separation, re-validate tile ownership, finalize targets, sort, and instantiate NukeExecutions for SAM detection
    if (remainingTicks <= 10 && !this.warheadsSpawned) {
      this.warheadsSpawned = true;
      // Compensate missed precomputing targets if remainingTicks started <15
      const extraAttempts = (10 - remainingTicks) * 50;
      this.finalizeDestinations(500 + extraAttempts);
      this.spawnWarheadsWithWait(remainingTicks);
    }

    if (this.pathIndex < this.fullPath.length) {
      this.nuke.move(this.fullPath[this.pathIndex++]);
    } else {
      this.separate();
      this.active = false;
      // Record stats
      this.mg.stats().bombLand(this.player, this.targetPlayer, UnitType.MIRV);
    }
  }

  private finalizeDestinations(additionalAttempts = 500): void {
    const countBefore = this.stagedTargets.length;
    // Re-check target tile ownership at tick 10
    this.stagedTargets = this.stagedTargets.filter((tile) => {
      if (tile === this.dst || this.mg.owner(tile) === this.targetPlayer) {
        return true;
      }
      this.removeFromGrid(tile);
      return false;
    });

    if (this.stagedTargets.length < countBefore) {
      this.consecutiveOverlapFailures = 0;
    }

    if (this.consecutiveOverlapFailures < MirvExecution.SATURATION_THRESHOLD) {
      // Top-up loop using specified attempt budget if targets were lost or not yet filled
      for (let attempt = 0; attempt < additionalAttempts; attempt++) {
        if (this.stagedTargets.length >= this.warheadCount) break;
        const target = this.tryGenerateTarget();
        if (target) {
          this.stagedTargets.push(target);
          this.addToGrid(this.spatialGrid, target);
        }
        if (
          this.consecutiveOverlapFailures >= MirvExecution.SATURATION_THRESHOLD
        ) {
          break;
        }
      }
    }

    // Sort in place
    this.stagedTargets.sort(
      (a, b) =>
        this.mg.manhattanDist(b, this.dst) - this.mg.manhattanDist(a, this.dst),
    );

    // We no longer need the spatial grid after targets are finalized,
    // and clearing it ensures the snapshot comparison tool doesn't complain about map insertion order
    // while also freeing the memory.
    this.spatialGrid = new Int32Array(0);
  }

  private spawnWarheadsWithWait(remainingTicks: number): void {
    if (this.nuke === null) return;

    const waitBase = Math.max(0, remainingTicks);
    const warheadSpeed = this.mg.config().nukeSpeed(UnitType.MIRVWarhead);
    for (const [i, dst] of this.stagedTargets.entries()) {
      let speedOffset = 4;
      if (i < 70) speedOffset = 0;
      else if (i < 140) speedOffset = 1;
      else if (i < 210) speedOffset = 2;
      else if (i < 280) speedOffset = 3;
      const execution = new NukeExecution(
        UnitType.MIRVWarhead,
        this.player,
        dst,
        this.separateDst,
        // order of extra speed assign does not matter, they all spawn at once.
        warheadSpeed + speedOffset,
        waitBase + this.random.nextInt(0, 15),
      );
      this.warheadExecutions.push(execution);
      this.mg.addExecution(execution);
    }
  }

  private separate() {
    if (this.nuke === null) {
      throw new Error("uninitialized");
    }

    this.nuke.delete(false);
  }

  private addToGrid(grid: Int32Array, tile: TileRef): void {
    const relX = this.mg.x(tile) - this.baseX + this.range;
    const relY = this.mg.y(tile) - this.baseY + this.range;
    const cx = Math.floor(relX / this.minimumSpread);
    const cy = Math.floor(relY / this.minimumSpread);
    if (cx < 0 || cx >= this.gridWidth || cy < 0 || cy >= this.gridWidth) {
      return;
    }
    const baseOffset = (cy * this.gridWidth + cx) * 2;

    for (let i = 0; i < 2; i++) {
      if (grid[baseOffset + i] === -1) {
        grid[baseOffset + i] = tile;
        return;
      }
    }
  }

  private removeFromGrid(tile: TileRef): void {
    if (this.spatialGrid.length === 0) return;
    const relX = this.mg.x(tile) - this.baseX + this.range;
    const relY = this.mg.y(tile) - this.baseY + this.range;
    const cx = Math.floor(relX / this.minimumSpread);
    const cy = Math.floor(relY / this.minimumSpread);
    if (cx < 0 || cx >= this.gridWidth || cy < 0 || cy >= this.gridWidth) {
      return;
    }
    const baseOffset = (cy * this.gridWidth + cx) * 2;

    if (this.spatialGrid[baseOffset] === tile) {
      this.spatialGrid[baseOffset] = this.spatialGrid[baseOffset + 1];
      this.spatialGrid[baseOffset + 1] = -1;
    } else if (this.spatialGrid[baseOffset + 1] === tile) {
      this.spatialGrid[baseOffset + 1] = -1;
    }
  }

  private buildOverlapGrid(taken: TileRef[]): Int32Array {
    const grid = new Int32Array(this.gridWidth * this.gridWidth * 2);
    grid.fill(-1);
    for (const t of taken) {
      this.addToGrid(grid, t);
    }
    return grid;
  }

  private tryGenerateTarget(): TileRef | undefined {
    if (this.consecutiveOverlapFailures >= MirvExecution.SATURATION_THRESHOLD) {
      return undefined;
    }

    for (let attempt = 0; attempt < 100; attempt++) {
      const r1 = this.random.next();
      const r2 = (r1 * 15485863) % 1;

      const x = this.minX + Math.floor(r1 * (this.maxX - this.minX + 1));
      const y = this.minY + Math.floor(r2 * (this.maxY - this.minY + 1));

      if ((x - this.baseX) ** 2 + (y - this.baseY) ** 2 > this.rangeSquared) {
        continue;
      }

      const tile = this.mg.ref(x, y);

      if (this.mg.owner(tile) !== this.targetPlayer) continue;
      if (!this.mg.isLand(tile) || this.mg.isImpassable(tile)) continue;

      if (this.isOverlapping(x, y)) {
        this.consecutiveOverlapFailures++;
        if (
          this.consecutiveOverlapFailures >= MirvExecution.SATURATION_THRESHOLD
        ) {
          return undefined;
        }
        continue;
      }

      this.consecutiveOverlapFailures = 0;
      return tile;
    }
  }

  private isOverlapping(x: number, y: number): boolean {
    const relX = x - this.baseX + this.range;
    const relY = y - this.baseY + this.range;
    const cx = Math.floor(relX / this.minimumSpread);
    const cy = Math.floor(relY / this.minimumSpread);

    if (cx < 0 || cx >= this.gridWidth || cy < 0 || cy >= this.gridWidth) {
      return true;
    }

    // The grid strictly allocates 2 slots per cell. A 55x55 cell can mathematically hold 3 targets
    // without violating the minimumSpread, but we restrict it to 2 to optimize memory and CPU.
    // If the target cell is already full, we must reject the target to prevent it from being
    // silently dropped by addToGrid, which would allow subsequent targets to overlap it.
    const targetCellOffset = (cy * this.gridWidth + cx) * 2;
    if (this.spatialGrid[targetCellOffset + 1] !== -1) {
      return true;
    }

    for (let gy = cy - 1; gy <= cy + 1; gy++) {
      if (gy < 0 || gy >= this.gridWidth) continue;
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        if (gx < 0 || gx >= this.gridWidth) continue;

        const baseOffset = (gy * this.gridWidth + gx) * 2;
        for (let i = 0; i < 2; i++) {
          const t = this.spatialGrid[baseOffset + i];
          if (t === -1) break;

          const dx = Math.abs(x - this.mg.x(t));
          if (dx < this.minimumSpread) {
            const dy = Math.abs(y - this.mg.y(t));
            if (dx + dy < this.minimumSpread) {
              return true;
            }
          }
        }
      }
    }

    return false;
  }

  owner(): Player {
    return this.player;
  }

  /** The MIRV this launch will spawn on its first tick, until it does. */
  public pendingBomb(): {
    owner: Player;
    tile: TileRef;
    type: UnitType.MIRV;
  } | null {
    if (!this.active || this.nuke !== null) return null;
    return { owner: this.player, tile: this.dst, type: UnitType.MIRV };
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  private calculateDeterministicSpeed(
    spawnTile: TileRef,
    separateDst: TileRef,
  ): number {
    // using base speed and uncapped curve, calculate ideal mirv flight ticks
    // prevents top of map shenanigans
    // Intentionally pass the clamped separateDst so timing matches the drawn physical arc exactly.
    const [iP0, iP1, iP2, iP3] = getParabolaControlPoints(
      this.mg,
      spawnTile,
      separateDst,
      { distanceBasedHeight: true, directionUp: true, ignoreMapBounds: true },
    );
    const idealMirvLength = DistanceBasedBezierCurve.getLength(
      iP0,
      iP1,
      iP2,
      iP3,
    );
    const baseSpeed = this.mg.config().nukeSpeed(UnitType.MIRV);

    // Math.sqrt and basic fractional division are IEEE-754 deterministic across all compliant JS engines.
    // Floating point compliant, is only used in idealMirvTicksInt which floors.
    // Kept as a const for engine optimization
    const idealMirvTicks = idealMirvLength / baseSpeed;

    const baseTicks = this.mg.config().mirvNormalizeTargetTicks();
    const baseTicksScaled = baseTicks * MirvExecution.MATH_SCALE;

    const idealMirvTicksInt = Math.floor(
      idealMirvTicks * MirvExecution.MATH_SCALE,
    );
    let targetMirvTicksInt = baseTicksScaled;

    // normalize towards baseTicks using sqrt heuristic to stay deterministic
    // Approximation of Math.pow, which is not guaranteed to be deterministic across engines
    if (idealMirvTicksInt > baseTicksScaled) {
      const diff = idealMirvTicksInt - baseTicksScaled;
      targetMirvTicksInt =
        baseTicksScaled +
        Math.floor(Math.sqrt(diff)) * MirvExecution.longFlightMult +
        Math.floor((diff * MirvExecution.longFlightLinearPercent) / 100);
    } else if (idealMirvTicksInt < baseTicksScaled) {
      const diff = baseTicksScaled - idealMirvTicksInt;
      targetMirvTicksInt =
        baseTicksScaled -
        Math.floor(Math.sqrt(diff)) * MirvExecution.shortFlightMult;
    }
    targetMirvTicksInt = Math.max(MirvExecution.MATH_SCALE, targetMirvTicksInt);

    const [aP0, aP1, aP2, aP3] = getParabolaControlPoints(
      this.mg,
      spawnTile,
      separateDst,
    );
    const actualMirvLength = DistanceBasedBezierCurve.getLength(
      aP0,
      aP1,
      aP2,
      aP3,
    );

    const actualMirvLengthInt = Math.round(actualMirvLength * 256);

    // Pure integer division: Math.floor((num + Math.floor(den / 2)) / den)
    // Ensures mathematically sound rounding entirely inside JS CPU integer domain
    const num = actualMirvLengthInt * MirvExecution.MATH_SCALE;
    const den = targetMirvTicksInt;
    const pureIntegerSpeedScaled = Math.floor(
      (num + Math.floor(den / 2)) / den,
    );
    // safe to use in Parabola since Parabola uses x256 scaled integers.
    return Math.max(1, pureIntegerSpeedScaled / 256);
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return MirvExecutionSnapshot.write({
      active: this.active,
      player: w.player(this.player),
      dst: this.dst,
      range: this.range,
      rangeSquared: this.rangeSquared,
      minimumSpread: this.minimumSpread,
      warheadCount: this.warheadCount,
      init:
        this.mg === undefined
          ? null
          : {
              random: w.random(this.random),
              targetPlayer: w.owner(this.targetPlayer),
              baseX: this.baseX,
              baseY: this.baseY,
            },
      nuke: w.unitOrNull(this.nuke),
      // Set together on the launch tick.
      launch:
        this.pathFinder === undefined
          ? null
          : {
              spawnTile: this.spawnTile,
              separateDst: this.separateDst,
              pathFinder: parabolaState(this.pathFinder),
            },
      speed: this.speed,
      fullPath: w.tiles(this.fullPath),
      pathIndex: this.pathIndex,
      stagedTargets: w.tiles(this.stagedTargets),
      warheadsSpawned: this.warheadsSpawned,
      warheadExecutions: this.warheadExecutions.map((e) => w.exec(e)),
      consecutiveOverlapFailures: this.consecutiveOverlapFailures,
      allowBetrayal: this.allowBetrayal,
    });
  }

  restoreSnapshot(s: MirvState, r: SnapshotReader): void {
    if (
      s.range !== RANGE ||
      s.rangeSquared !== RANGE * RANGE ||
      s.minimumSpread !== MINIMUM_SPREAD ||
      s.warheadCount !== WARHEAD_COUNT ||
      s.stagedTargets.length > WARHEAD_COUNT ||
      s.pathIndex < 0 ||
      s.pathIndex > s.fullPath.length ||
      (s.init !== null &&
        (s.init.baseX !== r.game.x(s.dst) || s.init.baseY !== r.game.y(s.dst)))
    ) {
      throw new SnapshotError("invalid MIRV state");
    }
    this.active = s.active;
    this.player = r.player(s.player);
    this.dst = s.dst;
    this.range = s.range;
    this.rangeSquared = s.rangeSquared;
    this.minimumSpread = s.minimumSpread;
    this.warheadCount = s.warheadCount;
    this.gridWidth = Math.ceil((this.range * 2) / this.minimumSpread) + 2;
    if (s.init !== null) {
      this.mg = r.game;
      this.random = r.random(s.init.random);
      this.targetPlayer = r.owner(s.init.targetPlayer);
      this.baseX = s.init.baseX;
      this.baseY = s.init.baseY;
      this.minX = Math.max(0, this.baseX - this.range);
      this.maxX = Math.min(this.mg.width() - 1, this.baseX + this.range);
      this.minY = Math.max(0, this.baseY - this.range);
      this.maxY = Math.min(this.mg.height() - 1, this.baseY + this.range);
    }
    this.nuke = r.unitOrNull(s.nuke);
    if (s.launch !== null) {
      this.spawnTile = s.launch.spawnTile;
      this.separateDst = s.launch.separateDst;
      this.pathFinder = restoreParabola(r.game, s.launch.pathFinder);
    }
    this.speed = s.speed;
    this.fullPath = Array.from(s.fullPath);
    this.pathIndex = s.pathIndex;
    this.stagedTargets = Array.from(s.stagedTargets);
    this.warheadsSpawned = s.warheadsSpawned;
    this.warheadExecutions = s.warheadExecutions.map((i) =>
      r.exec<NukeExecution>(i),
    );
    this.consecutiveOverlapFailures = s.consecutiveOverlapFailures;
    this.allowBetrayal = s.allowBetrayal ?? true;
    if (s.init === null || s.warheadsSpawned) {
      this.spatialGrid = new Int32Array(0);
    } else {
      this.spatialGrid = this.buildOverlapGrid(this.stagedTargets);
    }
  }
}

const MirvStateSchema = z.object({
  active: z.boolean(),
  player: zPlayerRef(),
  dst: zTile(),
  range: zInt(),
  rangeSquared: zInt(),
  minimumSpread: zInt(),
  warheadCount: zInt(),
  init: z
    .object({
      random: zRandom(),
      targetPlayer: zPlayerRef(),
      baseX: zInt(),
      baseY: zInt(),
    })
    .nullable(),
  nuke: zRef().nullable(),
  launch: z
    .object({
      spawnTile: zTile(),
      separateDst: zTile(),
      pathFinder: ParabolaSchema,
    })
    .nullable(),
  // Fractional: a x256-scaled integer over 256.
  speed: zNum(),
  fullPath: zTiles(),
  pathIndex: zInt(),
  stagedTargets: zTiles(),
  warheadsSpawned: z.boolean(),
  warheadExecutions: z.array(zRef()),
  consecutiveOverlapFailures: zInt().default(0),
  allowBetrayal: z.boolean().optional(),
});
type MirvState = z.infer<typeof MirvStateSchema>;

export const MirvExecutionSnapshot = execSnapshotType({
  name: "MIRV",
  version: 2,
  schema: MirvStateSchema,
  cls: () => MirvExecution,
  migrations: {
    1: (d) => ({
      ...d,
      consecutiveOverlapFailures: 0,
    }),
  },
});
