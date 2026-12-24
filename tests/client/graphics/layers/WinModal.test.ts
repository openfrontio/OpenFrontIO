import {
  GameMode,
  GameType,
  PlayerType,
  RankedType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { GAME_ID_REGEX, type Winner } from "@openfront/engine-api/Schemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FfaRatingPanel } from "../../../../src/client/components/ffaRating/FfaRatingPanel";
import type { PurchaseButton } from "../../../../src/client/components/PurchaseButton";
import {
  fetchCosmetics,
  purchaseCosmetic,
  getCachedCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../../../src/client/Cosmetics";
import { COSMETICS_CHANGED } from "../../../../src/client/Experiments";
import "../../../../src/client/hud/layers/WinModal";
import type { WinModal } from "../../../../src/client/hud/layers/WinModal";
import { rememberLobbyPublicGameType } from "../../../../src/client/LobbyPublicGameType";
import { resolveXpAccount } from "../../../../src/client/ProgressionAccount";
import type { GameView } from "../../../../src/client/view";

const copyToClipboardMock = vi.hoisted(() =>
  vi.fn(async (_text: string) => {}),
);
const showToastMock = vi.hoisted(() => vi.fn());

const gamePortalMock = vi.hoisted(() => ({
  happytime: vi.fn(),
  gameplayStop: vi.fn(),
  name: vi.fn((): string | null => null),
  isOnGamePortal: vi.fn(() => false),
  createInviteLink: vi.fn(
    async (gameId: string): Promise<string | null> =>
      `https://crazygames.com/game?invite=${gameId}`,
  ),
}));

vi.mock("../../../../src/client/Utils", () => ({
  copyToClipboard: copyToClipboardMock,
  showToast: showToastMock,
  translateText: vi.fn((key: string) => {
    const translations: Record<string, string> = {
      "win_modal.exit": "Exit",
      "win_modal.requeue": "Play Again",
      "win_modal.keep": "Keep Playing",
      "win_modal.spectate": "Spectate",
      "win_modal.share": "Share",
      "common.copied": "Copied!",
      "common.failed_copy": "Failed to copy",
    };
    return translations[key] || key;
  }),
  getGamesPlayed: vi.fn(() => 10),
  isInIframe: vi.fn(() => false),
  renderDuration: (s: number) => `${s}s`,
  formatPercentage: (v: number) => `${v * 100}%`,
  TUTORIAL_VIDEO_URL: "https://example.com/tutorial",
}));

vi.mock("../../../../src/client/Api", () => ({
  getUserMe: vi.fn(async () => null),
}));

vi.mock("../../../../src/client/ProgressionAccount", () => ({
  resolveXpAccount: vi.fn(),
}));

// The mounted rating panel must make no request.
vi.mock("../../../../src/client/FfaRatingApi", () => ({
  pollFfaGameRating: vi.fn(() => new Promise(() => {})),
}));

vi.mock("../../../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/client/Cosmetics")
  >()),
  fetchCosmetics: vi.fn(async () => null),
  getCachedCosmetics: vi.fn(() => null),
  purchaseCosmetic: vi.fn(async () => undefined),
  resolveCosmetics: vi.fn(() => []),
}));

vi.mock("../../../../src/client/GamePortal", () => ({
  gamePortal: gamePortalMock,
}));

