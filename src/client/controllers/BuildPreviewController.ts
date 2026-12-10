/**
 * BuildPreviewController — build-ghost state machine + click-to-build flow.
 *
 * All rendering for the build ghost (outline, range circle, rail snap,
 * crosshair) lives in the WebGL renderer. This controller owns the state:
 * it queries buildables for the cursor tile, tracks whether the placement
 * is valid, and pushes preview data straight to the WebGL view.
 */

import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  BuildableUnit,
  bulkCost,
  Cell,
  GameMapSize,
  GameMapId,
  PlayerBuildableUnitType,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import {
  classifyNukeAllianceWarning,
  listNukeBreakAlliance,
} from "@openfront/engine-lib/execution/NukeAlliance";
import {
  isThronePlacementTile,
  THRONE_COST,
} from "@openfront/engine-lib/game/KingOfTheHill";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import {
  CloseRadialMenuEvent,
  OpenRadialMenuEvent,
} from "../hud/layers/RadialMenu";
import {
  ConfirmGhostStructureEvent,
  DismissHoveredThroneEvent,
  MouseMoveEvent,
  MouseUpEvent,
  PlaceHoveredThroneEvent,
  TouchGhostPlacementDragStartEvent,
  TouchGhostPlacementEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
  ToggleStructureEvent,
} from "../InputHandler";
import type { MapRenderer } from "../render/gl";
import { structureIconSizePx } from "../render/gl/utils/BuildPreviewGeometry";
import { renderDpr } from "../render/gl/utils/Dpr";
import {
  buildNukeTrajectory,
  type SAMInfo,
} from "../render/gl/utils/NukeTrajectory";
import type { GhostPreviewData, RangeWarning } from "../render/types";
import { TransformHandler } from "../TransformHandler";
import {
  BuildUnitIntentEvent,
  SendUpgradeStructureIntentEvent,
} from "../Transport";
import { UIState } from "../UIState";
import { UserSettings } from "../UserSettings";
import { thronePlacementWarning } from "../utilities/ThronePlacementWarning";
import { showToast, translateText } from "../Utils";
import { GameView } from "../view";

/** True for nuke types (AtomBomb, HydrogenBomb): ghost is preserved after placement so user can place multiple or keep selection (Enter/key confirm). */
export function shouldPreserveGhostAfterBuild(unitType: UnitType): boolean {
  return unitType === UnitType.AtomBomb || unitType === UnitType.HydrogenBomb;
}

function requiresMissileSilo(unitType: UnitType | null | undefined): boolean {
  return (
    unitType === UnitType.AtomBomb ||
    unitType === UnitType.HydrogenBomb ||
    unitType === UnitType.MIRV
  );
}

// tSamIntercept value used to flag an untargetable (impassable) destination:
// draws the red X marker essentially at the destination while leaving the
// visible line unchanged (1.0 would mean "no marker").
const T_BLOCKED_DST = 0.9999;
const TOUCH_CONFIRM_DISTANCE_PX = 32;
const CLICK_JITTER_TOLERANCE_PX = 8;

/**
 * Whether a SAM belongs in the nuke trajectory preview's threat set.
 * Mirrors SAMLauncherExecution: a SAM ignores a nuke whose owner it's
 * friendly with (same team OR allied).
 * Teammates are excluded unconditionally — a strike can break an alliance
 * but never a team relationship, so a teammate's SAM never engages.
 * Allied SAMs are excluded unless the strike would betray that ally — the
 * alliance breaks at launch, so their SAMs will engage the nuke.
 * (Own SAMs never threaten; the caller filters those out first.)
 */
export function samThreatensNukePreview(
  samOwnerSmallId: number,
  teammateSmallIds: ReadonlySet<number>,
  allySmallIds: ReadonlySet<number>,
  betrayedSmallIds: ReadonlySet<number>,
): boolean {
  if (teammateSmallIds.has(samOwnerSmallId)) return false;
  return (
    !allySmallIds.has(samOwnerSmallId) || betrayedSmallIds.has(samOwnerSmallId)
  );
}

interface NukeTrajectoryStatic {
  srcX: number;
  srcY: number;
  targetTile: TileRef;
  directionUp: boolean;
  sams: SAMInfo[];
}

interface PendingConfirmation {
  tile: TileRef;
  ghostType: PlayerBuildableUnitType;
  preventStacking: boolean;
  ghostGeneration: number;
  endsPlacement: boolean;
  allowBetrayal?: boolean;
}

const EMPTY_ID_SET: ReadonlySet<number> = new Set();

function samArraysEqual(a: readonly SAMInfo[], b: readonly SAMInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const s1 = a[i];
    const s2 = b[i];
    if (s1.x !== s2.x || s1.y !== s2.y || s1.r !== s2.r) {
      return false;
    }
  }
  return true;
}

function tileRefArraysEqual(
  a: readonly TileRef[] | undefined,
  b: readonly TileRef[] | undefined,
): boolean {
  if (a === b) return true;
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen !== bLen) return false;
  if (aLen === 0) return true;
  for (let i = 0; i < aLen; i++) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

function ghostRailPathsEqual(
  a: readonly (readonly TileRef[])[] | undefined,
  b: readonly (readonly TileRef[])[] | undefined,
): boolean {
  if (a === b) return true;
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen !== bLen) return false;
  if (aLen === 0) return true;
  for (let i = 0; i < aLen; i++) {
    if (!tileRefArraysEqual(a![i], b![i])) return false;
  }
  return true;
}

function isGhostDataEqual(
  prev: GhostPreviewData,
  next: GhostPreviewData,
): boolean {
  if (
    prev.ghostType !== next.ghostType ||
    prev.tileX !== next.tileX ||
    prev.tileY !== next.tileY ||
    prev.snapToPlacement !== next.snapToPlacement ||
    prev.radiusTileX !== next.radiusTileX ||
    prev.radiusTileY !== next.radiusTileY ||
    prev.canBuild !== next.canBuild ||
    prev.canUpgrade !== next.canUpgrade ||
    prev.cost !== next.cost ||
    prev.multiplier !== next.multiplier ||
    prev.showCost !== next.showCost ||
    prev.canAfford !== next.canAfford ||
    prev.ownerID !== next.ownerID ||
    prev.upgradeTargetTile !== next.upgradeTargetTile ||
    prev.rangeRadius !== next.rangeRadius ||
    prev.rangeWarning !== next.rangeWarning
  ) {
    return false;
  }
  return (
    tileRefArraysEqual(prev.overlappingRailroads, next.overlappingRailroads) &&
    ghostRailPathsEqual(prev.ghostRailPaths, next.ghostRailPaths)
  );
}

function findBestSilo(
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  game: GameView,
  dstX: number,
  dstY: number,
) {
  const silos = myPlayer.units(UnitType.MissileSilo);
  let bestSilo: (typeof silos)[number] | null = null;
  let minDistance = Infinity;
  for (let i = 0; i < silos.length; i++) {
    const u = silos[i];
    if (!u.isActive() || u.isInCooldown() || u.isUnderConstruction()) {
      continue;
    }
    const dist =
      Math.abs(game.x(u.tile()) - dstX) + Math.abs(game.y(u.tile()) - dstY);
    if (dist < minDistance) {
      minDistance = dist;
      bestSilo = u;
    }
  }
  return bestSilo;
}

function samThreatens(
  s: ReturnType<GameView["units"]>[number],
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  teammateIds: ReadonlySet<number>,
  allyIds: ReadonlySet<number>,
  betrayedIds: ReadonlySet<number>,
): boolean {
  if (!s.isActive()) return false;
  const owner = s.owner();
  if (owner === myPlayer) return false;
  return samThreatensNukePreview(
    owner.smallID(),
    teammateIds,
    allyIds,
    betrayedIds,
  );
}

function collectThreateningSams(
  game: GameView,
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  teammateIds: ReadonlySet<number>,
  allyIds: ReadonlySet<number>,
  betrayedIds: ReadonlySet<number>,
): SAMInfo[] {
  const sams: SAMInfo[] = [];
  const samUnits = game.units(UnitType.SAMLauncher);
  for (let i = 0; i < samUnits.length; i++) {
    const s = samUnits[i];
    if (!samThreatens(s, myPlayer, teammateIds, allyIds, betrayedIds)) {
      continue;
    }
    sams.push({
      x: game.x(s.tile()),
      y: game.y(s.tile()),
      r: game.config().samRange(s.level()),
    });
  }
  return sams;
}

