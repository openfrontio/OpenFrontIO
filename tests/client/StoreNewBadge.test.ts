import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/DesktopNavBar";
import "../../src/client/components/MobileNavBar";
import {
  fetchCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import { COSMETICS_CHANGED } from "../../src/client/Experiments";
import {
  markStoreNewSeen,
  resetStoreNewSeenForTest,
  STORE_NEW_SEEN_KEY,
  storeNewBadgeShown,
  storeNewKeys,
} from "../../src/client/StoreNewBadge";

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  getCosmeticsHash: vi.fn(async () => null),
  resolveCosmetics: vi.fn(),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

function skin(
  name: string,
  extra: Record<string, unknown> = {},
  relationship: ResolvedCosmetic["relationship"] = "purchasable",
): ResolvedCosmetic {
  return {
    type: "pattern",
    cosmetic: { name, priceHard: 100, ...extra } as never,
    colorPalette: null,
    relationship,
    key: `pattern:${name}`,
  };
}

const catalog = (seasonalKeys?: string[]) =>
  ({
    patterns: {},
    flags: {},
    ...(seasonalKeys
      ? {
          seasonal: {
            season: "christmas",
            until: days(10),
            keys: seasonalKeys,
          },
        }
      : {}),
  }) as unknown as Cosmetics;

let resolved: ResolvedCosmetic[];

beforeEach(() => {
  localStorage.clear();
  resetStoreNewSeenForTest();
  resolved = [];
  vi.mocked(resolveCosmetics).mockImplementation(() => resolved);
});

afterEach(() => localStorage.clear());

describe("Store NEW rule", () => {
  it("picks purchasable new items and the season's purchasable keys", () => {
    resolved = [
      skin("fresh", { newUntil: days(2) }),
      skin("stale", { newUntil: days(-1) }),
      skin("snowman"),
      skin("owned_new", { newUntil: days(2) }, "owned"),
      skin("plain"),
    ];
    expect(
      storeNewKeys(
        catalog(["pattern:snowman", "pattern:owned_new", "pattern:gone"]),
        false,
        Date.now(),
      ),
    ).toEqual(["pattern:fresh", "pattern:snowman"]);
  });

  it("shows for an unseen new item, and hides once the store has been opened", () => {
    resolved = [skin("fresh", { newUntil: days(2) })];
    const cosmetics = catalog();
    expect(storeNewBadgeShown(cosmetics, false)).toBe(true);
    markStoreNewSeen(cosmetics, false);
    expect(storeNewBadgeShown(cosmetics, false)).toBe(false);
  });

  it("shows for an unseen seasonal key", () => {
    resolved = [skin("snowman")];
    expect(storeNewBadgeShown(catalog(), false)).toBe(false);
    expect(storeNewBadgeShown(catalog(["pattern:snowman"]), false)).toBe(true);
  });

  it("comes back when something new arrives, and prunes what's gone", () => {
    resolved = [skin("a", { newUntil: days(2) })];
    markStoreNewSeen(catalog(), false);
    resolved = [skin("b", { newUntil: days(2) })];
    expect(storeNewBadgeShown(catalog(), false)).toBe(true);
    markStoreNewSeen(catalog(), false);
    // Only what is current is kept.
    expect(JSON.parse(localStorage.getItem(STORE_NEW_SEEN_KEY)!)).toEqual([
      "pattern:b",
    ]);
  });

  it("hides for the rest of the page when storage won't keep it", () => {
    resolved = [skin("fresh", { newUntil: days(2) })];
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("full");
      });
    try {
      markStoreNewSeen(catalog(), false);
      expect(storeNewBadgeShown(catalog(), false)).toBe(false);
    } finally {
      setItem.mockRestore();
    }
  });
});

type Mountable = HTMLElement & { updateComplete: Promise<unknown> };

const storeBadge = (root: ParentNode) =>
  root
    .querySelector('[data-page="page-item-store"]')
    ?.closest("div")
    ?.querySelector("[data-new-badge]") ?? null;

for (const tag of ["desktop-nav-bar", "mobile-nav-bar"]) {
  describe(`${tag} Store NEW`, () => {
    async function mount(): Promise<Mountable> {
      const el = document.createElement(tag) as Mountable;
      document.body.appendChild(el);
      await vi.waitFor(() => expect(fetchCosmetics).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      await el.updateComplete;
      return el;
    }

    beforeEach(() => {
      document.body.innerHTML = "";
      window.currentPageId = "page-play";
      vi.mocked(fetchCosmetics).mockReset();
      vi.mocked(fetchCosmetics).mockResolvedValue(catalog(["pattern:snowman"]));
      resolved = [skin("snowman")];
    });

    it("shows while a seasonal item is unseen and goes when the store opens", async () => {
      const bar = await mount();
      expect(storeBadge(bar)).not.toBeNull();
      markStoreNewSeen(catalog(["pattern:snowman"]), false);
      await bar.updateComplete;
      expect(storeBadge(bar)).toBeNull();
    });

    it("comes back when a new catalog brings something new", async () => {
      markStoreNewSeen(catalog(["pattern:snowman"]), false);
      const bar = await mount();
      expect(storeBadge(bar)).toBeNull();
      resolved = [skin("snowman"), skin("fresh", { newUntil: days(2) })];
      document.dispatchEvent(
        new CustomEvent(COSMETICS_CHANGED, {
          detail: catalog(["pattern:snowman"]),
        }),
      );
      await bar.updateComplete;
      expect(storeBadge(bar)).not.toBeNull();
    });

    it("clears when another tab opens the store", async () => {
      const bar = await mount();
      localStorage.setItem(
        STORE_NEW_SEEN_KEY,
        JSON.stringify(["pattern:snowman"]),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: STORE_NEW_SEEN_KEY }),
      );
      await bar.updateComplete;
      expect(storeBadge(bar)).toBeNull();
    });
  });
}