// The offer's store analytics: what it observes and counts, not the sending.
const trackerMock = vi.hoisted(() => ({
  made: 0,
  observe: vi.fn(),
  click: vi.fn(),
  beginPageView: vi.fn(),
  releaseDetached: vi.fn(),
  flush: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("../../../../src/client/tracking/StoreTracking", () => ({
  StoreTracker: class {
    constructor() {
      trackerMock.made++;
    }
    observe = trackerMock.observe;
    click = trackerMock.click;
    beginPageView = trackerMock.beginPageView;
    releaseDetached = trackerMock.releaseDetached;
    flush = trackerMock.flush;
    dispose = trackerMock.dispose;
  },
}));

import { ClientEnv } from "../../../../src/client/ClientEnv";

// jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const realLocationDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "location",
)!;

describe("WinModal Requeue", () => {
  let mockLocationHref = "";

  beforeEach(() => {
    mockLocationHref = "";
    // Mock window.location.href using Object.defineProperty
    const locationMock = {
      get href() {
        return mockLocationHref;
      },
      set href(value: string) {
        mockLocationHref = value;
      },
    };
    Object.defineProperty(window, "location", {
      value: locationMock,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", realLocationDescriptor);
    vi.restoreAllMocks();
  });

  describe("requeue navigation", () => {
    it("should navigate to /?requeue when requeue is triggered", () => {
      // Simulate the _handleRequeue behavior
      const handleRequeue = () => {
        window.location.href = "/?requeue";
      };

      handleRequeue();

      expect(window.location.href).toBe("/?requeue");
    });

    it("should navigate to / when exit is triggered", () => {
      // Simulate the _handleExit behavior
      const handleExit = () => {
        window.location.href = "/";
      };

      handleExit();

      expect(window.location.href).toBe("/");
    });
  });

  describe("requeue URL parameter handling", () => {
    it("should parse requeue parameter from URL", () => {
      const url = new URL("http://localhost:9000/?requeue");
      const hasRequeue = url.searchParams.has("requeue");
      expect(hasRequeue).toBe(true);
    });

    it("should not find requeue parameter when absent", () => {
      const url = new URL("http://localhost:9000/");
      const hasRequeue = url.searchParams.has("requeue");
      expect(hasRequeue).toBe(false);
    });
  });
});

describe("WinModal Play Again", () => {
  const stubGame = (rankedType?: RankedType) =>
    ({
      config: () => ({
        gameConfig: () => ({ rankedType, gameType: GameType.Public }),
        isReplay: () => false,
      }),
      myPlayer: () => null,
      inSpawnPhase: () => false,
      elapsedGameSeconds: () => 600,
      playerViews: () => [],
    }) as unknown as GameView;

  async function shownWith(rankedType?: RankedType): Promise<WinModal> {
    const modal = document.createElement("win-modal") as WinModal;
    modal.game = stubGame(rankedType);
    document.body.appendChild(modal);
    await modal.show();
    await modal.updateComplete;
    return modal;
  }

  it.each([RankedType.FreeForAll, RankedType.ClanWars])(
    "offers no Play Again after a ranked %s game, whose queue is retired",
    async (rankedType) => {
      const modal = await shownWith(rankedType);
      expect(modal.querySelector('[data-win-action="requeue"]')).toBeNull();
      modal.remove();
    },
  );

  it.each([
    [RankedType.OneVOne, "1v1"],
    [RankedType.TwoVTwo, "2v2"],
  ] as const)("requeues a ranked %s game as %s", async (rankedType, mode) => {
    const modal = await shownWith(rankedType);
    const requeue = vi.fn();
    document.addEventListener("matchmaking-requeue", requeue);
    modal
      .querySelector<HTMLButtonElement>('[data-win-action="requeue"]')!
      .click();
    expect(requeue.mock.calls[0][0].detail).toEqual({ mode });
    document.removeEventListener("matchmaking-requeue", requeue);
    modal.remove();
  });

  it("offers no Play Again after an unranked game", async () => {
    const modal = await shownWith(undefined);
    expect(modal.querySelector('[data-win-action="requeue"]')).toBeNull();
    modal.remove();
  });
});

describe("WinModal pattern promotion", () => {
  let modal: WinModal | undefined;

  afterEach(() => {
    modal?.remove();
    modal = undefined;
  });

  it("renders three card-and-purchase promotions from four purchasable patterns", async () => {
    const purchasablePatterns: ResolvedCosmetic[] = [
      "aurora",
      "blaze",
      "circuit",
      "dawn",
    ].map((name) => ({
      type: "pattern",
      cosmetic: {
        name,
        pattern: "AAAAAA",
        product: null,
        priceHard: 120,
        rarity: "rare",
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: `pattern:${name}`,
    }));
    vi.mocked(fetchCosmetics).mockResolvedValue(null);
    vi.mocked(resolveCosmetics).mockReturnValue(purchasablePatterns);

    modal = document.createElement("win-modal") as WinModal;
    Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
      rand: 0.75,
      isWin: true,
    });
    document.body.appendChild(modal);
    await modal.updateComplete;

    await modal.loadPatternContent();
    modal.requestUpdate();
    await modal.updateComplete;

    const promotions = modal.querySelectorAll("[data-win-cosmetic-promo]");
    expect(promotions).toHaveLength(3);
    expect(modal.querySelectorAll("cosmetic-card")).toHaveLength(3);
    expect(modal.querySelectorAll("purchase-button")).toHaveLength(3);
    for (const button of modal.querySelectorAll<PurchaseButton>(
      "purchase-button",
    )) {
      expect(button.rarity).toBe("rare");
    }
    for (const card of modal.querySelectorAll("cosmetic-card")) {
      expect(card.querySelector("[data-cosmetic-main]")?.tagName).toBe("DIV");
      expect(card.querySelectorAll("button")).toHaveLength(0);
    }
    const legacyButtonTag = ["cosmetic", "button"].join("-");
    const legacyContainerTag = ["cosmetic", "container"].join("-");
    expect(modal.querySelectorAll(legacyButtonTag)).toHaveLength(0);
    expect(modal.querySelectorAll(legacyContainerTag)).toHaveLength(0);
  });

  it("tracks the offer's cards and button presses as post_game", async () => {
    const stubObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    vi.stubGlobal("IntersectionObserver", stubObserver);
    trackerMock.made = 0;
    for (const fn of [
      trackerMock.observe,
      trackerMock.click,
      trackerMock.beginPageView,
      trackerMock.flush,
      trackerMock.dispose,
    ]) {
      fn.mockClear();
    }
    vi.mocked(fetchCosmetics).mockResolvedValue(null);
    vi.mocked(resolveCosmetics).mockReturnValue([
      {
        type: "pattern",
        cosmetic: {
          name: "aurora",
          pattern: "AAAAAA",
          product: null,
          priceHard: 80,
          rarity: "rare",
        } as never,
        colorPalette: { name: "red" } as never,
        relationship: "purchasable",
        key: "pattern:aurora:red",
      },
    ]);

    modal = document.createElement("win-modal") as WinModal;
    // The pattern offer, not another promo (the choice is random).
    Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
      rand: 0.75,
      isWin: true,
    });
    document.body.appendChild(modal);
    await modal.updateComplete;
    // What show() does as the end screen opens: the page view begins before
    // the offer has loaded.
    modal.isVisible = true;
    (modal as unknown as { beginOfferPageView(): void }).beginOfferPageView();
    expect(trackerMock.beginPageView).toHaveBeenCalledTimes(1);
    await modal.loadPatternContent();
    modal.requestUpdate();
    await modal.updateComplete;

    expect(trackerMock.made).toBe(1);
    await vi.waitFor(() =>
      expect(trackerMock.observe).toHaveBeenCalledWith(
        modal!.querySelector("[data-win-cosmetic-promo]"),
        "pattern:aurora:red",
        { kind: "post_game" },
      ),
    );

    modal.querySelector<HTMLElement>("purchase-button")!.click();
    expect(trackerMock.click).toHaveBeenCalledWith("pattern:aurora:red", {
      kind: "post_game",
    });

    // Redrawing the same offer is the same page view.
    modal.requestUpdate();
    await modal.updateComplete;
    expect(trackerMock.beginPageView).toHaveBeenCalledTimes(1);

    modal.hide();
    expect(trackerMock.flush).toHaveBeenCalled();
    modal.isVisible = true;
    modal.remove();
    expect(trackerMock.dispose).toHaveBeenCalled();
    // An offer load that lands after removal makes no new tracker.
    await modal.loadPatternContent();
    modal.requestUpdate();
    await Promise.resolve();
    expect(trackerMock.made).toBe(1);
    modal = undefined;
    vi.unstubAllGlobals();
  });

  it("redraws the same offer at the new price when the catalog changes", async () => {
    const pattern = (name: string, priceHard: number): ResolvedCosmetic => ({
      type: "pattern",
      cosmetic: {
        name,
        pattern: "AAAAAA",
        product: null,
        priceHard,
        rarity: "rare",
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: `pattern:${name}`,
    });
    vi.mocked(fetchCosmetics).mockResolvedValue(null);
    vi.mocked(resolveCosmetics).mockReturnValue([pattern("aurora", 80)]);

    modal = document.createElement("win-modal") as WinModal;
    Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
      rand: 0.75,
      isWin: true,
    });
    document.body.appendChild(modal);
    await modal.updateComplete;
    await modal.loadPatternContent();
    modal.requestUpdate();
    await modal.updateComplete;
    expect(
      modal.querySelector<PurchaseButton>("purchase-button")?.priceHard,
    ).toBe(80);

    // A price_changed refusal reloads the catalog: the sale has ended.
    vi.mocked(resolveCosmetics).mockReturnValue([
      pattern("blaze", 50),
      pattern("aurora", 100),
    ]);
    document.dispatchEvent(new CustomEvent(COSMETICS_CHANGED, { detail: {} }));
    await vi.waitFor(() =>
      expect(
        modal!.querySelector<PurchaseButton>("purchase-button")?.priceHard,
      ).toBe(100),
    );
    // The same pattern, not a new pick.
    expect(modal.querySelectorAll("purchase-button")).toHaveLength(1);
  });

  it("shows and sends the price now once a pattern's sale has ended", async () => {
    // A catalog cached from before the sale ended still says 150/600; the
    // server charges the list price, as the Store would show it.
    vi.mocked(fetchCosmetics).mockResolvedValue(null);
    vi.mocked(resolveCosmetics).mockReturnValue([
      {
        type: "pattern",
        cosmetic: {
          name: "aurora",
          pattern: "AAAAAA",
          product: null,
          priceHard: 150,
          listPriceHard: 250,
          priceSoft: 600,
          listPriceSoft: 1000,
          promotion: {
            id: "1",
            name: "Flash",
            percentOff: 40,
            endsAt: new Date(Date.now() - 1000).toISOString(),
          },
          rarity: "rare",
        } as never,
        colorPalette: null,
        relationship: "purchasable",
        key: "pattern:aurora",
      },
    ]);

    modal = document.createElement("win-modal") as WinModal;
    Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
      rand: 0.75,
      isWin: true,
    });
    document.body.appendChild(modal);
    await modal.updateComplete;
    await modal.loadPatternContent();
    modal.requestUpdate();
    await modal.updateComplete;

    const button = modal.querySelector<PurchaseButton>("purchase-button")!;
    expect(button.priceHard).toBe(250);
    expect(button.priceSoft).toBe(1000);
    await button.onPurchaseHard?.();
    await button.onPurchaseSoft?.();
    const resolved = expect.objectContaining({ key: "pattern:aurora" });
    expect(purchaseCosmetic).toHaveBeenCalledWith(
      resolved,
      "hard",
      { kind: "post_game" },
      250,
    );
    expect(purchaseCosmetic).toHaveBeenCalledWith(
      resolved,
      "soft",
      { kind: "post_game" },
      1000,
    );
  });

  it("draws the first offer from a catalog that landed while it loaded", async () => {
    // Load A is out when reload B lands (and announces before any offer
    // exists). A comes back uncached: the offer must use B's prices.
    const older = { name: "A" } as unknown as Cosmetics;
    const newer = { name: "B" } as unknown as Cosmetics;
    const aurora = (priceHard: number): ResolvedCosmetic => ({
      type: "pattern",
      cosmetic: {
        name: "aurora",
        pattern: "AAAAAA",
        product: null,
        priceHard,
        rarity: "rare",
      } as never,
      colorPalette: null,
      relationship: "purchasable",
      key: "pattern:aurora",
    });
    vi.mocked(fetchCosmetics).mockResolvedValue(older);
    vi.mocked(getCachedCosmetics).mockReturnValue(newer);
    vi.mocked(resolveCosmetics).mockImplementation((catalog) =>
      catalog === newer ? [aurora(100)] : [aurora(80)],
    );
    try {
      modal = document.createElement("win-modal") as WinModal;
      Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
        rand: 0.75,
        isWin: true,
      });
      document.body.appendChild(modal);
      await modal.updateComplete;
      await modal.loadPatternContent();
      modal.requestUpdate();
      await modal.updateComplete;
      expect(
        modal.querySelector<PurchaseButton>("purchase-button")?.priceHard,
      ).toBe(100);
    } finally {
      vi.mocked(fetchCosmetics).mockResolvedValue(null);
      vi.mocked(getCachedCosmetics).mockReturnValue(null);
      vi.mocked(resolveCosmetics).mockReturnValue([]);
    }
  });

  it("drops the ad-free pitch in the desktop shell, which has no ads", async () => {
    const render = async () => {
      modal = document.createElement("win-modal") as WinModal;
      Object.assign(modal as unknown as { rand: number; isWin: boolean }, {
        rand: 0.75,
        isWin: true,
      });
      document.body.appendChild(modal);
      await modal.updateComplete;
      return modal.textContent ?? "";
    };

    expect(await render()).toContain("win_modal.territory_pattern");
    modal?.remove();

    window.openfrontDesktop = {};
    try {
      const text = await render();
      expect(text).toContain("win_modal.support_openfront");
      expect(text).not.toContain("win_modal.territory_pattern");
    } finally {
      delete window.openfrontDesktop;
    }
  });
});

