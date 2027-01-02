import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentPublicId } from "../../src/client/Auth";
import {
  type LobbyStoreRow,
  lobbyStorePicks,
} from "../../src/client/components/LobbyStoreRow";
import type { PurchaseButton } from "../../src/client/components/PurchaseButton";
import {
  fetchCosmetics,
  purchaseCosmetic,
  purchaseCosmeticInPlace,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";
import { COSMETICS_CHANGED } from "../../src/client/Experiments";
import { showInGameAlert } from "../../src/client/InGameModal";

// The join lobby's store row (the lobby_store ui test's treatment): the
// store's Featured picks, bought in place, placed as join_lobby.

const tracker = vi.hoisted(() => ({
  observe: vi.fn(),
  click: vi.fn(),
  releaseDetached: vi.fn(),
  flush: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("../../src/client/tracking/StoreTracking", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/client/tracking/StoreTracking")
  >()),
  StoreTracker: class {
    observe = tracker.observe;
    click = tracker.click;
    releaseDetached = tracker.releaseDetached;
    flush = tracker.flush;
    dispose = tracker.dispose;
  },
}));

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(async () => false),
}));

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  currentPublicId: vi.fn(() => "player-a"),
}));

vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => true),
}));

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  purchaseCosmetic: vi.fn(),
  purchaseCosmeticInPlace: vi.fn(),
  resolveCosmetics: vi.fn(),
}));

const PLACEMENT = { kind: "join_lobby" };
const hour = () => new Date(Date.now() + 3_600_000).toISOString();
const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const flash = { id: "f", name: "Flash", percentOff: 50, endsAt: hour() };
const sale = { id: "s", name: "Autumn", percentOff: 25, endsAt: hour() };

function item(
  type: ResolvedCosmetic["type"],
  name: string,
  extra: Record<string, unknown> = {},
  relationship: ResolvedCosmetic["relationship"] = "purchasable",
): ResolvedCosmetic {
  return {
    type,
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
    key: `${type}:${name}`,
  };
}
const onSale = (promotion: object) => ({
  priceHard: 60,
  listPriceHard: 120,
  promotion,
});
const names = (picks: ResolvedCosmetic[]) =>
  picks.map((r) => (r.cosmetic as { name: string }).name);

describe("lobbyStorePicks", () => {
  it("takes the flash deal, then new, then on sale, then the rest", () => {
    const picks = lobbyStorePicks([
      item("pattern", "plain"),
      item("pattern", "sale1", onSale(sale)),
      item("flag", "fresh1", { newUntil: days(2) }),
      item("pattern", "deal", onSale({ ...flash, kind: "flash" })),
      item("crown", "fresh2", { newUntil: days(5) }),
      item("pattern", "sale2", onSale(sale)),
    ]);
    expect(names(picks)).toEqual([
      "deal",
      "fresh2",
      "fresh1",
      "sale1",
      "sale2",
      "plain",
    ]);
  });

  it("leaves out an item whose window has closed, as the store does", () => {
    const picks = lobbyStorePicks([
      item("pattern", "plain"),
      item("pattern", "gone", {
        availability: "limited",
        availableUntil: new Date(Date.now() - 1000).toISOString(),
      }),
      item("pattern", "open", {
        availability: "limited",
        availableUntil: days(1),
      }),
    ]);
    expect(names(picks)).toEqual(["plain", "open"]);
  });

  it("shows a skin's palettes as one item", () => {
    const red = item("pattern", "stripes");
    const blue = { ...item("pattern", "stripes"), key: "pattern:stripes:blue" };
    expect(lobbyStorePicks([red, blue, item("flag", "plain")])).toEqual([
      red,
      item("flag", "plain"),
    ]);
  });

  it("fills with on sale items when little is new", () => {
    const picks = lobbyStorePicks([
      item("effect", "fresh", { newUntil: days(2) }),
      item("pattern", "sale1", onSale(sale)),
      item("pattern", "plain"),
    ]);
    expect(names(picks)).toEqual(["fresh", "sale1", "plain"]);
  });

  it("leaves out what can't be bought in place, or at all", () => {
    const picks = lobbyStorePicks([
      item("cosmeticPack", "bundle", onSale(sale)),
      item("pack", "plutonium", { newUntil: days(2) }),
      item("pattern", "owned", onSale(sale), "owned"),
    ]);
    expect(picks).toEqual([]);
  });
});

