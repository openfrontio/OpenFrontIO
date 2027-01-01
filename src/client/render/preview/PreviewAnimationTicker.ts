/**
 * PreviewAnimationTicker — deterministic parametric simulation engine for cosmetic previews.
 *
 * Responsibilities:
 * 1. Simulates realistic unit trajectories (parabolic missile flights, boat patrols, MIRV cluster separation).
 * 2. Matches exact in-game flight speeds (10 tiles/s for nukes/boats, 15-22 tiles/s for MIRV/warheads).
 * 3. Drives single / 5-nuke salvo missile sequences and staggered sequential detonation events.
 * 4. Generates continuous trail histories, spiral ribbon geometry, and structure showcases.
 */

import {
  SAMPLE_FLOATS,
  type SpiralParams,
  type SpiralRibbon,
} from "../frame/SpiralTrails";
import { WAKE_TILES } from "../frame/TrailPaths";
import { MAX_EXPLOSION_DURATION_MS } from "../gl/passes/fx-pass";
import { TrainType } from "../types";
import type { UnitState } from "../types/Renderer";
import {
  UT_ATOM_BOMB,
  UT_CITY,
  UT_DEFENSE_POST,
  UT_FACTORY,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_MIRV_WARHEAD,
  UT_MISSILE_SILO,
  UT_PORT,
  UT_SAM_LAUNCHER,
  UT_TRAIN,
  UT_TRANSPORT,
  UT_WARSHIP,
} from "../types/UnitType";
import {
  getPreviewRailLoop,
  PREVIEW_CROSSING,
  PREVIEW_MAP_W,
  PREVIEW_RAIL_STATIONS,
  PREVIEW_SCENE,
  previewTileRef,
} from "./PreviewMap";

export type CosmeticPreviewMode =
  | "SKIN"
  | "BUILDING"
  | "WARSHIP_BOAT_TRAIL"
  | "NUKE_MISSILE_TRAIL"
  | "MIRV_CLUSTER"
  | "NUKE_EXPLOSION"
  | "TRAIN"
  | "RAILROAD";

export interface DetonationEvent {
  unitType: string;
  x: number;
  y: number;
}

export interface PreviewAnimationSnapshot {
  /** Mobile units, drawn by UnitPass. */
  units: UnitState[];
  /** Buildings, drawn by StructurePass. */
  structures?: UnitState[];
  spiralRibbons: SpiralRibbon[];
  trailPoints: Array<{
    x: number;
    y: number;
    isNuke: boolean;
    timestamp?: number;
  }>;
  detonationEvents: DetonationEvent[];
  isNewCycle?: boolean;
}

export interface PreviewAnimationConfig {
  mode: CosmeticPreviewMode;
  cosmeticUnitType?: string;
  structureLevel?: number;
  spiralParams?: SpiralParams | null;
  /** How long the blast really lasts. */
  explosionDurationSec?: number;
  salvoMode?: boolean;
  /** 30 blasts of the bomb in one second, instead of its flight. */
  crowd?: boolean;
  /**
   * Leaves out the flight up to just before the first impact, on every loop, and
   * most of the wait after the last blast.
   */
  startsAtImpact?: boolean;
  /** The middle of a ship's patrol, instead of the open sea. */
  patrolAt?: { x: number; y: number };
  /** The transport goes along PREVIEW_CROSSING and lands, instead of its patrol. */
  crosses?: boolean;
}

/** One simulated tick. `lastPos` trails `pos` by this much, as in a match. */
const TICK_SEC = 0.1;
const NUKE_FLIGHT_DURATION_SEC = 3.4;
/** How long before the first impact a scene that starts at it begins. */
const IMPACT_LEAD_SEC = 0.3;
/** How long after its last blast is over such a scene begins again. */
const IMPACT_PAUSE_SEC = 0.6;
const SALVO_COUNT = 5;
const SALVO_STAGGER_SEC = 0.1;
const CROWD_COLUMNS = 6;
const CROWD_ROWS = 5;
const CROWD_SIZE = CROWD_COLUMNS * CROWD_ROWS;
const CROWD_SPAN_SEC = 1;
/** Before the first: a scene that waits at its start must not fire it. */
const CROWD_LEAD_SEC = 0.1;
/** Tiles between the blasts, so that they can be told apart. */
const CROWD_SPACING: Readonly<Record<string, { x: number; y: number }>> = {
  [UT_ATOM_BOMB]: { x: 64, y: 56 },
  // They still overlap: 30 of these side by side would not fit on the map.
  [UT_HYDROGEN_BOMB]: { x: 160, y: 140 },
  [UT_MIRV_WARHEAD]: { x: 48, y: 44 },
};
/** A blast plays out in full before the cycle restarts, up to the FX limit. */
const MAX_EXPLOSION_SEC = MAX_EXPLOSION_DURATION_MS / 1000;
const MIRV_SEP_TIME_SEC = 2.0;
const MIRV_FLIGHT_DURATION_SEC = 3.8;
const BOAT_CYCLE_DURATION_SEC = 19.2;
/** The tiles of a crossing. A transport goes one in each tick. */
const CROSSING = crossingTiles();
/** With time at the end for its wake to go, and a little for the empty sea. */
const CROSSING_SEC = (CROSSING.length + WAKE_TILES + 6) * TICK_SEC;
/** How far behind a ship the middle of its wake's view is: 6 tiles. */
const WAKE_VIEW_SEC = 0.6;
// In-game train geometry: TrainExecution moves 2 tiles per tick with cars
// 2 tiles apart; TrainStationExecution runs 5 carriages between the engines.
const TRAIN_TILES_PER_SEC = 20;
const TRAIN_CAR_SPACING = 2;
const TRAIN_CARRIAGES = 5;

