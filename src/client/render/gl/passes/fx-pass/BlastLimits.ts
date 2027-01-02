/**
 * How far the settings of an explosion or a boat wake reach: the numbers its drawing
 * stops at, and from them what a slider should offer. The passes draw with the same
 * numbers.
 *
 * The preview package's server entry (cosmetic-preview/checks.ts) includes this
 * file, so it may import nothing of the renderer but BlastStyles.ts.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  EFFECT_SETTINGS,
  type EffectSetting,
  effectStyle,
  type EffectType,
  isKnobStyle,
  isNewExplosionStyle,
  isPixelsStyle,
  type KnobStyle,
  maxColorsOf,
  offersBomb,
  perBomb,
  readSetting,
} from "@openfront/shared/EffectSettings";
import { explosionInks } from "@openfront/shared/ExplosionInks";
import { colord } from "colord";
import { explosionColors } from "../../../../ExplosionColors";
import { BLAST_STYLES } from "./BlastStyles";

// ---------------------------------------------------------------------------
// What the passes draw with
// ---------------------------------------------------------------------------

/** The shortest and longest a blast plays, whatever its size and speed. */
const MIN_EXPLOSION_DURATION_MS = 100;
export const MAX_EXPLOSION_DURATION_MS = 15_000;

/**
 * How long the normal explosion's ring spreads, which is how long Classic plays
 * apart from its debris: nukeShockwaveDurationMs in render-settings.json.
 */
const NORMAL_EXPLOSION_MS = 1500;

/** How long a blast plays, from its diameter (tiles) and playback speed. */
export function explosionMs(diameter: number, speed: number): number {
  return Math.min(
    Math.max(
      (diameter / Math.max(speed, 0.001)) * 1000,
      MIN_EXPLOSION_DURATION_MS,
    ),
    MAX_EXPLOSION_DURATION_MS,
  );
}

/** As in GLSL. */
export function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
}

/** Tiles in one art pixel of the new Shockwave. */
export const RING_ART_PIXEL = 2;
/** It moves in this many steps. */
export const RING_STEPS = 26;

/**
 * How far the new Shockwave has spread at a step, in tiles. A hydrogen bomb's stays
 * near the damage area for the first half, so that it can be followed, and then goes
 * the rest of the way.
 */
export function ringSpread(
  step: number,
  radius: number,
  solidRadius: number,
  isHydro: boolean,
): number {
  const t = step / RING_STEPS;
  const first = isHydro ? Math.min(radius, 1.25 * solidRadius) : radius;
  const spread =
    first * (1 - (1 - t) ** 1.7) + (radius - first) * smoothstep(0.5, 1, t);
  return spread * 0.97 + 3;
}

/** Impact holds a blast for this share of its time at most. */
export const MAX_HOLD = 0.2;

/** The size of a Pixels block, in tiles. */
export const MIN_BLOCK = 2;
const MAX_BLOCK = 12;

/**
 * The biggest block a Pixels can have. A small blast needs smaller ones: the four
 * around its middle reach the square root of two blocks out.
 */
export const biggestBlock = (solidRadius: number) =>
  Math.min(MAX_BLOCK, solidRadius / 1.42);

/** The biggest art pixels a style can have, in tiles, or it would lose its shape. */
export const biggestPixel = (
  type: KnobStyle,
  bomb: NukeExplosionType,
  solidRadius: number,
) => solidRadius / perBomb(BLAST_STYLES[type].minArtPixels, bomb);

/** In any second, a place in a wake goes to another of its colours this often at most. */
const MOST_WAKE_CHANGES = 3;
/**
 * The same for a place on the map, which the wake passes as the boat goes on. With colours
 * that take turns, light and dark, six would be three flashes. For one wake that is fine, but
 * ten side by side would flash in too much of the screen.
 */
