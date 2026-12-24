import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../resources/lang/en.json";
import type { CosmeticCard } from "../../src/client/components/CosmeticCard";
import {
  leavingShort,
  leavingSpoken,
} from "../../src/client/components/SaleCountdown";
import {
  cosmeticsCacheIsStale,
  fetchCosmetics,
  getCachedCosmetics,
  refreshStaleCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import "../../src/client/Store";
import type { StoreModal } from "../../src/client/Store";
import { StoreTracker } from "../../src/client/tracking/StoreTracking";

// The store season's tabs (Season, then Last chance in its final days, or
// Last chance alone for a limited item's window), the refetch when a season
// ends while the store is open, and the "Leaving" foot on cards.

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  cosmeticsCacheIsStale: vi.fn(() => false),
  getCachedCosmetics: vi.fn(() => null),
  refreshStaleCosmetics: vi.fn(() => false),
  resolveCosmetics: vi.fn(),
}));

type Internals = {
  activeTab: string;
  userMeResponse: UserMeResponse | false;
  modalConfig(): { tabs?: { key: string }[] };
  placementFor(el: Element): unknown;
};
const internals = (modal: StoreModal) => modal as unknown as Internals;
const tabKeys = (modal: StoreModal) =>
  (internals(modal).modalConfig().tabs ?? []).map((tab) => tab.key);

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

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

/** A season running from 10 days ago, ending `endsIn` from now. */
function season(endsIn: number, extra: Record<string, unknown> = {}) {
  return {
    slug: "s1",
    name: "Season 1",
    startsAt: at(-10 * DAY),
    endsAt: at(endsIn),
    leavingSoonFrom: at(endsIn - 7 * DAY),
    lastChanceFrom: at(endsIn - 3 * DAY),
    leavingSoon: [],
    ...extra,
  };
}

const seasonItem = (
  name: string,
  endsAt: string,
  relationship: ResolvedCosmetic["relationship"] = "purchasable",
) =>
  skin(name, { availability: "season", availableUntil: endsAt }, relationship);

function catalog(extra: Record<string, unknown> = {}): Cosmetics {
  return { patterns: {}, flags: {}, promotions: [], ...extra } as never;
}

// translateText reads flat keys ("store.season_tab"), as LangSelector does.
function flatten(
  obj: Record<string, unknown>,
  prefix = "",
): Record<string, string> {
  return Object.entries(obj).reduce<Record<string, string>>(
    (out, [key, value]) =>
      typeof value === "string"
        ? { ...out, [`${prefix}${key}`]: value }
        : {
            ...out,
            ...flatten(value as Record<string, unknown>, `${prefix}${key}.`),
          },
    {},
  );
}
const translations = flatten(en);

let resolvedCatalog: ResolvedCosmetic[];
const stores: StoreModal[] = [];
let lang: HTMLElement;

async function mountStore(): Promise<StoreModal> {
  const store = document.createElement("store-modal") as StoreModal;
  store.inline = true;
  document.body.appendChild(store);
  stores.push(store);
  await store.updateComplete;
  return store;
}

