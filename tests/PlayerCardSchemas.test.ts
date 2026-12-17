import { UserMeResponseSchema } from "@openfront/shared/ApiSchemas";
import {
  FREE_TRACKER_STATS,
  isFreeTrackerStat,
} from "@openfront/shared/CardTrackers";
import {
  CosmeticPackItemSchema,
  CosmeticsSchema,
  defaultCardBackground,
  effectiveCardBackground,
  ownedCardBackgrounds,
  ownsPlayerCard,
} from "@openfront/shared/CosmeticSchemas";
import {
  PlayerCard,
  PlayerCardRefsSchema,
  PlayerCardSchema,
  TrackerStatSchema,
} from "@openfront/shared/PlayerCardSchemas";
import { WirePlayer, WirePlayerSchema } from "@openfront/shared/WireSchemas";
import { zb } from "@openfront/zbin";
import { describe, expect, it } from "vitest";

const CARD: PlayerCard = {
  background: "bg_pacific",
  title: "warmonger",
  taunt: "salute",
  trackers: [
    { stat: "wins", value: 1204 },
    { stat: "nukes_launched", value: 38912 },
    { stat: "best_elo", value: 1840 },
  ],
  publicId: "pub123",
};

const minimalCatalogue = { patterns: {}, flags: {} };

const base = { product: null, rarity: "epic" };

describe("PlayerCard wire schema", () => {
  it("WirePlayer with card round-trips through zbin", () => {
    const Wire = zb.object(WirePlayerSchema.shape);
    const player: WirePlayer = {
      clientID: "aB3dEf7h",
      username: "Volt",
      clanTag: "UN",
      card: CARD,
    };
    const decoded = Wire.parseBytes(Wire.serialize(player));
    expect(decoded.card).toEqual(CARD);
  });

  it("WirePlayer without a card decodes with no card", () => {
    const Wire = zb.object(WirePlayerSchema.shape);
    const player: WirePlayer = {
      clientID: "aB3dEf7h",
      username: "Volt",
      clanTag: null,
    };
    expect(Wire.parseBytes(Wire.serialize(player)).card).toBeUndefined();
  });

  it("card with 4 trackers fails", () => {
    const result = PlayerCardSchema.safeParse({
      ...CARD,
      trackers: [...CARD.trackers, { stat: "conquests", value: 1 }],
    });
    expect(result.success).toBe(false);
  });

  it("tracker stats are the launch set plus win rate; three are free", () => {
    expect(TrackerStatSchema.options).toEqual([
      "wins",
      "games_played",
      "win_rate",
      "nukes_launched",
      "conquests",
      "best_elo",
      "ffa_peak_rating",
      "peak_elo_1v1",
    ]);
    expect(FREE_TRACKER_STATS).toEqual(["wins", "games_played", "win_rate"]);
    expect(isFreeTrackerStat("win_rate")).toBe(true);
    expect(isFreeTrackerStat("best_elo")).toBe(false);
    expect(isFreeTrackerStat("peak_elo_1v1")).toBe(false);
  });

  it("a tracker with no value (win rate under 10 games) round-trips with none", () => {
    const Wire = zb.object(WirePlayerSchema.shape);
    const card: PlayerCard = {
      trackers: [{ stat: "win_rate" }, { stat: "wins", value: 3 }],
    };
    const decoded = Wire.parseBytes(
      Wire.serialize({
        clientID: "aB3dEf7h",
        username: "Volt",
        clanTag: null,
        card,
      }),
    );
    expect(decoded.card).toEqual(card);
  });

  it("refs (the @me card) carry no publicId", () => {
    const parsed = PlayerCardRefsSchema.parse(CARD);
    expect("publicId" in parsed).toBe(false);
  });
});

