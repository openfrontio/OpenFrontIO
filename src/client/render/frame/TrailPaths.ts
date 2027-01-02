/**
 * TrailPaths: where units with a detailed trail have just been.
 *
 * Like SpiralTrails it records a path as points along the way, each with the
 * direction across the path and the distance from where the path starts. That is the
 * launch point if the unit was seen setting off. Otherwise it is where the unit was
 * then: after joining a match, after a jump in a replay, when the owner's look came
 * later than the unit, or when the unit jumped. Unlike SpiralTrails:
 *   - only the last part of a path is kept, as far as a trail reaches back;
 *   - a path outlives its unit. Its distance keeps growing, so the trail ages
 *     and is gone once the last point is too old, instead of vanishing.
 *
 * A nuke's path is kept as it was flown. A boat goes tile by tile, in steps, so
 * its path is smoothed.
 */

import type { UnitState } from "../types";
import { SMOOTHED_NUKE_TYPES, UT_MIRV_WARHEAD, UT_TRANSPORT } from "../types";
import { SAMPLE_FLOATS } from "./SpiralTrails";

export type TrailPathKind = "boat" | "nuke";

/** What a boat's path is for: the picture of a wake that moves, or only a line. */
export type BoatPathUse = "wake" | "line";

/** How far behind a boat its wake reaches, in tiles. */
export const WAKE_TILES = 22;
/** How much of a nuke's path is kept. The last spark of a flame tail is 164 tiles back. */
export const NUKE_TRAIL_TILES = 168;

/** The most nuke paths at a time. More nukes leave today's line until one is free. */
export const MAX_NUKE_PATHS = 255;

/** Each kind has its own slots, so that both can be in one picture. */
export const FIRST_BOAT_SLOT = MAX_NUKE_PATHS + 1;
const FIRST_SLOT: Record<TrailPathKind, number> = {
  nuke: 1,
  boat: FIRST_BOAT_SLOT,
};

/**
 * The recent path of one unit, exposed to the renderer as a live ref. `Look` is
 * whatever the renderer needs to know about the owner's trail. When a unit jumps it
 * gets a new path: another object, with the same id and maybe the same slot.
 */
export interface TrailPath<Look = unknown> {
  /** The unit's. */
  readonly id: number;
  /** Another number for each path, also when a unit's path starts again. */
  readonly serial: number;
  /**
   * Who had the unit when the path started. A boat can change hands, when a team mate
   * takes over: its path then keeps this owner and look, as its line does. A boat
   * without a path can start one for its new owner.
   */
  readonly ownerID: number;
  /**
   * A small number that no other path has now, of a boat or a nuke: 1 to 255 for nukes
   * and from 256 for boats. It is free again when the path goes.
   */
  readonly slot: number;
  /** The look of that owner when the path started. */
  readonly look: Look;
  /**
   * How far a mark at the start of the path would be behind the unit, in tiles. After
   * the unit is gone this grows on.
   */
  headDist: number;
  /** Tiles from the start of the path to where the unit is, or was last. */
  travelled: number;
  /** The tile that the path ends on: for a boat the one that it is on. */
  end: number;
  /**
   * How far headDist goes on in a tick, in tiles. For a nuke in flight that is the step
   * it is making now, which headDist doesn't have yet. For a boat it is the step it just
   * made, as the next isn't known. For a unit that is gone it is what its trail ages by.
   * With the part of the tick that has passed, a trail can move and age smoothly between
   * ticks.
   */
  speed: number;
  /**
   * Where the unit is going, one tile long: its way over the last ten tiles. The
   * direction at the end of the points is less steady, as a boat goes in steps. It is
   * (1, 0) until the unit moves.
   */
  headingX: number;
  headingY: number;
  gone: boolean;
  /**
   * The game's clock for this path: ticks since it started. It runs on after the unit is
   * gone, and stops when the game does.
   */
  ticks: number;
  /** 0 for a boat whose path is only for a line. */
  sampleCount: number;
  /**
   * How many more points there are after those: the step that a nuke is making now, just
   * as they will be once it is made. 0 for boats, and when the unit is gone.
   */
  aheadCount: number;
  /**
   * [cx, cy, px, py, d] for each point, oldest first, about two per tile: the place
   * on the map, where the middle of tile (0, 0) is (0.5, 0.5), the direction across
   * the path, and the distance from the start of the path.
   */
  samples: Float32Array;
}