/** Waits for the store to finish its open (the catalog fetch included). */
async function settle(modal: StoreModal) {
  const state = modal as unknown as {
    catalogRequest: number;
    settledCatalogRequest: number;
  };
  await vi.waitFor(() =>
    expect(state.settledCatalogRequest).toBe(state.catalogRequest),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  await modal.updateComplete;
}

/** Serves this catalog from the cache and the network alike. */
function serve(cosmetics: Cosmetics, items: ResolvedCosmetic[]) {
  resolvedCatalog = items;
  vi.mocked(getCachedCosmetics).mockReturnValue(cosmetics);
  vi.mocked(fetchCosmetics).mockResolvedValue(cosmetics);
}

async function openOn(
  modal: StoreModal,
  args?: Record<string, unknown>,
): Promise<void> {
  modal.open(args);
  await settle(modal);
}

const cardKeys = (root: ParentNode) =>
  [...root.querySelectorAll<CosmeticCard>("cosmetic-card")].map(
    (c) => c.resolved.key,
  );

describe("store season", () => {
  Element.prototype.animate ??= () => ({ cancel: () => {} }) as Animation;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    localStorage.clear();
    lang = document.createElement("lang-selector");
    Object.assign(lang, {
      translations,
      defaultTranslations: translations,
      currentLang: "en",
    });
    document.body.appendChild(lang);
    resolvedCatalog = [skin("plain")];
    vi.mocked(fetchCosmetics).mockReset();
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog());
    vi.mocked(getCachedCosmetics).mockReset();
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    vi.mocked(refreshStaleCosmetics).mockReset();
    vi.mocked(refreshStaleCosmetics).mockReturnValue(false);
    vi.mocked(cosmeticsCacheIsStale).mockReset();
    vi.mocked(cosmeticsCacheIsStale).mockReturnValue(false);
    vi.mocked(resolveCosmetics).mockReset();
    vi.mocked(resolveCosmetics).mockImplementation(() => resolvedCatalog);
  });

  afterEach(() => {
    for (const mounted of stores.splice(0)) mounted.remove();
    lang.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("Season tab only while season is set; Last chance from lastChanceFrom", async () => {
    const modal = await mountStore();

    // No season: neither tab.
    serve(catalog(), [skin("plain")]);
    await openOn(modal);
    expect(tabKeys(modal)).not.toContain("season");
    expect(tabKeys(modal)).not.toContain("last_chance");
    modal.close();

    // A running season with something to buy: Season, after Featured.
    const live = season(20 * DAY);
    serve(catalog({ season: live }), [
      skin("plain"),
      seasonItem("snow", live.endsAt),
    ]);
    await openOn(modal, { tab: "season" });
    // Beside Featured, before Packs.
    expect(tabKeys(modal).indexOf("season")).toBe(
      tabKeys(modal).indexOf("packs") - 1,
    );
    expect(internals(modal).activeTab).toBe("season");
    const header = modal.querySelector('[data-store-season-header="season"]')!;
    expect(header.querySelector("h2")!.textContent).toContain("Season 1");
    expect(header.querySelector("sale-countdown")).toBeTruthy();
    expect(header.textContent).toContain(en.store.season_intro);
    expect(cardKeys(modal)).toEqual(["pattern:snow"]);
    expect(
      internals(modal).placementFor(modal.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "tab", tab: "season" });
    modal.close();

    // From lastChanceFrom, Last chance takes its place, and a Season link
    // lands on it. One shared deadline: a clock in the header, no feet.
    const late = season(2 * DAY);
    serve(catalog({ season: late }), [
      skin("plain"),
      seasonItem("snow", late.endsAt),
      seasonItem("ice", late.endsAt),
    ]);
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).toContain("last_chance");
    expect(tabKeys(modal)).not.toContain("season");
    expect(internals(modal).activeTab).toBe("last_chance");
    const strip = modal.querySelector(
      '[data-store-season-header="last_chance"]',
    )!;
    expect(strip.textContent).toContain(en.store.last_chance);
    expect(strip.querySelector("sale-countdown")).toBeTruthy();
    expect(strip.querySelector("[data-store-last-chance-mixed]")).toBeNull();
    expect(cardKeys(modal).sort()).toEqual(["pattern:ice", "pattern:snow"]);
    expect(modal.querySelector("[data-cosmetic-leaving]")).toBeNull();
    expect(
      internals(modal).placementFor(modal.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "tab", tab: "last_chance" });
  });

  it("decides the tabs once per open; a cold open decides once its catalog lands", async () => {
    const live = season(3 * DAY + HOUR);
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    resolvedCatalog = [seasonItem("snow", live.endsAt)];
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog({ season: live }));
    const modal = await mountStore();
    // Cold, from a news or Discord link: no catalog in hand as the store
    // opens, so the tabs are decided from the one its fetch brings, and the
    // link lands on Season.
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).toContain("season");
    expect(internals(modal).activeTab).toBe("season");
    expect(cardKeys(modal)).toEqual(["pattern:snow"]);
    modal.close();

    // Cold during the season's last chance, opened as the router does
    // (showPage opens the store, then open(args) follows on the open store):
    // a Season link lands on Last chance.
    const late = season(2 * DAY);
    resolvedCatalog = [seasonItem("ice", late.endsAt)];
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog({ season: late }));
    const routed = await mountStore();
    routed.open();
    routed.open({ tab: "season" });
    await settle(routed);
    expect(tabKeys(routed)).toContain("last_chance");
    expect(tabKeys(routed)).not.toContain("season");
    expect(internals(routed).activeTab).toBe("last_chance");
    routed.close();

    // Cold with nothing in the season to buy: neither tab, and the link
    // lands on Featured.
    resolvedCatalog = [skin("plain")];
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog({ season: live }));
    const empty = await mountStore();
    await openOn(empty, { tab: "season" });
    expect(tabKeys(empty)).not.toContain("season");
    expect(tabKeys(empty)).not.toContain("last_chance");
    expect(internals(empty).activeTab).toBe("featured");
    empty.close();

    resolvedCatalog = [seasonItem("snow", live.endsAt)];

    serve(catalog({ season: live }), [seasonItem("snow", live.endsAt)]);
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).toContain("season");
    // Crossing lastChanceFrom while open changes content, never the tabs.
    await vi.advanceTimersByTimeAsync(HOUR + 1000);
    await modal.updateComplete;
    expect(tabKeys(modal)).toContain("season");
    expect(tabKeys(modal)).not.toContain("last_chance");
  });

  it("a cold Season link whose first fetch fails lands once a later fetch succeeds", async () => {
    const live = season(3 * DAY + HOUR);
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    resolvedCatalog = [seasonItem("snow", live.endsAt)];
    vi.mocked(fetchCosmetics).mockResolvedValueOnce(null as never);
    const modal = await mountStore();
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).not.toContain("season");
    expect(internals(modal).activeTab).toBe("featured");

    // Signing in fetches again, and this one lands.
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog({ season: live }));
    await modal.onUserMe(false);
    await modal.updateComplete;
    expect(tabKeys(modal)).toContain("season");
    expect(internals(modal).activeTab).toBe("season");
  });

  /**
   * A warm open whose cached catalog is stale: `cached` is in hand as the
   * store opens, and the open's refetch brings `fresh` (or fails, for null).
   * Each resolves to its own items.
   */
  function serveStale(
    cached: Cosmetics,
    cachedItems: ResolvedCosmetic[],
    fresh: Cosmetics | null,
    freshItems: ResolvedCosmetic[],
  ) {
    vi.mocked(getCachedCosmetics).mockReturnValue(cached);
    vi.mocked(cosmeticsCacheIsStale).mockReturnValue(true);
    vi.mocked(refreshStaleCosmetics).mockReturnValue(true);
    vi.mocked(fetchCosmetics).mockResolvedValue(fresh as never);
    vi.mocked(resolveCosmetics).mockImplementation((cosmetics) =>
      fresh !== null && cosmetics === fresh ? freshItems : cachedItems,
    );
  }

  it("a stale cache with no season decides Season from the open's refetch", async () => {
    // Cached before the season started; it has started by this open.
    const live = season(10 * DAY);
    serveStale(catalog(), [skin("plain")], catalog({ season: live }), [
      skin("plain"),
      seasonItem("snow", live.endsAt),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).toContain("season");
    expect(internals(modal).activeTab).toBe("season");
    expect(cardKeys(modal)).toEqual(["pattern:snow"]);
    modal.close();

    // An untargeted open shows the tab too, and stays on Featured.
    const plain = await mountStore();
    await openOn(plain);
    expect(tabKeys(plain)).toContain("season");
    expect(internals(plain).activeTab).toBe("featured");
  });

  it("a stale cache decides Last chance from the open's refetch", async () => {
    // A limited item in its last-chance window that only the refetch has.
    const ember = skin("ember", {
      availability: "limited",
      availableUntil: at(2 * DAY),
      lastChanceFrom: at(-HOUR),
    });
    serveStale(catalog(), [skin("plain")], catalog(), [skin("plain"), ember]);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    expect(tabKeys(modal)).toContain("last_chance");
    expect(internals(modal).activeTab).toBe("last_chance");
    expect(cardKeys(modal)).toEqual(["pattern:ember"]);
    modal.close();

    // A Season link lands there as well, the season tab not showing.
    const routed = await mountStore();
    await openOn(routed, { tab: "season" });
    expect(tabKeys(routed)).not.toContain("season");
    expect(internals(routed).activeTab).toBe("last_chance");
  });

  it("a stale cache whose refetch fails decides from the cache and holds nothing", async () => {
    const state = (modal: StoreModal) =>
      modal as unknown as {
        wantedSeasonTab: string | null;
        seasonDecided: boolean;
      };
    // The cache has the season; the refetch hangs, then fails.
    const live = season(10 * DAY);
    let fail: (value: null) => void = () => {};
    serveStale(
      catalog({ season: live }),
      [skin("plain"), seasonItem("snow", live.endsAt)],
      null,
      [],
    );
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise((resolve) => (fail = resolve as typeof fail)),
    );
    const modal = await mountStore();
    modal.open({ tab: "season" });
    await vi.advanceTimersByTimeAsync(0);
    // While the refetch is out, the open hasn't decided, and holds the link.
    expect(state(modal).seasonDecided).toBe(false);
    expect(state(modal).wantedSeasonTab).toBe("season");
    expect(internals(modal).activeTab).toBe("season");
    fail(null);
    await settle(modal);
    // It fails: the stale catalog decides, and the link is let go.
    expect(state(modal).seasonDecided).toBe(true);
    expect(state(modal).wantedSeasonTab).toBeNull();
    expect(tabKeys(modal)).toContain("season");
    expect(internals(modal).activeTab).toBe("season");
    modal.close();

    // With no season in the cache, the link lands on Featured, held by
    // nothing: a later fetch with a season (a sign-in) doesn't move it.
    const bare = catalog();
    serveStale(bare, [skin("plain")], null, []);
    const empty = await mountStore();
    await openOn(empty, { tab: "season" });
    expect(state(empty).wantedSeasonTab).toBeNull();
    expect(tabKeys(empty)).not.toContain("season");
    expect(internals(empty).activeTab).toBe("featured");
    const fresh = catalog({ season: live });
    vi.mocked(fetchCosmetics).mockResolvedValue(fresh);
    vi.mocked(resolveCosmetics).mockImplementation((cosmetics) =>
      cosmetics === fresh
        ? [skin("plain"), seasonItem("snow", live.endsAt)]
        : [skin("plain")],
    );
    await empty.onUserMe(false);
    await empty.updateComplete;
    expect(internals(empty).activeTab).toBe("featured");
  });

  it("a stale cache's Season tab that the refetch drops isn't left open", async () => {
    // Cached while the season ran; the refetch no longer has it.
    const live = season(10 * DAY);
    serveStale(
      catalog({ season: live }),
      [skin("plain"), seasonItem("snow", live.endsAt)],
      catalog(),
      [skin("plain")],
    );
    const modal = await mountStore();
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).not.toContain("season");
    expect(internals(modal).activeTab).toBe("featured");
  });

  it("a stale cache's Season link goes to Last chance when the refetch has only that", async () => {
    const live = season(10 * DAY);
    const cachedItems = [skin("plain"), seasonItem("snow", live.endsAt)];
    // The refetch drops the season but brings a last-chance limited item.
    const ember = skin("ember", {
      availability: "limited",
      availableUntil: at(2 * DAY),
      lastChanceFrom: at(-HOUR),
    });
    serveStale(catalog({ season: live }), cachedItems, catalog(), [
      skin("plain"),
      ember,
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).not.toContain("season");
    expect(internals(modal).activeTab).toBe("last_chance");
    expect(cardKeys(modal)).toEqual(["pattern:ember"]);
    modal.close();

    // A player who picked another tab during the refetch stays there.
    let land: (value: Cosmetics) => void = () => {};
    const fresh = catalog();
    serveStale(catalog({ season: live }), cachedItems, fresh, [
      skin("plain"),
      ember,
    ]);
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise((resolve) => (land = resolve as typeof land)),
    );
    const moved = await mountStore();
    moved.open({ tab: "season" });
    await vi.advanceTimersByTimeAsync(0);
    moved.setActiveTab("packs");
    land(fresh);
    await settle(moved);
    expect(tabKeys(moved)).toContain("last_chance");
    expect(internals(moved).activeTab).toBe("packs");
  });

  /** The shop_tab events this store sends, live. Call before it opens. */
  function shopTabs(modal: StoreModal): object[] {
    const sent: { event: string }[] = [];
    (modal as unknown as { tracker: StoreTracker }).tracker = new StoreTracker({
      events: {
        track: (e) => void (e.event === "shop_tab" && sent.push(e)),
        flush: () => {},
        onHide: () => () => {},
      },
    });
    return sent;
  }

  it("a cold link's landing isn't a shop_tab; a tab the player picks is", async () => {
    const live = season(10 * DAY);
    const fresh = catalog({ season: live });
    resolvedCatalog = [skin("plain"), seasonItem("snow", live.endsAt)];
    vi.mocked(fetchCosmetics).mockResolvedValue(fresh);
    const modal = await mountStore();
    const tabs = shopTabs(modal);
    await openOn(modal, { tab: "season" });
    expect(internals(modal).activeTab).toBe("season");
    expect(tabs).toEqual([]);
    modal.setActiveTab("packs");
    modal.setActiveTab("season");
    expect(tabs).toEqual([
      { event: "shop_tab", tab: "packs" },
      { event: "shop_tab", tab: "season" },
    ]);
    modal.close();

    // Picked while the catalog is still on its way: the player's, so counted.
    let arrive: (value: Cosmetics) => void = () => {};
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise((resolve) => (arrive = resolve as typeof arrive)),
    );
    const early = await mountStore();
    const picked = shopTabs(early);
    early.open({ tab: "season" });
    await vi.advanceTimersByTimeAsync(0);
    early.setActiveTab("cosmetics");
    arrive(fresh);
    await settle(early);
    expect(internals(early).activeTab).toBe("cosmetics");
    expect(picked).toEqual([
      { event: "shop_tab", tab: "cosmetics", sub_tab: "patterns" },
    ]);
  });

  it("season end schedules one jittered refetch, no zero-delay loop", async () => {
    const ending = season(60_000);
    const stale = catalog({ season: ending });
    serve(stale, [skin("plain"), seasonItem("snow", ending.endsAt)]);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    expect(internals(modal).activeTab).toBe("last_chance");
    expect(cardKeys(modal)).toEqual(["pattern:snow"]);
    const fetchesAtOpen = vi.mocked(fetchCosmetics).mock.calls.length;
    const timeouts = vi.spyOn(globalThis, "setTimeout");

    // The season ends: the placeholder, and no fetch yet (the jitter).
    await vi.advanceTimersByTimeAsync(60_500);
    await modal.updateComplete;
    const placeholder = modal.querySelector(
      "[data-store-surface-placeholder]",
    )!;
    expect(placeholder).toBeTruthy();
    const status = placeholder.querySelector('[role="status"]')!;
    expect(status.textContent).toContain(en.store.season_updating);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(modal.querySelector("cosmetic-card")).toBeNull();
    expect(
      modal
        .querySelector('[data-store-season-header="last_chance"]')!
        .querySelector("sale-countdown"),
    ).toBeNull();
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetchesAtOpen);
    const delays = () => timeouts.mock.calls.map(([, delay]) => delay ?? 0);
    expect(delays()).toContain(1 + Math.floor(0.5 * (30_000 - 1)));
    expect(delays().filter((delay) => delay === 0)).toEqual([]);

    // After the jitter, one fetch. The API's cache still has the season.
    vi.mocked(fetchCosmetics).mockResolvedValueOnce(stale);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetchesAtOpen + 1);
    await modal.updateComplete;
    expect(
      modal.querySelector("[data-store-surface-placeholder]"),
    ).toBeTruthy();

    // A retry 15 s later (never at once) gets the season gone.
    serve(catalog(), [skin("plain")]);
    await vi.advanceTimersByTimeAsync(13_000);
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetchesAtOpen + 1);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() =>
      expect(modal.textContent).toContain(en.store.season_over),
    );
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetchesAtOpen + 2);
    expect(modal.querySelector("[data-store-surface-placeholder]")).toBeNull();
    expect(delays().filter((delay) => delay === 0)).toEqual([]);

    // Done: nothing more is fetched.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetchesAtOpen + 2);
  });

  it("a store open across the season end keeps the jitter when a render sees it first", async () => {
    const ending = season(60_000);
    serve(catalog({ season: ending }), [seasonItem("snow", ending.endsAt)]);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    const before = vi.mocked(fetchCosmetics).mock.calls.length;

    // A render lands just after the end, before any timer runs: the
    // placeholder, but no fetch until the jitter (here 15 s).
    vi.setSystemTime(NOW + 62_000);
    modal.requestUpdate();
    await modal.updateComplete;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      modal.querySelector("[data-store-surface-placeholder]"),
    ).toBeTruthy();
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(before + 1);
  });

  it("a season seen ended before its timer ran refetches at once, then shows the section error once retries run out", async () => {
    const ending = season(30_000);
    const stale = catalog({ season: ending });
    serve(stale, [seasonItem("snow", ending.endsAt)]);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    expect(internals(modal).activeTab).toBe("last_chance");
    const before = vi.mocked(fetchCosmetics).mock.calls.length;

    // The clock jumps past the end before the end timer runs (a throttled
    // background tab, say): the next render starts the refetch, no jitter.
    // Focus in the cards moves to the strip.
    modal
      .querySelector<HTMLElement>("cosmetic-card [data-cosmetic-main]")!
      .focus();
    vi.setSystemTime(NOW + 60_000);
    modal.requestUpdate();
    await modal.updateComplete;
    await modal.updateComplete;
    expect(document.activeElement).toBe(
      modal.querySelector("[data-store-surface-strip]"),
    );
    expect(
      modal.querySelector("[data-store-surface-placeholder]"),
    ).toBeTruthy();
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(before + 1);

    // Every retry still has the ended season: the section error, never the
    // stale cards, and the loop stops.
    // Retries are 15 s ±20%.
    await vi.advanceTimersByTimeAsync(9 * 18_000);
    await vi.waitFor(() =>
      expect(modal.querySelector("[data-store-surface-error]")).toBeTruthy(),
    );
    expect(modal.querySelector("cosmetic-card")).toBeNull();
    const fetches = vi.mocked(fetchCosmetics).mock.calls.length;
    expect(fetches).toBe(before + 9);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetches);

    // Retry runs that period's loop again.
    serve(catalog(), [skin("plain")]);
    modal
      .querySelector<HTMLButtonElement>("[data-store-surface-retry]")!
      .click();
    await vi.waitFor(() =>
      expect(modal.textContent).toContain(en.store.season_over),
    );
  });

  it("a season that ends while open shows the next season once it lands, not season_over", async () => {
    // No last chance window, so the Season tab shows to the end.
    const ending = season(60_000, { lastChanceFrom: at(60_000) });
    serve(catalog({ season: ending }), [seasonItem("snow", ending.endsAt)]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "season" });
    expect(internals(modal).activeTab).toBe("season");

    // Season 2 starts as Season 1 ends; the refetch brings it.
    const next = {
      ...season(60 * DAY),
      slug: "s2",
      name: "Season 2",
      startsAt: at(60_000),
    };
    serve(catalog({ season: next }), [seasonItem("frost", next.endsAt)]);
    await vi.advanceTimersByTimeAsync(61_000);
    await vi.waitFor(() => expect(cardKeys(modal)).toEqual(["pattern:frost"]));
    expect(modal.textContent).not.toContain(en.store.season_over);
    expect(
      modal.querySelector('[data-store-season-header="season"] h2')!
        .textContent,
    ).toContain("Season 2");
  });

  it("Last chance keeps a limited item still in its window after the season ends", async () => {
    const ending = season(60_000);
    const comet = skin("comet", {
      availability: "limited",
      availableUntil: at(DAY),
      leavingSoonFrom: at(-DAY),
      lastChanceFrom: at(-HOUR),
    });
    serve(catalog({ season: ending }), [
      seasonItem("snow", ending.endsAt),
      comet,
    ]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    expect(cardKeys(modal).sort()).toEqual(["pattern:comet", "pattern:snow"]);

    // The season ends: its item gives way to the placeholder, and comet,
    // still on sale, stays, while the refetch runs...
    vi.mocked(fetchCosmetics).mockResolvedValue(null as never);
    await vi.advanceTimersByTimeAsync(60_500);
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:comet"]);
    expect(
      modal.querySelector("[data-store-surface-placeholder]"),
    ).toBeTruthy();
    // ...and when it gives up: the section error, comet still there.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await vi.waitFor(() =>
      expect(modal.querySelector("[data-store-surface-error]")).toBeTruthy(),
    );
    expect(cardKeys(modal)).toEqual(["pattern:comet"]);

    // The next catalog lands (its Retry): comet alone, no season over.
    serve(catalog(), [comet]);
    modal
      .querySelector<HTMLButtonElement>("[data-store-surface-retry]")!
      .click();
    await vi.waitFor(() => expect(cardKeys(modal)).toEqual(["pattern:comet"]));
    await vi.waitFor(() =>
      expect(modal.querySelector("[data-store-surface-error]")).toBeNull(),
    );
    expect(modal.textContent).not.toContain(en.store.season_over);
  });

  it("Leaving foot on a limited item from leavingSoonFrom", async () => {
    const comet = skin("comet", {
      availability: "limited",
      availableUntil: at(3 * DAY),
      leavingSoonFrom: at(HOUR),
      lastChanceFrom: at(2 * DAY),
      newUntil: at(5 * DAY),
    });
    serve(catalog(), [skin("plain"), comet]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics" });
    const card = () =>
      [...modal.querySelectorAll<CosmeticCard>("cosmetic-card")].find(
        (c) => c.resolved.key === "pattern:comet",
      )!;
    expect(card()).toBeTruthy();
    expect(card().querySelector("[data-cosmetic-leaving]")).toBeNull();
    expect(card().querySelector("[data-cosmetic-new]")).toBeTruthy();

    // At its leavingSoonFrom the foot starts, and the New band gives way.
    await vi.advanceTimersByTimeAsync(HOUR + 1000);
    await modal.updateComplete;
    await card().updateComplete;
    const foot = card().querySelector("[data-cosmetic-leaving]")!;
    expect(foot).toBeTruthy();
    expect(foot.textContent).toContain(en.store.leaving_in);
    const countdown = foot.querySelector("sale-countdown")!;
    // Two units, like the swap clock: never shorter than what is left.
    expect(countdown.querySelector('[aria-hidden="true"]')!.textContent).toBe(
      "2d 23h",
    );
    expect(countdown.querySelector(".sr-only")!.textContent).toBe(
      "Leaving the store in 2 days and 23 hours",
    );
    expect(card().querySelector("[data-cosmetic-new]")).toBeNull();
    // The plain skin has no foot.
    const plain = [
      ...modal.querySelectorAll<CosmeticCard>("cosmetic-card"),
    ].find((c) => c.resolved.key === "pattern:plain")!;
    expect(plain.querySelector("[data-cosmetic-leaving]")).toBeNull();

    // From its lastChanceFrom it is on Last chance, from the next open.
    modal.close();
    vi.setSystemTime(NOW + 2 * DAY + HOUR);
    await openOn(modal, { tab: "last_chance" });
    expect(internals(modal).activeTab).toBe("last_chance");
    expect(cardKeys(modal)).toEqual(["pattern:comet"]);

    // Once its window closes it leaves every list at once.
    await vi.advanceTimersByTimeAsync(DAY);
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual([]);
    expect(modal.textContent).toContain(en.store.last_chance_empty);
  });

  it("the Leaving countdown never rounds a deadline down", async () => {
    await mountStore();
    const MINUTE = 60_000;
    const left = (ms: number) => [
      leavingShort(at(ms), NOW),
      leavingSpoken(at(ms), NOW),
    ];
    // 2d 23h 58m 30s left: the days form rounds up to the whole hour.
    expect(left(3 * DAY - MINUTE - 30_000)).toEqual([
      "3d 0h",
      "Leaving the store in 3 days",
    ]);
    expect(left(2 * DAY + 5 * HOUR + 10 * MINUTE)).toEqual([
      "2d 6h",
      "Leaving the store in 2 days and 6 hours",
    ]);
    // Exactly on an hour it stays; a second past it reads the next hour.
    expect(left(47 * HOUR)).toEqual([
      "1d 23h",
      "Leaving the store in 1 day and 23 hours",
    ]);
    expect(left(47 * HOUR + 1000)).toEqual([
      "2d 0h",
      "Leaving the store in 2 days",
    ]);
    expect(left(46 * HOUR + 59 * MINUTE + 59_000)).toEqual([
      "1d 23h",
      "Leaving the store in 1 day and 23 hours",
    ]);
    // The hours form rounds up to the minute.
    expect(left(23 * HOUR + 59 * MINUTE)).toEqual([
      "23h 59m",
      "Leaving the store in 23 hours and 59 minutes",
    ]);
    expect(left(23 * HOUR + 58 * MINUTE + 1000)).toEqual([
      "23h 59m",
      "Leaving the store in 23 hours and 59 minutes",
    ]);
    expect(left(4 * HOUR + 59 * MINUTE + 59_000)).toEqual([
      "5h 0m",
      "Leaving the store in 5 hours",
    ]);
    // A second past 23h 59m is a full day.
    expect(left(23 * HOUR + 59 * MINUTE + 1000)).toEqual([
      "1d 0h",
      "Leaving the store in 1 day",
    ]);
    // On the hour, the spoken phrase drops the zero.
    expect(left(2 * DAY)).toEqual(["2d 0h", "Leaving the store in 2 days"]);
    expect(left(HOUR)).toEqual(["1h 0m", "Leaving the store in 1 hour"]);
    expect(left(45 * MINUTE)).toEqual([
      "45m",
      "Leaving the store in 45 minutes",
    ]);
    // A part-minute left reads as a minute, never zero.
    expect(left(10_000)).toEqual(["1m", "Leaving the store in 1 minute"]);
  });

  it("the Season tab lists owned items last, with no feet, and a limited item's last chance on top", async () => {
    const live = season(20 * DAY, { leavingSoonFrom: at(-DAY) });
    const flare = skin("flare", {
      availability: "limited",
      availableUntil: at(2 * DAY),
      leavingSoonFrom: at(-DAY),
      lastChanceFrom: at(-HOUR),
    });
    serve(catalog({ season: live }), [
      seasonItem("owned", live.endsAt, "owned"),
      seasonItem("snow", live.endsAt),
      flare,
    ]);
    const modal = await mountStore();
    internals(modal).userMeResponse = { player: {} } as never;
    await openOn(modal, { tab: "season" });
    expect(tabKeys(modal)).not.toContain("last_chance");

    const section = modal.querySelector("[data-store-last-chance-section]")!;
    expect(cardKeys(section)).toEqual(["pattern:flare"]);
    expect(section.querySelector("[data-cosmetic-leaving]")).toBeTruthy();
    const body = modal.querySelector("[data-store-season-body]")!;
    const grids = body.querySelectorAll("[data-store-grid]");
    const grid = grids[grids.length - 1];
    expect(cardKeys(grid)).toEqual(["pattern:snow", "pattern:owned"]);
    expect(grid.querySelector("[data-cosmetic-leaving]")).toBeNull();
    expect(grid.querySelectorAll("[data-store-status]")).toHaveLength(1);
    expect(modal.textContent).not.toContain(en.store.season_all_owned);
  });

  it("mixed deadlines on Last chance: the header says so and every card keeps its foot", async () => {
    const ending = season(2 * DAY);
    serve(catalog({ season: ending }), [
      seasonItem("snow", ending.endsAt),
      skin("flare", {
        availability: "limited",
        availableUntil: at(DAY),
        leavingSoonFrom: at(-DAY),
        lastChanceFrom: at(-HOUR),
      }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "last_chance" });
    const strip = modal.querySelector(
      '[data-store-season-header="last_chance"]',
    )!;
    expect(strip.textContent).toContain(en.store.last_chance_mixed);
    expect(strip.querySelector("sale-countdown")).toBeNull();
    expect(modal.querySelectorAll("[data-cosmetic-leaving]")).toHaveLength(2);
  });

  it("an effect whose window closes leaves the Effects list in the same tick", async () => {
    const wake: ResolvedCosmetic = {
      type: "effect",
      cosmetic: {
        name: "wake",
        effectType: "transportShipTrail",
        attributes: { colors: ["#ffffff"] },
        product: null,
        priceHard: 120,
        rarity: "rare",
        affiliateCode: null,
        availability: "limited",
        availableUntil: at(60_000),
        leavingSoonFrom: at(-DAY),
        lastChanceFrom: at(-HOUR),
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: "effect:transportShipTrail:wake",
      effectType: "transportShipTrail",
    };
    serve(catalog(), [skin("plain"), wake]);
    const modal = await mountStore();
    await openOn(modal, { tab: "effects" });
    const grid = modal.querySelector("effects-grid")!;
    await (grid as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
    expect(cardKeys(grid)).toEqual(["effect:transportShipTrail:wake"]);

    // Its window closes: gone at once, before any refetch lands.
    vi.mocked(fetchCosmetics).mockReturnValue(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(60_500);
    await (grid as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
    expect(cardKeys(grid)).toEqual([]);
  });

  it("no season block and no limited items renders the store as before", async () => {
    serve(catalog(), [skin("plain")]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics" });
    expect(tabKeys(modal)).toEqual([
      "packs",
      "subscriptions",
      "bundles",
      "cosmetics",
      "effects",
      "tribes",
    ]);
    expect(modal.querySelector("[data-cosmetic-leaving]")).toBeNull();
    const fetches = vi.mocked(fetchCosmetics).mock.calls.length;
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // No catalog-change timer or refetch with nothing timed.
    expect(vi.mocked(fetchCosmetics).mock.calls.length).toBe(fetches);
    expect(timeouts.mock.calls.filter(([, delay]) => !delay)).toEqual([]);
  });
});
