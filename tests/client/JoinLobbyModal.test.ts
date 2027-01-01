import { render } from "lit";
import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const presenceMocks = vi.hoisted(() => ({
  isAvailable: vi.fn(() => false),
  openInviteDialog: vi.fn(async () => true),
}));

// The desktop bridge is absent in a browser and in jsdom. Mocking the module
// lets each test state which shell it is running in, which is the only thing
// the invite button is gated on.
vi.mock("../../src/client/DesktopPresence", () => ({
  desktopPresence: {
    isAvailable: presenceMocks.isAvailable,
    openInviteDialog: presenceMocks.openInviteDialog,
    set: vi.fn(),
    consumePendingInvite: vi.fn(async () => null),
    subscribeInvites: vi.fn(() => () => undefined),
  },
}));

const alertMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  play: vi.fn(),
}));

vi.mock("howler", () => ({
  Howl: class {
    constructor(options: unknown) {
      alertMocks.construct(options);
    }

    play() {
      return alertMocks.play();
    }
  },
}));

const experimentMocks = vi.hoisted(() => ({
  uiAssignment: vi.fn((key: string): unknown => null),
  recordExposure: vi.fn(async (key: string, surface: string) => false),
}));

vi.mock("../../src/client/Experiments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Experiments")>()),
  uiAssignment: experimentMocks.uiAssignment,
  recordExposure: experimentMocks.recordExposure,
}));

import {
  Difficulty,
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { LobbyInfoEvent } from "@openfront/shared/WireSchemas";
import { ClientEnv } from "../../src/client/ClientEnv";
import { gamePortal } from "../../src/client/GamePortal";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";
import { SendSpectateEvent } from "../../src/client/LobbyEvents";
import { UserSettings } from "../../src/client/UserSettings";
import { translateText } from "../../src/client/Utils";

function resetUserSettingsState() {
  localStorage.clear();
  const statics = UserSettings as unknown as {
    cache: Map<string, string | null>;
    playerId: string | null;
  };
  statics.cache.clear();
  statics.playerId = null;
}

describe("JoinLobbyModal lobby start alert default", () => {
  beforeEach(() => {
    resetUserSettingsState();
    alertMocks.construct.mockReset();
    alertMocks.play.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function trackingModal() {
    const modal = new JoinLobbyModal();
    (modal as any).startLobbyUpdates = vi.fn();
    return modal;
  }

  function bellButton(modal: JoinLobbyModal): HTMLButtonElement {
    const container = document.createElement("div");
    render((modal as any).gameStartAlert.renderBell(), container);
    return container.querySelector("button")!;
  }

  function showMessageEvents(spy: MockInstance<Window["dispatchEvent"]>) {
    return spy.mock.calls.filter(([event]) => event.type === "show-message");
  }

  it("keeps the existing off default without preloading", () => {
    const modal = trackingModal();

    (modal as any).startTrackingLobby("first");

    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("false");
    expect(alertMocks.construct).not.toHaveBeenCalled();
  });

  it("auto-arms and preloads without showing the manual-arm toast", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const modal = trackingModal();

    (modal as any).startTrackingLobby("first");

    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("true");
    expect(alertMocks.construct).toHaveBeenCalledOnce();
    expect(showMessageEvents(dispatchSpy)).toHaveLength(0);
  });

  it("keeps bell overrides local to one lobby", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const modal = trackingModal();
    (modal as any).startTrackingLobby("first");

    bellButton(modal).click();
    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("false");
    expect(new UserSettings().lobbyStartAlerts()).toBe(true);

    (modal as any).startTrackingLobby("second");
    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("true");
  });

  it("still plays the chime when notification permission is denied", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const modal = trackingModal();
    (modal as any).startTrackingLobby("first");
    (modal as any).currentLobbyId = "first";
    vi.stubGlobal("Notification", { permission: "denied" });

    (modal as any).gameStartAlert.handleGameStarting();

    expect(alertMocks.play).toHaveBeenCalledOnce();
  });
});