const MOST_MAP_CHANGES = 5;
/** How fast a boat goes, in tiles a second: one in each tick. */
export const BOAT_SPEED = 10;
/** Its colours go there and back as a wave, which swings this far from the middle one. */
export const GRADIENT_SWING = 0.49;

/**
 * How fast the colours of a Gradient wake can pass a place, in tiles a second for each tile
 * of colorSize, so that it has no more than `most` changes in any second.
 */
function fastestGradient(colorCount: number, most: number): number {
  // Where in the wave the colour changes, 0 to 1: closer together halfway up.
  const turns: number[] = [];
  for (let i = 0; i < colorCount - 1; i++) {
    const height = (i + 0.5) / (colorCount - 1) - 0.5;
    const turn = Math.acos(height / GRADIENT_SWING) / (2 * Math.PI);
    turns.push(turn, 1 - turn);
  }
  turns.sort((x, y) => x - y);
  // The least of the wave that has one change too many has to take over a second.
  const least = Math.min(
    ...turns.map((from, i) => {
      const last = i + most;
      const waves = Math.floor(last / turns.length);
      return waves + turns[last % turns.length] - from;
    }),
  );
  return 0.99 * least * colorCount;
}

/**
 * The next step of a slider, which for a Gradient's settings are whole numbers: a limit
 * between two would leave the slider there, next to all the others. Adding 0 makes -0 a 0.
 */
const upToStep = (value: number) => Math.ceil(value - 1e-9) + 0;

/**
 * How a Gradient wake can be without flashing, neither beside the boat nor on the map that
 * it goes over: the smallest its colours can be, in tiles, and how fast they can move back
 * from the boat at most and at least, in tiles a second. Those that move back stay nearer
 * to their place on the map. A wake of one colour has nothing that moves.
 */
export function gradientWakeLimits(
  colorSize: number,
  colorCount: number,
): { smallest: number; slowest: number; fastest: number } {
  if (colorCount < 2) return { smallest: 0, slowest: 0, fastest: 0 };
  const onMap = fastestGradient(colorCount, MOST_MAP_CHANGES);
  // From here on they can stay as they are behind the boat.
  const smallest = upToStep(BOAT_SPEED / onMap);
  const size = Math.max(smallest, colorSize);
  const most = size * fastestGradient(colorCount, MOST_WAKE_CHANGES);
  const fastest = -upToStep(-most) + 0;
  const slowest = upToStep(Math.max(-most, BOAT_SPEED - size * onMap));
  return { smallest, slowest, fastest };
}

/**
 * The widest that a Scales and a Plait wake can be, as their settings `fan` and `width`, for
 * how far apart their waves or how long their twists are. Where those are close, a wider one
 * would flash too much with ten side by side.
 */
export const widestScales = (pitch: number) => 1.5 * pitch;
export const widestPlait = (pitch: number) => pitch / 2;

/** The most changes a second that a Transition wake makes. One colour has none. */
const fastestTransitionWake = (colorCount: number) =>
  colorCount < 2 ? 0 : MOST_WAKE_CHANGES;

/**
 * The colours that a Transition wake goes through before it starts again. It goes from
 * near the first to the last and back, and has each of them equally long: a smooth swing
 * would be over the limit halfway.
 */
export function transitionWakeTurn(colorCount: number): number[] {
  const colorAt = (part: number) => Math.round(part * (colorCount - 1));
  const first = colorAt(0.13);
  const ways = colorAt(0.99) - first;
  if (ways === 0) return [first];
  const turn = 2 * ways;
  return Array.from({ length: turn }, (_, i) => {
    const at = (colorAt(0.56) - first + i) % turn;
    return first + (at <= ways ? at : turn - at);
  });
}

