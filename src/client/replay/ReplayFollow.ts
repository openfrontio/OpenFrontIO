/**
 * Which player a replay follows. A game link may name one by account
 * (`/game/<id>?player=<publicId>`), so a moderator opening a game from a case
 * watches the case's player rather than whoever is first in the list.
 *
 * The record the API serves names each player's account (`publicID`), but the
 * replay's own schema drops it, so the account is matched to the game's
 * client id from the raw record, once, before the viewer opens. The viewer's
 * hash then carries the client id (`#replay-viewer=<id>&follow=<clientID>`),
 * which the parsed record does have, so a reload follows the same player.
 */

import { GAME_ID_REGEX } from "@openfront/engine-api/Schemas";
import { momentParam, setMoment, type ReplayMoment } from "./ReplayMoment";

/** The public id every deleted account shares (docs/API.md): no one person. */
const DELETED_PUBLIC_ID = "REDACTED";

/** An account's public id as a game link may carry it. */
const PUBLIC_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The public id a game link names (`?player=`, any case), or null. */
export function followParam(search: string): string | null {
  for (const [key, value] of new URLSearchParams(search)) {
    if (key.toLowerCase() !== "player") continue;
    const trimmed = value.trim();
    return PUBLIC_ID.test(trimmed) ? trimmed : null;
  }
  return null;
}

/**
 * `url` (an absolute URL, e.g. a versioned replay shell's) keeping the page's
 * `?player=<publicId>` when `search` has a valid one, so the link keeps
 * following them, and the moment to open at (ReplayMoment.ts): the one
 * `search` names, unless the caller already has it. The id is
 * checked against PUBLIC_ID here, where it goes into the URL, and set through
 * URLSearchParams, so nothing else is carried.
 */
export function followingUrl(
  url: string,
  search: string,
  moment: ReplayMoment | null = momentParam(search),
): string {
  const target = new URL(url);
  const publicId = followParam(search);
  if (publicId !== null && PUBLIC_ID.test(publicId)) {
    target.searchParams.set("player", publicId);
  }
  if (moment !== null) setMoment(target.searchParams, moment);
  return target.href;
}

/**
 * The client id of the account `publicId` in a record as the API served it
 * (before the replay schema drops `publicID`), or null when it isn't there.
 */
export function followClientID(
  rawRecord: unknown,
  publicId: string | null,
): string | null {
  if (publicId === null || publicId === DELETED_PUBLIC_ID) return null;
  const players = (rawRecord as { info?: { players?: unknown } } | null)?.info
    ?.players;
  if (!Array.isArray(players)) return null;
  for (const p of players) {
    const { publicID, clientID } = (p ?? {}) as {
      publicID?: unknown;
      clientID?: unknown;
    };
    if (
      publicID === publicId &&
      typeof clientID === "string" &&
      GAME_ID_REGEX.test(clientID)
    ) {
      return clientID;
    }
  }
  return null;
}

/** The player the viewer follows: the one named, else the first human. */
export function pickFocus<T extends { clientID(): string | null }>(
  players: readonly T[],
  follow: string | null,
  isHuman: (p: T) => boolean,
): T | null {
  if (follow !== null) {
    const named = players.find((p) => p.clientID() === follow);
    if (named !== undefined) return named;
  }
  return players.find((p) => p.clientID() !== null && isHuman(p)) ?? null;
}
