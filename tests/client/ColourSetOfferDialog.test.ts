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
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn().mockResolvedValue(true),
  showInGameConfirm: vi.fn().mockResolvedValue(true),
}));

const { purchaseColourSet, fetchColourSetOffers } =
  await import("../../src/client/Api");
const { showInGameAlert } = await import("../../src/client/InGameModal");
const { currentPublicId } = await import("../../src/client/Auth");
const { showColourSetOffer, offerColourSetAfterPurchase } =
  await import("../../src/client/components/ColourSetOfferDialog");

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
