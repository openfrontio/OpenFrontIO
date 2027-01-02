import type { TrackFlare, UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  type Cosmetics,
  CosmeticsSchema,
  EffectSchema,
  type EffectType as CatalogueEffectType,
  isWaitingStyle,
} from "@openfront/shared/CosmeticSchemas";
import * as EffectSettings from "@openfront/shared/EffectSettings";
import {
  EFFECT_SETTINGS,
  effectStyle,
  type EffectType,
  NEW_EXPLOSION_STYLES,
  offersBomb,
  perBomb,
  WAKE_STYLES,
} from "@openfront/shared/EffectSettings";
import * as UnitLooks from "@openfront/shared/UnitLooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserMe } from "../../src/client/Api";
import { findClanAffiliateCode } from "../../src/client/components/clan/ClanShared";
import { describeFlareCosmetic } from "../../src/client/components/FlareCosmetic";
import { lobbyStorePicks } from "../../src/client/components/LobbyStoreRow";
import {
  flashSaleItemName,
  saleCoversEverything,
  salesPlayerCanBuy,
} from "../../src/client/components/SaleBanner";
import {
  getPlayerCosmeticsRefs,
  invalidateCosmetics,
  pickRandomOwnedCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
  resolveLoadoutCosmeticsRefs,
} from "../../src/client/Cosmetics";
import "../../src/client/InventoryModal";
import type { InventoryModal } from "../../src/client/InventoryModal";
import { starterPackView } from "../../src/client/StarterPack";
import "../../src/client/Store";
import type { StoreModal } from "../../src/client/Store";
import { storeNewBadgeShown } from "../../src/client/StoreNewBadge";
import { storePurchasables } from "../../src/client/StoreSellable";
import { UserSettings } from "../../src/client/UserSettings";

// A style whose switch is off: the catalogue may have an item with it, but no player
// sees it, can buy it or gets it. With the switch on it is everywhere.

/** The switches that are on: all, or those with these names. */
const on = vi.hoisted(() => ({ switches: new Set<string>(), all: false }));
const withSwitches = vi.hoisted(() => (original: object) => {
  const module = { ...original };
  for (const name of Object.keys(module)) {
    if (!name.endsWith("_LIVE")) continue;
    Object.defineProperty(module, name, {
      enumerable: true,
      get: () => on.all || on.switches.has(name),
    });
  }
  return module;
});
vi.mock("@openfront/shared/EffectSettings", async (original) =>
  withSwitches(await original<object>()),
);
vi.mock("@openfront/shared/UnitLooks", async (original) =>
  withSwitches(await original<object>()),
);

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getApiBase: () => "https://api.test",
  getUserMe: vi.fn(),
}));

vi.mock("../../src/client/Payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Payments")>()),
  paymentsProvider: () => "stripe",
  starterPackRefusedAsUsed: () => false,
}));

/** The styles that are on sale without a switch. They must never be hidden. */
const ALWAYS: Partial<Record<EffectType, readonly string[]>> = {
  transportShipTrail: ["gradient", "transition"],
  nukeTrail: ["gradient", "transition", "spiral"],
  nukeExplosion: ["shockwave", "sparkles", "embers"],
  structures: ["gradient", "transition"],
  warship: ["gradient", "transition"],
  train: ["gradient", "transition"],
  railroad: ["gradient", "transition"],
};

const KINDS = Object.keys(EFFECT_SETTINGS) as EffectType[];

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const SALE = { id: "s", name: "Sale", percentOff: 50, endsAt: at(1) };

/** An item as an editor would save it: new, and on sale. */
function item(kind: EffectType, type: string) {
  const style = effectStyle(kind, type)!;
  const bomb = style.bombs?.[0] ?? "atom";
  const attributes: Record<string, unknown> = {
    type,
    colors: Array<string>(style.colors ?? 1).fill("#ff0000"),
  };
  if (kind === "nukeExplosion") attributes.nukeType = bomb;
  for (const setting of style.settings)
    if (offersBomb(setting, bomb))
      attributes[setting.key] = perBomb(setting.default, bomb);
  return {
    ...{
      name: `${type}_${KINDS.indexOf(kind)}`.toLowerCase(),
      effectType: kind,
      attributes,
    },
    ...{ product: null, rarity: "common", affiliateCode: null },
    ...{ priceHard: 5, listPriceHard: 10, promotion: SALE, newUntil: at(3) },
  };
}
type Item = ReturnType<typeof item>;

/** Every style in the list that the catalogue accepts, with an item that has it. */
const ITEMS = KINDS.flatMap((kind) =>
  EFFECT_SETTINGS[kind].styles.map(({ type }) => ({
    ...{ kind, type, item: item(kind, type) },
    isAlways: ALWAYS[kind]?.includes(type) ?? false,
  })),
).filter(({ item }) => EffectSchema.safeParse(item).success);
/** The kinds that the catalogue has: an item of any other was dropped above. */
const waits = ({ kind, type }: { kind: EffectType; type: string }) =>
  isWaitingStyle(kind as CatalogueEffectType, type);
