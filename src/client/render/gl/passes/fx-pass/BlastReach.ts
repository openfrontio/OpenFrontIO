/**
 * How far a blast's drawing goes at each moment. FxBlastPass draws no more of the map
 * than that, or a wide Shockwave would cost the same from its first step to its last.
 *
 * The numbers are those of base.frag.glsl, always on the far side: BlastReach.test.ts
 * runs the shaders and fails when a style draws past them.
 */

import { RING_ART_PIXEL, smoothstep } from "./BlastLimits";
import { BLAST_STYLES } from "./BlastStyles";

/** A blast as the shader gets it. */
export interface MovingBlast {
  kind: number;
  /** 0 to 1. */
  age: number;
  /** Half the width it can ever have, in tiles. */
  radius: number;
  solidRadius: number;
  /** For Shockwave, how far its ring has spread. */
  solidPace: number;
  knobs: ArrayLike<number>;
  /** In tiles. Pixels has the size of its blocks in its first knob. */
  pixelSize: number;
  /** 1 = the small drawing. */
  lite: number;
  /** 1 = hydrogen bomb. */
  big: number;
}

const { shockwaveRing, pixelsSlam, pixelsSplit, pixelsSurge, fireworksWillow } =
  BLAST_STYLES;
const PIXELS: ReadonlySet<number> = new Set([
  pixelsSlam.kind,
  pixelsSplit.kind,
  pixelsSurge.kind,
]);

/** Past the last pixel by this much, in art pixels, so that rounding can't cut it. */
const SPARE = 0.05;

/**
 * How much of its radius the square it draws in needs, 0 to 1. The other styles stay
 * inside the damage area, and fill it almost at once: they get all of it.
 */
export function blastReach(blast: MovingBlast): number {
  const { kind, radius } = blast;
  let reach = radius;
  if (kind === shockwaveRing.kind) reach = ringReach(blast);
  else if (PIXELS.has(kind)) reach = pixelsReach(blast);
  else if (kind === fireworksWillow.kind) reach = willowReach(blast) * radius;
  return Math.min(reach / radius, 1);
}

/**
 * Whether a style is drawn in an octagon, which leaves out a sixth of the square. Only
 * Pixels, whose crowds of warheads need it to cost no more than the old explosions.
 */
export const cutsCorners = (kind: number): boolean => PIXELS.has(kind);

/**
 * Where that octagon's corners are along each side of the square, 0 for its middle and 1
 * for its end. Without room for the corners of the blocks it would be 0.414.
 */
export function blastCut(
  { kind, radius, knobs }: Pick<MovingBlast, "kind" | "radius" | "knobs">,
  reach: number,
): number {
  if (!cutsCorners(kind) || reach === 0) return 1;
  // In blocks. From the middle of a block to its corner is 0.71, and pixelsReach()
  // has 0.5 of that. Where the widest square stops it, a block's middle can be 0.1
  // past the edge.
  const half = (reach * radius) / knobs[0];
  const corner = half + 0.21 + (reach < 1 ? 0 : 0.6 + SPARE);
  return Math.min((Math.SQRT2 * corner) / half - 1, 1);
}

/**
 * Whether a blast is drawn with a hole in its middle. Only a Surge: once its solid part
 * has burnt out it is a thin ring. One that is hardly slower than that part has no time
 * for it. This is the same for a blast's whole life, so that a MIRV stays one draw call.
 */
export const isHollow = (kind: number, solidPace: number): boolean =>
  kind === pixelsSurge.kind && solidPace >= 1.25;

/** From the middle of an octagon to its side, where to its corner is 1. */
const OCTAGON_SIDE = 0.923;

/**
 * How wide that hole is now, as part of the square's width: an octagon with nothing in
 * it. The numbers are those of pixels(), always on the near side.
 */
