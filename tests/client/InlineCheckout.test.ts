import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/StripeInline", () => ({
  stripeInlineAvailable: vi.fn(() => true),
  InlineCheckoutSession: { create: vi.fn() },
}));

vi.mock("../../src/client/Api", () => ({
  // Linked email by default, so ordinary tests exercise the no-email-field
  // modal; guest-path tests override per-test.
  getUserMe: vi.fn(async () => ({ user: { email: "linked@example.com" } })),
  invalidateUserMe: vi.fn(),
}));

vi.mock("../../src/client/Cosmetics", () => ({
  broadcastFreshUserMe: vi.fn(async () => {}),
  invalidateCosmetics: vi.fn(),
  resumePendingPurchase: vi.fn(async () => false),
}));

vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
}));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: vi.fn((key: string) => key),
}));

// The side-effect import is what registers the element; the named import is
// only used in type positions and would be elided on its own.
import { getUserMe, invalidateUserMe } from "../../src/client/Api";
import "../../src/client/components/InlineCheckout";
import type { InlineCheckout } from "../../src/client/components/InlineCheckout";
import {
  broadcastFreshUserMe,
  invalidateCosmetics,
} from "../../src/client/Cosmetics";
import { showInGameAlert } from "../../src/client/InGameModal";
import { PURCHASE_REFUSED } from "../../src/client/PurchaseRefused";
import {
  InlineCheckoutSession,
  stripeInlineAvailable,
} from "../../src/client/StripeInline";

/** A Stripe element double: records listeners, lets tests fire them. */
function fakeElement() {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    on: vi.fn((type: string, handler: (event: unknown) => void) => {
      listeners.set(type, handler);
    }),
    mount: vi.fn(),
    destroy: vi.fn(),
    fire: (type: string, event: unknown = {}) => listeners.get(type)?.(event),
  };
}

function fakeSession() {
  const express = fakeElement();
  const payment = fakeElement();
  return {
    express,
    payment,
    session: {
      elements: {},
      createExpressCheckoutElement: vi.fn(() => express),
      createPaymentElement: vi.fn(() => payment),
      update: vi.fn(),
      confirm: vi.fn(async () => ({ kind: "success" }) as const),
    },
  };
}

const createMock = InlineCheckoutSession.create as unknown as ReturnType<
  typeof vi.fn
>;
const availableMock = stripeInlineAvailable as unknown as ReturnType<
  typeof vi.fn
>;

async function renderComponent(
  overrides: Partial<InlineCheckout> = {},
): Promise<InlineCheckout> {
  const el = document.createElement("inline-checkout") as InlineCheckout;
  el.request = { kind: "currency_pack", packName: "starter_pack" };
  el.amountCents = 499;
  el.priceLabel = "$4.99";
  el.successMessageKey = "store.currency_pack_purchase_success";
  Object.assign(el, overrides);
  document.body.appendChild(el);
  await el.updateComplete;
  // Session creation resolves a promise chain; let it settle.
  await Promise.resolve();
  await Promise.resolve();
  return el;
}

// jsdom's location.reload is unforgeable, so replace window.location the way
// CosmeticPackPurchase.test.ts does — several success paths reload now.
let reloadMock: ReturnType<typeof vi.fn>;
const originalLocation = window.location;

beforeEach(() => {
  vi.clearAllMocks();
  availableMock.mockReturnValue(true);
  // mockResolvedValue persists across tests (clearAllMocks keeps
  // implementations), so pin the default back each time.
  (getUserMe as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
    user: { email: "linked@example.com" },
  });
  reloadMock = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, reload: reloadMock },
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
});