const LAND = PREVIEW_SCENE.land;
const OCEAN = PREVIEW_SCENE.ocean;
const COAST = PREVIEW_SCENE.coast;
const at = (
  origin: { x: number; y: number },
  dx: number,
  dy: number,
): { x: number; y: number } => ({ x: origin.x + dx, y: origin.y + dy });

/** What explodes at the end of a scene's flight. */
export function landingBomb(
  mode: CosmeticPreviewMode,
  cosmeticUnitType: string | undefined,
): string {
  if (mode === "MIRV_CLUSTER") return UT_MIRV_WARHEAD;
  return cosmeticUnitType === UT_ATOM_BOMB ? UT_ATOM_BOMB : UT_HYDROGEN_BOMB;
}

/** Where a single bomb lands: just off the inland scene center. */
export const NUKE_IMPACT = at(LAND, 4, -16);

/** Where a crowd's blasts land, in the order they do. The same every time. */
export function crowdTargets(unitType: string): { x: number; y: number }[] {
  const spacing = CROWD_SPACING[unitType];
  return Array.from({ length: CROWD_SIZE }, (_, i) => {
    // 13 has no factor in common with 30: every place once, jumping about.
    const place = (i * 13) % CROWD_SIZE;
    const column = place % CROWD_COLUMNS;
    const row = Math.floor(place / CROWD_COLUMNS);
    return at(
      LAND,
      (column - (CROWD_COLUMNS - 1) / 2) * spacing.x,
      (row - (CROWD_ROWS - 1) / 2) * spacing.y,
    );
  });
}

// 8 radial scatter targets (radius ~64 tiles) around the inland scene center.
export const MIRV_WARHEAD_TARGETS = [
  at(LAND, 64, 0), // East
  at(LAND, 45, 45), // South-East
  at(LAND, 0, 64), // South
  at(LAND, -45, 45), // South-West
  at(LAND, -64, 0), // West
  at(LAND, -45, -45), // North-West
  at(LAND, 0, -64), // North
  at(LAND, 45, -45), // North-East
];
/** Where a MIRV splits into its warheads. */
const MIRV_APEX = at(LAND, -36, -86);
const MIRV_FARTHEST_TARGET = 154.2;

/** When a MIRV's warhead lands: the nearer its target, the sooner. */
function warheadHitSec(target: { x: number; y: number }): number {
  const distance = Math.hypot(target.x - MIRV_APEX.x, target.y - MIRV_APEX.y);
  return (
    MIRV_SEP_TIME_SEC +
    (MIRV_FLIGHT_DURATION_SEC - MIRV_SEP_TIME_SEC) *
      (0.88 + 0.12 * (distance / MIRV_FARTHEST_TARGET))
  );
}

function crossingTiles(): { x: number; y: number }[] {
  const { from, turn, to } = PREVIEW_CROSSING;
  const tiles = [];
  for (let x = from.x; x < turn.x; x++) tiles.push({ x, y: turn.y });
  for (let y = turn.y; y >= to.y; y--) tiles.push({ x: to.x, y });
  return tiles;
}

/** A time in a ship's patrol, also for one from before it began. */
const boatTime = (time: number) =>
  ((time % BOAT_CYCLE_DURATION_SEC) + BOAT_CYCLE_DURATION_SEC) %
  BOAT_CYCLE_DURATION_SEC;

/** Which of its tiles a crossing is on. */
const crossingStep = (time: number) => Math.floor(time / TICK_SEC);

export class PreviewAnimationTicker {
  private readonly ribbonBuffer = new Float32Array(512 * SAMPLE_FLOATS);
  private lastCycleIndex = -1;
  private detonatedWarheads = new Set<number>();
  private detonatedNukes = new Set<number>();
  /** The loop to keep to instead of the scene's own, or 0. */
  private loopSec = 0;