describe("WinModal FFA rating panel", () => {
  let modal: WinModal | undefined;

  // The lobby_info that put the viewer in the plain FFA slot.
  beforeEach(() => rememberLobbyPublicGameType("g1", "ffa"));

  afterEach(() => {
    modal?.remove();
    modal = undefined;
    vi.mocked(resolveXpAccount).mockReset();
  });

  const signedIn = (ffa: Record<string, unknown>) =>
    vi.mocked(resolveXpAccount).mockResolvedValue({
      kind: "signed_in",
      me: { player: { trustTier: "trusted", leaderboard: { ffa } } },
    } as never);

  const mount = async (
    rankedType?: RankedType,
    winner: Winner = ["player", "c1"],
  ) => {
    const el = document.createElement("win-modal") as WinModal;
    el.game = {
      gameID: () => "g1",
      config: () => ({
        gameConfig: () => ({
          gameType: GameType.Public,
          gameMode: GameMode.FFA,
          rankedType,
        }),
        isReplay: () => false,
      }),
      myPlayer: () => ({ isAlive: () => true, hasSpawned: () => true }),
      players: () =>
        Array.from({ length: 12 }, () => ({
          type: () => PlayerType.Human,
          hasSpawned: () => true,
        })),
    } as never;
    // What vote() records when the Win update arrives.
    (el as unknown as { gameEnd: unknown }).gameEnd = {
      winner,
      allPlayersStats: {},
      tick: 0,
    };
    document.body.appendChild(el);
    await el.updateComplete;
    modal = el;
    return el as unknown as HTMLElement & {
      updateComplete: Promise<boolean>;
      updateFfaRating(): Promise<void>;
    };
  };

  it("shows the FFA rating panel after a public FFA game for a rated viewer", async () => {
    signedIn({ calibrationGames: 3 });
    const m = await mount();
    await m.updateFfaRating();
    await m.updateComplete;
    const panel = m.querySelector<FfaRatingPanel>("ffa-rating-panel")!;
    expect(panel.gameId).toBe("g1");
    expect(panel.lobbyHumans).toBe(12);
  });

  it("shows no panel while the API sends no rating", async () => {
    signedIn({ elo: 1234 });
    const m = await mount();
    await m.updateFfaRating();
    await m.updateComplete;
    expect(m.querySelector("ffa-rating-panel")).toBeNull();
  });

  it("shows no panel when a nation won", async () => {
    signedIn({ calibrationGames: 3 });
    const m = await mount(undefined, ["nation", "Atlantis"]);
    await m.updateFfaRating();
    await m.updateComplete;
    expect(m.querySelector("ffa-rating-panel")).toBeNull();
    expect(resolveXpAccount).not.toHaveBeenCalled();
  });

  it("shows no panel after a special FFA lobby", async () => {
    rememberLobbyPublicGameType("g1", "special");
    signedIn({ calibrationGames: 3 });
    const m = await mount();
    await m.updateFfaRating();
    await m.updateComplete;
    expect(m.querySelector("ffa-rating-panel")).toBeNull();
    expect(resolveXpAccount).not.toHaveBeenCalled();
  });

  it("shows no panel after a ranked game", async () => {
    signedIn({ calibrationGames: 3 });
    const m = await mount(RankedType.OneVOne);
    await m.updateFfaRating();
    await m.updateComplete;
    expect(m.querySelector("ffa-rating-panel")).toBeNull();
    expect(resolveXpAccount).not.toHaveBeenCalled();
  });

  it("shows the panel when the Win update arrives through tick()", async () => {
    signedIn({ calibrationGames: 3 });
    const el = document.createElement("win-modal") as WinModal;
    const winner = { isPlayer: () => true, clientID: () => "c1" };
    el.game = {
      gameID: () => "g1",
      config: () => ({
        gameConfig: () => ({
          gameType: GameType.Public,
          gameMode: GameMode.FFA,
        }),
        isReplay: () => false,
      }),
      myPlayer: () => ({
        isAlive: () => true,
        hasSpawned: () => true,
        numTilesOwned: () => 100,
        team: () => null,
        clientID: () => "c1",
      }),
      players: () =>
        Array.from({ length: 12 }, () => ({
          type: () => PlayerType.Human,
          hasSpawned: () => true,
        })),
      inSpawnPhase: () => false,
      ticks: () => 6000,
      elapsedGameSeconds: () => 600,
      numLandTiles: () => 1000,
      numTilesWithFallout: () => 0,
      playerViews: () => [],
      playerByClientID: () => winner,
      updatesSinceLastTick: () => ({
        [GameUpdateType.Win]: [
          { winner: ["player", "c1"], allPlayersStats: {} },
        ],
      }),
    } as never;
    el.eventBus = new EventBus();
    document.body.appendChild(el);
    modal = el;

    el.tick();

    await vi.waitFor(() => {
      const panel = el.querySelector<FfaRatingPanel>("ffa-rating-panel");
      expect(panel?.gameId).toBe("g1");
    });
  });
});