describe("inline-checkout wallet row", () => {
  it("stays collapsed until Stripe reports an available wallet", async () => {
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    const row = el.querySelector("[data-express-checkout]")!;
    expect(row.className).toContain("hidden");

    express.fire("ready", { availablePaymentMethods: { applePay: true } });
    await el.updateComplete;
    expect(row.className).not.toContain("hidden");
  });

  it("stays collapsed when no wallet button will render", async () => {
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    express.fire("ready", { availablePaymentMethods: undefined });
    await el.updateComplete;
    expect(el.querySelector("[data-express-checkout]")!.className).toContain(
      "hidden",
    );
  });

  it("swaps the buy button for a small pay-with-card link once a wallet renders", async () => {
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    // No wallet yet: the card path is the buy button.
    expect(el.querySelector(".purchase-sparkle-btn")).toBeTruthy();
    expect(el.querySelector("[data-pay-with-card]")).toBeNull();

    express.fire("ready", { availablePaymentMethods: { googlePay: true } });
    await el.updateComplete;
    expect(el.querySelector(".purchase-sparkle-btn")).toBeNull();
    expect(el.querySelector("[data-pay-with-card]")).toBeTruthy();
  });

  it("confirms through the session, reports success, and reloads", async () => {
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    const paymentFailed = vi.fn();
    express.fire("confirm", { paymentFailed });
    await vi.waitFor(() => expect(session.confirm).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "store.currency_pack_purchase_success",
      ),
    );
    // Success reloads (after the alert) so the granted balance — and, for a
    // guest, the freshly attached login email — shows up everywhere.
    await vi.waitFor(() => expect(reloadMock).toHaveBeenCalled());
    expect(invalidateUserMe).toHaveBeenCalled();
    // confirmPayment resolved the wallet sheet; failing it too would be a lie.
    expect(paymentFailed).not.toHaveBeenCalled();
    expect(el.querySelector("button")).toBeTruthy();
  });

  // A Plutonium top-up for an item remembered from the end screen reloads
  // straight away onto the purchase landing, marked resume: after the
  // reload the landing runs the resume (which opens the Store on the item,
  // waits for the Plutonium, can be cancelled, and never opens mid-game).
  // Nothing waits before the reload.
  const remember = () =>
    sessionStorage.setItem(
      "openfront-pending-purchase",
      JSON.stringify({
        player: "p1",
        key: "cardBackground:bg_x",
        at: Date.now(),
      }),
    );

  it("a top-up for a remembered item reloads at once onto the resume landing", async () => {
    remember();
    const { resumePendingPurchase } =
      await import("../../src/client/Cosmetics");
    vi.mocked(resumePendingPurchase).mockClear();
    const order: string[] = [];
    // replaceState, not a hash assignment: no hashchange, so no landing
    // runs before the reload.
    const replace = vi
      .spyOn(history, "replaceState")
      .mockImplementation((_s, _t, url) => {
        order.push(`replace:${String(url)}`);
      });
    reloadMock.mockImplementation(() => order.push("reload"));
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    await renderComponent();
    express.fire("confirm", { paymentFailed: vi.fn() });
    await vi.waitFor(() => expect(reloadMock).toHaveBeenCalled());
    expect(order).toEqual([
      expect.stringMatching(
        /^replace:.*#purchase-completed\?status=true&type=currency_pack&resume=1$/,
      ),
      "reload",
    ]);
    replace.mockRestore();
    // No waiting before the reload: the resume runs after it.
    expect(resumePendingPurchase).not.toHaveBeenCalled();
    sessionStorage.clear();
  });

  it("nothing remembered: reloads as before, URL untouched", async () => {
    sessionStorage.clear();
    const replace = vi.spyOn(history, "replaceState");
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    await renderComponent();
    express.fire("confirm", { paymentFailed: vi.fn() });
    await vi.waitFor(() => expect(reloadMock).toHaveBeenCalled());
    expect(replace).not.toHaveBeenCalled();
    replace.mockRestore();
  });

  it("a subscription checkout never resumes an end-screen item", async () => {
    remember();
    const replace = vi.spyOn(history, "replaceState");
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();
    el.request = { kind: "subscription_tier", tierName: "gold" } as never;
    await el.updateComplete;
    express.fire("confirm", { paymentFailed: vi.fn() });
    await vi.waitFor(() => expect(reloadMock).toHaveBeenCalled());
    expect(replace).not.toHaveBeenCalled();
    replace.mockRestore();
    sessionStorage.clear();
  });

  it("shows wallet errors without opening the modal", async () => {
    const { session, express } = fakeSession();
    session.confirm.mockResolvedValue({
      kind: "error",
      message: "Your card was declined.",
      stage: "payment",
    } as never);
    createMock.mockResolvedValue(session);
    await renderComponent();

    const paymentFailed = vi.fn();
    express.fire("confirm", { paymentFailed });
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith("Your card was declined."),
    );
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
    expect(invalidateCosmetics).not.toHaveBeenCalled();
    // A decline reached confirmPayment, which already resolved the sheet.
    expect(paymentFailed).not.toHaveBeenCalled();
  });

  it("releases the wallet sheet on a pre-confirm failure", async () => {
    const { session, express } = fakeSession();
    session.confirm.mockResolvedValue({
      kind: "error",
      message: "store.checkout_retry_later",
      stage: "checkout",
    } as never);
    createMock.mockResolvedValue(session);
    await renderComponent();

    const paymentFailed = vi.fn();
    express.fire("confirm", { paymentFailed });
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "store.checkout_retry_later",
      ),
    );
    // confirmPayment never ran, so the sheet would spin forever otherwise.
    expect(paymentFailed).toHaveBeenCalled();
  });

  it("hands a price-mismatch error to the redirect fallback", async () => {
    const { session, express } = fakeSession();
    session.confirm.mockResolvedValue({
      kind: "error",
      message: "store.checkout_failed",
      stage: "checkout",
      useFallback: true,
    } as never);
    createMock.mockResolvedValue(session);
    const onFallback = vi.fn(async () => {});
    await renderComponent({ onFallback });

    const paymentFailed = vi.fn();
    express.fire("confirm", { paymentFailed });
    await vi.waitFor(() => expect(onFallback).toHaveBeenCalled());
    // The sheet is released (checkout stage), and the player is handed to
    // the still-working redirect flow instead of a dead-end message.
    expect(paymentFailed).toHaveBeenCalled();
    expect(showInGameAlert).not.toHaveBeenCalled();
  });

  it("invalidates the cached catalog on a stale-listing error", async () => {
    const { session, express } = fakeSession();
    session.confirm.mockResolvedValue({
      kind: "error",
      message: "store.checkout_listing_stale",
      refetchCatalog: true,
      stage: "checkout",
    } as never);
    createMock.mockResolvedValue(session);
    await renderComponent();

    express.fire("confirm", { paymentFailed: vi.fn() });
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "store.checkout_listing_stale",
      ),
    );
    expect(invalidateCosmetics).toHaveBeenCalled();
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
  });
});