describe("JoinLobbyModal server time offset", () => {
  let nowMs = 0;

  beforeEach(() => {
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("updates serverTimeOffset from lobby serverTime", () => {
    const modal = new JoinLobbyModal();
    (modal as any).syncCountdownTimer = vi.fn();

    nowMs = 220_000;
    (modal as any).updateFromLobby({
      gameID: "g1",
      serverTime: 200_000,
      startsAt: 230_000,
      clients: [],
    });

    expect((modal as any).serverTimeOffset).toBe(-20_000);
    expect((modal as any).lobbyStartAt).toBe(230_000);
  });

  it("does not trigger join timeout early when local clock is ahead", () => {
    const modal = new JoinLobbyModal();
    const closeSpy = vi
      .spyOn(modal, "closeAndLeave")
      .mockImplementation(() => undefined);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");

    (modal as any).isModalOpen = true;
    (modal as any).isConnecting = true;
    (modal as any).handledJoinTimeout = false;

    // Local clock is +60s ahead of server clock.
    nowMs = 160_000;
    (modal as any).lobbyStartAt = 105_000;
    (modal as any).serverTimeOffset = -60_000;

    (modal as any).checkForJoinTimeout();

    expect(closeSpy).not.toHaveBeenCalled();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect((modal as any).handledJoinTimeout).toBe(false);
  });

  it("triggers join timeout once adjusted server time reaches lobbyStartAt", () => {
    const modal = new JoinLobbyModal();
    const closeSpy = vi
      .spyOn(modal, "closeAndLeave")
      .mockImplementation(() => undefined);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");

    (modal as any).isModalOpen = true;
    (modal as any).isConnecting = true;
    (modal as any).handledJoinTimeout = false;
    (modal as any).lobbyStartAt = 105_000;
    (modal as any).serverTimeOffset = -60_000;

    nowMs = 165_000;
    (modal as any).checkForJoinTimeout();

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect((modal as any).handledJoinTimeout).toBe(true);
  });
});

describe("JoinLobbyModal spectate link", () => {
  // A spectate URL is the same lobby link with ?spectate: it must reach the
  // server as a spectator join, and fall through to the archive once the game
  // is over exactly as the play link does.
  const modalWith = (exists: boolean, archived: string) => {
    const modal = new JoinLobbyModal();
    (modal as any).startTrackingLobby = vi.fn();
    (modal as any).resetTrackingState = vi.fn();
    (modal as any).showMessage = vi.fn();
    (modal as any).checkActiveLobby = vi.fn().mockResolvedValue(exists);
    (modal as any).checkArchivedGame = vi.fn().mockResolvedValue(archived);
    return modal;
  };

  it("joins a live lobby as a spectator", async () => {
    const modal = modalWith(true, "not_found");
    await (modal as any).handleUrlJoin("AbCd1234", true);
    expect((modal as any).checkActiveLobby).toHaveBeenCalledWith(
      "AbCd1234",
      true,
    );
    expect((modal as any).checkArchivedGame).not.toHaveBeenCalled();
  });

  it("joins as a player without the flag", async () => {
    const modal = modalWith(true, "not_found");
    await (modal as any).handleUrlJoin("AbCd1234");
    expect((modal as any).checkActiveLobby).toHaveBeenCalledWith(
      "AbCd1234",
      false,
    );
  });

  it("becomes the replay once the game is over", async () => {
    const modal = modalWith(false, "success");
    await (modal as any).handleUrlJoin("AbCd1234", true);
    expect((modal as any).checkArchivedGame).toHaveBeenCalledWith("AbCd1234");
    expect((modal as any).showMessage).not.toHaveBeenCalled();
  });
});

// OPE-205. Steam's invite dialog is reachable only through the in-game
// overlay, so this button is desktop-shell-only: desktopPresence.isAvailable()
// checks shell.api >= 2, which is false in a browser and on an older depot's
// shell. These tests pin the gating and the wiring; whether the dialog
// actually renders is OPE-200's acceptance criterion and needs a packaged
// Steam build to verify.
describe("JoinLobbyModal Steam invite button", () => {
  const INVITE = "[data-test-invite-friends]";

  function renderHeader(modal: JoinLobbyModal): HTMLElement {
    const container = document.createElement("div");
    render(
      (
        modal as unknown as { renderHeaderSlot(): unknown }
      ).renderHeaderSlot() as never,
      container,
    );
    return container;
  }

  // A joined lobby whose config has arrived; private FFA unless overridden.
  function lobbyModal(config?: {
    gameType: GameType;
    gameMode: GameMode;
  }): JoinLobbyModal {
    const modal = new JoinLobbyModal();
    (modal as unknown as { currentLobbyId: string }).currentLobbyId =
      "ABCD1234";
    (modal as unknown as { gameConfig: unknown }).gameConfig = config ?? {
      gameType: GameType.Private,
      gameMode: GameMode.FFA,
    };
    return modal;
  }

  beforeEach(() => {
    presenceMocks.isAvailable.mockReset().mockReturnValue(false);
    presenceMocks.openInviteDialog.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is absent in a browser", () => {
    presenceMocks.isAvailable.mockReturnValue(false);

    expect(renderHeader(lobbyModal()).querySelector(INVITE)).toBeNull();
  });

  it("is absent before joining a lobby, even on the desktop shell", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const modal = new JoinLobbyModal();

    // There is nothing to invite anyone into until a lobby is joined.
    expect(renderHeader(modal).querySelector(INVITE)).toBeNull();
  });

  it("appears in a joined private lobby on the desktop shell", () => {
    presenceMocks.isAvailable.mockReturnValue(true);

    expect(renderHeader(lobbyModal()).querySelector(INVITE)).not.toBeNull();
  });

  // The URL-join and accepted-Steam-invite paths render this header before
  // the first lobby_info delivers the config. That window must not show a
  // button the config may be about to forbid.
  it("is absent while the lobby's config is still unknown", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const modal = lobbyModal();
    (modal as unknown as { gameConfig: unknown }).gameConfig = null;

    expect(renderHeader(modal).querySelector(INVITE)).toBeNull();
  });

  it("opens the Steam invite dialog when clicked", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const button =
      renderHeader(lobbyModal()).querySelector<HTMLButtonElement>(INVITE);

    button?.click();

    expect(presenceMocks.openInviteDialog).toHaveBeenCalledOnce();
  });

  // The bridge resolves false when Steam is absent or the overlay refuses.
  // Nothing in the lobby should break on that -- the click is best-effort.
  it("survives the bridge reporting failure", async () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    presenceMocks.openInviteDialog.mockResolvedValue(false);
    const button =
      renderHeader(lobbyModal()).querySelector<HTMLButtonElement>(INVITE);

    expect(() => button?.click()).not.toThrow();
    await Promise.resolve();
  });

  // Inviting Steam friends into a public FFA match encourages teaming, so
  // the button is suppressed exactly there and nowhere else.
  it("is absent in a public FFA lobby", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const modal = lobbyModal({
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
    });

    expect(renderHeader(modal).querySelector(INVITE)).toBeNull();
  });

  it("appears in a public team lobby", () => {
    presenceMocks.isAvailable.mockReturnValue(true);
    const modal = lobbyModal({
      gameType: GameType.Public,
      gameMode: GameMode.Team,
    });

    expect(renderHeader(modal).querySelector(INVITE)).not.toBeNull();
  });

  it("does not suppress the copy button", () => {
    presenceMocks.isAvailable.mockReturnValue(true);

    const header = renderHeader(lobbyModal());

    expect(header.querySelector("copy-button")).not.toBeNull();
    expect(header.querySelector(INVITE)).not.toBeNull();
  });

  it("shows the copy button in a public team lobby", () => {
    const modal = lobbyModal({
      gameType: GameType.Public,
      gameMode: GameMode.Team,
    });

    const copy = renderHeader(modal).querySelector("copy-button") as
      | (HTMLElement & { lobbyId?: string })
      | null;

    expect(copy?.lobbyId).toBe("ABCD1234");
  });

  it("hides the copy button in a public FFA lobby", () => {
    const modal = lobbyModal({
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
    });

    expect(renderHeader(modal).querySelector("copy-button")).toBeNull();
  });
});

