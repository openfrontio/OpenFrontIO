/**
 * The pictures of the moving boat wakes, as numbered colours.
 *
 * A wake is a picture of half-tile cells that lies behind the boat: a column for each
 * half tile back, a row for each half tile to the side. drawWake() makes the picture
 * for one moment, once for each player. WakeCells.ts puts it on the map along the routes
 * of their boats.
 *
 * The wakes were designed in steps of 0.34 of a tile along the route, 60 of them, and
 * in 12 frames a second. The numbers below are in those steps and frames, so that they
 * give the designed pictures cell for cell (WakePass.test.ts).
 */

import type { WakeStyle } from "@openfront/shared/EffectSettings";
import {
  BOAT_SPEED,
  gradientWakeLimits,
  GRADIENT_SWING,
  transitionWakeColor,
  widestPlait,
  widestScales,
} from "../fx-pass/BlastLimits";

export const WAKE_COLUMNS = 43;
/** The middle one is on the route. */
export const WAKE_ROWS = 31;
export const MIDDLE_ROW = 15;

export const WAKE_FRAMES_PER_SECOND = 12;
/**
 * From this many screen pixels in a tile a single wake is so large that what flashes in it
 * counts. Up to there the wakes are as they were designed.
 */
export const NEAR_ZOOM = 10;
/**
 * From there on, shapes that move back from the boat have a new picture only this often, in
 * frames, and go on evenly in between: the cells at their edges are others in each picture.
 */
export const NEAR_FRAMES = 4;

/** How many tiles a cell is. */
const CELL_TILES = 0.5;
/** Half tiles in one step. */
const CELLS_PER_STEP = 0.68;
const STEPS = 60;
/** The steps behind the boat that have its middle, and the last column of those. */
const MIDDLE_STEPS = 6;
export const MIDDLE_COLUMNS = Math.round(MIDDLE_STEPS * CELLS_PER_STEP);
/** The rows were drawn closer together than the shapes were worked out. */
const CELLS_PER_ACROSS = 1.15;
/** What a tile counts for in the settings that are in tiles. It is 2.94 exactly. */
const STEPS_PER_TILE = 3;
/** How fast the shapes move back along the wake, in steps a second. */
const SHAPE_SPEED = 12;

/** In a cell: 0 is empty, and otherwise the colour's number and one more. */
export const COLOR_BITS = 15;
/** Set as well for a cell that is drawn faintly. */
export const SOFT_BIT = 16;

/** The colour of the glow, if there are as many. */
const GLOW_COLOR = 3;
/**
 * The glowing wakes were designed in 6 and 8 colours, with every cell of the glow's
 * colour faint. With fewer colours that would leave little of the shapes, so there it is
 * only the glow.
 */
const COLORS_FOR_SOFT_CELLS = 6;

export interface WakeLook {
  readonly style: WakeStyle;
  /** How many colours it has, 1 to 8. */
  readonly colorCount: number;
  /** In the order of the settings list, within their ranges. */
  readonly settings: readonly number[];
}

/**
 * Gives what a wake has at a cell of a step: which of its colours, from 0 (the first)
 * to 1 (the last), or -1 for nothing. `row` counts from the middle.
 */
type Cell = (row: number) => number;
/** The shape at a step, where `age` is how far along the wake that is, 0 to 1. */
type Shape = (step: number, age: number) => Cell;

interface Drawing {
  /** How many rows from the middle it can reach, without its border. */
  reach(settings: readonly number[]): number;
  hasGlow: boolean;
  /** Its colours, if they go by the place and the moment: then the shape has none. */
  wave?(look: WakeLook): WakeWave;
  /** How fast it moves back from the boat, in steps a second. Left out, it doesn't. */
  drift?(look: WakeLook, isNear: boolean): number;
  /** The shape at a moment. `frame` is the whole number of `seconds` * 12. */
  at(look: WakeLook, seconds: number, frame: number, isNear: boolean): Shape;
}