describe("card cosmetics in the catalogue", () => {
  it("parses all five card keys", () => {
    const parsed = CosmeticsSchema.parse({
      ...minimalCatalogue,
      playerCards: {
        standard: {
          ...base,
          name: "standard",
          description: "The player card",
          priceHard: 500,
          priceSoft: 50000,
        },
      },
      cardTrackers: {
        nukes_launched: {
          ...base,
          name: "nukes_launched",
          stat: "nukes_launched",
        },
      },
      cardBackgrounds: {
        bg_pacific: {
          ...base,
          name: "bg_pacific",
          url: "/cosmetics/bg_pacific.webp",
          unlockSource: {
            kind: "seasonFree",
            label: "Season 1 · free tier 20",
          },
        },
      },
      cardTitles: {
        warmonger: { ...base, name: "warmonger", text: "Warmonger" },
      },
      taunts: {
        salute: {
          ...base,
          name: "salute",
          tauntKind: "icon",
          preset: "salute",
        },
      },
    });
    expect(parsed.playerCards?.standard.priceSoft).toBe(50000);
    expect(parsed.cardTrackers?.nukes_launched.stat).toBe("nukes_launched");
    expect(parsed.cardBackgrounds?.bg_pacific.unlockSource?.kind).toBe(
      "seasonFree",
    );
    expect(parsed.cardTitles?.warmonger.text).toBe("Warmonger");
    expect(parsed.taunts?.salute.tauntKind).toBe("icon");
  });

  it("one bad cardBackground entry drops alone", () => {
    const parsed = CosmeticsSchema.parse({
      ...minimalCatalogue,
      cardBackgrounds: {
        bg_pacific: { ...base, name: "bg_pacific", url: "/a.webp" },
        bg_bad: { ...base, name: "bg_bad" },
      },
    });
    expect(Object.keys(parsed.cardBackgrounds ?? {})).toEqual(["bg_pacific"]);
  });

  it("older catalogue without card keys parses", () => {
    const parsed = CosmeticsSchema.parse(minimalCatalogue);
    expect(parsed.cardBackgrounds).toBeUndefined();
  });

  it("oneofone rarity parses", () => {
    const parsed = CosmeticsSchema.parse({
      ...minimalCatalogue,
      cardTitles: {
        bespoke: {
          product: null,
          rarity: "oneofone",
          name: "bespoke",
          text: "X",
        },
      },
    });
    expect(parsed.cardTitles?.bespoke.rarity).toBe("oneofone");
  });

  it("packs can hold card items", () => {
    for (const type of [
      "playerCard",
      "cardTracker",
      "cardBackground",
      "cardTitle",
      "taunt",
    ]) {
      expect(
        CosmeticPackItemSchema.safeParse({ type, name: "standard" }).success,
      ).toBe(true);
    }
  });

  it("ownsPlayerCard: a background is the card, and the card flare still counts", () => {
    expect(ownsPlayerCard(["playerCard:standard"])).toBe(true);
    expect(ownsPlayerCard(["cardBackground:bg_pacific"])).toBe(true);
    expect(ownsPlayerCard(["cardTitle:warmonger", "cardTracker:wins"])).toBe(
      false,
    );
    expect(ownsPlayerCard([])).toBe(false);
  });

  it("ownedCardBackgrounds: the background names in the flares", () => {
    expect(
      ownedCardBackgrounds([
        "flag:x",
        "cardBackground:bg_pacific",
        "cardTitle:veteran",
        "cardBackground:bg_alps",
      ]),
    ).toEqual(["bg_pacific", "bg_alps"]);
  });

  it("defaultCardBackground: the first owned name, sorted, that the check accepts (as infra picks it)", () => {
    const owned = ["bg_pacific", "bg_gone", "bg_alps"];
    expect(defaultCardBackground(owned, () => true)).toBe("bg_alps");
    expect(defaultCardBackground(owned, (n) => n !== "bg_alps")).toBe(
      "bg_gone",
    );
    expect(defaultCardBackground(owned, (n) => n === "bg_pacific")).toBe(
      "bg_pacific",
    );
    expect(defaultCardBackground([], () => true)).toBeUndefined();
    // Never reorders the caller's list.
    expect(owned).toEqual(["bg_pacific", "bg_gone", "bg_alps"]);
  });

  it("effectiveCardBackground: the saved one while owned and known, else undefined", () => {
    const flares = [
      "cardBackground:aaa_old",
      "cardBackground:forest",
      "cardBackground:zebra",
    ];
    const known = (n: string) => n !== "aaa_old";
    expect(effectiveCardBackground("zebra", flares, known)).toBe("zebra");
    // Unset or cleared background stays unequipped (even when backgrounds are owned).
    expect(effectiveCardBackground(undefined, flares, known)).toBeUndefined();
    expect(effectiveCardBackground(null, flares, known)).toBeUndefined();
    // Saved, but delisted or no longer owned.
    expect(effectiveCardBackground("aaa_old", flares, known)).toBeUndefined();
    expect(
      effectiveCardBackground("sunset", flares, () => true),
    ).toBeUndefined();
    expect(effectiveCardBackground(undefined, [], known)).toBeUndefined();
  });
});

