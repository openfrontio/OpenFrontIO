// The sheet of still pictures of the new explosion styles, for the Store's cards and
// for hosts of the preview package. Its server entry includes this file, so it may
// import nothing of the renderer and needs no document.

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import type { NewExplosionStyle } from "@openfront/shared/EffectSettings";

/**
 * The style in each column of the saved sheet. After a change here, save it again
 * with the Effect Editor's "Save card pictures". A style that isn't listed keeps the
 * old swatch.
 */
export const EXPLOSION_CARD_STYLES: readonly NewExplosionStyle[] = [
  "shockwaveRing",
  "sparklesStars",
  "pixelsSlam",
  "pixelsSplit",
  "pixelsSurge",
  "boil",
  "whorl",
  "shatter",
  "spill",
  "crust",
  "thunder",
  "claw",
  "mushroom",
  "implode",
  "skull",
  "circuit",
  "crystal",
  "bloom",
  "glitch",
  "fireworksPeony",
  "fireworksWillow",
  "fireworksFinale",
];

/** The sheet of explosion pictures: one row per bomb, one column per style. */
export const EXPLOSION_CARDS: {
  path: "atlases/explosion-cards.png";
  /** The width and height of one picture, in pixels. */
  size: 64;
  bombs: readonly NukeExplosionType[];
  styles: readonly string[];
  /** The sheet's grey for each of the four colours, first to last. */
  greys: readonly number[];
} = {
  path: "atlases/explosion-cards.png",
  size: 64,
  bombs: ["atom", "hydro", "mirvWarhead"],
  styles: EXPLOSION_CARD_STYLES,
  greys: [255, 192, 128, 64],
};

/**
 * Which of the four colours a level (0 to 255) in the sheet stands for: that of the
 * nearest grey, as a browser or a graphics card may shift a picture's levels a little.
 */
export function nearestGrey(level: number): number {
  const { greys } = EXPLOSION_CARDS;
  let nearest = 0;
  greys.forEach((grey, at) => {
    if (Math.abs(level - grey) < Math.abs(level - greys[nearest])) nearest = at;
  });
  return nearest;
}
