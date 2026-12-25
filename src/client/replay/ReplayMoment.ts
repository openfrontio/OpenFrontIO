/**
 * Where in a game a replay opens. A game link may name a moment
 * (`/game/<id>?player=<publicId>&turn=<turn>&tile=<tile>`), so a moderator
 * opening a replay from a case lands on what the case is about. The viewer's
 * hash carries it the same way (`#replay-viewer=<id>&turn=…&tile=…`), so a
 * reload opens there again.
 */

export interface ReplayMoment {
  /** The turn it happened on. A replay has one frame a turn, from turn 0. */
  turn: number;
  /** The map tile it happened on, or null: then it's where the player is. */
  tile: number | null;
}

/** Frames shown before the moment (3 s), so it's seen happening. */
export const MOMENT_LEAD_IN = 30;

/** A turn or a tile, as a link may carry it. */
const WHOLE_NUMBER = /^\d{1,9}$/;

/** The moment a query or hash names (keys in any case), or null. */
export function parseMoment(params: URLSearchParams): ReplayMoment | null {
  let turn: number | null = null;
  let tile: number | null = null;
  for (const [key, value] of params) {
    if (!WHOLE_NUMBER.test(value)) continue;
    if (key.toLowerCase() === "turn") turn ??= Number(value);
    else if (key.toLowerCase() === "tile") tile ??= Number(value);
  }
  // A place without a time says nothing about when to look.
  return turn === null ? null : { turn, tile };
}

/** The moment a game link names, or null. */
export function momentParam(search: string): ReplayMoment | null {
  return parseMoment(new URLSearchParams(search));
}

/** Writes the moment where parseMoment() reads it. */
export function setMoment(params: URLSearchParams, moment: ReplayMoment): void {
  params.set("turn", String(moment.turn));
  if (moment.tile !== null) params.set("tile", String(moment.tile));
}

/** The middle of a tile in world coordinates, or null when it's off the map. */
export function tileCentre(
  tile: number,
  mapWidth: number,
  mapHeight: number,
): { x: number; y: number } | null {
  if (tile >= mapWidth * mapHeight) return null;
  return {
    x: (tile % mapWidth) + 0.5,
    y: Math.floor(tile / mapWidth) + 0.5,
  };
}
