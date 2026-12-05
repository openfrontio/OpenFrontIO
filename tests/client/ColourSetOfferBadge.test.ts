import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
  fetchColourSetOffers: vi.fn(),
}));
vi.mock("../../src/client/components/ColourSetOfferDialog", () => ({
  showColourSetOffer: vi.fn().mockResolvedValue("closed"),
}));

const { getUserMe, fetchColourSetOffers } =
  await import("../../src/client/Api");
const { showColourSetOffer } =
  await import("../../src/client/components/ColourSetOfferDialog");
const { resetColourSetOffers } =
  await import("../../src/client/ColourSetOffer");
await import("../../src/client/components/ColourSetOfferBadge");
await import("../../src/client/components/inventory/InventoryItemTile");

const translations = {
  "store.colour_set.badge": "Complete the set · {hours}h left",
};

const pattern = {
  name: "stripes",
  pattern: "AAAAAA",
  product: null,
  priceHard: 100,
  rarity: "rare",
} as never;

function offerEndingIn(ms: number, patternName = "stripes") {
  return {
    patternName,
    currencyType: "hard" as const,
    expiresAt: new Date(Date.now() + ms).toISOString(),
    remaining: ["Blue"],
  };
}

async function mountBadge(): Promise<HTMLElement> {
  const el = document.createElement("colour-set-offer-badge") as HTMLElement & {
    pattern: unknown;
    palettes: unknown;
    updateComplete: Promise<unknown>;
  };
  el.pattern = pattern;
  el.palettes = {};
  document.body.appendChild(el);
  // The offers load, then the badge re-renders.
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

describe("colour-set-offer-badge", () => {
  let lang: HTMLElement;
  beforeEach(() => {
    resetColourSetOffers();
    lang = document.createElement("lang-selector");
    Object.assign(lang, {
      translations,
      defaultTranslations: translations,
      currentLang: "en",
    });
    document.body.appendChild(lang);
    vi.mocked(getUserMe).mockResolvedValue({ player: {} } as never);
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.mocked(showColourSetOffer).mockClear();
  });

  it("shows while an offer is open, hours rounded up", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(23 * 3_600_000 + 59 * 60_000),
    ]);
    const el = await mountBadge();
    expect(el.textContent?.trim()).toBe("Complete the set · 24h left");
  });

  it("nothing after the offer ends", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([offerEndingIn(-1000)]);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
  });

  it("nothing for another pattern's offer", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000, "camo"),
    ]);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
  });

  it("nothing and no request when signed out", async () => {
    vi.mocked(getUserMe).mockResolvedValue(false);
    vi.mocked(fetchColourSetOffers).mockClear();
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
    expect(fetchColourSetOffers).not.toHaveBeenCalled();
  });

  it("clicking it opens the offer", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    const el = await mountBadge();
    el.querySelector("button")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(showColourSetOffer).toHaveBeenCalledWith(
      expect.objectContaining({ patternName: "stripes" }),
      pattern,
      {},
    );
  });

  it("an Inventory tile shows the badge it is given", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    const { html } = await import("lit");
    const tile = document.createElement("inventory-item-tile") as HTMLElement &
      Record<string, unknown> & { updateComplete: Promise<unknown> };
    tile.resolved = {
      type: "pattern",
      cosmetic: pattern,
      colorPalette: null,
      relationship: "owned",
      key: "pattern:stripes:Amber",
    };
    tile.footerAction = html`<colour-set-offer-badge
      .pattern=${pattern}
      .palettes=${{}}
    ></colour-set-offer-badge>`;
    document.body.appendChild(tile);
    await tile.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(tile.querySelector("colour-set-offer-badge")).not.toBeNull();
  });
});