function isTrajectoryEqual(
  prev: NukeTrajectoryStatic | null,
  next: NukeTrajectoryStatic,
): boolean {
  return (
    prev !== null &&
    prev.srcX === next.srcX &&
    prev.srcY === next.srcY &&
    prev.targetTile === next.targetTile &&
    prev.directionUp === next.directionUp &&
    samArraysEqual(prev.sams, next.sams)
  );
}

export class BuildPreviewController implements Controller {
  /** Current ghost (null when no build type is active). */
  private ghostUnit: { buildableUnit: BuildableUnit } | null = null;
  private readonly traitorMarkAllySmallIds: Set<number> = new Set();
  private readonly noMarkAllySmallIds: Set<number> = new Set();
  private readonly usedSafetyAllies: Set<number> = new Set();
  private readonly teammateIds: Set<number> = new Set();
  private readonly allyIds: Set<number> = new Set();
  private readonly mousePos = { x: 0, y: 0 };
  private lastGhostQueryAt: number = 0;
  private lastQueriedTileRef: TileRef | undefined = undefined;
  private isQueryInFlight: boolean = false;
  private pendingTileRef: TileRef | undefined | null = null;
  private querySeq: number = 0;
  private readonly pendingConfirmations: PendingConfirmation[] = [];
  private activeConfirmation: PendingConfirmation | null = null;
  private ghostGeneration = 0;
  private resolvedGhostTile: TileRef | undefined;
  private ghostResolved = false;
  private touchPreviewTile: TileRef | null = null;
  // Where in touchPreviewTile the finger was, so the ghost floats with the
  // finger as it does with the mouse rather than jumping tile to tile.
  private touchPreviewPoint: { x: number; y: number } | null = null;
  // Whether the preview last moved by a drag rather than a tap. A drag keeps
  // showing the last answer until the next arrives, as the mouse does; a tap
  // shows nothing valid until its own tile is checked.
  private touchPreviewDragged = false;
  private touchPlacementMode = false;
  private mouseMoved = false;
  private radialMenuOpen = false;
  private thronePreviewDismissed = false;
  private throneLabel?: HTMLDivElement;
  private cursorFrame?: number;
  // At the last sync: whether the player was alive, and whether it held a
  // nuke ghost with a silo to fire it. Losing either drops the ghost.
  private wasAlive = false;
  private hadSilo = false;

  // Buildable validation runs on the snapped tile under the cursor, but the
  // rendered icon follows the cursor at sub-tile precision so motion is
  // continuous instead of stepping tile-to-tile. cursorLoop re-emits each
  // frame with the current cursor world position.
  private lastGhostData: GhostPreviewData | null = null;

  // Static inputs for the nuke trajectory preview (source silo + threatening
  // SAMs). Recomputed in the throttled renderGhost path; cursorLoop rebuilds
  // the Bezier each frame with the live cursor position as the destination so
  // the arc tracks the cursor smoothly instead of snapping tile-to-tile.
  private nukeTrajectoryStatic: NukeTrajectoryStatic | null = null;

  // Cached state for cursorLoop idle-diffing.
  private prevGhostDataRef: GhostPreviewData | null = null;
  private prevTrajRef: NukeTrajectoryStatic | null = null;
  private lastWorldX: number | null = null;
  private lastWorldY: number | null = null;
  private renderedGhostBuffer: GhostPreviewData | null = null;

  // Synchronous range-warning state (rAF memoized by tileRef, tick, unitType).
  private currentRangeWarning: RangeWarning = "none";
  private lastWarningTileRef: TileRef | undefined = undefined;
  private lastWarningTick: number | null = null;
  private lastWarningUnitType: PlayerBuildableUnitType | null = null;