describe("JoinLobbyModal boost button", () => {
  const LOBBY = "ABCD1234";
  const queued = (gameID: string, extra: Record<string, unknown> = {}) => ({
    gameID,
    numClients: 0,
    publicGameType: "ffa",
    ...extra,
  });

  // A joined public FFA lobby waiting at the back of its queue, with the
  // boost priced.
  function boostableModal(lobby: Record<string, unknown> = {}) {
    const modal = new JoinLobbyModal();
    const m = modal as any;
    m.currentLobbyId = LOBBY;
    m.isConnecting = false;
    m.boostPriceHard = 3;
    m.publicQueues = {
      ffa: [queued("front", { startsAt: 5000 }), queued("mid"), queued(LOBBY)],
    };
    m.updateFromLobby({
      gameID: LOBBY,
      serverTime: Date.now(),
      publicGameType: "ffa",
      gameConfig: { gameType: GameType.Public, gameMode: GameMode.FFA },
      clients: [{ clientID: "c1", username: "Alice" }],
      ...lobby,
    });
    return m;
  }

  function renderBoost(m: any): HTMLElement {
    const container = document.createElement("div");
    render(m.renderBoost() as never, container);
    return container;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("shows the lobby's position in its queue", () => {
    const container = document.createElement("div");
    const m = boostableModal();
    expect(m.queuePosition()).toBe(3);
    render(m.renderQueuePosition() as never, container);
    expect(container.querySelector("span")).not.toBeNull();

    // Not listed yet: nothing to show.
    m.publicQueues = { ffa: [queued("front")] };
    expect(m.queuePosition()).toBeNull();
    render(m.renderQueuePosition() as never, container);
    expect(container.children).toHaveLength(0);
  });

  it("lets the queue position, boost and bell wrap under the title", () => {
    // jsdom has no layout, so check the classes that let the row wrap.
    // Without them the cluster stayed on the title's line and pushed the
    // bell off the right edge of a phone screen.
    const m = boostableModal();
    const container = document.createElement("div");
    render(m.renderHeaderSlot() as never, container);
    const bell = container.querySelector("button[aria-pressed]")!;
    const cluster = bell.parentElement!;
    // With both boosters' pills the cluster can be wider than a phone: it
    // shrinks to the row and wraps within itself.
    expect(cluster.classList).not.toContain("shrink-0");
    expect(cluster.classList).toContain("flex-wrap");
    const row = cluster.parentElement!;
    expect(row.classList).toContain("flex-wrap");
    expect(row.classList).toContain("min-w-0");
    expect(row.querySelector("span")?.parentElement).toBe(row);
  });

  it("offers the boost with its price in a waiting public lobby", () => {
    const button = renderBoost(boostableModal()).querySelector("button");
    expect(button?.textContent).toContain("3");
  });

  it.each<[string, (m: any) => void]>([
    ["the catalog has no price", (m) => (m.boostPriceHard = null)],
    ["the lobby is counting down", (m) => (m.lobbyStartAt = Date.now() + 5000)],
    [
      "the lobby is already next",
      (m) =>
        (m.publicQueues = {
          ffa: [queued("front", { startsAt: 5000 }), queued(LOBBY)],
        }),
    ],
    [
      "only boosted lobbies are ahead",
      (m) =>
        (m.publicQueues = {
          ffa: [queued("mid", { boosted: true }), queued(LOBBY)],
        }),
    ],
  ])("hides it when %s", (_, change) => {
    const m = boostableModal();
    change(m);
    expect(renderBoost(m).children).toHaveLength(0);
  });

  it("keeps it for a retry after a charge that failed without an answer", () => {
    const m = boostableModal();
    m.boostRetryHeld = true;
    m.lobbyStartAt = Date.now() + 5000;
    m.publicQueues = { ffa: [queued(LOBBY, { startsAt: 5000 })] };
    expect(renderBoost(m).querySelector("button")).not.toBeNull();
  });

  it("hides it in a private lobby", () => {
    const m = boostableModal({
      publicGameType: undefined,
      gameConfig: { gameType: GameType.Private, gameMode: GameMode.FFA },
    });
    expect(renderBoost(m).children).toHaveLength(0);
  });

  it("shows a boosted lobby as boosted, with no button", () => {
    const container = renderBoost(boostableModal({ boostedBy: "c1" }));
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("span")).not.toBeNull();
  });

  it("announces a boost that happens while in the lobby, once", () => {
    const toasts: string[] = [];
    window.addEventListener("show-message", ((e: CustomEvent) => {
      toasts.push(String(e.detail?.message));
    }) as EventListener);
    const m = boostableModal();
    const update = {
      gameID: LOBBY,
      serverTime: Date.now(),
      publicGameType: "ffa",
      gameConfig: { gameType: GameType.Public, gameMode: GameMode.FFA },
      clients: [{ clientID: "c1", username: "Alice" }],
      boostedBy: "c1",
    };
    m.updateFromLobby(update);
    m.updateFromLobby(update);
    expect(m.boosted).toBe(true);
    expect(toasts).toHaveLength(1);
  });

  it("doesn't announce a lobby that was boosted before joining", () => {
    const toasts: unknown[] = [];
    window.addEventListener("show-message", (e) => toasts.push(e));
    boostableModal({ boostedBy: "c1" });
    expect(toasts).toHaveLength(0);
  });
});

