import { StorePlacementSchema } from "@openfront/shared/ApiSchemas";
import {
  type Cosmetics,
  CosmeticsSchema,
} from "@openfront/shared/CosmeticSchemas";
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
import { featuredSections } from "../../src/client/FeaturedPicks";
import "../../src/client/Store";
import type { StoreModal } from "../../src/client/Store";
import { STORE_NEW_SEEN_KEY } from "../../src/client/StoreNewBadge";
import {
  seasonalGroups,
  seasonalHeadingKey,
  seasonalOf,
} from "../../src/client/StoreSeasonal";

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  cosmeticsCacheIsStale: vi.fn(() => false),
  getCachedCosmetics: vi.fn(() => null),
  refreshStaleCosmetics: vi.fn(() => false),
  resolveCosmetics: vi.fn(),
}));

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

function skin(name: string, extra: Record<string, unknown> = {}) {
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
    relationship: "purchasable",
    key: `pattern:${name}`,
  } satisfies ResolvedCosmetic;
}

function bundle(name: string, extra: Record<string, unknown> = {}) {
  return {
    ...skin(name, extra),
    type: "cosmeticPack",
    key: `cosmeticPack:${name}`,
  } satisfies ResolvedCosmetic;
}

const christmas = (keys: string[], until = days(10)) => ({
  season: "christmas" as const,
  until,
  keys,
});

const keysOf = (groups: readonly (readonly ResolvedCosmetic[])[]) =>
  groups.map((group) => group[0].key);