/**
 * Colours that move along a wake as a wave. Each cell on the map gets its own from how far
 * it is behind the boat at that moment, and not from the picture. A picture has whole
 * columns and comes twelve times a second, while the boat goes on in between: by rounding,
 * the edges of the colours would go back and forth on the map. This way they only go on.
 */
export interface WakeWave {
  /** One turn of the wave, as in a cell: a colour's number and one more. */
  readonly colors: Uint8Array;
  /** How much of a turn there is in a tile, and how much goes by in a second. */
  readonly perTile: number;
  readonly perSecond: number;
}
const WAVE_PARTS = 1024;

/** The colour of a wave after so many turns of it. */
export const waveColor = ({ colors }: WakeWave, turns: number): number =>
  colors[Math.floor((turns - Math.floor(turns)) * WAVE_PARTS)];

const TAU = 2 * Math.PI;
const mod = (value: number, by: number) => value - by * Math.floor(value / by);
const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** A half goes to the even number, as in the program that the wakes were designed in. */
function round(value: number): number {
  const up = Math.floor(value + 0.5);
  return up - value === 0.5 && up % 2 !== 0 ? up - 1 : up;
}
const colorOf = (q: number, colorCount: number) => round(q * (colorCount - 1));
/** 0 to 1: how far shapes that open behind the boat have opened. */
const opened = (step: number) => Math.min(1, step / 18);
const hash = (value: number) => mod(52.982 * mod(value * 0.06711, 1), 1);

// ---- Two crests --------------------------------------------------------------

/** How far a row is from the crest on its side. */
const toCrest = (row: number, age: number) =>
  Math.abs(Math.abs(row) / CELLS_PER_ACROSS - 1 - 4.7 * Math.sqrt(age));

const gradient: Drawing = {
  reach: () => 7,
  hasGlow: false,
  wave({ colorCount, settings: [colorSize, movementSpeed] }) {
    const { smallest, slowest, fastest } = gradientWakeLimits(
      colorSize,
      colorCount,
    );
    const size = Math.max(smallest, colorSize);
    const speed = Math.min(fastest, Math.max(slowest, movementSpeed));
    const run = STEPS_PER_TILE * size * colorCount;
    return {
      colors: Uint8Array.from({ length: WAVE_PARTS }, (_, i) => {
        const height = Math.cos((TAU * (i + 0.5)) / WAVE_PARTS);
        return 1 + colorOf(0.5 + GRADIENT_SWING * height, colorCount);
      }),
      perTile: 1 / (CELL_TILES * CELLS_PER_STEP * run),
      perSecond: (STEPS_PER_TILE * speed) / run,
    };
  },
  at(_look, _seconds, frame, isNear) {
    return (step, age) => (row) => {
      // It frays towards the end. The holes are elsewhere in every picture, which is fine
      // while they are small. Near by they would flash, so there whole rows end earlier.
      const at = isNear ? 0 : step + frame * 2;
      const noise = mod(at * 17 + row * 31, 48) / 48;
      return toCrest(row, age) < 1.05 - 0.46 * age && noise > 0.26 * age
        ? 1
        : -1;
    };
  },
};

const transition: Drawing = {
  reach: () => 7,
  hasGlow: true,
  at({ colorCount, settings: [frequency] }, seconds) {
    const color = transitionWakeColor(seconds, frequency, colorCount);
    const q = color / Math.max(1, colorCount - 1);
    return (step, age) => (row) =>
      toCrest(row, age) < 1 - 0.43 * age ? q : -1;
  },
};

// ---- Shapes in a row -----------------------------------------------------------

const paddles: Drawing = {
  reach: ([pitch, spread, stroke]) =>
    (2.26 + spread + 0.52 * Math.min(pitch, stroke)) * CELLS_PER_ACROSS,
  hasGlow: true,
  drift: () => 2 * SHAPE_SPEED,
  at({ settings: [pitch, spread, stroke] }, seconds) {
    return (step, age) => {
      const s = seconds * SHAPE_SPEED - step / 2;
      const along = mod(s, pitch);
      const side = mod(Math.floor(s / pitch), 2) * 2 - 1;
      return (row) => {
        const e =
          (row / CELLS_PER_ACROSS) * side - (1 + spread * age + along * 0.52);
        if (along >= stroke || Math.abs(e) >= 1.26 - 0.4 * age) return -1;
        return e > 0 ? 1 : 0.52;
      };
    };
  },
};

