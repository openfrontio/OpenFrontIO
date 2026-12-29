import { GameID } from "@openfront/engine-api/Schemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { Logger } from "winston";
import WebSocket from "ws";
import { GameManager } from "./GameManager";
import {
  needsPreStartStaffRecheck,
  reattachThenRecheckStaff,
  type StaffLookup,
} from "./StaffRecheck";

// Hands a "rejoin" message's socket to the client's game, or closes it with
// GameNotFound. A miss is routine — most are a tab rejoining after its game
// ended, which the client already handles — so it logs at info like the join
// path's not-found, and names which of the two cases it was.
//
// With staffRecheck, a staff player's pre-start rejoin runs the same
// background staff recheck as a reconnecting join (reattachThenRecheckStaff),
// so a "Show staff tag" turned off before a network blip takes effect.
// Returns that recheck, or null when none was started.
export function rejoinOrClose(
  gm: GameManager,
  log: Logger,
  workerId: number,
  ws: WebSocket,
  persistentID: string,
  gameID: GameID,
  lastTurn: number,
  staffRecheck?: { token: string | null; lookup?: StaffLookup },
): Promise<boolean> | null {
  // Read before the rejoin, as the join path does.
  const game = gm.game(gameID);
  const needsStaffRecheck =
    staffRecheck !== undefined &&
    game !== null &&
    needsPreStartStaffRecheck({
      startMessageBuilt: game.startMessageBuilt(),
      storedWearsStaff: game.storedWearsStaff(persistentID),
    });
  const { reattached, recheck } = reattachThenRecheckStaff({
    rejoin: () => gm.rejoinClient(ws, persistentID, gameID, lastTurn),
    game,
    persistentID,
    needsStaffRecheck,
    token: staffRecheck?.token ?? null,
    lookup: staffRecheck?.lookup,
    onError: (error) =>
      log.warn("Staff recheck after rejoin failed", {
        gameID,
        error: String(error),
      }),
  });
  if (reattached) return recheck;
  // An ended game stays in GameManager until its next tick prunes it; to
  // the rejoining client it is already gone.
  if (game === null || game.hasEnded()) {
    log.info(`game ${gameID} not found on worker ${workerId}`, { gameID });
  } else {
    log.info(`rejoining client not in game ${gameID}`, { gameID });
  }
  ws.close(CloseCode.GameNotFound, CloseReason.GameNotFound);
  return null;
}
