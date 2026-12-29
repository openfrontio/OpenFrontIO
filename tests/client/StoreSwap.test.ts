import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../resources/lang/en.json";
import type { CosmeticCard } from "../../src/client/components/CosmeticCard";
import {
  cosmeticsCacheIsStale,
  fetchCosmetics,
  getCachedCosmetics,
  refreshStaleCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import { noteServerDate, resetServerClock } from "../../src/client/ServerClock";
import "../../src/client/Store";
import type { StoreModal } from "../../src/client/Store";
import { StoreTracker } from "../../src/client/tracking/StoreTracking";

// The weekly swap in the store (UX§3, §4, §5.4, §7): the merged New view with
// its New, Back and Classic bands, Leaving soon (the Cosmetics sub-tab and
// Today's section), the swap clock, Today's Last chance section, and the
// refetch keyed by the swap's weekKey.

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
  cosmeticsSubTab: string;
  userMeResponse: UserMeResponse | false;
  modalConfig(): { tabs?: { key: string }[] };
  placementFor(el: Element): unknown;
  setActiveTab(key: string): void;
};
const internals = (modal: StoreModal) => modal as unknown as Internals;

// Thursday 10 Dec 2026, 12:00 UTC: the next swap is Monday 14 Dec, 00:00.
const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const NEXT_SWAP = at(3 * DAY + 12 * HOUR);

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
      availability: "rotation",
      ...extra,
    } as never,
    colorPalette: null,
    relationship,
    key: `pattern:${name}`,
  };
}

/** An announced swap leaver: availableUntil is the next swap. */
const leaver = (name: string, extra: Record<string, unknown> = {}) =>
  skin(name, { availableUntil: NEXT_SWAP, ...extra });

/** This week's swap block. */
function swap(extra: Record<string, unknown> = {}) {
  return {
    weekKey: "2026-12-07",
    startsAt: at(-3 * DAY - 12 * HOUR),
    nextSwapAt: NEXT_SWAP,
    leavingAnnouncedAt: at(-12 * HOUR),
    leaving: [],
    arrived: [],
    ...extra,
  };
}

function catalog(extra: Record<string, unknown> = {}): Cosmetics {
  return { patterns: {}, flags: {}, promotions: [], ...extra } as never;
}

// translateText reads flat keys ("store.leaving_soon"), as LangSelector does.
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
const store = en.store;

let resolvedCatalog: ResolvedCosmetic[];
const mounted: StoreModal[] = [];
let lang: HTMLElement;

