import type { StorePlacement } from "@openfront/shared/ApiSchemas";
import { analytics, type BuyClickResult, type EventTracker } from "./Analytics";
import { CUSTOM_AMOUNT_ITEM_KEY } from "./StoreTracking";

// Checkout analytics (OPE-928): a checkout_start when a purchase is sent, and
// a checkout_end when its outcome is known on this page. They only tie a
// purchase to the session it came from; revenue is read from the purchases
// themselves. Never carries a provider's own id (Stripe session, Steam order).
//
// A checkout that leaves the page (a Stripe redirect, Steam's approval page in
// the browser) has no checkout_end here: the landing back on the site sends
// it, in that page's session. A checkout_end with no outcome is one that is
// still settling.

export type CheckoutOutcome = "paid" | "cancelled" | "failed";

/** "What stopped you?", asked after a cancelled Steam purchase, in order. */
export const CHECKOUT_ANSWERS = [
  "checking_price",
  "wallet_funds",
  "payment_failed",
  "no_window",
  "changed_mind",
] as const;
export type CheckoutAnswer = (typeof CHECKOUT_ANSWERS)[number];

/**
 * Where and when a real-money checkout ended, for its checkout_end. Only
 * startPurchase gives it: not Google Play, the inline card form, or a landing
 * back from the rail's page.
 */
export interface CheckoutEndDetail {
  provider?: "stripe" | "steam";
  // Where it stopped: checkout's refusal code, or a step of Steam's. Lower
  // case, digits and underscores only, at most 32.
  reason?: string;
  // From the press to the end.
  seconds?: number;
  // Which try at this item it was since the page loaded, from 1.
  attempt?: number;
  // Our own purchase id, never the provider's.
  order_id?: string;
}

export interface CheckoutStart {
  // A catalog item key (`pack:<name>`, `subscription:<tier>`, `pattern:<name>`).
  item: string;
  placement?: StorePlacement;
  // Plutonium or Caps for a currency purchase, US cents for cash when known.
  price?: number;
  currency: "plutonium" | "caps" | "cash";
  provider?: "stripe" | "steam" | "google";
  // false: the caller sends the cash buy_click itself (inline Stripe, which
  // holds it back when it hands the press over to the redirect flow).
  buyClick?: false;
}

// Tracks the checkout's end, once. No outcome: not settled yet.
export type CheckoutEnd = (
  outcome?: CheckoutOutcome,
  detail?: CheckoutEndDetail,
) => void;

type Events = Pick<EventTracker, "track">;

export function trackCheckout(
  start: CheckoutStart,
  events: Events = analytics(),
): CheckoutEnd {
  // A cash buy is sent to its rail on the press itself, so its buy_click
  // (always "sent") goes out here, just before its checkout_start.
  if (start.currency === "cash" && start.buyClick !== false) {
    trackBuyClick({ ...start, result: "sent" }, events);
  }
  // Analytics must never break a purchase.
  try {
    events.track({
      event: "checkout_start",
      item: start.item,
      currency: start.currency,
      ...(start.placement !== undefined ? { placement: start.placement } : {}),
      ...(start.price !== undefined &&
      Number.isSafeInteger(start.price) &&
      start.price >= 0
        ? { price: start.price }
        : {}),
      ...(start.provider !== undefined ? { provider: start.provider } : {}),
    });
  } catch {
    return () => {};
  }
  let ended = false;
  return (outcome, detail) => {
    if (ended) return;
    ended = true;
    trackCheckoutEnd(outcome, events, detail);
  };
}

export interface BuyClick {
  // A catalog item key, as in CheckoutStart.
  item: string;
  placement?: StorePlacement;
  currency: "plutonium" | "caps" | "cash";
  // The price the player was shown, when known.
  price?: number;
  result: BuyClickResult;
  // How much currency the player was short, for "insufficient".
  shortfall?: number;
}