/**
 * Set `shown` to a path as it is partway through a tick, from 0 to 1, when its nuke is
 * seen that far along its step. It has the path's own points.
 */
export function pathBetweenTicks<Look>(
  path: TrailPath<Look>,
  progress: number,
  shown: TrailPath<Look> | null,
): TrailPath<Look> {
  const flown = path.speed * progress;
  return Object.assign(shown ?? {}, path, {
    headDist: path.headDist + flown,
    travelled: path.gone ? path.travelled : path.travelled + flown,
    ticks: path.ticks + progress,
    sampleCount: path.sampleCount + path.aheadCount,
  });
}

const SAMPLES_PER_TILE = 2;

/** A longer step in one tick isn't travel: the path starts again. */
const MAX_STEP: Record<TrailPathKind, number> = { boat: 3, nuke: 100 };

// A boat's path is averaged over five tiles: this many points on either side.
const SMOOTH_POINTS = 5;
// The direction at a point is that from this many points before to as many after.
const DIRECTION_POINTS = 4;
/** How much of a path tells where its unit is going. */
const HEADING_TILES = 10;

interface PathState<Look = unknown> extends TrailPath<Look> {
  /** Tile ref where the unit was last seen, which for a nuke is one step on. */
  seenAt: number;
  /** The update that last saw the unit. */
  seenIn: number;
  /** Its longest step so far. The last one before the target is a short one. */
  longestStep: number;
  dirX: number;
  dirY: number;
  hasDir: boolean;
  /** Whether it has points. Without them there is only the distance. */
  hasPoints: boolean;
  /** A boat's path as it went, [x, y, d] for each point. Unused for nukes. */
  route: number[];
}

export class TrailPaths<Look = unknown> {
  private readonly looks = new Map<number, Look>();
  private readonly byId = new Map<number, PathState<Look>>();
  // Stable array instance: FrameData keeps a live ref to it.
  private readonly list: TrailPath<Look>[] = [];
  /** Which slots paths have, from the first of this kind, and how many are before a gap. */
  private readonly slotsTaken: boolean[] = [];
  private slotsInARow = 0;
  private updates = 0;
  private serials = 0;
  private lastTick: number | null = null;

  constructor(
    private readonly mapW: number,
    private readonly kind: TrailPathKind,
    private readonly keepTiles: number,
    private readonly needsPoints: (look: Look) => boolean = () => true,
  ) {}

  /**
   * The look of an owner's trails, or null for no new paths. Paths that are there
   * already go on as they are. A unit without one, also in mid-flight, starts one at the
   * next update: when looks load late, its trail is there from then on.
   */
  setLook(ownerID: number, look: Look | null): void {
    if (look !== null) this.looks.set(ownerID, look);
    else this.looks.delete(ownerID);
  }

  /** Live ref to the look of each owner who has one. */
  getLooks(): ReadonlyMap<number, Look> {
    return this.looks;
  }

  /** The path of a unit, if it has one. */
  get(unitID: number): TrailPath<Look> | undefined {
    return this.byId.get(unitID);
  }

  /** Live ref to the current paths (changed in place by each update). */
  getPaths(): readonly TrailPath<Look>[] {
    return this.list;
  }

  reset(): void {
    this.byId.clear();
    this.list.length = 0;
    this.slotsTaken.length = 0;
    this.slotsInARow = 0;
    this.lastTick = null;
  }

