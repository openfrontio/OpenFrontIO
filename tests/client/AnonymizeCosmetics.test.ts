// @vitest-environment jsdom
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { Cosmetics, CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_LOADOUT_KEY,
  CROWN_KEY,
  EFFECTS_KEY,
  FLAG_KEY,
  LOADOUTS_KEY,
  PATTERN_KEY,
  UserSettings,
} from "../../src/client/UserSettings";
import { PrivilegeCheckerImpl } from "../../src/server/Privilege";

let mockUserMe: UserMeResponse | false = false;
let mockCatalog: Cosmetics | null = null;
const fetchMock = vi.fn<typeof fetch>();

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  getUserMe: vi.fn(async () => {
    UserSettings.setPlayerId(mockUserMe ? mockUserMe.player.publicId : null);
    return mockUserMe;
  }),
  getApiBase: () => "https://api.test",
}));

vi.mock("../../src/client/Auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Auth")>()),
  userAuth: vi.fn(async () => false),
  currentPublicId: () => (mockUserMe ? mockUserMe.player.publicId : null),
}));

vi.mock("../../src/client/Experiments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Experiments")>()),
  waitForExperiments: vi.fn(async () => {}),
  experimentsState: () => null,
  setCatalogGeneration: vi.fn(),
}));

import {
  fetchCosmetics,
  getCachedCosmetics,
  getPlayerCosmetics,
  getPlayerCosmeticsRefs,
  invalidateCosmetics,
  pickRandomOwnedCosmetics,
  resolveLoadoutCosmeticsRefs,
} from "../../src/client/Cosmetics";

function validPatternData(): string {
  return "AAAAAA";
}

function makeCatalog(): Cosmetics {
  const patternData = validPatternData();
  return CosmeticsSchema.parse({
    colorPalettes: {
      red: { name: "red", primaryColor: "#ff0000", secondaryColor: "#111111" },
      blue: {
        name: "blue",
        primaryColor: "#0000ff",
        secondaryColor: "#ffffff",
      },
      archived_pal: {
        name: "archived_pal",
        primaryColor: "#00ff00",
        secondaryColor: "#222222",
      },
    },
    patterns: {
      stripes: {
        name: "stripes",
        pattern: patternData,
        product: null,
        rarity: "common",
        colorPalettes: [
          { name: "red", isArchived: false },
          { name: "archived_pal", isArchived: true },
        ],
      },
      dots: {
        name: "dots",
        pattern: patternData,
        product: null,
        rarity: "common",
      },
    },
    flags: {
      dragon: {
        name: "dragon",
        url: "/flags/dragon.png",
        product: null,
        rarity: "rare",
      },
      eagle: {
        name: "eagle",
        url: "/flags/eagle.png",
        product: null,
        rarity: "common",
      },
    },
    skins: {
      knight: {
        name: "knight",
        url: "/skins/knight.png",
        product: null,
        rarity: "epic",
      },
    },
    crowns: {
      gold_crown: {
        name: "gold_crown",
        url: "/crowns/gold.png",
        product: null,
        rarity: "legendary",
      },
    },
    effects: {
      transportShipTrail: {
        spectrum: {
          name: "spectrum",
          effectType: "transportShipTrail",
          product: null,
          rarity: "rare",
          attributes: {
            type: "gradient",
            colors: ["#ff0000", "#0000ff"],
            colorSize: 4,
            movementSpeed: 2,
          },
        },
      },
      nukeExplosion: {
        atom_boom: {
          name: "atom_boom",
          effectType: "nukeExplosion",
          product: null,
          rarity: "epic",
          attributes: {
            type: "shockwave",
            nukeType: "atom",
            colors: ["#ffffff"],
            size: 10,
            speed: 5,
            thickness: 2,
            transitionSpeed: 1,
          },
        },
      },
    },
  });
}

function makeUserMe(flares: string[]): UserMeResponse {
  return {
    user: {},
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    player: {
      publicId: "player-1",
      username: "VerifiedUser",
      usernameBase: "VerifiedUser",
      usernameStatus: "premium",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      flares,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
    },
  } as unknown as UserMeResponse;
}

function resetSettings() {
  localStorage.clear();
  const statics = UserSettings as unknown as {
    cache: Map<string, string | null>;
    playerId: string | null;
  };
  statics.cache.clear();
  statics.playerId = null;
}

