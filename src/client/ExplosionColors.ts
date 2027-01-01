// An explosion item's colours as the game draws them. The Store's cards, the
// renderer and the preview package's server entry all use this, so it may import
// nothing of the renderer and needs no document.

import { EFFECT_SETTINGS } from "@openfront/shared/EffectSettings";
import {
  DEFAULT_NUKE_EXPLOSION_COLOR,
  explosionInks,
  type Rgb,
} from "@openfront/shared/ExplosionInks";
import { colord } from "colord";

/**
 * An item's colours as an explosion uses them, 0 to 1: without those that are no
 * colour or too many, and purple when none is left.
 */
export function explosionColors(colors: readonly unknown[]): Rgb[] {
  const used = colors
    .filter((c) => typeof c === "string")
    .map((c) => colord(c))
    .filter((c) => c.isValid())
    .slice(0, EFFECT_SETTINGS.nukeExplosion.maxColors)
    .map((c): Rgb => {
      const { r, g, b } = c.toRgb();
      return [r / 255, g / 255, b / 255];
    });
  return used.length > 0 ? used : [DEFAULT_NUKE_EXPLOSION_COLOR];
}

/** The four colours the new styles are drawn in, as "#rrggbb". */
export function explosionInkColors(colors: readonly string[]): string[] {
  return explosionInks(explosionColors(colors)).map(
    (ink) =>
      `#${ink
        .map((channel) =>
          Math.round(channel * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`,
  );
}