// A refusal that shows our copy of the account is old. The refreshed account
// can take this tile off the page, and the card form with it, so the message
// must be an alert of its own and come first.
describe("inline-checkout refused with refreshAccount", () => {
  const refused = {
    kind: "error",
    message: "store.starter_pack_item_owned",
    refreshAccount: true,
    stage: "checkout",
  } as never;

  function holdAlert(): () => void {
    let dismiss = () => {};
    vi.mocked(showInGameAlert).mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        dismiss = () => resolve(true);
      }) as never,
    );
    return () => dismiss();
  }

  async function expectMessageThenOneRefresh(dismiss: () => void) {
    const redraw = vi.fn();
    document.addEventListener(PURCHASE_REFUSED, redraw, { once: true });
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "store.starter_pack_item_owned",
      ),
    );
    expect(broadcastFreshUserMe).not.toHaveBeenCalled();
    expect(redraw).not.toHaveBeenCalled();
    dismiss();
    await vi.waitFor(() =>
      expect(broadcastFreshUserMe).toHaveBeenCalledTimes(1),
    );
    // The store redraws even if that refresh fails.
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(showInGameAlert).toHaveBeenCalledTimes(1);
  }

  it("wallet: releases the sheet, says why, then refreshes the account once", async () => {
    const { session, express } = fakeSession();
    session.confirm.mockResolvedValue(refused);
    createMock.mockResolvedValue(session);
    await renderComponent();
    const dismiss = holdAlert();

    const paymentFailed = vi.fn();
    express.fire("confirm", { paymentFailed });
    await expectMessageThenOneRefresh(dismiss);
    expect(paymentFailed).toHaveBeenCalled();
    expect(session.confirm).toHaveBeenCalledTimes(1);
  });

  it("card: closes the form, says why, then refreshes the account once", async () => {
    const { session, payment } = fakeSession();
    session.confirm.mockResolvedValue(refused);
    createMock.mockResolvedValue(session);
    const el = await renderComponent();
    const dismiss = holdAlert();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    payment.fire("ready", {});
    await el.updateComplete;
    [...document.body.querySelectorAll("button")]
      .find((b) => b.textContent!.includes("store.pay_amount"))!
      .click();
    await expectMessageThenOneRefresh(dismiss);
    await el.updateComplete;
    expect(document.body.querySelector("[data-payment-element]")).toBeNull();
    expect(session.confirm).toHaveBeenCalledTimes(1);
  });
});

