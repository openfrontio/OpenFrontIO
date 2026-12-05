// GrosFront: where the oil is. A pure function of the map and a seed, so the
// engine and the client (which draws them) get the same list. The seed is
// derived from the game id, so every game has different deposits.
import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { PseudoRandom } from "../PseudoRandom";

/** About one deposit per this many land tiles. */
const LAND_TILES_PER_DEPOSIT = 4000;
const MIN_DEPOSITS = 4;
const MAX_DEPOSITS = 40;
/** Minimum distance (tiles) between two deposits. */
const MIN_SPACING = 40;
/** Keep deposits off the very edge of the map. */
const EDGE_MARGIN = 5;
const ATTEMPTS_PER_DEPOSIT = 400;

/** A derrick may be built this close (tiles) to a deposit, on it. */
export const OIL_BUILD_REACH = 3;

export function generateOilDeposits(map: GameMap, seed: number): TileRef[] {
  const random = new PseudoRandom(seed ^ 0x0911);
  const count = Math.min(
    MAX_DEPOSITS,
    Math.max(
      MIN_DEPOSITS,
      Math.floor(map.numLandTiles() / LAND_TILES_PER_DEPOSIT),
    ),
  );
  const width = map.width();
  const height = map.height();
  const deposits: TileRef[] = [];
  let attempts = count * ATTEMPTS_PER_DEPOSIT;
  while (deposits.length < count && attempts-- > 0) {
    const x = random.nextInt(
      EDGE_MARGIN,
      Math.max(EDGE_MARGIN + 1, width - EDGE_MARGIN),
    );
    const y = random.nextInt(
      EDGE_MARGIN,
      Math.max(EDGE_MARGIN + 1, height - EDGE_MARGIN),
    );
    if (!map.isValidCoord(x, y)) continue;
    const tile = map.ref(x, y);
    if (!map.isLand(tile) || map.isImpassable(tile) || map.isShoreline(tile)) {
      continue;
    }
    const tooClose = deposits.some((d) => {
      const dx = map.x(d) - x;
      const dy = map.y(d) - y;
      return dx * dx + dy * dy < MIN_SPACING * MIN_SPACING;
    });
    if (!tooClose) deposits.push(tile);
  }
  return deposits;
}
