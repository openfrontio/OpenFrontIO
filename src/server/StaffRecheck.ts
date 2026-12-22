import type { Client } from "./Client";
import { getUserMe } from "./jwt";
import { staffRoleForJoin } from "./Privilege";

export type StaffLookup = (token: string) => ReturnType<typeof getUserMe>;

// A pre-start reconnect of a player whose stored client shows them as staff
// (the tag, or a staff-only card tracker) looks the account up again, so a
// "Show staff tag" turned off since the first join takes effect. Applies
// until the start message is built, which includes prestart.
export function needsPreStartStaffRecheck(opts: {
  startMessageBuilt: boolean;
  storedWearsStaff: boolean;
}): boolean {
  return !opts.startMessageBuilt && opts.storedWearsStaff;
}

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
  // Told of a failed lookup (an error answer or a throw), for a log line.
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
  // A throwing logger must not turn into an unhandled rejection either.
  const report = (error: unknown) => {
    try {
      onError?.(error);
    } catch {
      // Nothing left to tell.
    }
  };
  try {
    if (token !== null) {
      const result = await lookup(token);
      if (result.type === "success") {
        if (staffRoleForJoin(result.response.player) !== null) return false;
      } else {
        report(result.message);
      }
    }
  } catch (error) {
    report(error);
  }
  try {
    return game.hideStaffFor(record);
  } catch (error) {
    report(error);
    return false;
  }
}