  // Rendered-frame betrayal warning state (armed only after cursorLoop paints a visible ghost).
  private renderedWarning: RangeWarning = "none";
  private renderedWarningTileRef: TileRef | undefined = undefined;
  private renderedWarningScreenPos: { x: number; y: number } | null = null;
  private renderedWarningUnitType: PlayerBuildableUnitType | null = null;
  private renderedMirvTileRef: TileRef | undefined = undefined;
  private renderedMirvScreenPos: { x: number; y: number } | null = null;
  private renderedMirvWasLoyalAlly = false;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    public uiState: UIState,
    private transformHandler: TransformHandler,
    private view: MapRenderer,
    private userSettings: UserSettings,
    private throneMap?: GameMapId,
    private throneMapSize = GameMapSize.Normal,
  ) {}

  init() {
    this.eventBus.on(MouseMoveEvent, (e) => this.moveGhost(e));
    this.eventBus.on(MouseUpEvent, (e) => this.requestConfirmStructure(e));
    if (this.throneMap !== undefined) {
      this.eventBus.on(OpenRadialMenuEvent, this.pauseHoveredThrone);
      this.eventBus.on(CloseRadialMenuEvent, this.resumeHoveredThrone);
      this.eventBus.on(PlaceHoveredThroneEvent, this.placeHoveredThrone);
      this.eventBus.on(DismissHoveredThroneEvent, this.dismissHoveredThrone);
      const label = document.createElement("div");
      label.className =
        "fixed z-[798] pointer-events-none -translate-x-1/2 -translate-y-full rounded border border-white/10 bg-gray-800 px-2 py-1 font-sans text-xs font-medium normal-case tracking-normal text-white whitespace-nowrap";
      label.setAttribute("role", "tooltip");
      label.textContent = translateText("king_of_the_hill.place_throne");
      label.hidden = true;
      document.body.append(label);
      this.throneLabel = label;
    }
    this.eventBus.on(TouchGhostPlacementEvent, (e) =>
      this.handleTouchPlacement(e),
    );
    this.eventBus.on(TouchGhostPlacementMoveEvent, (e) =>
      this.moveTouchPreview(e.x, e.y, true),
    );
    this.eventBus.on(TouchGhostPlacementSelectEvent, () => {
      this.touchPlacementMode = true;
      this.syncGhostState();
      this.renderGhost();
    });
    this.eventBus.on(TouchGhostPlacementDragStartEvent, (e) => {
      e.handled =
        this.touchPreviewTile === null || this.isNearTouchPreview(e.x, e.y);
    });
    this.eventBus.on(ConfirmGhostStructureEvent, (e) => {
      this.syncGhostState();
      if (this.touchPlacementMode) {
        const target = this.touchPreviewScreenPosition();
        if (target === null) {
          if (e.endsPlacement) this.removeGhostStructure();
          return;
        }
        this.requestConfirmStructure(
          new MouseUpEvent(target.x, target.y),
          e.endsPlacement,
          this.touchConfirmTile(),
        );
        return;
      }
      this.requestConfirmStructure(
        new MouseUpEvent(this.mousePos.x, this.mousePos.y),
        e.endsPlacement,
      );
    });

    const rafLoop = () => {
      this.cursorLoop();
      this.cursorFrame = requestAnimationFrame(rafLoop);
    };
    this.cursorFrame = requestAnimationFrame(rafLoop);
  }

  dispose() {
    if (this.cursorFrame !== undefined) cancelAnimationFrame(this.cursorFrame);
    this.eventBus.off(OpenRadialMenuEvent, this.pauseHoveredThrone);
    this.eventBus.off(CloseRadialMenuEvent, this.resumeHoveredThrone);
    this.eventBus.off(PlaceHoveredThroneEvent, this.placeHoveredThrone);
    this.eventBus.off(DismissHoveredThroneEvent, this.dismissHoveredThrone);
    this.throneLabel?.remove();
    this.throneLabel = undefined;
  }

  private resetRangeWarningCache(): void {
    this.currentRangeWarning = "none";
    this.lastWarningTileRef = undefined;
    this.lastWarningTick = null;
    this.lastWarningUnitType = null;
  }

  private resetRenderedWarningState(): void {
    this.renderedWarning = "none";
    this.renderedWarningTileRef = undefined;
    this.renderedWarningScreenPos = null;
    this.renderedWarningUnitType = null;
    this.renderedMirvTileRef = undefined;
    this.renderedMirvScreenPos = null;
    this.renderedMirvWasLoyalAlly = false;
  }

  private resetCursorCaches(): void {
    this.lastWorldX = null;
    this.lastWorldY = null;
    this.prevGhostDataRef = null;
    this.prevTrajRef = null;
    this.renderedGhostBuffer = null;
    this.resetRangeWarningCache();
    this.resetRenderedWarningState();
  }

  private isNukeWithRangeWarning(
    unitType: string | null | undefined,
  ): unitType is UnitType.AtomBomb | UnitType.HydrogenBomb {
    return unitType === UnitType.AtomBomb || unitType === UnitType.HydrogenBomb;
  }

  private isLoyalAllyTile(tileRef: TileRef | undefined): boolean {
    if (tileRef === undefined) return false;
    const myPlayer = this.game.myPlayer();
    const owner = this.game.owner?.(tileRef);
    return (
      myPlayer !== null &&
      owner !== undefined &&
      owner.isPlayer() &&
      myPlayer.isAlliedWith(owner) &&
      !owner.isTraitor() &&
      !owner.isDisconnected()
    );
  }

  private resolveCursorTileRef(w: {
    x: number;
    y: number;
  }): TileRef | undefined {
    let tileRef: TileRef | undefined;
    if (this.touchPlacementMode && this.touchPreviewTile !== null) {
      tileRef = this.touchPreviewTile;
    } else {
      const tx = Math.floor(w.x);
      const ty = Math.floor(w.y);
      if (this.game.isValidCoord(tx, ty)) {
        tileRef = this.game.ref(tx, ty);
      }
    }
    if (tileRef !== undefined && this.game.isImpassable?.(tileRef)) {
      return undefined;
    }
    return tileRef;
  }

  private syncRangeWarning(tileRef: TileRef | undefined): RangeWarning {
    const unitType = this.ghostUnit?.buildableUnit.type ?? null;
    if (!this.isNukeWithRangeWarning(unitType)) {
      this.resetRangeWarningCache();
      return "none";
    }

    const tick = this.game.ticks?.() ?? 0;
    if (
      tileRef === this.lastWarningTileRef &&
      tick === this.lastWarningTick &&
      unitType === this.lastWarningUnitType
    ) {
      return this.currentRangeWarning;
    }

    this.lastWarningTileRef = tileRef;
    this.lastWarningTick = tick;
    this.lastWarningUnitType = unitType;
    const nextWarning = this.checkRangeWarning(tileRef);
    this.currentRangeWarning = nextWarning;

    if (
      this.lastGhostData !== null &&
      this.lastGhostData.rangeWarning !== nextWarning
    ) {
      this.lastGhostData = {
        ...this.lastGhostData,
        rangeWarning: nextWarning,
      };
    }

    return nextWarning;
  }

  private recordRenderedWarningState(
    ghost: GhostPreviewData | null,
    tileRef: TileRef | undefined,
  ): void {
    if (ghost === null) {
      this.resetRenderedWarningState();
      return;
    }
    const screenPos =
      this.touchPlacementMode && this.touchPreviewTile !== null
        ? this.touchPreviewScreenPosition()
        : { x: this.mousePos.x, y: this.mousePos.y };
    if (this.isNukeWithRangeWarning(ghost.ghostType)) {
      this.renderedWarning = ghost.rangeWarning;
      this.renderedWarningTileRef = tileRef;
      this.renderedWarningScreenPos = screenPos;
      this.renderedWarningUnitType = ghost.ghostType;
      this.renderedMirvTileRef = undefined;
      this.renderedMirvScreenPos = null;
      this.renderedMirvWasLoyalAlly = false;
      return;
    }
    if (ghost.ghostType === UnitType.MIRV) {
      this.renderedWarning = "none";
      this.renderedWarningTileRef = undefined;
      this.renderedWarningScreenPos = null;
      this.renderedWarningUnitType = null;
      this.renderedMirvTileRef = tileRef;
      this.renderedMirvScreenPos = screenPos;
      this.renderedMirvWasLoyalAlly = this.isLoyalAllyTile(tileRef);
      return;
    }
    this.resetRenderedWarningState();
  }

  private cursorLoop(): void {
    const ghost = this.lastGhostData;
    const traj = this.nukeTrajectoryStatic;
    if (this.throneLabel) {
      const visible =
        ghost?.ghostType === UnitType.Throne && !this.touchPlacementMode;
      this.throneLabel.hidden = !visible;
      if (visible) {
        this.throneLabel.style.left = `${this.mousePos.x}px`;
        this.throneLabel.style.top = `${this.mousePos.y - this.throneLabelOffset()}px`;
      }
    }
    if (ghost === null && traj === null) {
      this.resetCursorCaches();
      return;
    }

    const w =
      this.touchPlacementMode && this.touchPreviewTile !== null
        ? this.touchPreviewWorld(this.touchPreviewTile)
        : this.transformHandler.screenToWorldCoordinatesFloat(
            this.mousePos.x,
            this.mousePos.y,
          );
    if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) {
      this.resetRangeWarningCache();
      this.resetRenderedWarningState();
      return;
    }

    const cursorTileRef = this.resolveCursorTileRef(w);
    this.syncRangeWarning(cursorTileRef);
    const currentGhost = this.lastGhostData;

    const posChanged =
      this.lastWorldX === null ||
      this.lastWorldY === null ||
      w.x !== this.lastWorldX ||
      w.y !== this.lastWorldY;

    this.updateGhostFrame(currentGhost, w, posChanged);
    this.recordRenderedWarningState(currentGhost, cursorTileRef);
    this.updateTrajectoryFrame(traj, w, posChanged);
    this.lastWorldX = w.x;
    this.lastWorldY = w.y;
  }

  private throneLabelOffset(): number {
    const settings = this.view.getSettings?.().structure;
    if (!settings) return 52;
    const dpr = renderDpr();
    const iconSize = structureIconSizePx(
      settings,
      this.transformHandler.scale * dpr,
    );
    const frameScale = settings.shapes[UnitType.Throne]?.scale ?? 1;
    return (iconSize * frameScale) / (2 * dpr) + 5;
  }

  private updateGhostFrame(
    ghost: GhostPreviewData | null,
    w: { x: number; y: number },
    posChanged: boolean,
  ): void {
    if (ghost === null) {
      this.prevGhostDataRef = null;
      this.renderedGhostBuffer = null;
      return;
    }
    if (!posChanged && ghost === this.prevGhostDataRef) return;
    let buf = this.renderedGhostBuffer;
    if (ghost !== this.prevGhostDataRef || buf === null) {
      buf = { ...ghost };
      this.renderedGhostBuffer = buf;
    }
    buf.tileX = ghost.snapToPlacement ? ghost.tileX : w.x - 0.5;
    buf.tileY = ghost.snapToPlacement ? ghost.tileY : w.y - 0.5;
    const follows =
      !ghost.snapToPlacement &&
      !(ghost.canUpgrade && ghost.upgradeTargetTile !== null);
    buf.radiusTileX = follows ? w.x - 0.5 : ghost.radiusTileX;
    buf.radiusTileY = follows ? w.y - 0.5 : ghost.radiusTileY;
    this.view.updateGhostPreview(buf);
    this.prevGhostDataRef = ghost;
  }

  private updateTrajectoryFrame(
    traj: NukeTrajectoryStatic | null,
    w: { x: number; y: number },
    posChanged: boolean,
  ): void {
    if (traj === null) {
      this.prevTrajRef = null;
      return;
    }
    if (!posChanged && traj === this.prevTrajRef) return;
    const data = buildNukeTrajectory(
      traj.srcX,
      traj.srcY,
      w.x - 0.5,
      w.y - 0.5,
      this.game.height(),
      traj.directionUp,
      traj.sams,
    );
    const tx = Math.floor(w.x);
    const ty = Math.floor(w.y);
    if (
      this.game.isValidCoord(tx, ty) &&
      this.game.isImpassable(this.game.ref(tx, ty))
    ) {
      data.tSamIntercept = Math.min(data.tSamIntercept, T_BLOCKED_DST);
    }
    this.view.updateNukeTrajectory(data);
    this.prevTrajRef = traj;
  }

  private getTileForCoordinates(x: number, y: number): TileRef | undefined {
    const tile = this.transformHandler.screenToWorldCoordinates(x, y);
    if (!this.game.isValidCoord(tile.x, tile.y)) {
      return undefined;
    }
    return this.game.ref(tile.x, tile.y);
  }

  private getHoveredTile(): TileRef | undefined {
    return this.getTileForCoordinates(this.mousePos.x, this.mousePos.y);
  }

  private canPreviewThrone(tile: TileRef | undefined): tile is TileRef {
    if (
      tile === undefined ||
      this.throneMap === undefined ||
      this.game.inSpawnPhase() ||
      this.game.gameOver()
    ) {
      return false;
    }
    const player = this.game.myPlayer();
    return (
      player !== null &&
      player.isAlive() &&
      this.game.ownerID(tile) === player.smallID() &&
      isThronePlacementTile(this.game, this.throneMap, tile, this.throneMapSize)
    );
  }

  private pauseHoveredThrone = (): void => {
    this.radialMenuOpen = true;
    if (this.uiState.ghostStructure !== null) return;
    this.clearGhostStructure();
    if (this.throneLabel) this.throneLabel.hidden = true;
  };

  private resumeHoveredThrone = (): void => {
    this.radialMenuOpen = false;
  };

  private placeHoveredThrone = (event: PlaceHoveredThroneEvent): void => {
    if (
      this.radialMenuOpen ||
      this.uiState.ghostStructure !== null ||
      this.thronePreviewDismissed
    )
      return;
    const tile = this.getTileForCoordinates(event.x, event.y);
    if (!this.canPreviewThrone(tile)) return;
    const player = this.game.myPlayer();
    if (!player) return;
    event.handled = true;
    const warning = thronePlacementWarning(this.game, UnitType.Throne, tile);
    if (warning) {
      showToast(warning, "red", 5000);
      return;
    }
    const generation = this.ghostGeneration;
    void player
      .buildables(tile, [UnitType.Throne])
      .then(([throne]) => {
        if (
          generation === this.ghostGeneration &&
          !this.thronePreviewDismissed &&
          throne &&
          throne.canBuild !== false &&
          player.gold() >= throne.cost
        ) {
          this.eventBus.emit(
            new BuildUnitIntentEvent(UnitType.Throne, throne.canBuild),
          );
        }
      })
      .catch((error) =>
        console.warn("Failed to check throne placement:", error),
      );
  };

  private dismissHoveredThrone = (event: DismissHoveredThroneEvent): void => {
    if (
      this.thronePreviewDismissed ||
      !this.mouseMoved ||
      this.touchPlacementMode ||
      this.uiState.ghostStructure !== null ||
      !this.canPreviewThrone(this.getTileForCoordinates(event.x, event.y))
    ) {
      return;
    }

    this.thronePreviewDismissed = true;
    this.clearGhostStructure();
    if (this.throneLabel) this.throneLabel.hidden = true;
    event.handled = true;
  };

  private getTileForEvent(e: MouseUpEvent): TileRef | undefined {
    return this.getTileForCoordinates(e.x, e.y);
  }

  private ghostTargetType(): PlayerBuildableUnitType | null {
    if (this.uiState.ghostStructure !== null)
      return this.uiState.ghostStructure;
    if (
      this.throneLabel &&
      !this.radialMenuOpen &&
      !this.thronePreviewDismissed &&
      this.mouseMoved &&
      !this.touchPlacementMode &&
      this.canPreviewThrone(this.getHoveredTile())
    ) {
      return UnitType.Throne;
    }
    return null;
  }

  private handleNukeLaunchBlockedUpdates(): void {
    const blocked =
      this.game.updatesSinceLastTick?.()?.[GameUpdateType.NukeLaunchBlocked];
    if (!blocked?.length) return;
    const myPlayer = this.game.myPlayer();
    if (!myPlayer) return;
    const mySmallId = myPlayer.smallID();
    for (const ev of blocked) {
      if (ev.playerID === mySmallId) {
        this.view.triggerBlockedFlash(
          this.game.x(ev.tile),
          this.game.y(ev.tile),
        );
      }
    }
  }

  tick() {
    this.handleNukeLaunchBlockedUpdates();
    // Re-query buildables periodically (world state can change — tiles may
    // become buildable as troops/territory move).
    this.syncGhostState();
    if (!this.isQueryInFlight) {
      this.renderGhost();
    }
  }

  /**
   * Reconcile our internal ghost state with uiState.ghostStructure. Other
   * UI bits (build menu, key bindings) toggle uiState; we mirror it here.
   * @returns true when synchronization clears a ghost selection.
   */
  private syncGhostState(): boolean {
    if (this.thronePreviewDismissed) {
      const tile = this.getHoveredTile();
      if (
        tile === undefined ||
        this.throneMap === undefined ||
        !isThronePlacementTile(
          this.game,
          this.throneMap,
          tile,
          this.throneMapSize,
        )
      ) {
        this.thronePreviewDismissed = false;
      }
    }
    // Dying, or losing the last silo while aiming a nuke, drops the ghost
    // held at that moment. It would stay forever otherwise: on touch every
    // map tap is routed to it and a nuke never cancels on an invalid tap, so
    // the radial menu is unreachable. A ghost picked afterwards by hotkey (a
    // dead player, a spectator, or a player planning before building a silo)
    // stays: it can't build, it just shows SAM ranges and the nuke radius.
    const myPlayer = this.game.myPlayer();
    const alive = myPlayer?.isAlive() === true;
    const died = this.wasAlive && !alive;
    this.wasAlive = alive;
    const target = this.ghostTargetType();
    const ghostType = target ?? this.ghostUnit?.buildableUnit.type;
    const needsSilo = requiresMissileSilo(ghostType);
    const hasSilo = (myPlayer?.units(UnitType.MissileSilo).length ?? 0) > 0;
    const lostSilo = needsSilo && this.hadSilo && !hasSilo;
    this.hadSilo = hasSilo;
    if (died || lostSilo) {
      this.removeGhostStructure();
      return true;
    }
    if (this.ghostUnit) {
      if (target === null) {
        this.removeGhostStructure();
        return true;
      } else if (target !== this.ghostUnit.buildableUnit.type) {
        const touchPreviewTile = this.touchPlacementMode
          ? this.touchPreviewTile
          : null;
        this.clearGhostStructure();
        this.createGhostStructure(target);
        if (this.ghostUnit && touchPreviewTile !== null) {
          this.touchPreviewTile = touchPreviewTile;
          this.renderGhost();
        }
      }
    } else if (target !== null) {
      this.createGhostStructure(target);
    }
    return false;
  }

  private checkRangeWarning(tileRef: TileRef | undefined): RangeWarning {
    if (tileRef === undefined || !this.ghostUnit) return "none";
    const myPlayer = this.game.myPlayer();
    const nukeType = this.ghostUnit.buildableUnit.type;
    if (
      !myPlayer ||
      (nukeType !== UnitType.AtomBomb && nukeType !== UnitType.HydrogenBomb)
    ) {
      return "none";
    }
    // Nuking any ally breaks the alliance, but only betraying a connected,
    // non-traitor ally marks us a traitor (GameImpl.breakAlliance).
    this.traitorMarkAllySmallIds.clear();
    this.noMarkAllySmallIds.clear();
    for (const ally of myPlayer.allies()) {
      if (ally.isTraitor() || ally.isDisconnected()) {
        this.noMarkAllySmallIds.add(ally.smallID());
      } else {
        this.traitorMarkAllySmallIds.add(ally.smallID());
      }
    }
    const magnitude = this.game.config().nukeMagnitudes(nukeType);
    const threshold = this.game.config().nukeAllianceBreakThreshold(nukeType);
    return classifyNukeAllianceWarning({
      game: this.game,
      targetTile: tileRef,
      magnitude,
      traitorAllySmallIds: this.traitorMarkAllySmallIds,
      noMarkAllySmallIds: this.noMarkAllySmallIds,
      threshold,
    });
  }

  private resolveGhostTarget(
    targetX = this.mousePos.x,
    targetY = this.mousePos.y,
  ): {
    tileRef: TileRef | undefined;
    trajectoryTileRef: TileRef | undefined;
  } {
    let tileRef: TileRef | undefined;
    let trajectoryTileRef: TileRef | undefined;
    // Touch previews stay anchored to their selected map tile while the pointer moves.
    const tile =
      this.touchPlacementMode && this.touchPreviewTile !== null
        ? {
            x: this.game.x(this.touchPreviewTile),
            y: this.game.y(this.touchPreviewTile),
          }
        : this.transformHandler.screenToWorldCoordinates(targetX, targetY);
    if (this.game.isValidCoord(tile.x, tile.y)) {
      tileRef = this.game.ref(tile.x, tile.y);
      trajectoryTileRef = tileRef;
      const impassable = this.game.isImpassable
        ? this.game.isImpassable(tileRef)
        : false;
      if (impassable) {
        tileRef = undefined;
      }
    }
    return { tileRef, trajectoryTileRef };
  }

  private handleBuildablesResponse(
    buildables: BuildableUnit[],
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    if (!this.ghostUnit) {
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    const unit = buildables.find(
      (u) => u.type === this.ghostUnit!.buildableUnit.type,
    );
    if (!unit) {
      Object.assign(this.ghostUnit.buildableUnit, {
        canBuild: false,
        canUpgrade: false,
      });
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    this.ghostUnit.buildableUnit = unit;

    this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
  }

  private onQueryFinished(seq: number): void {
    if (seq !== this.querySeq) return;
    this.isQueryInFlight = false;
    if (this.pendingTileRef !== null) {
      const nextTile = this.pendingTileRef;
      this.pendingTileRef = null;
      if (nextTile !== this.lastQueriedTileRef) {
        this.renderGhost();
      }
    }
  }

  private dispatchBuildablesQuery(
    seq: number,
    tileRef: TileRef | undefined,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    const ghost = this.ghostUnit;
    const myPlayer = this.game?.myPlayer();
    if (!ghost) {
      this.isQueryInFlight = false;
      return;
    }

    const preventStacking = !!this.uiState.preventStacking;
    // A spectator has nothing to query: its ghost only previews ranges.
    const promise = myPlayer?.buildables
      ? myPlayer.buildables(
          tileRef,
          [ghost.buildableUnit.type],
          preventStacking,
        )
      : null;

    if (!promise) {
      this.isQueryInFlight = false;
      const rangeWarning = myPlayer ? this.syncRangeWarning(tileRef) : "none";
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    const queriedTouchPreview = this.touchPreviewTile;
    promise
      .then((b) => {
        if (
          queriedTouchPreview !== this.touchPreviewTile &&
          !this.touchPreviewDragged
        ) {
          return;
        }
        if (this.ghostUnit !== ghost || seq !== this.querySeq) {
          return;
        }
        if (this.ghostTargetType() !== ghost.buildableUnit.type) {
          this.syncGhostState();
          return;
        }
        this.isQueryInFlight = false;
        if (preventStacking !== !!this.uiState.preventStacking) {
          this.lastGhostQueryAt = -Infinity;
          this.renderGhost();
          return;
        }
        // Discard stale impassable/off-map responses when the cursor has moved
        // onto a valid tile while buildables was in flight, so we don't hide
        // the active ghost or wipe its range warning; onQueryFinished re-queries.
        const { tileRef: currentTile } = this.resolveGhostTarget();
        if (tileRef === undefined && currentTile !== undefined) {
          if (this.pendingTileRef === null) {
            this.pendingTileRef = currentTile;
          }
          return;
        }
        this.ghostResolved = true;
        this.resolvedGhostTile = tileRef;
        const rangeWarning = this.syncRangeWarning(currentTile);
        this.handleBuildablesResponse(
          b,
          tileRef,
          rangeWarning,
          trajectoryTileRef,
        );
      })
      .catch((err) => {
        if (this.ghostUnit !== ghost || seq !== this.querySeq) return;
        console.error("Failed to query buildables:", err);
      })
      .finally(() => this.onQueryFinished(seq));
  }

  renderGhost(): void {
    if (!this.ghostUnit) {
      return;
    }

    if (this.touchPlacementMode && this.touchPreviewTile === null) {
      if (this.isQueryInFlight) {
        this.querySeq++;
        this.isQueryInFlight = false;
        this.pendingTileRef = null;
        this.lastQueriedTileRef = undefined;
      }
      this.ghostResolved = false;
      this.resolvedGhostTile = undefined;
      this.lastGhostData = null;
      this.resetRangeWarningCache();
      this.view.updateGhostPreview(null);
      this.clearNukeTrajectory();
      return;
    }

    if (this.isQueryInFlight) return;

    this.isQueryInFlight = true;
    const { tileRef, trajectoryTileRef } = this.resolveGhostTarget();
    this.lastQueriedTileRef = tileRef;

    const seq = ++this.querySeq;
    this.dispatchBuildablesQuery(seq, tileRef, trajectoryTileRef);
  }

  /**
   * Push a GhostPreviewData snapshot to the WebGL view (StructurePass /
   * RangeCirclePass / RailroadPass / CrosshairPass all read it). null when
   * the ghost can't be placed. smoothLoop interpolates displayed position
   * toward the target tile each frame.
   */
  private emitGhostPreview(
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    const data = this.buildGhostPreviewData(tileRef, rangeWarning);
    if (data === null) {
      this.lastGhostData = null;
      this.prevGhostDataRef = null;
      this.renderedGhostBuffer = null;
      this.resetRangeWarningCache();
      this.resetRenderedWarningState();
      this.view.updateGhostPreview(null);
    } else {
      this.lastGhostData = data;
    }
    // The trajectory target is tracked separately from the ghost tile:
    // impassable terrain voids the ghost but still gets a trajectory arc.
    this.updateNukeTrajectoryPreview(trajectoryTileRef, rangeWarning);
  }

  /**
   * For AtomBomb / HydrogenBomb ghosts, push the Bezier trajectory preview
   * (closest player-owned silo → target, accounting for non-allied SAMs).
   * Cleared whenever the ghost isn't a nuke, has no target, or the player
   * has no silos. Unlike the ghost icon, the trajectory also renders when
   * hovering impassable terrain (cursorLoop adds the blocked X there).
   */
  private canShowNukeTrajectory(tileRef: TileRef | undefined): boolean {
    if (!this.ghostUnit || tileRef === undefined) return false;
    const type = this.ghostUnit.buildableUnit.type;
    return type === UnitType.AtomBomb || type === UnitType.HydrogenBomb;
  }

  private buildTrajectoryStatic(
    myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
    bestSilo: NonNullable<ReturnType<typeof findBestSilo>>,
    tileRef: TileRef,
    rangeWarning: RangeWarning,
  ): NukeTrajectoryStatic {
    this.populateAlliesAndTeammates(myPlayer);
    const type = this.ghostUnit!.buildableUnit.type;
    const betrayedIds = this.getBetrayedAllianceIds(
      type,
      tileRef,
      rangeWarning,
    );
    const sams = collectThreateningSams(
      this.game,
      myPlayer,
      this.teammateIds,
      this.allyIds,
      betrayedIds,
    );
    return {
      srcX: this.game.x(bestSilo.tile()),
      srcY: this.game.y(bestSilo.tile()),
      targetTile: tileRef,
      directionUp: this.uiState.rocketDirectionUp,
      sams,
    };
  }

  private updateNukeTrajectoryPreview(
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
  ): void {
    const myPlayer = this.game.myPlayer();
    if (!this.canShowNukeTrajectory(tileRef) || !myPlayer) {
      this.clearNukeTrajectory();
      return;
    }
    const bestSilo = findBestSilo(
      myPlayer,
      this.game,
      this.game.x(tileRef!),
      this.game.y(tileRef!),
    );
    if (!bestSilo) {
      this.clearNukeTrajectory();
      return;
    }
    const next = this.buildTrajectoryStatic(
      myPlayer,
      bestSilo,
      tileRef!,
      rangeWarning,
    );
    if (!isTrajectoryEqual(this.nukeTrajectoryStatic, next)) {
      this.nukeTrajectoryStatic = next;
    }
  }

  private populateAlliesAndTeammates(
    myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  ): void {
    this.teammateIds.clear();
    for (const p of this.game.players()) {
      if (myPlayer.isOnSameTeam(p)) this.teammateIds.add(p.smallID());
    }
    this.allyIds.clear();
    for (const a of myPlayer.allies()) this.allyIds.add(a.smallID());
  }

  private getBetrayedAllianceIds(
    unitType: UnitType,
    targetTile: TileRef,
    rangeWarning: RangeWarning,
  ): ReadonlySet<number> {
    if (
      this.allyIds.size === 0 ||
      (targetTile === this.lastWarningTileRef && rangeWarning === "none")
    ) {
      return EMPTY_ID_SET;
    }
    return listNukeBreakAlliance({
      game: this.game,
      targetTile,
      magnitude: this.game.config().nukeMagnitudes(unitType),
      threshold: this.game.config().nukeAllianceBreakThreshold(unitType),
    });
  }

  private clearNukeTrajectory(): void {
    this.nukeTrajectoryStatic = null;
    this.prevTrajRef = null;
    this.view.updateNukeTrajectory(null);
  }

  private resolveGhostRangeRadius(u: BuildableUnit): number {
    switch (u.type) {
      case UnitType.SAMLauncher: {
        const level = this.resolveGhostRangeLevel(u) ?? 1;
        return this.game.config().samRange(level);
      }
      case UnitType.AtomBomb:
      case UnitType.HydrogenBomb:
        return this.game.config().nukeMagnitudes(u.type).outer;
      case UnitType.Factory:
        return this.game.config().trainStationMaxRange();
      case UnitType.DefensePost:
        return this.game.config().defensePostRange();
      default:
        return 0;
    }
  }

  // With snapping on, a new structure's preview sits on the tile it will
  // actually be built on (the sim moves it off nearby buildings) instead of
  // under the cursor.
  private resolveGhostPlacement(
    u: BuildableUnit,
    tileRef: TileRef,
  ): { placementTile: TileRef; snapToPlacement: boolean } {
    const placementTile =
      this.userSettings?.snapBuildPreview?.() &&
      u.canUpgrade === false &&
      Structures.has(u.type) &&
      u.canBuild !== false
        ? u.canBuild
        : tileRef;
    return { placementTile, snapToPlacement: placementTile !== tileRef };
  }

  private resolveGhostAffordability(
    myPlayer: ReturnType<GameView["myPlayer"]>,
    u: BuildableUnit,
  ): { cost: number; multiplier: number; canAfford: boolean } {
    const isNuke = u.type === UnitType.AtomBomb;
    const multiplier =
      u.canUpgrade !== false || isNuke
        ? (this.uiState.upgradeMultiplier ?? 1)
        : 1;
    const cost = bulkCost(u, multiplier);
    // Spectators and dead players only preview: nothing is affordable.
    if (!myPlayer?.isAlive()) {
      return { cost: Number(cost), multiplier, canAfford: false };
    }
    let canAfford = myPlayer.gold() >= cost;
    if (isNuke) {
      canAfford &&= myPlayer.readyMissileCount() >= multiplier;
    }
    return { cost: Number(cost), multiplier, canAfford };
  }

  private resolveGhostRadiusCenter(
    placementTile: TileRef,
    rangeRadius: number,
    canUpgrade: boolean,
    upgradeTargetTile: number | null,
  ): { radiusTileX: number; radiusTileY: number } {
    if (rangeRadius > 0 && canUpgrade && upgradeTargetTile !== null) {
      return {
        radiusTileX: this.game.x(upgradeTargetTile),
        radiusTileY: this.game.y(upgradeTargetTile),
      };
    }
    return {
      radiusTileX: this.game.x(placementTile),
      radiusTileY: this.game.y(placementTile),
    };
  }

  private buildGhostPreviewData(
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
  ): GhostPreviewData | null {
    if (!this.ghostUnit || tileRef === undefined) return null;
    const myPlayer = this.game.myPlayer();

    const u = this.effectiveBuildableUnit();
    if (!u) return null;
    const { placementTile, snapToPlacement } = this.resolveGhostPlacement(
      u,
      tileRef,
    );
    const upgradeTargetTile =
      u.canUpgrade !== false
        ? (this.game.unit(u.canUpgrade)?.tile() ?? null)
        : null;
    const rangeRadius = this.resolveGhostRangeRadius(u);
    const { radiusTileX, radiusTileY } = this.resolveGhostRadiusCenter(
      placementTile,
      rangeRadius,
      u.canUpgrade !== false,
      upgradeTargetTile,
    );
    const { cost, multiplier, canAfford } = this.resolveGhostAffordability(
      myPlayer,
      u,
    );

    const next: GhostPreviewData = {
      ghostType: u.type,
      tileX: this.game.x(placementTile),
      tileY: this.game.y(placementTile),
      snapToPlacement,
      radiusTileX,
      radiusTileY,
      canBuild: u.canBuild !== false,
      canUpgrade: u.canUpgrade !== false,
      cost,
      multiplier,
      showCost: this.userSettings.cursorCostLabel(),
      canAfford,
      ghostRailPaths: u.canUpgrade === false ? u.ghostRailPaths : [],
      overlappingRailroads:
        u.canUpgrade === false ? u.overlappingRailroads : [],
      // A spectator's ghost takes the same 0 id as the renderer's local player.
      ownerID: myPlayer?.smallID() ?? 0,
      upgradeTargetTile,
      rangeRadius,
      rangeWarning,
    };

    if (
      this.lastGhostData !== null &&
      isGhostDataEqual(this.lastGhostData, next)
    ) {
      return this.lastGhostData;
    }
    return next;
  }

  private effectiveBuildableUnit(
    preventStacking = this.uiState.preventStacking,
    buildableUnit: BuildableUnit | null = this.ghostUnit?.buildableUnit ?? null,
  ): BuildableUnit | null {
    if (!buildableUnit) return null;
    return preventStacking
      ? { ...buildableUnit, canUpgrade: false, upgradeCosts: undefined }
      : buildableUnit;
  }

  private isGhostReadyForConfirm(
    preventStacking = this.uiState.preventStacking,
  ): boolean {
    const unit = this.effectiveBuildableUnit(preventStacking);
    return unit !== null && this.isBuildableUnitReady(unit, !!preventStacking);
  }

  private requestConfirmStructure(
    e: MouseUpEvent,
    endsPlacement = false,
    overrideTile?: TileRef,
  ): void {
    if (this.throneMap !== undefined) {
      const selected = this.uiState.ghostStructure;
      if (selected === null) return;
      const clicked = this.getTileForEvent(e);
      if (clicked !== undefined) {
        const warning = thronePlacementWarning(this.game, selected, clicked);
        if (warning) {
          showToast(warning, "red", selected === UnitType.Throne ? 5000 : 3500);
          return;
        }
      }
    }
    this.syncGhostState();
    if (!this.ghostUnit) return;
    const ghostType = this.ghostUnit.buildableUnit.type;
    this.mousePos.x = e.x;
    this.mousePos.y = e.y;
    let tile: TileRef;
    if (overrideTile !== undefined) {
      tile = overrideTile;
    } else {
      const position = this.transformHandler.screenToWorldCoordinates(e.x, e.y);
      // A release just outside the map has no tile to validate or build on.
      if (!this.game.isValidCoord(position.x, position.y)) {
        if (endsPlacement) this.removeGhostStructure();
        return;
      }
      tile = this.game.ref(position.x, position.y);
    }
    if (this.game.isImpassable && this.game.isImpassable(tile)) {
      if (endsPlacement) this.removeGhostStructure();
      return;
    }
    const preventStacking = !!this.uiState.preventStacking;
    const allowBetrayal = this.computeClickAllowBetrayal(
      ghostType,
      tile,
      e.x,
      e.y,
    );
    if (
      this.pendingConfirmations.length === 0 &&
      this.ghostResolved &&
      this.resolvedGhostTile === tile
    ) {
      const unit = this.effectiveBuildableUnit(preventStacking);
      if (unit && this.isGhostReadyForConfirm(preventStacking)) {
        this.createStructure(
          tile,
          preventStacking,
          unit,
          endsPlacement,
          allowBetrayal,
        );
      } else if (endsPlacement) {
        this.removeGhostStructure();
      }
      return;
    }
    this.pendingConfirmations.push({
      tile,
      ghostType,
      preventStacking,
      ghostGeneration: this.ghostGeneration,
      endsPlacement,
      ...(allowBetrayal !== undefined ? { allowBetrayal } : {}),
    });
    this.processPendingConfirmations();
  }

  private processPendingConfirmations(): void {
    if (this.activeConfirmation !== null) return;
    while (
      this.pendingConfirmations[0] &&
      !this.isCurrentConfirmation(this.pendingConfirmations[0])
    ) {
      this.pendingConfirmations.shift();
    }
    const confirmation = this.pendingConfirmations[0];
    if (!confirmation) return;

    const player = this.game.myPlayer();
    if (!player?.buildables) {
      // A spectator can't build: drop the queue, and the preview with it
      // when the tap was meant to end placement.
      this.pendingConfirmations.length = 0;
      if (confirmation.endsPlacement) this.removeGhostStructure();
      return;
    }

    this.activeConfirmation = confirmation;
    let query: Promise<BuildableUnit[]>;
    try {
      query = player.buildables(
        confirmation.tile,
        [confirmation.ghostType],
        confirmation.preventStacking,
      );
    } catch (error) {
      this.discardConfirmationBatch(confirmation);
      this.activeConfirmation = null;
      console.error("Failed to query buildables for confirmation:", error);
      void Promise.resolve().then(() => this.processPendingConfirmations());
      return;
    }

    query
      .then((buildables) => {
        if (this.activeConfirmation !== confirmation) return;
        if (!this.isCurrentConfirmation(confirmation)) {
          this.syncGhostState();
          return;
        }

        const unit = buildables.find(
          (candidate) => candidate.type === confirmation.ghostType,
        );
        const batchSize = this.confirmationBatchSize(confirmation);
        if (
          !unit ||
          !this.isBuildableUnitReady(unit, confirmation.preventStacking)
        ) {
          this.pendingConfirmations.splice(0, batchSize);
          if (confirmation.endsPlacement) {
            this.removeGhostStructure();
          }
          return;
        }

        for (let i = 0; i < batchSize; i++) {
          if (
            this.activeConfirmation !== confirmation ||
            !this.isCurrentConfirmation(confirmation)
          ) {
            return;
          }
          this.pendingConfirmations.shift();
          this.createStructure(
            confirmation.tile,
            confirmation.preventStacking,
            unit,
            confirmation.endsPlacement,
            confirmation.allowBetrayal,
          );
        }
      })
      .catch((error) => {
        if (this.activeConfirmation !== confirmation) return;
        this.discardConfirmationBatch(confirmation);
        console.error("Failed to query buildables for confirmation:", error);
      })
      .finally(() => {
        if (this.activeConfirmation !== confirmation) return;
        this.activeConfirmation = null;
        this.processPendingConfirmations();
      });
  }

  private isCurrentConfirmation(confirmation: PendingConfirmation): boolean {
    return (
      confirmation.ghostGeneration === this.ghostGeneration &&
      this.uiState.ghostStructure === confirmation.ghostType &&
      this.ghostUnit?.buildableUnit.type === confirmation.ghostType
    );
  }

  private confirmationBatchSize(confirmation: PendingConfirmation): number {
    let size = 0;
    for (const pending of this.pendingConfirmations) {
      if (
        pending.tile !== confirmation.tile ||
        pending.ghostType !== confirmation.ghostType ||
        pending.preventStacking !== confirmation.preventStacking ||
        pending.ghostGeneration !== confirmation.ghostGeneration ||
        pending.endsPlacement !== confirmation.endsPlacement ||
        pending.allowBetrayal !== confirmation.allowBetrayal
      ) {
        break;
      }
      size++;
    }
    return size;
  }

  private discardConfirmationBatch(confirmation: PendingConfirmation): void {
    this.pendingConfirmations.splice(
      0,
      this.confirmationBatchSize(confirmation),
    );
  }

  private isBuildableUnitReady(
    unit: BuildableUnit,
    preventStacking: boolean,
  ): boolean {
    return (
      unit.canBuild !== false || (!preventStacking && unit.canUpgrade !== false)
    );
  }

  private isWithinClickJitter(
    clickX: number,
    clickY: number,
    renderedPos: { x: number; y: number } | null,
  ): boolean {
    return (
      renderedPos !== null &&
      Math.hypot(clickX - renderedPos.x, clickY - renderedPos.y) <=
        CLICK_JITTER_TOLERANCE_PX
    );
  }

  private computeClickAllowBetrayal(
    unitType: UnitType,
    targetTile: TileRef,
    clickX: number,
    clickY: number,
  ): boolean | undefined {
    if (unitType === UnitType.AtomBomb || unitType === UnitType.HydrogenBomb) {
      if (
        this.lastGhostData === null ||
        this.renderedWarning !== "traitor" ||
        this.renderedWarningUnitType !== unitType
      ) {
        return false;
      }
      return (
        targetTile === this.renderedWarningTileRef ||
        (this.isWithinClickJitter(
          clickX,
          clickY,
          this.renderedWarningScreenPos,
        ) &&
          this.checkRangeWarning(targetTile) === "traitor")
      );
    }
    if (unitType === UnitType.MIRV) {
      if (this.lastGhostData === null || !this.renderedMirvWasLoyalAlly) {
        return false;
      }
      return (
        targetTile === this.renderedMirvTileRef ||
        (this.isWithinClickJitter(clickX, clickY, this.renderedMirvScreenPos) &&
          this.isLoyalAllyTile(targetTile))
      );
    }
    return undefined;
  }

  private createStructure(
    targetTile: TileRef,
    preventStacking = this.uiState.preventStacking,
    validatedUnit?: BuildableUnit,
    endsPlacement = false,
    allowBetrayal?: boolean,
  ) {
    const unit = this.effectiveBuildableUnit(preventStacking, validatedUnit);
    if (!unit || (unit.canBuild === false && unit.canUpgrade === false)) return;
    if (unit.canUpgrade !== false) {
      this.eventBus.emit(
        new SendUpgradeStructureIntentEvent(
          unit.canUpgrade,
          unit.type,
          this.uiState.upgradeMultiplier || 1,
        ),
      );
      this.removeGhostStructure();
    } else if (unit.canBuild !== false) {
      const unitType = unit.type;
      const resolvedAllowBetrayal =
        allowBetrayal ??
        this.computeClickAllowBetrayal(
          unitType,
          targetTile,
          this.mousePos.x,
          this.mousePos.y,
        );

      if (
        this.shouldBlockRecentAllyNuke(
          targetTile,
          unitType,
          resolvedAllowBetrayal,
        )
      ) {
        if (endsPlacement) this.removeGhostStructure();
        return;
      }

      const isNuke = unitType === UnitType.AtomBomb;
      const rocketDirectionUp =
        unitType === UnitType.AtomBomb || unitType === UnitType.HydrogenBomb
          ? this.uiState.rocketDirectionUp
          : undefined;
      this.eventBus.emit(
        new BuildUnitIntentEvent(
          unitType,
          targetTile,
          rocketDirectionUp,
          isNuke ? this.uiState.upgradeMultiplier || 1 : undefined,
          resolvedAllowBetrayal,
        ),
      );
      if (endsPlacement || !shouldPreserveGhostAfterBuild(unitType)) {
        this.removeGhostStructure();
      }
    } else {
      this.removeGhostStructure();
    }
  }

  private shouldBlockRecentAllyNuke(
    tile: TileRef,
    unitType: UnitType,
    allowBetrayal?: boolean,
  ): boolean {
    const duration = this.userSettings.nukeAllianceSafetyDuration();
    if (
      duration <= 0 ||
      (unitType !== UnitType.AtomBomb &&
        unitType !== UnitType.HydrogenBomb &&
        unitType !== UnitType.MIRV)
    ) {
      return false;
    }

    const alliances = this.game.myPlayer()?.alliances();
    if (!alliances?.length) return false;

    const currentTick = this.game.ticks();
    const freshAllies = new Map<number, number>();
    for (const a of alliances) {
      if (
        !this.usedSafetyAllies.has(a.id) &&
        currentTick - a.createdAt <= duration
      ) {
        const other = this.game.player(a.other);
        if (!other.isTraitor() && !other.isDisconnected()) {
          freshAllies.set(other.smallID(), a.id);
        }
      }
    }
    if (freshAllies.size === 0) return false;

    const broken =
      unitType === UnitType.MIRV
        ? [this.game.ownerID(tile)]
        : listNukeBreakAlliance({
            game: this.game,
            targetTile: tile,
            magnitude: this.game.config().nukeMagnitudes(unitType),
            threshold: this.game.config().nukeAllianceBreakThreshold(unitType),
          });

    let blocked = false;
    for (const smallId of broken) {
      const allianceId = freshAllies.get(smallId);
      if (allianceId !== undefined) {
        if (allowBetrayal !== false) {
          this.usedSafetyAllies.add(allianceId);
        }
        blocked = true;
      }
    }

    if (blocked) {
      this.view.triggerBlockedFlash(this.game.x(tile), this.game.y(tile));
    }
    return blocked;
  }

  private moveGhost(e: MouseMoveEvent): void {
    this.mouseMoved = true;
    this.touchPlacementMode = false;
    this.touchPreviewTile = null;
    this.mousePos.x = e.x;
    this.mousePos.y = e.y;
    this.syncGhostState();
    if (!this.ghostUnit) return;

    const currentTile = this.getHoveredTile();
    if (currentTile !== this.lastQueriedTileRef) {
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = currentTile;
        this.pendingTileRef = null;
        this.renderGhost();
      } else {
        this.pendingTileRef = currentTile;
      }
    } else if (this.isQueryInFlight && this.pendingTileRef !== null) {
      this.pendingTileRef = null;
    }
  }

  private handleTouchPlacement(e: TouchGhostPlacementEvent): void {
    this.touchPlacementMode = true;
    if (this.syncGhostState()) return;
    if (this.touchPreviewTile !== null && this.isNearTouchPreview(e.x, e.y)) {
      const preview = this.touchPreviewScreenPosition();
      if (preview !== null) {
        // A tap on an invalid structure drops it; nukes and boats stay.
        this.requestConfirmStructure(
          new MouseUpEvent(preview.x, preview.y),
          this.ghostUnit !== null &&
            Structures.has(this.ghostUnit.buildableUnit.type),
          this.touchConfirmTile(),
        );
      }
      return;
    }

    this.moveTouchPreview(e.x, e.y);
  }

  private moveTouchPreview(x: number, y: number, dragged = false): void {
    this.touchPlacementMode = true;
    this.touchPreviewDragged = dragged;
    if (this.syncGhostState()) return;
    if (!this.ghostUnit) {
      this.touchPlacementMode = false;
      return;
    }
    const point = this.transformHandler.screenToWorldCoordinatesFloat(x, y);
    const tile = { x: Math.floor(point.x), y: Math.floor(point.y) };
    if (!this.game.isValidCoord(tile.x, tile.y)) {
      // A drag past the map's edge leaves no tile under the ghost: hide it,
      // so letting go there drops the unit instead of building on the last
      // tile it crossed.
      if (dragged && this.touchPreviewTile !== null) {
        this.touchPreviewTile = null;
        this.touchPreviewPoint = null;
        this.renderGhost();
      }
      return;
    }
    const next = this.game.ref(tile.x, tile.y);
    this.touchPreviewPoint = point;
    if (next !== this.touchPreviewTile) {
      this.ghostResolved = false;
      this.resolvedGhostTile = undefined;
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = undefined;
      }
      if (this.lastGhostData !== null && !dragged) {
        this.lastGhostData = {
          ...this.lastGhostData,
          canBuild: false,
          canUpgrade: false,
        };
        this.resetCursorCaches();
      }
      if (this.ghostUnit) {
        Object.assign(this.ghostUnit.buildableUnit, {
          canBuild: false,
          canUpgrade: false,
        });
      }
    }
    this.touchPreviewTile = next;
    this.lastGhostQueryAt = 0;

    if (next !== this.lastQueriedTileRef) {
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = next;
        this.pendingTileRef = null;
        this.renderGhost();
      } else {
        this.pendingTileRef = next;
      }
    } else if (this.isQueryInFlight && this.pendingTileRef !== null) {
      this.pendingTileRef = null;
    }
  }

  private isNearTouchPreview(x: number, y: number): boolean {
    const preview = this.touchPreviewScreenPosition();
    return (
      preview !== null &&
      Math.hypot(x - preview.x, y - preview.y) <= TOUCH_CONFIRM_DISTANCE_PX
    );
  }

  /**
   * The tile a touch confirmation builds on: the tile the ghost is shown on.
   * A snapped preview (buildings only) shows on its placement tile, which the
   * player may still own after losing the touched tile; anything else,
   * including every nuke, uses the touched tile.
   */
  private touchConfirmTile(): TileRef | undefined {
    if (this.touchPreviewTile === null) return undefined;
    const ghost = this.lastGhostData;
    return ghost?.snapToPlacement === true
      ? this.game.ref(ghost.tileX, ghost.tileY)
      : this.touchPreviewTile;
  }

  private touchPreviewScreenPosition(): { x: number; y: number } | null {
    if (this.touchPreviewTile === null) return null;
    const point =
      this.lastGhostData?.snapToPlacement === true
        ? {
            x: this.lastGhostData.tileX + 0.5,
            y: this.lastGhostData.tileY + 0.5,
          }
        : this.touchPreviewWorld(this.touchPreviewTile);
    return this.transformHandler.worldToScreenCoordinates(
      new Cell(point.x, point.y),
    );
  }

  /** The touch point in the preview tile, or its center if it's elsewhere. */
  private touchPreviewWorld(tile: TileRef): { x: number; y: number } {
    const point = this.touchPreviewPoint;
    if (
      point !== null &&
      this.game.ref(Math.floor(point.x), Math.floor(point.y)) === tile
    ) {
      return point;
    }
    return { x: this.game.x(tile) + 0.5, y: this.game.y(tile) + 0.5 };
  }

  private createGhostStructure(type: PlayerBuildableUnitType | null) {
    if (type === null) return;
    this.ghostResolved = false;
    this.resolvedGhostTile = undefined;
    this.resetCursorCaches();
    this.ghostUnit = {
      buildableUnit: {
        type,
        canBuild: false,
        canUpgrade: false,
        cost: type === UnitType.Throne ? THRONE_COST : 0n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };
  }

  private clearGhostStructure(): void {
    this.querySeq++;
    this.ghostGeneration++;
    this.isQueryInFlight = false;
    this.lastQueriedTileRef = undefined;
    this.pendingTileRef = null;
    this.pendingConfirmations.length = 0;
    this.activeConfirmation = null;
    this.touchPreviewTile = null;
    this.ghostResolved = false;
    this.resolvedGhostTile = undefined;
    this.ghostUnit = null;
    this.lastGhostData = null;
    this.renderedGhostBuffer = null;
    this.resetCursorCaches();
    this.view.updateGhostPreview(null);
    this.clearNukeTrajectory();
  }

  private removeGhostStructure() {
    const hadGhost =
      this.ghostUnit !== null || this.uiState.ghostStructure !== null;
    this.touchPlacementMode = false;
    this.clearGhostStructure();
    this.uiState.ghostStructure = null;
    if (hadGhost) this.eventBus.emit(new ToggleStructureEvent(null));
  }

  private resolveGhostRangeLevel(
    buildableUnit: BuildableUnit,
  ): number | undefined {
    if (buildableUnit.type !== UnitType.SAMLauncher) return undefined;
    if (buildableUnit.canUpgrade !== false) {
      const existing = this.game.unit(buildableUnit.canUpgrade);
      if (existing) {
        return existing.level() + 1;
      } else {
        console.warn("Failed to find existing SAMLauncher for upgrade");
      }
    }
    return 1;
  }
}