const OLD = ITEMS.filter((one) => one.isAlways).map((one) => one.item);
const NEW = ITEMS.filter((one) => !one.isAlways).map((one) => one.item);

const pack = (name: string, ...items: Item[]) => ({
  ...{ name, displayName: name, description: "", rarity: "common" },
  priceHard: 20,
  items: items.map((item) => ({ type: "effect", name: item.name })),
});
const starterPack = (...items: Item[]) => ({
  ...pack("start", ...items),
  ...{ currency: "hard", amount: 500, bonusAmount: 0 },
  product: { productId: "p", priceId: "q", price: "$4.99" },
});

function rawCatalogue(items: readonly Item[], extra: object = {}) {
  const effects: Record<string, Record<string, Item>> = {};
  for (const one of items) (effects[one.effectType] ??= {})[one.name] = one;
  return { patterns: {}, flags: {}, effects, ...extra };
}
const catalogue = (items: readonly Item[], extra?: object): Cosmetics =>
  CosmeticsSchema.parse(rawCatalogue(items, extra));

const player = (...flares: string[]) =>
  ({ player: { publicId: "player-1", flares } }) as unknown as UserMeResponse;
const OWNS_ALL = player("effect:*");

const keyOf = (one: Item) => `effect:${one.effectType}:${one.name}`;
const keysOf = (items: readonly Item[]) => items.map(keyOf).sort();
const shownKeys = (items: readonly ResolvedCosmetic[]) =>
  items
    .map(({ key }) => key)
    .filter((key) => key.startsWith("effect:"))
    .sort();
const slotOf = ({ effectType, attributes }: Item) =>
  (attributes.nukeType as string | undefined) ?? effectType;

function resetSettings(): void {
  UserSettings.setPlayerId(null);
  localStorage.clear();
  (
    UserSettings as unknown as { cache: Map<string, string | null> }
  ).cache.clear();
}

function setSwitches(all: boolean, ...names: string[]): void {
  on.all = all;
  on.switches = new Set(names);
}
afterEach(() => setSwitches(false));

describe("the rule", () => {
  // A new kind fails here until isWaitingStyle() has its styles.
  it("is for every style that wasn't on sale before, and no other", () => {
    for (const one of ITEMS)
      expect(waits(one), one.item.name).toBe(!one.isAlways);
    expect(OLD).toHaveLength(Object.values(ALWAYS).flat().length);
    expect(ITEMS.map(({ type }) => type)).toEqual(
      expect.arrayContaining([...WAKE_STYLES, ...NEW_EXPLOSION_STYLES]),
    );
  });

  it("ends for each style with one switch, and for all with all", () => {
    const switches = Object.keys({ ...EffectSettings, ...UnitLooks }).filter(
      (name) => name.endsWith("_LIVE"),
    );
    for (const one of ITEMS) {
      const ending = switches.filter((name) => {
        setSwitches(false, name);
        return !waits(one);
      });
      expect(ending, one.item.name).toHaveLength(
        one.isAlways ? switches.length : 1,
      );
      setSwitches(true);
      expect(waits(one)).toBe(false);
    }
  });

  it("isn't for a style that nobody knows", () => {
    expect(isWaitingStyle("transportShipTrail", "no_such_style")).toBe(false);
  });
});

