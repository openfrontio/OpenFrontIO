import { Progress } from "@openfront/shared/ApiSchemas";
import {
  LEVEL_BADGE_MAX_LEVEL,
  LevelBadge,
  packLevelBadge,
} from "@openfront/shared/LevelBadgeWire";
import { createHmac, randomBytes } from "node:crypto";

// Prestige 1, level 99: the highest a decoy goes, whatever the real rank.
const DECOY_MAX_RANK = 2 * LEVEL_BADGE_MAX_LEVEL - 1;

// The roster's level badge for a joining player, from the `player` of the game
// server's own /users/@me lookup — never from anything the client sent. An API
// without the `levelHidden` setting omits the field, which reads as shown.
//
// A player who hides their level still gets a badge, a made-up one no higher
// than their real rank (decoyLevelBadge): a missing badge marks someone who
// hides their level or plays anonymously, which is whom a stream sniper is
// looking for. No badge only for a player with no progress to hide (a guest,
// a brand-new account, an API with progression off).
export function levelBadgeForPlayer(
  player: { progress?: Progress; levelHidden?: boolean },
  random: () => number = Math.random,
): LevelBadge | undefined {
  const real = levelBadgeFromProgress(player.progress);
  if (real === undefined) return undefined;
  return player.levelHidden === true ? decoyLevelBadge(real, random) : real;
}

// One secret per server process. A game lives in one process, and a lobby
// reconnect comes back to it, so the same secret is there for the whole game.
const DECOY_SECRET = randomBytes(32);

// The "random" a decoy is drawn from, fixed for one player in one game: the
// same number on every call, so a player who reconnects before the game starts
// (which joins them again from scratch) keeps the badge the lobby already saw,
// and a new game draws a new one. It comes from a keyed hash, so the badge
// says nothing about the real level to anyone without the secret, and the
// number itself does not depend on the real rank.
export function decoyRandomFor(
  gameID: string,
  persistentID: string,
): () => number {
  const digest = createHmac("sha256", DECOY_SECRET)
    .update(`${gameID}\n${persistentID}`)
    .digest();
  const draw = digest.readUIntBE(0, 6) / 2 ** 48;
  return () => draw;
}

// A made-up badge in place of a real one, never above it and never above
// prestige 1. Rank is prestige * 100 + level, so level 34 at prestige 1 is
// rank 134. The decoy is a whole number drawn evenly from 1..rank (at most
// 199), shown the same way: 1..100 is that level at prestige 0, 101..199 is
// prestige 1. Pass decoyRandomFor(...) as `random` so a player gets the same
// badge every time they join the same game; the default is for tests. Never a
// legend. Display-only, like every roster badge.
export function decoyLevelBadge(
  real: LevelBadge,
  random: () => number = Math.random,
): LevelBadge {
  const rank = real.prestige * LEVEL_BADGE_MAX_LEVEL + real.level;
  const top = Math.min(rank, DECOY_MAX_RANK);
  const pick = 1 + Math.floor(random() * top);
  const prestige = Math.floor((pick - 1) / LEVEL_BADGE_MAX_LEVEL);
  return {
    level: pick - prestige * LEVEL_BADGE_MAX_LEVEL,
    prestige,
    legend: false,
  };
}

// The badge from a /users/@me `progress`. Undefined (no badge) when there is
// no progress: a guest, the API has progression off, or the field was
// malformed (UserMeResponseSchema already reads a malformed object as absent).
//
// The API types these as plain numbers, but the roster packs them into one
// small integer (packLevelBadge: level 1..100, prestige 0..10), so anything
// it cannot pack drops the badge rather than sending a wrong one.
export function levelBadgeFromProgress(
  progress: Progress | undefined,
): LevelBadge | undefined {
  if (progress === undefined) return undefined;
  const { level, prestige, legend } = progress;
  const badge = { level, prestige, legend };
  return packLevelBadge(badge) === undefined ? undefined : badge;
}