export function blastHole(blast: MovingBlast, reach: number): number {
  const { kind, age, radius, solidRadius, solidPace, lite, knobs } = blast;
  if (!isHollow(kind, solidPace) || reach === 0) return 0;
  // A graphics card can be a step behind when age is right between two.
  const surely = Math.floor(age * solidPace * 16 - 0.001) / 16;
  if (surely < 1) return 0; // the solid part can still be there
  // In blocks. The last of the flying ones, and none is nearer than limit + 1.48.
  const limit = solidRadius / knobs[0];
  const room = Math.max(0, radius / knobs[0] - limit - 1.55);
  const run = easeOut((surely / solidPace) * 1.55);
  const last = limit + 1.5 + room * 0.87 * run - (lite > 0.5 ? 1.1 : 5.1);
  // From the middle of a block to its corner is 0.71.
  const clear = Math.max(last, limit + 1.48) - 0.71 - SPARE;
  // On the sheet the square is up to one block wider each way, and the hole with it.
  const half = (reach * radius) / knobs[0] + 1;
  return Math.max((OCTAGON_SIDE * clear) / half, 0);
}

/** shockwave(): the ring's outer edge, rounded up to whole art pixels. */
function ringReach({ radius, solidPace, knobs }: MovingBlast): number {
  const isShown =
    knobs[1] > 0.5 || solidPace >= Math.min(24, radius * 0.6) - 0.01;
  if (!isShown) return 0; // the burst has the first moments to itself
  const edge = Math.min(solidPace, radius - 3) / RING_ART_PIXEL + 0.8;
  return (Math.ceil(edge + 0.5) + SPARE) * RING_ART_PIXEL;
}

/** By this part of its time even the last block has gone out: 0.77 + 0.205, and a bit. */
const PIXELS_OVER = 0.976;

/** pixels(): the solid part, or the block furthest out of those that fly. */
function pixelsReach(blast: MovingBlast): number {
  const { kind, age, radius, solidRadius, solidPace } = blast;
  const block = blast.knobs[0];
  // A graphics card can be a step behind when age is right between two, or further.
  const surely = Math.floor(age * solidPace * 16 - 0.001) / 16;
  if (surely >= 1 && surely / solidPace > PIXELS_OVER) return 0;
  const late = Math.floor(age * solidPace * 16 + 0.001) / (16 * solidPace);
  if (late <= 0.045) return solidRadius + SPARE * block;
  const limit = solidRadius / block;
  const room = Math.max(0, radius / block - limit - 1.55);
  const run =
    kind === pixelsSlam.kind
      ? easeOut(late * 1.12)
      : kind === pixelsSplit.kind
        ? smoothstep(0.08, 0.79, late + 0.09)
        : easeOut(late * 1.55);
  const past = kind === pixelsSplit.kind ? 2.3 : 1.1;
  // From the middle of a block to its edge is half a block more.
  return (limit + 1.5 + room * run + past + 0.5 + SPARE) * block;
}

/**
 * display() in fireworks.frag.glsl, 0 to 1: how high and wide the big shell has grown,
 * for as long as the small ones around it haven't begun. After that it is all of it.
 */
function willowReach(blast: MovingBlast): number {
  const { age, radius, pixelSize, lite, big, knobs } = blast;
  // A graphics card can be a step further when age is right between two.
  const steps = big > 0.5 ? 32 : 23;
  const t = Math.floor(age * steps + 0.001) / steps;
  if (lite > 0.5 || t > 0.134) return 1;
  // canopy(): the tips go up from the middle, and no branch goes out or up faster.
  const fall = knobs[2];
  const size = 0.99 / (1 + 0.3 * Math.max(fall - 1, 0));
  const grown = 0.14 + 0.98 * easeOut((t / 0.99) * 1.27);
  const lift = 2.25 * Math.sqrt(fall) * 1.09;
  const drop = 1.26 * fall;
  const top = Math.min(grown, lift / (2 * drop));
  const up = size * (lift - drop * top) * top - 0.09;
  const down = size * 1.67 * fall * grown ** 2 + 0.09;
  const out = size * 1.04 * grown;
  // shell(): the second one, inside it.
  const u = (t / 0.99) * 1.9;
  const inner =
    0.09 + 0.455 * (easeOut(u * 1.85 + 0.105) + 0.27 * fall * u ** 2);
  // A steep branch is up to 3.7 art pixels high at its tip, and 0.71 to a corner.
  const more = ((4.5 + SPARE) * pixelSize) / radius;
  const around = Math.max(Math.hypot(out, Math.max(up, down, 0)), inner, 0.23);
  return Math.min(around + more, 1);
}

/** As in common.glsl. */
const easeOut = (x: number) => 1 - (1 - Math.min(Math.max(x, 0), 1)) ** 2;