/** Which of its colours a Transition wake has after some time, from 0. */
export function transitionWakeColor(
  seconds: number,
  frequency: number,
  colorCount: number,
): number {
  const turn = transitionWakeTurn(colorCount);
  const speed = Math.min(frequency, fastestTransitionWake(colorCount));
  // A hair more, as a third of a second times three can come out just under one.
  const changes = Math.floor(seconds * speed + 1e-6);
  // The clock of a preview can be before its start, where changes is below 0.
  const at = ((changes % turn.length) + turn.length) % turn.length;
  return turn[at];
}

// ---------------------------------------------------------------------------
// The same numbers as in the shaders, which name this file beside them.
// BlastLimits.test.ts runs the shaders to check them.
// ---------------------------------------------------------------------------

/** emberScatter() in shockwave.frag.glsl, `block`: the smallest an ember is, in tiles. */
const MIN_EMBER = 0.5;
/** claw() in shapes.frag.glsl, `gap`: how far out the last cut can be. */
const CLAW_REACH = 0.72;
/**
 * claw(), `f` and `w`: a cut reaches its thickness to each side of its middle, and
 * `gap` leaves it half the spacing there. That trims a thick single cut.
 */
const CLAW_CUT_WIDTH = 2;
/** crust() in shapes.frag.glsl, `plates`: how many fit in an art pixel. */
const CRUST_PLATES_PER_PIXEL = 0.2;
/** crust(), `seams`: how wide they are at least, in art pixels for each plate. */
const CRUST_SEAM_PIXELS = 0.7;
/** circuit() in pictures.frag.glsl, `n`: the tracks a hydrogen bomb has more. */
const CIRCUIT_MORE_TRACKS = 2;
/** The same, on a warhead, which has no setting for it. */
const CIRCUIT_WARHEAD_TRACKS = 2;
/** circuit(), `thick`: half a track's width, for a track width of 1. */
const CIRCUIT_TRACK = { atom: 0.5, hydro: 0.79, mirvWarhead: 0.5 };
/** circuit(), `thick`: the most, shared by the tracks, and the least, in art pixels. */
const CIRCUIT_TRACK_ROOM = 0.17;
const CIRCUIT_TRACK_PIXELS = 0.55;
/** circuit(), `usual`: half a terminal's width, for a terminal size of 1. */
const CIRCUIT_TERMINAL = { atom: 0.083, hydro: 0.049, mirvWarhead: 0.083 };
/** circuit(), `square`: the least of that in art pixels, and the most it can be. */
const CIRCUIT_TERMINAL_PIXELS = 1.45;
const CIRCUIT_TERMINAL_ROOM = 0.45;

// ---------------------------------------------------------------------------
// What a slider should offer
// ---------------------------------------------------------------------------

/**
 * The bombs' outer damage radii, in tiles: nukeMagnitudes() in the game's Config.
 * The tutorial's smaller atom bomb is left out.
 */
export const DAMAGE_RADIUS: Readonly<Record<NukeExplosionType, number>> = {
  atom: 30,
  hydro: 100,
  mirvWarhead: 18,
};

export interface EffectLimits {
  /** How long it plays. Explosions only. */
  seconds?: number;
  /** One entry for every setting the style offers on this bomb. */
  settings: Record<string, { min: number; max: number; hasEffect: boolean }>;
}

/** Where a setting stops making a difference, when that is inside its range. */
interface Reach {
  from?: number;
  to?: number;
  /** For one that does nothing wherever it is. */
  isIdle?: boolean;
}

/**
 * What a slider should offer for these attributes. Guides sliders only: it
 * refuses nothing. For a blast drawn in full: one in a crowd can have other limits.
 */
