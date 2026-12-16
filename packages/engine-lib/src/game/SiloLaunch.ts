// Which missile silo launches a nuke, and when it leaves. The engine launches
// with these rules, the nation planner replays them to predict its salvos and
// the client draws the aiming preview from them, so all three agree.

import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { Tick } from "@openfront/engine-api/game/GameTypes";

/**
 * The tick a nuke reserved on a silo at `launchTick` leaves, when the silo's
 * previously reserved nuke leaves at `prevDeparture`. Launches from one silo
 * leave at least a tick apart.
 *
 * Each upgrade level is booked the same way, as a launch at the tick of the
 * upgrade, so a silo can't fire the moment it is upgraded.
 */
export function nextSiloDeparture(prevDeparture: Tick, launchTick: Tick): Tick {
  return Math.max(launchTick + 1, prevDeparture + 1);
}

/**
 * The departure schedule rebuilt from a cooldown queue, as if each entry were
 * a launch. Only right while no entry has reloaded: a reloaded entry drops
 * out of the queue, and the launches still waiting behind it would be
 * forgotten. The engine keeps the schedule on the silo instead
 * (`Unit.lastDeparture`). This rebuild reads it from snapshots written before
 * that, and gives the client's aiming preview, which isn't sent the stored
 * value, a close estimate.
 */
export function siloLastDeparture(missileTimerQueue: readonly Tick[]): Tick {
  let departure = 0;
  for (const launchTick of missileTimerQueue) {
    departure = nextSiloDeparture(departure, launchTick);
  }
  return departure;
}

export interface LaunchCandidate {
  tile: TileRef;
  /** Departure tick of the last nuke reserved on this silo (0 if none). */
  lastDeparture: Tick;
}

/**
 * The silo whose nuke would land on `target` soonest: the ticks it must wait
 * behind the silo's earlier launches, plus its flight. Flight time is
 * estimated from Manhattan distance, so when no silo has launches waiting this
 * is the nearest silo. Ties go to the silo on the lower tile ref, not the
 * earlier candidate: the engine and the client list a player's silos in
 * different orders (a captured silo moves to the end of its new owner's list
 * only in the engine), and they must pick the same one.
 *
 * Scores are compared in tiles (a tick of waiting costs `nukeSpeed` tiles) to
 * stay in integers.
 */
export function pickLaunchSilo<T extends LaunchCandidate>(
  map: Pick<GameMap, "manhattanDist">,
  candidates: readonly T[],
  target: TileRef,
  now: Tick,
  nukeSpeed: number,
): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const wait = Math.max(0, candidate.lastDeparture - now);
    const score = wait * nukeSpeed + map.manhattanDist(candidate.tile, target);
    if (
      score < bestScore ||
      (score === bestScore && best !== null && candidate.tile < best.tile)
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The silo each nuke of an order launches from, in order, until every free
 * tube is used: each pick takes a tube and queues the silo's next launch
 * behind it. All nukes are reserved at `now`, as NukeExecutions added
 * together are.
 */
export function planLaunches<T extends LaunchCandidate & { tubes: number }>(
  map: Pick<GameMap, "manhattanDist">,
  silos: readonly T[],
  target: TileRef,
  now: Tick,
  nukeSpeed: number,
): T[] {
  const remaining = silos
    .filter((silo) => silo.tubes > 0)
    .map((silo) => ({
      silo,
      tile: silo.tile,
      lastDeparture: silo.lastDeparture,
      tubes: silo.tubes,
    }));
  const launches: T[] = [];
  for (;;) {
    const picked = pickLaunchSilo(map, remaining, target, now, nukeSpeed);
    if (picked === null) return launches;
    launches.push(picked.silo);
    picked.lastDeparture = nextSiloDeparture(picked.lastDeparture, now);
    if (--picked.tubes === 0) {
      remaining.splice(remaining.indexOf(picked), 1);
    }
  }
}
