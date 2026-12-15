import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  purchaseCosmetic,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";

// POST /shop/purchase is the highest-traffic spend path (every single-cosmetic
// buy) and the only one that takes soft currency. It used to return a bare
// boolean and never read the response body, so the shared spend helper's
// `{reason: "insufficient_balance_debt", debt}` — a wallet left negative by a
// refund or chargeback — was indistinguishable from any other failure.
//
// Mirrors CosmeticPackPurchase.test.ts, which covers the same branches on the
// pack path.

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
  invalidateUserMe: vi.fn(),
  purchaseWithCurrency: vi.fn(),
}));

vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn().mockResolvedValue(true),
  showInGameConfirm: vi.fn().mockResolvedValue(true),
}));

const { getUserMe, invalidateUserMe, purchaseWithCurrency } =
  await import("../../src/client/Api");
const { showInGameAlert } = await import("../../src/client/InGameModal");

const translations = {
  "cosmetics.hard": "plutonium",
  "cosmetics.soft": "caps",
  "flags.pirate": "Jolly Roger",
  "store.login_required": "log in",
  "store.pack_debt": "debt {debt}",
  "store.already_owned": "already owned",
  "store.purchase_failed": "failed",
  "store.purchase_success": "bought {name}",
  "store.purchase_success_charged": "bought {name} for {amount} {currency}",
};

const pirateFlag: ResolvedCosmetic = {
  type: "flag",
  cosmetic: {
    name: "pirate",
    priceHard: 100,
    priceSoft: 400,
  },
  colorPalette: null,
  relationship: "purchasable",
  key: "flag:pirate",
} as unknown as ResolvedCosmetic;

function userWith(hard: number, soft: number) {
  return { player: { currency: { hard, soft }, flares: [] } } as never;
}

