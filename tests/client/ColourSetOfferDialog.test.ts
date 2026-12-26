import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
  invalidateUserMe: vi.fn(),
  purchaseWithCurrency: vi.fn(),
  purchaseColourSet: vi.fn(),
  fetchColourSetOffers: vi.fn(),
}));
vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  currentPublicId: vi.fn(() => "p1"),
}));
vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  cancelledPurchaseKey: vi.fn(),
  reloadCosmetics: vi.fn(),
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn().mockResolvedValue(true),
  showInGameConfirm: vi.fn().mockResolvedValue(true),
}));

const { purchaseColourSet, fetchColourSetOffers } =
  await import("../../src/client/Api");
const { showInGameAlert } = await import("../../src/client/InGameModal");
const { currentPublicId } = await import("../../src/client/Auth");
const { cancelledPurchaseKey, reloadCosmetics } =
  await import("../../src/client/Cosmetics");
const { showColourSetOffer, offerColourSetAfterPurchase } =
  await import("../../src/client/components/ColourSetOfferDialog");
const { noteServerDate, resetServerClock } =
  await import("../../src/client/ServerClock");

const pattern = {
  name: "stripes",
  pattern: "AAAAAA",
  product: null,
  priceHard: 100,
  rarity: "rare",
} as never;

const palettes = {
  Blue: { name: "Blue", primaryColor: "#0000ff", secondaryColor: "#000000" },
  Cyan: { name: "Cyan", primaryColor: "#00ffff", secondaryColor: "#000000" },
  Gold: { name: "Gold", primaryColor: "#ffd700", secondaryColor: "#000000" },
};

const offer = {
  patternName: "stripes",
  currencyType: "hard" as const,
  expiresAt: Date.now() + 3_600_000,
  remaining: ["Blue", "Cyan"],
};

function dialog(): HTMLElement {
  const el = document.querySelector("colour-set-offer-dialog");
  if (el === null) throw new Error("no dialog");
  return el as HTMLElement;
}

async function settle() {
  await new Promise((r) => setTimeout(r, 0));
  await (dialog() as unknown as { updateComplete: Promise<unknown> })
    .updateComplete;
}

const q = (sel: string) => document.querySelector(sel) as HTMLElement;
const price = () => q("[data-offer-price]").textContent!.replace(/\s+/g, " ");
const label = () => q("[data-offer-label]").textContent!.trim();
const buy = () => q("[data-offer-buy]") as HTMLButtonElement;
const tick = (palette: string) =>
  q(`[data-offer-colour="${palette}"]`) as HTMLInputElement;

