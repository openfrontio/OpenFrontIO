import type { SeasonResult } from "@openfront/shared/ApiSchemas";
import { html, nothing, type TemplateResult } from "lit";
import { translateText } from "../Utils";
import { seasonShortName } from "./SeasonName";

const LADDER_KEYS = {
  ffa: "profile_card.ladder_ffa",
  "1v1": "profile_card.ladder_1v1",
  "2v2": "profile_card.ladder_2v2",
} as const;

// One line per past season the player placed in, e.g. "S1 1v1: #57, 2140" or
// "Beta 1v1: #2, 2575".
// Shown on the profile card, and on its own where a profile has no card.
export function renderSeasonResults(
  results: SeasonResult[],
  className = "mt-4",
): TemplateResult | typeof nothing {
  if (results.length === 0) return nothing;
  return html`<div
    data-season-results
    class="${className} text-sm text-white/80"
  >
    <div class="text-xs uppercase tracking-wider text-white/60">
      ${translateText("profile_card.past_seasons")}
    </div>
    ${results.map(
      (r) =>
        html`<div data-season-result class="tabular-nums">
          ${
            r.rating === null
              ? translateText("profile_card.season_line_rank", {
                  season: seasonShortName(r.ladder, r.season),
                  ladder: translateText(LADDER_KEYS[r.ladder]),
                  rank: r.rank,
                })
              : translateText("profile_card.season_line", {
                  season: seasonShortName(r.ladder, r.season),
                  ladder: translateText(LADDER_KEYS[r.ladder]),
                  rank: r.rank,
                  rating: Math.round(r.rating),
                })
          }
        </div>`,
    )}
  </div>`;
}
