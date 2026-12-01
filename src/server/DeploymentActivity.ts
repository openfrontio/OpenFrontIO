// When this worker's deployment was last the live one (taking new games), for
// the game record's `lastActiveAt` (finalizeGameRecord). The API counts a game
// toward stats only if its lobby was created while the deployment was live, or
// soon after it stopped being: a game on the idle blue/green colour, opened
// once players have moved to the other one, counts for nothing.
//
// Fed by the master's deployment-active flag (WorkerLobbyService). Null while
// active, which is also the state before the master's first broadcast.
let inactiveSince: number | null = null;

export function noteDeploymentActive(active: boolean, now = Date.now()): void {
  if (active) inactiveSince = null;
  else inactiveSince ??= now;
}

/** `now` while the deployment is live, else when it stopped being. */
export function deploymentLastActiveAt(now = Date.now()): number {
  return inactiveSince ?? now;
}
