/**
 * Which step of its movement a blast is at. The pictures don't glide: they move in 10
 * to 32 steps, so in most frames the one on BlastSheet is still right and FxBlastPass
 * doesn't draw it again.
 *
 * The numbers are those of the shaders. BlastSteps.test.ts runs these, and fails when a
 * picture changes without a new step.
 */

import { BLAST_STYLES } from "./BlastStyles";

/** A blast as the shader gets it. */
export interface SteppingBlast {
  kind: number;
  /** 0 to 1. */
  age: number;
  /** 1 = the small drawing made for warheads. */
  lite: number;
  /** 1 = hydrogen bomb. */
  big: number;
  /** For Crystal, the age it opens from. */
  solidPace: number;
}

const SHAPES_STEPS = 12;
const PIXELS_STEPS = 16;
/** This close to the next step, in steps, a graphics card may be there already. */
const UNSURE = 0.001;

const kindsOf = (wanted: string) =>
  new Set(
    Object.values(BLAST_STYLES)
      .filter(({ group }) => group === wanted)
      .map(({ kind }) => kind),
  );
const SHAPES = kindsOf("shapes");
const PIXELS = kindsOf("base");

/** Changes whenever the picture does. NaN, so never the same, when that isn't sure. */
export function blastStep(blast: SteppingBlast): number {
  const { kind, age, lite, big, solidPace } = blast;
  if (SHAPES.has(kind)) return whole(age * SHAPES_STEPS);
  if (PIXELS.has(kind)) return whole(age * solidPace * PIXELS_STEPS);
  const steps = lite > 0.5 ? 10 : big > 0.5 ? 32 : 23;
  const step = whole(age * steps);
  if (kind !== BLAST_STYLES.crystal.kind || age <= solidPace) return step;
  // crystal() opens in steps of its own, which are over before `last` is.
  const last = lite > 0.5 ? 4 : big > 0.5 ? 14 : 10;
  const opened =
    1 + ((last - 1) * (age - solidPace)) / (last / steps - solidPace);
  return step + 100 * (opened >= last ? last : whole(opened));
}

function whole(steps: number): number {
  const step = Math.floor(steps + UNSURE);
  // At 0 exactly, where Impact can hold a blast, it is sure.
  const least = Math.max(steps - UNSURE, Math.min(steps, 0));
  return step === Math.floor(least) ? step : NaN;
}
