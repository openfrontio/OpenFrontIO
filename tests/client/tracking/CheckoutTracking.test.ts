import { describe, expect, it, vi } from "vitest";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";
import {
  checkoutItem,
  endFromCurrencyResult,
  endFromPurchaseOutcome,
  trackBuyClick,
  trackCheckout,
  trackCheckoutEnd,
} from "../../../src/client/tracking/CheckoutTracking";

function fakeEvents() {
  const track = vi.fn<(e: AnalyticsEvent) => void>();
  return { track, tracked: () => track.mock.calls.map((c) => c[0]) };
}

describe("trackCheckout", () => {
  it("tracks a cash buy's press, its start, then its end once", () => {
    const ev = fakeEvents();
    const end = trackCheckout(
      {
        item: "pack:starter",
        placement: { kind: "tab", tab: "packs" },
        price: 499,
        currency: "cash",
        provider: "stripe",
      },
      ev,
    );
    end("paid");
    end("failed");
    expect(ev.tracked()).toEqual([
      {
        event: "buy_click",
        item: "pack:starter",
        placement: { kind: "tab", tab: "packs" },
        price: 499,
        currency: "cash",
        result: "sent",
      },
      {
        event: "checkout_start",
        item: "pack:starter",
        placement: { kind: "tab", tab: "packs" },
        price: 499,
        currency: "cash",
        provider: "stripe",
      },
      { event: "checkout_end", outcome: "paid" },
    ]);
  });

  it("ends with where it stopped, when it is told", () => {
    const ev = fakeEvents();
    const end = trackCheckout({ item: "flag:a", currency: "caps" }, ev);
    endFromPurchaseOutcome(
      end,
      { outcome: "cancelled" },
      { provider: "steam", reason: "steam_declined", seconds: 4, attempt: 1 },
    );
    expect(ev.tracked().pop()).toEqual({
      event: "checkout_end",
      outcome: "cancelled",
      provider: "steam",
      reason: "steam_declined",
      seconds: 4,
      attempt: 1,
    });
  });

  it("leaves a cash press to a caller that sends its own", () => {
    const ev = fakeEvents();
    trackCheckout(
      { item: "pack:starter", currency: "cash", buyClick: false },
      ev,
    );
    expect(ev.tracked()).toEqual([
      { event: "checkout_start", item: "pack:starter", currency: "cash" },
    ]);
  });

  it("leaves out what it wasn't given, and a price that isn't a count", () => {
    for (const price of [undefined, -1, 1.5, Number.NaN]) {
      const ev = fakeEvents();
      trackCheckout({ item: "flag:a", price, currency: "caps" }, ev)();
      expect(ev.tracked()).toEqual([
        { event: "checkout_start", item: "flag:a", currency: "caps" },
        { event: "checkout_end" },
      ]);
    }
  });

  it("never throws into the purchase", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    const end = trackCheckout({ item: "flag:a", currency: "caps" }, { track });
    expect(() => end("paid")).not.toThrow();
    expect(() => trackCheckoutEnd("paid", { track })).not.toThrow();
  });
});

describe("trackBuyClick", () => {
  it("tracks a press with what stopped it", () => {
    const ev = fakeEvents();
    trackBuyClick(
      {
        item: "flag:a",
        placement: { kind: "join_lobby" },
        price: 500,
        currency: "plutonium",
        result: "insufficient",
        shortfall: 120,
      },
      ev,
    );
    expect(ev.tracked()).toEqual([
      {
        event: "buy_click",
        item: "flag:a",
        placement: { kind: "join_lobby" },
        price: 500,
        currency: "plutonium",
        result: "insufficient",
        shortfall: 120,
      },
    ]);
  });

  it("leaves out what it wasn't given, and numbers that aren't counts", () => {
    for (const n of [undefined, -1, 1.5, Number.NaN]) {
      const ev = fakeEvents();
      trackBuyClick(
        {
          item: "flag:a",
          price: n,
          shortfall: n,
          currency: "caps",
          result: "signed_out",
        },
        ev,
      );
      expect(ev.tracked()).toEqual([
        {
          event: "buy_click",
          item: "flag:a",
          currency: "caps",
          result: "signed_out",
        },
      ]);
    }
  });

  it("never throws into the purchase", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    expect(() =>
      trackBuyClick(
        { item: "flag:a", currency: "caps", result: "sent" },
        { track },
      ),
    ).not.toThrow();
  });
});

describe("checkoutItem", () => {
  it("names the catalog item a cash checkout buys", () => {
    expect(checkoutItem({ kind: "currency_pack", packName: "starter" })).toBe(
      "pack:starter",
    );
    expect(checkoutItem({ kind: "subscription_tier", tierName: "gold" })).toBe(
      "subscription:gold",
    );
    expect(checkoutItem({ kind: "custom_currency" })).toBe(
      "pack:custom_amount",
    );
  });
});

describe("endFromPurchaseOutcome", () => {
  it.each([
    ["completed", "paid"],
    ["cancelled", "cancelled"],
    ["error", "failed"],
    ["pending", undefined],
  ])("%s ends the checkout with %j", (outcome, ends) => {
    const end = vi.fn();
    const detail = { attempt: 1 };
    endFromPurchaseOutcome(end, { outcome }, detail);
    expect(end).toHaveBeenCalledWith(ends, detail);
  });

  it.each(["redirecting", "browser_approval"])(
    "leaves a %s checkout to its landing",
    (outcome) => {
      const end = vi.fn();
      endFromPurchaseOutcome(end, { outcome });
      expect(end).not.toHaveBeenCalled();
    },
  );
});

describe("endFromCurrencyResult", () => {
  it.each([
    [{ ok: true } as const, ["paid"]],
    [{ ok: false, code: "cancelled" } as const, ["cancelled"]],
    [{ ok: false, code: "unconfirmed" } as const, []],
    [{ ok: false, code: "already_owned" } as const, []],
    [{ ok: false, code: "insufficient_funds" } as const, ["failed"]],
  ])("%j ends the checkout with %j", (result, args) => {
    const end = vi.fn();
    endFromCurrencyResult(end, result);
    expect(end).toHaveBeenCalledWith(...args);
  });
});