describe("WinModal share button", () => {
  let modal: WinModal | undefined;

  function setBootstrapConfig(
    overrides: { jwtAudience?: string; serverHost?: string } = {},
  ) {
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "openfront.io",
      instanceId: "d",
      gitCommit: "t",
      ...overrides,
    };
    ClientEnv.reset();
  }

  beforeEach(() => {
    vi.spyOn(ClientEnv, "shareOrigin").mockReturnValue("https://openfront.io");
    setBootstrapConfig({ serverHost: "openfront.io" });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    copyToClipboardMock.mockClear();
    showToastMock.mockClear();
    gamePortalMock.isOnGamePortal.mockReturnValue(false);
    gamePortalMock.name.mockReturnValue(null);
    gamePortalMock.createInviteLink.mockClear();
  });

  afterEach(() => {
    modal?.remove();
    modal = undefined;
    delete (window as { BOOTSTRAP_CONFIG?: unknown }).BOOTSTRAP_CONFIG;
    ClientEnv.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function createModal(opts?: {
    isWin?: boolean;
    gameId?: string;
    resumedFromSave?: boolean;
  }) {
    modal = document.createElement("win-modal") as WinModal;
    modal.game = {
      gameID: () => opts?.gameId ?? "gamexyz123",
      myPlayer: () => null,
      resumedFromSave: () => opts?.resumedFromSave ?? false,
      config: () => ({
        gameConfig: () => ({ rankedType: undefined }),
      }),
    } as unknown as GameView;
    modal.isVisible = true;
    if (opts?.isWin !== undefined) {
      (modal as unknown as { isWin: boolean }).isWin = opts.isWin;
    }
    document.body.appendChild(modal);
    await modal.updateComplete;
    return modal;
  }

  it("hides the share button when the game was resumed from a save", async () => {
    const el = await createModal({ resumedFromSave: true });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    );
    expect(shareButton).toBeNull();
  });

  it("renders a square share button with tooltip and aria-label matching row height", async () => {
    const el = await createModal();
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    );
    expect(shareButton).not.toBeNull();
    expect(shareButton?.title).toBe("Share");
    expect(shareButton?.getAttribute("aria-label")).toBe("Share");
    expect(shareButton?.dataset.winTone).toBe("quiet");
  });

  it("appears on both the win and the death/loss modal", async () => {
    const winEl = await createModal({ isWin: true });
    expect(
      winEl.querySelector('button[data-win-action="share"]'),
    ).not.toBeNull();
    winEl.remove();

    const lossEl = await createModal({ isWin: false });
    expect(
      lossEl.querySelector('button[data-win-action="share"]'),
    ).not.toBeNull();
  });

  it("copies working game link using ClientEnv.shareOrigin and shows green toast", async () => {
    const gameId = "game123456";
    expect(GAME_ID_REGEX.test(gameId)).toBe(true);

    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const expectedUrl = `${ClientEnv.shareOrigin()}${ClientEnv.gamePath(gameId)}`;
    expect(copyToClipboardMock).toHaveBeenCalledWith(expectedUrl);
    expect(showToastMock).toHaveBeenCalledWith("Copied!", "green");

    const url = new URL(expectedUrl);
    const pathMatch = url.pathname.match(
      /^(?:\/v\/[^/]+)?\/(?:w\d+\/)?game\/([^/]+)/,
    );
    expect(pathMatch).not.toBeNull();
    expect(pathMatch![1]).toBe(gameId);
    expect(GAME_ID_REGEX.test(pathMatch![1])).toBe(true);
  });

  it("uses share origin from desktop shell instead of app://", async () => {
    const shareOriginSpy = vi
      .spyOn(ClientEnv, "shareOrigin")
      .mockReturnValue("https://openfront.io");
    setBootstrapConfig({ serverHost: "openfront.io" });

    const gameId = "desk456789";
    expect(GAME_ID_REGEX.test(gameId)).toBe(true);

    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(shareOriginSpy).toHaveBeenCalled();
    expect(copyToClipboardMock).toHaveBeenCalledTimes(1);
    const copiedUrl = copyToClipboardMock.mock.calls[0][0];
    expect(copiedUrl).toBe(`https://openfront.io${ClientEnv.gamePath(gameId)}`);
    expect(copiedUrl).not.toContain("app:");
    expect(showToastMock).toHaveBeenCalledWith("Copied!", "green");

    const url = new URL(copiedUrl);
    const pathMatch = url.pathname.match(
      /^(?:\/v\/[^/]+)?\/(?:w\d+\/)?game\/([^/]+)/,
    );
    expect(pathMatch).not.toBeNull();
    expect(pathMatch![1]).toBe(gameId);
    expect(GAME_ID_REGEX.test(pathMatch![1])).toBe(true);
  });

  it("uses gamePortal.createInviteLink on game portals", async () => {
    const gameId = "cg99912345";
    expect(GAME_ID_REGEX.test(gameId)).toBe(true);

    gamePortalMock.isOnGamePortal.mockReturnValue(true);
    gamePortalMock.createInviteLink.mockResolvedValue(
      `https://crazygames.com/game?invite=${gameId}`,
    );

    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(gamePortalMock.createInviteLink).toHaveBeenCalledWith(gameId);
    expect(copyToClipboardMock).toHaveBeenCalledWith(
      `https://crazygames.com/game?invite=${gameId}`,
    );
    expect(showToastMock).toHaveBeenCalledWith("Copied!", "green");
  });

  it("shares a plain game link on VIVERSE, which has no invite links", async () => {
    const gameId = "vv99912345";
    gamePortalMock.isOnGamePortal.mockReturnValue(true);
    gamePortalMock.name.mockReturnValue("viverse");
    vi.spyOn(ClientEnv, "shareOrigin").mockReturnValue("https://openfront.io");

    const el = await createModal({ gameId });
    el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(gamePortalMock.createInviteLink).not.toHaveBeenCalled();
    expect(copyToClipboardMock).toHaveBeenCalledWith(
      `https://openfront.io${ClientEnv.gamePath(gameId)}`,
    );
    expect(showToastMock).toHaveBeenCalledWith("Copied!", "green");
  });

  it("shows failure toast when game portal invite link fails", async () => {
    const gameId = "cgfail1234";
    gamePortalMock.isOnGamePortal.mockReturnValue(true);
    gamePortalMock.createInviteLink.mockResolvedValue(null);

    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(copyToClipboardMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith("Failed to copy", "red");
  });

  it("shows failure toast when game portal invite link throws", async () => {
    const gameId = "cgerror1234";
    gamePortalMock.isOnGamePortal.mockReturnValue(true);
    gamePortalMock.createInviteLink.mockRejectedValue(
      new Error("portal network failure"),
    );

    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(copyToClipboardMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith("Failed to copy", "red");
  });

  it("shows failure toast when game ID is missing", async () => {
    const el = await createModal({ gameId: "" });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(copyToClipboardMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith("Failed to copy", "red");
  });

  it("shows failure toast when copyToClipboard throws", async () => {
    copyToClipboardMock.mockRejectedValueOnce(new Error("clipboard denied"));

    const gameId = "gamefail12";
    const el = await createModal({ gameId });
    const shareButton = el.querySelector<HTMLButtonElement>(
      'button[data-win-action="share"]',
    )!;

    shareButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(copyToClipboardMock).toHaveBeenCalledTimes(1);
    expect(showToastMock).toHaveBeenCalledWith("Failed to copy", "red");
  });
});
