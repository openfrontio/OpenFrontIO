import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getUserMe } from "../../src/client/Api";
import { userAuth } from "../../src/client/Auth";
import type { InventoryItemTile } from "../../src/client/components/inventory/InventoryItemTile";
import { itemStateOf } from "../../src/client/components/inventory/ItemState";
import {
  fetchCosmetics,
  invalidateCosmetics,
} from "../../src/client/Cosmetics";
import { COSMETICS_CHANGED } from "../../src/client/Experiments";
import { gamePortal } from "../../src/client/GamePortal";
import "../../src/client/InventoryModal";
import type { InventoryModal } from "../../src/client/InventoryModal";
import {
  CROWN_KEY,
  EFFECTS_KEY,
  FLAG_KEY,
  LOADOUTS_KEY,
  PATTERN_KEY,
  UserSettings,
} from "../../src/client/UserSettings";

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(),
}));

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  userAuth: vi.fn(),
}));

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(),
  invalidateCosmetics: vi.fn(),
}));

const base = { product: null, affiliateCode: null } as const;
const LATER = () => new Date(Date.now() + 3_600_000).toISOString();

const trail = (name: string, effectType: string, rarity = "common") => ({
  ...base,
  rarity,
  name,
  effectType,
  attributes: {
    type: "gradient",
    colors: ["#ffffff"],
    colorSize: 1,
    movementSpeed: 1,
  },
});

function makeCatalog(): Cosmetics {
  return {
    patterns: {
      hexgrid: {
        ...base,
        rarity: "rare",
        name: "hexgrid",
        pattern: "AAAAAA",
        artist: "Ada",
        aiDisclosed: false,
      },
      plain: { ...base, rarity: "common", name: "plain", pattern: "AAAAAA" },
      tiger: {
        ...base,
        rarity: "epic",
        name: "tiger",
        pattern: "AAAAAA",
      },
    },
    colorPalettes: {},
    flags: {
      owned_flag: {
        ...base,
        rarity: "common",
        name: "owned_flag",
        url: "/flags/owned.svg",
      },
    },
    crowns: {
      gold_crown: {
        ...base,
        rarity: "rare",
        name: "gold_crown",
        url: "/crowns/gold.svg",
      },
      sale_crown: {
        ...base,
        rarity: "epic",
        name: "sale_crown",
        url: "/crowns/sale.svg",
        artist: "Grace",
        aiDisclosed: true,
        priceHard: 300,
        listPriceHard: 400,
        priceSoft: 1800,
        listPriceSoft: 2400,
        promotion: {
          id: "p1",
          name: "Winter sale",
          percentOff: 25,
          endsAt: LATER(),
        },
      },
      season_crown: {
        ...base,
        rarity: "legendary",
        name: "season_crown",
        url: "/crowns/season.svg",
        unlockSource: { kind: "season", label: "Season 1 · free tier 20" },
      },
    },
    skins: {
      camo: {
        ...base,
        rarity: "uncommon",
        name: "camo",
        url: "/skins/camo.png",
        priceSoft: 4000,
      },
    },
    effects: {
      transportShipTrail: {
        smoke: trail("smoke", "transportShipTrail", "uncommon"),
        sparks: trail("sparks", "transportShipTrail", "rare"),
        comet: { ...trail("comet", "transportShipTrail"), priceHard: 200 },
      },
      nukeTrail: { ember: trail("ember", "nukeTrail") },
    },
  } as unknown as Cosmetics;
}

function makeUser(flares: string[]): UserMeResponse {
  return {
    user: {},
    player: {
      publicId: "in-game-test-player",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [] },
      friends: [],
      subscription: null,
      currency: { soft: 5000, hard: 5000 },
      flares,
    },
  } as unknown as UserMeResponse;
}

const OWNED = [
  "pattern:hexgrid",
  "pattern:plain",
  "pattern:tiger",
  "flag:owned_flag",
  "crown:gold_crown",
  "effect:smoke",
  "effect:sparks",
];

