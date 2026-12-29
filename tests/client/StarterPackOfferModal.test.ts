import type { StarterPack } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import en from "../../resources/lang/en.json";
import {
  openStarterPackOffer,
  type StarterPackOffer,
} from "../../src/client/components/StarterPackOfferModal";
import type { StarterPackView } from "../../src/client/StarterPack";

const pack = {
  name: "starter_pack",
  displayName: "Starter Pack",
  rarity: "common",
  currency: "hard",
  amount: 50,
  bonusAmount: 0,
  percentOff: 80,
  product: { productId: "p", priceId: "q", price: "$4.99" },
  affiliateCode: null,
  items: [],
} as unknown as StarterPack;

const view = {
  pack,
  resolved: {
    type: "pack",
    cosmetic: pack,
    colorPalette: null,
    relationship: "purchasable",
    key: "pack:starter_pack",
  },
  items: [],
  ownedItems: [],
  state: "buyable",
} as unknown as StarterPackView;

async function open(source: "starter_offer_win" | "starter_offer_home") {
  const onBuy = vi.fn();
  const el = openStarterPackOffer({ view, cardView: null, source, onBuy });
  await (el as StarterPackOffer).updateComplete;
  return { el, onBuy };
}

const offers = () => document.querySelectorAll("starter-pack-offer").length;

/** en.json as the client reads it: dotted keys. */
function flatten(node: object, prefix = ""): Record<string, string> {
  return Object.assign(
    {},
    ...Object.entries(node).map(([key, value]) =>
      typeof value === "string"
        ? { [prefix + key]: value }
        : flatten(value, `${prefix}${key}.`),
    ),
  );
}

beforeEach(() => {
  const translations = flatten(en);
  const lang = document.createElement("lang-selector");
  Object.assign(lang, {
    translations,
    defaultTranslations: translations,
    currentLang: "en",
  });
  document.body.appendChild(lang);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("starter-pack-offer", () => {
  test("opens on the page with the pack's price on the buy button", async () => {
    const { el } = await open("starter_offer_home");
    expect(offers()).toBe(1);
    const buy = el.querySelector<HTMLButtonElement>("[data-offer-buy]")!;
    expect(buy.textContent).toContain("$4.99");
  });

  test.each([
    [
      "the close button",
      (el: HTMLElement) =>
        el.querySelector<HTMLButtonElement>("[data-offer-close]")!.click(),
    ],
    [
      "Not now",
      (el: HTMLElement) =>
        el.querySelector<HTMLButtonElement>("[data-offer-dismiss]")!.click(),
    ],
    [
      "the backdrop",
      (el: HTMLElement) =>
        el.querySelector<HTMLElement>("[data-offer-backdrop]")!.click(),
    ],
    [
      "Escape",
      () =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    ],
  ])("%s closes it and buys nothing", async (_name, close) => {
    const { el, onBuy } = await open("starter_offer_home");
    close(el);
    expect(offers()).toBe(0);
    expect(onBuy).not.toHaveBeenCalled();
  });

  test("a click inside the panel doesn't close it", async () => {
    const { el, onBuy } = await open("starter_offer_home");
    el.querySelector<HTMLElement>("[data-offer-panel]")!.click();
    expect(offers()).toBe(1);
    expect(onBuy).not.toHaveBeenCalled();
  });

  test.each(["starter_offer_win", "starter_offer_home"] as const)(
    "Buy opens the store's Featured tab from %s, once, and closes",
    async (source) => {
      const { el, onBuy } = await open(source);
      el.querySelector<HTMLButtonElement>("[data-offer-buy]")!.click();
      expect(onBuy).toHaveBeenCalledTimes(1);
      expect(onBuy).toHaveBeenCalledWith(
        `modal=store&tab=featured&from=${source}`,
      );
      expect(offers()).toBe(0);
    },
  );

  test("Escape after closing does nothing", async () => {
    const { el, onBuy } = await open("starter_offer_home");
    el.querySelector<HTMLButtonElement>("[data-offer-close]")!.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onBuy).not.toHaveBeenCalled();
  });
});
