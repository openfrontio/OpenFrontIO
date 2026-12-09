import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
  fetchColourSetOffers: vi.fn(),
}));
vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  currentSessionSub: vi.fn(() => "session-a"),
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
const { currentSessionSub } = await import("../../src/client/Auth");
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
    vi.mocked(getUserMe).mockResolvedValue({
      player: { publicId: "p1", flares: [] },
    } as never);
    vi.mocked(currentSessionSub).mockReturnValue("session-a");
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.mocked(showColourSetOffer).mockClear();
    vi.useRealTimers();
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
      "p1",
    );
  });

  it("nothing when the player owns every colour left", async () => {
    vi.mocked(getUserMe).mockResolvedValue({
      player: { publicId: "p1", flares: ["pattern:stripes:Blue"] },
    } as never);
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
  });

  it("reads the offers again for another session", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([]);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
    // Another account signs in without a reload.
    vi.mocked(currentSessionSub).mockReturnValue("session-b");
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    document.dispatchEvent(new CustomEvent("userMeResponse"));
    await vi.waitFor(() => expect(el.querySelector("button")).not.toBeNull());
  });

  it("keeps nothing from a signed-out read", async () => {
    vi.mocked(getUserMe).mockResolvedValue(false);
    vi.mocked(currentSessionSub).mockReturnValue(null);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
    // A sign-in that keeps the page and the (null) session key unchanged
    // until the token is read.
    vi.mocked(getUserMe).mockResolvedValue({
      player: { publicId: "p1", flares: [] },
    } as never);
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    document.dispatchEvent(new CustomEvent("userMeResponse"));
    await vi.waitFor(() => expect(el.querySelector("button")).not.toBeNull());
  });

  it("doesn't keep a failed read", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue(false);
    const el = await mountBadge();
    expect(el.querySelector("button")).toBeNull();
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    document.dispatchEvent(new CustomEvent("userMeResponse"));
    await vi.waitFor(() => expect(el.querySelector("button")).not.toBeNull());
  });

  it("keeps only the latest reload's answer", async () => {
    let answerA!: (offers: never[]) => void;
    vi.mocked(fetchColourSetOffers).mockReturnValueOnce(
      new Promise((r) => {
        answerA = r as never;
      }),
    );
    const el = document.createElement("colour-set-offer-badge") as HTMLElement &
      Record<string, unknown> & { updateComplete: Promise<unknown> };
    el.pattern = pattern;
    el.palettes = {};
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 0));
    // Session b's read answers first: an open offer.
    vi.mocked(currentSessionSub).mockReturnValue("session-b");
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3_600_000),
    ]);
    document.dispatchEvent(new CustomEvent("userMeResponse"));
    await vi.waitFor(() => expect(el.querySelector("button")).not.toBeNull());
    // Session a's late answer (none) doesn't replace it.
    answerA([]);
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(el.querySelector("button")).not.toBeNull();
  });

  it("re-renders its hours when attached again", async () => {
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(3 * 3_600_000 - 60_000),
    ]);
    const el = (await mountBadge()) as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    expect(el.textContent?.trim()).toBe("Complete the set · 3h left");
    el.remove();
    const later = Date.now() + 3_600_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      document.body.appendChild(el);
      await new Promise((r) => setTimeout(r, 0));
      await el.updateComplete;
      expect(el.textContent?.trim()).toBe("Complete the set · 2h left");
    } finally {
      clock.mockRestore();
    }
  });

  it("doesn't keep offers read across a session change", async () => {
    const { loadColourSetOffers } =
      await import("../../src/client/ColourSetOffer");
    vi.mocked(fetchColourSetOffers).mockClear().mockResolvedValue([]);
    // Asked as session a; by the time the reads answer, it is session b.
    let sub = "session-a";
    vi.mocked(currentSessionSub).mockImplementation(() => sub);
    const first = loadColourSetOffers();
    sub = "session-b";
    await first;
    sub = "session-a";
    await loadColourSetOffers();
    expect(fetchColourSetOffers).toHaveBeenCalledTimes(2);
  });

  it("counts the hours down and goes when the offer ends", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(90 * 60_000),
    ]);
    const el = document.createElement("colour-set-offer-badge") as HTMLElement &
      Record<string, unknown> & { updateComplete: Promise<unknown> };
    el.pattern = pattern;
    el.palettes = {};
    document.body.appendChild(el);
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    expect(el.textContent?.trim()).toBe("Complete the set · 2h left");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await el.updateComplete;
    expect(el.textContent?.trim()).toBe("Complete the set · 1h left");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await el.updateComplete;
    expect(el.querySelector("button")).toBeNull();
  });

  it("stops its timer once removed", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchColourSetOffers).mockResolvedValue([
      offerEndingIn(90 * 60_000),
    ]);
    const el = document.createElement("colour-set-offer-badge") as HTMLElement &
      Record<string, unknown> & { updateComplete: Promise<unknown> };
    el.pattern = pattern;
    el.palettes = {};
    document.body.appendChild(el);
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    expect(vi.getTimerCount()).toBe(1);
    el.remove();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts no timer when removed before its offers arrive", async () => {
    vi.useFakeTimers();
    let answer!: (offers: unknown[]) => void;
    vi.mocked(fetchColourSetOffers).mockReturnValueOnce(
      new Promise((r) => {
        answer = r as never;
      }),
    );
    const el = document.createElement("colour-set-offer-badge") as HTMLElement &
      Record<string, unknown> & { updateComplete: Promise<unknown> };
    el.pattern = pattern;
    el.palettes = {};
    document.body.appendChild(el);
    await vi.advanceTimersByTimeAsync(0);
    el.remove();
    answer([offerEndingIn(90 * 60_000)]);
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    expect(vi.getTimerCount()).toBe(0);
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
    // Unwrapped: with no offer it adds no padding to the tile.
    expect(tile.querySelector("div.px-2.pb-2")).toBeNull();
  });
});
