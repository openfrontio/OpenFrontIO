import {
  EXPERIMENTS_CHANGED,
  recordExposure,
  uiAssignment,
} from "./Experiments";
import { feedbackPrompt, type FeedbackSource } from "./FeedbackPollApi";
import { gamePortal } from "./GamePortal";
import { lastUserMeResponse } from "./UserMeBroadcast";

// The feedback poll's placement test: which one place asks this player. Small
// and safe for the homepage.

export const FEEDBACK_PLACEMENT_TEST = "feedback_placement";

/** Where this player is asked: the end screen unless the test says otherwise. */
export function promptPlace(): Exclude<FeedbackSource, "menu"> {
  if (gamePortal.isOnGamePortal()) return "end_screen";
  const variant = uiAssignment(FEEDBACK_PLACEMENT_TEST)?.variant;
  return variant === "home" || variant === "lobby" ? variant : "end_screen";
}

/**
 * Counts the player in the test from the moment there is something to ask them,
 * not when their place is shown: how many players each place reaches is part of
 * what the test measures. recordExposure sends it once per account.
 */
export function startFeedbackPlacement(): void {
  const join = () => {
    if (gamePortal.isOnGamePortal()) return;
    if (uiAssignment(FEEDBACK_PLACEMENT_TEST) === null) return;
    if (feedbackPrompt(lastUserMeResponse()?.response ?? null) === null) return;
    void recordExposure(FEEDBACK_PLACEMENT_TEST, "ui");
  };
  document.addEventListener("userMeResponse", join);
  document.addEventListener(EXPERIMENTS_CHANGED, join);
}