describe("JoinLobbyModal map preview", () => {
  const PREVIEW = "[data-test-map-preview]";
  const SETTINGS = "[data-test-lobby-settings]";

  function renderConfig(config: Record<string, unknown>): HTMLElement {
    const modal = new JoinLobbyModal();
    (modal as unknown as { gameConfig: unknown }).gameConfig = {
      gameMap: GameMapType.World,
      gameType: GameType.Private,
      gameMode: GameMode.FFA,
      difficulty: Difficulty.Easy,
      disabledUnits: [],
      ...config,
    };
    const container = document.createElement("div");
    render(
      (
        modal as unknown as { renderGameConfig(): unknown }
      ).renderGameConfig() as never,
      container,
    );
    return container;
  }

  it("shows the thumbnail of the lobby's map", () => {
    const image = renderConfig({
      gameMap: GameMapType.Africa,
    }).querySelector<HTMLImageElement>(`${PREVIEW} img`);

    expect(image?.getAttribute("src")).toContain("maps/africa/thumbnail.webp");
  });

  // The preview used to be an 80px square with object-cover, which cropped
  // every non-square map (World showed only its central half). It must show
  // the whole map, so it scales to fit instead of filling a fixed box.
  it("fits the whole map instead of cropping it to a fixed square", () => {
    const classes =
      renderConfig({}).querySelector(`${PREVIEW} img`)?.getAttribute("class") ??
      "";

    expect(classes).toContain("object-contain");
    expect(classes).not.toContain("object-cover");
  });

  it("hides itself when the thumbnail fails to load", () => {
    const preview = renderConfig({}).querySelector<HTMLElement>(PREVIEW)!;

    preview.querySelector("img")!.dispatchEvent(new Event("error"));

    expect(preview.style.display).toBe("none");
  });

  // Tags, not one card per setting: a lobby with many settings has to stay
  // readable next to the preview without pushing the player list away.
  it("lists each notable setting as one tag next to the preview", () => {
    const tags = (config: Record<string, unknown>) =>
      renderConfig(config).querySelectorAll(`${SETTINGS} > span`).length;

    expect(tags({ infiniteGold: true, instantBuild: true })).toBe(tags({}) + 2);
  });
});

describe("JoinLobbyModal checkActiveLobby resilience", () => {
  beforeEach(() => {
    ClientEnv.reset();
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "openfront.io",
      instanceId: "test",
      gitCommit: "test",
      serverHost: "blue.openfront.io",
    };
  });

  afterEach(() => {
    delete (window as any).BOOTSTRAP_CONFIG;
    ClientEnv.reset();
    vi.restoreAllMocks();
  });

  it("returns false instead of throwing when /exists fetch throws", async () => {
    const modal = new JoinLobbyModal();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/exists")) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await (modal as any).checkActiveLobby("AbCd1234");
    expect(result).toBe(false);
  });

  it("returns false instead of throwing when resolving the server throws", async () => {
    ClientEnv.reset();
    const modal = new JoinLobbyModal();
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      turnstileSiteKey: "x",
      jwtAudience: "openfront.io",
      instanceId: "test",
      gitCommit: "test",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const gameHttpBaseSpy = vi
      .spyOn(ClientEnv, "gameHttpBase")
      .mockImplementation(() => {
        throw new Error("server resolution failed");
      });

    const result = await (modal as any).checkActiveLobby("AbCd1234");
    expect(result).toBe(false);
    expect(gameHttpBaseSpy).toHaveBeenCalledWith("AbCd1234");
  });

  it("falls through to checkArchivedGame when /exists fetch throws during handleUrlJoin", async () => {
    const modal = new JoinLobbyModal();
    (modal as any).startTrackingLobby = vi.fn();
    (modal as any).checkArchivedGame = vi.fn().mockResolvedValue("success");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/exists")) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await (modal as any).handleUrlJoin("AbCd1234");
    expect((modal as any).checkArchivedGame).toHaveBeenCalledWith("AbCd1234");
  });
});