describe("cosmetics.json seasonal block", () => {
  const base = { patterns: {}, flags: {} };

  it("parses without the block", () => {
    const parsed = CosmeticsSchema.parse(base);
    expect(parsed.seasonal).toBeUndefined();
  });

  it("parses the block for each known season", () => {
    for (const season of ["christmas", "halloween", "valentines"]) {
      const parsed = CosmeticsSchema.parse({
        ...base,
        seasonal: { season, until: days(3), keys: ["pattern:a"] },
      });
      expect(parsed.seasonal).toEqual({
        season,
        until: expect.any(String),
        keys: ["pattern:a"],
      });
    }
  });

  it("drops a season it doesn't know alone, keeping the catalog", () => {
    const parsed = CosmeticsSchema.safeParse({
      ...base,
      patterns: {
        snowman: {
          name: "snowman",
          pattern: "AAAAAA",
          product: null,
          rarity: "common",
          priceHard: 100,
        },
      },
      seasonal: { season: "easter", until: days(3), keys: ["pattern:a"] },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.seasonal).toBeUndefined();
    expect(parsed.data?.patterns.snowman).toMatchObject({
      name: "snowman",
      priceHard: 100,
    });
  });

  it("drops a block whose end it can't read", () => {
    const parsed = CosmeticsSchema.safeParse({
      ...base,
      seasonal: {
        season: "christmas",
        until: "not-a-date",
        keys: ["pattern:a"],
      },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.seasonal).toBeUndefined();
  });

  it("drops a malformed block alone", () => {
    const parsed = CosmeticsSchema.safeParse({
      ...base,
      seasonal: { season: "christmas", keys: "nope" },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.seasonal).toBeUndefined();
  });
});

describe("seasonal row picks", () => {
  it("reads the block only while its season runs", () => {
    const now = Date.now();
    const running = { seasonal: christmas(["pattern:a"]) } as Cosmetics;
    expect(seasonalOf(running, now)?.season).toBe("christmas");
    const over = {
      seasonal: christmas(["pattern:a"], new Date(now).toISOString()),
    } as Cosmetics;
    expect(seasonalOf(over, now)).toBeNull();
    expect(seasonalOf({} as Cosmetics, now)).toBeNull();
    expect(seasonalOf(null, now)).toBeNull();
  });

  it("maps keys to cards in the block's order, packs included, skipping the rest", () => {
    const items = [skin("snowman"), skin("plain"), bundle("christmas_pack")];
    const groups = seasonalGroups(
      items,
      christmas([
        "cosmeticPack:christmas_pack",
        "pattern:gone",
        "pattern:snowman",
      ]),
    );
    expect(keysOf(groups)).toEqual([
      "cosmeticPack:christmas_pack",
      "pattern:snowman",
    ]);
    expect(seasonalGroups(items, null)).toEqual([]);
  });

  it("names the heading after the season", () => {
    expect(seasonalHeadingKey("christmas")).toBe("store.season_row_christmas");
    expect(seasonalHeadingKey("halloween")).toBe("store.season_row_halloween");
    expect(seasonalHeadingKey("valentines")).toBe(
      "store.season_row_valentines",
    );
  });

  it("keeps an item that is both new and seasonal in the season's row", () => {
    const fresh = skin("fresh", { newUntil: days(3) });
    const freshSeasonal = skin("garlands", { newUntil: days(5) });
    const reindeer = skin("reindeer");
    const items = [fresh, freshSeasonal, reindeer];
    const sections = featuredSections(
      items,
      4,
      undefined,
      seasonalGroups(
        items,
        christmas(["pattern:reindeer", "pattern:garlands"]),
      ),
    );
    expect(keysOf(sections.new)).toEqual(["pattern:fresh"]);
    // New ones lead the row, then the rest in the API's order.
    expect(keysOf(sections.seasonal)).toEqual([
      "pattern:garlands",
      "pattern:reindeer",
    ]);
  });

  it("keeps a new seasonal item out of New even when the row is full", () => {
    const items = [
      skin("a"),
      skin("b"),
      skin("c", { newUntil: days(4) }),
      skin("d", { newUntil: days(2) }),
    ];
    const sections = featuredSections(
      items,
      1,
      undefined,
      seasonalGroups(items, christmas(["pattern:a", "pattern:b", "pattern:c"])),
    );
    // c leads the season's row as its newest item; d is New's.
    expect(keysOf(sections.seasonal)).toEqual(["pattern:c"]);
    expect(keysOf(sections.new)).toEqual(["pattern:d"]);
  });

  it("never puts a group in the row twice when its newUntil passes mid-pick", () => {
    // Reads as new the first time it's asked, then as ended.
    let reads = 0;
    const cosmetic = {
      name: "flip",
      pattern: "AAAAAA",
      product: null,
      priceHard: 120,
      rarity: "rare",
      get newUntil() {
        reads++;
        return reads === 1 ? days(3) : days(-1);
      },
    };
    const flip = { ...skin("flip"), cosmetic: cosmetic as never };
    const items = [flip, skin("other")];
    const sections = featuredSections(items, 4, undefined, [
      [flip],
      [skin("other")],
    ]);
    expect(keysOf(sections.seasonal)).toEqual([
      "pattern:flip",
      "pattern:other",
    ]);
  });

  it("leads with a swap's Back or Classic arrival past the row's length", () => {
    // Not new by newUntil: back this week, so New this week would show it.
    const back = skin("back");
    const classic = skin("classic", { classic: true });
    const items = [skin("a"), skin("b"), back, classic];
    const sections = featuredSections(
      items,
      2,
      { new: [[classic], [back]], leaving: [], lastChance: [] },
      seasonalGroups(
        items,
        christmas([
          "pattern:a",
          "pattern:b",
          "pattern:back",
          "pattern:classic",
        ]),
      ),
    );
    // Both would be cut off by key order; they lead, in New's order.
    expect(keysOf(sections.seasonal)).toEqual([
      "pattern:classic",
      "pattern:back",
    ]);
    expect(sections.new).toEqual([]);
  });

  it("shows each item once: a leaver in the season's row isn't repeated", () => {
    const leaver = skin("leaver");
    const items = [leaver, skin("other")];
    const sections = featuredSections(
      items,
      4,
      { new: [], leaving: [[leaver]], lastChance: [] },
      seasonalGroups(items, christmas(["pattern:leaver"])),
    );
    expect(keysOf(sections.seasonal)).toEqual(["pattern:leaver"]);
    expect(sections.leaving).toEqual([]);
  });

  it("has no row and leaves New alone without a block", () => {
    const items = [skin("fresh", { newUntil: days(3) })];
    const sections = featuredSections(items, 4);
    expect(sections.seasonal).toEqual([]);
    expect(keysOf(sections.new)).toEqual(["pattern:fresh"]);
  });
});

describe("store Featured seasonal row", () => {
  Element.prototype.animate ??= () => ({ cancel: () => {} }) as Animation;
  let resolvedCatalog: ResolvedCosmetic[];
  const stores: StoreModal[] = [];

  async function openStore(
    cosmetics: Cosmetics,
    args?: Record<string, unknown>,
  ): Promise<StoreModal> {
    vi.mocked(fetchCosmetics).mockResolvedValue(cosmetics);
    const store = document.createElement("store-modal") as StoreModal;
    store.inline = true;
    document.body.appendChild(store);
    stores.push(store);
    await store.updateComplete;
    store.open(args);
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

  const cardKeys = (root: ParentNode) =>
    [...root.querySelectorAll<CosmeticCard>("cosmetic-card")].map(
      (c) => c.resolved.key,
    );

  beforeEach(() => {
    localStorage.clear();
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    vi.mocked(refreshStaleCosmetics).mockReturnValue(false);
    vi.mocked(cosmeticsCacheIsStale).mockReturnValue(false);
    vi.mocked(resolveCosmetics).mockImplementation(() => resolvedCatalog);
  });

  afterEach(() => {
    for (const mounted of stores.splice(0)) mounted.remove();
    localStorage.clear();
  });

  it("sits after New, titled for the season, and is placed as seasonal", async () => {
    const sale = { id: "s", name: "Sale", percentOff: 25, endsAt: days(1) };
    resolvedCatalog = [
      skin("fresh", { newUntil: days(3) }),
      skin("garlands", { newUntil: days(5) }),
      skin("snowman"),
      // Priced and on sale, but every palette archived: it can't be bought,
      // so the row skips it like the other rows would.
      { ...skin("archived"), relationship: "blocked" },
      skin("cheap", { priceHard: 60, listPriceHard: 120, promotion: sale }),
    ];
    const modal = await openStore({
      patterns: {},
      flags: {},
      promotions: [sale],
      seasonal: christmas([
        "pattern:snowman",
        "pattern:archived",
        "pattern:garlands",
      ]),
    } as unknown as Cosmetics);

    const sections = [
      ...modal.querySelectorAll<HTMLElement>("[data-featured-section]"),
    ];
    expect(sections.map((el) => el.dataset.featuredSection)).toEqual([
      "new",
      "seasonal",
      "sale",
    ]);
    const seasonal = sections[1];
    expect(seasonal.querySelector("h3")?.textContent?.trim()).toBe(
      "store.season_row_christmas",
    );
    // No list of its own to lead to.
    expect(seasonal.querySelector("[data-featured-see-all]")).toBeNull();
    expect(cardKeys(sections[0])).toEqual(["pattern:fresh"]);
    expect(cardKeys(seasonal)).toEqual(["pattern:garlands", "pattern:snowman"]);

    const product = seasonal.querySelector("[data-store-product]")!;
    const placement = (
      modal as unknown as { placementFor(el: Element): unknown }
    ).placementFor(product);
    expect(placement).toEqual({ kind: "featured", section: "seasonal" });
    expect(StorePlacementSchema.parse(placement)).toEqual(placement);
  });

  it("has no row out of season, and marks what it shows as seen", async () => {
    const freshUntil = days(3);
    resolvedCatalog = [
      skin("fresh", { newUntil: freshUntil }),
      skin("snowman"),
    ];
    const modal = await openStore({
      patterns: {},
      flags: {},
    } as unknown as Cosmetics);
    expect(
      modal.querySelector('[data-featured-section="seasonal"]'),
    ).toBeNull();
    expect(
      Object.keys(JSON.parse(localStorage.getItem(STORE_NEW_SEEN_KEY)!)),
    ).toEqual([`pattern:fresh@${freshUntil}`]);
  });

  it("doesn't mark anything seen from an affiliate page", async () => {
    resolvedCatalog = [
      skin("fresh", { newUntil: days(3) }),
      skin("mine", { affiliateCode: "creator" }),
    ];
    await openStore({ patterns: {}, flags: {} } as unknown as Cosmetics, {
      affiliateCode: "creator",
    });
    expect(localStorage.getItem(STORE_NEW_SEEN_KEY)).toBeNull();
  });
});
