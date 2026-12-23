/**
 * Decides which replay a "watch replay" click opens.
 *
 * The viewer, which can seek and plays the game while it's being processed
 * (LocalProcessing), is enabled by default (the "new replay viewer" setting);
 * players who turn it off get the classic client-side replay. A game from another build goes to
 * that build's versioned shell (#4934). The old client-side replay is the
 * fallback the viewer offers when it can't show a game.
 */

import type { GameRecord } from "@openfront/shared/WireSchemas";
import { ClientEnv } from "../ClientEnv";
import { UserSettings } from "../UserSettings";
import { currentPagePath } from "../Utils";
import { findVersionedShell, isReplayShellHost } from "../VersionedReplay";
import { setMoment, type ReplayMoment } from "./ReplayMoment";
import { handOverRecord } from "./ReplayRecord";

/**
 * The versioned shell URL for a game from another build, once a probe has
 * found it served. Null when there's no such shell, or when this page
 * already is one, since redirecting again would loop.
 */
export function versionedViewerUrl(gameID: string): Promise<string | null> {
  return findVersionedShell(
    ClientEnv.jwtAudience(),
    gameID,
    window.location.hostname,
  );
}

/**
 * Marks a game page the viewer sent back to the client-side replay.
 * Without it the "watch the old replay" button would open the game page,
 * and JoinLobbyModal would send it straight back to the viewer. It's in the
 * URL rather than in storage, which a tab may not have, so the fallback
 * can't loop. Opening the game from anywhere else tries the viewer again.
 * The value is the game's ID, so another game opened from this page (typed
 * into the join modal) still gets the viewer.
 */
const CLASSIC_PARAM = "classic-replay";

function sentBackToClassic(gameID: string): boolean {
  return (
    new URLSearchParams(window.location.search).get(CLASSIC_PARAM) === gameID
  );
}

/** Where the "watch the old replay" button goes (the game's page). */
export function classicReplayHref(gameID: string): string {
  // The /game/<id> shape only exists on the game-server origin. On a replay
  // shell the game's page is replay.<domain>/<gameId>.
  const page = isReplayShellHost(window.location.hostname)
    ? `/${encodeURIComponent(gameID)}`
    : currentPagePath(ClientEnv.gamePath(gameID));
  return `${page}?${CLASSIC_PARAM}=${encodeURIComponent(gameID)}`;
}

/**
 * The page URL that opens the viewer for a game, following the player with
 * client id `follow` when one is given (ReplayFollow.ts) and opening at
 * `moment` when one is given (ReplayMoment.ts). It keeps the page's query (e.g.
 * `?player=`), so opening the viewer only changes the hash: a new query would reload the page and lose the record handed over to it.
 */
export function replayViewerHref(
  gameID: string,
  follow: string | null = null,
  moment: ReplayMoment | null = null,
): string {
  const params = new URLSearchParams({ "replay-viewer": gameID });
  if (follow !== null) params.set("follow", follow);
  if (moment !== null) setMoment(params, moment);
  return `${window.location.pathname}${window.location.search}#${params}`;
}

/**
 * Opens the viewer for a game this build can replay (the caller already
 * checked the build). Returns false if the player turned the viewer off,
 * or the viewer sent this game back, and the caller should use the
 * client-side replay.
 */
export function openReplayViewer(
  gameID: string,
  record: GameRecord,
  follow: string | null = null,
  moment: ReplayMoment | null = null,
): boolean {
  if (!new UserSettings().replayViewer()) return false;
  if (sentBackToClassic(gameID)) return false;
  handOverRecord(gameID, record);
  const href = replayViewerHref(gameID, follow, moment);
  // Main opens the viewer on hashchange. Setting the same hash again
  // doesn't fire the event, so fire it ourselves.
  if (window.location.hash === new URL(href, window.location.href).hash) {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.assign(href);
  }
  return true;
}
