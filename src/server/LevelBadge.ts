import { Progress } from "@openfront/shared/ApiSchemas";
import { LevelBadge, packLevelBadge } from "@openfront/shared/LevelBadgeWire";

// The roster's level badge for a joining player, from the `player` of the game
// server's own /users/@me lookup — never from anything the client sent. No
// badge when the player chose to hide their level (`levelHidden`); an API
// without the setting omits the field, which reads as shown.
//
// Nor for a brand-new player (level 1, no prestige). A missing badge is
// otherwise a tell: it marks someone who hides their level or plays under an
// anonymous name, which is whom a stream sniper is looking for. A player has
// no progress until their first scored game and a single game almost always
// levels them up, so "no badge" now also covers every new account, and those
// players are never left out of anything that matters. A prestiged player is
// back at level 1 too, but keeps their badge: the prestige is the show.
export function levelBadgeForPlayer(player: {
  progress?: Progress;
  levelHidden?: boolean;
}): LevelBadge | undefined {
  if (player.levelHidden === true) return undefined;
  const badge = levelBadgeFromProgress(player.progress);
  return badge !== undefined && isNewPlayer(badge) ? undefined : badge;
}

function isNewPlayer(badge: LevelBadge): boolean {
  return badge.level === 1 && badge.prestige === 0 && !badge.legend;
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
