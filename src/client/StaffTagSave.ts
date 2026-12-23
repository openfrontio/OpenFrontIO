import { setStaffTagVisibility } from "./Api";
import { currentPublicId } from "./Auth";
import { broadcastFreshUserMe } from "./Cosmetics";
import { showInGameAlert } from "./InGameModal";
import { announceStaffTagSaved, staffTagConfirmations } from "./StaffTagEvents";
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
// Shows not yet settled, per account, from any caller: each may still be
// stored. The name bar keeps showing the tag while any is.
const showsOut = new Map<string, number>();
export const STAFF_TAG_SAVES_CHANGED_EVENT = "staff-tag-saves-changed";

/** Shows asked for `account` that haven't settled yet. */
export function staffTagShowsOut(account: string): number {
  return showsOut.get(account) ?? 0;
}

function countShow(account: string, by: 1 | -1): void {
  const n = (showsOut.get(account) ?? 0) + by;
  if (n > 0) showsOut.set(account, n);
  else showsOut.delete(account);
  if (typeof document !== "undefined") {
    document.dispatchEvent(new Event(STAFF_TAG_SAVES_CHANGED_EVENT));
  }
}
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
  const start = () =>
    mine === asked
      ? runSave(account, show, stillWanted, confirmedBefore)
      : Promise.resolve({ kind: "dropped" } as const);
  // With nothing out it leaves at once, so the request is sent before this
  // returns.
  if (show) countShow(account, 1);
  const queued: Promise<StaffTagSaveResult> =
    current === null ? start() : current.then(start, start);
  const run = show ? queued.finally(() => countShow(account, -1)) : queued;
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

async function runSave(
  account: string,
  show: boolean,
  stillWanted: () => boolean,
  confirmedBefore: number,
): Promise<StaffTagSaveResult> {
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
    return { kind: "saved", show: result.showStaffTag };
  }
  const signedInAs = currentPublicId();
  if (
    result.code === "logged_out" ||
    !stillWanted() ||
    (signedInAs !== null && signedInAs !== account)
  ) {
    return { kind: "elsewhere" };
  }
  void showInGameAlert(translateText("user_setting.show_staff_tag_failed"));
  // The answer may be lost after the API stored the choice: re-read the
  // profile, whose broadcast sets the controls to what is stored.
  void broadcastFreshUserMe().catch(() => false);
  return {
    kind: "failed",
    rollBack: staffTagConfirmations() === confirmedBefore,
  };
}
