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

const fetchPublicPlayerProfileMock = vi.hoisted(() => vi.fn());
const progress = vi.hoisted(() => ({ value: false as unknown }));

vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: vi.fn((key: string) => key),
  copyToClipboard: vi.fn(async () => undefined),
}));

vi.mock("../../src/client/Api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Api")>()),
  fetchPublicPlayerProfile: fetchPublicPlayerProfileMock,
}));

vi.mock("../../src/client/ProgressionApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/ProgressionApi")>()),
  fetchPublicPlayerProgress: vi.fn(async () => progress.value),
}));

vi.mock("../../src/client/ProgressionAccount", () => ({
  resolveXpAccount: vi.fn(async () => ({ kind: "unknown" })),
}));

const CATALOGUE = vi.hoisted(() => ({
  patterns: {},
  flags: {},
  cardBackgrounds: {
    bg_storm: {
      name: "bg_storm",
      rarity: "epic",
      product: null,
      url: "/bg/storm.webp",
    },
  },
  cardTitles: {
    veteran: {
      name: "veteran",
      rarity: "rare",
      product: null,
      text: "Veteran",
    },
  },
}));
vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  fetchCosmetics: vi.fn(async () => CATALOGUE),
}));

vi.mock(
  "../../src/client/components/baseComponents/stats/PlayerStatsTree",
  () => {
    class FakePlayerStatsTreeView extends HTMLElement {}
    if (!customElements.get("player-stats-tree-view")) {
      customElements.define("player-stats-tree-view", FakePlayerStatsTreeView);
    }
    return { PlayerStatsTreeView: FakePlayerStatsTreeView };
  },
);

import { PlayerProfileSchema } from "@openfront/shared/ApiSchemas";
import type { PlayerCardView } from "../../src/client/components/card/PlayerCardModel";
import { modalRouter } from "../../src/client/ModalRouter";
import { initNavigation } from "../../src/client/Navigation";
import { PlayerProfileModal } from "../../src/client/PlayerProfileModal";

type Updatable = HTMLElement & { updateComplete: Promise<unknown> };

const LEVEL = {
  prestige: 2,
  level: 47,
  lifetimeXp: 99999,
  legend: false,
  xpInLevel: 10,
  xpForNext: 100,
};

const RATING = {
  rating: 1612.6,
  uncertainty: 84.7,
  tier: "Gold I",
  games: 40,
  wins: 5,
  peak: 1700,
};

const CARD = {
  background: "bg_storm",
  title: "veteran",
  trackers: [
    { stat: "wins", value: 312 },
    { stat: "games_played", value: 540 },
    { stat: "win_rate", value: 58 },
  ],
};

function profile(extra: Record<string, unknown> = {}) {
  return {
    createdAt: "2026-01-01T00:00:00.000Z",
    username: "Wonder",
    stats: { Public: {} },
    ffaRating: RATING,
    ...extra,
  };
}