const foamBeads: Drawing = {
  reach: ([pitch, drift, spray]) =>
    (0.9 * drift + 0.49 * pitch + (spray > 0 ? 1.4 : 0)) * CELLS_PER_ACROSS,
  hasGlow: true,
  drift: () => 2 * SHAPE_SPEED,
  at({ settings: [pitch, drift, spray] }, seconds) {
    return (step) => {
      const s = seconds * SHAPE_SPEED - step / 2;
      const open = opened(step);
      const size = 0.5 + 0.45 * Math.sin((Math.floor(s / pitch) * Math.PI) / 2);
      const along = mod(s, pitch) - pitch / 2;
      const middle = (2 * size - 1) * drift * open;
      const radius =
        ((Math.min(2.58, 0.65 + 2.1 * open) * pitch) / 6) * (0.64 + 0.5 * size);
      return (row) => {
        const y = row / CELLS_PER_ACROSS;
        const e = Math.sqrt(along * along + (y - middle) ** 2);
        if (e > radius - 0.8 && e < radius) return y < 0 ? 1 : 0.58;
        const isFleck =
          e >= radius &&
          e < radius + 1.4 &&
          hash(Math.floor(s * 1.1) + Math.floor(y * 1.4) * 31) >
            1 - spray * 0.18;
        return isFleck ? 1 : -1;
      };
    };
  },
};

const fanOf = ([pitch, fan]: readonly number[]) =>
  Math.min(widestScales(pitch), fan);

const scales: Drawing = {
  reach: (settings) => (1 + fanOf(settings)) * CELLS_PER_ACROSS,
  hasGlow: true,
  drift: () => 2 * SHAPE_SPEED,
  at({ settings }, seconds) {
    const [pitch, , bow] = settings;
    const fan = fanOf(settings);
    return (step, age) => {
      const s = seconds * SHAPE_SPEED - step / 2;
      const width = 1 + fan * Math.sqrt(age);
      return (row) => {
        const r = Math.abs(row) / CELLS_PER_ACROSS;
        if (r >= width) return -1;
        const bent = s - bow * (r / width) ** 2;
        const v = Math.abs(mod(bent + pitch / 2, pitch) - pitch / 2);
        if (v >= 0.91 - 0.42 * age) return -1;
        return v < 0.49 ? 1 : 0.5;
      };
    };
  },
};

const eddies: Drawing = {
  reach: ([, curl, spread]) => (1.89 + spread + curl) * CELLS_PER_ACROSS,
  hasGlow: true,
  drift: () => 2 * SHAPE_SPEED,
  at({ settings: [pitch, curl, spread] }, seconds) {
    return (step, age) => {
      const along = mod(seconds * SHAPE_SPEED - step / 2, pitch) - pitch / 2;
      const open = opened(step);
      const middle = 1 + spread * Math.sqrt(age);
      return (row) => {
        const h = Math.abs(row) / CELLS_PER_ACROSS - middle;
        const r = Math.sqrt(along * along + h * h);
        // The widest turn ends here. Working out the turn takes longer than the rest.
        if (r > 0.9 + curl * open) return -1;
        const turn = mod(Math.atan2(h, along) / TAU + 0.5 + age * 0.55, 1);
        const e = r - 0.35 - turn * curl * open;
        if (Math.abs(e) >= 0.54) return -1;
        return turn > 0.45 ? 1 : 0.6;
      };
    };
  },
};

/** Near by, the widest and shortest plait would flash as it goes by any faster. */
const weaveOf = (weave: number, isNear: boolean) =>
  isNear ? Math.min(3, weave) : weave;

const widthOf = ([pitch, width]: readonly number[]) =>
  Math.min(widestPlait(pitch), width);

