import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Api", () => ({
  changeSubscriptionTier: vi.fn(),
  getApiBase: vi.fn(() => "https://api.test"),
  getUserMe: vi.fn(async () => false),
  invalidateUserMe: vi.fn(),
  purchaseCosmeticPack: vi.fn(),
  purchaseWithCurrency: vi.fn(),
}));

vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => true),
  showInGameConfirm: vi.fn(async () => true),
}));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: vi.fn((key: string) => key),
}));

vi.mock("../../src/client/Payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Payments")>()),
  startPlayPurchase: vi.fn(),
  startPurchase: vi.fn(async () => ({ outcome: "redirecting" })),
}));

vi.mock("../../src/client/Auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/Auth")>();
  return {
    ...actual,
    googleSignInInPlace: vi.fn(async () => true),
    // The real ones unless a test says otherwise.
    userAuth: vi.fn(actual.userAuth),
    sessionUncertain: vi.fn(actual.sessionUncertain),
  };
});

// The S1 switch, mocked so both settings can be exercised in one run. The
// default export value (false, blocked) is asserted separately.
const policy = vi.hoisted(() => ({ STEAM_TIER_CHANGE_IN_APP: false }));
vi.mock("../../src/client/SubscriptionPolicy", () => ({
  get STEAM_TIER_CHANGE_IN_APP() {
    return policy.STEAM_TIER_CHANGE_IN_APP;
  },
}));

vi.stubGlobal(
  "fetch",
  vi.fn(async () => {
    throw new TypeError("fetch failed");
  }),
);

import type {
  Cosmetics,
  Pack,
  Pattern,
} from "@openfront/shared/CosmeticSchemas";
import {
  changeSubscriptionTier,
  getUserMe,
  invalidateUserMe,
} from "../../src/client/Api";
import {
  googleSignInInPlace,
  sessionUncertain,
  userAuth,
} from "../../src/client/Auth";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";
import { purchaseCosmetic, resolveCosmetics } from "../../src/client/Cosmetics";
import {
  showInGameAlert,
  showInGameConfirm,
} from "../../src/client/InGameModal";
import { startPlayPurchase, startPurchase } from "../../src/client/Payments";

const startPurchaseMock = startPurchase as unknown as ReturnType<typeof vi.fn>;
const alertMock = showInGameAlert as unknown as ReturnType<typeof vi.fn>;
const getUserMeMock = getUserMe as unknown as ReturnType<typeof vi.fn>;
const confirmMock = showInGameConfirm as unknown as ReturnType<typeof vi.fn>;
const changeTierMock = changeSubscriptionTier as unknown as ReturnType<
  typeof vi.fn
>;

// A Steam-only currency pack: it is sold on Steam, so it has no Stripe
// product block at all. `product` is nullable in the schema precisely for it.
const STEAM_ONLY_PACK = {
  name: "starter_pack",
  product: null,
  rarity: "common",
} as unknown as Pack;

const STRIPE_PACK = {
  name: "starter_pack",
  product: { productId: "prod_1", priceId: "price_1", price: "$4.99" },
  rarity: "common",
} as unknown as Pack;

function resolved(over: Partial<ResolvedCosmetic>): ResolvedCosmetic {
  return {
    type: "pack",
    cosmetic: STEAM_ONLY_PACK,
    colorPalette: null,
    relationship: "purchasable",
    key: "pack:starter_pack",
    ...over,
  } as ResolvedCosmetic;
}