describe("JoinLobbyModal pasted lobby links", () => {
  const normalize = (input: string): string | null =>
    (new JoinLobbyModal() as any).normalizeLobbyId(input);

  it("takes the id from a Poki invite link", () => {
    expect(
      normalize(
        "https://poki.com/en/preview/8d0149be-4a6f-4eb3-8af0-d7d5ee9c2cc5/58c9e7b0-5432-4117-8f51-62022219c432?gdgameId=AbCd1234",
      ),
    ).toBe("AbCd1234");
    expect(normalize("https://poki.com/en/g/openfront?gdgameId=AbCd1234")).toBe(
      "AbCd1234",
    );
  });

  it("takes the id from a CrazyGames invite link, not its /game/ path", () => {
    expect(
      normalize("https://www.crazygames.com/game/openfront?gameId=AbCd1234"),
    ).toBe("AbCd1234");
  });

  it("still takes the id from our own lobby link and a bare id", () => {
    expect(normalize("https://openfront.io/game/AbCd1234?lobby&s=x1y2z")).toBe(
      "AbCd1234",
    );
    expect(normalize("AbCd1234")).toBe("AbCd1234");
  });
});

describe("JoinLobbyModal lobby_store test", () => {
  const arm = (variant: string) => ({
    key: "lobby_store",
    surface: "ui",
    variant,
    counted: true,
    params: {},
  });

  // The modal open on a joined lobby, its roster in.
  function show(m: any, lobbyId = "ABCD1234") {
    m.isModalOpen = true;
    m.currentLobbyId = lobbyId;
    m.isConnecting = false;
    m.gameConfig = {
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
      gameMap: GameMapType.World,
    };
    m.players = [{ clientID: "c1", username: "Alice" }];
    return m;
  }

  const shownLobby = () => show(new JoinLobbyModal());

  function storeRow(m: any): Element | null {
    const container = document.createElement("div");
    render(m.renderBody() as never, container);
    return container.querySelector("lobby-store-row");
  }

  beforeEach(() => {
    experimentMocks.uiAssignment.mockReset().mockReturnValue(null);
    experimentMocks.recordExposure.mockReset().mockResolvedValue(true);
  });

  it("shows the store row in the treatment, and posts the exposure", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("store_row"));
    const m = shownLobby();
    m.decideStoreArm();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledWith("lobby_store");
    expect(storeRow(m)).not.toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledExactlyOnceWith(
      "lobby_store",
      "ui",
    );
  });

  it("shows no row in control, and still posts the exposure", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("control"));
    const m = shownLobby();
    m.decideStoreArm();
    expect(storeRow(m)).toBeNull();
    expect(experimentMocks.recordExposure).toHaveBeenCalledExactlyOnceWith(
      "lobby_store",
      "ui",
    );
  });

  it("shows no row and posts nothing without an arm", () => {
    const m = shownLobby();
    m.decideStoreArm();
    expect(storeRow(m)).toBeNull();
    expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
  });

  it("shows no row and posts nothing on a game portal, even with an arm", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("store_row"));
    const portal = vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
    try {
      const m = shownLobby();
      m.decideStoreArm();
      expect(storeRow(m)).toBeNull();
      expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
    } finally {
      portal.mockRestore();
    }
  });

  it("waits for the lobby to be on screen", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("store_row"));
    const m = shownLobby();
    m.isConnecting = true;
    m.decideStoreArm();
    m.isConnecting = false;
    m.isModalOpen = false;
    m.decideStoreArm();
    expect(experimentMocks.recordExposure).not.toHaveBeenCalled();
    m.isModalOpen = true;
    m.decideStoreArm();
    expect(experimentMocks.recordExposure).toHaveBeenCalledOnce();
  });

  it("decides once per lobby, and afresh after a close", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("store_row"));
    const m = shownLobby();
    m.decideStoreArm();
    // A group that lands later doesn't change the lobby already shown.
    experimentMocks.uiAssignment.mockReturnValue(arm("control"));
    m.decideStoreArm();
    expect(storeRow(m)).not.toBeNull();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledOnce();

    m.leaveLobbyOnClose = false;
    m.onClose();
    expect(m.showStoreRow).toBe(false);
    show(m);
    m.decideStoreArm();
    expect(storeRow(m)).toBeNull();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledTimes(2);
  });

  it("decides again for the account a portal sign-in brings, once its groups load", () => {
    experimentMocks.uiAssignment.mockReturnValue(arm("store_row"));
    const m = shownLobby();
    m.decideStoreArm();
    expect(storeRow(m)).not.toBeNull();

    // The old account's row goes, and nothing is decided while the new
    // account's groups load (uiAssignment says null then).
    m.onSessionReauth();
    experimentMocks.uiAssignment.mockReturnValue(null);
    m.decideStoreArm();
    expect(storeRow(m)).toBeNull();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledOnce();

    experimentMocks.uiAssignment.mockReturnValue(arm("control"));
    m.onExperimentsChanged();
    m.decideStoreArm();
    expect(storeRow(m)).toBeNull();
    expect(experimentMocks.uiAssignment).toHaveBeenCalledTimes(2);
    // Each account's arm posts its own exposure.
    expect(experimentMocks.recordExposure).toHaveBeenCalledTimes(2);
  });
});

