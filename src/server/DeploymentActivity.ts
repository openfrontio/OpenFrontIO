// When this worker's deployment was last the live one (taking new games), as
// of a game's lobby opening, for the game record's `lastActiveAt`
// (finalizeGameRecord). The API counts a game toward stats only if its lobby
// was created while the deployment was live, or soon after it stopped being:
// a game on the idle blue/green colour, opened once players have moved to the
// other one, counts for nothing, even if that colour is live again by the
// time the game ends.
//
// Fed by the master's deployment-active flag (WorkerLobbyService). Active is
// also the state before the master's first broadcast.

// The periods this worker's deployment was idle, oldest first; the last one
// is open (end null) while it still is. A period is kept until every game
// that could have opened in it is over: games end 3 hours after their lobby
// is created (GameServer.maxGameDuration), so twice that, leaving room for
// the archive's retries.
const IDLE_PERIOD_RETENTION_MS = 6 * 60 * 60 * 1000;
const idlePeriods: { start: number; end: number | null }[] = [];

export function noteDeploymentActive(active: boolean, now = Date.now()): void {
  const current = idlePeriods[idlePeriods.length - 1] as
    | { start: number; end: number | null }
    | undefined;
  const idle = current !== undefined && current.end === null;
  if (active && idle) {
    current.end = now;
  } else if (!active && !idle) {
    while (
      idlePeriods.length > 0 &&
      now - idlePeriods[0].end! > IDLE_PERIOD_RETENTION_MS
    ) {
      idlePeriods.shift();
    }
    idlePeriods.push({ start: now, end: null });
  }
}

/**
 * For a lobby opened at `openedAt`: when the idle period it opened in began,
 * or `now` if the deployment was live then.
 */
export function deploymentLastActiveAt(
  openedAt: number,
  now = Date.now(),
): number {
  for (const { start, end } of idlePeriods) {
    if (start <= openedAt && (end === null || openedAt < end)) return start;
  }
  return now;
}

/** Whether the deployment was idle at any point in [from, to]. */
export function deploymentIdleDuring(from: number, to: number): boolean {
  return idlePeriods.some(
    ({ start, end }) => start <= to && (end === null || end > from),
  );
}

/** Forget every idle period. For tests. */
export function resetDeploymentActivity(): void {
  idlePeriods.length = 0;
}