async function mountStore(): Promise<StoreModal> {
  const modal = document.createElement("store-modal") as StoreModal;
  modal.inline = true;
  document.body.appendChild(modal);
  mounted.push(modal);
  await modal.updateComplete;
  return modal;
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

const cards = (root: ParentNode) => [
  ...root.querySelectorAll<CosmeticCard>("cosmetic-card"),
];
const cardKeys = (root: ParentNode) => cards(root).map((c) => c.resolved.key);
const cardFor = (root: ParentNode, key: string) =>
  cards(root).find((c) => c.resolved.key === key)!;
const subTabs = (modal: StoreModal) =>
  [...modal.querySelectorAll<HTMLElement>("[data-store-subtab]")].map(
    (b) => b.dataset.storeSubtab,
  );
const fetches = () => vi.mocked(fetchCosmetics).mock.calls.length;

describe("store swap", () => {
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
    for (const modal of mounted.splice(0)) modal.remove();
    lang.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    resetServerClock();
  });

  it("New with one Back card and no new items schedules no zero-delay timer", async () => {
    serve(
      catalog({
        catalog: swap({ arrived: [{ key: "pattern:echo", why: "back" }] }),
      }),
      [skin("plain"), skin("echo")],
    );
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "new" });
    expect(internals(modal).cosmeticsSubTab).toBe("new");
    expect(subTabs(modal)).toContain("new");
    expect(cardKeys(modal)).toEqual(["pattern:echo"]);

    // The Back band: aria-hidden, with its sr-only phrase. Never New.
    const echo = cardFor(modal, "pattern:echo");
    const band = echo.querySelector('[data-cosmetic-band="back"]')!;
    expect(band).toBeTruthy();
    expect(band.textContent).toContain(store.back_badge);
    expect(echo.querySelector("[data-cosmetic-new]")).toBeNull();
    expect(echo.textContent).toContain(store.back_badge_sr);
    expect(echo.querySelector("[data-cosmetic-leaving]")).toBeNull();

    // The strip: "New this week", its intro, and the swap clock.
    const strip = modal.querySelector('[data-store-swap-strip="new"]')!;
    expect(strip.querySelector("h2")!.textContent).toContain(
      store.new_this_week,
    );
    expect(strip.textContent).toContain(store.new_this_week_intro);
    const clock = strip.querySelector("[data-store-swap-clock]")!;
    expect(clock.textContent).toContain(store.next_swap_in);
    const countdown = clock.querySelector<
      HTMLElement & {
        updateComplete: Promise<unknown>;
      }
    >('sale-countdown[format="duration"]')!;
    await countdown.updateComplete;
    expect(countdown.textContent).toContain("3d 12h");

    // Redraws schedule nothing at zero delay: no busy loop.
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    for (let i = 0; i < 3; i++) {
      modal.requestUpdate();
      await modal.updateComplete;
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(timeouts.mock.calls.filter(([, delay]) => !delay)).toEqual([]);
    expect(cardKeys(modal)).toEqual(["pattern:echo"]);
  });

  it("a cold sub=leaving link decides Leaving soon from the newest fetch, not an overtaken one", async () => {
    const leavingCatalog = catalog({
      catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
      nextChangeAt: NEXT_SWAP,
    });
    resolvedCatalog = [skin("plain"), leaver("echo")];
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    const answers: ((value: Cosmetics) => void)[] = [];
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise<Cosmetics>((resolve) => answers.push(resolve)),
    );
    const modal = await mountStore();
    // As the router does: showPage opens the store, then open(args) follows
    // on the open store. Both fetch, the catalog being cold.
    modal.open();
    modal.open({ tab: "cosmetics", sub: "leaving" });
    expect(answers).toHaveLength(2);
    // The first, overtaken fetch lands first, with no leavers: its answer
    // isn't kept, and its open must not decide from it.
    const noLeavers = catalog({ catalog: swap(), nextChangeAt: NEXT_SWAP });
    answers[0](noLeavers);
    await vi.advanceTimersByTimeAsync(0);
    await modal.updateComplete;
    expect((modal as unknown as { cosmetics: unknown }).cosmetics).toBeNull();
    answers[1](leavingCatalog);
    await settle(modal);
    expect(internals(modal).activeTab).toBe("cosmetics");
    expect(internals(modal).cosmeticsSubTab).toBe("leaving");
    expect(subTabs(modal)).toContain("leaving");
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

  it("a cold sub=leaving link with nothing leaving lands without a shop_tab", async () => {
    vi.mocked(getCachedCosmetics).mockReturnValue(null);
    vi.mocked(fetchCosmetics).mockResolvedValue(catalog({ catalog: swap() }));
    resolvedCatalog = [skin("plain")];
    const modal = await mountStore();
    const tabs = shopTabs(modal);
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    expect(internals(modal).activeTab).not.toBe("cosmetics");
    expect(tabs).toEqual([]);
    // Patterns is the player's own pick.
    internals(modal).setActiveTab("cosmetics");
    expect(tabs).toEqual([
      { event: "shop_tab", tab: "cosmetics", sub_tab: "patterns" },
    ]);
  });

  it("Leaving soon never appears mid-open; sub=leaving opens it", async () => {
    const fresh = skin("fresh", { newUntil: at(5 * DAY) });
    // Monday to Thursday: nothing announced. A `sub=leaving` link lands on
    // Today, as untargeted.
    serve(catalog({ catalog: swap(), nextChangeAt: at(HOUR) }), [
      skin("plain"),
      fresh,
    ]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    expect(internals(modal).activeTab).toBe("featured");
    expect(modal.querySelector('[data-featured-section="leaving"]')).toBeNull();
    internals(modal).setActiveTab("cosmetics");
    await modal.updateComplete;
    expect(subTabs(modal)).not.toContain("leaving");

    // The Friday announcement lands through the nextChangeAt refetch: the
    // sub-tab doesn't join mid-open, but Today's section (content) does.
    serve(
      catalog({
        catalog: swap({
          leaving: [
            { key: "pattern:echo", why: "rotating" },
            { key: "pattern:dusk", why: "rotating" },
          ],
        }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), fresh, leaver("echo"), leaver("dusk")],
    );
    await vi.advanceTimersByTimeAsync(HOUR + 1_000);
    await modal.updateComplete;
    expect(subTabs(modal)).not.toContain("leaving");
    internals(modal).setActiveTab("featured");
    await modal.updateComplete;
    const section = modal.querySelector('[data-featured-section="leaving"]')!;
    expect(section).toBeTruthy();
    expect(section.querySelector("h3")!.textContent).toContain(
      store.leaving_soon,
    );
    expect(section.querySelector("[data-store-swap-clock]")).toBeTruthy();
    expect(cardKeys(section)).toEqual(["pattern:echo", "pattern:dusk"]);
    // No foot: the heading gives the one instant they share.
    expect(section.querySelector("[data-cosmetic-leaving]")).toBeNull();
    // Hidden this open, so no "See all".
    expect(section.querySelector("[data-featured-see-all]")).toBeNull();
    expect(
      internals(modal).placementFor(section.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "featured", section: "leaving" });
    modal.close();

    // The next open shows the sub-tab, and `sub=leaving` opens it.
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    expect(internals(modal).activeTab).toBe("cosmetics");
    expect(internals(modal).cosmeticsSubTab).toBe("leaving");
    expect(subTabs(modal)).toEqual(
      expect.arrayContaining(["new", "leaving", "patterns"]),
    );
    expect(subTabs(modal).indexOf("leaving")).toBe(
      subTabs(modal).indexOf("patterns") - 1,
    );
    const strip = modal.querySelector('[data-store-swap-strip="leaving"]')!;
    expect(strip.querySelector("h2")!.textContent).toContain(
      store.leaving_soon,
    );
    expect(strip.textContent).toContain(store.leaving_soon_intro);
    expect(strip.querySelector("[data-store-swap-clock]")).toBeTruthy();
    expect(cardKeys(modal)).toEqual(["pattern:echo", "pattern:dusk"]);
    expect(modal.querySelector("[data-cosmetic-leaving]")).toBeNull();
    expect(
      internals(modal).placementFor(modal.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "tab", tab: "cosmetics", subTab: "leaving" });

    // Skins keeps the foot on leavers.
    modal.querySelector<HTMLElement>('[data-store-subtab="patterns"]')!.click();
    await modal.updateComplete;
    await cardFor(modal, "pattern:echo").updateComplete;
    expect(
      cardFor(modal, "pattern:echo").querySelector("[data-cosmetic-leaving]"),
    ).toBeTruthy();
  });

  it("classic arrival shows Classic, not New or Back", async () => {
    serve(
      catalog({
        catalog: swap({
          arrived: [
            { key: "pattern:relic", why: "classic" },
            { key: "pattern:echo", why: "back" },
          ],
        }),
      }),
      [
        skin("plain"),
        // A dormant item that joined, with a running newUntil: still Classic.
        skin("relic", { classic: true, newUntil: at(5 * DAY) }),
        skin("echo"),
        skin("fresh", { newUntil: at(5 * DAY) }),
        // An earlier week's Classic item: Classic in Skins, not in New.
        skin("vintage", { classic: true }),
      ],
    );
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "new" });
    // New first, then this week's returns in `arrived` order.
    expect(cardKeys(modal)).toEqual([
      "pattern:fresh",
      "pattern:relic",
      "pattern:echo",
    ]);
    const band = (key: string) =>
      [
        ...cardFor(modal, key).querySelectorAll<HTMLElement>(
          "[data-cosmetic-band]",
        ),
      ].map((el) => el.dataset.cosmeticBand);
    expect(band("pattern:relic")).toEqual(["classic"]);
    expect(
      cardFor(modal, "pattern:relic").querySelector("[data-cosmetic-new]"),
    ).toBeNull();
    expect(
      cardFor(modal, "pattern:relic").querySelector(
        '[data-cosmetic-band="classic"]',
      )!.textContent,
    ).toContain(store.band_classic);
    expect(band("pattern:echo")).toEqual(["back"]);
    expect(band("pattern:fresh")).toEqual(["new"]);

    modal.querySelector<HTMLElement>('[data-store-subtab="patterns"]')!.click();
    await modal.updateComplete;
    expect(band("pattern:vintage")).toEqual(["classic"]);
    expect(band("pattern:plain")).toEqual([]);
  });

  it("rotating leaver says may come back; retired leaver never says for good", async () => {
    const leavers = [leaver("echo"), leaver("dusk", { retired: true })];
    serve(
      catalog({
        catalog: swap({
          leaving: [
            { key: "pattern:echo", why: "rotating" },
            { key: "pattern:dusk", why: "rotating" },
          ],
        }),
      }),
      [skin("plain"), ...leavers],
    );
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    const strip = () =>
      modal.querySelector('[data-store-swap-strip="leaving"]')!;
    expect(strip().textContent).toContain(store.leaving_may_return);
    modal.close();

    // One retired leaver: the line goes, and nothing says "for good".
    serve(
      catalog({
        catalog: swap({
          leaving: [
            { key: "pattern:echo", why: "rotating" },
            { key: "pattern:dusk", why: "retired" },
          ],
        }),
      }),
      [skin("plain"), ...leavers],
    );
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    expect(cardKeys(modal)).toEqual(["pattern:echo", "pattern:dusk"]);
    expect(strip().textContent).toContain(store.leaving_soon_intro);
    expect(strip().textContent).not.toContain(store.leaving_may_return);
    const leavingText = () =>
      (modal.querySelector("[data-store-swap-strip]")?.textContent ?? "") +
      (modal.querySelector("[data-store-grid]")?.textContent ?? "") +
      (modal.querySelector('[data-featured-section="leaving"]')?.textContent ??
        "");
    for (const phrase of [/for good/i, /\bnever\b/i, /last chance/i]) {
      expect(leavingText()).not.toMatch(phrase);
    }
    internals(modal).setActiveTab("featured");
    await modal.updateComplete;
    expect(
      modal.querySelector('[data-featured-section="leaving"]'),
    ).toBeTruthy();
    for (const phrase of [/for good/i, /\bnever\b/i, /last chance/i]) {
      expect(leavingText()).not.toMatch(phrase);
    }
  });

  it("no second refetch within 60 s when weekKey and nextChangeAt are unchanged", async () => {
    const stale = catalog({ catalog: swap(), nextChangeAt: at(MINUTE) });
    serve(stale, [skin("plain"), skin("fresh", { newUntil: at(5 * DAY) })]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics" });
    const atOpen = fetches();

    // nextChangeAt passes: one refetch after the (1 ms) jitter. The API's
    // cache answers with the same week and the same nextChangeAt.
    await vi.advanceTimersByTimeAsync(MINUTE + 1_000);
    expect(fetches()).toBe(atOpen + 1);

    // So the next attempt waits at least 60 s, not the usual 15 s.
    await vi.advanceTimersByTimeAsync(58_000);
    expect(fetches()).toBe(atOpen + 1);

    // Then the store day's catalog arrives, and the loop is done.
    serve(catalog({ catalog: swap(), nextChangeAt: at(DAY) }), [
      skin("plain"),
      skin("fresh", { newUntil: at(5 * DAY) }),
    ]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetches()).toBe(atOpen + 2);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(fetches()).toBe(atOpen + 2);
  });

  it("at the swap the swap surfaces show the placeholder, then the new week", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    const oldWeek = catalog({
      catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
      nextChangeAt: NEXT_SWAP,
    });
    serve(oldWeek, [skin("plain"), leaver("echo")]);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    expect(cardKeys(modal)).toEqual(["pattern:echo"]);
    const atOpen = fetches();

    // The swap: the leaver is gone from every list at once, and the Leaving
    // view shows the placeholder (status beside, never inside, the busy block).
    await vi.advanceTimersByTimeAsync(MINUTE + 500);
    await modal.updateComplete;
    const placeholder = modal.querySelector(
      "[data-store-surface-placeholder]",
    )!;
    expect(placeholder).toBeTruthy();
    const status = placeholder.querySelector('[role="status"]')!;
    expect(status.textContent).toContain(store.swap_loading);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(modal.querySelector("cosmetic-card")).toBeNull();
    expect(
      modal.querySelector("[data-store-swap-strip] [data-store-swap-clock]"),
    ).toBeNull();
    expect(fetches()).toBe(atOpen);

    // Skins isn't a swap surface: no placeholder, the leaver just leaves.
    modal.querySelector<HTMLElement>('[data-store-subtab="patterns"]')!.click();
    await modal.updateComplete;
    expect(modal.querySelector("[data-store-surface-placeholder]")).toBeNull();
    expect(cardKeys(modal)).toEqual(["pattern:plain"]);

    // The new week lands: arrivals in New, and an empty Leaving soon.
    serve(
      catalog({
        catalog: swap({
          weekKey: "2026-12-14",
          startsAt: NEXT_SWAP,
          nextSwapAt: at(10 * DAY + 12 * HOUR),
          arrived: [{ key: "pattern:echo2", why: "back" }],
        }),
        nextChangeAt: at(4 * DAY + 12 * HOUR),
      }),
      [skin("plain"), skin("echo2")],
    );
    await vi.advanceTimersByTimeAsync(16_000);
    expect(fetches()).toBe(atOpen + 1);
    modal.querySelector<HTMLElement>('[data-store-subtab="leaving"]')!.click();
    await modal.updateComplete;
    expect(modal.querySelector("[data-store-surface-placeholder]")).toBeNull();
    expect(modal.textContent).toContain(store.leaving_empty);
    modal.querySelector<HTMLElement>('[data-store-subtab="new"]')!.click();
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:echo2"]);
  });

  it("a store open across the swap keeps the jitter when a render sees it first", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    // newUntil ends at the swap itself, so the New timer (and its render)
    // fires at the same instant as the catalog-end timer.
    serve(
      catalog({
        catalog: swap({ arrived: [{ key: "pattern:echo", why: "back" }] }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), skin("fresh", { newUntil: NEXT_SWAP }), skin("echo")],
    );
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "patterns" });
    expect(
      cardFor(modal, "pattern:echo").querySelector(
        '[data-cosmetic-band="back"]',
      ),
    ).toBeTruthy();
    const atOpen = fetches();

    // A render lands just after the swap, before any timer runs (the New
    // timer, a sale end): it must not fetch at once.
    vi.setSystemTime(Date.parse(NEXT_SWAP) + 2_000);
    modal.requestUpdate();
    await modal.updateComplete;
    await vi.advanceTimersByTimeAsync(1_000);
    // No fetch at the swap: the jitter (here 15 s) holds it.
    expect(fetches()).toBe(atOpen);
    // This week's Back band is stale now: none until the new week lands.
    await cardFor(modal, "pattern:echo").updateComplete;
    expect(
      cardFor(modal, "pattern:echo").querySelector("[data-cosmetic-band]"),
    ).toBeNull();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetches()).toBe(atOpen + 1);
  });

  it("a render that sees the swap first drops the leaver from Skins at once; the fetch keeps its jitter", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    serve(
      catalog({
        catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), leaver("echo")],
    );
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "patterns" });
    expect(cardKeys(modal)).toEqual(["pattern:plain", "pattern:echo"]);
    const atOpen = fetches();

    // A render lands just after the swap, before the end timer runs.
    vi.setSystemTime(Date.parse(NEXT_SWAP) + 2_000);
    modal.requestUpdate();
    await modal.updateComplete;
    await vi.advanceTimersByTimeAsync(100);
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:plain"]);
    expect(fetches()).toBe(atOpen);
  });

  it("an end timer that runs well after its instant fetches at once", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    serve(
      catalog({
        catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), leaver("echo")],
    );
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    await openOn(modal, { tab: "packs" });
    const atOpen = fetches();
    // A throttled tab: the timer runs a minute late, before any render.
    vi.setSystemTime(Date.parse(NEXT_SWAP) + MINUTE);
    (modal as unknown as { onCatalogEnd(): void }).onCatalogEnd();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetches()).toBe(atOpen + 1);
  });

  it("closing the store during an in-flight swap refetch drops it, and nothing retries", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    const oldWeek = catalog({
      catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
      nextChangeAt: NEXT_SWAP,
    });
    serve(oldWeek, [skin("plain"), leaver("echo")]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "leaving" });
    const atOpen = fetches();
    let answer: (value: Cosmetics) => void = () => {};
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise<Cosmetics>((resolve) => (answer = resolve)),
    );
    // The swap passes and the (1 ms) jitter runs: the refetch is in flight.
    await vi.advanceTimersByTimeAsync(MINUTE + 100);
    expect(fetches()).toBe(atOpen + 1);

    modal.close();
    // The answer still has the old week: an open store would retry.
    answer(oldWeek);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(fetches()).toBe(atOpen + 1);
    expect(modal.querySelector("[data-store-surface-error]")).toBeNull();
  });

  it("an affiliate page drops an item as its window closes", async () => {
    serve(catalog(), [
      skin("plain", { affiliateCode: "creator" }),
      skin("brief", {
        affiliateCode: "creator",
        availability: "limited",
        availableUntil: at(MINUTE),
      }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { affiliateCode: "creator" });
    expect(cardKeys(modal).sort()).toEqual(["pattern:brief", "pattern:plain"]);
    const atOpen = fetches();
    await vi.advanceTimersByTimeAsync(MINUTE + 500);
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:plain"]);
    // A redraw only: the affiliate page refetches nothing for it.
    expect(fetches()).toBe(atOpen);
  });

  it("a new server clock offset retimes the end timer for the same instant", async () => {
    // The first answer was slow: the server clock reads 5 s behind.
    noteServerDate(
      new Response(null, {
        headers: { Date: new Date(NOW - 5_000).toUTCString() },
      }),
    );
    serve(catalog(), [
      skin("plain"),
      skin("brief", { availability: "limited", availableUntil: at(MINUTE) }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "patterns" });
    expect(cardKeys(modal)).toEqual(["pattern:plain", "pattern:brief"]);
    // A fresh answer puts it right; the store redraws with the same cutoff.
    noteServerDate(
      new Response(null, { headers: { Date: new Date(NOW).toUTCString() } }),
    );
    modal.requestUpdate();
    await modal.updateComplete;
    await vi.advanceTimersByTimeAsync(MINUTE + 500);
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:plain"]);
  });

  it("a render that finds the armed cutoff already passed runs its end before re-arming", async () => {
    // The first answer was slow: the server clock reads 5 s behind, so the
    // cutoff's timer is set 5 s late on the device's clock.
    noteServerDate(
      new Response(null, {
        headers: { Date: new Date(NOW - 5_000).toUTCString() },
      }),
    );
    serve(catalog(), [
      skin("plain"),
      skin("brief", { availability: "limited", availableUntil: at(MINUTE) }),
      skin("later", { availability: "limited", availableUntil: at(DAY) }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "patterns" });
    expect(cardKeys(modal)).toEqual([
      "pattern:plain",
      "pattern:brief",
      "pattern:later",
    ]);
    // Two seconds before the timer runs, a fresh answer puts the clock
    // right: on the server's clock the cutoff passed three seconds ago.
    await vi.advanceTimersByTimeAsync(MINUTE + 3_000 - (Date.now() - NOW));
    noteServerDate(
      new Response(null, {
        headers: { Date: new Date(NOW + MINUTE + 3_000).toUTCString() },
      }),
    );
    // A render comes first (another card clicked, say).
    modal.requestUpdate();
    await modal.updateComplete;
    await modal.updateComplete;
    expect(cardKeys(modal)).toEqual(["pattern:plain", "pattern:later"]);
  });

  it("a Date header within its one-second resolution keeps the end timers", async () => {
    serve(catalog({ nextChangeAt: at(DAY) }), [
      skin("plain"),
      skin("fresh", { newUntil: at(2 * DAY) }),
      skin("brief", { availability: "limited", availableUntil: at(HOUR) }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "patterns" });
    const timers = modal as unknown as {
      catalogEndTimer: unknown;
      newEndTimer: unknown;
    };
    const armed = () => [timers.catalogEndTimer, timers.newEndTimer];
    const before = armed();
    expect(before.every((timer) => timer !== null)).toBe(true);
    // The next answer's Date reads the same clock, a part-second off.
    noteServerDate(
      new Response(null, {
        headers: { Date: new Date(Date.now() + 800).toUTCString() },
      }),
    );
    modal.requestUpdate();
    await modal.updateComplete;
    // The catalog and New end timers are the same ones: not re-armed.
    expect(armed()).toEqual(before);
    // A real move (a few seconds) re-arms them both.
    noteServerDate(
      new Response(null, {
        headers: { Date: new Date(Date.now() + 5_000).toUTCString() },
      }),
    );
    modal.requestUpdate();
    await modal.updateComplete;
    const after = armed();
    expect(after.every((timer) => timer !== null)).toBe(true);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it("the swap refetch tells the lobby row and banner once the new week lands; a failed one says nothing", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    const oldWeek = catalog({
      catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
      nextChangeAt: NEXT_SWAP,
    });
    serve(oldWeek, [skin("plain"), leaver("echo")]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "packs" });
    const announced: unknown[] = [];
    const listen = (event: Event) =>
      announced.push((event as CustomEvent).detail);
    document.addEventListener("cosmeticsChanged", listen);
    try {
      // The first try fails: nothing is announced.
      vi.mocked(fetchCosmetics).mockResolvedValueOnce(null);
      await vi.advanceTimersByTimeAsync(MINUTE + 100);
      expect(announced).toEqual([]);
      // The next brings the new week.
      const newWeek = catalog({
        catalog: swap({
          weekKey: "2026-12-14",
          startsAt: NEXT_SWAP,
          nextSwapAt: at(10 * DAY + 12 * HOUR),
        }),
        nextChangeAt: at(4 * DAY + 12 * HOUR),
      });
      serve(newWeek, [skin("plain")]);
      // (After the same-period pause: the failed try left the old week.)
      await vi.advanceTimersByTimeAsync(75_000);
      expect(announced).toEqual([newWeek]);
    } finally {
      document.removeEventListener("cosmeticsChanged", listen);
    }
  });

  it("a swap refetch that still brings the old week tells no one", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    const oldWeek = catalog({
      catalog: swap({ leaving: [{ key: "pattern:echo", why: "rotating" }] }),
      nextChangeAt: NEXT_SWAP,
    });
    serve(oldWeek, [skin("plain"), leaver("echo")]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "packs" });
    const announced: unknown[] = [];
    const listen = (event: Event) =>
      announced.push((event as CustomEvent).detail);
    document.addEventListener("cosmeticsChanged", listen);
    try {
      // The API's cache still serves last week: a new copy, the same week.
      const stillOld = structuredClone(oldWeek);
      serve(stillOld, [skin("plain"), leaver("echo")]);
      await vi.advanceTimersByTimeAsync(MINUTE + 100);
      expect(vi.mocked(fetchCosmetics)).toHaveBeenCalled();
      expect(announced).toEqual([]);
    } finally {
      document.removeEventListener("cosmeticsChanged", listen);
    }
  });

  it("a bundle whose window closes leaves Bundles, and its open dialog closes once the catalog drops it", async () => {
    const bundle: ResolvedCosmetic = {
      type: "cosmeticPack",
      cosmetic: {
        name: "winter",
        displayName: "Winter Pack",
        description: "",
        priceHard: 250,
        rarity: "epic",
        items: [{ type: "pattern", name: "plain" }],
        availability: "limited",
        availableUntil: at(MINUTE),
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: "cosmeticPack:winter",
      packItems: [skin("plain")],
    };
    const oldCatalog = catalog({ nextChangeAt: at(DAY) });
    const newCatalog = catalog({ nextChangeAt: at(DAY) });
    serve(oldCatalog, [skin("plain"), bundle]);
    // The catalog in hand keeps resolving to the bundle: only the next one
    // drops it.
    vi.mocked(resolveCosmetics).mockImplementation((cosmetics) =>
      cosmetics === newCatalog ? [skin("plain")] : [skin("plain"), bundle],
    );
    vi.spyOn(Math, "random").mockReturnValue(0);
    const modal = await mountStore();
    await openOn(modal, { tab: "bundles" });
    expect(cardKeys(modal)).toEqual(["cosmeticPack:winter"]);
    const state = modal as unknown as { openedPack: ResolvedCosmetic | null };
    state.openedPack = bundle;
    // The refetch at its window's end hangs.
    let land: (value: Cosmetics) => void = () => {};
    vi.mocked(fetchCosmetics).mockImplementation(
      () => new Promise<Cosmetics>((resolve) => (land = resolve)),
    );
    await vi.advanceTimersByTimeAsync(MINUTE + 500);
    await modal.updateComplete;
    // Its window has closed: the card goes at once, by availableAt, while
    // the catalog in hand still has it and its dialog stays open.
    expect(cardKeys(modal)).toEqual([]);
    expect(state.openedPack).toBe(bundle);
    // The next catalog no longer has it: the dialog closes.
    vi.mocked(getCachedCosmetics).mockReturnValue(newCatalog);
    land(newCatalog);
    await vi.waitFor(() => expect(state.openedPack).toBeNull());
  });

  it("the tiled Today never leads Just added with a Back arrival", async () => {
    serve(
      catalog({
        catalog: swap({ arrived: [{ key: "pattern:echo", why: "back" }] }),
      }),
      [skin("plain"), skin("echo")],
    );
    const modal = await mountStore();
    await openOn(modal);
    (modal as unknown as { featuredLayoutArm: unknown }).featuredLayoutArm = {
      variant: "tiles",
    };
    modal.requestUpdate();
    await modal.updateComplete;
    expect(modal.querySelector('[data-featured-layout="tiles"]')).toBeTruthy();
    expect(modal.querySelector("[data-featured-just-added]")).toBeNull();
    expect(
      cardKeys(modal.querySelector('[data-featured-section="arrived"]')!),
    ).toEqual(["pattern:echo"]);
  });

  it("the tiled New this week hands focus to its heading at the swap", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    serve(
      catalog({
        catalog: swap({ arrived: [{ key: "pattern:echo", why: "back" }] }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), skin("echo")],
    );
    vi.mocked(fetchCosmetics).mockReturnValue(new Promise(() => {}));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    // The open's own fetch is the cached catalog; later ones never land.
    vi.mocked(fetchCosmetics).mockResolvedValueOnce(
      vi.mocked(getCachedCosmetics)()!,
    );
    await openOn(modal);
    (modal as unknown as { featuredLayoutArm: unknown }).featuredLayoutArm = {
      variant: "tiles",
    };
    modal.requestUpdate();
    await modal.updateComplete;
    const body = modal.querySelector(
      '[data-featured-layout="tiles"] [data-featured-section="arrived"] [data-store-swap-body]',
    )!;
    expect(body).toBeTruthy();
    expect(cardKeys(body)).toEqual(["pattern:echo"]);
    body
      .querySelector<HTMLElement>("cosmetic-card [data-cosmetic-main]")!
      .focus();
    expect(body.contains(document.activeElement)).toBe(true);
    await vi.advanceTimersByTimeAsync(MINUTE - 1000);

    await vi.advanceTimersByTimeAsync(1500);
    await modal.updateComplete;
    await modal.updateComplete;
    expect(
      modal.querySelector(
        '[data-featured-section="arrived"] [data-store-surface-placeholder]',
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      modal.querySelector("[data-featured-section='arrived'] h3"),
    );
  });

  it("the tiled Just added hero holding the only new item hands focus to New's heading at the swap", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) - MINUTE);
    serve(catalog({ catalog: swap(), nextChangeAt: NEXT_SWAP }), [
      skin("plain"),
      skin("fresh", { newUntil: at(5 * DAY) }),
    ]);
    vi.mocked(fetchCosmetics).mockReturnValue(new Promise(() => {}));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const modal = await mountStore();
    // The open's own fetch is the cached catalog; later ones never land.
    vi.mocked(fetchCosmetics).mockResolvedValueOnce(
      vi.mocked(getCachedCosmetics)()!,
    );
    await openOn(modal);
    (modal as unknown as { featuredLayoutArm: unknown }).featuredLayoutArm = {
      variant: "tiles",
    };
    modal.requestUpdate();
    await modal.updateComplete;
    // The hero has it; New's grid is empty, so there is no swap body.
    const hero = modal.querySelector("[data-featured-just-added]")!;
    expect(cardKeys(hero)).toEqual(["pattern:fresh"]);
    expect(modal.querySelector("[data-store-swap-body]")).toBeNull();
    hero.querySelector<HTMLElement>("button")!.focus();
    expect(hero.contains(document.activeElement)).toBe(true);

    await vi.advanceTimersByTimeAsync(MINUTE + 500);
    await modal.updateComplete;
    await modal.updateComplete;
    expect(modal.querySelector("[data-featured-just-added]")).toBeNull();
    expect(document.activeElement).toBe(
      modal.querySelector("[data-featured-section='arrived'] h3"),
    );
  });

  it("the tiled Today shows a new item in its last chance once, under Last chance, at any width", async () => {
    const lastChanceItem = skin("ember", {
      availability: "limited",
      availableUntil: at(DAY),
      leavingSoonFrom: at(-3 * DAY),
      lastChanceFrom: at(-HOUR),
      newUntil: at(2 * DAY),
    });
    serve(catalog(), [
      skin("plain"),
      skin("first", { newUntil: at(5 * DAY) }),
      skin("second", { newUntil: at(4 * DAY) }),
      lastChanceItem,
    ]);
    const modal = await mountStore();
    await openOn(modal);
    const state = modal as unknown as {
      featuredLayoutArm: unknown;
      featuredRowLength: number;
    };
    state.featuredLayoutArm = { variant: "tiles" };
    // A phone: the control layout's New row (which the old Last chance row
    // was picked against) holds two, so it never had ember.
    state.featuredRowLength = 2;
    modal.requestUpdate();
    await modal.updateComplete;
    const tiled = modal.querySelector('[data-featured-layout="tiles"]')!;
    expect(tiled).toBeTruthy();
    const all = cardKeys(tiled).filter((key) => key === "pattern:ember");
    expect(all).toEqual(["pattern:ember"]);
    expect(
      cardKeys(tiled.querySelector('[data-featured-section="last_chance"]')!),
    ).toEqual(["pattern:ember"]);
    expect(
      cardKeys(tiled.querySelector('[data-featured-section="new"]')!),
    ).not.toContain("pattern:ember");
  });

  it("opening after the swap refetches at once for that weekKey", async () => {
    vi.setSystemTime(Date.parse(NEXT_SWAP) + MINUTE);
    serve(
      catalog({
        catalog: swap({ arrived: [{ key: "pattern:echo", why: "back" }] }),
        nextChangeAt: NEXT_SWAP,
      }),
      [skin("plain"), skin("echo")],
    );
    vi.mocked(fetchCosmetics).mockReturnValue(new Promise(() => {}));
    const modal = await mountStore();
    modal.open({ tab: "cosmetics", sub: "new" });
    await vi.waitFor(() => expect(fetches()).toBe(1));
    await modal.updateComplete;
    // No jitter, and the placeholder while it runs; the sub-tab holds.
    expect(internals(modal).cosmeticsSubTab).toBe("new");
    expect(
      modal.querySelector("[data-store-surface-placeholder]"),
    ).toBeTruthy();
    expect(modal.querySelector("cosmetic-card")).toBeNull();
  });

  it("Today: New this week, Leaving soon and Last chance sections, each placed", async () => {
    const seasonBlock = {
      slug: "s1",
      name: "Season 1",
      startsAt: at(-50 * DAY),
      endsAt: at(2 * DAY),
      leavingSoonFrom: at(-5 * DAY),
      lastChanceFrom: at(-DAY),
      leavingSoon: [],
    };
    serve(
      catalog({
        catalog: swap({
          arrived: [{ key: "pattern:echo", why: "back" }],
          leaving: [{ key: "pattern:dusk", why: "rotating" }],
        }),
        season: seasonBlock,
      }),
      [
        skin("plain"),
        skin("echo"),
        // New, but announced as leaving: Leaving wins.
        leaver("dusk", { newUntil: at(2 * DAY) }),
        skin("snow", { availability: "season", availableUntil: at(2 * DAY) }),
      ],
    );
    const modal = await mountStore();
    await openOn(modal);
    expect(internals(modal).activeTab).toBe("featured");

    const fresh = modal.querySelector('[data-featured-section="arrived"]')!;
    expect(fresh.querySelector("h3")!.textContent).toContain(
      store.new_this_week,
    );
    expect(cardKeys(fresh)).toEqual(["pattern:echo"]);
    expect(fresh.querySelector("[data-store-swap-clock]")).toBeNull();
    expect(
      internals(modal).placementFor(fresh.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "featured", section: "arrived" });

    const leaving = modal.querySelector('[data-featured-section="leaving"]')!;
    expect(cardKeys(leaving)).toEqual(["pattern:dusk"]);
    expect(
      cardFor(leaving, "pattern:dusk").querySelector("[data-cosmetic-band]"),
    ).toBeNull();
    expect(leaving.querySelector("[data-cosmetic-leaving]")).toBeNull();

    const last = modal.querySelector('[data-featured-section="last_chance"]')!;
    expect(last.querySelector("h3")!.textContent).toContain(store.last_chance);
    expect(cardKeys(last)).toEqual(["pattern:snow"]);
    expect(last.querySelector("[data-cosmetic-leaving]")).toBeTruthy();
    expect(
      internals(modal).placementFor(last.querySelector("cosmetic-card")!),
    ).toEqual({ kind: "featured", section: "last_chance" });

    // "See all" on Leaving soon opens the sub-tab; on Last chance, its tab.
    leaving.querySelector<HTMLElement>("[data-featured-see-all]")!.click();
    await modal.updateComplete;
    expect(internals(modal).activeTab).toBe("cosmetics");
    expect(internals(modal).cosmeticsSubTab).toBe("leaving");
    internals(modal).setActiveTab("featured");
    await modal.updateComplete;
    modal
      .querySelector<HTMLElement>(
        '[data-featured-section="last_chance"] [data-featured-see-all]',
      )!
      .click();
    await modal.updateComplete;
    expect(internals(modal).activeTab).toBe("last_chance");
  });

  it("an effect back this week shows the Back band on Effects", async () => {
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
        availability: "rotation",
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: "effect:transportShipTrail:wake",
      effectType: "transportShipTrail",
    };
    serve(
      catalog({
        catalog: swap({
          arrived: [{ key: "effect:transportShipTrail:wake", why: "back" }],
        }),
      }),
      [skin("plain"), wake],
    );
    const modal = await mountStore();
    await openOn(modal, { tab: "effects" });
    const grid = modal.querySelector("effects-grid")!;
    await (grid as unknown as { updateComplete: Promise<unknown> })
      .updateComplete;
    const card = cardFor(grid, "effect:transportShipTrail:wake");
    await card.updateComplete;
    expect(card.querySelector('[data-cosmetic-band="back"]')).toBeTruthy();
  });

  it("with no catalog block, an item flagged classic keeps its plain New place", async () => {
    // Newest first: the classic-flagged item is new for longest, so leads.
    serve(catalog(), [
      skin("soon", { newUntil: at(DAY) }),
      skin("old", { newUntil: at(10 * DAY), classic: true }),
    ]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "new" });
    expect(cardKeys(modal)).toEqual(["pattern:old", "pattern:soon"]);
  });

  it("with no catalog block the store renders New as before", async () => {
    serve(catalog(), [skin("plain"), skin("fresh", { newUntil: at(5 * DAY) })]);
    const modal = await mountStore();
    await openOn(modal, { tab: "cosmetics", sub: "new" });
    expect(cardKeys(modal)).toEqual(["pattern:fresh"]);
    expect(subTabs(modal)).not.toContain("leaving");
    expect(modal.querySelector("[data-store-swap-strip]")).toBeNull();
    expect(modal.querySelector("[data-store-swap-clock]")).toBeNull();
    internals(modal).setActiveTab("featured");
    await modal.updateComplete;
    expect(modal.querySelector('[data-featured-section="new"]')).toBeTruthy();
    expect(modal.querySelector('[data-featured-section="arrived"]')).toBeNull();
    expect(modal.querySelector('[data-featured-section="leaving"]')).toBeNull();
  });
});