export function effectLimits(
  effectType: EffectType,
  attributes: Record<string, unknown>,
): EffectLimits {
  const input: Record<string, unknown> = attributes ?? {};
  const style = Object.keys(EFFECT_SETTINGS).includes(effectType)
    ? effectStyle(effectType, input.type as string)
    : undefined;
  const bomb = isBomb(input.nukeType) ? input.nukeType : "atom";
  if (!style || !offersBomb(style, bomb)) return { settings: {} };

  const isExplosion = effectType === "nukeExplosion";
  // It has no size or speed to read.
  if (isExplosion && style.type === "classic") {
    return { seconds: NORMAL_EXPLOSION_MS / 1000, settings: {} };
  }
  const offered = style.settings.filter((s) => offersBomb(s, bomb));
  const value = (key: string) =>
    readSetting(
      style.settings.find((s) => s.key === key)!,
      input[key],
      bomb,
    );
  const reaches = isExplosion
    ? explosionReaches(style.type, bomb, value, input.colors)
    : effectType === "transportShipTrail"
      ? wakeReaches(style.type, value, input.colors)
      : {};
  const limits: EffectLimits = {
    settings: Object.fromEntries(
      offered.map((s) => [s.key, narrowed(s, bomb, reaches[s.key])]),
    ),
  };
  if (isExplosion)
    limits.seconds = explosionMs(value("size"), value("speed")) / 1000;
  return limits;
}

const isBomb = (value: unknown): value is NukeExplosionType =>
  (Object.keys(DAMAGE_RADIUS) as unknown[]).includes(value);

/** A setting's range, cut to where it makes a difference. */
function narrowed(
  setting: EffectSetting,
  bomb: NukeExplosionType,
  { from = -Infinity, to = Infinity, isIdle = false }: Reach = {},
): EffectLimits["settings"][string] {
  const least = perBomb(setting.min, bomb);
  const most = perBomb(setting.max, bomb);
  // Before rounding: with room for 1.2, an item that has 2 still looks different.
  const hasEffect = !isIdle && Math.max(least, from) < Math.min(most, to);
  if (setting.integer) {
    // A sum can come out a hair past a whole number.
    from = Math.ceil(from - 1e-9);
    to = Math.floor(to + 1e-9);
  }
  const max = Math.max(Math.min(most, to), least);
  const min = Math.min(Math.max(least, from), max);
  return { min, max, hasEffect };
}

function wakeReaches(
  type: string,
  value: (key: string) => number,
  colors: unknown,
): Record<string, Reach> {
  if (type === "wakeScales")
    return { fan: { to: widestScales(value("pitch")) } };
  if (type === "wakePlait")
    return { width: { to: widestPlait(value("pitch")) } };
  if (type !== "wakeGradient" && type !== "wakeTransition") return {};
  const valid = (Array.isArray(colors) ? colors : []).filter(
    (c) => typeof c === "string" && colord(c).isValid(),
  );
  const length = Math.min(
    valid.length,
    maxColorsOf("transportShipTrail", type),
  );
  // Colours that are all the same don't show that they move, as in an explosion.
  const shown = valid.slice(0, length).map((c) => colord(c).toHex());
  const isIdle = new Set(shown).size < 2;
  if (type === "wakeTransition")
    // Not up to 0 with one colour: an editor that clamps would save that.
    return {
      frequency: isIdle ? { isIdle } : { to: fastestTransitionWake(length) },
    };
  if (isIdle) return { colorSize: { isIdle }, movementSpeed: { isIdle } };
  const limits = gradientWakeLimits(value("colorSize"), length);
  return {
    colorSize: { from: limits.smallest },
    movementSpeed: { from: limits.slowest, to: limits.fastest },
  };
}

