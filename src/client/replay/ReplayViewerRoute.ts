/**
 * The replay viewer's URL hash, `#replay-viewer=<gameID>`, optionally with
 * the player to follow, `&follow=<clientID>` (ReplayFollow.ts). Kept out of
 * ReplayViewer so Main can check it without loading the viewer.
 */

import { GAME_ID_REGEX } from "@openfront/engine-api/Schemas";

const HASH = "#replay-viewer";

/** The game ID, or null when the hash is not ours. */
export function parseReplayViewerHash(hash: string): string | null {
  if (!hash.startsWith(`${HASH}=`)) return null;
  const id = hash.slice(HASH.length + 1).split("&")[0]!;
  return GAME_ID_REGEX.test(id) ? id : null;
}

/** The client id the hash says to follow, or null. */
export function parseReplayViewerFollow(hash: string): string | null {
  if (parseReplayViewerHash(hash) === null) return null;
  const follow = new URLSearchParams(hash.slice(1)).get("follow");
  return follow !== null && GAME_ID_REGEX.test(follow) ? follow : null;
}
