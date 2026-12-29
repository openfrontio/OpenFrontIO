import { translateText } from "../Utils";

export type SeasonLadder = "ffa" | "1v1" | "2v2";

// 1v1 and 2v2's first season ran on the Elo players already had, with no
// reset, so players know it as the Beta season, and the API's season 2 (the
// first that started everyone at 1500) as Season 1. The API, the stored
// standings and the title ids keep the API's numbers: only the text players
// read changes. FFA's seasons are named by their own numbers.
function shownNumber(ladder: SeasonLadder, n: number): number | "beta" {
  if (ladder === "ffa") return n;
  return n <= 1 ? "beta" : n - 1;
}

/** A season's name, e.g. "Season 1" or "Beta season", by the API's number. */
export function seasonName(ladder: SeasonLadder, n: number): string {
  const shown = shownNumber(ladder, n);
  return shown === "beta"
    ? translateText("season_names.beta")
    : translateText("season_names.season", { n: shown });
}

/** The short form for a profile line, e.g. "S1" or "Beta". */
export function seasonShortName(ladder: SeasonLadder, n: number): string {
  const shown = shownNumber(ladder, n);
  return shown === "beta"
    ? translateText("season_names.beta_short")
    : translateText("season_names.season_short", { n: shown });
}