describe("colour-set-offer-dialog", () => {
  beforeEach(() => {
    vi.mocked(purchaseColourSet).mockReset();
    vi.mocked(showInGameAlert).mockClear();
    vi.mocked(reloadCosmetics).mockReset().mockResolvedValue(null);
    vi.mocked(cancelledPurchaseKey)
      .mockReset()
      .mockResolvedValue("store.account_changed");
  });
  afterEach(() => {
    document.querySelector("colour-set-offer-dialog")?.remove();
  });

  it("all ticked shows 60% and the summed list price struck", async () => {
    void showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    expect(tick("Blue").checked).toBe(true);
    expect(tick("Cyan").checked).toBe(true);
    expect(label()).toBe("store.colour_set.all_off");
    expect(price()).toContain("80");
    expect(q("[data-offer-price] s").textContent).toContain("200");
  });

  it("unticking one shows 40% each and re-prices", async () => {
    void showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    tick("Cyan").click();
    await settle();
    expect(label()).toBe("store.colour_set.each_off");
    expect(price()).toContain("60");
    expect(q("[data-offer-price] s").textContent).toContain("100");
  });

  it("nothing ticked disables buy", async () => {
    void showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    tick("Blue").click();
    tick("Cyan").click();
    await settle();
    expect(buy().disabled).toBe(true);
  });

  it("buy sends the ticked palettes, the offer currency and expectedAmount", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({ ok: true, amount: 80 });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("bought");
    expect(purchaseColourSet).toHaveBeenCalledWith(
      "stripes",
      ["Blue", "Cyan"],
      "hard",
      expect.objectContaining({ expectedAmount: 80 }),
      expect.any(Function),
    );
    expect(document.querySelector("colour-set-offer-dialog")).toBeNull();
  });

  it("no thanks closes without buying", async () => {
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    q("[data-offer-dismiss]").click();
    expect(await done).toBe("closed");
    expect(purchaseColourSet).not.toHaveBeenCalled();
  });

  it("offer_unavailable shows expired and closes", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "offer_unavailable",
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("closed");
    expect(showInGameAlert).toHaveBeenCalledWith("store.colour_set.expired");
  });

  it("not_available says the pattern left, reloads the catalog and closes", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "not_available",
      refusal: "rotated_out",
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("closed");
    expect(reloadCosmetics).toHaveBeenCalledTimes(1);
    expect(showInGameAlert).toHaveBeenCalledWith("store.rotated_out");
  });

  it("a pattern whose window has closed can't be bought from the dialog, nor shown as free", async () => {
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
    } as never;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      void showColourSetOffer(offer, leaving, palettes, "p1");
      await settle();
      expect(buy().disabled).toBe(false);
      expect(price()).toContain("80");
      // Still open past the window: the next render has no price for it.
      vi.setSystemTime(Date.now() + 120_000);
      tick("Cyan").click();
      await settle();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-price]")).toBeNull();
      expect(q("[data-offer-unavailable]").textContent).toContain(
        "store.colour_set.unavailable",
      );
      buy().click();
      expect(purchaseColourSet).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("an idle dialog shows the pattern unavailable once its window ends, with Buy disabled", async () => {
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
    } as never;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      void showColourSetOffer(offer, leaving, palettes, "p1");
      await settle();
      expect(buy().disabled).toBe(false);
      expect(price()).toContain("80");
      // Nobody touches it: the window's end redraws it by itself.
      await vi.advanceTimersByTimeAsync(60_500);
      await settle();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-price]")).toBeNull();
      expect(q("[data-offer-unavailable]").textContent).toContain(
        "store.colour_set.unavailable",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Buy on a lapsed window that hasn't redrawn yet shows it unavailable", async () => {
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
    } as never;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      void showColourSetOffer(offer, leaving, palettes, "p1");
      await settle();
      // The clock jumps past the window before its timer runs.
      vi.setSystemTime(Date.now() + 120_000);
      expect(buy().disabled).toBe(false);
      buy().click();
      await (dialog() as unknown as { updateComplete: Promise<unknown> })
        .updateComplete;
      expect(purchaseColourSet).not.toHaveBeenCalled();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-unavailable]")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a server clock correction past the second's resolution re-times the window's end", async () => {
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
    } as never;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      void showColourSetOffer(offer, leaving, palettes, "p1");
      await settle();
      const state = dialog() as unknown as { priceEndTimer: unknown };
      const first = state.priceEndTimer;
      expect(first).not.toBeNull();
      // A part-second reading keeps the timer.
      noteServerDate(
        new Response(null, {
          headers: { Date: new Date(Date.now() + 800).toUTCString() },
        }),
      );
      expect(state.priceEndTimer).toBe(first);
      // A later response says the server is 30 s ahead: the window ends
      // 30 s sooner on this device than the first timer was set for.
      noteServerDate(
        new Response(null, {
          headers: { Date: new Date(Date.now() + 30_000).toUTCString() },
        }),
      );
      expect(state.priceEndTimer).not.toBe(first);
      await vi.advanceTimersByTimeAsync(31_000);
      await settle();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-unavailable]")).not.toBeNull();
    } finally {
      vi.useRealTimers();
      resetServerClock();
    }
  });

  it("a correction after a fast device clock ended the window early brings the price back until the real end", async () => {
    // The device clock runs 40 s fast and no Date header has corrected it:
    // the window, 60 s off in fact, ends 20 s from now on this device.
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 20_000).toISOString(),
    } as never;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      void showColourSetOffer(offer, leaving, palettes, "p1");
      await settle();
      expect(buy().disabled).toBe(false);
      // Its timer runs early: the dialog shows unavailable, nothing armed.
      await vi.advanceTimersByTimeAsync(20_500);
      await settle();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-unavailable]")).not.toBeNull();
      expect(
        (dialog() as unknown as { priceEndTimer: unknown }).priceEndTimer,
      ).toBeNull();
      // Then a response says the server is 40 s behind this device: the
      // window is still open, for about 40 s more.
      noteServerDate(
        new Response(null, {
          headers: { Date: new Date(Date.now() - 40_000).toUTCString() },
        }),
      );
      await settle();
      expect(q("[data-offer-unavailable]")).toBeNull();
      expect(price()).toContain("80");
      expect(buy().disabled).toBe(false);
      // At the real end it is unavailable again.
      await vi.advanceTimersByTimeAsync(41_000);
      await settle();
      expect(buy().disabled).toBe(true);
      expect(q("[data-offer-unavailable]")).not.toBeNull();
    } finally {
      vi.useRealTimers();
      resetServerClock();
    }
  });

  it("closing the dialog clears its window timer", async () => {
    const leaving = {
      ...(pattern as object),
      availability: "rotation",
      availableUntil: new Date(Date.now() + 60_000).toISOString(),
    } as never;
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    const done = showColourSetOffer(offer, leaving, palettes, "p1");
    await settle();
    const timer = (dialog() as unknown as { priceEndTimer: unknown })
      .priceEndTimer;
    expect(timer).not.toBeNull();
    q("[data-offer-dismiss]").click();
    expect(await done).toBe("closed");
    expect(cleared).toHaveBeenCalledWith(timer);
    cleared.mockRestore();
  });

  it("price_changed re-prices instead of charging", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValueOnce({
      ok: false,
      code: "price_changed",
      amount: 90,
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    await settle();
    await settle();
    expect(price()).toContain("90");
    expect(document.querySelector("colour-set-offer-dialog")).not.toBeNull();
    vi.mocked(purchaseColourSet).mockResolvedValueOnce({ ok: true });
    buy().click();
    expect(await done).toBe("bought");
    expect(vi.mocked(purchaseColourSet).mock.calls[1][3]).toMatchObject({
      expectedAmount: 90,
    });
  });

  it("no thanks and the backdrop do nothing while the purchase is in flight", async () => {
    let respond!: (r: { ok: true }) => void;
    vi.mocked(purchaseColourSet).mockReturnValue(
      new Promise((r) => {
        respond = r;
      }),
    );
    let outcome: string | null = null;
    void showColourSetOffer(offer, pattern, palettes, "p1").then((o) => {
      outcome = o;
    });
    await settle();
    buy().click();
    await settle();
    const dismiss = q("[data-offer-dismiss]") as HTMLButtonElement;
    expect(dismiss.disabled).toBe(true);
    dismiss.click();
    (dialog().firstElementChild as HTMLElement).click();
    await settle();
    expect(outcome).toBeNull();
    expect(document.querySelector("colour-set-offer-dialog")).not.toBeNull();
    respond({ ok: true });
    await vi.waitFor(() => expect(outcome).toBe("bought"));
  });

  it("buy sends the price on screen, not one worked out at the click", async () => {
    // A 70% sale beats the offer: 2 × 30 = 60. It ends before the click,
    // with nothing re-rendering the dialog.
    const now = Date.now();
    const onSale = {
      ...(pattern as object),
      priceHard: 30,
      listPriceHard: 100,
      promotion: {
        kind: "flash",
        percentOff: 70,
        endsAt: new Date(now + 60_000).toISOString(),
      },
    } as never;
    vi.mocked(purchaseColourSet).mockResolvedValue({ ok: true });
    const done = showColourSetOffer(offer, onSale, palettes, "p1");
    await settle();
    expect(price()).toContain("60");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 120_000);
    try {
      buy().click();
      expect(await done).toBe("bought");
    } finally {
      clock.mockRestore();
    }
    expect(vi.mocked(purchaseColourSet).mock.calls[0][3]).toMatchObject({
      expectedAmount: 60,
    });
  });

  it("the price_changed quote stays with the selection that was sent", async () => {
    let respond!: (r: {
      ok: false;
      code: "price_changed";
      amount: number;
    }) => void;
    vi.mocked(purchaseColourSet).mockReturnValueOnce(
      new Promise((r) => {
        respond = r;
      }),
    );
    void showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    await settle();
    // The ticks are locked while the order is out.
    expect(tick("Cyan").disabled).toBe(true);
    tick("Cyan").click();
    await settle();
    expect(tick("Cyan").checked).toBe(true);
    respond({ ok: false, code: "price_changed", amount: 90 });
    await settle();
    await settle();
    expect(price()).toContain("90");
    tick("Cyan").click();
    await settle();
    // Blue alone: its own 40% price, not the quote for both.
    expect(price()).toContain("60");
    expect(price()).not.toContain("90");
  });

  it("price_changed re-reads the catalog, so every selection re-prices", async () => {
    // No amount in the refusal; the catalog now says 150 a colour.
    vi.mocked(purchaseColourSet).mockResolvedValueOnce({
      ok: false,
      code: "price_changed",
    });
    vi.mocked(reloadCosmetics).mockResolvedValue({
      patterns: { stripes: { ...(pattern as object), priceHard: 150 } },
    } as never);
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    await vi.waitFor(() => expect(price()).toContain("120"));
    expect(reloadCosmetics).toHaveBeenCalled();
    tick("Cyan").click();
    await settle();
    expect(price()).toContain("90");
    tick("Cyan").click();
    await settle();
    vi.mocked(purchaseColourSet).mockResolvedValueOnce({ ok: true });
    buy().click();
    expect(await done).toBe("bought");
    expect(vi.mocked(purchaseColourSet).mock.calls[1][3]).toMatchObject({
      expectedAmount: 120,
    });
  });

  it("a price_changed with no amount drops the earlier quote", async () => {
    vi.mocked(purchaseColourSet)
      .mockResolvedValueOnce({ ok: false, code: "price_changed", amount: 90 })
      .mockResolvedValueOnce({ ok: false, code: "price_changed" });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    await vi.waitFor(() => expect(price()).toContain("90"));
    await vi.waitFor(() => expect(buy().disabled).toBe(false));
    // The catalog now says 150 a colour: 2 × 150 at 60% off is 120.
    vi.mocked(reloadCosmetics).mockResolvedValue({
      patterns: { stripes: { ...(pattern as object), priceHard: 150 } },
    } as never);
    buy().click();
    await vi.waitFor(() => expect(price()).toContain("120"));
    await vi.waitFor(() => expect(buy().disabled).toBe(false));
    vi.mocked(purchaseColourSet).mockResolvedValueOnce({ ok: true });
    buy().click();
    expect(await done).toBe("bought");
    expect(vi.mocked(purchaseColourSet).mock.calls[2][3]).toMatchObject({
      expectedAmount: 120,
    });
  });

  it("cancelled for the same or an unknown session says so and stays open", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "cancelled",
    });
    vi.mocked(cancelledPurchaseKey).mockResolvedValue("store.purchase_failed");
    let outcome: string | null = null;
    void showColourSetOffer(offer, pattern, palettes, "p1").then((o) => {
      outcome = o;
    });
    await settle();
    buy().click();
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith("store.purchase_failed"),
    );
    await settle();
    expect(cancelledPurchaseKey).toHaveBeenCalledWith("p1");
    expect(outcome).toBeNull();
    expect(buy().disabled).toBe(false);
  });

  it("cancelled with no session asks for a sign-in and closes", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "cancelled",
    });
    vi.mocked(cancelledPurchaseKey).mockResolvedValue("store.login_required");
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("closed");
    expect(showInGameAlert).toHaveBeenCalledWith("store.login_required");
  });

  it("an unconfirmed purchase says so and reloads", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "unconfirmed",
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("bought");
    expect(showInGameAlert).toHaveBeenCalledWith(
      "store.colour_set.unconfirmed",
    );
  });

  it("a second prompt waits for one whose purchase is in flight", async () => {
    let respond!: (r: { ok: true }) => void;
    vi.mocked(purchaseColourSet).mockReturnValueOnce(
      new Promise((r) => {
        respond = r;
      }),
    );
    const first = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    await settle();
    const firstEl = dialog();
    let secondOpen = false;
    const second = showColourSetOffer(
      { ...offer, patternName: "camo" },
      pattern,
      palettes,
      "p1",
    ).then((o) => {
      secondOpen = true;
      return o;
    });
    await settle();
    expect(document.querySelectorAll("colour-set-offer-dialog")).toHaveLength(
      1,
    );
    expect(dialog()).toBe(firstEl);
    respond({ ok: true });
    expect(await first).toBe("bought");
    await vi.waitFor(() => expect(dialog()).not.toBe(firstEl));
    q("[data-offer-dismiss]").click();
    expect(await second).toBe("closed");
    expect(secondOpen).toBe(true);
  });

  it("a second prompt closes an idle one, which resolves closed", async () => {
    const first = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    void showColourSetOffer(offer, pattern, palettes, "p1");
    expect(await first).toBe("closed");
    await settle();
    expect(document.querySelectorAll("colour-set-offer-dialog")).toHaveLength(
      1,
    );
  });

  it("the panel scrolls rather than pushing the buttons off screen", async () => {
    void showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    const panel = q('[role="dialog"]');
    expect(panel.classList).toContain("overflow-y-auto");
    expect(panel.className).toContain("max-h-[90vh]");
  });

  it("is bound to the account that opened it", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "cancelled",
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    // Reloads for the account signed in now; nothing was bought.
    expect(await done).toBe("bought");
    expect(showInGameAlert).toHaveBeenCalledWith("store.account_changed");
    const stillWanted = vi.mocked(purchaseColourSet).mock.calls[0][4]!;
    expect(stillWanted()).toBe(true);
    vi.mocked(currentPublicId).mockReturnValueOnce("p2");
    expect(stillWanted()).toBe(false);
  });

  it("insufficient_balance says so and closes", async () => {
    vi.mocked(purchaseColourSet).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    const done = showColourSetOffer(offer, pattern, palettes, "p1");
    await settle();
    buy().click();
    expect(await done).toBe("closed");
    expect(showInGameAlert).toHaveBeenCalledWith(
      "store.colour_set.insufficient",
    );
  });
});