const plait: Drawing = {
  reach: (settings) => (widthOf(settings) + 0.71) * CELLS_PER_ACROSS,
  hasGlow: true,
  drift: ({ settings }, isNear) =>
    2 * (SHAPE_SPEED - weaveOf(settings[2], isNear)),
  at({ settings }, seconds, _, isNear) {
    const [pitch, , weave] = settings;
    const width = widthOf(settings);
    const speed = SHAPE_SPEED - weaveOf(weave, isNear);
    return (step) => {
      const s = seconds * speed - step / 2;
      const v = width * Math.sin((TAU * s) / pitch) * opened(step);
      return (row) => {
        const y = row / CELLS_PER_ACROSS;
        if (Math.abs(y - v) < 0.65) return 1;
        return Math.abs(y + v) < 0.71 ? 0.53 : -1;
      };
    };
  },
};

// ---- Flame, Split and Steps ----------------------------------------------------

/** How far each tongue reaches back, in steps, from the middle one out. */
const TONGUES = [
  [56, 51, 32, 20, 44, 35, 15],
  [56, 48, 32, 21, 37, 28, 12],
];

const flame: Drawing = {
  reach: ([, spread]) => 6.5 * spread,
  hasGlow: false,
  at({ settings: [cycleSeconds, spread] }, seconds) {
    const turn = seconds / cycleSeconds;
    const tongues = TONGUES.map((side) =>
      side.map((reach, i) => reach + round(4 * Math.sin(TAU * turn + i))),
    );
    return (step) => (row) => {
      const y = Math.abs(row) / spread;
      const tongue = round(y);
      if (tongue > 6 || y > 1 + step * 0.44) return -1;
      if (step >= tongues[row < 0 ? 0 : 1][tongue]) return -1;
      const wave = 0.07 * Math.sin(TAU * (turn - step / 24));
      return clamp(1.23 - step / 51 - 0.039 * y + wave);
    };
  },
};

const split: Drawing = {
  reach: ([, spread]) => 9.52 * spread,
  hasGlow: false,
  at({ settings: [cycleSeconds, spread] }, seconds) {
    const turn = seconds / cycleSeconds;
    return (step, age) => {
      const gap = Math.min(8, 1 + step * 0.48);
      const q = clamp(1.12 - age + 0.09 * Math.sin(TAU * (age - turn)));
      return (row) => (Math.abs(Math.abs(row) / spread - gap) <= 1.52 ? q : -1);
    };
  },
};

const stepped: Drawing = {
  reach: ([, spread]) => 7 * spread,
  hasGlow: false,
  at({ settings: [cycleSeconds, spread] }, seconds, _, isNear) {
    // As a boat goes by, a place on the map has three of these blocks a second. Near by
    // that is too much flashing, so there they are longer and sway less.
    const length = isNear ? 12 : 10;
    const swing = (isNear ? 1 : 2) * Math.sin((TAU * seconds) / cycleSeconds);
    const sway = round(swing);
    return (step) => {
      const block = Math.trunc((step + sway) / length);
      const isGap = mod(step + sway, length) >= length - 2;
      return (row) => {
        const y = Math.abs(row) / spread;
        if (isGap || y > Math.min(7, 2 + block)) return -1;
        return clamp(1 - block * 0.18 - 0.04 * y);
      };
    };
  },
};

// ---- The picture ---------------------------------------------------------------

/** Every wake but the two that are only a line. */
const DRAWINGS: Partial<Record<WakeStyle, Drawing>> = {
  wakeGradient: gradient,
  wakeTransition: transition,
  wakePaddles: paddles,
  wakeFoamBeads: foamBeads,
  wakeScales: scales,
  wakeEddies: eddies,
  wakePlait: plait,
  wakeFlame: flame,
  wakeSplit: split,
  wakeStepped: stepped,
};

/** Whether a wake is a moving picture. The others are drawn with the boat's line. */
export const isMovingWake = (style: WakeStyle) => DRAWINGS[style] !== undefined;