async function settle(modal: InventoryModal) {
  for (let i = 0; i < 4; i++) {
    await modal.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function tiles(root: ParentNode): InventoryItemTile[] {
  return [...root.querySelectorAll<InventoryItemTile>("inventory-item-tile")];
}

function tile(root: ParentNode, key: string): InventoryItemTile {
  const found = tiles(root).find(
    (candidate) =>
      candidate.resolved.key === key ||
      candidate.variants.some((variant) => variant.key === key),
  );
  if (!found) throw new Error(`no tile ${key}`);
  return found;
}

async function clickTile(modal: InventoryModal, key: string) {
  tile(modal, key)
    .querySelector<HTMLButtonElement>("[data-tile-main]")!
    .click();
  await settle(modal);
}

describe("Inventory In game tab", () => {
  let modal: InventoryModal;
  let messages: string[];
  const onMessage = (event: Event) =>
    messages.push((event as CustomEvent<{ message: string }>).detail.message);

  Element.prototype.animate ??= () => ({ cancel: () => {} }) as Animation;
  // jsdom has none; picking a part scrolls its items into view.
  Element.prototype.scrollIntoView ??= () => {};

  // Long grids (1,008 country flags) render a page at a time behind an
  // IntersectionObserver, as in the browser; jsdom has none.
  beforeAll(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    const settings = new UserSettings();
    for (const key of [
      PATTERN_KEY,
      FLAG_KEY,
      CROWN_KEY,
      EFFECTS_KEY,
      LOADOUTS_KEY,
    ]) {
      settings.removeCached(key);
    }
    messages = [];
    window.addEventListener("show-message", onMessage);
    vi.mocked(fetchCosmetics).mockResolvedValue(makeCatalog());
    vi.mocked(userAuth).mockResolvedValue({
      jwt: "token",
      claims: {},
    } as Awaited<ReturnType<typeof userAuth>>);
    vi.mocked(getUserMe).mockResolvedValue(makeUser(OWNED));
    modal = document.createElement("inventory-modal") as InventoryModal;
    modal.setAttribute("inline", "");
    document.body.appendChild(modal);
  });

  afterEach(() => {
    window.removeEventListener("show-message", onMessage);
    modal.remove();
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  async function open(
    tab = "skins",
    user: UserMeResponse | false = makeUser(OWNED),
  ) {
    if (user === false) {
      vi.mocked(userAuth).mockResolvedValue(false);
    } else {
      vi.mocked(getUserMe).mockResolvedValue(user);
    }
    modal.open({ tab });
    await settle(modal);
  }

  describe("tabs and routes", () => {
    it("opens In game on the requested category", async () => {
      await open("crowns");
      expect(
        modal
          .querySelector('[data-inventory-top-tab="ingame"]')!
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(
        modal.querySelector("[data-inventory-grid='crowns']"),
      ).not.toBeNull();
      expect(modal.querySelector("inventory-card-tab")).toBeNull();
    });

    it("tab=card opens the Player card tab", async () => {
      await open("card");
      expect(
        modal
          .querySelector('[data-inventory-top-tab="card"]')!
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(modal.querySelector("inventory-card-tab")).not.toBeNull();
      expect(modal.querySelector("[data-inventory-grid]")).toBeNull();
    });

    it("a sign-out hides the old account's card tab while it checks", async () => {
      await open("card");
      expect(modal.querySelector("inventory-card-tab")).not.toBeNull();
      let finishAuth!: (value: false) => void;
      vi.mocked(userAuth).mockImplementation(
        () =>
          new Promise((resolve) => {
            finishAuth = resolve;
          }),
      );
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: false }),
      );
      await modal.updateComplete;
      // userAuth's round trip is still out: the loading state, not the old
      // account's card.
      expect(modal.querySelector("inventory-card-tab")).toBeNull();
      expect(modal.querySelector("[data-inventory-skeleton]")).not.toBeNull();
      finishAuth(false);
      await settle(modal);
      expect(modal.querySelector("inventory-card-tab")).toBeNull();
    });

    it("the first load that throws still shows the error view", async () => {
      vi.mocked(fetchCosmetics).mockRejectedValue(new Error("offline"));
      await open("card");
      expect(
        modal.querySelector("[data-inventory-state='error']"),
      ).not.toBeNull();
    });

    it("the first load's failed catalogue fetch still shows the error view", async () => {
      vi.mocked(fetchCosmetics).mockResolvedValue(null);
      await open("card");
      expect(
        modal.querySelector("[data-inventory-state='error']"),
      ).not.toBeNull();
    });

    it("switches between the two tabs and back to the last category", async () => {
      await open("crowns");
      modal
        .querySelector<HTMLButtonElement>('[data-inventory-top-tab="card"]')!
        .click();
      await settle(modal);
      expect(modal.querySelector("inventory-card-tab")).not.toBeNull();
      modal
        .querySelector<HTMLButtonElement>('[data-inventory-top-tab="ingame"]')!
        .click();
      await settle(modal);
      expect(
        modal.querySelector("[data-inventory-grid='crowns']"),
      ).not.toBeNull();
    });
  });

  describe("grid", () => {
    it("sorts equipped first, then owned, then by rarity", async () => {
      new UserSettings().setSelectedPatternName("pattern:plain");
      await open("skins");
      expect(tiles(modal).map((t) => t.resolved.key)).toEqual([
        "pattern:plain",
        "pattern:tiger",
        "pattern:hexgrid",
        "pattern:default",
      ]);
    });

    it("marks the equipped tile with text and a corner check, not colour alone", async () => {
      new UserSettings().setSelectedPatternName("pattern:hexgrid");
      await open("skins");
      const equipped = tile(modal, "pattern:hexgrid");
      expect(equipped.state).toBe("equipped");
      expect(
        equipped.querySelector("[data-tile-footer]")!.textContent,
      ).toContain("inventory.equipped");
      expect(equipped.querySelector("[data-tile-check]")).not.toBeNull();
      expect(
        tile(modal, "pattern:tiger").querySelector("[data-tile-footer]")!
          .textContent,
      ).toContain("inventory.state_owned");
    });

    it("counts owned items as tiles, colours included in one", async () => {
      const catalog = makeCatalog() as unknown as {
        patterns: Record<string, Record<string, unknown>>;
        colorPalettes: Record<string, unknown>;
      };
      catalog.patterns.plain.colorPalettes = [
        { name: "red", isArchived: false },
        { name: "blue", isArchived: false },
      ];
      catalog.colorPalettes = {
        red: { name: "red", primaryColor: "#f00", secondaryColor: "#000" },
        blue: { name: "blue", primaryColor: "#00f", secondaryColor: "#000" },
      };
      vi.mocked(fetchCosmetics).mockResolvedValue(
        catalog as unknown as Cosmetics,
      );
      await open(
        "skins",
        makeUser([...OWNED, "pattern:plain:red", "pattern:plain:blue"]),
      );
      const tilesWithItems = tiles(modal).filter(
        (t) => t.resolved.cosmetic !== null,
      );
      expect(
        modal
          .querySelector("[data-inventory-owned-count]")!
          .textContent!.trim(),
      ).toBe(String(tilesWithItems.length));
      expect(
        (modal as unknown as { ownedCount(c: string): number }).ownedCount(
          "skins",
        ),
      ).toBe(tilesWithItems.length);
      // One swatch per colour, the default look included; each a full-size
      // touch target.
      const swatches = [
        ...tile(modal, "pattern:plain").querySelectorAll<HTMLElement>(
          "[data-variant-key]",
        ),
      ];
      expect(
        swatches.map((swatch) => swatch.dataset.variantKey).sort(),
      ).toEqual(["pattern:plain", "pattern:plain:blue", "pattern:plain:red"]);
      for (const swatch of swatches) {
        expect(swatch.className).toMatch(/(^| )h-11( |$)/);
        expect(swatch.className).toMatch(/(^| )w-11( |$)/);
      }
    });

    it("a pattern with one colour still offers its default look", async () => {
      const catalog = makeCatalog() as unknown as {
        patterns: Record<string, Record<string, unknown>>;
        colorPalettes: Record<string, unknown>;
      };
      catalog.patterns.plain.colorPalettes = [
        { name: "red", isArchived: false },
      ];
      catalog.colorPalettes = {
        red: { name: "red", primaryColor: "#f00", secondaryColor: "#000" },
      };
      vi.mocked(fetchCosmetics).mockResolvedValue(
        catalog as unknown as Cosmetics,
      );
      await open("skins", makeUser([...OWNED, "pattern:plain:red"]));
      const plainTile = tile(modal, "pattern:plain");
      const fallback = plainTile.querySelector<HTMLButtonElement>(
        '[data-variant-key="pattern:plain"]',
      );
      expect(fallback).not.toBeNull();
      expect(fallback!.getAttribute("aria-label")).toBe(
        "territory_patterns.pattern.default",
      );
      expect(
        plainTile.querySelector('[data-variant-key="pattern:plain:red"]'),
      ).not.toBeNull();
    });

    it("on phones, says what was equipped in its own status line", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query.includes("max-width"),
      }));
      try {
        await open("crowns");
        await clickTile(modal, "crown:gold_crown");
        expect(
          modal.querySelector("[data-inventory-status]")!.textContent,
        ).toContain("inventory.item_equipped");
        expect(messages).toEqual([]);
        // Reopened within the 2 s: no stale message.
        modal.close();
        await settle(modal);
        modal.open({ tab: "crowns" });
        await settle(modal);
        expect(
          modal.querySelector("[data-inventory-status]")!.textContent!.trim(),
        ).toBe("");
      } finally {
        vi.unstubAllGlobals();
        vi.stubGlobal(
          "IntersectionObserver",
          class {
            observe() {}
            unobserve() {}
            disconnect() {}
          },
        );
      }
    });

    it("shows the rarity word at the top of each tile", async () => {
      await open("skins");
      expect(
        tile(modal, "pattern:tiger").querySelector("[data-tile-rarity]")!
          .textContent,
      ).toMatch(/\S/);
    });

    it("clicking an owned tile equips it at once with a message and no save bar", async () => {
      await open("crowns");
      await clickTile(modal, "crown:gold_crown");
      expect(new UserSettings().getSelectedCrownName()).toBe("gold_crown");
      expect(tile(modal, "crown:gold_crown").state).toBe("equipped");
      expect(messages).toContain("inventory.item_equipped");
      expect(modal.querySelector("[data-inventory-save-bar]")).toBeNull();
    });

    it("never shows an item the account doesn't own as equipped", async () => {
      // Equipped on this device, but not owned by this account.
      new UserSettings().setSelectedCrownName("sale_crown");
      await open("crowns");
      expect(tiles(modal).some((t) => t.state === "equipped")).toBe(false);
      expect(
        modal.querySelector('[data-map-slot="crown"]')!.textContent,
      ).toContain("inventory.slot_default");
    });

    it("offers Use default instead of Unequip", async () => {
      new UserSettings().setSelectedCrownName("gold_crown");
      await open("crowns");
      expect(modal.querySelector("[data-inventory-unequip]")).toBeNull();
      const useDefault = modal.querySelector<HTMLButtonElement>(
        "[data-inventory-use-default]",
      )!;
      expect(useDefault.textContent).toContain("inventory.use_default");
      useDefault.click();
      await settle(modal);
      expect(new UserSettings().getSelectedCrownName()).toBeNull();
    });

    it("Undo puts back the look from before Unequip all", async () => {
      new UserSettings().setSelectedCrownName("gold_crown");
      await open("crowns");
      modal
        .querySelector<HTMLElement & { onUnequipAll: () => void }>(
          "inventory-loadout-select",
        )!
        .onUnequipAll();
      await settle(modal);
      expect(new UserSettings().getSelectedCrownName()).toBeNull();
      modal.querySelector<HTMLButtonElement>("[data-inventory-undo]")!.click();
      await settle(modal);
      expect(new UserSettings().getSelectedCrownName()).toBe("gold_crown");
    });

    it("Undo after picking a loadout puts back the loadout that was active", async () => {
      const settings = new UserSettings();
      settings.setSelectedCrownName("gold_crown");
      settings.addLoadout(); // 01: gold crown
      settings.setActiveLoadout(null);
      settings.setSelectedCrownName(undefined);
      settings.addLoadout(); // 02: no crown, now active
      await open("crowns");
      modal
        .querySelector<HTMLElement & { onSelect: (name: string) => void }>(
          "inventory-loadout-select",
        )!
        .onSelect("01");
      await settle(modal);
      expect(new UserSettings().getActiveLoadout()).toBe("01");
      modal.querySelector<HTMLButtonElement>("[data-inventory-undo]")!.click();
      await settle(modal);
      expect(new UserSettings().getActiveLoadout()).toBe("02");
      expect(new UserSettings().getSelectedCrownName()).toBeNull();
      expect(modal.querySelector("[data-loadout-update]")).toBeNull();
    });

    it("a click that changes nothing adds no Undo step", async () => {
      new UserSettings().setSelectedCrownName("gold_crown");
      await open("crowns");
      await clickTile(modal, "crown:gold_crown");
      expect(
        modal.querySelector<HTMLButtonElement>("[data-inventory-undo]")!
          .disabled,
      ).toBe(true);
    });

    it("Undo forgets the old account's looks when the session changes", async () => {
      await open("crowns");
      await clickTile(modal, "crown:gold_crown");
      const undo = () =>
        modal.querySelector<HTMLButtonElement>("[data-inventory-undo]")!;
      expect(undo().disabled).toBe(false);
      window.dispatchEvent(new CustomEvent("session-cleared"));
      await settle(modal);
      // The new session's profile loads the Inventory again.
      await open("crowns");
      expect(undo().disabled).toBe(true);
    });

    it("ends each grid with the Store tile", async () => {
      await open("skins");
      const grid = modal.querySelector("[data-inventory-grid='skins']")!;
      expect(
        grid.lastElementChild!.hasAttribute("data-inventory-store-tile"),
      ).toBe(true);
    });
  });

  describe("loadout dropdown", () => {
    it("lists loadouts in a dropdown that equips the chosen one", async () => {
      const settings = new UserSettings();
      settings.setSelectedCrownName("gold_crown");
      settings.addLoadout(); // 01: gold crown
      settings.setActiveLoadout(null);
      settings.setSelectedCrownName(undefined);
      settings.addLoadout(); // 02: no crown, now active
      await open("crowns");
      const select = modal.querySelector<HTMLSelectElement>(
        "[data-loadout-select]",
      )!;
      expect(
        [...select.querySelectorAll("option[data-loadout-slot]")].map(
          (o) => (o as HTMLOptionElement).value,
        ),
      ).toEqual(["01", "02"]);
      expect(select.value).toBe("02");
      select.value = "01";
      select.dispatchEvent(new Event("change"));
      await settle(modal);
      expect(new UserSettings().getSelectedCrownName()).toBe("gold_crown");
      expect(new UserSettings().getActiveLoadout()).toBe("01");
      expect(
        modal.querySelector("[data-inventory-loadout-area]")!.textContent,
      ).toContain("inventory.loadout_on_device");
    });

    it("choosing the active loadout again keeps the unsaved look", async () => {
      const settings = new UserSettings();
      settings.addLoadout(); // 01, active, nothing equipped
      await open("crowns");
      await clickTile(modal, "crown:gold_crown");
      expect(modal.querySelector("[data-loadout-edited]")).not.toBeNull();
      // The native select fires no change for the option already chosen;
      // the component's callback is what a choice reaches.
      modal
        .querySelector<HTMLElement & { onSelect: (name: string) => void }>(
          "inventory-loadout-select",
        )!
        .onSelect("01");
      await settle(modal);
      expect(new UserSettings().getSelectedCrownName()).toBe("gold_crown");
      expect(modal.querySelector("[data-loadout-edited]")).not.toBeNull();
    });

    it("a loadout saved with a legacy country flag isn't edited once the flag migrates", async () => {
      const settings = new UserSettings();
      settings.setFlag("us"); // saved before the country: prefix
      settings.addLoadout(); // 01 holds "us"
      expect(settings.getLoadout("01")?.flag).toBe("us");
      expect(settings.getFlag()).toBe("country:us"); // migrates the live key
      await open("crowns");
      expect(modal.querySelector("[data-loadout-edited]")).toBeNull();
    });

    it("shows <name> · edited with Update when the look differs", async () => {
      const settings = new UserSettings();
      settings.addLoadout(); // 01, active, nothing equipped
      await open("crowns");
      expect(modal.querySelector("[data-loadout-edited]")).toBeNull();
      // Equipping from the grid changes the look, not the loadout.
      await clickTile(modal, "crown:gold_crown");
      expect(new UserSettings().getSelectedCrownName()).toBe("gold_crown");
      expect(new UserSettings().getLoadout("01")?.crown).toBeNull();
      expect(modal.querySelector("[data-loadout-edited]")).not.toBeNull();
      expect(
        modal.querySelector("[data-loadout-edited]")!.textContent,
      ).toContain("inventory.loadout_edited");
      modal.querySelector<HTMLButtonElement>("[data-loadout-update]")!.click();
      await settle(modal);
      expect(new UserSettings().getLoadout("01")?.crown).toBe("gold_crown");
      expect(modal.querySelector("[data-loadout-edited]")).toBeNull();
    });
  });

  describe("states", () => {
    it("signed out: sign-in prompt, and country flags stay usable marked Free", async () => {
      await open("flags", false);
      expect(modal.querySelector("[data-inventory-sign-in]")).not.toBeNull();
      const search = modal.querySelector<HTMLInputElement>(
        "[data-inventory-search]",
      )!;
      search.value = "gb";
      search.dispatchEvent(new Event("input"));
      await settle(modal);
      const gb = tile(modal, "country:gb");
      expect(gb.querySelector("[data-tile-footer]")!.textContent).toContain(
        "inventory.free",
      );
      await clickTile(modal, "country:gb");
      expect(new UserSettings().getFlag()).toBe("country:gb");
    });

    it("loading: skeleton tiles", async () => {
      vi.mocked(fetchCosmetics).mockReturnValue(new Promise(() => {}));
      modal.open({ tab: "skins" });
      await modal.updateComplete;
      expect(
        modal.querySelectorAll("[data-inventory-skeleton-tile]").length,
      ).toBeGreaterThan(0);
    });

    it("owns nothing: the default shows equipped, with a note and a Store link", async () => {
      await open("skins", makeUser([]));
      expect(tile(modal, "pattern:default").state).toBe("equipped");
      const empty = modal.querySelector("[data-inventory-empty='nothing']")!;
      expect(empty.textContent).toContain("inventory.no_owned_skins");
      expect(
        empty.querySelector("[data-inventory-browse-store]"),
      ).not.toBeNull();
    });

    it("owns no crowns: says so, with Browse the Store", async () => {
      await open("crowns", makeUser([]));
      const empty = modal.querySelector("[data-inventory-empty='filter']")!;
      expect(empty.textContent).toContain("inventory.empty_owned_crowns");
      expect(
        empty.querySelector("[data-inventory-browse-store]"),
      ).not.toBeNull();
    });
  });

  describe("effects", () => {
    it("opens on the first effect slot, and a chip opens its own", async () => {
      new UserSettings().setSelectedEffectName("transportShipTrail", "smoke");
      await open("effects");
      const chip = (slot: string) =>
        modal.querySelector<HTMLButtonElement>(`[data-map-slot="${slot}"]`)!;
      expect(chip("transportShipTrail").getAttribute("aria-pressed")).toBe(
        "true",
      );
      expect(chip("transportShipTrail").textContent).toMatch(/smoke/i);
      expect(tiles(modal).map((t) => t.resolved.key)).toEqual([
        "effect:transportShipTrail:smoke",
        "effect:transportShipTrail:sparks",
      ]);

      chip("nukeTrail").click();
      await settle(modal);
      expect(chip("nukeTrail").getAttribute("aria-pressed")).toBe("true");
      expect(
        modal.querySelector("[data-inventory-grid='nukeTrail']"),
      ).not.toBeNull();
    });

    it("names every part of the look in the slot strip", async () => {
      await open("skins");
      expect(
        [...modal.querySelectorAll<HTMLElement>("[data-map-slot]")]
          .map((chip) => chip.dataset.mapSlot)
          .sort(),
      ).toEqual(
        [
          "skin",
          "flag",
          "crown",
          "transportShipTrail",
          "nukeTrail",
          "atom",
          "hydro",
          "mirvWarhead",
          "structures",
          "warship",
          "train",
          "railroad",
        ].sort(),
      );
    });

    it("equips the effect picked", async () => {
      await open("effects");
      await clickTile(modal, "effect:transportShipTrail:sparks");
      expect(
        new UserSettings().getSelectedEffectName("transportShipTrail"),
      ).toBe("sparks");
    });
  });

  describe("the map is the only view", () => {
    it("ignores a List choice saved before, and offers no toggle", async () => {
      localStorage.setItem("inventoryView", "list");
      modal.remove();
      modal = document.createElement("inventory-modal") as InventoryModal;
      document.body.appendChild(modal);
      await open("crowns");
      expect(modal.querySelector("[data-map-slots]")).not.toBeNull();
      expect(modal.querySelector("[data-inventory-view]")).toBeNull();
    });

    it("shows only what you own, and its Store tile is the way to buy", async () => {
      await open("crowns");
      expect(() => tile(modal, "crown:sale_crown")).toThrow();
      expect(modal.querySelector("[data-inventory-store-tile]")).not.toBeNull();
    });

    it.each([
      ["skins", "tab=cosmetics&sub=patterns"],
      ["flags", "tab=cosmetics&sub=flags"],
      ["crowns", "tab=cosmetics&sub=crowns"],
      ["effects", "tab=effects"],
    ])("the %s Store tile opens that part of the Store", async (tab, page) => {
      await open(tab);
      modal
        .querySelector<HTMLButtonElement>("[data-inventory-store-tile]")!
        .click();
      await settle(modal);
      expect(window.location.hash).toBe(`#modal=store&${page}&from=inventory`);
    });

    it("an empty category's Browse the Store opens that part of it", async () => {
      await open("crowns", makeUser([]));
      modal
        .querySelector<HTMLButtonElement>("[data-inventory-browse-store]")!
        .click();
      await settle(modal);
      expect(window.location.hash).toContain("sub=crowns");
    });

    it("its Store tile is hidden on game portals, which have no checkout", async () => {
      await open("crowns");
      expect(
        modal.querySelector("[data-inventory-store-tile]")!.classList,
      ).toContain("no-game-portal");
    });

    it("an empty category's Browse the Store is hidden on game portals", async () => {
      await open("crowns", makeUser([]));
      expect(
        modal.querySelector("[data-inventory-browse-store]")!.classList,
      ).toContain("no-game-portal");
    });

    it.each([
      ["crazygames", true],
      ["poki", false],
      ["viverse", false],
      [null, false],
    ] as const)(
      "on %s, a plain note points to the Steam version: %s",
      async (portal, shown) => {
        const name = vi.spyOn(gamePortal, "name").mockReturnValue(portal);
        try {
          await open("crowns");
          const note = modal.querySelector("[data-inventory-steam-note]");
          if (!shown) {
            expect(note).toBeNull();
            return;
          }
          expect(note!.textContent).toContain(
            "inventory.steam_more_customization",
          );
          // Not a link or a button: the portal allows no outside CTA.
          expect(note!.querySelector("a, button")).toBeNull();
          expect(note!.closest("a, button")).toBeNull();
        } finally {
          name.mockRestore();
        }
      },
    );

    it("shows the player's boosters above the map", async () => {
      const user = makeUser(OWNED);
      (user.player as { xpBoosters?: unknown }).xpBoosters = [];
      await open("crowns", user);
      const boosters = modal.querySelector<
        HTMLElement & { boosters?: unknown }
      >("inventory-boosters")!;
      expect(boosters.boosters).toBe(
        (user.player as { xpBoosters?: unknown }).xpBoosters,
      );
      expect(
        boosters.compareDocumentPosition(
          modal.querySelector("[data-map-slots]")!,
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
  });

  describe("catalogue changes", () => {
    const raisedCatalog = () => {
      const raised = makeCatalog();
      (raised.crowns!.sale_crown as { priceHard: number }).priceHard = 350;
      return raised;
    };
    const announce = (catalog: Cosmetics) =>
      document.dispatchEvent(
        new CustomEvent(COSMETICS_CHANGED, { detail: catalog }),
      );
    const inUse = () =>
      (modal as unknown as { cosmetics: Cosmetics | null }).cosmetics;

    it("a catalogue refresh that lands after a catalogue change keeps the newer one", async () => {
      await open("crowns");
      // A refresh (the sale-end timer, or reopening) goes out...
      let landOld!: (c: Cosmetics) => void;
      vi.mocked(fetchCosmetics).mockReturnValueOnce(
        new Promise<Cosmetics>((resolve) => (landOld = resolve)),
      );
      const refresh = (
        modal as unknown as { refreshCatalog(): Promise<void> }
      ).refreshCatalog();
      // ...then the group's catalogue is announced. (The real cache is left
      // alone: it can lag behind what was announced.)
      const raised = raisedCatalog();
      announce(raised);
      // ...and the older answer lands last.
      landOld(makeCatalog());
      await refresh;
      await settle(modal);
      expect(inUse()).toBe(raised);
    });

    it("a catalogue announced during the first load isn't replaced by the plain one", async () => {
      // The first load's catalogue request is out...
      let landPlain!: (c: Cosmetics) => void;
      vi.mocked(fetchCosmetics).mockReturnValueOnce(
        new Promise<Cosmetics>((resolve) => (landPlain = resolve)),
      );
      modal.open({ tab: "crowns" });
      await settle(modal);
      // ...the group's catalogue is announced...
      const raised = raisedCatalog();
      announce(raised);
      // ...and the plain answer lands last.
      landPlain(makeCatalog());
      await settle(modal);
      expect(inUse()).toBe(raised);
    });
  });

  describe("catalogue refetch for an ended sale", () => {
    afterEach(() => vi.useRealTimers());

    function endingCatalog(endsAt: number): Cosmetics {
      const catalog = makeCatalog() as unknown as {
        crowns: Record<string, { promotion: { endsAt: string } }>;
      };
      catalog.crowns.sale_crown.promotion.endsAt = new Date(
        endsAt,
      ).toISOString();
      return catalog as unknown as Cosmetics;
    }

    it("refetches once for a sale that ended after the catalogue was fetched", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(fetchCosmetics).mockResolvedValue(
        endingCatalog(Date.now() + 5_000),
      );
      await open("crowns");
      modal.close();
      await settle(modal);
      vi.advanceTimersByTime(6_000);
      vi.mocked(invalidateCosmetics).mockClear();

      modal.open({ tab: "crowns" });
      await settle(modal);
      expect(invalidateCosmetics).toHaveBeenCalledTimes(1);

      // The CDN still serves the ended sale: no refetch on every open.
      modal.close();
      await settle(modal);
      modal.open({ tab: "crowns" });
      await settle(modal);
      expect(invalidateCosmetics).toHaveBeenCalledTimes(1);
    });

    it("doesn't refetch for a sale that had ended before the catalogue was fetched", async () => {
      vi.mocked(fetchCosmetics).mockResolvedValue(
        endingCatalog(Date.now() - 60_000),
      );
      await open("crowns");
      vi.mocked(invalidateCosmetics).mockClear();
      modal.close();
      await settle(modal);
      modal.open({ tab: "crowns" });
      await settle(modal);
      expect(invalidateCosmetics).not.toHaveBeenCalled();
    });
  });

  describe("accessibility and previews", () => {
    function describedBy(el: Element): string {
      return (el.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    }

    it("a tile's button is described by its state", async () => {
      new UserSettings().setSelectedPatternName("pattern:hexgrid");
      await open("crowns");
      const owned = tile(modal, "crown:gold_crown").querySelector(
        "[data-tile-main]",
      )!;
      expect(owned.getAttribute("aria-label")).toBeTruthy();
      expect(describedBy(owned)).toContain("inventory.state_owned");
    });

    it("owned tiles keep the 3D preview and the artist credits", async () => {
      await open("skins");
      const hex = tile(modal, "pattern:hexgrid");
      const info = hex.querySelector("cosmetic-info") as unknown as {
        artist?: string;
        aiDisclosed?: boolean;
      };
      expect(info.artist).toBe("Ada");
      expect(info.aiDisclosed).toBe(false);
      expect(
        hex.querySelector(
          "[data-tile-main] cosmetic-info, [data-tile-main] button",
        ),
      ).toBeNull();
      hex
        .querySelector<HTMLButtonElement>("cosmetic-preview-bubble button")!
        .click();
      await settle(modal);
      expect(modal.querySelector("cosmetic-preview-modal")).not.toBeNull();
      expect(new UserSettings().getSelectedPatternName(null)).toBeNull();
    });
  });

  describe("phone", () => {
    it("keeps text at 11px or more and touch targets at least 44px", async () => {
      await open("effects");
      // The item artwork (<cosmetic-preview>) is shared with the Store and
      // not part of this check.
      const copy = modal.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("cosmetic-preview").forEach((el) => el.remove());
      const html = copy.innerHTML;
      expect(html).not.toMatch(/text-\[(?:[0-9]|10)px\]/);
      for (const selector of [
        "[data-inventory-top-tab]",
        "[data-inventory-search]",
        "[data-inventory-use-default]",
        "[data-inventory-undo]",
        "[data-map-slot]",
      ]) {
        const elements = modal.querySelectorAll(selector);
        expect(elements.length, selector).toBeGreaterThan(0);
        for (const el of elements) {
          expect(el.className, selector).toMatch(
            /min-h-11|h-11|min-h-12|h-12|min-h-24/,
          );
        }
      }
    });
  });
});

describe("itemStateOf", () => {
  const resolved = (relationship: string, extra: object = {}) =>
    ({
      type: "crown",
      cosmetic: { name: "x", rarity: "common", ...extra },
      colorPalette: null,
      relationship,
      key: "crown:x",
    }) as never;

  it("maps ownership and equip state", () => {
    expect(itemStateOf(resolved("owned"), true)).toBe("equipped");
    expect(itemStateOf(resolved("owned"), false)).toBe("owned");
    expect(itemStateOf(resolved("purchasable", { priceHard: 1 }), false)).toBe(
      "forSale",
    );
    expect(
      itemStateOf(
        resolved("blocked", { unlockSource: { kind: "quest", label: "Q" } }),
        false,
      ),
    ).toBe("earned");
    expect(itemStateOf(resolved("blocked"), false)).toBeNull();
  });
});
