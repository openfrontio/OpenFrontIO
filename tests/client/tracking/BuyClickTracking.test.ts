import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// buy_click (OPE-1077): one per buy button press, saying whether the buy was
// sent or what stopped it. Cash buys are covered with trackCheckout
// (CheckoutTracking.test.ts).

vi.mock("../../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/client/Api")>()),
  getUserMe: vi.fn(),
  invalidateUserMe: vi.fn(),
  purchaseWithCurrency: vi.fn(),
  purchaseCosmeticPack: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  session: true,
  signedOut: false,
  publicId: null as string | null,
}));
vi.mock("../../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/client/Auth")>()),
  userAuth: vi.fn(async () =>
    auth.session ? { jwt: "j", claims: {} } : false,
  ),
  knownSignedOut: vi.fn(() => auth.signedOut),
  currentPublicId: vi.fn(() => auth.publicId),
}));
vi.mock("../../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn().mockResolvedValue(true),
  showInGameConfirm: vi.fn().mockResolvedValue(true),
}));
const tracked = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("../../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/client/tracking/Analytics")
  >()),
  analytics: () => ({
    track: (e: Record<string, unknown>) => tracked.push(e),
  }),
}));

const { getUserMe, purchaseCosmeticPack, purchaseWithCurrency } =
  await import("../../../src/client/Api");
const { checkInPlacePurchase, purchaseCosmetic, purchaseCosmeticInPlace } =
  await import("../../../src/client/Cosmetics");
const { checkCardPurchase } =
  await import("../../../src/client/components/inventory/CardPurchase");

const STORM = {
  type: "cardBackground",
  cosmetic: { name: "bg_storm_front", priceHard: 320, priceSoft: 2000 },
  colorPalette: null,
  relationship: "purchasable",
  key: "cardBackground:bg_storm_front",
} as never;
const STRIPES_RED = {
  type: "pattern",
  cosmetic: { name: "stripes", priceHard: 100, priceSoft: 400 },
  colorPalette: { name: "red" },
  relationship: "purchasable",
  key: "pattern:stripes:red",
} as never;
const STARTER = {
  type: "cosmeticPack",
  cosmetic: {
    name: "starter",
    displayName: "Starter Pack",
    description: "",
    priceHard: 250,
    items: [],
  },
  colorPalette: null,
  relationship: "purchasable",
  key: "cosmeticPack:starter",
  packItems: [],
} as never;
const LOBBY = { kind: "join_lobby" } as const;

const me = (hard: number, soft = 0) =>
  ({
    player: { publicId: "p1", flares: [], currency: { hard, soft } },
  }) as never;
const clicks = () => tracked.filter((e) => e.event === "buy_click");

beforeEach(() => {
  tracked.length = 0;
  auth.session = true;
  auth.signedOut = false;
  auth.publicId = null;
  vi.mocked(getUserMe).mockReset();
  vi.mocked(purchaseWithCurrency).mockReset();
  vi.mocked(purchaseCosmeticPack).mockReset();
});
afterEach(() => vi.clearAllMocks());

describe("buy_click from an in-place buy", () => {
  it("sent, with the price the box showed", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    vi.mocked(purchaseWithCurrency).mockResolvedValue({ ok: true } as never);
    await purchaseCosmeticInPlace(STORM, "hard", LOBBY, undefined, "p1", 300);
    expect(clicks()).toEqual([
      {
        event: "buy_click",
        item: "cardBackground:bg_storm_front",
        placement: LOBBY,
        currency: "plutonium",
        price: 300,
        result: "sent",
      },
    ]);
  });

  it("short: insufficient, with the shortfall, nothing sent", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(100));
    await purchaseCosmeticInPlace(STORM, "hard", LOBBY);
    expect(clicks()).toEqual([
      expect.objectContaining({
        result: "insufficient",
        price: 320,
        shortfall: 220,
      }),
    ]);
    expect(purchaseWithCurrency).not.toHaveBeenCalled();
  });

  it("a refusal after the send adds no second press", async () => {
    vi.mocked(getUserMe)
      .mockResolvedValueOnce(me(500))
      .mockResolvedValue(me(100));
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "insufficient_balance",
    } as never);
    await purchaseCosmeticInPlace(STORM, "hard", LOBBY);
    expect(clicks().map((e) => e.result)).toEqual(["sent"]);
  });

  it("no session: signed_out; a session but no profile: unreachable", async () => {
    vi.mocked(getUserMe).mockResolvedValue(false);
    auth.session = false;
    await purchaseCosmeticInPlace(STORM, "soft", LOBBY);
    auth.session = true;
    await purchaseCosmeticInPlace(STORM, "soft", LOBBY);
    expect(clicks()).toEqual([
      expect.objectContaining({ result: "signed_out", currency: "caps" }),
      expect.objectContaining({ result: "unreachable", currency: "caps" }),
    ]);
  });

  it("another account than the one that opened the box: signed_out", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    await purchaseCosmeticInPlace(STORM, "hard", LOBBY, undefined, "p2");
    expect(clicks().map((e) => e.result)).toEqual(["signed_out"]);
  });

  it("in debt: debt", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(-50));
    await purchaseCosmeticInPlace(STORM, "hard", LOBBY);
    expect(clicks().map((e) => e.result)).toEqual(["debt"]);
  });
});

