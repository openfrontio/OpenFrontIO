/**
 * Where a boat wake goes on the map, and what is in it: the square cells round a boat's
 * route, each with how far it is behind the boat and to which side. A cell is there
 * once, for the part of the route that is nearest, so a wake has no folds or gaps where
 * the route turns.
 */

import { SAMPLE_FLOATS } from "../../../frame/SpiralTrails";
import type { TrailPath } from "../../../frame/TrailPaths";
import { MIDDLE_COLUMNS, WAKE_COLUMNS, WAKE_ROWS } from "./WakePatterns";

/** How a picture goes on, until there is a new one. */
export interface Drift {
  /** How far its shapes have gone back from the boat since its moment, in tiles. */
  readonly drifted: number;
  /** The picture after it, if its shapes move at all, and how far they have gone by then. */
  readonly next: Uint8Array | null;
  readonly toNext: number;
}
const NO_DRIFT: Drift = { drifted: 0, next: null, toNext: 0 };

/** Nothing shows further behind a boat than this. */
const LENGTH = 21;
/** From here on a wake has no strength left: `strength` in wake.frag.glsl. */
const FADED = 20.25;
/** TrailPaths smooths a route less and less over these last tiles. */
const UNSTEADY = 2.5;
/** Two points per tile are more than this needs. */
const SAMPLES_PER_POINT = 2;
/** How far a cell's middle may be past either end of the route. */
const PAST_END = 0.26;
/** How long the arms are of a plus that is made a square, in cells. */
const MOST_ARM = 4;
/** Empty cells all round, so that every cell has neighbours as far as that reaches. */
const EDGE = MOST_ARM + 1;

/** How many cells of a picture there are in a tile. */
const PER_TILE = 2;
const OUTSIDE = -1;

// What only one wake at a time needs, kept for the next: the points of the route, from
// the boat back, and for each cell of the square round it what is nearest so far.
const xs: number[] = [];
const ys: number[] = [];
const made: number[] = [];
const behind: number[] = [];
/** turnAt() of each. */
const turns: number[] = [];
/** Infinity everywhere between two calls of lay(). */
let nearest = new Float32Array();
let foundBehind = new Float32Array();
let foundAcross = new Float32Array();
let foundMade = new Float32Array();
/** The first and last column with a cell, for each row. */
let firsts = new Int32Array();
let lasts = new Int32Array();
let grid = new Uint8Array();

/** With room for at least `length`, and for some more if it has to be a new one. */
const roomFor = <T extends Float32Array | Int32Array | Uint8Array>(
  length: number,
  old: T,
): T =>
  old.length >= length
    ? old
    : new (old.constructor as new (length: number) => T)(
        Math.ceil(length * 1.3),
      );

/** The cells of one wake. lay() can be called again for another one. */
export class WakeCells {
  count = 0;
  /** The middle of each cell (x, y), and the tiles that the boat has made since. */
  places = new Float32Array();

  /**
   * How many tiles each is behind the boat along the smoothed route.
   *
   * A boat goes sideways and down in turns on a slant, so it makes more tiles than its
   * smoothed route is long. The picture goes by the length, which keeps its shapes, and
   * the fading by the tiles made, as TrailPaths keeps that many.
   */
  behind = new Float32Array();
  /** How much that grows in a tick, and how much the tiles made do. */
  private grows = 0;
  private speed = 0;
  /** Where the row of each starts in a picture, or OUTSIDE. */
  rows = new Int32Array();
  /** Where each is in the square round the wake, row by row. */
  private spots = new Int32Array();
  private width = 0;
  private height = 0;