  constructor(
    private config: PreviewAnimationConfig,
    private startTime = performance.now(),
  ) {}

  /**
   * Swap the spiral settings without restarting: the clock and the
   * detonation state carry on, so a trail in flight keeps flying.
   */
  setSpiralParams(spiralParams: SpiralParams | null): void {
    this.config = { ...this.config, spiralParams };
  }

  /**
   * Loop every so many seconds, for a scene in step with another: a shorter one waits
   * at its end. 0 is the scene's own loop. At `now` the scene carries on from where it
   * is; one that is already past the end of its new loop starts the next.
   */
  setLoopSec(loopSec: number, now: number): void {
    const before = this.loopSec || this.ownLoopSec;
    const after = loopSec || this.ownLoopSec;
    this.loopSec = loopSec;
    if (before === after || before === 0 || after === 0) return;
    const elapsed = Math.max(0, (now - this.startTime) / 1000);
    const loop = Math.floor(elapsed / before);
    const time = elapsed % before;
    const moved = time < after ? loop * after + time : (loop + 1) * after;
    this.startTime = now - moved * 1000;
  }

  /** How long the scene takes until it starts again. 0 for one that stands still. */
  get ownLoopSec(): number {
    if (this.config.crowd) return this.getCrowdCycleDuration();
    switch (this.config.mode) {
      case "SKIN":
      case "BUILDING":
        return 0;
      case "WARSHIP_BOAT_TRAIL":
        return this.config.crosses ? CROSSING_SEC : BOAT_CYCLE_DURATION_SEC;
      case "TRAIN":
      case "RAILROAD":
        return getPreviewRailLoop().path.length / TRAIN_TILES_PER_SEC;
      case "MIRV_CLUSTER":
        return this.getMIRVCycleDuration() - this.getCycleStart();
      case "NUKE_MISSILE_TRAIL":
      case "NUKE_EXPLOSION":
      default:
        return this.getNukeCycleDuration() - this.getCycleStart();
    }
  }

  /** How long a cycle goes on after its last impact. */
  private afterImpactSec(): number {
    const expDur = this.config.explosionDurationSec ?? 3.5;
    if (this.config.startsAtImpact) return expDur + IMPACT_PAUSE_SEC;
    return Math.min(Math.max(expDur, 2.5), MAX_EXPLOSION_SEC) + 0.5;
  }

  private getNukeCycleDuration(): number {
    const salvoExtra = this.config.salvoMode
      ? (SALVO_COUNT - 1) * SALVO_STAGGER_SEC
      : 0;
    return NUKE_FLIGHT_DURATION_SEC + salvoExtra + this.afterImpactSec();
  }

  private getMIRVCycleDuration(): number {
    return MIRV_FLIGHT_DURATION_SEC + this.afterImpactSec();
  }

  private getCrowdCycleDuration(): number {
    return CROWD_LEAD_SEC + CROWD_SPAN_SEC + this.afterImpactSec();
  }

  /** How far into its flight a cycle begins. */
  private getCycleStart(): number {
    if (!this.config.startsAtImpact) return 0;
    // For a MIRV, the warhead that the close view looks at.
    const impact =
      this.config.mode === "MIRV_CLUSTER"
        ? warheadHitSec(MIRV_WARHEAD_TARGETS[0])
        : NUKE_FLIGHT_DURATION_SEC;
    return impact - IMPACT_LEAD_SEC;
  }

  /** Forgets what has gone off when a new cycle begins, and says whether one has. */
  private startCycle(cycleIdx: number, detonated: Set<number>): boolean {
    if (cycleIdx === this.lastCycleIndex) return false;
    this.lastCycleIndex = cycleIdx;
    detonated.clear();
    return true;
  }

  /** Since the scene began. A crossing goes by whole ticks, so that none has two steps. */
  private elapsedSec(now: number): number {
    if (!this.config.crosses) return Math.max(0, (now - this.startTime) / 1000);
    const tickAt = (ms: number) => Math.floor(ms / (TICK_SEC * 1000));
    // A hair more, as many tenths come out just under what they should be.
    return Math.max(0, tickAt(now) - tickAt(this.startTime)) * TICK_SEC + 1e-6;
  }