/**
 * How fast to move the picture of a wake back from the boat until there is a new one, in
 * tiles a second. Otherwise the shapes would go along with the boat for a few steps and then
 * jump back, and every place on the map that they pass would flash. Shapes that go forward,
 * or back faster than the boat goes, don't turn round and need no more than this.
 */
export function wakeDrift(look: WakeLook, isNear: boolean): number {
  const steps = DRAWINGS[look.style]!.drift?.(look, isNear) ?? 0;
  return Math.min(BOAT_SPEED, Math.max(0, (steps * CELLS_PER_STEP) / 2));
}

/** How many frames a picture of a wake is for. */
export const framesOfPicture = (
  { style }: WakeLook,
  isNear: boolean,
): number => (isNear && DRAWINGS[style]!.drift ? NEAR_FRAMES : 1);

/** Whether a wake has colours that don't go by the picture. */
export const hasWave = ({ style }: WakeLook): boolean =>
  DRAWINGS[style]!.wave !== undefined;

/** Those colours, or null if it has none. */
export const wakeWave = (look: WakeLook): WakeWave | null =>
  DRAWINGS[look.style]!.wave?.(look) ?? null;

/** How far to each side of the route a wake can reach, in tiles. */
export function wakeReach({ style, settings }: WakeLook): number {
  const { reach, hasGlow } = DRAWINGS[style]!;
  const rows = Math.floor(reach(settings)) + (hasGlow ? 1 : 0);
  return (Math.min(rows, MIDDLE_ROW) + 0.5) / 2;
}

const bare = new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);

/**
 * Draw a wake as it is at a frame into `out`, row by row and from the boat back. For
 * reduced motion, give frame 0 every time. `isNear` is for a map that is NEAR_ZOOM or
 * nearer, where some of it is calmer.
 */
export function drawWake(
  look: WakeLook,
  frame: number,
  out: Uint8Array,
  isNear = false,
): void {
  const { at, reach, hasGlow } = DRAWINGS[look.style]!;
  const cells = hasGlow ? bare : out;
  cells.fill(0);
  const seconds = frame / WAKE_FRAMES_PER_SECOND;
  const shape = at(look, seconds, frame, isNear);
  const wave = wakeWave(look);
  const rows = Math.min(MIDDLE_ROW - 1, Math.floor(reach(look.settings)));
  const last = look.colorCount;
  for (let step = 1; step <= STEPS; step++) {
    const cell = shape(step, step / STEPS);
    // Some columns get two steps. The later one goes on top.
    const column = Math.round(step * CELLS_PER_STEP);
    const waved =
      wave &&
      waveColor(
        wave,
        column * CELL_TILES * wave.perTile - wave.perSecond * seconds,
      );
    for (let row = -rows; row <= rows; row++) {
      const isMiddle = step <= MIDDLE_STEPS && row >= -1 && row <= 1;
      const q = isMiddle ? 1 : cell(row);
      if (q < 0) continue;
      cells[(row + MIDDLE_ROW) * WAKE_COLUMNS + column] = isMiddle
        ? last
        : (waved ?? 1 + colorOf(q, last));
    }
  }
  if (hasGlow) addGlow(cells, look.colorCount, out);
}

/** The same cells with a faint border of one cell round them, corners too. */
function addGlow(cells: Uint8Array, colorCount: number, out: Uint8Array): void {
  const glow = SOFT_BIT | (colorCount < GLOW_COLOR ? 1 : GLOW_COLOR);
  const hasSoftCells = colorCount >= COLORS_FOR_SOFT_CELLS;
  out.fill(0);
  // drawWake() leaves the picture's outermost rows and columns empty.
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 0) continue;
    for (let at = i - WAKE_COLUMNS; at <= i + WAKE_COLUMNS; at += WAKE_COLUMNS)
      out[at - 1] = out[at] = out[at + 1] = glow;
  }
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 0) continue;
    out[i] = hasSoftCells && cells[i] === GLOW_COLOR ? glow : cells[i];
  }
}
