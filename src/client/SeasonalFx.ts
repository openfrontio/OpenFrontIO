import type { UserSettings } from "./UserSettings";

// When the limited-time in-game looks are on. The settings screen imports this
// file, so it must not import game client code; the art is in
// render/gl/NewYearArt.ts.

// index.html repeats these dates to theme the home page before the first paint.

/** Oct 25 through Nov 1, in the time zone of `now`. */
export function isHalloweenSeason(now: Date): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return (month === 9 && day >= 25) || (month === 10 && day === 1);
}

/** Dec 1 through Dec 30, in the time zone of `now`. Then it's New Year. */
export function isChristmasSeason(now: Date): boolean {
  return now.getMonth() === 11 && now.getDate() <= 30;
}

/** Dec 31 through Jan 2, in the time zone of `now` (the player's local clock). */
export function isNewYearSeason(now: Date): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return (month === 11 && day === 31) || (month === 0 && day <= 2);
}

/** Whether a game loading at `now` gets the New Year look. Replays never do. */
export function newYearEffectsActive(
  settings: UserSettings,
  now: Date,
  isReplay: boolean,
): boolean {
  return !isReplay && isNewYearSeason(now) && settings.newYearEffects();
}
