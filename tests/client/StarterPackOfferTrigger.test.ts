// @vitest-environment jsdom
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { StarterPackView } from "../../src/client/StarterPack";

vi.mock("../../src/client/StarterPack", () => ({
  starterPackView: vi.fn(),
}));

const { starterPackView } = await import("../../src/client/StarterPack");
const { maybeOfferStarterPack } =
  await import("../../src/client/StarterPackOfferTrigger");
const { STARTER_OFFER_KEY, readOfferMemory, resetOfferSessionForTest } =
  await import("../../src/client/StarterPackOffer");
type Deps = Parameters<typeof maybeOfferStarterPack>[2] & object;

const catalogue = {} as Cosmetics;
const buyable = { state: "buyable" } as unknown as StarterPackView;

function deps(over: Partial<Deps> = {}): Deps {
  return {
    now: () => 1_800_000_000_000,
    gamesPlayed: () => 3,
    cosmetics: async () => catalogue,
    userMe: () => false,
    promotionsHidden: () => false,
    inIframe: () => false,
    onGamePortal: () => false,
    stillWanted: () => true,
    open: vi.fn(async () => {}),
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetOfferSessionForTest();
  vi.mocked(starterPackView).mockReturnValue(buyable);
});

describe("maybeOfferStarterPack", () => {
  test("home: opens from the homepage source and records the show", async () => {
    const d = deps();
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(true);
    expect(d.open).toHaveBeenCalledWith(
      buyable,
      catalogue,
      false,
      "starter_offer_home",
    );
    expect(readOfferMemory().homeShows).toBe(1);
  });

  test("win: opens only for a single-player win", async () => {
    const d = deps();
    expect(await maybeOfferStarterPack("win", {}, d)).toBe(false);
    expect(
      await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d),
    ).toBe(true);
    expect(d.open).toHaveBeenCalledWith(
      buyable,
      catalogue,
      false,
      "starter_offer_win",
    );
    expect(readOfferMemory().winShown).toBe(true);
  });

  test("a win then a return to the homepage: only one offer", async () => {
    const d = deps();
    await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d);
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(d.open).toHaveBeenCalledTimes(1);
  });

  test("no catalogue: nothing opens and nothing is recorded", async () => {
    const d = deps({ cosmetics: async () => null });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(d.open).not.toHaveBeenCalled();
    expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
  });

  test("the moment passed while the catalogue loaded: nothing opens", async () => {
    const d = deps({ stillWanted: () => false });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(d.open).not.toHaveBeenCalled();
  });

  test.each(["blocked", "owned"] as const)(
    "a %s pack isn't offered",
    async (state) => {
      vi.mocked(starterPackView).mockReturnValue({
        state,
      } as unknown as StarterPackView);
      const d = deps();
      expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
      expect(d.open).not.toHaveBeenCalled();
    },
  );

  test("no pack on sale isn't offered", async () => {
    vi.mocked(starterPackView).mockReturnValue(null);
    expect(await maybeOfferStarterPack("home", {}, deps())).toBe(false);
  });

  test("promotions turned off on Steam: not offered", async () => {
    const d = deps({ promotionsHidden: () => true });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });

  test("the pack is looked up with no affiliate code", async () => {
    await maybeOfferStarterPack("home", {}, deps());
    expect(starterPackView).toHaveBeenCalledWith(catalogue, false, null);
  });

  test("anything going wrong is swallowed", async () => {
    const d = deps({
      cosmetics: async () => {
        throw new Error("network");
      },
    });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });

  test("first game: not yet", async () => {
    const d = deps({ gamesPlayed: () => 1 });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });
});
