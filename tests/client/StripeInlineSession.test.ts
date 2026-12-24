import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Payments", () => ({
  createInlinePaymentIntent: vi.fn(),
  paymentsProvider: vi.fn(() => "stripe"),
}));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: vi.fn((key: string) => key),
}));

const tracked = vi.hoisted(() => [] as unknown[]);
vi.mock("../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/tracking/Analytics")
  >()),
  analytics: () => ({ track: (e: unknown) => tracked.push(e) }),
}));

import { createInlinePaymentIntent } from "../../src/client/Payments";
import { InlineCheckoutSession } from "../../src/client/StripeInline";

const mintMock = createInlinePaymentIntent as unknown as ReturnType<
  typeof vi.fn
>;

const PACK = { kind: "currency_pack", packName: "starter_pack" } as const;

/**
 * The session is built through its private constructor: `create()` goes
 * through loadStripe and the publishable key, which vitest's build defines as
 * empty on purpose. The confirm/caching logic under test is identical either
 * way.
 */
function makeSession() {
  const elements = {
    submit: vi.fn(async () => ({})),
    update: vi.fn(),
  };
  const stripe = {
    confirmPayment: vi.fn(
      async (): Promise<{
        paymentIntent?: { status: string };
        error?: { message: string };
      }> => ({ paymentIntent: { status: "succeeded" } }),
    ),
    // The amount guard retrieves the intent after minting; by default the
    // server's amount matches what the session was built with (499).
    retrievePaymentIntent: vi.fn(
      async (): Promise<{
        paymentIntent?: { amount: number };
        error?: { message: string };
      }> => ({ paymentIntent: { amount: 499 } }),
    ),
  };
  const session = new (InlineCheckoutSession as unknown as new (
    ...args: unknown[]
  ) => InlineCheckoutSession)(stripe, elements, PACK, 499);
  return { session, stripe, elements };
}

function mintSecret(secret: string) {
  mintMock.mockResolvedValueOnce({
    kind: "client_secret",
    clientSecret: secret,
  });
}

beforeEach(() => {
  mintMock.mockReset();
  tracked.length = 0;
});