describe("Anonymize cosmetic privacy modes", () => {
  beforeEach(() => {
    resetSettings();
    invalidateCosmetics();
    mockUserMe = false;
    mockCatalog = makeCatalog();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => {
      if (!mockCatalog) {
        return new Response("not found", { status: 404 });
      }
      return new Response(JSON.stringify(mockCatalog), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    invalidateCosmetics();
    resetSettings();
  });

  it("random_cosmetics falls back to {} and triggers fetchCosmetics when uncached", async () => {
    mockUserMe = makeUserMe(["pattern:stripes:red", "flag:dragon"]);
    new UserSettings().setAnonymizeCosmeticsMode("random_cosmetics");
    expect(getCachedCosmetics()).toBeNull();

    const refs = await getPlayerCosmeticsRefs({ anonymized: true });
    expect(refs).toEqual({});
    expect(fetchMock).toHaveBeenCalled();
  });

  it("disable mode sends empty cosmetics {} even when items are equipped", async () => {
    mockUserMe = makeUserMe([
      "pattern:stripes:red",
      "flag:dragon",
      "crown:gold_crown",
      "effect:spectrum",
    ]);
    await fetchCosmetics();
    const s = new UserSettings();
    UserSettings.setPlayerId("player-1");
    s.setSelectedPatternName("pattern:stripes:red");
    s.setFlag("flag:dragon");
    s.setSelectedCrownName("gold_crown");
    s.setSelectedEffectName("transportShipTrail", "spectrum");
    s.setAnonymizeCosmeticsMode("disable");

    expect(
      await getPlayerCosmeticsRefs({ verified: true, anonymized: true }),
    ).toEqual({});
  });

  it("unchanged mode keeps equipped cosmetics while suppressing verified", async () => {
    mockUserMe = makeUserMe([
      "pattern:stripes:red",
      "flag:dragon",
      "crown:gold_crown",
      "effect:spectrum",
    ]);
    await fetchCosmetics();
    const s = new UserSettings();
    UserSettings.setPlayerId("player-1");
    s.setSelectedPatternName("pattern:stripes:red");
    s.setFlag("flag:dragon");
    s.setSelectedCrownName("gold_crown");
    s.setSelectedEffectName("transportShipTrail", "spectrum");
    s.setAnonymizeCosmeticsMode("unchanged");

    const refs = await getPlayerCosmeticsRefs({
      verified: true,
      anonymized: true,
    });
    expect(refs).toEqual({
      flag: "flag:dragon",
      patternName: "stripes",
      patternColorPaletteName: "red",
      crownName: "gold_crown",
      effects: { transportShipTrail: "spectrum" },
    });
    expect(refs.verified).toBeUndefined();
  });

  it("random_cosmetics falls back to {} when logged out or flares are empty", async () => {
    await fetchCosmetics();
    new UserSettings().setAnonymizeCosmeticsMode("random_cosmetics");

    expect(await getPlayerCosmeticsRefs({ anonymized: true })).toEqual({});

    mockUserMe = makeUserMe([]);
    expect(await getPlayerCosmeticsRefs({ anonymized: true })).toEqual({});
  });

  it("random_cosmetics picks valid owned items per slot accepted by PrivilegeCheckerImpl", async () => {
    const catalog = makeCatalog();
    const flares = [
      "pattern:stripes:red",
      "skin:knight",
      "color:crimson",
      "flag:dragon",
      "crown:gold_crown",
      "effect:spectrum",
      "effect:atom_boom",
    ];
    mockUserMe = makeUserMe(flares);
    await fetchCosmetics();
    new UserSettings().setAnonymizeCosmeticsMode("random_cosmetics");

    const refs = await getPlayerCosmeticsRefs({
      verified: true,
      anonymized: true,
    });
    expect(refs.verified).toBeUndefined();
    expect(refs.color).toBe("crimson");
    expect(refs.flag).toBe("flag:dragon");
    expect(refs.crownName).toBe("gold_crown");
    expect(refs.effects).toEqual({
      transportShipTrail: "spectrum",
      atom: "atom_boom",
    });
    // Pattern and skin are mutually exclusive
    expect(Boolean(refs.patternName) !== Boolean(refs.skinName)).toBe(true);

    const checker = new PrivilegeCheckerImpl(catalog, (b64) =>
      Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      ),
    );
    expect(checker.isAllowed(flares, refs).type).toBe("allowed");
  });

  it("pickRandomOwnedCosmetics supports wildcard flares and skips archived palettes", () => {
    const catalog = makeCatalog();
    const flares = ["pattern:*", "flag:*", "crown:*", "effect:*", "color:*"];
    const picked = pickRandomOwnedCosmetics(flares, catalog, () => 0.99);
    expect(picked.patternColorPaletteName).not.toBe("archived_pal");
    expect(["flag:dragon", "flag:eagle"]).toContain(picked.flag);
    expect(picked.crownName).toBe("gold_crown");
    expect(picked.color).toBeUndefined();
    expect(picked.effects).toEqual({
      transportShipTrail: "spectrum",
      atom: "atom_boom",
    });
  });

  it("pickRandomOwnedCosmetics ignores color:* wildcard while keeping concrete color flares", () => {
    const catalog = makeCatalog();
    expect(
      pickRandomOwnedCosmetics(["color:*"], catalog).color,
    ).toBeUndefined();
    expect(
      pickRandomOwnedCosmetics(["color:*", "color:crimson"], catalog).color,
    ).toBe("crimson");
  });

  it("random_loadouts falls back to {} (NOT unchanged) when 0 loadouts are saved", async () => {
    mockUserMe = makeUserMe(["pattern:stripes:red", "flag:dragon"]);
    await fetchCosmetics();
    const s = new UserSettings();
    UserSettings.setPlayerId("player-1");
    s.setSelectedPatternName("pattern:stripes:red");
    s.setFlag("flag:dragon");
    s.setAnonymizeCosmeticsMode("random_loadouts");

    expect(s.getLoadouts()).toHaveLength(0);
    expect(await getPlayerCosmeticsRefs({ anonymized: true })).toEqual({});
  });

  it("random_loadouts resolves a saved loadout without mutating active settings", async () => {
    const flares = [
      "pattern:stripes:red",
      "flag:dragon",
      "crown:gold_crown",
      "effect:spectrum",
    ];
    mockUserMe = makeUserMe(flares);
    await fetchCosmetics();
    const s = new UserSettings();
    UserSettings.setPlayerId("player-1");
    s.setSelectedPatternName("pattern:stripes:red");
    s.setFlag("flag:dragon");
    s.setSelectedCrownName("gold_crown");
    s.setSelectedEffectName("transportShipTrail", "spectrum");
    s.saveLoadout("01");
    // Now unequip everything actively; random_loadouts should still pick from saved loadout "01"
    s.unequipAll();
    s.setAnonymizeCosmeticsMode("random_loadouts");

    const refs = await getPlayerCosmeticsRefs({
      verified: true,
      anonymized: true,
    });
    expect(refs).toEqual({
      patternName: "stripes",
      patternColorPaletteName: "red",
      flag: "flag:dragon",
      crownName: "gold_crown",
      effects: { transportShipTrail: "spectrum" },
    });
    expect(localStorage.getItem(`${PATTERN_KEY}:player-1`)).toBeNull();
    expect(localStorage.getItem(`${FLAG_KEY}:player-1`)).toBeNull();
    expect(localStorage.getItem(`${CROWN_KEY}:player-1`)).toBeNull();
    expect(localStorage.getItem(`${EFFECTS_KEY}:player-1`)).toBeNull();
    expect(localStorage.getItem(`${LOADOUTS_KEY}:player-1`)).not.toBeNull();
    expect(localStorage.getItem(`${ACTIVE_LOADOUT_KEY}:player-1`)).toBeNull();
  });

  it("resolveLoadoutCosmeticsRefs drops unowned items and retains country flags", () => {
    const catalog = makeCatalog();
    const refs = resolveLoadoutCosmeticsRefs(
      {
        name: "01",
        pattern: "pattern:stripes:red",
        flag: "country:us",
        crown: "gold_crown",
        effects: { transportShipTrail: "spectrum" },
      },
      ["pattern:stripes:red"],
      catalog,
    );
    expect(refs).toEqual({
      patternName: "stripes",
      patternColorPaletteName: "red",
      flag: "country:us",
    });
  });

  it("getPlayerCosmetics preserves color-only selections and leaves empty refs empty", async () => {
    await fetchCosmetics();
    const s = new UserSettings();
    s.setAnonymizeCosmeticsMode("random_cosmetics");

    mockUserMe = makeUserMe(["color:crimson"]);
    expect(await getPlayerCosmetics({ anonymized: true })).toEqual({
      color: { color: "crimson" },
    });

    mockUserMe = makeUserMe([]);
    expect(await getPlayerCosmetics({ anonymized: true })).toEqual({});
  });
});
