// @vitest-environment jsdom
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics, StarterPack } from "@openfront/shared/CosmeticSchemas";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { starterPackView } from "../../src/client/StarterPack";

vi.mock("../../src/client/Payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Payments")>()),
  paymentsProvider: vi.fn(() => "stripe"),
}));

const { paymentsProvider } = await import("../../src/client/Payments");

const flag = {
  type: "flag",
  name: "pirate",
  url: "pirate.png",
  affiliateCode: null,
  product: null,
  priceHard: 100,
  rarity: "common",
};
const skin = {
  type: "skin",
  name: "ember",
  url: "ember.png",
  affiliateCode: null,
  product: null,
  priceHard: 100,
  rarity: "common",
};

const pack = {
  name: "starter_pack",
  displayName: "Starter Pack",
  rarity: "common",
  currency: "hard",
  amount: 500,
  bonusAmount: 0,
  product: { productId: "p", priceId: "q", price: "$4.99" },
  affiliateCode: null,
  items: [
    { type: "flag", name: "pirate" },
    { type: "skin", name: "ember" },
  ],
} as unknown as StarterPack;

function catalogue(
  starterPacks: Record<string, StarterPack> = { starter_pack: pack },
): Cosmetics {
  return {
    patterns: {},
    flags: { pirate: flag },
    skins: { ember: skin },
    colorPalettes: {},
    starterPacks,
  } as unknown as Cosmetics;
}

function userWith(flares: string[]): UserMeResponse {
  return {
    user: {},
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    player: {
      publicId: "test",
      flares,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
    },
  } as unknown as UserMeResponse;
}

describe("starterPackView", () => {
  beforeEach(() => {
    vi.mocked(paymentsProvider).mockReturnValue("stripe");
  });

  test.each([
    ["signed out", false as const],
    ["owns nothing", userWith([])],
  ])("%s: buyable", (_, userMe) => {
    const view = starterPackView(catalogue(), userMe, null);
    expect(view?.state).toBe("buyable");
    expect(view?.items).toHaveLength(2);
    expect(view?.ownedItems).toEqual([]);
    expect(view?.resolved).toMatchObject({
      type: "pack",
      key: "pack:starter_pack",
      relationship: "purchasable",
    });
  });

  test("owns one item: blocked, with that item in ownedItems", () => {
    const view = starterPackView(catalogue(), userWith(["flag:pirate"]), null);
    expect(view?.state).toBe("blocked");
    expect(view?.resolved.relationship).toBe("blocked");
    expect(view?.ownedItems.map((r) => r.key)).toEqual(["flag:pirate"]);
  });

  test("owns every item: owned", () => {
    const view = starterPackView(
      catalogue(),
      userWith(["flag:pirate", "skin:ember"]),
      null,
    );
    expect(view?.state).toBe("owned");
    expect(view?.resolved.relationship).toBe("owned");
    expect(view?.ownedItems).toHaveLength(2);
  });

  test("null when an item is missing from the catalogue", () => {
    const cosmetics = { ...catalogue(), skins: {} } as Cosmetics;
    expect(starterPackView(cosmetics, userWith([]), null)).toBeNull();
  });

  test("skips a pack with a missing item and shows the next", () => {
    const broken = {
      ...pack,
      name: "broken",
      items: [{ type: "flag", name: "gone" }],
    } as StarterPack;
    const view = starterPackView(
      catalogue({ broken, starter_pack: pack }),
      userWith([]),
      null,
    );
    expect(view?.pack.name).toBe("starter_pack");
  });

  test("prefers a blocked pack over an owned one", () => {
    const other = { ...pack, name: "other", items: [pack.items[0]] };
    const view = starterPackView(
      catalogue({ other, starter_pack: pack }),
      userWith(["flag:pirate"]),
      null,
    );
    // "other" is fully owned; "starter_pack" is blocked, which ranks higher.
    expect(view?.pack.name).toBe("starter_pack");
    expect(view?.state).toBe("blocked");
  });

  test("prefers a buyable pack over a blocked and an owned one", () => {
    const owned = { ...pack, name: "owned", items: [pack.items[0]] };
    const buyable = { ...pack, name: "buyable", items: [pack.items[1]] };
    const view = starterPackView(
      catalogue({ owned, starter_pack: pack, buyable }),
      userWith(["flag:pirate"]),
      null,
    );
    expect(view?.pack.name).toBe("buyable");
    expect(view?.state).toBe("buyable");
  });

  test("a wildcard flare counts as owning the item", () => {
    const view = starterPackView(catalogue(), userWith(["flag:*"]), null);
    expect(view?.state).toBe("blocked");
    expect(view?.ownedItems.map((r) => r.key)).toEqual(["flag:pirate"]);
  });

  test("a pack with no product can't be bought, so the next one shows", () => {
    const unpriced = { ...pack, name: "unpriced", product: null };
    expect(
      starterPackView(catalogue({ unpriced }), userWith([]), null),
    ).toBeNull();
    const view = starterPackView(
      catalogue({ unpriced, starter_pack: pack }),
      userWith([]),
      null,
    );
    expect(view?.pack.name).toBe("starter_pack");
  });

  test("null in affiliate mode", () => {
    expect(starterPackView(catalogue(), userWith([]), "abc")).toBeNull();
  });

  test("null without a catalogue or a starterPacks record", () => {
    expect(starterPackView(null, userWith([]), null)).toBeNull();
    expect(
      starterPackView(
        { ...catalogue(), starterPacks: undefined } as Cosmetics,
        userWith([]),
        null,
      ),
    ).toBeNull();
  });

  test.each(["google", "none"] as const)("null on the %s payment rail", (r) => {
    vi.mocked(paymentsProvider).mockReturnValue(r);
    expect(starterPackView(catalogue(), userWith([]), null)).toBeNull();
  });

  test.each(["stripe", "steam"] as const)(
    "shown on the %s payment rail",
    (r) => {
      vi.mocked(paymentsProvider).mockReturnValue(r);
      expect(starterPackView(catalogue(), userWith([]), null)).not.toBeNull();
    },
  );
});