  /**
   * Follow the tracked units. `ticks` is the game's clock: paths without a unit age
   * by the time since the last update.
   */
  update(
    units: Map<number, UnitState>,
    trackedIds: readonly number[],
    ticks: number,
  ): void {
    const elapsed = this.lastTick === null ? 1 : ticks - this.lastTick;
    this.lastTick = ticks;
    this.updates++;
    // No owner has a look and no path is left to age: there is nobody to follow.
    if (this.looks.size === 0 && this.byId.size === 0) return;
    let changed = false;

    for (const id of trackedIds) {
      const unit = units.get(id);
      if (!unit || !this.follows(unit)) continue;
      // UnitPass moves a missile from lastPos to pos, so its trail ends at lastPos.
      const end = this.kind === "nuke" ? unit.lastPos : unit.pos;
      let path = this.byId.get(id);
      // Its line from before the jump keeps the slot, so for that part the distances are
      // wrong if the new path gets the same one.
      if (path && (path.gone || this.isJump(path.end, end))) {
        this.drop(path);
        path = undefined;
        changed = true;
      }
      if (!path) {
        const look = this.looks.get(unit.ownerID);
        if (look === undefined || this.isFull()) continue;
        path = this.newPath(unit, end, look);
        this.byId.set(id, path);
        changed = true;
      }
      // The owner's look may have changed. Without one, a path goes on as it is.
      const look = this.looks.get(path.ownerID);
      if (look !== undefined) path.hasPoints = this.needsPoints(look);
      const made = this.distance(path.end, end);
      if (made > 0) this.advance(path, end);
      path.speed = this.kind === "boat" ? made : this.distance(end, unit.pos);
      // It isn't on its way there: the path starts again.
      if (path.speed > MAX_STEP[this.kind]) path.speed = 0;
      path.seenAt = unit.pos;
      path.seenIn = this.updates;
      path.ticks += Math.max(0, elapsed);
      if (this.kind === "nuke") this.lookAhead(path);
    }

    for (const path of this.byId.values()) {
      if (path.seenIn === this.updates) continue;
      this.age(path, elapsed);
      if (
        path.headDist - path.travelled >= this.keepTiles ||
        path.longestStep === 0
      ) {
        this.drop(path);
        changed = true;
      }
    }

    if (changed) {
      this.list.length = 0;
      this.list.push(...this.byId.values());
    }
  }

  private follows(unit: UnitState): boolean {
    if (this.kind === "boat") return unit.unitType === UT_TRANSPORT;
    // One MIRV splits into 350 warheads: too many for a trail each.
    return (
      SMOOTHED_NUKE_TYPES.has(unit.unitType) &&
      unit.unitType !== UT_MIRV_WARHEAD
    );
  }

  private isFull(): boolean {
    return this.kind === "nuke" && this.byId.size >= MAX_NUKE_PATHS;
  }

  private isJump(from: number, to: number): boolean {
    return this.distance(from, to) > MAX_STEP[this.kind];
  }

  /** Between two tile refs, in tiles. */
  private distance(from: number, to: number): number {
    const dx = (to % this.mapW) - (from % this.mapW);
    const dy = Math.floor(to / this.mapW) - Math.floor(from / this.mapW);
    return Math.hypot(dx, dy);
  }

  private drop(path: PathState<Look>): void {
    this.byId.delete(path.id);
    const at = path.slot - FIRST_SLOT[this.kind];
    this.slotsTaken[at] = false;
    this.slotsInARow = Math.min(this.slotsInARow, at);
  }

  /** The lowest slot that is free: there are only so many nukes, and lines for boats. */
  private takeSlot(): number {
    while (this.slotsTaken[this.slotsInARow]) this.slotsInARow++;
    this.slotsTaken[this.slotsInARow] = true;
    return FIRST_SLOT[this.kind] + this.slotsInARow++;
  }

  private newPath(unit: UnitState, end: number, look: Look): PathState<Look> {
    return {
      id: unit.id,
      serial: ++this.serials,
      ownerID: unit.ownerID,
      slot: this.takeSlot(),
      look,
      headDist: 0,
      travelled: 0,
      gone: false,
      // The update that makes it counts too.
      ticks: -1,
      headingX: 1,
      headingY: 0,
      sampleCount: 0,
      aheadCount: 0,
      samples: new Float32Array(
        (this.keepTiles + 48) * SAMPLES_PER_TILE * SAMPLE_FLOATS,
      ),
      end,
      seenAt: unit.pos,
      seenIn: this.updates,
      speed: 0,
      longestStep: 0,
      dirX: 0,
      dirY: 0,
      hasDir: false,
      hasPoints: true,
      route: [],
    };
  }

