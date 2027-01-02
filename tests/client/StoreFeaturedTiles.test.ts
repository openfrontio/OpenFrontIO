import type { ExperimentAssignment } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CosmeticCard } from "../../src/client/components/CosmeticCard";
import {
  cosmeticsCacheIsStale,
  fetchCosmetics,
  getCachedCosmetics,
  refreshStaleCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import { recordExposure, uiAssignment } from "../../src/client/Experiments";
import { dailyRank, type StoreModal } from "../../src/client/Store";

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  cosmeticsCacheIsStale: vi.fn(() => false),
  getCachedCosmetics: vi.fn(() => null),
  purchaseCosmetic: vi.fn(),
  refreshStaleCosmetics: vi.fn(() => false),
  resolveCosmetics: vi.fn(),
}));

vi.mock("../../src/client/Experiments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Experiments")>()),
  uiAssignment: vi.fn(() => null),
  recordExposure: vi.fn(async () => true),
}));

const TEST = "store_featured_layout";

type Internals = {
  placementFor(el: Element): unknown;
  productFor(resolved: ResolvedCosmetic): Element | null;
};
const internals = (modal: StoreModal) => modal as unknown as Internals;

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

function skin(
  name: string,
  extra: Record<string, unknown> = {},
  relationship: ResolvedCosmetic["relationship"] = "purchasable",
): ResolvedCosmetic {
  return {
    type: "pattern",
    cosmetic: {
      name,
      pattern: "AAAAAA",
      product: null,
      priceHard: 120,
      rarity: "rare",
      affiliateCode: null,
      ...extra,
    } as never,
    colorPalette: null,
    relationship,
    key: `pattern:${name}`,
  };
}

function pack(name: string, price: string): ResolvedCosmetic {
  return {
    type: "pack",
    cosmetic: {
      name,
      displayName: name,
      currency: "hard",
      amount: 100,
      product: { productId: name, priceId: `${name}-price`, price },
      rarity: "common",
      affiliateCode: null,
    } as never,
    colorPalette: null,
    relationship: "purchasable",
    key: `pack:${name}`,
  };
}

const arm = (variant: string): ExperimentAssignment => ({
  key: TEST,
  surface: "ui",
  variant,
  counted: true,
  params: {},
});

let resolvedCatalog: ResolvedCosmetic[];
const stores: StoreModal[] = [];

