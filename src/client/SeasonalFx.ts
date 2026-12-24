import type { UserSettings } from "./UserSettings";

/**
 * A limited-time look for the in-game sprites. The renderer uses its normal
 * art when it isn't given one. The settings screen imports this file, so it
 * must not import game client code.
 */
export interface SeasonalFx {
  theme: "newYear";
  /** Whether a tile is land right now; random map effects only spawn on land. */
  isLand(ref: number): boolean;
}

/** Dec 31 through Jan 2, in the time zone of `now` (the player's local clock). */
export function isNewYearSeason(now: Date): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return (month === 11 && day === 31) || (month === 0 && day <= 2);
}

/** The seasonal look for a game loading at `now`, if any. */
export function resolveSeasonalFx(
  settings: UserSettings,
  now: Date,
  isLand: (ref: number) => boolean,
): SeasonalFx | undefined {
  if (!isNewYearSeason(now) || !settings.newYearEffects()) return undefined;
  return { theme: "newYear", isLand };
}