  /**
   * The unit is gone, shot down or arrived: its trail grows older, as fast as the unit
   * went at its fastest.
   */
  private age(path: PathState, elapsed: number): void {
    const wasGone = path.gone;
    path.gone = true;
    path.ticks += Math.max(0, elapsed);
    // A nuke's last step, which it was shown making until now. Where it hit is up to a
    // step further on, under the explosion.
    const isLastStep =
      this.kind === "nuke" && !wasGone && path.seenAt !== path.end;
    if (isLastStep) this.advance(path, path.seenAt);
    path.aheadCount = 0;
    path.speed = this.kind === "boat" ? 1 : path.longestStep;
    if (this.kind === "boat" || wasGone) path.headDist += path.speed * elapsed;
  }

  /** Write the points of the step that a nuke is making after those of its path. */
  private lookAhead(path: PathState): void {
    const { end, seenAt, sampleCount, dirX, dirY, hasDir } = path;
    if (path.speed > 0) this.addFlight(path, end, seenAt);
    path.aheadCount = path.sampleCount - sampleCount;
    Object.assign(path, { sampleCount, dirX, dirY, hasDir });
  }

  /** Add the step from the end of the path to a tile, and forget its oldest part. */
  private advance(path: PathState, to: number): void {
    const w = this.mapW;
    const x0 = (path.end % w) + 0.5;
    const y0 = Math.floor(path.end / w) + 0.5;
    const dx = (to % w) + 0.5 - x0;
    const dy = Math.floor(to / w) + 0.5 - y0;
    const length = Math.hypot(dx, dy);
    if (this.kind === "boat" && path.hasPoints) {
      const steps = Math.ceil(length * SAMPLES_PER_TILE);
      if (path.route.length === 0) path.route.push(x0, y0, path.travelled);
      for (let i = 1; i <= steps; i++) {
        const f = i / steps;
        path.route.push(x0 + dx * f, y0 + dy * f, path.travelled + length * f);
      }
    } else if (this.kind === "nuke") {
      this.addFlight(path, path.end, to);
    }
    path.end = to;
    path.longestStep = Math.max(path.longestStep, length);
    path.travelled += length;
    path.headDist = path.travelled;
    if (!path.hasPoints) {
      path.route.length = 0;
      path.sampleCount = 0;
    } else if (this.kind === "boat") {
      setHeading(path, path.route, 3, path.route.length / 3);
      this.smooth(path);
    } else {
      setHeading(path, path.samples, SAMPLE_FLOATS, path.sampleCount);
      this.forget(path);
    }
  }

  /**
   * A nuke's step from tile to tile, as points in a straight line. The direction across
   * turns from the last step's to this one's on the way, so a trail has no kink where
   * they meet.
   */
  private addFlight(path: PathState, from: number, to: number): void {
    const w = this.mapW;
    const x0 = (from % w) + 0.5;
    const y0 = Math.floor(from / w) + 0.5;
    const length = this.distance(from, to);
    const steps = Math.ceil(length * SAMPLES_PER_TILE);
    const dirX = ((to % w) + 0.5 - x0) / length;
    const dirY = (Math.floor(to / w) + 0.5 - y0) / length;
    const fromX = path.hasDir ? path.dirX : dirX;
    const fromY = path.hasDir ? path.dirY : dirY;
    for (let i = path.sampleCount === 0 ? 0 : 1; i <= steps; i++) {
      const f = i / steps;
      let x = fromX + (dirX - fromX) * f;
      let y = fromY + (dirY - fromY) * f;
      const size = Math.hypot(x, y);
      // Straight back: there is nothing between the two directions.
      x = size < 1e-6 ? dirX : x / size;
      y = size < 1e-6 ? dirY : y / size;
      pushSample(
        path,
        x0 + dirX * length * f,
        y0 + dirY * length * f,
        -y,
        x,
        path.travelled + length * f,
      );
    }
    path.dirX = dirX;
    path.dirY = dirY;
    path.hasDir = true;
  }