describe("profile header: the player's saved card", () => {
  let modal: PlayerProfileModal;
  let playPage: HTMLElement;

  beforeAll(() => {
    playPage = document.createElement("div");
    playPage.id = "page-play";
    document.body.appendChild(playPage);
    initNavigation();
    modalRouter.register("profile", {
      tag: "player-profile-modal",
      pageId: "page-profile",
    });
    if (!customElements.get("player-profile-modal")) {
      customElements.define("player-profile-modal", PlayerProfileModal);
    }
  });
  afterAll(() => playPage.remove());

  beforeEach(async () => {
    fetchPublicPlayerProfileMock.mockReset();
    progress.value = LEVEL;
    history.replaceState(null, "", "/");
    modal = document.createElement(
      "player-profile-modal",
    ) as PlayerProfileModal;
    modal.id = "page-profile";
    modal.setAttribute("inline", "");
    modal.className = "hidden page-content";
    document.body.appendChild(modal);
    await modal.updateComplete;
  });

  afterEach(() => {
    window.showPage?.("page-play");
    modal.remove();
    history.replaceState(null, "", "/");
  });

  async function open(body: unknown, ready: string): Promise<void> {
    fetchPublicPlayerProfileMock.mockResolvedValue(body);
    history.replaceState(null, "", "/#modal=profile&publicID=wonder");
    expect(modalRouter.routeFromHash()).toBe(true);
    await vi.waitFor(async () => {
      await modal.updateComplete;
      for (const el of modal.querySelectorAll<Updatable>(
        "profile-card, player-card, ffa-rating-summary",
      )) {
        await el.updateComplete;
      }
      expect(modal.querySelector(ready)).not.toBeNull();
    });
  }

  const cardView = () =>
    (modal.querySelector("player-card") as unknown as { view: PlayerCardView })
      .view;

  it("a card owner's header is their card, with the level, XP and FFA rating kept", async () => {
    await open(profile({ card: CARD }), "player-card");
    await vi.waitFor(() => expect(cardView().background).not.toBeNull());
    const view = cardView();
    expect(view.username).toBe("Wonder");
    expect(view.background?.name).toBe("bg_storm");
    expect(view.title?.text).toBe("Veteran");
    expect(view.trackers).toEqual([
      { stat: "wins", value: 312 },
      { stat: "games_played", value: 540 },
      { stat: "win_rate", value: 58 },
    ]);
    expect(view.badge).toEqual({ level: 47, prestige: 2, legend: false });
    const header = modal.querySelector('[data-profile-card="full"]')!;
    expect(header.querySelector("player-card")).not.toBeNull();
    // The card has the badge and name: the old badge and name aren't drawn too.
    expect(header.querySelectorAll("level-badge")).toHaveLength(1);
    expect(header.querySelector("[data-xp-bar-fill]")).not.toBeNull();
    expect(
      header.querySelector("ffa-rating-summary [data-ffa-rating-value]")!
        .textContent,
    ).toContain("1613 ± 85");
  });

  it("a card owner with level data still sees their past seasons, once", async () => {
    await open(
      profile({
        card: CARD,
        seasonResults: [{ season: 1, ladder: "1v1", rank: 57, rating: 2140 }],
      }),
      '[data-profile-card="full"]',
    );
    await vi.waitFor(() =>
      expect(modal.querySelectorAll("[data-season-results]")).toHaveLength(1),
    );
    expect(
      modal.querySelector('[data-profile-card="full"] [data-season-results]'),
    ).not.toBeNull();
  });

  it("a player without a card keeps today's header", async () => {
    await open(profile({ card: null }), '[data-profile-card="full"]');
    expect(modal.querySelector("player-card")).toBeNull();
    expect(
      modal.querySelector('[data-profile-card="full"] [data-profile-name]')!
        .textContent,
    ).toContain("Wonder");
  });

  it("an older API with no card field keeps today's header", async () => {
    await open(profile(), '[data-profile-card="full"]');
    expect(modal.querySelector("player-card")).toBeNull();
    expect(modal.querySelector("level-badge")).not.toBeNull();
  });

  it("a player with no background equipped has no card, whatever else is saved", async () => {
    await open(
      profile({ card: { ...CARD, background: null } }),
      '[data-profile-card="full"]',
    );
    expect(modal.querySelector("player-card")).toBeNull();
    expect(modal.querySelector("level-badge")).not.toBeNull();
  });

  it("a saved background the catalogue no longer has is no card", async () => {
    await open(
      profile({ card: { ...CARD, background: "bg_gone" } }),
      '[data-profile-card="full"]',
    );
    await vi.waitFor(() =>
      expect(modal.querySelector("player-card")).toBeNull(),
    );
  });

  it("win rate with no value (under 10 games) shows no line", async () => {
    await open(
      profile({
        card: {
          ...CARD,
          trackers: [{ stat: "wins", value: 3 }, { stat: "win_rate" }],
        },
      }),
      "player-card",
    );
    expect(cardView().trackers).toEqual([{ stat: "wins", value: 3 }]);
    const card = modal.querySelector<Updatable>("player-card")!;
    await card.updateComplete;
    expect(card.querySelector("[data-card-tracker='win_rate']")).toBeNull();
  });

  it("a card owner with no level still gets the card, and the FFA rating", async () => {
    progress.value = false;
    await open(profile({ card: CARD }), "player-card");
    expect(cardView().badge).toBeNull();
    expect(modal.querySelector("ffa-rating-summary")).not.toBeNull();
  });
});

describe("PlayerProfileSchema card", () => {
  const base = {
    createdAt: "2026-01-01T00:00:00.000Z",
    stats: {},
  };

  it("parses the card as /users/@me sends it", () => {
    const parsed = PlayerProfileSchema.parse({
      ...base,
      card: {
        background: "bg_storm",
        title: null,
        taunt: null,
        trackers: [
          { stat: "win_rate", value: null },
          { stat: "future_stat", value: 9 },
          { stat: "wins", value: 3 },
        ],
      },
    });
    // A null value keeps the tracker with none; an unknown stat drops alone.
    expect(parsed.card).toEqual({
      background: "bg_storm",
      trackers: [{ stat: "win_rate" }, { stat: "wins", value: 3 }],
    });
  });

  it("no card, no field, or a malformed card never fails the profile", () => {
    expect(PlayerProfileSchema.parse({ ...base, card: null }).card).toBeNull();
    expect(PlayerProfileSchema.parse(base).card).toBeUndefined();
    const bad = PlayerProfileSchema.safeParse({ ...base, card: { x: 1 } });
    expect(bad.success).toBe(true);
    expect(bad.data?.card).toBeUndefined();
  });
});