describe("JoinLobbyModal feedback poll", () => {
  it("has its spot before the players, once connected", () => {
    const m = new JoinLobbyModal() as any;
    m.isModalOpen = true;
    m.currentLobbyId = "ABCD1234";
    m.players = [{ clientID: "c1", username: "Alice" }];
    m.gameConfig = {
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
      gameMap: GameMapType.World,
    };
    const draw = () => {
      const container = document.createElement("div");
      render(m.renderBody() as never, container);
      return container;
    };
    m.isConnecting = true;
    expect(draw().querySelector("feedback-poll-spot")).toBeNull();
    m.isConnecting = false;
    const body = draw();
    const spot = body.querySelector('feedback-poll-spot[place="lobby"]')!;
    const players = body.querySelector("lobby-player-view")!;
    expect(
      spot.compareDocumentPosition(players) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("JoinLobbyModal opened from a lobby card", () => {
  const PREVIEW = "[data-test-map-preview]";
  const SPINNER = ".animate-spin";
  const LOBBY = "ABCD1234";

  // What a public lobby card hands over: the config and a head count, but no
  // roster of names.
  const cardInfo = (numClients: number) => ({
    gameID: LOBBY,
    numClients,
    startsAt: Date.now() + 30_000,
    gameConfig: {
      gameMap: GameMapType.Africa,
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
      difficulty: Difficulty.Easy,
      maxPlayers: 20,
      disabledUnits: [],
      infiniteGold: true,
    },
  });

  function openedModal(info?: ReturnType<typeof cardInfo>) {
    const modal = new JoinLobbyModal();
    const m = modal as any;
    m.startLobbyUpdates = vi.fn();
    m.loadNationCount = vi.fn();
    m.startTrackingLobby(LOBBY, info);
    return m;
  }

  function renderBody(m: any): HTMLElement {
    const container = document.createElement("div");
    render(m.renderBody() as never, container);
    return container;
  }

  it("shows the map and settings straight away, with a spinner for the players", () => {
    const body = renderBody(openedModal(cardInfo(7)));

    expect(body.querySelector(`${PREVIEW} img`)?.getAttribute("src")).toContain(
      "maps/africa/thumbnail.webp",
    );
    expect(body.querySelector(SPINNER)).not.toBeNull();
  });

  it("shows the card's player count instead of 0", () => {
    const body = renderBody(openedModal(cardInfo(7)));

    expect(body.textContent).toContain("7/20");
  });

  it("keeps the full spinner when there is no card, as in a URL join", () => {
    const body = renderBody(openedModal());

    expect(body.querySelector(PREVIEW)).toBeNull();
    expect(body.querySelector(SPINNER)).not.toBeNull();
  });

  it("counts seats from the roster, not the card, once the roster arrives", () => {
    const m = openedModal(cardInfo(7));

    m.isConnecting = false;
    m.updateFromLobby({
      ...cardInfo(7),
      clients: [
        { clientID: "c1", username: "Alice" },
        { clientID: "c2", username: "Bob" },
        { clientID: "c3", username: "Watcher", spectator: true },
      ],
    });
    const body = renderBody(m);

    expect(body.textContent).toContain("2/20");
    expect(body.querySelector(SPINNER)).toBeNull();
  });

  // A host-set numeric nation count is only "non-default" relative to the map's
  // nation list. Until that loads, no Nations tag may be shown.
  it("shows no false Nations tag while the map's nation count is unknown", () => {
    const info = cardInfo(7);
    (info.gameConfig as any).nations = 5;
    const m = openedModal(info);

    expect(m.nationCount).toBeNull();
    expect(renderBody(m).textContent).not.toContain(
      translateText("game_settings.nations"),
    );
  });

  it("shows the Nations tag once the count is known and differs", () => {
    const info = cardInfo(7);
    (info.gameConfig as any).nations = 5;
    const m = openedModal(info);

    m.nationCount = 40;

    expect(renderBody(m).textContent).toContain(
      translateText("game_settings.nations"),
    );
  });

  it("does not carry a card's count into the next lobby", () => {
    const m = openedModal(cardInfo(7));

    m.startTrackingLobby("EFGH5678");

    expect(m.previewPlayerCount).toBeNull();
  });
});

describe("JoinLobbyModal clan overflow spectate toggle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function overflowModal(eventBus?: EventBus): JoinLobbyModal {
    const modal = new JoinLobbyModal();
    if (eventBus) {
      modal.eventBus = eventBus;
    }
    (
      modal as unknown as {
        startLobbyUpdates: () => void;
        syncCountdownTimer: () => void;
      }
    ).startLobbyUpdates = vi.fn();
    (
      modal as unknown as { syncCountdownTimer: () => void }
    ).syncCountdownTimer = vi.fn();
    return modal;
  }

  function renderToggle(modal: JoinLobbyModal): HTMLButtonElement[] {
    const container = document.createElement("div");
    render(
      (
        modal as unknown as { renderSpectateToggle(): unknown }
      ).renderSpectateToggle() as never,
      container,
    );
    return Array.from(container.querySelectorAll("button"));
  }

  function deliverLobbyInfo(
    modal: JoinLobbyModal,
    spectator: boolean,
    clanOverflowBlocked: boolean,
  ) {
    (
      modal as unknown as {
        handleLobbyInfo: (event: LobbyInfoEvent) => void;
      }
    ).handleLobbyInfo(
      new LobbyInfoEvent(
        {
          gameID: "AbCd1234",
          serverTime: 1_000,
          clients: [
            {
              clientID: "me000000",
              username: "Me",
              clanTag: "CLAN",
              spectator: spectator || undefined,
            },
          ],
        },
        "me000000",
        [],
        clanOverflowBlocked,
      ),
    );
  }

  function showMessageDetails(spy: MockInstance<Window["dispatchEvent"]>) {
    return spy.mock.calls
      .filter(([event]) => event.type === "show-message")
      .map(
        ([event]) =>
          (
            event as CustomEvent<{
              message: string;
              duration: number;
              color: string;
            }>
          ).detail,
      );
  }

  it("disables Play with tooltip when clanOverflowBlocked is true, keeps Spectate enabled, and re-enables Play on promotion", () => {
    const modal = overflowModal();

    // Voluntary spectator: Play is enabled with no tooltip.
    deliverLobbyInfo(modal, true, false);
    let [playBtn, spectateBtn] = renderToggle(modal);
    expect(playBtn.disabled).toBe(false);
    expect(playBtn.hasAttribute("title")).toBe(false);
    expect(spectateBtn.disabled).toBe(true);

    // Clan-overflow spectator: Play is disabled with the clan-full tooltip,
    // while Spectate stays enabled so the player can opt out.
    deliverLobbyInfo(modal, true, true);
    [playBtn, spectateBtn] = renderToggle(modal);
    expect(playBtn.disabled).toBe(true);
    expect(playBtn.getAttribute("title")).toBeTruthy();
    expect(spectateBtn.disabled).toBe(false);

    // Auto-promoted back to player: Play is active (disabled), Spectate enabled, no tooltip.
    deliverLobbyInfo(modal, false, false);
    [playBtn, spectateBtn] = renderToggle(modal);
    expect(playBtn.disabled).toBe(true);
    expect(playBtn.hasAttribute("title")).toBe(false);
    expect(spectateBtn.disabled).toBe(false);
  });

  it("emits SendSpectateEvent(true) when clicking Spectate while clanOverflowBlocked is true", () => {
    const eventBus = new EventBus();
    const emitted: SendSpectateEvent[] = [];
    eventBus.on(SendSpectateEvent, (e) => emitted.push(e));
    const modal = overflowModal(eventBus);

    deliverLobbyInfo(modal, true, true);
    const [, spectateBtn] = renderToggle(modal);
    expect(spectateBtn.disabled).toBe(false);

    spectateBtn.click();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].spectator).toBe(true);
  });

  it("shows the clan full red toast once on initial join into clan_overflow and ignores periodic broadcasts", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const modal = overflowModal();
    (
      modal as unknown as { startTrackingLobby: (id: string) => void }
    ).startTrackingLobby("AbCd1234");

    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, true, true);

    expect(showMessageDetails(dispatchSpy)).toEqual([
      {
        message: translateText("private_lobby.clan_team_full"),
        duration: 3000,
        color: "red",
      },
    ]);
  });

  it("shows the clan full red toast once when an active player is demoted to clan_overflow", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const modal = overflowModal();

    deliverLobbyInfo(modal, false, false);
    expect(showMessageDetails(dispatchSpy)).toHaveLength(0);

    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, true, true);

    expect(showMessageDetails(dispatchSpy)).toEqual([
      {
        message: translateText("private_lobby.clan_team_full"),
        duration: 3000,
        color: "red",
      },
    ]);
  });

  it("shows the clan full red toast once when a voluntary spectator clicks Play and bounces into clan_overflow", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const eventBus = new EventBus();
    const emitted: SendSpectateEvent[] = [];
    eventBus.on(SendSpectateEvent, (e) => emitted.push(e));
    const modal = overflowModal(eventBus);

    deliverLobbyInfo(modal, true, false);
    const [playBtn] = renderToggle(modal);
    playBtn.click();
    expect(emitted.map((e) => e.spectator)).toEqual([false]);

    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, true, true);

    expect(showMessageDetails(dispatchSpy)).toEqual([
      {
        message: translateText("private_lobby.clan_team_full"),
        duration: 3000,
        color: "red",
      },
    ]);
  });

  it("clears pendingPlayAttempt when a Play attempt stays voluntary spectator without overflow", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const eventBus = new EventBus();
    const modal = overflowModal(eventBus);

    deliverLobbyInfo(modal, true, false);
    const [playBtn] = renderToggle(modal);
    playBtn.click();
    expect(
      (modal as unknown as { pendingPlayAttempt: boolean }).pendingPlayAttempt,
    ).toBe(true);

    // Rejected for another reason (e.g. full lobby / prestart): still clears flag.
    deliverLobbyInfo(modal, true, false);
    expect(
      (modal as unknown as { pendingPlayAttempt: boolean }).pendingPlayAttempt,
    ).toBe(false);
    expect(showMessageDetails(dispatchSpy)).toHaveLength(0);
  });

  it("re-arms the clan full toast after promotion or voluntary opt-out when forced back later", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const eventBus = new EventBus();
    const modal = overflowModal(eventBus);

    // Forced in initially -> red toast #1
    deliverLobbyInfo(modal, true, true);
    expect(
      showMessageDetails(dispatchSpy).filter((m) => m.color === "red"),
    ).toHaveLength(1);

    // Promoted back to player -> green toast, then forced back into overflow -> red toast #2
    deliverLobbyInfo(modal, false, false);
    deliverLobbyInfo(modal, true, true);
    expect(
      showMessageDetails(dispatchSpy).filter((m) => m.color === "red"),
    ).toHaveLength(2);

    // Opt out to voluntary spectator, click Play, bounce back -> red toast #3
    const [, spectateBtn] = renderToggle(modal);
    spectateBtn.click();
    deliverLobbyInfo(modal, true, false);
    const [playBtn] = renderToggle(modal);
    playBtn.click();
    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, true, true);

    expect(
      showMessageDetails(dispatchSpy).filter((m) => m.color === "red"),
    ).toHaveLength(3);
  });

  it("shows a green promotion toast only when autofilled from clan_overflow into Players", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const modal = overflowModal();

    // Wait in clan_overflow -> green toast once promoted to active player.
    deliverLobbyInfo(modal, true, true);
    deliverLobbyInfo(modal, false, false);
    expect(showMessageDetails(dispatchSpy)).toEqual([
      {
        message: translateText("private_lobby.clan_team_full"),
        duration: 3000,
        color: "red",
      },
      {
        message: translateText("private_lobby.clan_team_promoted"),
        duration: 3000,
        color: "green",
      },
    ]);

    // Subsequent seated broadcasts do not re-fire the green toast.
    deliverLobbyInfo(modal, false, false);
    expect(showMessageDetails(dispatchSpy)).toHaveLength(2);
  });

  it("does not show the promotion toast on voluntary Spectate click or normal Play switch", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const eventBus = new EventBus();
    const modal = overflowModal(eventBus);

    // Overflow spectator clicks Spectate -> stays spectator with overflow cleared -> no green toast.
    deliverLobbyInfo(modal, true, true);
    const [, spectateBtn] = renderToggle(modal);
    spectateBtn.click();
    deliverLobbyInfo(modal, true, false);
    expect(
      showMessageDetails(dispatchSpy).filter((m) => m.color === "green"),
    ).toHaveLength(0);

    // Normal voluntary spectator clicks Play -> seated -> no promotion toast.
    const [playBtn] = renderToggle(modal);
    playBtn.click();
    deliverLobbyInfo(modal, false, false);
    expect(
      showMessageDetails(dispatchSpy).filter((m) => m.color === "green"),
    ).toHaveLength(0);
  });
});