  /**
   * Lay cells along a route. `reach` is how far to each side there are any, and `size`
   * how large they are. `offset` is where on the map their middles start: 0, or half
   * their size.
   */
  lay(
    path: TrailPath<unknown>,
    reach: number,
    size: number,
    offset: number,
  ): void {
    this.count = 0;
    const { samples, headDist } = path;
    const newest = path.sampleCount - 1;
    const madeSince = (i: number) => headDist - samples[i * SAMPLE_FLOATS + 4];
    const age = madeSince(newest);
    if (newest < 1 || age >= LENGTH) return;

    let last = -1;
    const addPoint = (i: number) => {
      const x = samples[i * SAMPLE_FLOATS];
      const y = samples[i * SAMPLE_FLOATS + 1];
      const wayX = last < 0 ? 0 : x - xs[last];
      const wayY = last < 0 ? 0 : y - ys[last];
      const length = Math.sqrt(wayX * wayX + wayY * wayY);
      behind[last + 1] = last < 0 ? age : behind[last] + length;
      last++;
      xs[last] = x;
      ys[last] = y;
      made[last] = madeSince(i);
    };
    addPoint(newest);
    let point = newest;
    while (point > 0 && madeSince(point) - age < UNSTEADY) point--;
    for (; point > 0 && madeSince(point) < LENGTH; point -= SAMPLES_PER_POINT) {
      addPoint(point);
    }
    addPoint(Math.max(0, point));
    const lengthPerTile =
      (behind[last] - age) / Math.max(1e-6, made[last] - age) || 1;
    this.speed = path.speed;
    this.grows = path.gone ? path.speed : path.speed * lengthPerTile;

    let [minX, maxX, minY, maxY] = [xs[0], xs[0], ys[0], ys[0]];
    for (let i = 1; i <= last; i++) {
      minX = Math.min(minX, xs[i]);
      maxX = Math.max(maxX, xs[i]);
      minY = Math.min(minY, ys[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    const first = (tiles: number) => Math.ceil((tiles - reach - offset) / size);
    const end = (tiles: number) => Math.floor((tiles + reach - offset) / size);
    const left = first(minX) - EDGE;
    const top = first(minY) - EDGE;
    const width = end(maxX) + EDGE - left + 1;
    const height = end(maxY) + EDGE - top + 1;
    this.width = width;
    this.height = height;
    if (nearest.length < width * height) {
      nearest = roomFor(width * height, nearest).fill(Infinity);
    }
    foundBehind = roomFor(width * height, foundBehind);
    foundAcross = roomFor(width * height, foundAcross);
    foundMade = roomFor(width * height, foundMade);
    firsts = roomFor(height, firsts).fill(width, 0, height);
    lasts = roomFor(height, lasts).fill(-1, 0, height);

    turns[0] = 0;
    turns[last] = 0;
    for (let i = 1; i < last; i++) turns[i] = turnAt(i);

    // The nearest distance so far of each cell, squared: a root for every one of these
    // would take most of the time.
    const farthest = reach * reach;
    const distances = nearest;
    let count = 0;
    for (let i = 0; i < last; i++) {
      const length = behind[i + 1] - behind[i];
      if (length < 1e-6) continue;
      // The way the boat went, from the older point to the newer one.
      const x = xs[i + 1];
      const y = ys[i + 1];
      const dirX = (xs[i] - x) / length;
      const dirY = (ys[i] - y) / length;
      const wayX = dirX * length;
      const wayY = dirY * length;
      const madeBefore = made[i + 1];
      const madeHere = madeBefore - made[i];
      // On the outside of a bend, cells past an end are nearest to that end.
      const from = -PAST_END - reach * turns[i + 1];
      const to = length + PAST_END + reach * turns[i];

      const lowest = first(Math.min(ys[i], y));
      const highest = end(Math.max(ys[i], y));
      for (let row = lowest; row <= highest; row++) {
        const downY = row * size + offset - y;
        const sideways = dirX * downY;
        // The part of the row that is beside this piece of the route.
        let low = Math.min(xs[i], x) - reach;
        let high = Math.max(xs[i], x) + reach;
        if (Math.abs(dirX) > 1e-6) {
          const a = x + (from - downY * dirY) / dirX;
          const b = x + (to - downY * dirY) / dirX;
          low = Math.max(low, Math.min(a, b));
          high = Math.min(high, Math.max(a, b));
        } else if (downY * dirY < from || downY * dirY > to) {
          continue;
        }
        const lastColumn = Math.floor((high - offset) / size);
        const firstColumn = Math.ceil((low - offset) / size);
        if (firstColumn > lastColumn) continue;
        const inRow = row - top;
        if (firstColumn - left < firsts[inRow])
          firsts[inRow] = firstColumn - left;
        if (lastColumn - left > lasts[inRow]) lasts[inRow] = lastColumn - left;
        const rowStart = inRow * width - left;
        for (let column = firstColumn; column <= lastColumn; column++) {
          const downX = column * size + offset - x;
          const along = downX * dirX + downY * dirY;
          const part = along <= 0 ? 0 : along >= length ? 1 : along / length;
          const offX = downX - wayX * part;
          const offY = downY - wayY * part;
          const distance = offX * offX + offY * offY;
          if (distance > farthest) continue;
          const spot = rowStart + column;
          const old = distances[spot];
          if (distance >= old) continue;
          // What has faded out doesn't hide a newer part of the wake.
          const madeThere = madeBefore - madeHere * part;
          if (madeThere >= LENGTH) continue;
          if (old === Infinity) count++;
          distances[spot] = distance;
          foundBehind[spot] = behind[i + 1] - length * part;
          foundAcross[spot] = sideways - dirY * downX < 0 ? -1 : 1;
          foundMade[spot] = madeThere;
        }
      }
    }
    this.keepFound(count, left, top, size, offset);
  }

  /** Makes the lists of the `count` cells that lay() found. */
  private keepFound(
    count: number,
    left: number,
    top: number,
    size: number,
    offset: number,
  ): void {
    const { width, height } = this;
    const places = (this.places = roomFor(count * 3, this.places));
    const behind = (this.behind = roomFor(count, this.behind));
    const rows = (this.rows = roomFor(count, this.rows));
    const spots = (this.spots = roomFor(count, this.spots));
    const distances = nearest;
    this.count = count;
    let to = 0;
    for (let row = 0; row < height; row++) {
      const last = lasts[row];
      for (let column = firsts[row]; column <= last; column++) {
        const spot = row * width + column;
        const distance = distances[spot];
        if (distance === Infinity) continue;
        distances[spot] = Infinity;
        places[to * 3] = (left + column) * size + offset;
        places[to * 3 + 1] = (top + row) * size + offset;
        places[to * 3 + 2] = foundMade[spot];
        behind[to] = foundBehind[spot];
        const across = foundAcross[spot] * Math.sqrt(distance);
        const drawn = Math.floor(across * PER_TILE + 0.5) + (WAKE_ROWS - 1) / 2;
        rows[to] =
          drawn < 0 || drawn >= WAKE_ROWS ? OUTSIDE : drawn * WAKE_COLUMNS;
        spots[to] = spot;
        to++;
      }
    }
  }

  /**
   * Give each cell what the picture of the wake (WakePatterns.ts) has there, when
   * `tickPart` of the tick has passed, 0 to 1. That goes into `out`, from `from` on.
   */
  paint(
    picture: Uint8Array,
    tickPart: number,
    out: Uint8Array,
    from: number,
    { drifted, next, toNext }: Drift = NO_DRIFT,
  ): void {
    const { count, places, behind, rows, spots, width } = this;
    const size = width * this.height;
    const cells = (grid = roomFor(size, grid).fill(0, 0, size));
    const moved = this.grows * tickPart;
    const madeBefore = FADED - this.speed * tickPart;
    for (let i = 0; i < count; i++) {
      if (rows[i] === OUTSIDE || places[i * 3 + 2] >= madeBefore) continue;
      const tiles = behind[i] + moved;
      let column = Math.max(0, Math.floor(tiles * PER_TILE + 0.5));
      let shown = picture;
      // What is under the boat stays with it, and what was there is in the next picture.
      if (column > MIDDLE_COLUMNS && next !== null) {
        const firstTile = (MIDDLE_COLUMNS + 0.5) / PER_TILE;
        let at = tiles - drifted;
        if (at < firstTile) {
          shown = next;
          at = Math.max(firstTile, at + toNext);
        }
        column = Math.floor(at * PER_TILE + 0.5);
      }
      if (column < WAKE_COLUMNS) cells[spots[i]] = shown[rows[i] + column];
    }
    squarePluses(cells, width, spots, count);
    for (let i = 0; i < count; i++) out[from + i] = cells[spots[i]];
  }
}

/** How sharply the route turns at one of its points: 0 is straight on, 1 a lot. */
function turnAt(point: number): number {
  const aX = xs[point] - xs[point - 1];
  const aY = ys[point] - ys[point - 1];
  const bX = xs[point + 1] - xs[point];
  const bY = ys[point + 1] - ys[point];
  const turn = Math.atan2(aX * bY - aY * bX, aX * bX + aY * bY);
  return Math.min(1, Math.abs(Math.sin(turn / 2)) * 2);
}

/**
 * The gap in a small bead or twist can come out as a plus with other colours all round
 * it: a mark that no wake should have. This makes each a square of three by three. It
 * goes by the cells as they are on the map, as a slant or a bend can make a plus of a
 * gap that is none in the picture.
 */
function squarePluses(
  cells: Uint8Array,
  width: number,
  spots: Int32Array,
  count: number,
): void {
  // A square can leave another plus beside it. Those are gone after a round or two.
  let isDone = false;
  for (let round = 0; !isDone && round < 4; round++) {
    isDone = true;
    for (let i = 0; i < count; i++) {
      const at = spots[i];
      // What is in a plus can't be at a corner of its middle. That settles nearly all.
      const corners =
        (1 << cells[at - width - 1]) |
        (1 << cells[at - width + 1]) |
        (1 << cells[at + width - 1]) |
        (1 << cells[at + width + 1]);
      const cell = cells[at];
      if (corners & (1 << cell)) continue;
      const arms =
        (1 << cells[at - width]) |
        (1 << cells[at - 1]) |
        (1 << cells[at + 1]) |
        (1 << cells[at + width]);
      if (corners & arms || !isPlus(cells, at, width)) continue;
      for (let row = at - width; row <= at + width; row += width)
        cells.fill(cell, row - 1, row + 2);
      isDone = false;
    }
  }
}

/**
 * Whether a cell is the middle of a plus that has nothing of its own round it. Its arms
 * are up to MOST_ARM cells long and don't have to be equal.
 */
function isPlus(cells: Uint8Array, at: number, width: number): boolean {
  const own =
    bit(cells, at) |
    bit(cells, at + 1) |
    bit(cells, at - 1) |
    bit(cells, at + width) |
    bit(cells, at - width);
  const armTo = (way: number) => {
    let length = 1;
    while (length < MOST_ARM && own & bit(cells, at + way * (length + 1)))
      length++;
    return length;
  };
  return (
    isEnclosed(cells, at, width, 1, 1, 1, 1) ||
    // Its ends can be of other kinds than the rest.
    isEnclosed(cells, at, width, 2, 2, 2, 2) ||
    isEnclosed(
      cells,
      at,
      width,
      armTo(1),
      armTo(-1),
      armTo(width),
      armTo(-width),
    )
  );
}

/** Whether nothing in a plus with arms of these lengths is also round it. */
function isEnclosed(
  cells: Uint8Array,
  at: number,
  width: number,
  right: number,
  left: number,
  down: number,
  up: number,
): boolean {
  let own = bit(cells, at);
  let round =
    bit(cells, at + right + 1) |
    bit(cells, at - left - 1) |
    bit(cells, at + (down + 1) * width) |
    bit(cells, at - (up + 1) * width);
  for (let x = -left; x <= right; x++) {
    own |= bit(cells, at + x);
    if (x !== 0)
      round |= bit(cells, at + x - width) | bit(cells, at + x + width);
  }
  for (let y = -up; y <= down; y++) {
    own |= bit(cells, at + y * width);
    if (y !== 0)
      round |= bit(cells, at + y * width - 1) | bit(cells, at + y * width + 1);
  }
  return (own & round) === 0;
}

/** A bit for each kind of cell. */
const bit = (cells: Uint8Array, at: number) => 1 << cells[at];
