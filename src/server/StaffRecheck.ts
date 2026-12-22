import type { Client } from "./Client";
import { getUserMe } from "./jwt";
import { staffRoleForJoin } from "./Privilege";

export type StaffLookup = (token: string) => ReturnType<typeof getUserMe>;

// What the recheck needs from the game (GameServer).
export interface StaffRecheckTarget {
  clientRecord(persistentID: string): Client | undefined;
  hideStaffFor(record: Client): boolean;
}

// A staff player's pre-start reconnect. It reattaches at once, as every other
// reconnect does: holding the socket hand-over for the account lookup would
// let the old socket's close land first, and before the start that frees the
// seat (and, for the host of an unlisted private lobby, ends the lobby).
//
// The lookup then runs in the background, and only ever takes away: if the
// account no longer shows the tag, or the lookup fails, the tag and the staff
// trackers come off that lobby entry (GameServer.hideStaffFor). It never
// closes the socket or kicks, whatever it returns, and never rejects.
export function reattachThenRecheckStaff(opts: {
  rejoin: () => boolean;
  game: StaffRecheckTarget | null;
  persistentID: string;
  needsStaffRecheck: boolean;
  // The account token, or null for a reconnect without one.
  token: string | null;
  lookup?: StaffLookup;
  onError?: (error: unknown) => void;
}): { reattached: boolean; recheck: Promise<boolean> | null } {
  const reattached = opts.rejoin();
  if (!reattached || !opts.needsStaffRecheck || opts.game === null) {
    return { reattached, recheck: null };
  }
  const record = opts.game.clientRecord(opts.persistentID);
  if (record === undefined) return { reattached, recheck: null };
  return {
    reattached,
    recheck: recheckStaff(
      opts.game,
      record,
      opts.token,
      opts.lookup ?? getUserMe,
      opts.onError,
    ),
  };
}

// Resolves true when it took the tag and staff trackers away.
async function recheckStaff(
  game: StaffRecheckTarget,
  record: Client,
  token: string | null,
  lookup: StaffLookup,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  try {
    if (token !== null) {
      const result = await lookup(token);
      if (
        result.type === "success" &&
        staffRoleForJoin(result.response.player) !== null
      ) {
        return false;
      }
    }
  } catch (error) {
    onError?.(error);
  }
  try {
    return game.hideStaffFor(record);
  } catch (error) {
    onError?.(error);
    return false;
  }
}