  sample(now: number): PreviewAnimationSnapshot {
    const elapsed = this.elapsedSec(now);

    const loopSec = this.loopSec || this.ownLoopSec;
    const time = elapsed % loopSec;
    const loop = Math.floor(elapsed / loopSec);

    if (this.config.crowd) return this.sampleCrowd(time, loop);

    switch (this.config.mode) {
      case "SKIN":
        return this.sampleSkin();
      case "BUILDING":
        return this.sampleAllBuildings();
      case "WARSHIP_BOAT_TRAIL":
        return this.config.crosses
          ? this.sampleCrossing(time)
          : this.sampleWarship(time);
      case "TRAIN":
      case "RAILROAD":
        // On its own it goes round and round, so it has no start to go back to.
        return this.sampleTrain(this.loopSec ? time : elapsed);
      case "MIRV_CLUSTER":
        return this.sampleMIRV(this.getCycleStart() + time, loop);
      case "NUKE_MISSILE_TRAIL":
      case "NUKE_EXPLOSION":
      default:
        return this.sampleNuke(this.getCycleStart() + time, loop);
    }
  }

  /**
   * What a camera that goes along looks at: the middle of the ship or the train, or a
   * place on its wake. Null in a scene without one.
   */
  followPoint(now: number): { x: number; y: number } | null {
    const elapsed = this.elapsedSec(now);
    const time = elapsed % (this.loopSec || this.ownLoopSec);
    let pos: { x: number; y: number };
    if (this.config.crosses) {
      const step = crossingStep(time - WAKE_VIEW_SEC);
      pos = CROSSING[Math.min(Math.max(0, step), CROSSING.length - 1)];
    } else if (this.config.mode === "WARSHIP_BOAT_TRAIL") {
      const hasWake = this.config.cosmeticUnitType === UT_TRANSPORT;
      pos = this.boatAt(boatTime(time - (hasWake ? WAKE_VIEW_SEC : 0)));
    } else if (this.config.mode === "TRAIN") {
      const { path } = getPreviewRailLoop();
      const head = Math.floor(
        (this.loopSec ? time : elapsed) * TRAIN_TILES_PER_SEC,
      );
      // Half of the cars behind the engine.
      const middle = head - ((TRAIN_CARRIAGES + 1) / 2) * TRAIN_CAR_SPACING;
      const ref = path[((middle % path.length) + path.length) % path.length];
      pos = { x: ref % PREVIEW_MAP_W, y: Math.floor(ref / PREVIEW_MAP_W) };
    } else return null;
    // Units are drawn in the middle of whole tiles.
    return { x: Math.floor(pos.x) + 0.5, y: Math.floor(pos.y) + 0.5 };
  }

  private sampleSkin(): PreviewAnimationSnapshot {
    const cityTile = previewTileRef(LAND.x - 52, LAND.y - 36);
    const city = createBaseUnitState(1, UT_CITY, cityTile, cityTile);
    city.level = 1;
    city.underConstruction = false;

    return {
      units: [],
      structures: [city],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents: [],
    };
  }

  private sampleAllBuildings(): PreviewAnimationSnapshot {
    const buildingLayouts: Array<{
      type: string;
      x: number;
      y: number;
      level: number;
    }> = [
      // Port on the shoreline tile, everything else inland to the north.
      { type: UT_PORT, ...COAST, level: 2 },
      { type: UT_CITY, ...at(COAST, -36, -52), level: 3 },
      { type: UT_FACTORY, ...at(COAST, 36, -52), level: 2 },
      { type: UT_DEFENSE_POST, ...at(COAST, -56, -20), level: 2 },
      { type: UT_SAM_LAUNCHER, ...at(COAST, 56, -20), level: 1 },
      { type: UT_MISSILE_SILO, ...at(COAST, 0, -92), level: 1 },
    ];

    const units: UnitState[] = buildingLayouts.map((b, idx) => {
      const tileRef = previewTileRef(b.x, b.y);
      const unit = createBaseUnitState(idx + 1, b.type, tileRef, tileRef);
      unit.level = b.level;
      unit.underConstruction = false;
      return unit;
    });

    return {
      units: [],
      structures: units,
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents: [],
    };
  }

