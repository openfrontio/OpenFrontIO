import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));
// The card and badge components take translateText from Translate.ts.
vi.mock("../../src/client/Translate", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { CardBackground } from "../../src/client/components/card/CardBackground";
import { PlayerCard } from "../../src/client/components/card/PlayerCard";
import {
  buildPlayerCardView,
  defaultPlayerCardView,
  formatTracker,
  formatTrackerValue,
  type PlayerCardView,
} from "../../src/client/components/card/PlayerCardModel";

if (!customElements.get("player-card")) {
  customElements.define("player-card", PlayerCard);
}
if (!customElements.get("card-background")) {
  customElements.define("card-background", CardBackground);
}

const item = { product: null, rarity: "legendary" };
const COSMETICS = {
  patterns: {},
  flags: {},
  cardBackgrounds: {
    bg_frontline: {
      ...item,
      name: "bg_frontline",
      url: "/cosmetics/bg_frontline.webp",
    },
    bg_bespoke: {
      ...item,
      rarity: "oneofone",
      name: "bg_bespoke",
      url: "/cosmetics/bg_bespoke.webp",
    },
  },
  cardTitles: {
    warmonger: { ...item, name: "warmonger", text: "Warmonger" },
    bloodied: {
      ...item,
      name: "bloodied",
      text: "Bloodied",
      accent: "#ef4444",
    },
  },
  taunts: {
    salute: { ...item, name: "salute", tauntKind: "icon", preset: "salute" },
  },
} as unknown as Cosmetics;

const VOLT = buildPlayerCardView(
  {
    username: "Volt",
    clanTag: "UN",
    badge: { level: 47, prestige: 2, legend: false },
    card: {
      background: "bg_frontline",
      title: "warmonger",
      // Saved, but held back: never shown.
      taunt: "salute",
      trackers: [
        { stat: "wins", value: 1204 },
        { stat: "nukes_launched", value: 38912 },
        { stat: "best_elo", value: 1840 },
      ],
    },
  },
  COSMETICS,
);

describe("buildPlayerCardView", () => {
  it("resolves the equipped items through the catalogue", () => {
    expect(VOLT.background).toEqual({
      name: "bg_frontline",
      url: "/cosmetics/bg_frontline.webp",
      rarity: "legendary",
      animation: undefined,
    });
    expect(VOLT.trackers).toHaveLength(3);
  });

  it("unknown names resolve to null, keeping the rest", () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: {
          background: "bg_gone",
          trackers: [{ stat: "wins", value: 3 }],
        },
      },
      COSMETICS,
    );
    expect(view.background).toBeNull();
    expect(view.trackers).toEqual([{ stat: "wins", value: 3 }]);
  });

  it("no catalogue yet: items are null, trackers kept", () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: {
          background: "bg_frontline",
          trackers: [{ stat: "wins", value: 3 }],
        },
      },
      null,
    );
    expect(view.background).toBeNull();
    expect(view.trackers).toEqual([{ stat: "wins", value: 3 }]);
  });

  it("default card has no background or trackers", () => {
    const view = defaultPlayerCardView("Volt", "UN");
    expect(view).toMatchObject({
      username: "Volt",
      clanTag: "UN",
      background: null,
      trackers: [],
    });
  });

  it("default card has no title", () => {
    expect(defaultPlayerCardView("Volt", null).title).toBeNull();
  });

  it("resolves the equipped title through the catalogue", () => {
    expect(VOLT.title).toEqual({
      name: "warmonger",
      text: "Warmonger",
      accent: undefined,
    });
  });

  it("unknown title or no cardTitles in the catalogue resolves to null", () => {
    const card = { title: "gone", trackers: [] };
    const input = { username: "Volt", clanTag: null, badge: null, card };
    expect(buildPlayerCardView(input, COSMETICS).title).toBeNull();
    const noTitles = { ...COSMETICS, cardTitles: undefined } as Cosmetics;
    expect(
      buildPlayerCardView(
        { ...input, card: { title: "warmonger", trackers: [] } },
        noTitles,
      ).title,
    ).toBeNull();
  });
});

describe("formatTracker", () => {
  it("full numbers have separators", () => {
    expect(formatTracker(38912, false)).toBe((38912).toLocaleString());
  });
  it("compact numbers shorten", () => {
    expect(formatTracker(1234567, true)).toBe("1.2M");
    expect(formatTracker(38912, true)).toBe("38.9k");
    expect(formatTracker(840, true)).toBe("840");
    expect(formatTracker(999_999_999, true)).toBe("999.9M");
    expect(formatTracker(8_849_496_377, true)).toBe("8.8B");
  });
  it("gold is short even where other stats show in full", () => {
    expect(formatTrackerValue("gold_earned", 8_849_496_377, false)).toBe(
      "8.8B",
    );
    expect(formatTrackerValue("cities_built", 7429, false)).toBe(
      (7429).toLocaleString(),
    );
  });
});