describe("inline-checkout card modal", () => {
  it("opens from the price button, mounts the card form, and pays", async () => {
    const { session, payment } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    await el.updateComplete;

    // The pay button is labelled with the literal amount and stays disabled
    // until the card form is ready.
    const buttons = Array.from(document.body.querySelectorAll("button"));
    const pay = buttons.find((b) =>
      b.textContent!.includes("store.pay_amount"),
    )!;
    expect(pay.disabled).toBe(true);

    payment.fire("ready", {});
    await el.updateComplete;
    expect(pay.disabled).toBe(false);

    pay.click();
    await vi.waitFor(() => expect(session.confirm).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "store.currency_pack_purchase_success",
      ),
    );
    // Modal closed and its card form torn down.
    expect(payment.destroy).toHaveBeenCalled();
    expect(document.body.querySelector("[data-payment-element]")).toBeNull();
  });

  it("keeps the modal open and shows the message when the card is declined", async () => {
    const { session, payment } = fakeSession();
    session.confirm.mockResolvedValue({
      kind: "error",
      message: "Your card was declined.",
    } as never);
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    payment.fire("ready", {});
    await el.updateComplete;

    const pay = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent!.includes("store.pay_amount"),
    )!;
    pay.click();
    await vi.waitFor(() => expect(session.confirm).toHaveBeenCalled());
    await el.updateComplete;

    expect(document.body.textContent).toContain("Your card was declined.");
    expect(document.body.querySelector("[data-payment-element]")).toBeTruthy();
    expect(payment.destroy).not.toHaveBeenCalled();
  });
});

describe("inline-checkout buyer email", () => {
  const userMeMock = getUserMe as unknown as ReturnType<typeof vi.fn>;

  it("asks the wallet sheet for an email only when the account has none", async () => {
    // A real guest session answers 200 with an empty user object.
    const guest = fakeSession();
    createMock.mockResolvedValue(guest.session);
    userMeMock.mockResolvedValue({ user: {} });
    await renderComponent();
    expect(guest.session.createExpressCheckoutElement).toHaveBeenCalledWith({
      emailRequired: true,
    });

    // getUserMe() collapses "signed out" and any transient failure into
    // false, and a signed-in buyer can still purchase through it — never
    // ask on "couldn't tell", or a linked account gets re-asked.
    document.body.innerHTML = "";
    const unknown = fakeSession();
    createMock.mockResolvedValue(unknown.session);
    userMeMock.mockResolvedValue(false);
    await renderComponent();
    expect(unknown.session.createExpressCheckoutElement).toHaveBeenCalledWith({
      emailRequired: false,
    });

    document.body.innerHTML = "";
    const linked = fakeSession();
    createMock.mockResolvedValue(linked.session);
    userMeMock.mockResolvedValue({ user: { email: "linked@example.com" } });
    await renderComponent();
    expect(linked.session.createExpressCheckoutElement).toHaveBeenCalledWith({
      emailRequired: false,
    });

    // A Google login carries its email at user.google.email, never the
    // top-level field — it must count as "has an email" too.
    document.body.innerHTML = "";
    const google = fakeSession();
    createMock.mockResolvedValue(google.session);
    userMeMock.mockResolvedValue({
      user: { google: { email: "g@example.com" } },
    });
    await renderComponent();
    expect(google.session.createExpressCheckoutElement).toHaveBeenCalledWith({
      emailRequired: false,
    });

    // So does an Apple login, whose address is often Apple's private relay.
    document.body.innerHTML = "";
    const apple = fakeSession();
    createMock.mockResolvedValue(apple.session);
    userMeMock.mockResolvedValue({
      user: { apple: { email: "abc@privaterelay.appleid.com" } },
    });
    await renderComponent();
    expect(apple.session.createExpressCheckoutElement).toHaveBeenCalledWith({
      emailRequired: false,
    });

    // But Apple may share no email at all: that account has none to use.
    document.body.innerHTML = "";
    const appleNoEmail = fakeSession();
    createMock.mockResolvedValue(appleNoEmail.session);
    userMeMock.mockResolvedValue({ user: { apple: {} } });
    await renderComponent();
    expect(
      appleNoEmail.session.createExpressCheckoutElement,
    ).toHaveBeenCalledWith({
      emailRequired: true,
    });
  });

  it("rides the wallet-collected email on the confirm", async () => {
    const { session, express } = fakeSession();
    createMock.mockResolvedValue(session);
    await renderComponent();

    express.fire("confirm", {
      paymentFailed: vi.fn(),
      billingDetails: { email: "buyer@example.com" },
    });
    await vi.waitFor(() =>
      expect(session.confirm).toHaveBeenCalledWith({
        receiptEmail: "buyer@example.com",
      }),
    );
  });

  it("collects an email in the card modal for guests, and gates pay on it", async () => {
    const { session, payment } = fakeSession();
    createMock.mockResolvedValue(session);
    userMeMock.mockResolvedValue({ user: {} });
    const el = await renderComponent();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    payment.fire("ready", {});
    await el.updateComplete;

    const input = document.body.querySelector<HTMLInputElement>(
      "[data-checkout-email]",
    )!;
    expect(input).toBeTruthy();
    const pay = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent!.includes("store.pay_amount"),
    )!;
    // Card form is ready but no email yet: the button must hold.
    expect(pay.disabled).toBe(true);

    input.value = "guest@example.com";
    input.dispatchEvent(new Event("input"));
    await el.updateComplete;
    expect(pay.disabled).toBe(false);

    pay.click();
    await vi.waitFor(() =>
      expect(session.confirm).toHaveBeenCalledWith({
        receiptEmail: "guest@example.com",
      }),
    );
  });

  it("shows no email field when the account already has one", async () => {
    const { session, payment } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    payment.fire("ready", {});
    await el.updateComplete;

    expect(document.body.querySelector("[data-checkout-email]")).toBeNull();
    const pay = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent!.includes("store.pay_amount"),
    )!;
    pay.click();
    await vi.waitFor(() =>
      expect(session.confirm).toHaveBeenCalledWith({ receiptEmail: null }),
    );
  });
});