async function openStore(): Promise<StoreModal> {
  const store = document.createElement("store-modal") as StoreModal;
  store.inline = true;
  document.body.appendChild(store);
  stores.push(store);
  await store.updateComplete;
  store.open();
  const state = store as unknown as {
    catalogRequest: number;
    settledCatalogRequest: number;
  };
  await vi.waitFor(() =>
    expect(state.settledCatalogRequest).toBe(state.catalogRequest),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  await store.updateComplete;
  return store;
}

const keysIn = (root: ParentNode | null) =>
  [...(root?.querySelectorAll<CosmeticCard>("cosmetic-card") ?? [])].map(
    (card) => card.resolved.key,
  );
const section = (modal: StoreModal, name: string) =>
  modal.querySelector(`[data-featured-section="${name}"]`);

describe("store Featured layout test (store_featured_layout)", () => {
  Element.prototype.animate ??= () => ({ cancel: () => {} }) as Animation;

  beforeEach(() => {
    localStorage.clear();
    resolvedCatalog = [
      skin("fresh", { newUntil: days(3) }),
      skin("newer", { newUntil: days(5) }),
      ...["a", "b", "c", "d", "e", "f"].map((name) => skin(name)),
    ];
    vi.mocked(fetchCosmetics).mockReset();
    vi.mocked(fetchCosmetics).mockResolvedValue({
      patterns: {},
      flags: {},
      promotions: [],
    } as unknown as Cosmetics);
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    vi.mocked(refreshStaleCosmetics).mockReturnValue(false);
    vi.mocked(cosmeticsCacheIsStale).mockReturnValue(false);
    vi.mocked(resolveCosmetics).mockReset();
    vi.mocked(resolveCosmetics).mockImplementation(() => resolvedCatalog);
    vi.mocked(uiAssignment).mockReset();
    vi.mocked(uiAssignment).mockReturnValue(null);
    vi.mocked(recordExposure).mockClear();
  });

  afterEach(() => {
    for (const mounted of stores.splice(0)) mounted.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  describe("arms", () => {
    it("shows today's Featured tab and sends no exposure with no arm", async () => {
      const modal = await openStore();
      expect(modal.querySelector("[data-featured]")).not.toBeNull();
      expect(modal.querySelector("[data-featured-layout]")).toBeNull();
      expect(modal.querySelector("cosmetic-card[tile]")).toBeNull();
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it("shows today's Featured tab in control and still sends the exposure", async () => {
      vi.mocked(uiAssignment).mockReturnValue(arm("control"));
      const modal = await openStore();
      expect(modal.querySelector("[data-featured-layout]")).toBeNull();
      expect(recordExposure).toHaveBeenCalledWith(TEST, "ui");
      expect(recordExposure).toHaveBeenCalledTimes(1);
    });

    it("shows Featured as tiles in the treatment and sends the exposure once", async () => {
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
      const modal = await openStore();
      expect(
        modal.querySelector('[data-featured-layout="tiles"]'),
      ).not.toBeNull();
      const cards = [...modal.querySelectorAll<CosmeticCard>("cosmetic-card")];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.every((card) => card.tile)).toBe(true);
      modal.requestUpdate();
      await modal.updateComplete;
      expect(recordExposure).toHaveBeenCalledTimes(1);
    });

    it("keeps the arm it opened with while the store stays open", async () => {
      vi.mocked(uiAssignment).mockReturnValue(null);
      const modal = await openStore();
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
      modal.requestUpdate();
      await modal.updateComplete;
      expect(modal.querySelector("[data-featured-layout]")).toBeNull();
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it("sends no exposure when the assignment no longer matches the layout on screen", async () => {
      // Tiles at open; after a portal re-auth the account is in control.
      vi.mocked(uiAssignment).mockReturnValueOnce(arm("tiles"));
      vi.mocked(uiAssignment).mockReturnValue(arm("control"));
      const modal = await openStore();
      expect(
        modal.querySelector('[data-featured-layout="tiles"]'),
      ).not.toBeNull();
      expect(recordExposure).not.toHaveBeenCalled();
    });

    it("tries the exposure again when it wasn't sent", async () => {
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
      vi.mocked(recordExposure).mockResolvedValueOnce(false);
      const modal = await openStore();
      expect(recordExposure).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      modal.requestUpdate();
      await modal.updateComplete;
      expect(recordExposure).toHaveBeenCalledTimes(2);
      await new Promise((resolve) => setTimeout(resolve, 0));
      modal.requestUpdate();
      await modal.updateComplete;
      expect(recordExposure).toHaveBeenCalledTimes(2);
    });

    it("reads the arm again on the next open", async () => {
      const modal = await openStore();
      modal.close();
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
      modal.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await modal.updateComplete;
      expect(
        modal.querySelector('[data-featured-layout="tiles"]'),
      ).not.toBeNull();
    });
  });

  describe("the tiled tab", () => {
    beforeEach(() => {
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
    });

    it("leads with the newest pattern and lists the other new items under New", async () => {
      const modal = await openStore();
      expect(keysIn(modal.querySelector("[data-featured-just-added]"))).toEqual(
        ["pattern:newer"],
      );
      // The banner is placed as "new" too; the row is the other one.
      const row = modal.querySelector(
        '[data-featured-section="new"]:not([data-featured-just-added])',
      );
      expect(keysIn(row)).toEqual(["pattern:fresh"]);
    });

    it("picks four items that aren't new and that the player can buy", async () => {
      resolvedCatalog.push(skin("owned", {}, "owned"));
      const modal = await openStore();
      const picks = keysIn(section(modal, "picks"));
      expect(picks).toHaveLength(4);
      expect(picks).not.toContain("pattern:fresh");
      expect(picks).not.toContain("pattern:newer");
      expect(picks).not.toContain("pattern:owned");
    });

    it("includes an item priced in Caps when the catalogue has one", async () => {
      resolvedCatalog.push(
        skin("capsonly", { priceHard: undefined, priceSoft: 900 }),
      );
      const modal = await openStore();
      const picks = section(modal, "picks")!;
      const soft = [
        ...picks.querySelectorAll<CosmeticCard>("cosmetic-card"),
      ].filter(
        (card) =>
          (card.resolved.cosmetic as { priceSoft?: number }).priceSoft !==
          undefined,
      );
      expect(soft.length).toBeGreaterThan(0);
    });

    it("shows the same picks all day and different ones the next day", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date("2026-12-02T08:00:00Z"));
      const morning = keysIn(section(await openStore(), "picks"));
      vi.setSystemTime(new Date("2026-12-02T22:00:00Z"));
      const evening = keysIn(section(await openStore(), "picks"));
      expect(evening).toEqual(morning);
      const tomorrow = ["2026-12-03", "2026-12-04", "2026-12-05"].map((day) =>
        ["a", "b", "c", "d", "e", "f"]
          .map((name) => `pattern:${name}`)
          .sort((x, y) => dailyRank(day, x) - dailyRank(day, y))
          .slice(0, 4),
      );
      // The order is the date's: at least one of the next days differs.
      expect(tomorrow.some((picks) => picks.join() !== morning.join())).toBe(
        true,
      );
    });

    it("fills Daily picks from sale items On sale has no room for", async () => {
      const sale = {
        priceHard: 90,
        listPriceHard: 120,
        promotion: { percentOff: 25, endsAt: days(2) },
      };
      resolvedCatalog = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) =>
        skin(name, sale),
      );
      const modal = await openStore();
      const onSale = keysIn(section(modal, "sale"));
      const picks = keysIn(section(modal, "picks"));
      expect(onSale).toHaveLength(4);
      expect(picks).toHaveLength(4);
      expect(new Set([...onSale, ...picks]).size).toBe(8);
    });

    it("keeps a new item on sale on desktop when a flash deal leads (xl row length)", async () => {
      // No matchMedia in jsdom: the store takes the xl row length, 4, so
      // featuredSections() drops all four new items from its own sale list.
      const flash = {
        priceHard: 60,
        listPriceHard: 120,
        promotion: { percentOff: 50, endsAt: days(1), kind: "flash" },
      };
      const sale = {
        priceHard: 90,
        listPriceHard: 120,
        promotion: { percentOff: 25, endsAt: days(2) },
      };
      resolvedCatalog = [
        skin("deal", flash),
        skin("n1", { newUntil: days(5) }),
        skin("n2", { newUntil: days(4) }),
        skin("n3", { newUntil: days(3) }),
        skin("n4", { newUntil: days(2), ...sale }),
        ...["a", "b", "c", "d", "e", "f"].map((name) => skin(name)),
      ];
      const modal = await openStore();
      expect(keysIn(section(modal, "deal"))).toEqual(["pattern:deal"]);
      // New fills its three desktop columns with n1–n3; n4 scrolls in on
      // phones only, so on desktop it is under On sale.
      const desktopSale = [
        ...section(modal, "sale")!.querySelectorAll<CosmeticCard>(
          "[data-featured-desktop-only] cosmetic-card",
        ),
      ].map((card) => card.resolved.key);
      expect(desktopSale).toEqual(["pattern:n4"]);
    });

    it("shows each new item once, even when it's also on sale", async () => {
      const sale = {
        priceHard: 90,
        listPriceHard: 120,
        promotion: { percentOff: 25, endsAt: days(2) },
      };
      resolvedCatalog = [
        ...["n1", "n2", "n3", "n4", "n5"].map((name, i) =>
          skin(name, { newUntil: days(5 - i), ...sale }),
        ),
        skin("old", sale),
        ...["a", "b", "c", "d", "e", "f"].map((name) => skin(name)),
      ];
      const modal = await openStore();
      // Cards wrapped for one width only: New's phone-only tail, and its
      // desktop-only twin under On sale.
      const phoneOnly = (card: Element) =>
        card.closest(".lg\\:hidden") !== null;
      const desktopOnly = (card: Element) =>
        card.closest("[data-featured-desktop-only]") !== null;
      const cards = [...modal.querySelectorAll<CosmeticCard>("cosmetic-card")];
      const atWidth = (hidden: (card: Element) => boolean) =>
        cards.filter((card) => !hidden(card)).map((card) => card.resolved.key);
      const onPhone = atWidth(desktopOnly);
      const onDesktop = atWidth(phoneOnly);
      expect(new Set(onPhone).size).toBe(onPhone.length);
      expect(new Set(onDesktop).size).toBe(onDesktop.length);
      // n1 leads, n2–n4 fill New's three desktop columns, n5 scrolls in on
      // phones: on desktop it is listed under On sale instead.
      expect(onDesktop).toContain("pattern:n5");
      const saleRow = section(modal, "sale")!;
      expect(
        [...saleRow.querySelectorAll<CosmeticCard>("cosmetic-card")]
          .filter(desktopOnly)
          .map((card) => card.resolved.key),
      ).toEqual(["pattern:n5"]);
      expect(
        [...saleRow.querySelectorAll<CosmeticCard>("cosmetic-card")]
          .filter((card) => !desktopOnly(card))
          .map((card) => card.resolved.key),
      ).toEqual(["pattern:old"]);

      // A buy on desktop is placed where the player saw it: the copy on
      // screen (jsdom lays nothing out, so mark which one is).
      const twin = [
        ...saleRow.querySelectorAll<CosmeticCard>("cosmetic-card"),
      ].find(desktopOnly)!;
      expect(twin.matches("[data-store-product]")).toBe(true);
      twin.getClientRects = () => [{}] as unknown as DOMRectList;
      const resolved = cards.find(
        (card) => card.resolved.key === "pattern:n5",
      )!.resolved;
      expect(
        internals(modal).placementFor(internals(modal).productFor(resolved)!),
      ).toEqual({ kind: "featured", section: "sale" });
    });

    it("keeps the ended deal's placeholder in the banner and the new items in New", async () => {
      const modal = await openStore();
      (modal as unknown as { dealRollover: unknown }).dealRollover = {
        height: 300,
      };
      modal.requestUpdate();
      await modal.updateComplete;
      expect(modal.querySelector("[data-featured-rollover]")).not.toBeNull();
      expect(modal.querySelector("[data-featured-just-added]")).toBeNull();
      expect(keysIn(section(modal, "new"))).toEqual([
        "pattern:newer",
        "pattern:fresh",
      ]);
    });

    it("moves on to the next day's picks at UTC midnight while open", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date("2026-12-02T23:59:30Z"));
      const modal = await openStore();
      const expected = (day: string) =>
        ["a", "b", "c", "d", "e", "f"]
          .map((name) => `pattern:${name}`)
          .sort((x, y) => dailyRank(day, x) - dailyRank(day, y))
          .slice(0, 4);
      expect(keysIn(section(modal, "picks"))).toEqual(expected("2026-12-02"));
      await vi.advanceTimersByTimeAsync(32_000);
      await modal.updateComplete;
      expect(keysIn(section(modal, "picks"))).toEqual(expected("2026-12-03"));
    });

    it("lists Plutonium packs cheapest first", async () => {
      resolvedCatalog.push(pack("big", "$49.99"), pack("small", "$4.99"));
      const modal = await openStore();
      expect(keysIn(section(modal, "packs"))).toEqual([
        "pack:small",
        "pack:big",
      ]);
    });

    it("places purchases from Daily picks and the pack row under their own sections", async () => {
      resolvedCatalog.push(pack("small", "$4.99"));
      const modal = await openStore();
      const pick = section(modal, "picks")!.querySelector(
        "[data-store-product]",
      )!;
      const packCard = section(modal, "packs")!.querySelector(
        "[data-store-product]",
      )!;
      expect(internals(modal).placementFor(pick)).toEqual({
        kind: "featured",
        section: "picks",
      });
      expect(internals(modal).placementFor(packCard)).toEqual({
        kind: "featured",
        section: "packs",
      });
    });
  });

  describe("starter pack", () => {
    const starterPack = {
      name: "starter_pack",
      displayName: "Your first OpenFront set",
      rarity: "common",
      currency: "hard",
      amount: 50,
      bonusAmount: 0,
      product: { productId: "p", priceId: "q", price: "$4.99" },
      affiliateCode: null,
      items: [{ type: "pattern", name: "a" }],
    };

    beforeEach(() => {
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
      vi.mocked(fetchCosmetics).mockResolvedValue({
        patterns: {},
        flags: {},
        promotions: [],
        starterPacks: { starter_pack: starterPack },
      } as unknown as Cosmetics);
    });

    it("buyable: first in the tiled Featured, and not in its Plutonium row", async () => {
      resolvedCatalog.push(pack("small", "$4.99"));
      const modal = await openStore();
      const tiles = modal.querySelector('[data-featured-layout="tiles"]')!;
      const card = tiles.querySelector("starter-pack-card")!;
      expect(tiles.firstElementChild).toBe(card);
      expect(internals(modal).placementFor(card)).toEqual({
        kind: "featured",
        section: "starter",
      });
      expect(keysIn(section(modal, "packs"))).toEqual(["pack:small"]);
    });

    it("keeps the pack's own items out of Daily picks", async () => {
      resolvedCatalog = ["a", "b", "c"].map((name) => skin(name));
      const modal = await openStore();
      expect(modal.querySelector("starter-pack-card")).not.toBeNull();
      expect(keysIn(section(modal, "picks")).sort()).toEqual([
        "pattern:b",
        "pattern:c",
      ]);
    });

    it("the only thing to feature: the tiled Featured isn't empty", async () => {
      resolvedCatalog = [skin("a")];
      const modal = await openStore();
      expect(modal.querySelector("[data-featured-empty]")).toBeNull();
      expect(modal.querySelector("starter-pack-card")).not.toBeNull();
    });
  });

  describe("tile", () => {
    beforeEach(() => {
      vi.mocked(uiAssignment).mockReturnValue(arm("tiles"));
    });

    it("puts a pattern's name over its art, and leaves a pack's art clear", async () => {
      resolvedCatalog.push(pack("small", "$4.99"));
      const modal = await openStore();
      const pick = section(modal, "picks")!.querySelector("cosmetic-card")!;
      expect(
        pick.querySelector("[data-cosmetic-tile-label] [data-cosmetic-name]"),
      ).not.toBeNull();
      const packCard = section(modal, "packs")!.querySelector("cosmetic-card")!;
      expect(packCard.querySelector("[data-cosmetic-tile-label]")).toBeNull();
    });

    it("drops the name from the banner's tile, which its title already says", async () => {
      const modal = await openStore();
      const hero = modal.querySelector("[data-featured-just-added]")!;
      const tile = hero.querySelector("cosmetic-card")!;
      expect(tile.className).toContain("[&_[data-cosmetic-tile-label]]:hidden");
    });
  });
});