describe("<lobby-store-row>", () => {
  let picks: ResolvedCosmetic[];

  async function mount(): Promise<LobbyStoreRow> {
    const row = document.createElement("lobby-store-row") as LobbyStoreRow;
    document.body.appendChild(row);
    await vi.waitFor(() =>
      expect(row.querySelectorAll("cosmetic-card")).toHaveLength(picks.length),
    );
    await row.updateComplete;
    return row;
  }

  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    picks = [
      item("pattern", "deal", onSale({ ...flash, kind: "flash" })),
      item("flag", "fresh", { newUntil: days(2) }),
    ];
    vi.mocked(fetchCosmetics).mockResolvedValue({} as Cosmetics);
    vi.mocked(resolveCosmetics).mockImplementation(() => picks);
    vi.mocked(purchaseCosmetic).mockReset().mockResolvedValue(undefined);
    vi.mocked(purchaseCosmeticInPlace)
      .mockReset()
      .mockResolvedValue({ kind: "owned", fresh: false });
    for (const fn of Object.values(tracker)) fn.mockReset();
    vi.mocked(currentPublicId).mockReturnValue("player-a");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("renders nothing with nothing to sell", async () => {
    picks = [item("pattern", "plain", {}, "owned")];
    const row = document.createElement("lobby-store-row") as LobbyStoreRow;
    document.body.appendChild(row);
    await vi.waitFor(() => expect(resolveCosmetics).toHaveBeenCalled());
    await row.updateComplete;
    expect(row.querySelector("[data-lobby-store]")).toBeNull();
  });

  async function openDeal(row: LobbyStoreRow): Promise<void> {
    row
      .querySelector<HTMLButtonElement>('[data-cosmetic-key="pattern:deal"]')!
      .click();
    await row.updateComplete;
  }

  async function buyDeal(row: LobbyStoreRow): Promise<void> {
    await openDeal(row);
    await confirmDeal(row);
  }

  async function confirmDeal(row: LobbyStoreRow): Promise<void> {
    const button = row.querySelector<PurchaseButton>(
      "cosmetic-preview-modal purchase-button",
    )!;
    button.requestCurrencyPurchase("hard");
    await button.updateComplete;
    button
      .querySelector("confirm-dialog")!
      .dispatchEvent(new CustomEvent("confirm"));
  }

  it("shows no price on the cards; a card opens its in-game preview, a flag its buy dialog", async () => {
    const row = await mount();
    expect(row.querySelector("cosmetic-card purchase-button")).toBeNull();
    expect(row.querySelector("cosmetic-preview-modal")).toBeNull();

    await openDeal(row);
    const preview = row.querySelector("cosmetic-preview-modal")!;
    expect(preview.querySelector("h2")?.textContent).toContain("Deal");
    const button = preview.querySelector<PurchaseButton>(
      "[data-preview-action] purchase-button",
    )!;
    expect(button.priceHard).toBe(60);
    expect(row.querySelector("inventory-buy-dialog")).toBeNull();
    preview.dispatchEvent(new CustomEvent("close-preview"));
    await row.updateComplete;
    expect(row.querySelector("cosmetic-preview-modal")).toBeNull();

    // A flag has no in-game look to preview.
    row
      .querySelector<HTMLButtonElement>('[data-cosmetic-key="flag:fresh"]')!
      .click();
    await row.updateComplete;
    expect(row.querySelector("cosmetic-preview-modal")).toBeNull();
    const dialog = row.querySelector("inventory-buy-dialog")!;
    expect(dialog.querySelector("h2")?.textContent).toContain("Fresh");
    dialog.querySelector<HTMLButtonElement>("[data-buy-close]")!.click();
    await row.updateComplete;
    expect(row.querySelector("inventory-buy-dialog")).toBeNull();
  });

  it("buys in place at the confirmed price, placed as join_lobby", async () => {
    const row = await mount();
    await buyDeal(row);
    await vi.waitFor(() =>
      expect(purchaseCosmeticInPlace).toHaveBeenCalledWith(
        picks[0],
        "hard",
        PLACEMENT,
        undefined,
        "player-a",
        60,
      ),
    );
    // purchaseCosmetic reloads the page, which would leave the lobby.
    expect(purchaseCosmetic).not.toHaveBeenCalled();
    // Bought: the preview closes.
    await vi.waitFor(() =>
      expect(row.querySelector("cosmetic-preview-modal")).toBeNull(),
    );
  });

  it("buys only as the account the preview opened as", async () => {
    const row = await mount();
    await openDeal(row);
    // Another account signs in while the preview is open.
    vi.mocked(currentPublicId).mockReturnValue("player-b");
    await confirmDeal(row);
    await vi.waitFor(() =>
      expect(purchaseCosmeticInPlace).toHaveBeenCalledWith(
        picks[0],
        "hard",
        PLACEMENT,
        undefined,
        "player-a",
        60,
      ),
    );
  });

  it("says when a purchase didn't go through", async () => {
    vi.mocked(purchaseCosmeticInPlace).mockResolvedValue({ kind: "failed" });
    const row = await mount();
    await buyDeal(row);
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith(
        "win_modal.purchase_failed_not_charged",
      ),
    );
  });

  it("tracks impressions and clicks as join_lobby", async () => {
    const row = await mount();
    expect(tracker.observe).toHaveBeenCalledWith(
      row.querySelector('[data-cosmetic-key="pattern:deal"]'),
      "pattern:deal",
      PLACEMENT,
    );
    expect(tracker.observe).toHaveBeenCalledWith(
      row.querySelector('[data-cosmetic-key="flag:fresh"]'),
      "flag:fresh",
      PLACEMENT,
    );
    row
      .querySelector<HTMLButtonElement>('[data-cosmetic-key="flag:fresh"]')!
      .click();
    expect(tracker.click).toHaveBeenCalledWith("flag:fresh", PLACEMENT);
  });

  it("places everything as home_store at home, in a live bubble", async () => {
    const home = { kind: "home_store" } as const;
    const row = document.createElement("lobby-store-row") as LobbyStoreRow;
    row.layout = "home";
    row.placement = home;
    document.body.appendChild(row);
    await vi.waitFor(() =>
      expect(row.querySelectorAll("cosmetic-card")).toHaveLength(picks.length),
    );
    await row.updateComplete;
    // .streaming-live opens the homepage strip's second column.
    expect(
      row
        .querySelector("[data-lobby-store]")!
        .classList.contains("streaming-live"),
    ).toBe(true);
    expect(tracker.observe).toHaveBeenCalledWith(
      row.querySelector('[data-cosmetic-key="flag:fresh"]'),
      "flag:fresh",
      home,
    );
    await buyDeal(row);
    await vi.waitFor(() =>
      expect(purchaseCosmeticInPlace).toHaveBeenCalledWith(
        picks[0],
        "hard",
        home,
        undefined,
        "player-a",
        60,
      ),
    );
    expect(tracker.click).toHaveBeenCalledWith("pattern:deal", home);
  });

  it("shows five at a time, the arrows cycling a row round", async () => {
    picks = ["a", "b", "c", "d", "e", "f", "g"].map((name) =>
      item("pattern", name),
    );
    const row = document.createElement("lobby-store-row") as LobbyStoreRow;
    document.body.appendChild(row);
    const shown = () =>
      [...row.querySelectorAll<HTMLElement>("[data-lobby-store-item]")].map(
        (el) => el.dataset.cosmeticKey!.split(":")[1],
      );
    await vi.waitFor(() => expect(shown()).toEqual(["a", "b", "c", "d", "e"]));
    const next = row.querySelector<HTMLButtonElement>(
      "[data-lobby-store-next]",
    )!;
    const previous = row.querySelector<HTMLButtonElement>(
      "[data-lobby-store-previous]",
    )!;
    next.click();
    await row.updateComplete;
    expect(shown()).toEqual(["f", "g", "a", "b", "c"]);
    next.click();
    await row.updateComplete;
    expect(shown()).toEqual(["d", "e", "f", "g", "a"]);
    previous.click();
    await row.updateComplete;
    expect(shown()).toEqual(["f", "g", "a", "b", "c"]);
    previous.click();
    await row.updateComplete;
    expect(shown()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("shows fewer when the lobby is narrow, the arrows stepping that many", async () => {
    let resized:
      | ((entries: { contentRect: { width: number } }[]) => void)
      | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: typeof resized) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    picks = ["a", "b", "c"].map((name) => item("pattern", name));
    const row = await mount();
    expect(row.querySelector("[data-lobby-store-next]")).toBeNull();
    // Two cards and the arrows: 2 * 83 + 8 + 72.
    resized!([{ contentRect: { width: 246 } }]);
    await row.updateComplete;
    const shown = () =>
      [...row.querySelectorAll<HTMLElement>("[data-lobby-store-item]")].map(
        (el) => el.dataset.cosmeticKey!.split(":")[1],
      );
    expect(shown()).toEqual(["a", "b"]);
    row.querySelector<HTMLButtonElement>("[data-lobby-store-next]")!.click();
    await row.updateComplete;
    expect(shown()).toEqual(["c", "a"]);
  });

  it("has no arrows when everything fits", async () => {
    const row = await mount();
    expect(row.querySelector("[data-lobby-store-next]")).toBeNull();
    expect(row.querySelector("[data-lobby-store-previous]")).toBeNull();
  });

  it("shows the art without names", async () => {
    const row = await mount();
    expect(row.querySelector("cosmetic-card [data-cosmetic-name]")).toBeNull();
  });

  it("picks again when the catalog changes, and stops with the lobby", async () => {
    const row = await mount();
    picks = [picks[1]];
    document.dispatchEvent(new CustomEvent(COSMETICS_CHANGED));
    await vi.waitFor(() =>
      expect(row.querySelectorAll("cosmetic-card")).toHaveLength(1),
    );
    row.remove();
    expect(tracker.flush).toHaveBeenCalled();
    expect(tracker.dispose).toHaveBeenCalled();
  });
});