describe("<player-card>", () => {
  let card: PlayerCard;
  afterEach(() => card?.remove());

  async function render(view: PlayerCardView, props: Partial<PlayerCard> = {}) {
    card = document.createElement("player-card") as PlayerCard;
    card.view = view;
    Object.assign(card, props);
    document.body.appendChild(card);
    await card.updateComplete;
    const bg = card.querySelector("card-background") as CardBackground | null;
    await bg?.updateComplete;
    return card;
  }
  const text = (sel: string) => card.querySelector(sel)?.textContent ?? "";

  it("shows the staff tag in place of the clan tag", async () => {
    const staffView = buildPlayerCardView(
      {
        username: "bob",
        clanTag: "ABC",
        staff: "mod",
        badge: null,
        card: { background: "bg_frontline", trackers: [] },
      },
      COSMETICS,
    );
    expect(staffView.clanTag).toBe("ABC");
    for (const size of ["panel", "account"] as const) {
      await render(staffView, { size } as Partial<PlayerCard>);
      // The mocked translateText gives keys back.
      expect(text("[data-staff-tag]")).toBe("[staff_tag.mod]");
      expect(card.querySelector("[data-profile-clan]")).toBeNull();
      expect(card.textContent).not.toContain("[ABC]");
      card.remove();
    }
    await render(VOLT);
    expect(card.querySelector("[data-staff-tag]")).toBeNull();
    expect(text("[data-profile-clan]")).toBe("[UN]");
  });

  it.each([
    ["cases_reviewed", "Cases"],
    ["players_banned", "Players banned"],
    ["betrayals", "Betrayals"],
    ["cities_built", "Cities"],
    ["gold_earned", "Gold"],
    ["trade_ships_captured", "Trade ships"],
    ["warships_sunk", "Warships"],
    ["nukes_shot_down", "Intercepts"],
    ["maps_won", "Maps won"],
  ] as const)("shows the %s tracker with its count", async (stat, label) => {
    const en = (await import("../../resources/lang/en.json")).default as any;
    expect(en.player_card[`tracker_${stat}`]).toBe(label);
    await render(
      buildPlayerCardView(
        {
          username: "bob",
          clanTag: null,
          badge: null,
          card: {
            background: "bg_frontline",
            trackers: [{ stat, value: 42 }],
          },
        },
        COSMETICS,
      ),
    );
    expect(card.textContent).toContain(`player_card.tracker_${stat}`);
    expect(card.textContent).toContain("42");
  });

  it("a saved taunt is never shown (held back)", async () => {
    await render(VOLT);
    expect(card.querySelector("[data-card-taunt-icon]")).toBeNull();
  });

  const titled = (title: string) =>
    buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: { title, trackers: [] },
      },
      COSMETICS,
    );

  it("renders the equipped title in its accent", async () => {
    await render(titled("bloodied"));
    const line = card.querySelector<HTMLElement>("[data-card-title]");
    expect(line?.textContent?.trim()).toBe("Bloodied");
    expect(line?.getAttribute("style")).toContain("#ef4444");
  });

  it("title without accent is gold", async () => {
    await render(titled("warmonger"));
    const line = card.querySelector<HTMLElement>("[data-card-title]");
    expect(line?.textContent?.trim()).toBe("Warmonger");
    expect(line?.getAttribute("style")).toContain("#fbbf24");
  });

  it("the title shows on every size, on one truncated line", async () => {
    for (const size of ["end", "account", "panel", "thumb"] as const) {
      await render(titled("warmonger"), { size });
      const line = card.querySelector<HTMLElement>("[data-card-title]");
      expect(line?.textContent?.trim(), size).toBe("Warmonger");
      expect(line?.className, size).toContain("truncate");
      card.remove();
    }
  });

  it("unknown title renders no title line", async () => {
    await render(titled("gone"));
    expect(card.querySelector("[data-card-title]")).toBeNull();
    expect(card.textContent).toContain("Volt");
  });

  it("no cardTitles in the catalogue renders the card", async () => {
    const noTitles = { ...COSMETICS, cardTitles: undefined } as Cosmetics;
    await render(
      buildPlayerCardView(
        {
          username: "Volt",
          clanTag: null,
          badge: null,
          card: { title: "warmonger", trackers: [] },
        },
        noTitles,
      ),
    );
    expect(card.querySelector("[data-card-title]")).toBeNull();
    expect(card.textContent).toContain("Volt");
  });

  it("never shows a flag, in any layout, even if one is passed in", async () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: "UN",
        flag: "/flags/gb.svg",
        badge: null,
        card: null,
      } as never,
      COSMETICS,
    );
    expect(view).not.toHaveProperty("flag");
    for (const size of ["end", "account", "panel", "thumb"] as const) {
      card?.remove();
      await render({ ...view, flag: "/flags/gb.svg" } as never, { size });
      expect(card.querySelector("[data-card-flag]")).toBeNull();
      expect(card.querySelector("img[src*='/flags/']")).toBeNull();
    }
  });

  it("win rate shows as a whole percent in every layout", async () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: {
          trackers: [
            { stat: "wins", value: 310 },
            { stat: "games_played", value: 540 },
            { stat: "win_rate", value: 57 },
          ],
        },
      },
      COSMETICS,
    );
    for (const props of [
      { size: "end" as const },
      { size: "end" as const, narrow: true },
      { size: "panel" as const },
    ]) {
      card?.remove();
      await render(view, props);
      const rate = card.querySelector("[data-card-tracker='win_rate']")!;
      expect(rate.textContent).toContain("57%");
      expect(rate.textContent).toContain("player_card.tracker_win_rate");
    }
  });

  it("a tracker with no value (win rate under 10 games) shows no line, never 0%", async () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: { trackers: [{ stat: "wins", value: 0 }, { stat: "win_rate" }] },
      },
      COSMETICS,
    );
    expect(view.trackers).toEqual([{ stat: "wins", value: 0 }]);
    await render(view);
    expect(card.querySelector("[data-card-tracker='win_rate']")).toBeNull();
    expect(card.textContent).not.toContain("%");
  });

  it("renders badge, clan tag, name, level line and three trackers", async () => {
    await render(VOLT);
    expect(card.querySelector("level-badge")).not.toBeNull();
    expect(text("[data-profile-clan]")).toContain("[UN]");
    expect(text("[data-profile-name]")).toContain("Volt");
    expect(text("[data-profile-level-line]")).toContain(
      'progression.level:{"level":47}',
    );
    const trackers = [...card.querySelectorAll("[data-card-tracker]")];
    expect(trackers.map((t) => t.getAttribute("data-card-tracker"))).toEqual([
      "wins",
      "nukes_launched",
      "best_elo",
    ]);
    expect(trackers[1].textContent).toContain((38912).toLocaleString());
    expect(trackers[1].textContent).toContain(
      "player_card.tracker_nukes_launched",
    );
  });

  it("border takes background rarity", async () => {
    await render(VOLT);
    expect(
      card
        .querySelector("[data-player-card]")!
        .getAttribute("data-card-rarity"),
    ).toBe("legendary");
  });

  it("oneofone rarity gets its own border", async () => {
    const view = buildPlayerCardView(
      {
        username: "Volt",
        clanTag: null,
        badge: null,
        card: { background: "bg_bespoke", trackers: [] },
      },
      COSMETICS,
    );
    await render(view);
    expect(
      card
        .querySelector("[data-player-card]")!
        .getAttribute("data-card-rarity"),
    ).toBe("oneofone");
  });

  it("unknown background name renders default", async () => {
    await render(defaultPlayerCardView("Volt", null));
    expect(card.querySelector("card-background img")).toBeNull();
    expect(card.querySelector("[data-card-bg-default]")).not.toBeNull();
  });

  it("base error shows default fill", async () => {
    await render(VOLT);
    const img = card.querySelector("card-background img")!;
    img.dispatchEvent(new Event("error"));
    const bg = card.querySelector("card-background") as CardBackground;
    await bg.updateComplete;
    expect(card.querySelector("card-background img")).toBeNull();
    expect(card.querySelector("[data-card-bg-default]")).not.toBeNull();
  });

  it("phone layout uses compact numbers", async () => {
    await render(VOLT, { narrow: true });
    const nukes = card.querySelector("[data-card-tracker='nukes_launched']")!;
    expect(nukes.textContent).toContain("38.9k");
    expect(card.querySelector("[data-card-trackers-inline]")).not.toBeNull();
  });

  it("the host is a block, so its width can be measured for the phone layout", async () => {
    await render(VOLT);
    expect(getComputedStyle(card).display).toBe("block");
  });

  it("no badge: no level badge or level line", async () => {
    await render(defaultPlayerCardView("Volt", null));
    expect(card.querySelector("level-badge")).toBeNull();
    expect(card.querySelector("[data-profile-level-line]")).toBeNull();
  });

  it("renders faded outline layers on tracker values without darkening the right card background", async () => {
    await render(VOLT);
    const bg = card.querySelector("card-background") as CardBackground;
    await bg.updateComplete;
    expect(card.querySelector("[data-card-right-scrim]")).toBeNull();

    const trackers = card.querySelector("[data-card-trackers]");
    expect(trackers).not.toBeNull();
    const outlines = trackers!.querySelectorAll('[aria-hidden="true"]');
    expect(outlines.length).toBeGreaterThan(0);
    for (const outline of outlines) {
      expect(outline.getAttribute("style")).toContain("-webkit-text-stroke");
    }
  });
});