describe("InlineCheckoutSession secret caching", () => {
  it("mints a FRESH intent for a repeat purchase after a success", async () => {
    const { session } = makeSession();
    mintSecret("pi_1_secret_1");
    expect(await session.confirm()).toEqual({ kind: "success" });

    // Second buy of the same tile: replaying pi_1 would falsely report
    // success (or brick the tile); a new intent must be minted.
    mintSecret("pi_2_secret_2");
    expect(await session.confirm()).toEqual({ kind: "success" });
    expect(mintMock).toHaveBeenCalledTimes(2);
  });

  it("mints a fresh intent after a pending confirm too", async () => {
    const { session, stripe } = makeSession();
    stripe.confirmPayment.mockResolvedValueOnce({
      paymentIntent: { status: "processing" },
    });
    mintSecret("pi_1_secret_1");
    expect(await session.confirm()).toEqual({ kind: "pending" });

    mintSecret("pi_2_secret_2");
    await session.confirm();
    expect(mintMock).toHaveBeenCalledTimes(2);
  });

  it("reuses the intent across retries of a declined confirm", async () => {
    const { session, stripe } = makeSession();
    stripe.confirmPayment.mockResolvedValueOnce({
      error: { message: "Your card was declined." },
    });
    mintSecret("pi_1_secret_1");
    expect(await session.confirm()).toEqual({
      kind: "error",
      message: "Your card was declined.",
      // confirmPayment ran, so the wallet sheet has already been resolved.
      stage: "payment",
    });

    // Retry: same intent, no second checkout call (rate-limited server-side).
    expect(await session.confirm()).toEqual({ kind: "success" });
    expect(mintMock).toHaveBeenCalledTimes(1);
    expect(stripe.confirmPayment).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientSecret: "pi_1_secret_1" }),
    );
  });

  it("drops the cached intent when the purchase changes", async () => {
    const { session, stripe } = makeSession();
    // Decline, so the secret would otherwise stay cached for a retry.
    stripe.confirmPayment.mockResolvedValueOnce({
      error: { message: "Your card was declined." },
    });
    mintSecret("pi_1_secret_1");
    await session.confirm();

    // A changed purchase must never confirm the old intent.
    session.update({ kind: "custom_currency", hardAmount: 200 }, 1000);
    mintSecret("pi_2_secret_2");
    // The fresh intent is priced for the NEW purchase.
    stripe.retrievePaymentIntent.mockResolvedValueOnce({
      paymentIntent: { amount: 1000 },
    });
    await session.confirm();
    expect(mintMock).toHaveBeenCalledTimes(2);
    expect(stripe.confirmPayment).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientSecret: "pi_2_secret_2" }),
    );
  });

  it("rides receiptEmail on the intent as receipt_email", async () => {
    const { session, stripe } = makeSession();
    mintSecret("pi_1_secret_1");
    await session.confirm({ receiptEmail: "buyer@example.com" });
    expect(stripe.confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmParams: expect.objectContaining({
          receipt_email: "buyer@example.com",
        }),
      }),
    );

    // No email (linked account) → no receipt_email key at all: an empty
    // string would CLEAR the field on the intent.
    mintSecret("pi_2_secret_2");
    await session.confirm({ receiptEmail: null });
    const calls = stripe.confirmPayment.mock.calls as unknown as {
      confirmParams: Record<string, unknown>;
    }[][];
    const params = calls[calls.length - 1][0];
    expect("receipt_email" in params.confirmParams).toBe(false);
  });

  it("hands over to the fallback when the server priced the intent differently", async () => {
    // The custom-amount tile computes its Elements amount from a client-side
    // rate; if the server's rate diverges, confirming would either reject or
    // charge a price the tile never displayed. The guard fires BEFORE
    // confirmPayment and does not cache the secret — the caller is being
    // sent to the redirect flow, and a retry must re-mint.
    const { session, stripe } = makeSession();
    mintSecret("pi_1_secret_1");
    stripe.retrievePaymentIntent.mockResolvedValueOnce({
      paymentIntent: { amount: 750 },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await session.confirm()).toEqual({
      kind: "error",
      message: "store.checkout_failed",
      stage: "checkout",
      useFallback: true,
    });
    errorSpy.mockRestore();
    expect(stripe.confirmPayment).not.toHaveBeenCalled();

    mintSecret("pi_2_secret_2");
    expect(await session.confirm()).toEqual({ kind: "success" });
    expect(mintMock).toHaveBeenCalledTimes(2);
  });

  it("confirms anyway when the amount guard's retrieve fails", async () => {
    // Best-effort guard: an unreachable retrieve must not block the purchase;
    // confirmPayment enforces the same amount match itself.
    const { session, stripe } = makeSession();
    mintSecret("pi_1_secret_1");
    stripe.retrievePaymentIntent.mockRejectedValueOnce(new Error("offline"));
    expect(await session.confirm()).toEqual({ kind: "success" });
    expect(stripe.confirmPayment).toHaveBeenCalled();
  });

  it("returns a checkout-stage error instead of throwing when Stripe.js rejects", async () => {
    // Stripe.js rejects (rather than resolving { error }) on integration
    // failures, e.g. the Elements amount disagreeing with the intent. The
    // callers have no catch — a rejection would strand a spinning wallet
    // sheet — so confirm() must convert it into an error result.
    const { session, stripe } = makeSession();
    mintSecret("pi_1_secret_1");
    stripe.confirmPayment.mockRejectedValueOnce(
      new Error("Invalid value for amount"),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await session.confirm()).toEqual({
      kind: "error",
      message: "store.purchase_failed",
      // The payment was never processed, so the sheet is still open and the
      // wallet caller must release it.
      stage: "checkout",
    });
    errorSpy.mockRestore();
  });

  it("carries refetchCatalog through a minting error", async () => {
    const { session } = makeSession();
    mintMock.mockResolvedValueOnce({
      kind: "error",
      error: {
        outcome: "error",
        message: "store.checkout_listing_stale",
        refetchCatalog: true,
      },
    });
    expect(await session.confirm()).toEqual({
      kind: "error",
      message: "store.checkout_listing_stale",
      refetchCatalog: true,
      // confirmPayment never ran; the wallet caller must release the sheet.
      stage: "checkout",
    });
  });

  it("carries refreshAccount through a minting error", async () => {
    const { session } = makeSession();
    mintMock.mockResolvedValueOnce({
      kind: "error",
      error: {
        outcome: "error",
        message: "store.starter_pack_used",
        refetchCatalog: false,
        refreshAccount: true,
      },
    });
    expect(await session.confirm()).toEqual({
      kind: "error",
      message: "store.starter_pack_used",
      refetchCatalog: false,
      refreshAccount: true,
      stage: "checkout",
    });
  });
});