describe.each([
  ["off", false],
  ["on", true],
])("with the switches %s", (_, isLive) => {
  const SHOWN = isLive ? [...OLD, ...NEW] : OLD;
  const all = () => catalogue([...OLD, ...NEW]);

  beforeEach(() => {
    setSwitches(isLive);
    invalidateCosmetics();
    resetSettings();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ...{ ok: true, status: 200, headers: new Headers() },
        json: async () => rawCatalogue([...OLD, ...NEW]),
      })),
    );
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  afterEach(() => {
    invalidateCosmetics();
    resetSettings();
    vi.unstubAllGlobals();
  });

  it("the Store's lists and the lobby's store row", () => {
    type Groups = readonly (readonly ResolvedCosmetic[])[];
    const store = Object.assign(
      document.createElement("store-modal") as StoreModal,
      { cosmetics: all(), userMeResponse: false },
    ) as unknown as {
      cosmeticsGroups(tab: string): Groups;
      groupsForTab(tab: string): Groups;
    };
    const keys = keysOf(SHOWN);
    for (const tab of ["new", "sale"])
      expect(shownKeys(store.cosmeticsGroups(tab).flat()), tab).toEqual(keys);
    expect(shownKeys(store.groupsForTab("effects").flat())).toEqual(keys);
    expect(shownKeys(storePurchasables(all(), false, null, null))).toEqual(
      keys,
    );
    const picks = lobbyStorePicks(resolveCosmetics(all(), false, null));
    expect(shownKeys(picks)).toEqual(keys);
  });

  it("the Inventory of a player who owns them", () => {
    const inventory = Object.assign(
      document.createElement("inventory-modal") as InventoryModal,
      { cosmetics: all(), userMeResponse: OWNS_ALL },
    ) as unknown as { resolvedItems(): ResolvedCosmetic[] };
    const owned = inventory
      .resolvedItems()
      .filter(({ relationship }) => relationship === "owned");
    expect(shownKeys(owned)).toEqual(keysOf(SHOWN));
  });

  it.each(NEW.map((one) => [one.name, one] as const))(
    "a pack or a starter pack with %s: whole, or not at all",
    (_, one) => {
      const cosmetics = catalogue([...OLD, ...NEW], {
        packs: { old: pack("old", ...OLD), mixed: pack("mixed", OLD[0], one) },
        starterPacks: { start: starterPack(OLD[0], one) },
      });
      const packs = resolveCosmetics(cosmetics, false, null).filter(
        ({ type }) => type === "cosmeticPack",
      );
      expect(packs.map((p) => [p.key, p.packItems!.length])).toEqual([
        ["cosmeticPack:old", OLD.length],
        ...(isLive ? [["cosmeticPack:mixed", 2]] : []),
      ]);
      const starter = starterPackView(cosmetics, false, null);
      expect(starter?.state).toBe(isLive ? "buyable" : undefined);
    },
  );

  it("a starter pack of today", () => {
    const cosmetics = catalogue(OLD, {
      starterPacks: { start: starterPack(...OLD) },
    });
    expect(starterPackView(cosmetics, false, null)?.state).toBe("buyable");
  });

  it("the Store link's NEW badge", () => {
    for (const one of NEW)
      expect(storeNewBadgeShown(catalogue([one]), false)).toBe(isLive);
    for (const one of OLD)
      expect(storeNewBadgeShown(catalogue([one]), false)).toBe(true);
  });

  it("a sale: what it is on, and whether there is something to buy", () => {
    const notOnSale = ({ promotion: _, ...one }: Item) => one as Item;
    for (const one of NEW) {
      const cosmetics = catalogue([one]);
      const canBuy = storePurchasables(cosmetics, false, null, null);
      expect(salesPlayerCanBuy([SALE], cosmetics, canBuy)).toEqual(
        isLive ? [SALE] : [],
      );
      expect(flashSaleItemName(cosmetics, "s") !== null).toBe(isLive);
      // Only what isn't shown has no sale.
      const nearlyAll = CosmeticsSchema.parse(
        rawCatalogue([...OLD, notOnSale(one)]),
      );
      expect(saleCoversEverything(nearlyAll, "s")).toBe(!isLive);
    }
  });

  it("a clan's own items", () => {
    for (const [one, isShown] of [
      [OLD[0], true],
      [NEW[0], isLive],
    ] as const) {
      const ofClan = { ...one, affiliateCode: "abc" } as unknown as Item;
      const cosmetics = catalogue([ofClan]);
      expect(findClanAffiliateCode(cosmetics, "ABC")).toBe(
        isShown ? "abc" : null,
      );
    }
  });

  it("a reward: named from the flare alone while off, without a picture", async () => {
    for (const one of [OLD[0], NEW[0]]) {
      const flare = {
        ...{ kind: "prestige", level: null, prestige: 5 },
        flareName: `effect:${one.name}`,
        cosmetic: { type: "effect", name: one.name, url: null },
      } as TrackFlare;
      const view = await describeFlareCosmetic(flare);
      expect(view!.typeLabel !== "").toBe(SHOWN.includes(one));
    }
  });

  it("the random choice, and a saved look", () => {
    const flares = ["effect:*"];
    const names = SHOWN.map(({ name }) => name);
    for (const one of NEW) {
      const cosmetics = catalogue([one]);
      const expected = isLive ? { [slotOf(one)]: one.name } : undefined;
      expect(pickRandomOwnedCosmetics(flares, cosmetics).effects).toEqual(
        expected,
      );
      const look = {
        ...{ name: "look", pattern: null, flag: null, crown: null },
        effects: { [slotOf(one)]: one.name },
      };
      expect(
        resolveLoadoutCosmeticsRefs(look, flares, cosmetics).effects,
      ).toEqual(expected);
    }
    for (let i = 0; i < 50; i++) {
      const rng = () => i / 50;
      const { effects } = pickRandomOwnedCosmetics(flares, all(), rng);
      expect(names).toEqual(expect.arrayContaining(Object.values(effects!)));
    }
  });

  it("what a player has on: a style that waits stays chosen, but isn't sent", async () => {
    vi.mocked(getUserMe).mockResolvedValue(OWNS_ALL);
    UserSettings.setPlayerId("player-1");
    const settings = new UserSettings();
    for (const one of [...OLD, ...NEW]) {
      const slot = slotOf(one);
      settings.setSelectedEffects({ [slot]: one.name });
      const refs = await getPlayerCosmeticsRefs();
      expect(refs.effects, one.name).toEqual(
        SHOWN.includes(one) ? { [slot]: one.name } : undefined,
      );
      expect(settings.getSelectedEffectName(slot)).toBe(one.name);
    }
  });
});