describe("JoinLobbyModal XP booster pill", () => {
  const active = (id: string, kind: string, chargesLeft = 3) => ({
    id,
    kind,
    multiplierPermille: 2000,
    chargesTotal: 3,
    chargesLeft,
    state: "active",
    source: "steam_dlc",
    grantedAt: 0,
    activatedAt: 1,
  });

  function pills(boosters: unknown[]) {
    const modal = new JoinLobbyModal();
    (modal as any).applyUserMe({ player: { xpBoosters: boosters } });
    (modal as any).scheduledQueue = [];
    (modal as any).isConnecting = false;
    const host = document.createElement("div");
    render((modal as any).renderXpBooster(), host);
    return host;
  }

  it("shows a pill for each kind running, Caps counting wins", () => {
    const host = pills([active("c", "caps", 2), active("a", "xp")]);
    const xp = host.querySelector("[data-lobby-xp-booster='xp']")!;
    const caps = host.querySelector("[data-lobby-xp-booster='caps']")!;
    expect(xp.textContent).toBe("xp_booster.lobby_badge");
    expect(caps.textContent).toBe("xp_booster.lobby_badge_caps");
    expect(caps.getAttribute("title")).toBe(
      translateText("xp_booster.lobby_tooltip_caps"),
    );
    expect(caps.className).toContain("text-amber-300");
    // XP first, whatever order the list came in.
    expect(host.querySelector("[data-lobby-xp-booster]")).toBe(xp);
  });

  it("shows no pill for a queued booster or a kind it doesn't know", () => {
    const host = pills([
      { ...active("q", "caps"), state: "queued" },
      active("g", "gold"),
    ]);
    expect(host.querySelector("[data-lobby-xp-booster]")).toBeNull();
  });

  it("uses the brand blues, with no lime", () => {
    const host = pills([active("a", "xp")]);
    const pill = host.querySelector("[data-lobby-xp-booster]")!;
    expect(pill.className).toContain("text-aquarius");
    expect(pill.className).toContain("border-malibu-blue/40");
    expect(pill.className).not.toContain("lime");
  });
});