describe("purchaseCosmetic when the wallet is in debt", () => {
  let languageFixture: HTMLElement;
  let reloadMock: ReturnType<typeof vi.fn>;
  const originalLocation = window.location;

  beforeEach(() => {
    languageFixture = document.createElement("lang-selector");
    Object.assign(languageFixture, {
      translations,
      defaultTranslations: translations,
      currentLang: "en",
    });
    document.body.appendChild(languageFixture);
    reloadMock = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload: reloadMock },
    });
    vi.mocked(getUserMe).mockResolvedValue(userWith(500, 5000));
  });

  afterEach(() => {
    languageFixture.remove();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    vi.mocked(getUserMe).mockReset();
    vi.mocked(invalidateUserMe).mockReset();
    vi.mocked(purchaseWithCurrency).mockReset();
    vi.mocked(showInGameAlert).mockClear();
  });

  it("names the debt and its amount instead of a generic failure", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "debt",
      debt: "150",
    });

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith("debt 150");
    // Not the insufficient-currency dialog: topping up cannot clear a debt.
    expect(result).toBeUndefined();
    // Nothing was granted, so the page must not reload as if it had been.
    expect(reloadMock).not.toHaveBeenCalled();
    // The cached profile still holds the pre-chargeback balance, which the
    // store would otherwise keep rendering.
    expect(invalidateUserMe).toHaveBeenCalled();
  });

  // The debt case above asserts reload is NOT called, because nothing was
  // granted. This is the deliberate contrast: the grant already happened
  // server-side, so the stale ownership state must be reloaded.
  it("reloads on an already-owned refusal, unlike the debt case", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "already_owned",
    });

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith("already owned");
    // The bug: this refusal used to be told as "try again", which loops
    // forever because the retry 409s again.
    expect(showInGameAlert).not.toHaveBeenCalledWith("failed");
    expect(result).toBeUndefined();
    expect(invalidateUserMe).toHaveBeenCalled();
    expect(reloadMock).toHaveBeenCalledTimes(1);
    // The player must read the message before the page goes away, and the
    // cache must be dropped before the reload refills it.
    const alertOrder = vi.mocked(showInGameAlert).mock
      .invocationCallOrder[0] as number;
    const invalidateOrder = vi.mocked(invalidateUserMe).mock
      .invocationCallOrder[0] as number;
    const reloadOrder = reloadMock.mock.invocationCallOrder[0] as number;
    expect(alertOrder).toBeLessThan(invalidateOrder);
    expect(invalidateOrder).toBeLessThan(reloadOrder);
  });

  // Finding 1: this is the COMMON way a player in debt arrives. The API
  // serves a charged-back wallet as a negative balance, so the pre-check sees
  // it before any request is made — the server refusal above only happens
  // when the chargeback lands mid-session against a stale cache.
  it("explains the debt from a negative cached balance, before any request", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(-150, 5000));

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith("debt 150");
    // Never reaches the network, and never offers a top-up that cannot help.
    expect(purchaseWithCurrency).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });

  // Dropping the cache is not enough: the Store renders from the
  // userMeResponse broadcast, so without a re-dispatch it keeps showing the
  // balance the purchase was refused on.
  it("re-broadcasts the profile after a shortfall refusal", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(40, 5000));
    const broadcast = vi.fn();
    document.addEventListener("userMeResponse", broadcast);

    await purchaseCosmetic(pirateFlag, "hard");

    expect(broadcast).toHaveBeenCalled();
    document.removeEventListener("userMeResponse", broadcast);
  });

  it("re-broadcasts the profile after a debt refusal", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "debt",
      debt: "150",
    });
    const broadcast = vi.fn();
    document.addEventListener("userMeResponse", broadcast);

    await purchaseCosmetic(pirateFlag, "hard");

    expect(broadcast).toHaveBeenCalled();
    document.removeEventListener("userMeResponse", broadcast);
  });

  // The other half of the same 400. Being short IS fixed by topping up, so it
  // keeps the shortfall dialog — re-read after the refusal, since the balance
  // moved under a pre-check that passed.
  it("reports a shortfall when the balance moved after the pre-check", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(40, 5000));

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(result).toEqual({
      currency: "plutonium",
      shortfall: 60,
      item: "Jolly Roger",
      canTopUp: true,
    });
    expect(invalidateUserMe).toHaveBeenCalled();
    expect(showInGameAlert).not.toHaveBeenCalled();
  });

  // The button showed a lower price than the catalog now gives (a sale ended
  // between render and click): the pre-check and the re-read both judge the
  // shown price, so a re-read that covers it is not a shortfall of "1 more".
  it("judges the re-read against the shown price, not the current one", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(70, 5000));

    const result = await purchaseCosmetic(pirateFlag, "hard", undefined, 50);

    expect(result).toBeUndefined();
    expect(showInGameAlert).toHaveBeenCalledWith("failed");
  });

  // The button showed the sale price (150) and the sale has since ended (250
  // now). The shown price still decides whether to send, but a top-up is
  // quoted from the price now: topping up to the shown price would only end
  // in price_changed and another shortfall.
  const endedSaleFlag: ResolvedCosmetic = {
    ...pirateFlag,
    cosmetic: {
      name: "pirate",
      priceHard: 150,
      listPriceHard: 250,
      priceSoft: 400,
      promotion: {
        id: "1",
        name: "Flash",
        percentOff: 40,
        endsAt: new Date(Date.now() - 1000).toISOString(),
      },
    },
  } as unknown as ResolvedCosmetic;

  it("quotes the pre-check shortfall from the current price after a sale ends", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(100, 5000));

    const result = await purchaseCosmetic(
      endedSaleFlag,
      "hard",
      undefined,
      150,
    );

    expect(result).toMatchObject({ shortfall: 150, canTopUp: true });
    expect(purchaseWithCurrency).not.toHaveBeenCalled();
  });

  it("quotes the re-read shortfall from the current price after a sale ends", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(100, 5000));

    const result = await purchaseCosmetic(
      endedSaleFlag,
      "hard",
      undefined,
      150,
    );

    expect(result).toMatchObject({ shortfall: 150, canTopUp: true });
  });

  // Caps cannot be bought, so the dialog must not offer a top-up for them.
  it("does not offer a top-up for a soft-currency shortfall", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(500, 10));

    const result = await purchaseCosmetic(pirateFlag, "soft");

    expect(result).toMatchObject({
      currency: "caps",
      shortfall: 390,
      canTopUp: false,
    });
  });

  // The server refused on a balance the re-read still says covers the price.
  // There is no shortfall to quote, and "you need 1 more" would send them to
  // buy currency they already have for a purchase that would now succeed.
  it("does not invent a shortfall when the re-read covers the price", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(result).toBeUndefined();
    expect(showInGameAlert).toHaveBeenCalledWith("failed");
  });

  // Finding 1's other half: the chargeback landed mid-session, so the
  // pre-check ran on a cache that still showed a positive balance.
  it("explains the debt when the re-read comes back negative", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(userWith(-150, 5000));

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith("debt 150");
    expect(result).toBeUndefined();
  });

  // The boundary the debt pre-check must not swallow: an empty wallet is not
  // a debt. A `<= 0` slip would tell every broke player they are "0 in debt".
  it("offers the shortfall, not a debt message, on an empty wallet", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(0, 0));

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).not.toHaveBeenCalled();
    expect(result).toMatchObject({ shortfall: 100, canTopUp: true });
  });

  // A failed re-read leaves the real balance unknown; quoting the full price
  // would be a guess with a top-up button sized to it.
  it("reports a generic failure when the re-read fails", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    });
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(userWith(500, 5000))
      .mockResolvedValueOnce(false as never);

    const result = await purchaseCosmetic(pirateFlag, "hard");

    expect(result).toBeUndefined();
    expect(showInGameAlert).toHaveBeenCalledWith("failed");
  });

  it("still reports an unexplained failure generically", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "failed",
    });

    await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith("failed");
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("says what was charged when it isn't the price shown", async () => {
    // The card showed 100 plutonium; a flash slot turned over before the
    // request landed and the server charged the list price.
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: true,
      amount: 200,
    });

    await purchaseCosmetic(pirateFlag, "hard");

    expect(showInGameAlert).toHaveBeenCalledWith(
      "bought pirate for 200 plutonium",
    );
    expect(reloadMock).toHaveBeenCalled();
  });

  it("keeps the plain success message when the charge matches", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: true,
      amount: 400,
    });

    await purchaseCosmetic(pirateFlag, "soft");

    expect(showInGameAlert).toHaveBeenCalledWith("bought pirate");
  });

  it("still grants and reloads on success", async () => {
    vi.mocked(purchaseWithCurrency).mockResolvedValue({ ok: true });

    await purchaseCosmetic(pirateFlag, "hard");

    expect(purchaseWithCurrency).toHaveBeenCalledWith(
      "flag",
      "pirate",
      "hard",
      undefined,
      undefined,
      { expectedAmount: 100, platform: "web" },
      expect.any(Function),
      "flag:pirate",
    );
    expect(showInGameAlert).toHaveBeenCalledWith("bought pirate");
    expect(invalidateUserMe).toHaveBeenCalled();
    expect(reloadMock).toHaveBeenCalled();
  });
});
