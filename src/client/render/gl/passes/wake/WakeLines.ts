/**
 * The two boat wakes that are only a line, one tile wide: wakeLine and wakeFade. These
 * are their colours for a still picture. In a match boatLine() in trail.frag.glsl does
 * the same sums, so change both together. BoatLine.test.ts compares them.
 */

import type { WakeLook } from "./WakePatterns";

/** How strong they are, all the way: mapOverlay.trailAlpha. */
export const LINE_ALPHA = 150 / 255;
/** wakeFade keeps its first colour for this share of its length. */
const FADE_START = 0.29;
/** And it sways this far to each side, as a share of its length. */
const SWAY = 0.125;
const SWAY_SECONDS = 4;
/** How fast the bands of wakeLine go back over the map, in tiles a second. */
const BAND_SPEED = 5;

/** A colour's number, that of another one, and how far it is on the way to that. */
export type LineColor = readonly [from: number, to: number, part: number];

/**
 * What a line has so many tiles behind the boat, after some seconds. `gone` is how far
 * the boat has come, in tiles: the bands of wakeLine don't go along with it.
 */
export function wakeLineColor(
  look: WakeLook,
  behind: number,
  seconds = 0,
  gone = 0,
): LineColor {
  const { style, colorCount, settings } = look;
  const count = Math.min(colorCount, 2);
  if (style === "wakeFade") {
    const sway = SWAY * Math.sin((seconds / SWAY_SECONDS) * 2 * Math.PI);
    const part = (behind / settings[0] + sway - FADE_START) / (1 - FADE_START);
    return [0, count - 1, Math.min(1, Math.max(0, part))];
  }
  const moved = gone + BAND_SPEED * seconds;
  const at = Math.floor((behind - moved + 0.01) / settings[0]);
  const band = at - count * Math.floor(at / count);
  return [band, band, 0];
}