describe("inline-checkout external close", () => {
  // The store modal hides via CSS rather than unmounting, so it closes any
  // open card modal through this public method on its onClose path.
  it("closeCardModal() tears the portaled modal down", async () => {
    const { session, payment } = fakeSession();
    createMock.mockResolvedValue(session);
    const el = await renderComponent();

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
    expect(document.body.querySelector("[data-payment-element]")).toBeTruthy();

    el.closeCardModal();
    await el.updateComplete;
    expect(payment.destroy).toHaveBeenCalled();
    expect(document.body.querySelector("[data-payment-element]")).toBeNull();
  });
});

describe("inline-checkout fallback", () => {
  it("runs the redirect flow when inline is unavailable", async () => {
    availableMock.mockReturnValue(false);
    const onFallback = vi.fn(async () => {});
    const el = await renderComponent({ onFallback });

    expect(createMock).not.toHaveBeenCalled();
    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(onFallback).toHaveBeenCalled());
  });

  it("falls back when Stripe.js fails to load", async () => {
    createMock.mockResolvedValue(null);
    const onFallback = vi.fn(async () => {});
    const el = await renderComponent({ onFallback });

    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(onFallback).toHaveBeenCalled());
  });

  it("falls back when session creation REJECTS, and can retry later", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // First creation throws (e.g. stripe.elements() rejecting the amount)…
    createMock
      .mockRejectedValueOnce(new Error("Invalid value for amount"))
      .mockResolvedValueOnce(null);
    const onFallback = vi.fn(async () => {});
    const el = await renderComponent({ onFallback }); // consumes the rejection

    // …the click after it must reach the fallback, not a dead cached promise.
    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(onFallback).toHaveBeenCalled());

    // And the memo was dropped, so a later interaction can succeed inline.
    const { session, payment } = fakeSession();
    createMock.mockResolvedValue(session);
    el.querySelector<HTMLButtonElement>(".purchase-sparkle-btn")!.click();
    await vi.waitFor(() => expect(payment.mount).toHaveBeenCalled());
  });
});