describe("@me card fields", () => {
  const userMe = (player: Record<string, unknown>) => ({
    user: {},
    player: {
      publicId: "p1",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [] },
      friends: [],
      subscription: null,
      ...player,
    },
  });

  it("parses card and tauntsMuted", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({
        card: { title: "warmonger", trackers: [{ stat: "wins", value: 3 }] },
        tauntsMuted: true,
      }),
    );
    expect(parsed.player.card?.title).toBe("warmonger");
    expect(parsed.player.tauntsMuted).toBe(true);
  });

  // Fail closed: a malformed mute flag reads as muted, never as unmuted.
  it("a malformed tauntsMuted reads as muted", () => {
    const parsed = UserMeResponseSchema.parse(userMe({ tauntsMuted: "no" }));
    expect(parsed.player.tauntsMuted).toBe(true);
  });

  // The exact shape infra's GET /users/@me sends (lib/card/PlayerCardLoadout
  // cardForMe): empty slots are null, not absent.
  it("parses the API's card with null slots", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({
        card: {
          background: "bg_pacific",
          title: null,
          taunt: null,
          trackers: [{ stat: "wins", value: 312 }],
        },
      }),
    );
    expect(parsed.player.card).toEqual({
      background: "bg_pacific",
      trackers: [{ stat: "wins", value: 312 }],
    });
  });

  it("an owner's empty loadout parses", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({
        card: { background: null, title: null, taunt: null, trackers: [] },
      }),
    );
    expect(parsed.player.card).toEqual({ trackers: [] });
  });

  it("a tracker stat this client doesn't know is dropped alone", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({
        card: {
          background: null,
          title: "warmonger",
          taunt: null,
          trackers: [
            { stat: "future_stat", value: 9 },
            { stat: "wins", value: 3 },
          ],
        },
      }),
    );
    expect(parsed.player.card).toEqual({
      title: "warmonger",
      trackers: [{ stat: "wins", value: 3 }],
    });
  });

  it("win rate with a null or missing value keeps the tracker, with no value", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({
        card: {
          background: null,
          title: null,
          taunt: null,
          trackers: [
            { stat: "win_rate", value: null },
            { stat: "games_played" },
            { stat: "wins", value: 3 },
          ],
        },
      }),
    );
    expect(parsed.player.card).toEqual({
      trackers: [
        { stat: "win_rate" },
        { stat: "games_played" },
        { stat: "wins", value: 3 },
      ],
    });
  });

  it("no card (null) stays null", () => {
    const parsed = UserMeResponseSchema.parse(userMe({ card: null }));
    expect(parsed.player.card).toBeNull();
  });

  it("a malformed card reads as absent, not a failed parse", () => {
    const parsed = UserMeResponseSchema.parse(
      userMe({ card: { trackers: "nope" } }),
    );
    expect(parsed.player.card).toBeUndefined();
  });
});