describe("offerColourSetAfterPurchase", () => {
  beforeEach(() => {
    vi.mocked(fetchColourSetOffers).mockReset();
  });
  afterEach(() => {
    document.querySelector("colour-set-offer-dialog")?.remove();
  });

  it("shows the open offer in the currency just paid", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      {
        ...offer,
        expiresAt: new Date(offer.expiresAt).toISOString(),
      },
    ]);
    void offerColourSetAfterPurchase(pattern, "hard", palettes, [], "p1");
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector("colour-set-offer-dialog")).not.toBeNull();
  });

  it("leaves out colours the player already owns", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      { ...offer, expiresAt: new Date(offer.expiresAt).toISOString() },
    ]);
    void offerColourSetAfterPurchase(
      pattern,
      "hard",
      palettes,
      ["pattern:stripes:Cyan"],
      "p1",
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('[data-offer-colour="Blue"]')).not.toBeNull();
    expect(document.querySelector('[data-offer-colour="Cyan"]')).toBeNull();
  });

  it("no prompt when the player owns every colour left", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      { ...offer, expiresAt: new Date(offer.expiresAt).toISOString() },
    ]);
    expect(
      await offerColourSetAfterPurchase(
        pattern,
        "hard",
        palettes,
        ["pattern:stripes:Blue", "pattern:stripes:Cyan"],
        "p1",
      ),
    ).toBe("closed");
    expect(document.querySelector("colour-set-offer-dialog")).toBeNull();
  });

  it("waits out a purchase in flight before saying there is no offer", async () => {
    let respond!: (r: { ok: true }) => void;
    vi.mocked(purchaseColourSet).mockReturnValueOnce(
      new Promise((r) => {
        respond = r;
      }),
    );
    const first = showColourSetOffer(
      { ...offer, patternName: "camo" },
      pattern,
      palettes,
      "p1",
    );
    await settle();
    buy().click();
    await settle();
    // A failed read, and a read with no offer for this pattern.
    vi.mocked(fetchColourSetOffers)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce([]);
    const outcomes: string[] = [];
    const lookups = [1, 2].map(() =>
      offerColourSetAfterPurchase(pattern, "hard", palettes, [], "p1").then(
        (o) => {
          outcomes.push(o);
          return o;
        },
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    await settle();
    expect(outcomes).toEqual([]);
    respond({ ok: true });
    expect(await first).toBe("bought");
    expect(await Promise.all(lookups)).toEqual(["closed", "closed"]);
  });

  it("shows nothing for another currency or no offer", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      { ...offer, expiresAt: new Date(offer.expiresAt).toISOString() },
    ]);
    expect(
      await offerColourSetAfterPurchase(pattern, "soft", palettes, [], "p1"),
    ).toBe("closed");
    vi.mocked(fetchColourSetOffers).mockResolvedValue(false);
    expect(
      await offerColourSetAfterPurchase(pattern, "hard", palettes, [], "p1"),
    ).toBe("closed");
    expect(document.querySelector("colour-set-offer-dialog")).toBeNull();
  });
});
