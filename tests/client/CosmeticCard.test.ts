import { html } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CosmeticCard } from "../../src/client/components/CosmeticCard";
import "../../src/client/components/CosmeticCard";
import "../../src/client/components/inventory/InventoryItemTile";
import type { InventoryItemTile } from "../../src/client/components/inventory/InventoryItemTile";
import {
  isNew,
  newUntilMs,
  type ResolvedCosmetic,
} from "../../src/client/Cosmetics";

const translations = {
  "cosmetics.adfree": "ad-free for life!",
  "cosmetics.artist_label": "Artist:",
  "cosmetics.rare": "Rare",
  "cosmetics.usd_value": "Value: {usd}",
  "cosmetics.verified_name": "Verified username",
  "cosmetics.verified_name_info": "Reserved username",
  "store.new_badge": "New",
  "territory_patterns.pattern.stripes": "Ocean Stripes",
  "territory_patterns.color_palette.red": "Crimson",
};

const red: ResolvedCosmetic = {
  type: "pattern",
  cosmetic: {
    name: "stripes",
    pattern: "AAAAAA",
    product: null,
    rarity: "rare",
  } as never,
  colorPalette: {
    name: "red",
    primaryColor: "#ef4444",
    secondaryColor: "#7f1d1d",
  },
  relationship: "owned",
  key: "pattern:stripes:red",
};

const blue: ResolvedCosmetic = {
  ...red,
  colorPalette: {
    name: "blue",
    primaryColor: "#3b82f6",
    secondaryColor: "#1e3a8a",
  },
  key: "pattern:stripes:blue",
};

