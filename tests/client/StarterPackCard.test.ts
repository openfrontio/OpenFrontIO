import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { html } from "lit";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import en from "../../resources/lang/en.json";
import type { PlayerCard } from "../../src/client/components/card/PlayerCard";
import {
  cosmeticDisplayName,
  cosmeticSelectionLabel,
} from "../../src/client/components/CosmeticPresentation";
import type { CosmeticPreview } from "../../src/client/components/CosmeticPreview";
import {
  starterPackCardView,
  type StarterPackCard,
} from "../../src/client/components/StarterPackCard";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";
import type { StarterPackView } from "../../src/client/StarterPack";

const background = { name: "bg_blue", url: "blue.png", rarity: "common" };
const title = { name: "fresh", text: "Fresh to the Front", rarity: "common" };
const cosmetics = {
  patterns: {},
  flags: {},
  cardBackgrounds: { bg_blue: background },
  cardTitles: { fresh: title },
} as unknown as Cosmetics;

function item(
  type: ResolvedCosmetic["type"],
  cosmetic: { name: string; [field: string]: unknown },
): ResolvedCosmetic {
  return {
    type,
    cosmetic: cosmetic as never,
    colorPalette: null,
    relationship: "purchasable",
    key: `${type}:${cosmetic.name}`,
  };
}

// New, on a flash sale and in a colour: everything a store card would badge.
const skin: ResolvedCosmetic = {
  ...item("skin", {
    name: "blue_skin",
    url: "skin.png",
    rarity: "common",
    artist: "Ann",
    newUntil: "2999-01-01T00:00:00Z",
    promotion: {
      percentOff: 50,
      endsAt: "2999-01-01T00:00:00Z",
      kind: "flash",
    },
  }),
  colorPalette: {
    name: "openfront_blue",
    primaryColor: "#00f",
    secondaryColor: "#0ff",
  },
};
const flag = item("flag", {
  name: "pirate",
  url: "pirate.png",
  rarity: "common",
});

function viewOf(
  state: StarterPackView["state"] = "buyable",
  percentOff?: number,
): StarterPackView {
  const pack = {
    name: "starter_pack",
    displayName: "Your first OpenFront set",
    rarity: "common",
    currency: "hard",
    amount: 50,
    bonusAmount: 0,
    product: { productId: "p", priceId: "q", price: "$4.99" },
    items: [],
    percentOff,
  } as unknown as StarterPackView["pack"];
  return {
    pack,
    resolved: item("pack", pack),
    items: [
      item("cardBackground", background),
      item("cardTitle", title),
      skin,
      flag,
    ],
    ownedItems: [],
    state,
  };
}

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