beforeEach(() => {
  vi.clearAllMocks();
  startPurchaseMock.mockResolvedValue({ outcome: "redirecting" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveCosmetics: currency packs no longer gate on the Stripe product", () => {
  // OPE-231 bug 1: `pack.product ? "purchasable" : "blocked"` rendered every
  // Steam-only pack as blocked, so its buy button never appeared.
  it("marks a Steam-only pack (product: null) purchasable", () => {
    const cosmetics = {
      patterns: {},
      flags: {},
      colorPalettes: {},
      currencyPacks: { starter_pack: STEAM_ONLY_PACK },
    } as unknown as Cosmetics;

    const items = resolveCosmetics(cosmetics, false, null);
    const pack = items.find((i) => i.key === "pack:starter_pack");

    expect(pack).toBeDefined();
    expect(pack!.relationship).toBe("purchasable");
  });

  it("still marks a Stripe-backed pack purchasable", () => {
    const cosmetics = {
      patterns: {},
      flags: {},
      colorPalettes: {},
      currencyPacks: { starter_pack: STRIPE_PACK },
    } as unknown as Cosmetics;

    const pack = resolveCosmetics(cosmetics, false, null).find(
      (i) => i.key === "pack:starter_pack",
    );
    expect(pack!.relationship).toBe("purchasable");
  });
});

describe("purchaseCosmetic dollar path", () => {
  // OPE-231 bug 2: the dollar path early-returned store.checkout_failed for
  // any listing without a Stripe product, which is every Steam-only one.
  it("buys a Steam-only currency pack by NAME instead of failing", async () => {
    await purchaseCosmetic(resolved({}), "dollar");

    expect(startPurchaseMock).toHaveBeenCalledWith({
      kind: "currency_pack",
      packName: "starter_pack",
    });
    expect(alertMock).not.toHaveBeenCalled();
  });

  it("buys a subscription tier by name", async () => {
    await purchaseCosmetic(
      resolved({
        type: "subscription",
        cosmetic: { name: "supporter", priceMonthly: 5 } as any,
        key: "subscription:supporter",
      }),
      "dollar",
    );

    expect(startPurchaseMock).toHaveBeenCalledWith({
      kind: "subscription_tier",
      tierName: "supporter",
    });
  });

  // Phase 9 (OPE-230). A subscriber picking a DIFFERENT tier: on Stripe the
  // change is an in-place reprice (change-tier); on Steam there is no such
  // thing — the change is a fresh checkout for the new tier, whose approval
  // makes Steam disable the old agreement. Nothing is cancelled first.
  describe("changing tier as an existing subscriber", () => {
    const warlord = () =>
      resolved({
        type: "subscription",
        cosmetic: { name: "warlord", priceMonthly: 10 } as any,
        key: "subscription:warlord",
      });

    function subscribedOn(provider: "stripe" | "steam") {
      getUserMeMock.mockResolvedValue({
        player: {
          subscription: {
            tier: "vanguard",
            status: "active",
            provider,
            cancelAtPeriodEnd: false,
            currentPeriodEnd: null,
          },
        },
      });
    }

    it("at launch (S1 blocked) a Steam subscriber is refused before any confirm or checkout", async () => {
      policy.STEAM_TIER_CHANGE_IN_APP = false;
      subscribedOn("steam");
      await purchaseCosmetic(warlord(), "dollar");
      expect(confirmMock).not.toHaveBeenCalled();
      expect(startPurchaseMock).not.toHaveBeenCalled();
      expect(changeTierMock).not.toHaveBeenCalled();
      expect(alertMock).toHaveBeenCalledWith(
        "store.tier_change_unavailable_steam",
      );
    });

    /** The desktop shell with its Steam bridge: the device that can check
     *  out on the Steam rail. */
    function installSteamShell() {
      (window as unknown as { openfrontDesktop?: unknown }).openfrontDesktop = {
        steam: {},
      };
    }

    afterEach(() => {
      delete (window as unknown as { openfrontDesktop?: unknown })
        .openfrontDesktop;
    });

    it("a Steam-billed subscriber in a plain browser is refused before the confirm — no Stripe checkout is minted", async () => {
      // `provider` is an account fact; the rail is a device fact. Without
      // the shell, startPurchase would pick Stripe and the server would 409
      // at gate 1 with a stranded row.
      policy.STEAM_TIER_CHANGE_IN_APP = true;
      subscribedOn("steam");
      await purchaseCosmetic(warlord(), "dollar");
      expect(confirmMock).not.toHaveBeenCalled();
      expect(startPurchaseMock).not.toHaveBeenCalled();
      expect(changeTierMock).not.toHaveBeenCalled();
      expect(alertMock).toHaveBeenCalledWith(
        "store.tier_change_steam_needs_desktop",
      );
    });

    it("with S1 enabled, a Steam subscriber in the desktop shell goes through a fresh checkout, never change-tier", async () => {
      policy.STEAM_TIER_CHANGE_IN_APP = true;
      installSteamShell();
      subscribedOn("steam");
      startPurchaseMock.mockResolvedValue({ outcome: "completed" });
      await purchaseCosmetic(warlord(), "dollar");
      // The confirm never promises proration on Steam — full price now, the
      // rest of the month forfeited.
      expect(confirmMock).toHaveBeenCalledWith(
        "store.confirm_tier_change_steam",
        expect.anything(),
      );
      expect(startPurchaseMock).toHaveBeenCalledWith({
        kind: "subscription_tier",
        tierName: "warlord",
      });
      expect(changeTierMock).not.toHaveBeenCalled();
      expect(alertMock).toHaveBeenCalledWith("store.change_tier_success_steam");
    });

    it("a Stripe subscriber in a browser still reprices in place", async () => {
      subscribedOn("stripe");
      changeTierMock.mockResolvedValue(true);
      await purchaseCosmetic(warlord(), "dollar");
      expect(confirmMock).toHaveBeenCalledWith(
        "store.confirm_upgrade",
        expect.anything(),
      );
      expect(changeTierMock).toHaveBeenCalledWith("warlord");
      expect(startPurchaseMock).not.toHaveBeenCalled();
    });

    it("the tier already held is refused before any call, on either rail", async () => {
      policy.STEAM_TIER_CHANGE_IN_APP = true;
      subscribedOn("steam");
      await purchaseCosmetic(
        resolved({
          type: "subscription",
          cosmetic: { name: "vanguard", priceMonthly: 5 } as any,
          key: "subscription:vanguard",
        }),
        "dollar",
      );
      expect(startPurchaseMock).not.toHaveBeenCalled();
      expect(changeTierMock).not.toHaveBeenCalled();
      expect(alertMock).toHaveBeenCalledWith("store.already_subscribed");
    });
  });

  // Direct dollar purchases of cosmetics/flares are deleted: real money only
  // buys plutonium (or a subscription), everything else is currency-priced.
  // Only a stale cached cosmetics.json still carrying a product block can
  // route "dollar" here — it must fail, never start a checkout.
  it("refuses a dollar purchase for a cosmetic even when it carries a product", async () => {
    const pattern = {
      name: "camo",
      product: { productId: "prod_p", priceId: "price_p", price: "$1.99" },
      rarity: "common",
    } as unknown as Pattern;

    await purchaseCosmetic(
      resolved({
        type: "pattern",
        cosmetic: pattern,
        colorPalette: { name: "blue" } as any,
        key: "pattern:camo",
      }),
      "dollar",
    );

    expect(alertMock).toHaveBeenCalledWith("store.checkout_failed");
    expect(startPurchaseMock).not.toHaveBeenCalled();
  });

  it("refuses a dollar purchase for a cosmetic with no Stripe price", async () => {
    await purchaseCosmetic(
      resolved({
        type: "pattern",
        cosmetic: { name: "camo", product: null, rarity: "common" } as any,
        key: "pattern:camo",
      }),
      "dollar",
    );

    expect(alertMock).toHaveBeenCalledWith("store.checkout_failed");
    expect(startPurchaseMock).not.toHaveBeenCalled();
  });
});

describe("purchaseCosmetic dollar path: settling a Steam overlay purchase", () => {
  it("says nothing while a redirect is under way", async () => {
    startPurchaseMock.mockResolvedValue({ outcome: "redirecting" });
    await purchaseCosmetic(resolved({}), "dollar");
    expect(alertMock).not.toHaveBeenCalled();
  });

  it("confirms a completed pack purchase", async () => {
    startPurchaseMock.mockResolvedValue({ outcome: "completed" });
    await purchaseCosmetic(resolved({}), "dollar");
    expect(alertMock).toHaveBeenCalledWith(
      "store.currency_pack_purchase_success",
    );
  });

  it("tells the player nothing was charged when they cancelled", async () => {
    startPurchaseMock.mockResolvedValue({ outcome: "cancelled" });
    await purchaseCosmetic(resolved({}), "dollar");
    expect(alertMock).toHaveBeenCalledWith("store.steam_overlay_cancelled");
  });

  // invalidateUserMe() only drops the cache. On the overlay path the page
  // never navigates, so without a fetch AND a broadcast an open StoreModal
  // keeps rendering the balance it had before the purchase settled.
  it("refetches and broadcasts the profile after a completed purchase", async () => {
    const fresh = { player: { currency: { hard: 500 } } };
    vi.mocked(getUserMe).mockResolvedValue(fresh as never);
    startPurchaseMock.mockResolvedValue({ outcome: "completed" });
    const seen: unknown[] = [];
    const onEvent = (e: Event) => seen.push((e as CustomEvent).detail);
    document.addEventListener("userMeResponse", onEvent);

    await purchaseCosmetic(resolved({}), "dollar");

    document.removeEventListener("userMeResponse", onEvent);
    expect(invalidateUserMe).toHaveBeenCalled();
    expect(seen).toEqual([fresh]);
  });

  // getUserMe returns false on ANY error, not just auth. Broadcasting that
  // would flip the app to its logged-out UI right after a purchase succeeded.
  it("does not broadcast a failed profile read", async () => {
    vi.mocked(getUserMe).mockResolvedValue(false as never);
    startPurchaseMock.mockResolvedValue({ outcome: "completed" });
    const seen: unknown[] = [];
    const onEvent = (e: Event) => seen.push((e as CustomEvent).detail);
    document.addEventListener("userMeResponse", onEvent);

    await purchaseCosmetic(resolved({}), "dollar");

    document.removeEventListener("userMeResponse", onEvent);
    expect(seen).toEqual([]);
  });

  it("after a refusal that needs it, shows the message and then refreshes the account once", async () => {
    const fresh = { player: { flares: ["flag:pirate"] } };
    getUserMeMock.mockResolvedValue(fresh);
    startPurchaseMock.mockResolvedValue({
      outcome: "error",
      message: "store.starter_pack_item_owned",
      refetchCatalog: false,
      refreshAccount: true,
    });
    const order: unknown[] = [];
    alertMock.mockImplementationOnce(async (message: string) => {
      order.push(message);
      return true;
    });
    const onEvent = (e: Event) => order.push((e as CustomEvent).detail);
    document.addEventListener("userMeResponse", onEvent);

    await purchaseCosmetic(resolved({}), "dollar");

    document.removeEventListener("userMeResponse", onEvent);
    expect(order).toEqual(["store.starter_pack_item_owned", fresh]);
    expect(startPurchaseMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a starter pack", { items: [] }, "store.starter_pack_purchase_success"],
    ["a currency pack", {}, "store.currency_pack_purchase_success"],
  ])(
    "names %s after a purchase completed in the Steam overlay",
    async (_, extra, message) => {
      startPurchaseMock.mockResolvedValue({ outcome: "completed" });
      await purchaseCosmetic(
        resolved({ cosmetic: { ...STEAM_ONLY_PACK, ...extra } as never }),
        "dollar",
      );
      expect(alertMock.mock.calls).toEqual([[message]]);
    },
  );

  it("shows a checkout error's own message", async () => {
    startPurchaseMock.mockResolvedValue({
      outcome: "error",
      message: "You already subscribe through Stripe.",
      refetchCatalog: false,
    });
    await purchaseCosmetic(resolved({}), "dollar");
    expect(alertMock).toHaveBeenCalledWith(
      "You already subscribe through Stripe.",
    );
  });
});

// The Android app: a currency pack is a Play product, and no subscription is
// sold at all.
describe("purchaseCosmetic in the Android app", () => {
  const startPlayPurchaseMock = vi.mocked(startPlayPurchase);
  const PLAY_PACK = {
    ...STRIPE_PACK,
    googleProductId: "plutonium_1000",
  } as unknown as Pack;

  function installAndroid(bridge: boolean) {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      shell: { platform: "android" },
      ...(bridge
        ? {
            playBilling: {
              products: async () => ({ status: "ok", products: [] }),
              purchase: async () => ({ status: "cancelled" }),
              unconsumed: async () => ({ status: "ok", purchaseTokens: [] }),
            },
          }
        : {}),
    };
  }

  const signInMock = vi.mocked(googleSignInInPlace);
  // A guest has a player but no login; a signed-in player has one.
  const GUEST = { player: { publicId: "guest" } };
  const SIGNED_IN = {
    player: { publicId: "player" },
    user: { discord: { id: "1" } },
  };

  beforeEach(() => {
    getUserMeMock.mockResolvedValue(SIGNED_IN);
    signInMock.mockResolvedValue(true);
  });

  afterEach(() => {
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  it("buys a pack through Play, never a checkout", async () => {
    installAndroid(true);
    startPlayPurchaseMock.mockResolvedValue({ outcome: "completed" });

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(startPlayPurchaseMock).toHaveBeenCalledWith("plutonium_1000", {
      item: `pack:${PLAY_PACK.name}`,
      placement: undefined,
    });
    expect(startPurchaseMock).not.toHaveBeenCalled();
    expect(alertMock).toHaveBeenCalledWith(
      "store.currency_pack_purchase_success",
    );
    expect(invalidateUserMe).toHaveBeenCalled();
  });

  it("buys straight away for a signed-in player", async () => {
    installAndroid(true);
    startPlayPurchaseMock.mockResolvedValue({ outcome: "completed" });

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(signInMock).not.toHaveBeenCalled();
    expect(startPlayPurchaseMock).toHaveBeenCalledTimes(1);
  });

  // OPE-1228: Play gives the server no buyer email, so a guest's pack would
  // be lost with the app's data.
  it.each([
    ["a guest", GUEST],
    ["a signed-out player", false],
  ])("signs %s in with Google first, then buys on Play", async (_label, me) => {
    installAndroid(true);
    getUserMeMock.mockResolvedValue(me);
    if (me === false) {
      // Signed out for sure: no session, and not for want of an answer.
      vi.mocked(userAuth).mockResolvedValueOnce(false);
      vi.mocked(sessionUncertain).mockReturnValueOnce(false);
    }
    signInMock.mockImplementation(async () => {
      expect(startPlayPurchaseMock).not.toHaveBeenCalled();
      return true;
    });
    startPlayPurchaseMock.mockResolvedValue({ outcome: "completed" });

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(signInMock).toHaveBeenCalledTimes(1);
    expect(startPlayPurchaseMock).toHaveBeenCalledWith("plutonium_1000", {
      item: `pack:${PLAY_PACK.name}`,
      placement: undefined,
    });
    expect(alertMock).toHaveBeenCalledWith(
      "store.currency_pack_purchase_success",
    );
  });

  it("opens no Play sheet and says nothing when the guest doesn't sign in", async () => {
    installAndroid(true);
    getUserMeMock.mockResolvedValue(GUEST);
    signInMock.mockResolvedValue(false);

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(signInMock).toHaveBeenCalledTimes(1);
    expect(startPlayPurchaseMock).not.toHaveBeenCalled();
    expect(startPurchaseMock).not.toHaveBeenCalled();
    expect(alertMock).not.toHaveBeenCalled();
  });

  it.each([
    ["live", { jwt: "j", claims: {} }],
    ["uncertain", false],
  ])(
    "never signs in when the profile didn't load and the session is %s",
    async (_label, session) => {
      // A failed /users/@me read caches false too. A session that may be a
      // login is not a guest, so swapping it for Google's could credit the
      // pack to another account. A second failed read buys nothing, even
      // if Play's own read would have found the guest.
      installAndroid(true);
      getUserMeMock
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValue(GUEST);
      vi.mocked(userAuth).mockResolvedValueOnce(session as never);
      // Asked only when there is no session: a refresh with no answer.
      if (session === false)
        vi.mocked(sessionUncertain).mockReturnValueOnce(true);

      await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

      expect(signInMock).not.toHaveBeenCalled();
      expect(startPlayPurchaseMock).not.toHaveBeenCalled();
      expect(alertMock).toHaveBeenCalledWith("common.backend_unreachable");
    },
  );

  it("signs in a guest whose profile loads on the second read", async () => {
    installAndroid(true);
    getUserMeMock.mockResolvedValueOnce(false).mockResolvedValue(GUEST);
    vi.mocked(userAuth).mockResolvedValueOnce({
      jwt: "j",
      claims: {},
    } as never);
    startPlayPurchaseMock.mockResolvedValue({ outcome: "completed" });

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(signInMock).toHaveBeenCalledTimes(1);
    expect(startPlayPurchaseMock).toHaveBeenCalledTimes(1);
  });

  it("leaves a guest's checkout on the web as it was", async () => {
    getUserMeMock.mockResolvedValue(GUEST);

    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");

    expect(signInMock).not.toHaveBeenCalled();
    expect(startPlayPurchaseMock).not.toHaveBeenCalled();
    expect(startPurchaseMock).toHaveBeenCalledWith({
      kind: "currency_pack",
      packName: PLAY_PACK.name,
    });
  });

  it("shows the message a pending Play purchase carries", async () => {
    installAndroid(true);
    startPlayPurchaseMock.mockResolvedValue({
      outcome: "pending",
      message: "store.play_purchase_retry",
    });
    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");
    expect(alertMock).toHaveBeenCalledWith("store.play_purchase_retry");
  });

  it("says nothing when the player closed Play's sheet", async () => {
    installAndroid(true);
    startPlayPurchaseMock.mockResolvedValue({
      outcome: "cancelled",
      quiet: true,
    });
    await purchaseCosmetic(resolved({ cosmetic: PLAY_PACK }), "dollar");
    expect(alertMock).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "starts nothing for a subscription (bridge: %s)",
    async (bridge) => {
      installAndroid(bridge);
      await purchaseCosmetic(
        resolved({
          type: "subscription",
          cosmetic: { name: "supporter", priceMonthly: 5 } as any,
          key: "subscription:supporter",
        }),
        "dollar",
      );
      expect(startPurchaseMock).not.toHaveBeenCalled();
      expect(startPlayPurchaseMock).not.toHaveBeenCalled();
      expect(changeTierMock).not.toHaveBeenCalled();
      expect(alertMock).not.toHaveBeenCalled();
    },
  );
});
