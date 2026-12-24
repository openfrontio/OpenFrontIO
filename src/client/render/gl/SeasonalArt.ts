import type { FxTheme } from "./passes/fx-pass/FxThemes";

/**
 * A limited-time look for the in-game sprites, handed to the renderer by its
 * host. Passes use their normal art when they aren't given one, and never
 * import seasonal art themselves: the cosmetic preview bundles the passes but
 * ships only the normal atlases.
 */
export interface SeasonalArt {
  fx: FxTheme;
  /** Whether a tile is land right now; random map effects only spawn on land. */
  isLand(ref: number): boolean;
}