  /**
   * A 7-car train (engine, 5 loaded carriages, tail engine) circling the
   * preview rail loop between a city and a factory, at in-game speed and
   * spacing. Used for both the train and railroad cosmetics.
   */
  private sampleTrain(elapsed: number): PreviewAnimationSnapshot {
    const { path } = getPreviewRailLoop();
    const n = path.length;
    // The engine advances whole tiles, like TrainExecution.
    const head = Math.floor(elapsed * TRAIN_TILES_PER_SEC);
    const tilesPerTick = TRAIN_TILES_PER_SEC * TICK_SEC;
    const tileBehind = (offset: number) =>
      path[(((head - offset) % n) + n) % n];
    const car = (
      id: number,
      trainType: TrainType,
      offset: number,
      loaded: boolean | null,
    ): UnitState => {
      const unit = createBaseUnitState(
        id,
        UT_TRAIN,
        tileBehind(offset),
        tileBehind(offset + tilesPerTick),
      );
      unit.trainType = trainType;
      unit.loaded = loaded;
      return unit;
    };

    const units: UnitState[] = [car(1, TrainType.Engine, 0, null)];
    for (let i = 0; i < TRAIN_CARRIAGES; i++) {
      units.push(
        car(2 + i, TrainType.Carriage, (i + 1) * TRAIN_CAR_SPACING, true),
      );
    }
    units.push(
      car(
        2 + TRAIN_CARRIAGES,
        TrainType.TailEngine,
        (TRAIN_CARRIAGES + 1) * TRAIN_CAR_SPACING,
        null,
      ),
    );

    const station = (
      id: number,
      type: string,
      tile: { x: number; y: number },
    ) => {
      const ref = previewTileRef(tile.x, tile.y);
      const unit = createBaseUnitState(id, type, ref, ref);
      unit.level = 2;
      unit.hasTrainStation = true;
      return unit;
    };

    return {
      units,
      structures: [
        station(100, UT_CITY, PREVIEW_RAIL_STATIONS.city),
        station(101, UT_FACTORY, PREVIEW_RAIL_STATIONS.factory),
      ],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents: [],
    };
  }

  /**
   * Where the ship is on its square patrol, at a boatTime. `lag` is how many seconds
   * behind that, though not from before the last turn: a hull never cuts a corner.
   */
  private boatAt(time: number, lag = 0): { x: number; y: number } {
    const middle = this.config.patrolAt ?? OCEAN;
    const waypoints = [
      at(middle, -24, -24),
      at(middle, 24, -24),
      at(middle, 24, 24),
      at(middle, -24, 24),
    ];
    const segmentDuration = BOAT_CYCLE_DURATION_SEC / 4;
    const segIdx = Math.min(3, Math.floor(time / segmentDuration));
    const segT = Math.max(
      0,
      (time % segmentDuration) / segmentDuration - lag / segmentDuration,
    );
    const from = waypoints[segIdx];
    const to = waypoints[(segIdx + 1) % 4];
    return {
      x: from.x + (to.x - from.x) * segT,
      y: from.y + (to.y - from.y) * segT,
    };
  }

  /** A transport on its way to the shore, with the line of the tiles it has been on. */
  private sampleCrossing(time: number): PreviewAnimationSnapshot {
    const step = crossingStep(time);
    const snapshot: PreviewAnimationSnapshot = {
      units: [],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents: [],
    };
    // It has landed.
    if (step >= CROSSING.length) return snapshot;
    const ref = (at: number) => {
      const { x, y } = CROSSING[Math.max(0, at)];
      return previewTileRef(x, y);
    };
    snapshot.units.push(
      createBaseUnitState(1, UT_TRANSPORT, ref(step), ref(step - 1)),
    );
    for (const tile of CROSSING.slice(0, step + 1))
      snapshot.trailPoints.push({ ...tile, isNuke: false });
    return snapshot;
  }

  private sampleWarship(time: number): PreviewAnimationSnapshot {
    const safeTime = boatTime(time);
    const { x: currentX, y: currentY } = this.boatAt(safeTime);
    const { x: prevX, y: prevY } = this.boatAt(safeTime, TICK_SEC);

    const pos = Math.floor(currentY) * PREVIEW_MAP_W + Math.floor(currentX);
    const lastPos = Math.floor(prevY) * PREVIEW_MAP_W + Math.floor(prevX);

    const unitType =
      this.config.cosmeticUnitType === UT_TRANSPORT ? UT_TRANSPORT : UT_WARSHIP;
    const ship = createBaseUnitState(1, unitType, pos, lastPos);

    const trailPoints: Array<{
      x: number;
      y: number;
      isNuke: boolean;
      timestamp?: number;
    }> = [];
    // Only transports leave a wake in-game (GameView TRAIL_TYPES); a warship
    // cosmetic recolors the hull, not a trail.
    if (unitType !== UT_TRANSPORT) {
      return {
        units: [ship],
        spiralRibbons: [],
        trailPoints,
        detonationEvents: [],
      };
    }
    let lastPt: { x: number; y: number } | null = null;
    const trailSteps = 100;
    const maxTrailSec = 8.0;

    for (let i = 0; i <= trailSteps; i++) {
      const past = this.boatAt(
        boatTime(safeTime - (i / trailSteps) * maxTrailSec),
      );
      const curPt = { x: Math.round(past.x), y: Math.round(past.y) };
      const timestamp = Math.max(
        0,
        Math.floor((safeTime - (i / trailSteps) * maxTrailSec) * 10),
      );

      if (lastPt) {
        appendTrailSegment(lastPt, curPt, false, timestamp, trailPoints);
      } else {
        trailPoints.push({ x: curPt.x, y: curPt.y, isNuke: false, timestamp });
      }
      lastPt = curPt;
    }

    return {
      units: [ship],
      spiralRibbons: [],
      trailPoints,
      detonationEvents: [],
    };
  }