describe("JoinLobbyModal.checkActiveLobby archived games", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns false and does not join live when the server reports archived: true", async () => {
    const modal = new JoinLobbyModal();
    const joinEvents: Event[] = [];
    modal.addEventListener("join-lobby", (e) => joinEvents.push(e));
    vi.spyOn(ClientEnv, "gameHttpBase").mockReturnValue(
      "https://s1.openfront.io",
    );
    vi.spyOn(ClientEnv, "gameWorkerPath").mockReturnValue("w0");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ exists: true, archived: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const active = await (modal as any).checkActiveLobby("AbCd1234", true);
    expect(active).toBe(false);
    expect(joinEvents).toHaveLength(0);
  });

  it("joins live when the server reports exists: true without archived", async () => {
    const modal = new JoinLobbyModal();
    const joinEvents: Event[] = [];
    modal.addEventListener("join-lobby", (e) => joinEvents.push(e));
    vi.spyOn(ClientEnv, "gameHttpBase").mockReturnValue(
      "https://s1.openfront.io",
    );
    vi.spyOn(ClientEnv, "gameWorkerPath").mockReturnValue("w0");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ exists: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const active = await (modal as any).checkActiveLobby("AbCd1234", true);
    expect(active).toBe(true);
    expect(joinEvents).toHaveLength(1);
  });
});
