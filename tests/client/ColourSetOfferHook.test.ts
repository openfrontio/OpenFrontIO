import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  purchaseCosmetic,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";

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
vi.mock("../../src/client/components/ColourSetOfferDialog", () => ({
  offerColourSetAfterPurchase: vi.fn().mockResolvedValue("closed"),
}));

const { getUserMe, invalidateUserMe, purchaseWithCurrency } =
  await import("../../src/client/Api");
const { offerColourSetAfterPurchase } =
  await import("../../src/client/components/ColourSetOfferDialog");

const blue: ResolvedCosmetic = {
  type: "pattern",
  cosmetic: {
    name: "stripes",
    pattern: "AAAAAA",
    product: null,
    priceHard: 100,
    rarity: "rare",
  } as never,
  colorPalette: { name: "Blue", primaryColor: "#00f", secondaryColor: "#000" },
  relationship: "purchasable",
  key: "pattern:stripes:Blue",
};

function userWith(flares: string[]) {
  return {
    player: { publicId: "p1", currency: { hard: 1000, soft: 0 }, flares },
  } as never;
}

describe("purchaseCosmetic offers the rest of the colours", () => {
  const originalLocation = window.location;
  const reload = vi.fn();
  beforeEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload },
    });
    vi.mocked(purchaseWithCurrency).mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    vi.mocked(offerColourSetAfterPurchase).mockClear();
    reload.mockClear();
  });

  it("after the first colour of a pattern", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(["flag:x"]));
    await purchaseCosmetic(blue, "hard");
    expect(offerColourSetAfterPurchase).toHaveBeenCalledWith(
      expect.objectContaining({ name: "stripes" }),
      "hard",
      expect.any(Object),
      // What the player owned, with the colour just bought.
      ["flag:x", "pattern:stripes:Blue"],
      "p1",
    );
    // The page reloads only once the offer is done with.
    expect(reload).toHaveBeenCalled();
  });

  it("drops the profile before the offer loads", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(["flag:x"]));
    vi.mocked(invalidateUserMe).mockClear();
    let droppedFirst = false;
    vi.mocked(offerColourSetAfterPurchase).mockImplementationOnce(async () => {
      droppedFirst = vi.mocked(invalidateUserMe).mock.calls.length > 0;
      return "closed";
    });
    await purchaseCosmetic(blue, "hard");
    expect(droppedFirst).toBe(true);
  });

  it("not after a second colour", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith(["pattern:stripes:Amber"]));
    await purchaseCosmetic(blue, "hard");
    expect(offerColourSetAfterPurchase).not.toHaveBeenCalled();
  });

  it("not for a flag", async () => {
    vi.mocked(getUserMe).mockResolvedValue(userWith([]));
    await purchaseCosmetic(
      { ...blue, type: "flag", colorPalette: null, key: "flag:stripes" },
      "hard",
    );
    expect(offerColourSetAfterPurchase).not.toHaveBeenCalled();
  });
});
