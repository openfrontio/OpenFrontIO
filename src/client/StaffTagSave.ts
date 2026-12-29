import { setStaffTagVisibility } from "./Api";
import { currentPublicId } from "./Auth";
import { broadcastFreshUserMe } from "./Cosmetics";
import { showInGameAlert } from "./InGameModal";
import {
  announceStaffTagSaved,
  markStaffTagShowUnknown,
  STAFF_TAG_SAVES_CHANGED_EVENT,
  staffTagConfirmations,
  staffTagFailureEpoch,
  staffTagShowUnknown,
} from "./StaffTagEvents";
import { translateText } from "./Utils";

// Saves "Show staff tag" for Settings' switch and the home name bar's tag
// menu. One save runs at a time, in the order asked; a save still waiting when
// a newer one is asked is dropped, so the last choice is the one stored.

export type StaffTagSaveResult =
  // Stored. `show` is the API's answer.
  | { kind: "saved"; show: boolean }
  // Not stored, for this account. `rollBack` is true when the caller should
  // put its control back as it was: no save was confirmed since the caller
  // took its baseline (one that was has set the control already). A newer
  // save still waiting doesn't stop it: it reaches the control only when it
  // is confirmed, and may fail too.
  | { kind: "failed"; rollBack: boolean }
  // Signed out, or another account now: its own profile broadcast sets the
  // control.
  | { kind: "elsewhere" }
  // A newer save was asked before this one went out.
  | { kind: "dropped" };

let asked = 0;
// Saves not yet settled, per account and choice, from any caller. Each
// counts until its outcome is known: a failed one may still have been
// stored, so it counts until the profile re-read after it answers. The name
// bar keeps showing the tag while any show counts.
const showsOut = new Map<string, number>();
const hidesOut = new Map<string, number>();
export { STAFF_TAG_SAVES_CHANGED_EVENT };

/**
 * Could the server be showing the staff tag for `account` because of a show
 * whose outcome isn't known: one still out or waiting, or one that failed
 * without a definite answer and that no later read or save has settled?
 */
export function staffTagMaybeShown(account: string): boolean {
  return staffTagShowsOut(account) > 0 || staffTagShowUnknown(account);
}

/** Shows asked for `account` whose outcome isn't known yet. */
export function staffTagShowsOut(account: string): number {
  return showsOut.get(account) ?? 0;
}

/** Hides asked for `account` whose outcome isn't known yet. */
export function staffTagHidesOut(account: string): number {
  return hidesOut.get(account) ?? 0;
}

function count(account: string, show: boolean, by: 1 | -1): void {
  const map = show ? showsOut : hidesOut;
  const n = (map.get(account) ?? 0) + by;
  if (n > 0) map.set(account, n);
  else map.delete(account);
  if (typeof document !== "undefined") {
    document.dispatchEvent(new Event(STAFF_TAG_SAVES_CHANGED_EVENT));
  }
}

// The longest a failed hide keeps counting while its re-read is out (the
// read has its own timeout; this only makes sure the count is released).
const REREAD_WAIT_MS = 15_000;
// The save out now, if any; the next one waits for it.
let current: Promise<unknown> | null = null;

/**
 * Saves `show` for `account`. `stillWanted` is asked as the request leaves
 * (see setStaffTagVisibility); return false once the caller has moved to
 * another account. On a failure the alert is shown here.
 */
export function saveStaffTag(
  account: string,
  show: boolean,
  stillWanted: () => boolean = () => true,
  // staffTagConfirmations() when the caller took the value it would roll
  // back to.
  confirmedBefore: number = staffTagConfirmations(),
): Promise<StaffTagSaveResult> {
  const mine = ++asked;
  const start = (): Promise<Outcome> =>
    mine === asked
      ? runSave(account, show, stillWanted, confirmedBefore)
      : Promise.resolve({
          result: { kind: "dropped" },
          reread: null,
          failedAt: 0,
        });
  // With nothing out it leaves at once, so the request is sent before this
  // returns.
  count(account, show, 1);
  const outcome: Promise<Outcome> =
    current === null ? start() : current.then(start, start);
  const run = outcome.then((o) => o.result);
  // Released once the outcome is known: for a failed save, once its re-read
  // has answered (or after REREAD_WAIT_MS). This doesn't hold up the queue.
  void outcome
    .then(async (o) => {
      // A failed show is marked unknown instead (runSave). A failed hide
      // counts until its re-read answers, so a show asked meanwhile is sent.
      if (show || o.reread === null) return;
      await Promise.race([
        o.reread,
        new Promise((r) => setTimeout(r, REREAD_WAIT_MS)),
      ]);
    })
    .catch(() => undefined)
    .then(() => count(account, show, -1));
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  current = settled;
  void settled.then(() => {
    if (current === settled) current = null;
  });
  return run;
}

/**
 * Settles once no save is out or waiting, or null if none is. Never
 * rejects.
 */
export function staffTagSavesSettled(): Promise<void> | null {
  return current === null ? null : current.then(() => undefined);
}

type Outcome = {
  result: StaffTagSaveResult;
  // The profile re-read a failed save started, or null.
  reread: Promise<unknown> | null;
  // staffTagFailureEpoch() when it failed (0 if it didn't).
  failedAt: number;
};

async function runSave(
  account: string,
  show: boolean,
  stillWanted: () => boolean,
  confirmedBefore: number,
): Promise<Outcome> {
  const result = await setStaffTagVisibility(
    show,
    () => stillWanted() && currentPublicId() === account,
  );
  if (result.ok) {
    // Every screen that shows the choice applies it now, whether or not the
    // profile re-read below works; that read refreshes the rest.
    if (currentPublicId() === account) {
      announceStaffTagSaved({
        publicId: account,
        showStaffTag: result.showStaffTag,
      });
    }
    void broadcastFreshUserMe().catch(() => false);
    return {
      result: { kind: "saved", show: result.showStaffTag },
      reread: null,
      failedAt: 0,
    };
  }
  const signedInAs = currentPublicId();
  if (
    result.code === "logged_out" ||
    !stillWanted() ||
    (signedInAs !== null && signedInAs !== account)
  ) {
    return { result: { kind: "elsewhere" }, reread: null, failedAt: 0 };
  }
  const failedAt = staffTagFailureEpoch();
  const refused = result.code === "failed" && result.refused === true;
  // Not refused: it may have been stored. A show stays possibly shown until
  // a profile read started from now, or a confirmed save, says what is
  // stored (StaffTagEvents); marked before the re-read below starts, so that
  // read counts.
  if (show && !refused) markStaffTagShowUnknown(account, failedAt);
  void showInGameAlert(translateText("user_setting.show_staff_tag_failed"));
  // The answer may be lost after the API stored the choice: re-read the
  // profile, whose broadcast sets the controls to what is stored.
  const read = broadcastFreshUserMe().catch(() => false as const);
  const reread = refused ? null : read;
  return {
    result: {
      kind: "failed",
      rollBack: staffTagConfirmations() === confirmedBefore,
    },
    reread,
    failedAt,
  };
}