describe("CosmeticCard", () => {
  let card: CosmeticCard | undefined;
  let languageFixture: HTMLElement | undefined;

  afterEach(() => {
    card?.remove();
    languageFixture?.remove();
    card = undefined;
    languageFixture = undefined;
  });

  function installTranslations() {
    languageFixture = document.createElement("lang-selector");
    Object.assign(languageFixture, {
      translations,
      defaultTranslations: translations,
      currentLang: "en",
    });
    document.body.appendChild(languageFixture);
  }

  async function createCard() {
    card = document.createElement("cosmetic-card") as CosmeticCard;
    card.resolved = red;
    document.body.appendChild(card);
    await card.updateComplete;
  }

  it("distinguishes focus from equipped state", async () => {
    await createCard();
    card!.resolved = blue;
    card!.state = "equipped";
    await card!.updateComplete;

    expect(card!.dataset.cosmeticState).toBe("equipped");
    expect(card!.querySelector('[data-cosmetic-equipped="true"]')).toBeTruthy();
    expect(card!.querySelector("button")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(card!.querySelector("button")?.getAttribute("aria-current")).toBe(
      null,
    );

    card!.state = "focused";
    await card!.updateComplete;
    expect(card!.dataset.cosmeticState).toBe("focused");
    expect(card!.querySelector('[data-cosmetic-equipped="true"]')).toBeNull();
    expect(card!.querySelector("button")?.getAttribute("aria-pressed")).toBe(
      null,
    );
    expect(card!.querySelector("button")?.getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("activates the controlled active variant from the main button", async () => {
    const onActivate = vi.fn();
    await createCard();
    card!.resolved = red;
    card!.variants = [red, blue];
    card!.activeVariantKey = blue.key;
    card!.onActivate = onActivate;
    await card!.updateComplete;

    card!.querySelector<HTMLButtonElement>("[data-cosmetic-main]")!.click();

    expect(onActivate).toHaveBeenCalledWith(blue);
  });

  it("falls back to resolved when the active variant key is missing", async () => {
    const onActivate = vi.fn();
    await createCard();
    card!.resolved = red;
    card!.variants = [red, blue];
    card!.activeVariantKey = "pattern:stripes:missing";
    card!.onActivate = onActivate;
    await card!.updateComplete;

    card!.querySelector<HTMLButtonElement>("[data-cosmetic-main]")!.click();

    expect(onActivate).toHaveBeenCalledWith(red);
  });

  it("activates a swatch without activating the parent item", async () => {
    const onActivate = vi.fn();
    const onVariantActivate = vi.fn();
    await createCard();
    card!.resolved = red;
    card!.variants = [red, blue];
    card!.activeVariantKey = red.key;
    card!.onActivate = onActivate;
    card!.onVariantActivate = onVariantActivate;
    await card!.updateComplete;

    card!
      .querySelector<HTMLButtonElement>(`[data-variant-key="${blue.key}"]`)!
      .click();

    expect(onVariantActivate).toHaveBeenCalledWith(blue);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("renders a color swatch for a single palette variant", async () => {
    await createCard();
    card!.variants = [red];
    card!.activeVariantKey = red.key;
    await card!.updateComplete;

    expect(card!.querySelectorAll("[data-variant-key]")).toHaveLength(1);
  });

  it("keeps main and swatch buttons as siblings and renders presentation", async () => {
    installTranslations();
    await createCard();
    card!.variants = [red, blue];
    await card!.updateComplete;

    expect(card!.querySelector("cosmetic-preview")).toBeTruthy();
    expect(card!.querySelector("cosmetic-preview")?.classList).toContain(
      "block",
    );
    expect(card!.querySelector("[data-cosmetic-name]")?.textContent).toContain(
      "Ocean Stripes",
    );
    expect(card!.querySelector('[data-cosmetic-rarity="rare"]')).toBeTruthy();
    expect(card!.querySelectorAll("button button")).toHaveLength(0);
    expect(card!.querySelectorAll("[data-variant-key]")).toHaveLength(2);
  });

  it("puts the name above the preview and keeps it clickable", async () => {
    const onActivate = vi.fn();
    installTranslations();
    await createCard();
    card!.onActivate = onActivate;
    await card!.updateComplete;

    const name = card!.querySelector<HTMLElement>("[data-cosmetic-name]")!;
    const preview = card!.querySelector("cosmetic-preview")!;
    expect(name.compareDocumentPosition(preview)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // The name sits outside the card's button now, so it needs its own handler
    // to stay part of the click target.
    expect(name.closest("[data-cosmetic-main]")).toBeNull();
    name.click();
    expect(onActivate).toHaveBeenCalledWith(red);
  });

  it("anchors the info bubble to the preview, below the name", async () => {
    installTranslations();
    await createCard();
    card!.resolved = { ...red, cosmetic: { ...red.cosmetic!, artist: "A" } };
    await card!.updateComplete;

    const info = card!.querySelector("cosmetic-info")!;
    const main = card!.querySelector("[data-cosmetic-main]")!;
    const name = card!.querySelector("[data-cosmetic-name]")!;

    // Positioned against a wrapper that starts below the name, so `top-2` lands
    // on the artwork's corner rather than over the title.
    expect(info.parentElement).toBe(main.parentElement);
    expect(info.parentElement!.className).toContain("relative");
    expect(info.parentElement!.contains(name)).toBe(false);
  });

  it("keeps the info bubble within the card's width", async () => {
    installTranslations();
    await createCard();
    card!.resolved = {
      ...red,
      cosmetic: { ...red.cosmetic!, artist: "A very long artist name indeed" },
    };
    await card!.updateComplete;

    const info = card!.querySelector<HTMLElement>("[data-cosmetic-info]")!;
    const bubble = info.querySelector<HTMLElement>("[role=tooltip]")!;
    // Right-aligned under the "?", the bubble used to be as wide as its
    // longest line, so on a first-column card it ran past the modal's left
    // edge and was clipped. Its strip spans the card and caps it there.
    expect(info.className).toContain("inset-x-2");
    // Top-left, leaving the artwork's top-right corner to a sale's band.
    expect(info.className).toContain("justify-start");
    expect(bubble.className).toContain("left-0");
    expect(bubble.className).toContain("max-w-full");
    expect(bubble.className).not.toContain("whitespace-nowrap");
    // The strip must not swallow clicks meant for the artwork beneath it.
    expect(info.className).toContain("pointer-events-none");
    expect(info.querySelector("button")?.className).toContain(
      "pointer-events-auto",
    );
  });

  it("does not ellipsize long cosmetic names", async () => {
    installTranslations();
    await createCard();
    card!.resolved = {
      ...red,
      cosmetic: {
        ...red.cosmetic!,
        name: "a_very_long_cosmetic_name",
      } as never,
    };
    await card!.updateComplete;

    const name = card!.querySelector<HTMLElement>("[data-cosmetic-name]")!;
    expect(name.classList).not.toContain("truncate");
    expect(name.classList).toContain("break-words");
  });

  it("keeps metadata and purchase content inside the animated card", async () => {
    installTranslations();
    await createCard();
    card!.resolved = {
      ...red,
      cosmetic: {
        ...red.cosmetic!,
        artist: "Test Artist",
        priceHard: 100,
      } as never,
    };
    card!.actionContent = html`<button data-test-purchase>Buy</button>`;
    await card!.updateComplete;

    const shell = card!.querySelector<HTMLElement>("[data-cosmetic-shell]")!;
    expect(shell.className).toMatch(/hover:-translate-y-1/);
    expect(card!.querySelector("[data-cosmetic-info]")?.textContent).toContain(
      "Artist: Test Artist",
    );
    expect(card!.querySelector("[data-cosmetic-info]")?.textContent).toContain(
      "Value: $5.00",
    );
    const info = card!.querySelector("[data-cosmetic-info] button")!;
    expect(info.getAttribute("aria-label")).toBe("Show cosmetic details");
    expect(info.textContent?.trim()).toBe("?");
    // The info control sits beside the card's button, never inside it.
    expect(card!.querySelectorAll("button button")).toHaveLength(0);
    expect(
      card!.querySelector("[data-test-purchase]")?.closest("cosmetic-card"),
    ).toBe(card);
  });

  // Play prices Plutonium in the player's own currency there, so no dollar
  // figure may appear.
  it("shows no dollar value inside the Android app", async () => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      shell: { platform: "android" },
    };
    try {
      installTranslations();
      await createCard();
      card!.resolved = {
        ...red,
        cosmetic: {
          ...red.cosmetic!,
          artist: "Test Artist",
          priceHard: 100,
        } as never,
      };
      await card!.updateComplete;

      const info = card!.querySelector("[data-cosmetic-info]")?.textContent;
      expect(info).toContain("Artist: Test Artist");
      expect(info).not.toContain("Value:");
    } finally {
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    }
  });

  it("shows the ad-free entitlement for purchasable cosmetics", async () => {
    installTranslations();
    await createCard();
    card!.resolved = {
      ...red,
      relationship: "purchasable",
      cosmetic: {
        ...red.cosmetic!,
        product: { productId: "pattern", priceId: "pattern", price: "$5" },
      } as never,
    };
    await card!.updateComplete;

    expect(card!.querySelector("[data-cosmetic-info]")?.textContent).toContain(
      "ad-free for life!",
    );
  });

  it("omits the ad-free entitlement in the desktop shell, which has no ads", async () => {
    installTranslations();
    window.openfrontDesktop = {};
    try {
      await createCard();
      card!.resolved = {
        ...red,
        relationship: "purchasable",
        cosmetic: {
          ...red.cosmetic!,
          product: { productId: "pattern", priceId: "pattern", price: "$5" },
        } as never,
      };
      await card!.updateComplete;

      expect(
        card!.querySelector("[data-cosmetic-info]")?.textContent,
      ).not.toContain("ad-free for life!");
    } finally {
      delete window.openfrontDesktop;
    }
  });

  it("adds rarity hover effects only where the rarity needs them", async () => {
    await createCard();
    expect(card!.querySelector("[data-cosmetic-shimmer]")).toBeNull();
    expect(card!.querySelector("[data-cosmetic-sparkle]")).toBeNull();

    card!.resolved = {
      ...red,
      cosmetic: { ...red.cosmetic!, rarity: "legendary" } as never,
    };
    await card!.updateComplete;

    expect(card!.querySelector("[data-cosmetic-shimmer]")).toBeTruthy();
    expect(card!.querySelector("[data-cosmetic-border-sweep]")).toBeTruthy();
    expect(card!.querySelectorAll("[data-cosmetic-sparkle]")).toHaveLength(4);
  });

  it("keeps the legendary hover border as a visible rotating ring", async () => {
    await createCard();
    card!.resolved = {
      ...red,
      cosmetic: { ...red.cosmetic!, rarity: "legendary" } as never,
    };
    await card!.updateComplete;

    const styles = document.getElementById("cosmetic-card-styles")?.textContent;
    expect(styles).toContain("@keyframes cosmetic-card-border-sweep");
    // A conic gradient spinning about the card centre, clipped to the card box
    // and sitting at z-index:-1 — above the shell background, below the card
    // content — so it sweeps across the whole card face.
    expect(styles).toContain("conic-gradient");
    expect(styles).toContain("inset: -100%");
    expect(styles).toMatch(
      /\[data-cosmetic-border-sweep\] \{[^}]*z-index: -1;[^}]*overflow: hidden;/,
    );
    expect(styles).toContain(
      "cosmetic-card:hover [data-cosmetic-border-sweep]::after {\n      animation: cosmetic-card-border-sweep",
    );
  });

  it("dims the page only while a legendary card is hovered", async () => {
    await createCard();
    card!.resolved = {
      ...red,
      cosmetic: { ...red.cosmetic!, rarity: "legendary" } as never,
    };
    await card!.updateComplete;

    card!.dispatchEvent(new MouseEvent("mouseenter"));
    const backdrop = document.querySelector<HTMLElement>(
      "[data-cosmetic-backdrop]",
    )!;
    expect(backdrop.style.background).toBe("rgba(0, 0, 0, 0.6)");

    card!.dispatchEvent(new MouseEvent("mouseleave"));
    expect(backdrop.style.background).toBe("rgba(0, 0, 0, 0)");
  });

  it("does not dim the page for non-legendary cards", async () => {
    await createCard();
    card!.dispatchEvent(new MouseEvent("mouseenter"));

    const backdrop = document.querySelector<HTMLElement>(
      "[data-cosmetic-backdrop]",
    );
    expect(backdrop?.style.background ?? "rgba(0, 0, 0, 0)").toBe(
      "rgba(0, 0, 0, 0)",
    );
  });

  it("does not render swatches when controlled off", async () => {
    await createCard();
    card!.variants = [red, blue];
    card!.showSwatches = false;
    await card!.updateComplete;

    expect(card!.querySelectorAll("[data-variant-key]")).toHaveLength(0);
  });

  it("leaves out the name when controlled off", async () => {
    await createCard();
    expect(card!.querySelector("[data-cosmetic-name]")).not.toBeNull();
    card!.showName = false;
    await card!.updateComplete;

    expect(card!.querySelector("[data-cosmetic-name]")).toBeNull();
  });

  it("gives swatches touch-sized buttons with explicit selection state", async () => {
    await createCard();
    card!.variants = [red, blue];
    card!.activeVariantKey = blue.key;
    await card!.updateComplete;

    const swatches = [
      ...card!.querySelectorAll<HTMLButtonElement>("[data-variant-key]"),
    ];
    expect(swatches).toHaveLength(2);
    for (const swatch of swatches) {
      expect(swatch.classList).toContain("h-8");
      expect(swatch.classList).toContain("w-8");
      expect(swatch.querySelector("[data-cosmetic-swatch-dot]")).toBeTruthy();
    }
    expect(swatches[0].getAttribute("aria-pressed")).toBe("false");
    expect(swatches[1].getAttribute("aria-pressed")).toBe("true");
  });

  it("uses neutral rarity accents and visible focus styles", async () => {
    await createCard();
    card!.variants = [red, blue];
    await card!.updateComplete;

    const shell = card!.querySelector<HTMLElement>("[data-cosmetic-rarity]")!;
    const main = card!.querySelector<HTMLButtonElement>(
      "[data-cosmetic-main]",
    )!;
    const swatch =
      card!.querySelector<HTMLButtonElement>("[data-variant-key]")!;

    expect(shell.className).not.toMatch(/emerald|sky|blue/);
    expect(main.className).toMatch(/focus-visible:ring-white/);
    expect(swatch.className).toMatch(/focus-visible:ring-white/);
    expect(main.className).not.toMatch(/ring-blue/);
    expect(swatch.className).not.toMatch(/ring-blue/);
  });

  it("layers green equipped state over the rarity accent", async () => {
    installTranslations();
    await createCard();
    card!.state = "equipped";
    await card!.updateComplete;

    let shell = card!.querySelector<HTMLElement>("[data-cosmetic-rarity]")!;
    const badge = card!.querySelector<HTMLElement>(
      "[data-cosmetic-equipped='true']",
    )!;
    expect(shell.classList).toContain("border-violet-300/70");
    expect(shell.className).toMatch(/ring-emerald/);
    expect(shell.className).not.toMatch(/ring-blue/);
    expect(shell.className).toMatch(/shadow-\[/);
    expect(badge.className).toMatch(/bg-emerald/);
    expect(badge.className).toMatch(/shadow/);

    card!.state = "focused";
    await card!.updateComplete;
    shell = card!.querySelector<HTMLElement>("[data-cosmetic-rarity]")!;
    expect(shell.classList).toContain("border-violet-300/70");
    expect(shell.className).not.toMatch(/ring-blue/);
    expect(shell.className).not.toMatch(/ring-emerald/);
  });

  it("stacks the equipped badge above the card body and its overlays", async () => {
    installTranslations();
    await createCard();
    card!.state = "equipped";
    await card!.updateComplete;

    const badge = card!.querySelector<HTMLElement>(
      "[data-cosmetic-equipped='true']",
    )!;
    const badgeZ = Number(/\bz-\[(\d+)\]/.exec(badge.className)?.[1]);
    const styles = document.getElementById(
      "cosmetic-card-styles",
    )!.textContent!;
    const ruleZ = (selector: string) =>
      Number(
        new RegExp(`\\[${selector}\\][^{]*\\{[^}]*z-index:\\s*(\\d+)`).exec(
          styles,
        )?.[1],
      );

    // The badge is positioned but has no z-index of its own by default, so the
    // body (z-index: 3) and the shimmer overlay (2) both paint over it — the
    // preview swallows the badge. It must outrank both.
    expect(badgeZ).toBeGreaterThan(ruleZ("data-cosmetic-main"));
    expect(badgeZ).toBeGreaterThan(ruleZ("data-cosmetic-shimmer"));
    // ...but stay under the legendary sparkles, which sit at the card corners
    // where the badge is and are meant to read as the topmost layer.
    expect(badgeZ).toBeLessThan(ruleZ("data-cosmetic-sparkle"));
  });

  describe("Steam exclusive badge", () => {
    const BADGE = "[data-cosmetic-steam-exclusive]";
    const skin = (steamExclusive?: boolean): ResolvedCosmetic => ({
      type: "skin",
      cosmetic: {
        name: "moon",
        url: "/skins/moon.png",
        product: null,
        rarity: "epic",
        ...(steamExclusive === undefined ? {} : { steamExclusive }),
      } as never,
      colorPalette: null,
      relationship: "owned",
      key: "skin:moon",
    });
    const pattern = (palette: "red" | "blue"): ResolvedCosmetic => ({
      ...red,
      cosmetic: {
        ...(red.cosmetic as object),
        colorPalettes: [
          { name: "red", isArchived: false, steamExclusive: true },
          { name: "blue", isArchived: false },
        ],
      } as never,
      colorPalette: (palette === "red" ? red : blue).colorPalette,
      key: `pattern:stripes:${palette}`,
    });

    async function show(resolved: ResolvedCosmetic) {
      installTranslations();
      await createCard();
      card!.resolved = resolved;
      await card!.updateComplete;
    }

    it("shows the badge on a skin marked steamExclusive", async () => {
      await show(skin(true));
      expect(card!.querySelector(BADGE)).toBeTruthy();
    });

    it("hides it on an unmarked skin", async () => {
      await show(skin());
      expect(card!.querySelector(BADGE)).toBeNull();
    });

    it("shows it only on the granted palette of a pattern", async () => {
      await show(pattern("red"));
      expect(card!.querySelector(BADGE)).toBeTruthy();
      card!.resolved = pattern("blue");
      await card!.updateComplete;
      expect(card!.querySelector(BADGE)).toBeNull();
    });

    it("is a band across the artwork's top-right corner, like a sale", async () => {
      await show(skin(true));
      const corner = card!.querySelector<HTMLElement>(BADGE)!;
      expect(corner.className).toContain("right-0");
      expect(corner.className).toContain("top-0");
      expect(corner.className).toContain("overflow-hidden");
      expect(corner.className).toContain("pointer-events-none");
      const band = corner.querySelector<HTMLElement>("span")!;
      expect(band.className).toContain("rotate-45");
      expect(band.className).toContain("truncate");
      expect(band.textContent).toBe("cosmetics.steam_exclusive");
    });

    it("stays in the corner when the skin is equipped", async () => {
      await show(skin(true));
      card!.state = "equipped";
      await card!.updateComplete;
      expect(
        card!.querySelector("[data-cosmetic-equipped='true']"),
      ).toBeTruthy();
      const corner = card!.querySelector<HTMLElement>(BADGE)!;
      expect(corner.className).toContain("top-0");
      expect(corner.className).not.toContain("bottom-");
    });

    // The Inventory draws its own tiles, and it is where a granted skin is
    // found: these are owned, not sold, so the Store never shows them.
    it("is on the Inventory's tile for that skin", async () => {
      installTranslations();
      const tile = document.createElement(
        "inventory-item-tile",
      ) as InventoryItemTile;
      tile.resolved = skin(true);
      document.body.appendChild(tile);
      await tile.updateComplete;

      expect(tile.querySelector(`[data-tile-main] ${BADGE}`)).toBeTruthy();
      tile.resolved = skin();
      await tile.updateComplete;
      expect(tile.querySelector(BADGE)).toBeNull();
      tile.remove();
    });
  });

  describe("subscription perks tooltip", () => {
    const tier = (requiresSteamLicence: boolean): ResolvedCosmetic => ({
      type: "subscription",
      cosmetic: {
        name: requiresSteamLicence ? "steam_plus" : "gold",
        description: "",
        priceMonthly: 499,
        dailySoftCurrency: 0,
        dailyHardCurrency: 10,
        hardCurrencySignupBonus: 250,
        canCreatePublicLobbies: true,
        requiresSteamLicence,
        product: null,
        rarity: "epic",
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: requiresSteamLicence
        ? "subscription:steam_plus"
        : "subscription:gold",
    });

    async function perksOf(resolved: ResolvedCosmetic) {
      card = document.createElement("cosmetic-card") as CosmeticCard;
      card.resolved = resolved;
      document.body.appendChild(card);
      await card.updateComplete;
      const info = card.querySelector("cosmetic-info") as HTMLElement & {
        perks: { label: string }[];
      };
      return info.perks.map((perk) => perk.label);
    }

    it("lists the verified name and public lobbies for a web tier", async () => {
      installTranslations();
      expect(await perksOf(tier(false))).toEqual([
        "Verified username",
        "cosmetics.public_lobbies",
      ]);
    });

    it("lists neither for a tier the Steam licence already covers", async () => {
      installTranslations();
      expect(await perksOf(tier(true))).toEqual([]);
    });
  });

  it("hands its preview the size it is given", async () => {
    await createCard();
    const preview = () =>
      card!.querySelector("cosmetic-preview") as HTMLElement & {
        size: string;
      };
    expect(preview().size).toBe("card");
    card!.previewSize = "detail";
    await card!.updateComplete;
    expect(preview().size).toBe("detail");
  });

  describe("New badge", () => {
    async function createWith(
      cosmetic: Record<string, unknown>,
      relationship: ResolvedCosmetic["relationship"] = "purchasable",
      // null leaves the property at its default.
      showNewBadge: boolean | null = true,
    ) {
      card = document.createElement("cosmetic-card") as CosmeticCard;
      if (showNewBadge !== null) card.showNewBadge = showNewBadge;
      card.resolved = {
        ...red,
        relationship,
        cosmetic: { ...(red.cosmetic as object), ...cosmetic } as never,
      };
      document.body.appendChild(card);
      await card.updateComplete;
      return card;
    }
    const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

    it("marks a new item the player can buy", async () => {
      installTranslations();
      const c = await createWith({ priceHard: 100, newUntil: inAWeek() });
      expect(c.querySelector("[data-cosmetic-new]")?.textContent?.trim()).toBe(
        "New",
      );
    });

    it("shows only where the store asks for it (not the post-game offer)", async () => {
      const c = await createWith(
        { priceHard: 100, newUntil: inAWeek() },
        "purchasable",
        // Left unset: off is the default.
        null,
      );
      expect(c.querySelector("[data-cosmetic-new]")).toBeNull();
    });

    it("doesn't mark an owned item or one no longer new", async () => {
      let c = await createWith({ newUntil: inAWeek() }, "owned");
      expect(c.querySelector("[data-cosmetic-new]")).toBeNull();
      c.remove();
      c = await createWith({
        priceHard: 100,
        newUntil: new Date(Date.now() - 1000).toISOString(),
      });
      expect(c.querySelector("[data-cosmetic-new]")).toBeNull();
    });

    it("reads an unparseable newUntil as not new", () => {
      expect(newUntilMs({ newUntil: "soon" })).toBeNull();
      expect(isNew({ newUntil: "soon" })).toBe(false);
    });

    it("is a gold band across the artwork's top-right corner", async () => {
      installTranslations();
      const c = await createWith({ priceHard: 100, newUntil: inAWeek() });
      const corner = c.querySelector<HTMLElement>("[data-cosmetic-new]")!;
      // Alone, it takes the sale band's place: the outer band.
      expect(corner.dataset.cosmeticNew).toBe("outer");
      expect(corner.className).toContain("right-0");
      expect(corner.className).toContain("top-0");
      expect(corner.className).toContain("overflow-hidden");
      const band = corner.firstElementChild as HTMLElement;
      expect(band.className).toContain("rotate-45");
      expect(band.className).not.toContain("-rotate-45");
      expect(band.className).toContain("bg-cyber-yellow");
      expect(band.textContent?.trim()).toBe("New");
    });

    it("leaves the top-left corner to the details button", async () => {
      installTranslations();
      const c = await createWith({ priceHard: 100, newUntil: inAWeek() });
      c.interactive = true;
      await c.updateComplete;
      expect(c.querySelector("[data-cosmetic-new]")!.className).not.toContain(
        "left-0",
      );
      const info = c.querySelector<HTMLElement>("[data-cosmetic-info]")!;
      expect(info.className).toContain("top-2");
      expect(info.className).toContain("justify-start");
      // The preview button keeps its own corner.
      const eye = c.querySelector<HTMLElement>(
        "[data-cosmetic-preview-bubble]",
      )!;
      expect(eye.className).toContain("right-2");
      expect(eye.className).toContain("bottom-2");
    });

    it("stacks under a sale's band, in the same corner", async () => {
      installTranslations();
      const c = await createWith({
        priceHard: 75,
        listPriceHard: 100,
        promotion: {
          id: "1",
          name: "Sale",
          percentOff: 25,
          endsAt: inAWeek(),
        },
        newUntil: inAWeek(),
      });
      const sale = c.querySelector<HTMLElement>("[data-cosmetic-sale]")!;
      const corner = c.querySelector<HTMLElement>("[data-cosmetic-new]")!;
      expect(sale).toBeTruthy();
      // The discount keeps the outer band; New sits inside it.
      expect(corner.dataset.cosmeticNew).toBe("inner");
      expect(corner.className).toContain("right-0");
      expect(corner.className).toContain("top-0");
    });

    it("shrinks its bands and trims padding when compact", async () => {
      installTranslations();
      const c = await createWith({
        priceHard: 75,
        listPriceHard: 100,
        promotion: {
          id: "1",
          name: "Sale",
          percentOff: 25,
          endsAt: inAWeek(),
        },
        newUntil: inAWeek(),
      });
      const classes = () =>
        [
          ...c.querySelectorAll<HTMLElement>(
            "[data-cosmetic-sale], [data-cosmetic-sale] *, [data-cosmetic-new], [data-cosmetic-new] *",
          ),
        ].map((el) => el.className);
      expect(classes().some((cls) => cls.includes("sm:"))).toBe(true);
      expect(c.querySelector("[data-cosmetic-name]")!.className).toContain(
        "text-sm",
      );
      c.compact = true;
      await c.updateComplete;
      expect(classes()).toHaveLength(4);
      expect(classes().some((cls) => cls.includes("sm:"))).toBe(false);
      expect(
        c.querySelector<HTMLElement>("[data-cosmetic-sale]")!.className,
      ).toContain("h-12 w-12");
      expect(c.querySelector("[data-cosmetic-name]")!.className).toContain(
        "text-xs",
      );
      expect(c.querySelector("[data-cosmetic-main]")!.className).toContain(
        "px-2",
      );
    });
  });

  it("keeps a tile's Leaving foot below its name and swatches, never over them", async () => {
    installTranslations();
    card = document.createElement("cosmetic-card") as CosmeticCard;
    card.tile = true;
    card.showLeavingFoot = true;
    card.resolved = {
      ...red,
      relationship: "purchasable",
      cosmetic: {
        ...(red.cosmetic as object),
        priceHard: 100,
        availability: "limited",
        availableUntil: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        leavingSoonFrom: new Date(Date.now() - 60_000).toISOString(),
      } as never,
    };
    document.body.appendChild(card);
    await card.updateComplete;
    const bottom = card.querySelector("[data-cosmetic-tile-bottom]")!;
    expect(bottom).toBeTruthy();
    const label = bottom.querySelector("[data-cosmetic-tile-label]")!;
    const foot = bottom.querySelector("[data-cosmetic-leaving]")!;
    expect(label.querySelector("[data-cosmetic-name]")).toBeTruthy();
    // One strip: the label, then the foot beneath it, neither laid over
    // the other.
    expect([...bottom.children]).toEqual([label, foot]);
    expect(label.className).not.toContain("absolute");
    expect(foot.className).not.toContain("absolute");
  });
});