function explosionReaches(
  type: string,
  bomb: NukeExplosionType,
  value: (key: string) => number,
  colors: unknown,
): Record<string, Reach> {
  const size = value("size");
  const solidRadius = Math.min(size / 2, DAMAGE_RADIUS[bomb]);
  const reaches: Record<string, Reach> = {
    speed: {
      from: (size * 1000) / MAX_EXPLOSION_DURATION_MS,
      to: (size * 1000) / MIN_EXPLOSION_DURATION_MS,
    },
    transitionSpeed: { isIdle: !hasColorChange(type, colors) },
    hold: { to: explosionMs(size, value("speed")) * MAX_HOLD },
  };
  if (type === "embers") reaches.thickness = { from: MIN_EMBER };
  if (type === "shockwaveRing")
    reaches.thickness = ringReach(size / 2, bomb, solidRadius);
  if (isPixelsStyle(type))
    reaches.thickness = { from: MIN_BLOCK, to: biggestBlock(solidRadius) };
  if (!isKnobStyle(type)) return reaches;

  const biggest = biggestPixel(type, bomb, solidRadius);
  reaches.pixelSize = { to: biggest };
  // An art pixel as it is drawn, in units of the blast's radius.
  const pixel = Math.min(value("pixelSize"), biggest) / solidRadius;
  if (type === "claw") {
    const side = Math.floor(value("cuts") / 2); // cuts to each side
    reaches.spacing = {
      to: side > 0 ? CLAW_REACH / side : CLAW_CUT_WIDTH * value("cutThickness"),
    };
  } else if (type === "crust") {
    const most = CRUST_PLATES_PER_PIXEL / pixel;
    reaches.plateCount = { to: most };
    reaches.seams = {
      from: CRUST_SEAM_PIXELS * Math.min(value("plateCount"), most) * pixel,
    };
  } else if (type === "circuit") {
    const tracks =
      bomb === "mirvWarhead"
        ? CIRCUIT_WARHEAD_TRACKS
        : value("tracks") + (bomb === "hydro" ? CIRCUIT_MORE_TRACKS : 0);
    const track = CIRCUIT_TRACK[bomb] / solidRadius;
    reaches.trackWidth = {
      from: (CIRCUIT_TRACK_PIXELS * pixel) / track,
      to: CIRCUIT_TRACK_ROOM / tracks / track,
    };
    const terminal = Math.max(
      CIRCUIT_TERMINAL[bomb],
      CIRCUIT_TERMINAL_PIXELS * pixel,
    );
    reaches.terminalSize = { to: CIRCUIT_TERMINAL_ROOM / tracks / terminal };
  }
  return reaches;
}

/**
 * Where the new Shockwave's ring weight makes a difference: shockwave() in
 * base.frag.glsl, step by step. Its ring is `share` times the weight wide, but at
 * least 2 art pixels and at most `most`. A few pieces of it are 2 wider.
 */
function ringReach(
  radius: number,
  bomb: NukeExplosionType,
  solidRadius: number,
): Reach {
  let from = Infinity;
  let to = -Infinity;
  for (let step = 0; step < RING_STEPS; step++) {
    const t = step / RING_STEPS;
    const front = ringSpread(step, radius, solidRadius, bomb === "hydro");
    if (front < Math.min(24, radius * 0.6)) continue; // only the burst shows
    const reach = Math.min(front, radius - 3) / RING_ART_PIXEL;
    const most = 0.6 * reach;
    if (most <= 2) continue;
    const share = 1.3 - 0.6 * t;
    from = Math.min(from, 2 / share);
    // The wider pieces are those above 0.8, and the last to go. Behind the ring its
    // weight still leaves more or less room for sparks.
    const gone = 1.05 * smoothstep(0.62, 1.04, t);
    const ring = gone < 0.8 ? most : gone < 1 ? most - 2 : 0;
    to = Math.max(to, Math.max(ring, 0.32 * reach) / share);
  }
  return from < to ? { from, to } : { isIdle: true };
}

/**
 * Whether moving through an explosion's colours shows. The old styles have only the
 * colours themselves; the newer ones make four inks of them, so that a single colour
 * also has shades to move through.
 */
function hasColorChange(type: string, colors: unknown): boolean {
  const palette = explosionColors(Array.isArray(colors) ? colors : []);
  const shown = isNewExplosionStyle({ type })
    ? explosionInks(palette)
    : palette;
  return shown.some((color) => color.some((c, i) => c !== shown[0][i]));
}