  private sampleCrowd(
    time: number,
    cycleIdx: number,
  ): PreviewAnimationSnapshot {
    const isNewCycle = this.startCycle(cycleIdx, this.detonatedNukes);

    const unitType = landingBomb(
      this.config.mode,
      this.config.cosmeticUnitType,
    );
    const detonationEvents: DetonationEvent[] = [];
    crowdTargets(unitType).forEach((target, i) => {
      const hitTime = CROWD_LEAD_SEC + (i * CROWD_SPAN_SEC) / CROWD_SIZE;
      if (time < hitTime || this.detonatedNukes.has(i)) return;
      this.detonatedNukes.add(i);
      detonationEvents.push({ unitType, ...target });
    });

    return {
      units: [],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents,
      isNewCycle,
    };
  }

  private sampleNuke(time: number, cycleIdx: number): PreviewAnimationSnapshot {
    const isNewCycle = this.startCycle(cycleIdx, this.detonatedNukes);

    const flightDuration = NUKE_FLIGHT_DURATION_SEC;
    const isSalvo = !!this.config.salvoMode;
    const salvoCount = isSalvo ? SALVO_COUNT : 1;
    const unitType = landingBomb(
      this.config.mode,
      this.config.cosmeticUnitType,
    );

    // Launched from the south-west.
    const p0 = at(LAND, -156, 114);
    const p1 = NUKE_IMPACT;
    const arcHeight = 80;

    const units: UnitState[] = [];
    const detonationEvents: DetonationEvent[] = [];
    // Furthest tail head among in-flight nukes. Trails and ribbons are stamped
    // up to lastPos (one tick behind), like TrailManager/SpiralTrails in-game,
    // so they never lead the smoothed missile.
    let maxPrevT = 0;

    for (let i = 0; i < salvoCount; i++) {
      const launchTime = i * SALVO_STAGGER_SEC;
      const hitTime = flightDuration + launchTime;

      if (time >= launchTime && time < hitTime) {
        const flightTime = time - launchTime;
        const t = Math.min(1, flightTime / flightDuration);
        const prevT = Math.max(0, (flightTime - TICK_SEC) / flightDuration);
        maxPrevT = Math.max(maxPrevT, prevT);

        const x = p0.x + (p1.x - p0.x) * t;
        const y = p0.y + (p1.y - p0.y) * t - 4 * arcHeight * t * (1 - t);

        const prevX = p0.x + (p1.x - p0.x) * prevT;
        const prevY =
          p0.y + (p1.y - p0.y) * prevT - 4 * arcHeight * prevT * (1 - prevT);

        const pos = Math.floor(y) * PREVIEW_MAP_W + Math.floor(x);
        const lastPos = Math.floor(prevY) * PREVIEW_MAP_W + Math.floor(prevX);
        units.push(createBaseUnitState(1 + i, unitType, pos, lastPos));
      } else if (time >= hitTime) {
        if (!this.detonatedNukes.has(i)) {
          this.detonatedNukes.add(i);
          detonationEvents.push({ unitType, x: p1.x, y: p1.y });
        }
      }
    }

    const spiralRibbons: SpiralRibbon[] = [];
    if (units.length > 0 && maxPrevT > 0) {
      const ribbon = this.buildSpiralRibbon(1, maxPrevT, p0, p1, arcHeight);
      if (ribbon) spiralRibbons.push(ribbon);
    }

    // A trail lives exactly as long as its nuke: in-game TrailManager clears
    // the tiles the tick the unit dies, so nothing lingers under the explosion.
    const trailPoints: Array<{
      x: number;
      y: number;
      isNuke: boolean;
      timestamp?: number;
    }> = [];

    if (units.length > 0) {
      let lastPt: { x: number; y: number } | null = null;
      const steps = Math.floor(maxPrevT * 100);
      for (let s = 0; s <= steps; s++) {
        const u = s / 100;
        const curPt = {
          x: Math.round(p0.x + (p1.x - p0.x) * u),
          y: Math.round(p0.y + (p1.y - p0.y) * u - 4 * arcHeight * u * (1 - u)),
        };
        const timestamp = Math.floor(u * flightDuration * 10);
        if (lastPt) {
          appendTrailSegment(lastPt, curPt, true, timestamp, trailPoints);
        } else {
          trailPoints.push({ x: curPt.x, y: curPt.y, isNuke: true, timestamp });
        }
        lastPt = curPt;
      }
    }

    return {
      units,
      spiralRibbons,
      trailPoints,
      detonationEvents,
      isNewCycle,
    };
  }

