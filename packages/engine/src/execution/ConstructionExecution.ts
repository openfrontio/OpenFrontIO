import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  MAX_UPGRADE_AMOUNT,
  Structures,
  Tick,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { wouldNukeBreakAlliance } from "@openfront/engine-lib/execution/NukeAlliance";
import {
  zInt,
  zPlayerRef,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { UnitTypeSchema } from "../snapshot/CommonSchemas";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { CityExecution } from "./CityExecution";
import { DefensePostExecution } from "./DefensePostExecution";
import { FactoryExecution } from "./FactoryExecution";
import { MirvExecution } from "./MIRVExecution";
import { MissileSiloExecution } from "./MissileSiloExecution";
import { NukeExecution } from "./NukeExecution";
import { PortExecution } from "./PortExecution";
import { SAMLauncherExecution } from "./SAMLauncherExecution";
import { WarshipExecution } from "./WarshipExecution";

/**
 * The execution that runs a finished structure: what construction adds when
 * it completes, and what the scenario editor's finalize gives the structures
 * it placed.
 */
export function structureExecution(structure: Unit): Execution {
  switch (structure.type()) {
    case UnitType.Port:
      return new PortExecution(structure);
    case UnitType.MissileSilo:
      return new MissileSiloExecution(structure);
    case UnitType.DefensePost:
      return new DefensePostExecution(structure);
    case UnitType.SAMLauncher:
      return new SAMLauncherExecution(structure.owner(), null, structure);
    case UnitType.City:
      return new CityExecution(structure);
    case UnitType.Factory:
      return new FactoryExecution(structure);
    default:
      throw new Error(`${structure.type()} is not a structure`);
  }
}

export class ConstructionExecution implements Execution {
  private structure: Unit | null = null;
  private active: boolean = true;
  private mg: Game;

  private ticksUntilComplete: Tick;

  constructor(
    private player: Player,
    private constructionType: UnitType,
    private tile: TileRef,
    private rocketDirectionUp?: boolean,
    private amount?: number,
    private allowBetrayal?: boolean,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;

    if (this.mg.config().isUnitDisabled(this.constructionType)) {
      console.warn(
        `cannot build construction ${this.constructionType} because it is disabled`,
      );
      this.active = false;
      return;
    }

    if (!this.mg.isValidRef(this.tile)) {
      console.warn(`cannot build construction invalid tile ${this.tile}`);
      this.active = false;
      return;
    }
  }

  tick(ticks: number): void {
    if (this.structure === null) {
      const info = this.mg.unitInfo(this.constructionType);
      // For non-structure units (nukes/warship), charge once and delegate to specialized executions.
      const isStructure = Structures.has(this.constructionType);
      if (!isStructure) {
        // Defer validation and gold deduction to the specific execution
        this.completeConstruction();
        this.active = false;
        return;
      }

      // Structures: build real unit and mark under construction
      const spawnTile = this.player.canBuild(this.constructionType, this.tile);
      if (spawnTile === false) {
        console.warn(`cannot build ${this.constructionType}`);
        this.active = false;
        return;
      }
      this.structure = this.player.buildUnit(
        this.constructionType,
        spawnTile,
        {},
      );
      const duration = info.constructionDuration ?? 0;
      if (this.constructionType === UnitType.Throne) {
        // Resolve throne progress with the holder after this tick's combat.
        this.structure.setUnderConstruction(true, ticks + duration);
        this.active = false;
        return;
      }
      if (duration > 0) {
        this.structure.setUnderConstruction(true);
        this.ticksUntilComplete = duration;
        return;
      }
      // No construction time
      this.completeConstruction();
      this.active = false;
      return;
    }

    // Older snapshots can still have a pending throne construction here.
    if (
      this.constructionType === UnitType.Throne ||
      !this.structure.isActive()
    ) {
      this.active = false;
      return;
    }

    if (this.player !== this.structure.owner()) {
      this.player = this.structure.owner();
    }

    if (this.ticksUntilComplete === 0) {
      this.player = this.structure.owner();
      this.completeConstruction();
      this.active = false;
      return;
    }
    this.ticksUntilComplete--;
  }

  private isBulkNukeBetrayalBlocked(
    nukeType: UnitType.AtomBomb | UnitType.HydrogenBomb,
  ): boolean {
    if (this.player.canBuild(nukeType, this.tile) === false) {
      return false;
    }
    const loyalAllyIds = new Set(
      this.player
        .allies()
        .filter((a) => !a.isTraitor() && !a.isDisconnected())
        .map((a) => a.smallID()),
    );
    if (loyalAllyIds.size === 0) return false;
    const blocked = wouldNukeBreakAlliance({
      game: this.mg,
      targetTile: this.tile,
      magnitude: this.mg.config().nukeMagnitudes(nukeType),
      allySmallIds: loyalAllyIds,
      threshold: this.mg.config().nukeAllianceBreakThreshold(nukeType),
    });
    if (blocked) {
      this.mg.addUpdate({
        type: GameUpdateType.NukeLaunchBlocked,
        playerID: this.player.smallID(),
        tile: this.tile,
      });
    }
    return blocked;
  }

  private completeConstruction() {
    if (this.structure) {
      this.structure.setUnderConstruction(false);
    }
    const player = this.player;
    switch (this.constructionType) {
      case UnitType.AtomBomb:
      case UnitType.HydrogenBomb: {
        const count = this.amount ?? 1;
        if (
          count > 1 &&
          this.allowBetrayal === false &&
          this.isBulkNukeBetrayalBlocked(this.constructionType)
        ) {
          break;
        }
        for (let i = 0; i < count; i++) {
          // NukeExecution staggers same-tick launches per silo itself.
          this.mg.addExecution(
            new NukeExecution(
              this.constructionType,
              player,
              this.tile,
              null,
              -1,
              0,
              this.rocketDirectionUp,
              false,
              this.allowBetrayal,
            ),
          );
        }
        break;
      }
      case UnitType.MIRV:
        this.mg.addExecution(
          new MirvExecution(player, this.tile, this.allowBetrayal),
        );
        break;
      case UnitType.Warship:
        this.mg.addExecution(
          new WarshipExecution({ owner: player, patrolTile: this.tile }),
        );
        break;
      case UnitType.Port:
      case UnitType.MissileSilo:
      case UnitType.DefensePost:
      case UnitType.SAMLauncher:
      case UnitType.City:
      case UnitType.Factory:
        this.mg.addExecution(structureExecution(this.structure!));
        break;
      default:
        console.warn(
          `unit type ${this.constructionType} cannot be constructed`,
        );
        break;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return ConstructionExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      player: w.player(this.player),
      constructionType: this.constructionType,
      tile: this.tile,
      rocketDirectionUp: this.rocketDirectionUp,
      amount: this.amount,
      allowBetrayal: this.allowBetrayal,
      structure: w.unitOrNull(this.structure),
      ticksUntilComplete: this.ticksUntilComplete,
    });
  }

  restoreSnapshot(s: ConstructionState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.player = r.player(s.player);
    this.constructionType = s.constructionType;
    this.tile = s.tile;
    this.rocketDirectionUp = s.rocketDirectionUp;
    this.amount = s.amount;
    this.allowBetrayal = s.allowBetrayal;
    this.structure = r.unitOrNull(s.structure);
    this.ticksUntilComplete = s.ticksUntilComplete as Tick;
  }
}

const ConstructionStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  player: zPlayerRef(),
  constructionType: UnitTypeSchema,
  // Validated in init, so a pending execution may hold any number.
  tile: zInt(),
  rocketDirectionUp: z.boolean().optional(),
  // As BuildUnitIntentSchema bounds it: a bomb build launches this many.
  amount: zInt().min(1).max(MAX_UPGRADE_AMOUNT).optional(),
  allowBetrayal: z.boolean().optional(),
  structure: zRef().nullable(),
  // Unset until a structure with a build time is placed.
  ticksUntilComplete: zInt().optional(),
});
type ConstructionState = z.infer<typeof ConstructionStateSchema>;

export const ConstructionExecutionSnapshot = execSnapshotType({
  name: "Construction",
  version: 1,
  schema: ConstructionStateSchema,
  cls: () => ConstructionExecution,
});
