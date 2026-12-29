import "./components/CheckoutQuestionDialog";
import type { CheckoutQuestionDialog } from "./components/CheckoutQuestionDialog";
import { showInGameAlert } from "./InGameModal";
import {
  type CancelledSteamOrder,
  type PurchaseOutcome,
  purchaseOutcomeMessage,
} from "./Payments";
import {
  trackCheckoutAnswer,
  trackCheckoutQuestion,
} from "./tracking/CheckoutTracking";
import { showToast, translateText } from "./Utils";

export const CHECKOUT_QUESTION_KEY = "checkoutQuestionAskedAt";
const ASK_AGAIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// Also kept here, for when storage is blocked.
let askedAt: number | null = null;

/** Whether a player asked at `last` can be asked again at `now`. */
function dueAgain(last: number | null, now: number): boolean {
  // A time in the future is a clock that was wrong then.
  return last === null || now < last || now - last >= ASK_AGAIN_AFTER_MS;
}

function questionDue(now: number): boolean {
  if (!dueAgain(askedAt, now)) return false;
  try {
    const stored = Number(localStorage.getItem(CHECKOUT_QUESTION_KEY));
    return dueAgain(stored > 0 ? stored : null, now);
  } catch {
    return true;
  }
}

function recordAsked(now: number): void {
  askedAt = now;
  try {
    localStorage.setItem(CHECKOUT_QUESTION_KEY, String(now));
  } catch {
    // Blocked storage: `askedAt` still stops a repeat on this page.
  }
}

async function askWhatStoppedThem(order: CancelledSteamOrder): Promise<void> {
  recordAsked(Date.now());
  const dialog = document.createElement(
    "checkout-question-dialog",
  ) as CheckoutQuestionDialog;
  const answered = new Promise<Parameters<typeof dialog.onDone>[0]>(
    (resolve) => (dialog.onDone = resolve),
  );
  document.body.appendChild(dialog);
  trackCheckoutQuestion(order);
  const answer = await answered;
  trackCheckoutAnswer(order, answer);
  if (answer !== "skipped") {
    showToast(translateText("store.checkout_question.thanks"), "green");
  }
}

/**
 * Tells the player how a purchase went, and resolves once they close it. A
 * cancelled Steam purchase sometimes asks what stopped them: Steam only
 * reports that it wasn't approved, never why. At most once a week, answered
 * or not.
 */
export async function showPurchaseOutcome(
  outcome: PurchaseOutcome,
  successMessageKey: string,
): Promise<void> {
  if (
    outcome.outcome === "cancelled" &&
    outcome.steamOrder !== undefined &&
    questionDue(Date.now())
  ) {
    return askWhatStoppedThem(outcome.steamOrder);
  }
  const message = purchaseOutcomeMessage(outcome, successMessageKey);
  if (message !== null) await showInGameAlert(message);
}

/** For tests: forget that this page asked. */
export function resetCheckoutQuestion(): void {
  askedAt = null;
}