  private sampleMIRV(time: number, cycleIdx: number): PreviewAnimationSnapshot {
    const isNewCycle = this.startCycle(cycleIdx, this.detonatedWarheads);

    const sepTime = MIRV_SEP_TIME_SEC;
    const flightDuration = MIRV_FLIGHT_DURATION_SEC;
    const p0 = at(LAND, -156, 114);
    const pApex = MIRV_APEX;

    if (time < sepTime) {
      return {
        ...this.sampleMIRVCarrier(time, sepTime, p0, pApex),
        isNewCycle,
      };
    }

    const detonationEvents: DetonationEvent[] = [];
    for (let i = 0; i < MIRV_WARHEAD_TARGETS.length; i++) {
      const tgt = MIRV_WARHEAD_TARGETS[i];
      const hitTime = warheadHitSec(tgt);
      if (time >= hitTime && !this.detonatedWarheads.has(i)) {
        this.detonatedWarheads.add(i);
        detonationEvents.push({
          unitType: UT_MIRV_WARHEAD,
          x: tgt.x,
          y: tgt.y,
        });
      }
    }

    if (time < flightDuration) {
      const warheadSnap = this.sampleMIRVWarheads(
        time,
        sepTime,
        flightDuration,
        pApex,
      );
      return {
        ...warheadSnap,
        detonationEvents: [
          ...warheadSnap.detonationEvents,
          ...detonationEvents,
        ],
        isNewCycle,
      };
    }

    // All warheads have hit: their trails died with them, like in-game.
    return {
      units: [],
      spiralRibbons: [],
      trailPoints: [],
      detonationEvents,
      isNewCycle,
    };
  }

  private sampleMIRVCarrier(
    time: number,
    sepTime: number,
    p0: { x: number; y: number },
    pApex: { x: number; y: number },
  ): PreviewAnimationSnapshot {
    const t = Math.min(1, time / sepTime);
    const x = p0.x + (pApex.x - p0.x) * t;
    const arcHeight = 90;
    const y = p0.y + (pApex.y - p0.y) * t - 4 * arcHeight * t * (1 - t);

    const prevT = Math.max(0, (time - TICK_SEC) / sepTime);
    const prevX = p0.x + (pApex.x - p0.x) * prevT;
    const prevY =
      p0.y + (pApex.y - p0.y) * prevT - 4 * arcHeight * prevT * (1 - prevT);

    const pos = Math.floor(y) * PREVIEW_MAP_W + Math.floor(x);
    const lastPos = Math.floor(prevY) * PREVIEW_MAP_W + Math.floor(prevX);
    const carrier = createBaseUnitState(1, UT_MIRV, pos, lastPos);

    const trailPoints: Array<{
      x: number;
      y: number;
      isNuke: boolean;
      timestamp?: number;
    }> = [];
    let lastPt: { x: number; y: number } | null = null;
    const steps = Math.floor(prevT * 60);

    for (let s = 0; s <= steps; s++) {
      const u = s / 60;
      const curPt = {
        x: Math.round(p0.x + (pApex.x - p0.x) * u),
        y: Math.round(
          p0.y + (pApex.y - p0.y) * u - 4 * arcHeight * u * (1 - u),
        ),
      };
      const timestamp = Math.floor(u * sepTime * 10);
      if (lastPt) {
        appendTrailSegment(lastPt, curPt, true, timestamp, trailPoints);
      } else {
        trailPoints.push({ x: curPt.x, y: curPt.y, isNuke: true, timestamp });
      }
      lastPt = curPt;
    }

    return {
      units: [carrier],
      spiralRibbons: [],
      trailPoints,
      detonationEvents: [],
    };
  }