describe("buy_click from the tap check", () => {
  it("a tap it lets through is left to the confirm box's buy", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    await checkInPlacePurchase(STORM, "hard", LOBBY);
    expect(clicks()).toEqual([]);
  });

  it("a tap it stops: why, with its placement", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(100));
    await checkInPlacePurchase(STORM, "hard", LOBBY);
    vi.mocked(getUserMe).mockResolvedValue(false);
    auth.session = false;
    await checkInPlacePurchase(STORM, "hard", LOBBY);
    expect(clicks()).toEqual([
      {
        event: "buy_click",
        item: "cardBackground:bg_storm_front",
        placement: LOBBY,
        currency: "plutonium",
        price: 320,
        result: "insufficient",
        shortfall: 220,
      },
      expect.objectContaining({ result: "signed_out" }),
    ]);
  });
});

describe("buy_click from the Player card tab", () => {
  it("both reads another account's: one unreachable press", async () => {
    // The session is p2, but each profile read answers as p1.
    auth.publicId = "p2";
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    expect(await checkCardPurchase(STORM, "hard", () => {})).toEqual({
      ok: false,
    });
    expect(clicks()).toEqual([
      {
        event: "buy_click",
        item: "cardBackground:bg_storm_front",
        placement: { kind: "inventory", subTab: "card" },
        currency: "plutonium",
        price: 320,
        result: "unreachable",
      },
    ]);
  });
});

describe("buy_click from the Store", () => {
  it("sent, under the pattern's card, before its checkout", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    // A refusal that neither reloads nor retries.
    vi.mocked(purchaseWithCurrency).mockResolvedValue({
      ok: false,
      code: "debt",
      debt: "10",
    } as never);
    await purchaseCosmetic(STRIPES_RED, "hard");
    expect(clicks()).toEqual([
      {
        event: "buy_click",
        item: "pattern:stripes",
        currency: "plutonium",
        price: 100,
        result: "sent",
      },
    ]);
  });

  it("short: insufficient, with the shortfall", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(0, 150));
    await purchaseCosmetic(STRIPES_RED, "soft");
    expect(clicks()).toEqual([
      expect.objectContaining({
        result: "insufficient",
        currency: "caps",
        price: 400,
        shortfall: 250,
      }),
    ]);
    expect(purchaseWithCurrency).not.toHaveBeenCalled();
  });

  it("no profile: signed_out when known signed out, else unreachable", async () => {
    vi.mocked(getUserMe).mockResolvedValue(false);
    auth.signedOut = true;
    await purchaseCosmetic(STRIPES_RED, "hard");
    auth.signedOut = false;
    await purchaseCosmetic(STRIPES_RED, "hard");
    expect(clicks().map((e) => e.result)).toEqual([
      "signed_out",
      "unreachable",
    ]);
  });

  it("in debt: debt", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(-50));
    await purchaseCosmetic(STRIPES_RED, "hard");
    expect(clicks().map((e) => e.result)).toEqual(["debt"]);
  });

  it("a cosmetic pack: under its pack key", async () => {
    vi.mocked(getUserMe).mockResolvedValue(me(100));
    await purchaseCosmetic(STARTER, "hard");
    vi.mocked(getUserMe).mockResolvedValue(me(500));
    vi.mocked(purchaseCosmeticPack).mockResolvedValue({
      ok: false,
      code: "debt",
      debt: "10",
    } as never);
    await purchaseCosmetic(STARTER, "hard", undefined, 240);
    expect(clicks()).toEqual([
      expect.objectContaining({
        item: "cosmeticPack:starter",
        result: "insufficient",
        price: 250,
        shortfall: 150,
      }),
      expect.objectContaining({
        item: "cosmeticPack:starter",
        result: "sent",
        price: 240,
      }),
    ]);
  });
});