/**
 * A buy button press (OPE-1077), once per press: "sent" when the purchase goes
 * out (a currency purchase's own checkout_start follows), else why it stopped.
 */
export function trackBuyClick(
  click: BuyClick,
  events: Events = analytics(),
): void {
  try {
    events.track({
      event: "buy_click",
      item: click.item,
      currency: click.currency,
      result: click.result,
      ...(click.placement !== undefined ? { placement: click.placement } : {}),
      ...(isCount(click.price) ? { price: click.price } : {}),
      ...(isCount(click.shortfall) ? { shortfall: click.shortfall } : {}),
    });
  } catch {
    // Analytics must never break a purchase.
  }
}

function isCount(n: number | undefined): n is number {
  return n !== undefined && Number.isSafeInteger(n) && n >= 0;
}

/** A checkout_end with no start on this page: a landing back on the site. */
export function trackCheckoutEnd(
  outcome: CheckoutOutcome | undefined,
  events: Events = analytics(),
  detail: CheckoutEndDetail = {},
): void {
  try {
    events.track({
      event: "checkout_end",
      ...(outcome !== undefined ? { outcome } : {}),
      ...detail,
    });
  } catch {
    // Analytics must never break a purchase.
  }
}

/** The cancelled order the question is about. */
export interface QuestionedOrder {
  item: string;
  orderId: string;
}

/** The question was shown. */
export function trackCheckoutQuestion(
  order: QuestionedOrder,
  events: Events = analytics(),
): void {
  try {
    events.track({
      event: "checkout_question_view",
      item: order.item,
      provider: "steam",
      order_id: order.orderId,
    });
  } catch {
    // Analytics must never break a purchase.
  }
}

/** It was answered, or closed without an answer. */
export function trackCheckoutAnswer(
  order: QuestionedOrder,
  answer: CheckoutAnswer | "skipped",
  events: Events = analytics(),
): void {
  try {
    events.track({
      event: "checkout_question_answer",
      item: order.item,
      provider: "steam",
      order_id: order.orderId,
      answer,
    });
  } catch {
    // Analytics must never break a purchase.
  }
}

export function currencyOf(method: "hard" | "soft"): "plutonium" | "caps" {
  return method === "hard" ? "plutonium" : "caps";
}

/** The catalog item a real-money checkout request buys. */
export function checkoutItem(
  request:
    | { kind: "currency_pack"; packName: string }
    | { kind: "custom_currency" }
    | { kind: "subscription_tier"; tierName: string },
): string {
  switch (request.kind) {
    case "currency_pack":
      return `pack:${request.packName}`;
    case "custom_currency":
      return CUSTOM_AMOUNT_ITEM_KEY;
    case "subscription_tier":
      return `subscription:${request.tierName}`;
  }
}

/**
 * Ends a real-money checkout from its PurchaseOutcome. A checkout that left
 * for the rail's page isn't ended: its landing back on the site ends it.
 */
export function endFromPurchaseOutcome(
  end: CheckoutEnd,
  outcome: { outcome: string },
  detail?: CheckoutEndDetail,
): void {
  switch (outcome.outcome) {
    case "completed":
      return end("paid", detail);
    case "cancelled":
      return end("cancelled", detail);
    case "error":
      return end("failed", detail);
    case "pending":
      return end(undefined, detail);
  }
}

/**
 * Ends a currency purchase from its result. "cancelled" (another account
 * signed in, nothing sent) is the player's; "unconfirmed" may still have gone
 * through, and "already_owned" is also what a retry of a purchase that went
 * through (its response lost) gets back, so neither has an outcome.
 */
export function endFromCurrencyResult(
  end: CheckoutEnd,
  result: { ok: true } | { ok: false; code: string },
): void {
  if (result.ok) return end("paid");
  if (result.code === "cancelled") return end("cancelled");
  if (result.code === "unconfirmed" || result.code === "already_owned") {
    return end();
  }
  end("failed");
}
