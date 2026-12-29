import { z } from "zod/v4";

// The stats a player card can show (a tracker's cosmetic name is its stat).
// Its own module, with no imports of ours, so both the catalogue
// (CosmeticSchemas) and the card wire schema (PlayerCardSchemas) can use it
// without importing each other.
export const TRACKER_STATS = [
  "wins",
  "games_played",
  // A whole percent, 0–100. The API sends no value under 10 games, and the
  // card then shows no line for it.
  "win_rate",
  "nukes_launched",
  "conquests",
  "best_elo",
  "ffa_peak_rating",
  // One ladder alone, every season counted; best_elo is the higher of the two.
  "peak_elo_1v1",
  "peak_elo_2v2",
  // Moderation cases a Mod or Lead Mod has reviewed. The API decides what
  // counts; the card shows its number.
  "cases_reviewed",
  // Players a Lead Mod or Admin has banned. The API decides what counts; the
  // card shows its number.
  "players_banned",
  // Public games only; the API decides what counts.
  "betrayals",
  "cities_built",
  "gold_earned",
  "trade_ships_captured",
  "warships_sunk",
  "nukes_shot_down",
  "maps_won",
] as const;

export const TrackerStatSchema = z.enum(TRACKER_STATS);
export type TrackerStat = z.infer<typeof TrackerStatSchema>;

// Every card owner can show these: no flare and no catalogue entry needed.
// The rest are paid, one `cardTracker:<stat>` cosmetic each.
export const FREE_TRACKER_STATS = [
  "wins",
  "games_played",
  "win_rate",
] as const satisfies readonly TrackerStat[];

export function isFreeTrackerStat(stat: string): boolean {
  return (FREE_TRACKER_STATS as readonly string[]).includes(stat);
}

// A card shows at most this many trackers.
export const MAX_CARD_TRACKERS = 3;