describe("starter-pack-card", () => {
  let lang: HTMLElement;
  let card: StarterPackCard;

  beforeEach(() => {
    const translations = flatten(en);
    lang = document.createElement("lang-selector");
    Object.assign(lang, {
      translations,
      defaultTranslations: translations,
      currentLang: "en",
    });
    document.body.appendChild(lang);
  });

  afterEach(() => {
    card.remove();
    lang.remove();
  });

  async function mount(view: StarterPackView): Promise<void> {
    card = document.createElement("starter-pack-card") as StarterPackCard;
    card.view = view;
    card.cardView = starterPackCardView(view, cosmetics, "Lewis", {
      level: 4,
      prestige: 0,
      legend: false,
    });
    card.actionContent = html`<button data-test-buy>$4.99</button>`;
    document.body.appendChild(card);
    await card.updateComplete;
    for (const el of card.querySelectorAll<CosmeticPreview | PlayerCard>(
      "cosmetic-preview, player-card",
    )) {
      await el.updateComplete;
    }
  }

  const text = (root: Element | null) =>
    root?.textContent?.replace(/\s+/g, " ").trim();

  test("shows the name, the card with its title and background, each other item, 50 Plutonium and the price", async () => {
    await mount(viewOf());
    expect(text(card.querySelector("h3"))).toBe("Your first OpenFront set");
    expect(card.textContent).toContain("Starter pack");
    const playerCard = card.querySelector<PlayerCard>("player-card")!;
    expect(playerCard.view).toMatchObject({
      username: "Lewis",
      badge: { level: 4 },
      background: { name: "bg_blue" },
      title: { text: "Fresh to the Front" },
    });
    // The background and title are on the player card, not tiles as well.
    expect(
      [...card.querySelectorAll<CosmeticPreview>("cosmetic-preview")].map(
        (tile) => tile.resolved.key,
      ),
    ).toEqual(["skin:blue_skin", "flag:pirate"]);
    expect(card.querySelector("plutonium-icon")).not.toBeNull();
    expect(text(card.querySelector("[data-starter-tile='plutonium']"))).toBe(
      "50 Plutonium",
    );
    expect(card.querySelector("[data-test-buy]")).not.toBeNull();
    expect(card.textContent).toContain("One per player.");
  });

  test("shows '80% off' and the comparison line together; neither without percentOff", async () => {
    await mount(viewOf("buyable", 80));
    // One paragraph, so the two are read as one sentence.
    expect(text(card.querySelector("p[data-starter-discount]"))).toBe(
      "80% off compared with buying each item separately",
    );
    card.remove();

    await mount(viewOf());
    expect(card.querySelector("[data-starter-discount]")).toBeNull();
    expect(card.textContent).not.toContain("% off");
    expect(card.textContent).not.toContain("compared with");
  });

  test("a blocked pack shows no discount: there is no price for it to be off", async () => {
    await mount(viewOf("blocked", 80));
    expect(card.querySelector("[data-starter-discount]")).toBeNull();
    expect(card.textContent).not.toContain("One per player.");
  });

  test("puts the buy area straight after the player card, before the tiles", async () => {
    await mount(viewOf());
    const order = [
      ...card.querySelectorAll(
        "player-card, [data-starter-buy], [data-starter-items]",
      ),
    ].map((el) => el.tagName + Object.keys((el as HTMLElement).dataset));
    expect(order).toEqual(["PLAYER-CARD", "DIVstarterBuy", "DIVstarterItems"]);
  });

  test("shows no player card for a pack with nothing to put on it", async () => {
    await mount({ ...viewOf(), items: [skin] });
    expect(card.querySelector("player-card")).toBeNull();
    expect(card.querySelectorAll("cosmetic-preview")).toHaveLength(1);
  });

  test("activating an item opens its preview", async () => {
    await mount(viewOf());
    const opened = vi.fn();
    card.addEventListener("open-cosmetic-preview", (event) =>
      opened((event as CustomEvent<ResolvedCosmetic>).detail.key),
    );
    // A flag and the Plutonium have no in-game preview, so their tiles are
    // not dead buttons.
    const buttons = card.querySelectorAll<HTMLButtonElement>(
      "[data-starter-items] button",
    );
    expect(buttons).toHaveLength(1);
    // Named by its label; the artwork adds nothing to it.
    expect(text(buttons[0])).toMatch(/blue.?skin/i);
    expect(
      buttons[0].querySelector("[aria-hidden='true'] cosmetic-preview"),
    ).not.toBeNull();
    buttons[0].click();
    expect(opened.mock.calls).toEqual([["skin:blue_skin"]]);
  });

  test("with previews off, no tile is a button", async () => {
    await mount(viewOf());
    card.previewable = false;
    await card.updateComplete;
    expect(card.querySelectorAll("[data-starter-items] button")).toHaveLength(
      0,
    );
    expect(
      card.querySelector("[data-starter-tile='skin:blue_skin']"),
    ).not.toBeNull();
  });

  test("a tile is the artwork and the plain name: no colour, info, ribbon, band or timer", async () => {
    await mount(viewOf());
    const tile = card.querySelector("[data-starter-tile='skin:blue_skin']")!;
    expect(text(tile)).toMatch(/^blue.?skin$/i);
    expect(
      tile.querySelector(
        "cosmetic-info, cosmetic-preview-bubble, sale-countdown, [data-cosmetic-sale], [data-cosmetic-band], [data-cosmetic-flash]",
      ),
    ).toBeNull();
  });

  test("every tile, the Plutonium's too, has the same square box and label", async () => {
    await mount(viewOf());
    const tiles = [...card.querySelectorAll("[data-starter-items] > *")];
    expect(tiles).toHaveLength(3);
    const classes = (selector: string) =>
      new Set(tiles.map((t) => t.querySelector(selector)!.className));
    expect(classes("[data-starter-art]").size).toBe(1);
    expect([...classes("[data-starter-art]")][0]).toContain("aspect-square");
    expect(classes("[data-starter-label]").size).toBe(1);
    expect([...classes("[data-starter-label]")][0]).not.toMatch(/break-/);
  });

  test("the blue items are named OpenFront, not Openfront", async () => {
    const effect = (name: string, effectType: string, attributes: object) =>
      ({
        ...item("effect", { name, effectType, attributes, rarity: "common" }),
        effectType,
      }) as ResolvedCosmetic;
    const gradient = { type: "gradient", colors: ["#0ff"], colorSize: 4 };
    const pattern: ResolvedCosmetic = {
      ...item("pattern", {
        name: "openfront_blue",
        pattern: "AAAAAA",
        rarity: "common",
      }),
      colorPalette: skin.colorPalette,
    };
    await mount({
      ...viewOf(),
      items: [
        pattern,
        effect("openfront_blue_trail", "transportShipTrail", {
          ...gradient,
          movementSpeed: 0,
        }),
        effect("openfront_blue_structure", "structures", {
          ...gradient,
          movementSpeed: 0,
        }),
      ],
    });
    expect(
      [...card.querySelectorAll("[data-starter-label]")].map(text),
    ).toEqual([
      "OpenFront Blue",
      "OpenFront Blue Boat Trail",
      "OpenFront Blue Structures",
      "50 Plutonium",
    ]);
    // With its colour, as other store cards name it.
    expect(cosmeticSelectionLabel(pattern)).toBe(
      "OpenFront Blue (OpenFront Blue)",
    );
    // The card background, which the "Already own" message can name.
    expect(
      cosmeticDisplayName(
        item("cardBackground", { ...background, name: "openfront_blue" }),
      ),
    ).toBe("OpenFront Blue");
  });

  test("only the main buy button is enlarged, not the small card link", async () => {
    await mount(viewOf());
    const buy = card.querySelector("[data-starter-action]")!;
    expect(buy.className).not.toContain("[&_button]");
    expect(buy.className).toContain("[&_.purchase-sparkle-btn]:text-2xl");
  });
});