  private sampleMIRVWarheads(
    time: number,
    sepTime: number,
    flightDuration: number,
    pApex: { x: number; y: number },
  ): PreviewAnimationSnapshot {
    const units: UnitState[] = [];
    const trailPoints: Array<{
      x: number;
      y: number;
      isNuke: boolean;
      timestamp?: number;
    }> = [];

    for (let i = 0; i < MIRV_WARHEAD_TARGETS.length; i++) {
      const target = MIRV_WARHEAD_TARGETS[i];
      const hitTime = warheadHitSec(target);
      // A warhead that has hit is gone, and so is its trail (as in-game).
      if (time >= hitTime) continue;
      const t = Math.min(1, (time - sepTime) / (hitTime - sepTime));
      const prevT = Math.max(
        0,
        (time - TICK_SEC - sepTime) / (hitTime - sepTime),
      );

      const wx = pApex.x + (target.x - pApex.x) * t;
      const wy =
        pApex.y + (target.y - pApex.y) * t - 25 * Math.sin(t * Math.PI);

      const prevWx = pApex.x + (target.x - pApex.x) * prevT;
      const prevWy =
        pApex.y + (target.y - pApex.y) * prevT - 25 * Math.sin(prevT * Math.PI);

      const wPos = Math.floor(wy) * PREVIEW_MAP_W + Math.floor(wx);
      const wLastPos = Math.floor(prevWy) * PREVIEW_MAP_W + Math.floor(prevWx);

      units.push(createBaseUnitState(100 + i, UT_MIRV_WARHEAD, wPos, wLastPos));

      let lastPt: { x: number; y: number } | null = null;
      const steps = Math.floor(prevT * 60);
      for (let s = 0; s <= steps; s++) {
        const u = s / 60;
        const curPt = {
          x: Math.round(pApex.x + (target.x - pApex.x) * u),
          y: Math.round(
            pApex.y + (target.y - pApex.y) * u - 25 * Math.sin(u * Math.PI),
          ),
        };
        const timestamp = Math.floor(
          sepTime * 10 + u * (flightDuration - sepTime) * 10,
        );
        if (lastPt) {
          appendTrailSegment(lastPt, curPt, true, timestamp, trailPoints);
        } else {
          trailPoints.push({
            x: curPt.x,
            y: curPt.y,
            isNuke: true,
            timestamp,
          });
        }
        lastPt = curPt;
      }
    }

    return {
      units,
      spiralRibbons: [],
      trailPoints,
      detonationEvents: [],
    };
  }

  private buildSpiralRibbon(
    id: number,
    progress: number,
    p0: { x: number; y: number },
    p1: { x: number; y: number },
    arcH: number,
  ): SpiralRibbon | null {
    const params = this.config.spiralParams;
    if (!params) return null;

    const sampleCount = Math.max(2, Math.floor(progress * 180));
    let cumulativeDist = 0;
    let lastX = p0.x;
    let lastY = p0.y;

    for (let i = 0; i < sampleCount; i++) {
      const u = i / 180;
      const cx = p0.x + (p1.x - p0.x) * u;
      const cy = p0.y + (p1.y - p0.y) * u - 4 * arcH * u * (1 - u);
      const segDist = Math.hypot(cx - lastX, cy - lastY);
      cumulativeDist += segDist;

      const idx = i * SAMPLE_FLOATS;
      this.ribbonBuffer[idx] = cx;
      this.ribbonBuffer[idx + 1] = cy;
      this.ribbonBuffer[idx + 2] = -(cy - lastY) / (segDist || 1);
      this.ribbonBuffer[idx + 3] = (cx - lastX) / (segDist || 1);
      this.ribbonBuffer[idx + 4] = cumulativeDist;

      lastX = cx;
      lastY = cy;
    }

    const pitch = Math.max(params.radius * 4, 8);
    return {
      id,
      radius: params.radius,
      strands: params.strands,
      twist: (2 * Math.PI) / pitch,
      rotationSpeed: params.rotationSpeed,
      colors: params.colors,
      headDist: cumulativeDist,
      sampleCount,
      samples: this.ribbonBuffer,
    };
  }
}

function bresenhamLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plot: (x: number, y: number) => void,
): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let cx = x0;
  let cy = y0;

  for (;;) {
    plot(cx, cy);
    if (cx === x1 && cy === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      cx += sx;
    }
    if (e2 <= dx) {
      err += dx;
      cy += sy;
    }
  }
}

/**
 * Appends rasterized line segments into the trail points array using Bresenham algorithm.
 */
function appendTrailSegment(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  isNuke: boolean,
  timestamp: number,
  out: Array<{ x: number; y: number; isNuke: boolean; timestamp?: number }>,
): void {
  bresenhamLine(p0.x, p0.y, p1.x, p1.y, (bx, by) => {
    out.push({ x: bx, y: by, isNuke, timestamp });
  });
}

function createBaseUnitState(
  id: number,
  unitType: string,
  pos: number,
  lastPos: number,
): UnitState {
  return {
    id,
    unitType,
    ownerID: 1,
    lastOwnerID: null,
    pos,
    lastPos,
    isActive: true,
    reachedTarget: false,
    retreating: false,
    targetable: true,
    waitTicks: 0,
    markedForDeletion: false,
    health: null,
    underConstruction: false,
    targetUnitId: null,
    targetTile: null,
    troops: 10,
    missileTimerQueue: [],
    lastDeparture: 0,
    level: 1,
    veterancy: 0,
    hasTrainStation: false,
    trainType: null,
    loaded: null,
    constructionStartTick: null,
    samUpgradeStartTick: null,
    samUpgradeStartRange: null,
    samUpgradeTargetLevel: null,
    samUpgradeDuration: null,
  };
}