  /** Drop the points before the kept part, but for one that it starts from. */
  private forget(path: PathState): void {
    const oldest = path.travelled - this.keepTiles;
    let drop = 0;
    while (path.samples[(drop + 1) * SAMPLE_FLOATS + 4] <= oldest) drop++;
    if (drop === 0) return;
    path.samples.copyWithin(
      0,
      drop * SAMPLE_FLOATS,
      path.sampleCount * SAMPLE_FLOATS,
    );
    path.sampleCount -= drop;
  }

  /**
   * Make a boat's points from its route. Each is the average of the points around it,
   * fewer towards the ends, so that the path starts and ends where the boat did.
   */
  private smooth(path: PathState): void {
    const { route } = path;
    const oldest = path.travelled - this.keepTiles;
    let first = 0;
    while (route[(first + 1) * 3 + 2] <= oldest) first++;
    // The points before it that its own average and direction need.
    const spare = first - (SMOOTH_POINTS + DIRECTION_POINTS);
    if (spare > 0) {
      route.splice(0, spare * 3);
      first -= spare;
    }
    const last = route.length / 3 - 1;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i <= last; i++) {
      const n = Math.min(SMOOTH_POINTS, i, last - i);
      let x = 0;
      let y = 0;
      for (let k = i - n; k <= i + n; k++) {
        x += route[k * 3];
        y += route[k * 3 + 1];
      }
      xs.push(x / (2 * n + 1));
      ys.push(y / (2 * n + 1));
    }
    path.sampleCount = 0;
    let dirX = 1;
    let dirY = 0;
    for (let i = first; i <= last; i++) {
      const a = Math.max(0, i - DIRECTION_POINTS);
      const b = Math.min(last, i + DIRECTION_POINTS);
      const dx = xs[b] - xs[a];
      const dy = ys[b] - ys[a];
      const size = Math.hypot(dx, dy);
      // Where a boat turned back, both are the same place: keep the direction.
      if (size > 1e-3) {
        dirX = dx / size;
        dirY = dy / size;
      }
      pushSample(path, xs[i], ys[i], -dirY, dirX, route[i * 3 + 2]);
    }
  }
}

/** The paths of the boats with a wake in a match. Those for a line have no points. */
export const boatPaths = (mapW: number) =>
  new TrailPaths<BoatPathUse>(
    mapW,
    "boat",
    WAKE_TILES,
    (use) => use === "wake",
  );

/**
 * Set the heading from points of `size` numbers each, which start with x and y and end
 * with the distance: from the middle of the older half of the last few tiles to that of
 * the newer half. A boat's steps to the side hardly change it.
 */
function setHeading(
  path: PathState,
  values: ArrayLike<number>,
  size: number,
  count: number,
): void {
  const oldest = path.travelled - HEADING_TILES;
  let first = count - 1;
  while (first > 0 && values[first * size - 1] >= oldest) first--;
  const half = (count - first) >> 1;
  let x = 0;
  let y = 0;
  for (let i = 0; i < half; i++) {
    const old = (first + i) * size;
    const recent = (count - 1 - i) * size;
    x += values[recent] - values[old];
    y += values[recent + 1] - values[old + 1];
  }
  const length = Math.hypot(x, y);
  // It turned right back: there is no way between the two.
  if (length < 1e-3) return;
  path.headingX = x / length;
  path.headingY = y / length;
}

function pushSample(
  path: PathState,
  cx: number,
  cy: number,
  px: number,
  py: number,
  d: number,
): void {
  const at = path.sampleCount * SAMPLE_FLOATS;
  if (at + SAMPLE_FLOATS > path.samples.length) {
    const grown = new Float32Array(path.samples.length * 2);
    grown.set(path.samples);
    path.samples = grown;
  }
  path.samples[at] = cx;
  path.samples[at + 1] = cy;
  path.samples[at + 2] = px;
  path.samples[at + 3] = py;
  path.samples[at + 4] = d;
  path.sampleCount++;
}