describe("InlineCheckoutSession checkout analytics", () => {
  const start = {
    event: "checkout_start",
    item: "pack:starter_pack",
    price: 499,
    currency: "cash",
    provider: "stripe",
  };
  // Each Pay press that passes validation is a buy button press, sent once
  // the intent is known to be this one's (after checkout_start).
  const click = {
    event: "buy_click",
    item: "pack:starter_pack",
    price: 499,
    currency: "cash",
    result: "sent",
  };

  it("starts when the details pass validation, ends with the result", async () => {
    const { session, stripe, elements } = makeSession();
    elements.submit.mockResolvedValueOnce({
      error: { message: "Incomplete card number." },
    } as never);
    await session.confirm();
    expect(tracked).toEqual([]);

    stripe.confirmPayment.mockResolvedValueOnce({
      error: { message: "Your card was declined." },
    });
    mintSecret("pi_1_secret_1");
    await session.confirm();
    await session.confirm();
    expect(tracked).toEqual([
      start,
      click,
      { event: "checkout_end", outcome: "failed" },
      start,
      click,
      { event: "checkout_end", outcome: "paid" },
    ]);
  });

  it("ends a processing payment with no outcome", async () => {
    const { session, stripe } = makeSession();
    stripe.confirmPayment.mockResolvedValueOnce({
      paymentIntent: { status: "processing" },
    });
    mintSecret("pi_1_secret_1");
    await session.confirm();
    expect(tracked).toEqual([start, click, { event: "checkout_end" }]);
  });

  it("leaves a redirect handoff to its landing", async () => {
    const { session } = makeSession();
    // Same-document, so jsdom can follow it.
    mintMock.mockResolvedValueOnce({ kind: "redirect", redirectUrl: "#rail" });
    expect(await session.confirm()).toEqual({ kind: "redirecting" });
    window.location.hash = "";
    expect(tracked).toEqual([start, click]);
  });

  it("a mint refusal is still a press", async () => {
    const { session } = makeSession();
    mintMock.mockResolvedValueOnce({
      kind: "error",
      error: { message: "nope", refetchCatalog: false, refreshAccount: false },
    });
    await session.confirm();
    expect(tracked).toEqual([
      start,
      click,
      { event: "checkout_end", outcome: "failed" },
    ]);
  });

  it("an amount-guard handover leaves the press to the redirect flow", async () => {
    // The fallback's startPurchase sends this press's buy_click, so the
    // session must not send one too.
    const { session, stripe } = makeSession();
    mintSecret("pi_1_secret_1");
    stripe.retrievePaymentIntent.mockResolvedValueOnce({
      paymentIntent: { amount: 750 },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await session.confirm();
    errorSpy.mockRestore();
    expect(tracked).toEqual([
      start,
      { event: "checkout_end", outcome: "failed" },
    ]);

    // The next press is its own.
    mintSecret("pi_2_secret_2");
    await session.confirm();
    expect(tracked.slice(2)).toEqual([
      start,
      click,
      { event: "checkout_end", outcome: "paid" },
    ]);
  });
});
