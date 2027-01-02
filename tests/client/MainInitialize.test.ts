/**
 * First harness that imports src/client/Main.ts for real. Main bootstraps at
 * module scope (`new Client().initialize()`), so the DOM (built from the real
 * index.html body) and every global it dereferences must exist BEFORE the
 * dynamic import in beforeAll. All tests share that one boot: custom elements
 * cannot be re-defined in the file's single jsdom, so a second import of Main
 * (after vi.resetModules) would throw on the first `customElements.define`.
 */
import { EventBus } from "@openfront/shared/EventBus";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ClientEnv } from "../../src/client/ClientEnv";
import type { DesktopSessionState } from "../../src/client/DesktopShell";
import { GameModeSelector } from "../../src/client/GameModeSelector";
import { loadModal } from "../../src/client/LazyModals";
import { SendKickPlayerIntentEvent } from "../../src/client/LobbyEvents";
import { capturePagePin } from "../../src/client/PagePin";
import { translateText } from "../../src/client/Utils";

const mocks = vi.hoisted(() => ({
  userAuth: vi.fn(async (): Promise<unknown> => false),
  retrySteamSignIn: vi.fn(async (): Promise<unknown> => false),
  reauthAfterPortalChange: vi.fn(async (): Promise<unknown> => false),
  getDesktopSessionState: vi.fn((): DesktopSessionState => ({
    status: "unknown",
  })),
  getUserMe: vi.fn(async (): Promise<unknown> => false),
  invalidateUserMe: vi.fn(),
  joinLobby: vi.fn(),
}));

// Auth is imported by half the component tree; keep the real module and only
// take over the four functions Main's auth flow calls.
vi.mock("../../src/client/Auth", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    userAuth: mocks.userAuth,
    retrySteamSignIn: mocks.retrySteamSignIn,
    reauthAfterPortalChange: mocks.reauthAfterPortalChange,
    getDesktopSessionState: mocks.getDesktopSessionState,
  };
});

// Same story for Api: <username-input> calls getUserMe from
// connectedCallback, which runs while Main's import is still executing.
vi.mock("../../src/client/Api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getUserMe: mocks.getUserMe,
    invalidateUserMe: mocks.invalidateUserMe,
  };
});

// Deterministic "version element not found" (Main.ts line 411) regardless of
// whether the Lit nav bars have rendered their version spans yet.
vi.mock("../../src/client/GameVersion", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, renderNavVersion: () => 0 };
});

// Main is the only importer. Stubbing it keeps onUserMe's boot-interrupt tail
// deterministic (no confirm dialogs, no reward popups).
vi.mock("../../src/client/BootInterrupts", () => ({
  bootInterruptsAllowed: () => false,
  CLAIM_PROMPT_KEY: "claim-prompt-store",
  claimPromptDue: () => false,
  claimPromptStringsReady: () => false,
  steamGrantStringsReady: () => false,
  reportThanksStringsReady: () => false,
  promotionsPromptDueThisLaunch: () => false,
  reportThanksDueThisLaunch: () => false,
  giftEndingStringsReady: () => false,
  renewalPushedStringsReady: () => false,
  renewalPushedDueThisLaunch: () => false,
  renewalPushedOf: () => null,
  joinOwnsInFlightFlag: () => true,
  lapseShownAfterDispatch: (
    _resp: unknown,
    _marker: unknown,
    dispatch: () => void,
  ) => {
    dispatch();
    return false;
  },
  nextBootInterrupt: () => null,
  nextBootInterruptResolvingSkinDrop: async () => ({
    interrupt: null,
    steamSkinDrop: null,
  }),
  parseClaimPromptStore: () => ({}),
  runBootInterrupt: async () => {},
}));

// Injects a third-party script and polls; nothing under test needs it.
vi.mock("../../src/client/Admiral", () => ({
  loadAdmiral: vi.fn(),
  onAdmiralMeasured: vi.fn(),
}));

// adGatekeeper.start() would install a poll interval and DOM bait.
// HomepagePromos (also in Main's graph) reads canShowAds and nothing else.
vi.mock("../../src/client/AdGatekeeper", () => ({
  adGatekeeper: {
    seed: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    canShowAds: false,
    whenClear: () => () => {},
    subscribe: () => () => {},
  },
}));

// Cuts the whole Pixi/WebGL/worker/audio in-game graph out of the import.
// Transport/LocalServer only take the LobbyConfig *type* from this module,
// so a value-only stub is safe.
vi.mock("../../src/client/ClientGameRunner", () => ({
  joinLobby: mocks.joinLobby,
}));

// The viewer pulls in the WebGL renderer. A bare element is enough to see
// that Main opened it, and for which game.
vi.mock("../../src/client/replay/ReplayViewer", () => {
  class ReplayViewer extends HTMLElement {
    gameID = "";
  }
  customElements.define("replay-viewer", ReplayViewer);
  return { ReplayViewer };
});

function userMeFixture(): unknown {
  return {
    user: { email: "player@example.com" },
    player: {
      publicId: "public-id-1",
      usernameStatus: "claimed",
      usernameBase: "RyanTheGreat",
      username: "RyanTheGreat",
      usernameClaimExpiresAt: null,
      nextUsernameChangeAt: null,
      rewards: [],
      // SinglePlayerModal's userMeResponse listener dereferences this.
      achievements: { singleplayerMap: [] },
    },
  };
}

describe("Client.initialize() booted from Main.ts module scope", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    // ClientEnv.get() throws without the four environment values. Nothing
    // here names a server beyond the worker count, and no instanceId at all:
    // a static page carries none (multi-server v2), and initialize() must
    // boot from one that does not.
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "dev",
      numWorkers: 2,
      turnstileSiteKey: "test-site-key",
      jwtAudience: "localhost",
      gitCommit: "DEV",
    };

    // Without this the Turnstile prefetch polls for 10s and then rejects a
    // stored promise nothing catches.
    (window as any).turnstile = {
      render: () => "widget-1",
      execute: (
        _widgetId: string,
        opts: { callback: (token: string) => void },
      ) => opts.callback("turnstile-test-token"),
      remove: () => {},
    };

    // jsdom has neither FontFace nor document.fonts.
    vi.stubGlobal(
      "FontFace",
      class {
        load() {
          return Promise.resolve(this);
        }
      },
    );
    Object.defineProperty(document, "fonts", {
      value: { add: () => {} },
      configurable: true,
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
    // Components in Main's graph fire fetches from connectedCallback; answer
    // them all with a failure they already handle instead of real sockets.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 500,
        statusText: "Server Error",
        headers: new Map<string, string>(),
        json: async () => ({}),
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      })),
    );

    // Real markup, so every unguarded getElementById/querySelector in
    // initialize() (store modal, help modal, turnstile container, ...) finds
    // the element it dereferences. Scripts hold EJS placeholders — drop them.
    const html = fs.readFileSync(
      path.resolve(__dirname, "../../index.html"),
      "utf8",
    );
    const parsed = new DOMParser().parseFromString(html, "text/html");
    parsed.querySelectorAll("script").forEach((s) => s.remove());
    const bodyInner = parsed.body.innerHTML;
    // A guaranteed-first <username-input> so Client.initialize() captures an
    // element we can stub canPlay() on (play-page renders its own copy async,
    // maybe, later — document order keeps ours the querySelector result).
    document.body.innerHTML = `<username-input></username-input>${bodyInner}`;

    localStorage.setItem(
      "achievements.pushed",
      JSON.stringify({ playerId: "p1", names: ["win_ffa"] }),
    );

    // Boot's userAuth() is held open until the lobby click below has run:
    // on Poki it waits seconds on the SDK, and the menu is up meanwhile.
    let releaseBootAuth: () => void = () => {};
    const bootAuth = new Promise<void>((resolve) => {
      releaseBootAuth = resolve;
    });
    mocks.userAuth.mockImplementation(async () => {
      await bootAuth;
      return false;
    });

    // The import runs bootstrap: component registration, element upgrades,
    // then `new Client().initialize()`.
    await import("../../src/client/Main");

    if (document.readyState === "loading") {
      document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    }

    await vi.waitFor(() => expect(mocks.userAuth).toHaveBeenCalled());
    await joinPublicLobbyDuringBootAuth();
    releaseBootAuth();
    mocks.userAuth.mockImplementation(async () => false);

    // After `await userAuth()` resolves, the remainder of initialize() is
    // synchronous — one flush after the call is observed means the hashchange
    // listener, join-lobby listener and slider wiring are all in place.
    await new Promise((resolve) => setTimeout(resolve, 25));
    // Let that join land, then leave it so the tests below start in the menu.
    await vi.waitFor(() => expect(mocks.joinLobby).toHaveBeenCalled());
    document.dispatchEvent(new CustomEvent("leave-lobby", { bubbles: true }));
    mocks.joinLobby.mockClear();
  }, 20_000);

  let joinModalOpenedDuringBootAuth = false;

  async function joinPublicLobbyDuringBootAuth(): Promise<void> {
    const input = document.querySelector("username-input") as unknown as {
      canPlay: () => boolean;
    };
    const canPlay = input.canPlay;
    input.canPlay = () => true;
    await loadModal("join-lobby-modal");
    const joinModal = document.querySelector("join-lobby-modal") as unknown as {
      open: (args?: Record<string, unknown>) => void;
    };
    const open = vi.spyOn(joinModal, "open").mockImplementation(() => {});
    mocks.joinLobby.mockReturnValueOnce({
      prestart: new Promise<void>(() => {}),
      join: new Promise<void>(() => {}),
      stop: () => true,
    });
    try {
      document.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: { gameID: "AbCd1234", source: "public" },
          bubbles: true,
        }),
      );
      await vi.waitFor(() => expect(open).toHaveBeenCalled(), {
        timeout: 2000,
      });
      joinModalOpenedDuringBootAuth = true;
    } catch {
      joinModalOpenedDuringBootAuth = false;
    } finally {
      open.mockRestore();
      input.canPlay = canPlay;
    }
  }

  it("opens the join modal for a lobby clicked while boot waits on auth", () => {
    expect(joinModalOpenedDuringBootAuth).toBe(true);
  });

  // Returning to page-play schedules Main's 50ms store refresh. Let it run
  // before jsdom is torn down, or it throws "customElements is not defined"
  // as an unhandled error that fails the whole run.
  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  it("runs the signed-out boot: onUserMe(false) and the missing-version warn", () => {
    // renderNavVersion() === 0 branch (line 411).
    expect(warnSpy).toHaveBeenCalledWith("Game version element not found");
    // userAuth() === false → onUserMe(false) (line 735), which flips the ad
    // entitlement on for a signed-out web player.
    expect(window.adsEnabled).toBe(true);
  });

  it("clears the stale achievements.pushed record", () => {
    expect(localStorage.getItem("achievements.pushed")).toBeNull();
  });

  it("starts the menu audio once its chunk loads", async () => {
    // Its own chunk, so the page doesn't wait on howler.
    const { audioMixer } = await import("../../src/client/sound/AudioMixer");
    await vi.waitFor(() => expect(audioMixer()).not.toBeNull());
  });

  it("hands the lobby modals the event bus before a loader can open them", async () => {
    const seen: unknown[] = [];
    for (const tag of ["host-lobby-modal", "join-lobby-modal"]) {
      await loadModal(tag);
      // Read as soon as loadModal settles: what an opener would find.
      seen.push(
        (document.querySelector(tag) as unknown as { eventBus: unknown })
          .eventBus,
      );
    }
    expect(seen.every((bus) => bus instanceof EventBus)).toBe(true);
  });

  it("routes a hashchange through onHashUpdate", async () => {
    // It loads on demand; until it has, there's nothing to close.
    await loadModal("join-lobby-modal");
    const joinModal = document.querySelector("join-lobby-modal") as unknown as {
      close: () => void;
    };
    const closeSpy = vi.spyOn(joinModal, "close").mockImplementation(() => {});
    window.dispatchEvent(new Event("hashchange"));
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalled());
    closeSpy.mockRestore();
  });

  it("does not close the lobby when navigating back from a router modal (popstate and hashchange)", async () => {
    await loadModal("join-lobby-modal");
    await loadModal("news-modal");
    const newsModal = document.querySelector("news-modal") as unknown as {
      close: () => void;
    };
    const newsCloseSpy = vi.spyOn(newsModal, "close");
    const joinModal = document.querySelector("join-lobby-modal") as unknown as {
      close: () => void;
    };
    const joinCloseSpy = vi
      .spyOn(joinModal, "close")
      .mockImplementation(() => {});

    window.location.hash = "#modal=news";
    window.dispatchEvent(new Event("hashchange"));

    history.replaceState(null, "", window.location.pathname);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new Event("hashchange"));

    expect(newsCloseSpy).toHaveBeenCalled();
    expect(joinCloseSpy).not.toHaveBeenCalled();
    joinCloseSpy.mockRestore();
    newsCloseSpy.mockRestore();
  });

  it("closes the join modal when navigating back to root without a modal", async () => {
    await loadModal("join-lobby-modal");
    const joinModal = document.querySelector("join-lobby-modal") as unknown as {
      close: () => void;
    };
    const closeSpy = vi.spyOn(joinModal, "close").mockImplementation(() => {});

    history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));

    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalled());
    closeSpy.mockRestore();
  });

  it("reads the join-lobby detail and stops at the username gate", async () => {
    const input = document.querySelector("username-input") as unknown as {
      canPlay: () => boolean;
    };
    const canPlay = vi.fn(() => false);
    input.canPlay = canPlay;
    logSpy.mockClear();
    const event = new CustomEvent("join-lobby", {
      detail: { gameID: "AbCd1234" },
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    await vi.waitFor(() => expect(canPlay).toHaveBeenCalled());
    expect(event.defaultPrevented).toBe(true);
    // Early return before the "joining lobby" log — nothing joined.
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("joining lobby"),
    );
    expect(mocks.joinLobby).not.toHaveBeenCalled();
  });

  it("forwards a kick-player DOM event to the game event bus", () => {
    const emitSpy = vi.spyOn(EventBus.prototype, "emit");
    document.dispatchEvent(
      new CustomEvent("kick-player", {
        detail: { target: "c0000002" },
        bubbles: true,
      }),
    );
    expect(
      emitSpy.mock.calls.some(
        ([e]) =>
          e instanceof SendKickPlayerIntentEvent && e.target === "c0000002",
      ),
    ).toBe(true);
    emitSpy.mockRestore();
  });

  // Multi-server v2, and the two halves of the rule in one test. The in-game
  // `?live` entry is this tab's OWN URL, so on a page pinned under
  // /v/<commit>/ it carries that prefix: an F5 must reload the bundle this
  // page is running, not hand a mid-game player `latest`. The share rewrite
  // is the opposite -- it is what people copy out of the address bar, so it
  // stays version-free and the recipient is routed by the game's own server.
  //
  // Driven end-to-end through the real join path: the share rewrite
  // (updateJoinUrlForShare) runs before userAuth(), the `?live` entry when
  // the join handle resolves.
  it("pins the in-game URL but not the share URL on a /v/<commit>/ page", async () => {
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      value: {
        href: "http://localhost:3000/v/5ccc50a7/",
        origin: "http://localhost:3000",
        host: "localhost:3000",
        hostname: "localhost",
        pathname: "/v/5ccc50a7/",
        search: "",
        hash: "",
      },
      writable: true,
      configurable: true,
    });
    // Client.initialize() takes the pin as its very first act (PagePin.ts),
    // and this suite boots Main once in beforeAll, before the stub above.
    // Re-taking it here is what a genuinely pinned document would have done
    // -- and it is the whole point: from here on the answer no longer moves
    // when the share rewrite takes the prefix out of the address bar.
    capturePagePin();
    const replaceSpy = vi
      .spyOn(history, "replaceState")
      .mockImplementation(() => {});
    const pushSpy = vi.spyOn(history, "pushState").mockImplementation(() => {});
    let resolveJoin: () => void = () => {};
    mocks.joinLobby.mockReturnValueOnce({
      // Never resolves: the prestart branch is a different story, and this
      // test is about the two URL writes.
      prestart: new Promise<void>(() => {}),
      join: new Promise<void>((resolve) => {
        resolveJoin = resolve;
      }),
      stop: () => true,
    });
    const input = document.querySelector("username-input") as unknown as {
      canPlay: () => boolean;
    };
    input.canPlay = () => true;

    try {
      document.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: { gameID: "dAbCd12345", source: "private" },
          bubbles: true,
        }),
      );

      // The share-URL rewrite is deliberately NOT pinned: it is the URL
      // people copy out of the address bar, and a recipient must be routed
      // to the game's own version when they open it, not to this page's.
      await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalled());
      const calls = replaceSpy.mock.calls;
      const rewritten = calls[calls.length - 1][2] as string;
      // Shape-matched rather than just "not pinned", so this cannot pass by
      // catching some other replaceState.
      expect(rewritten).toMatch(
        /^(\/streamer-mode|\/(w\d+\/)?game\/dAbCd12345)$/,
      );

      // And the in-game entry once the join lands.
      await vi.waitFor(() => expect(mocks.joinLobby).toHaveBeenCalled());
      resolveJoin();
      await vi.waitFor(() =>
        expect(
          pushSpy.mock.calls.some((c) =>
            (c[2] as string)?.startsWith("/v/5ccc50a7/"),
          ),
        ).toBe(true),
      );
    } finally {
      replaceSpy.mockRestore();
      pushSpy.mockRestore();
      Object.defineProperty(window, "location", {
        value: realLocation,
        writable: true,
        configurable: true,
      });
    }
  }, 15_000);

  it("logs the player id when a retry lands a signed-in userMe", async () => {
    mocks.retrySteamSignIn.mockResolvedValueOnce({
      jwt: "jwt",
      claims: {},
    });
    mocks.getUserMe.mockResolvedValueOnce(userMeFixture());
    document.dispatchEvent(new CustomEvent("desktop-session-retry"));
    await vi.waitFor(() =>
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining("Your player ID is public-id-1"),
      ),
    );
  });

  it("keeps a session that is already signed in and only loads its profile", async () => {
    mocks.retrySteamSignIn.mockClear();
    mocks.getUserMe.mockClear();
    mocks.getDesktopSessionState.mockReturnValueOnce({ status: "signed-in" });
    mocks.userAuth.mockResolvedValueOnce({ jwt: "jwt", claims: {} });
    document.dispatchEvent(new CustomEvent("desktop-session-retry"));
    await vi.waitFor(() => expect(mocks.getUserMe).toHaveBeenCalled());
    expect(mocks.retrySteamSignIn).not.toHaveBeenCalled();
  });

  /**
   * OPE-439. The entry-point components dim their own buttons, but every join
   * -- matchmaking's, a deep link, the host/join modals -- funnels through
   * handleJoinLobby without passing one, so the funnel gate is the only thing
   * that covers them. This is a WEB boot (no openfrontDesktop), which is
   * precisely what the pre-existing desktop gate could not cover.
   *
   * Driven through the real ServerList module: the reachability the funnel
   * reads has to be the one the heartbeat actually produces.
   */
  describe("the join funnel lets joins through while the server-list API is unreachable", () => {
    let ServerList: typeof import("../../src/client/ServerList");
    let messages: string[];
    let onMessage: EventListener;

    /**
     * Replaces the fetch stub and drives the module to the state named.
     *
     * An outage takes TWO unanswered attempts to confirm, and only the
     * confirmed signal gates -- so reaching the state under test means making
     * both, which the manual retry does without waiting out the heartbeat's
     * retry interval.
     */
    async function settleReachability(reachable: boolean): Promise<void> {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (!reachable) throw new TypeError("network down");
          return {
            ok: false,
            status: 404,
            statusText: "Not Found",
            headers: new Map<string, string>(),
            json: async () => ({}),
            text: async () => "",
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }),
      );
      ServerList.resetServerList();
      await ServerList.ensureServerList();
      if (!reachable) await ServerList.retryServerList();
      expect(ServerList.backendUnreachableConfirmed()).toBe(!reachable);
    }

    beforeAll(async () => {
      ServerList = await import("../../src/client/ServerList");
      // The pinned-page test above joins once and leaves the call on the
      // mock; every join-count claim below counts from zero.
      mocks.joinLobby.mockClear();
      // Test 3 above left the username gate closed; every join below has to
      // get past it to reach the gate under test.
      const input = document.querySelector("username-input") as unknown as {
        canPlay: () => boolean;
      };
      input.canPlay = () => true;
      messages = [];
      onMessage = (e: Event) => {
        messages.push((e as CustomEvent).detail?.message);
      };
      window.addEventListener("show-message", onMessage);
    });

    afterAll(() => {
      window.removeEventListener("show-message", onMessage);
      ServerList.resetServerList();
    });

    /**
     * The matchmaking modal's close() is the teardown its Back button uses:
     * it shuts the queue socket and clears the watchdog. The funnel reaches
     * for it only when it refuses a matchmade join, so it is also the
     * sharpest witness that an outage does NOT refuse -- if the funnel had
     * gated here, a queued player would have been dropped out of the queue.
     *
     * Spied rather than driven for real: opening the modal for real would
     * open a queue WebSocket, and the claim under test is only whether any
     * join reaches close().
     */
    async function spyOnMatchmakingModal(): Promise<{
      close: ReturnType<typeof vi.spyOn>;
      restore: () => void;
    }> {
      // It loads on demand; spy on the loaded one.
      await loadModal("matchmaking-modal");
      const modal = document.querySelector("matchmaking-modal") as unknown as {
        isOpen: () => boolean;
        close: () => void;
      };
      expect(modal).not.toBeNull();
      const isOpen = vi.spyOn(modal, "isOpen").mockReturnValue(true);
      const close = vi.spyOn(modal, "close").mockImplementation(() => {});
      return {
        close,
        restore: () => {
          close.mockRestore();
          isOpen.mockRestore();
        },
      };
    }

    /** The shape handleJoinLobby expects back; neither promise settles. */
    function stubJoinLobbyReturn(): void {
      mocks.joinLobby.mockReturnValue({
        prestart: new Promise(() => {}),
        join: new Promise(() => {}),
        stop: vi.fn(),
      });
    }

    // OPE-439. A confirmed outage means the SERVER-LIST API has missed two
    // heartbeats -- it says nothing about the game server this join is
    // headed for, which the dispatching source has already reached. The
    // sharpest case is this one: a player mid-game reloads during a
    // list-API blip, JoinLobbyModal.checkActiveLobby reads `exists` from the
    // game's own server, and refusing here would close the join modal,
    // leave the lobby and reset the URL -- ejecting them from a game that
    // was confirmed live moments earlier.
    it("joins a private game the source already confirmed, outage and all", async () => {
      await settleReachability(false);
      logSpy.mockClear();
      messages.length = 0;
      mocks.joinLobby.mockClear();
      stubJoinLobbyReturn();
      const matchmaking = await spyOnMatchmakingModal();

      try {
        document.dispatchEvent(
          new CustomEvent("join-lobby", {
            detail: { gameID: "AbCd1234", source: "private" },
            bubbles: true,
          }),
        );

        // The far edge of the funnel, not the "joining lobby" log: that log
        // is written BEFORE handleJoinLobby awaits userAuth, the username
        // seed and the cosmetics refs, so a regression in that tail would
        // leave a log assertion passing over a join that never happened.
        await vi.waitFor(() =>
          expect(mocks.joinLobby).toHaveBeenCalledTimes(1),
        );
        // ...and with the lobby that was dispatched, not some other one.
        expect(mocks.joinLobby.mock.calls[0][1].gameID).toBe("AbCd1234");
        // No toast either: the funnel refuses nothing, so it has nothing to
        // report. The dimmed buttons and the status bar still carry the
        // outage, and a refused BUTTON press still says why -- that half is
        // covered in ReachabilityGating.
        expect(messages).not.toContain(
          translateText("common.backend_unreachable"),
        );
        // And nothing tore down the queue behind a player's back.
        expect(matchmaking.close).not.toHaveBeenCalled();
      } finally {
        matchmaking.restore();
      }
    });

    it("does not cancel a live matchmaking queue during an outage", async () => {
      // The same claim on the source that owns that modal: a matchmade join
      // arriving during an outage is joined, not refused, so the queue
      // teardown never runs.
      await settleReachability(false);
      messages.length = 0;
      mocks.joinLobby.mockClear();
      stubJoinLobbyReturn();
      const matchmaking = await spyOnMatchmakingModal();

      try {
        document.dispatchEvent(
          new CustomEvent("join-lobby", {
            detail: { gameID: "AbCd1234", source: "matchmaking" },
            bubbles: true,
          }),
        );

        await vi.waitFor(() =>
          expect(mocks.joinLobby).toHaveBeenCalledTimes(1),
        );
        expect(matchmaking.close).not.toHaveBeenCalled();
        expect(messages).not.toContain(
          translateText("common.backend_unreachable"),
        );
      } finally {
        matchmaking.restore();
      }
    });

    it("lets the same join through once the backend answers", async () => {
      // The control. Without it a join refused for any unrelated reason --
      // the username gate, a listener that never ran -- would make the cases
      // above vacuous, since they too assert a join that goes through.
      await settleReachability(true);
      logSpy.mockClear();
      messages.length = 0;
      mocks.joinLobby.mockClear();
      stubJoinLobbyReturn();

      document.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: { gameID: "AbCd1234", source: "matchmaking" },
          bubbles: true,
        }),
      );

      // The far edge of the funnel, not the "joining lobby" log: that log is
      // written BEFORE handleJoinLobby awaits userAuth, the username seed and
      // the cosmetics refs, so a regression anywhere in that tail would leave
      // the log assertion passing over a join that never happened. joinLobby
      // is the call that actually starts one.
      await vi.waitFor(() => expect(mocks.joinLobby).toHaveBeenCalledTimes(1));
      // ...and with the lobby that was dispatched, not some other one.
      expect(mocks.joinLobby.mock.calls[0][1].gameID).toBe("AbCd1234");
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining("joining lobby"),
      );
      expect(messages).not.toContain(
        translateText("common.backend_unreachable"),
      );
    });
  });

  it("keeps the root pathname for singleplayer games without rewriting to /game/<id>", async () => {
    mocks.joinLobby.mockClear();
    let resolveJoin = () => {};
    mocks.joinLobby.mockReturnValueOnce({
      prestart: new Promise<void>(() => {}),
      join: new Promise<void>((r) => {
        resolveJoin = r;
      }),
      stop: () => true,
    });
    (document.querySelector("username-input") as any).canPlay = () => true;
    try {
      history.replaceState(null, "", "/");
      document.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: { gameID: "sp12345", source: "singleplayer" },
          bubbles: true,
        }),
      );
      await vi.waitFor(() => expect(mocks.joinLobby).toHaveBeenCalled());
      resolveJoin();
      await vi.waitFor(() => expect(window.location.pathname).toBe("/"));
      expect(window.location.href).not.toMatch(/game\/sp12345/);
    } finally {
      document.dispatchEvent(new CustomEvent("leave-lobby"));
    }
  });

  it("ignores the replay viewer hash while a game is running", async () => {
    mocks.joinLobby.mockClear();
    let resolveJoin: () => void = () => {};
    mocks.joinLobby.mockReturnValueOnce({
      prestart: new Promise<void>(() => {}),
      join: new Promise<void>((resolve) => {
        resolveJoin = resolve;
      }),
      stop: () => true,
    });
    const input = document.querySelector("username-input") as unknown as {
      canPlay: () => boolean;
    };
    input.canPlay = () => true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      document.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: { gameID: "AbCd5678", source: "private" },
          bubbles: true,
        }),
      );
      await vi.waitFor(() => expect(mocks.joinLobby).toHaveBeenCalled());
      resolveJoin();
      // The in-game entry, which Main keeps as the game's URL.
      await vi.waitFor(() =>
        expect(window.location.href).toMatch(/game\/AbCd5678/),
      );
      const gameUrl = window.location.href;
      const replaceSpy = vi.spyOn(history, "replaceState");

      window.location.hash = "#replay-viewer=dqKzit4cWu";
      window.dispatchEvent(new Event("hashchange"));
      await new Promise((r) => setTimeout(r, 50));
      expect(document.querySelector("replay-viewer")).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        "replay viewer: ignored, a game is running",
      );
      // The game's URL is put back.
      expect(replaceSpy).toHaveBeenCalledWith(null, "", gameUrl);
      replaceSpy.mockRestore();
    } finally {
      // Leave, so the viewer can open in the next test.
      document.dispatchEvent(new CustomEvent("leave-lobby"));
      warn.mockRestore();
    }
  });

  describe("Matchmaking, join refusal, and Turnstile error handling", () => {
    it("does not lock GameModeSelector when a matchmaking join is refused by username or blockedJoin", async () => {
      const selector = document.querySelector(
        "game-mode-selector",
      ) as GameModeSelector;
      const input = document.querySelector("username-input") as unknown as {
        canPlay: () => boolean;
      };
      const prevCanPlay = input.canPlay;
      const prevDesktop = (window as { openfrontDesktop?: unknown })
        .openfrontDesktop;

      try {
        // 1) Username refusal
        input.canPlay = () => false;
        const usernameEv = new CustomEvent("join-lobby", {
          detail: { gameID: "mmRefuseUser1", source: "matchmaking" },
          bubbles: true,
          composed: true,
          cancelable: true,
        });
        document.dispatchEvent(usernameEv);
        await vi.waitFor(() => expect(usernameEv.defaultPrevented).toBe(true));
        expect(selector.inLobby).toBe(false);
        expect(selector.joiningLobbyId).toBeNull();

        // 2) blockedJoin refusal (Steam session signed out)
        input.canPlay = () => true;
        (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
          steam: {},
        };
        mocks.getDesktopSessionState.mockReturnValue({
          status: "signed-out",
          reason: "needs-account",
        });

        const blockedEv = new CustomEvent("join-lobby", {
          detail: { gameID: "mmRefuseDesk1", source: "matchmaking" },
          bubbles: true,
          composed: true,
          cancelable: true,
        });
        document.dispatchEvent(blockedEv);
        await vi.waitFor(() => expect(blockedEv.defaultPrevented).toBe(true));
        expect(selector.inLobby).toBe(false);
        expect(selector.joiningLobbyId).toBeNull();
      } finally {
        input.canPlay = prevCanPlay;
        if (prevDesktop === undefined) {
          delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
        } else {
          (window as { openfrontDesktop?: unknown }).openfrontDesktop =
            prevDesktop;
        }
        mocks.getDesktopSessionState.mockReturnValue({ status: "unknown" });
      }
    });

    it("Matchmaking Back cancels pending join and unlocks GameModeSelector while prestart closeMenu() does not emit leave-lobby", async () => {
      await loadModal("matchmaking-modal");
      const modal = document.querySelector(
        "matchmaking-modal",
      ) as HTMLElement & {
        mode: string;
        open: () => void;
        close: () => void;
        isOpen: () => boolean;
        updateComplete: Promise<unknown>;
      };
      const selector = document.querySelector(
        "game-mode-selector",
      ) as GameModeSelector;
      const input = document.querySelector("username-input") as unknown as {
        canPlay: () => boolean;
      };
      input.canPlay = () => true;

      const realWs = globalThis.WebSocket;
      const realFetch = globalThis.fetch;
      const sockets: Array<{
        onmessage: ((ev: { data: string }) => void) | null;
        close: () => void;
      }> = [];

      class TestWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSED = 3;
        readyState = TestWebSocket.OPEN;
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: string }) => void) | null = null;
        onerror: (() => void) | null = null;
        onclose: (() => void) | null = null;
        constructor() {
          sockets.push(this);
        }
        send() {}
        close() {
          this.readyState = TestWebSocket.CLOSED;
        }
      }

      globalThis.WebSocket = TestWebSocket as unknown as typeof WebSocket;
      globalThis.fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ exists: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ) as unknown as typeof fetch;
      mocks.getUserMe.mockResolvedValue(userMeFixture());
      mocks.joinLobby.mockClear();

      const leaveEvents: CustomEvent[] = [];
      const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
      document.addEventListener("leave-lobby", onLeave);

      try {
        // Part 1: Back during pending join (held on userAuth before joinLobby)
        let resolveAuth: (value: unknown) => void = () => {};
        mocks.userAuth.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveAuth = resolve;
            }),
        );

        modal.mode = "1v1";
        modal.open();
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        await modal.updateComplete;

        sockets[0].onmessage?.({
          data: JSON.stringify({
            type: "match-assignment",
            gameId: "mmBack1234",
          }),
        });

        await vi.waitFor(() => expect(selector.inLobby).toBe(true), {
          timeout: 3000,
        });
        expect(selector.joiningLobbyId).toBe("mmBack1234");
        expect(mocks.joinLobby).not.toHaveBeenCalled();

        const backLabel = translateText("common.back");
        const backBtn = modal.querySelector<HTMLButtonElement>(
          `[aria-label="${backLabel}"]`,
        );
        expect(backBtn).not.toBeNull();
        backBtn!.click();

        expect(leaveEvents).toHaveLength(1);
        expect(window.location.pathname).toBe("/");
        expect(selector.inLobby).toBe(false);
        expect(selector.joiningLobbyId).toBeNull();

        resolveAuth(false);
        await new Promise((r) => setTimeout(r, 30));
        expect(mocks.joinLobby).not.toHaveBeenCalled();

        // Part 2: prestart closeMenu() closes MatchmakingModal without emitting leave-lobby
        leaveEvents.length = 0;
        mocks.userAuth.mockImplementation(async () => false);
        let resolvePrestart: () => void = () => {};
        mocks.joinLobby.mockReturnValueOnce({
          prestart: new Promise<void>((resolve) => {
            resolvePrestart = resolve;
          }),
          join: new Promise<void>(() => {}),
          stop: () => true,
        });

        modal.open();
        await vi.waitFor(() => expect(sockets).toHaveLength(2));
        sockets[1].onmessage?.({
          data: JSON.stringify({
            type: "match-assignment",
            gameId: "mmPre12345",
          }),
        });

        await vi.waitFor(
          () => expect(mocks.joinLobby).toHaveBeenCalledTimes(1),
          { timeout: 3000 },
        );
        expect(leaveEvents).toHaveLength(0);

        resolvePrestart();
        await vi.waitFor(() => expect(modal.isOpen()).toBe(false));
        expect(leaveEvents).toHaveLength(0);
      } finally {
        document.removeEventListener("leave-lobby", onLeave);
        modal.close();
        document.dispatchEvent(new CustomEvent("leave-lobby"));
        (
          document.querySelector("game-starting-modal") as {
            hide?: () => void;
          } | null
        )?.hide?.();
        globalThis.WebSocket = realWs;
        globalThis.fetch = realFetch;
        mocks.getUserMe.mockImplementation(async () => false);
        mocks.userAuth.mockImplementation(async () => false);
      }
    }, 10_000);

    it("routes Turnstile error alert through translateText with the error code", async () => {
      const prevGameEnv = (window as any).BOOTSTRAP_CONFIG.gameEnv;
      const prevTurnstile = (window as any).turnstile;
      const input = document.querySelector("username-input") as unknown as {
        canPlay: () => boolean;
      };
      input.canPlay = () => true;

      let errorCallback: ((code: string) => void) | undefined;
      (window as any).BOOTSTRAP_CONFIG.gameEnv = "prod";
      ClientEnv.reset();
      (window as any).turnstile = {
        render: (
          _container: unknown,
          opts: { "error-callback"?: (code: string) => void },
        ) => {
          errorCallback = opts["error-callback"];
          return "widget-err";
        },
        execute: () => errorCallback?.("300030"),
        remove: () => {},
      };

      try {
        document.dispatchEvent(
          new CustomEvent("join-lobby", {
            detail: { gameID: "turnErr123", source: "public" },
            bubbles: true,
            cancelable: true,
          }),
        );

        await vi.waitFor(() => {
          const dialog = document.querySelector("confirm-dialog") as {
            message?: string;
          } | null;
          expect(dialog).not.toBeNull();
          expect(dialog!.message).toContain("300030");
        });
      } finally {
        document.querySelector("confirm-dialog")?.remove();
        document.dispatchEvent(new CustomEvent("leave-lobby"));
        (window as any).turnstile = prevTurnstile;
        (window as any).BOOTSTRAP_CONFIG.gameEnv = prevGameEnv;
        ClientEnv.reset();
      }
    });
  });

  // Last: the viewer replaces the menu, and any later hash change would
  // then leave the page.
  it("opens the replay viewer when the hash changes to one, tearing the menu down like a game start", async () => {
    await loadModal("join-lobby-modal");
    const joinModal = document.querySelector("join-lobby-modal") as unknown as {
      close: () => void;
      disarmLeaveOnClose: () => void;
      closeWithoutLeaving: () => void;
    };
    const disarmSpy = vi.spyOn(joinModal, "disarmLeaveOnClose");
    const closeWithoutLeavingSpy = vi.spyOn(joinModal, "closeWithoutLeaving");
    // What JoinLobbyModal.onClose does when there's no lobby to keep.
    const closeSpy = vi
      .spyOn(joinModal, "close")
      .mockImplementation(() => history.replaceState(null, "", "/"));
    // The viewer tears the menu down like a game start. A modal the router
    // opened clears the hash when it closes (ModalRouter.syncClosed).
    const gameStarting = vi.fn();
    document.addEventListener("game-starting", gameStarting);
    // Loaded on demand: the router loads a modal before opening it.
    await loadModal("news-modal");
    const news = document.querySelector("news-modal") as unknown as {
      close: () => void;
    };
    const newsClose = vi
      .spyOn(news, "close")
      .mockImplementation(() =>
        history.replaceState(null, "", window.location.pathname),
      );
    window.location.hash = "#replay-viewer=dqKzit4cWu";
    window.dispatchEvent(new Event("hashchange"));
    await vi.waitFor(() =>
      expect(
        (document.querySelector("replay-viewer") as { gameID?: string } | null)
          ?.gameID,
      ).toBe("dqKzit4cWu"),
    );
    expect(gameStarting).toHaveBeenCalledOnce();
    expect(newsClose).toHaveBeenCalled();
    // A lobby modal is closed like at a game start: disarmed, so closing it
    // doesn't leave a lobby it never joined.
    expect(disarmSpy).toHaveBeenCalled();
    expect(closeWithoutLeavingSpy).toHaveBeenCalled();
    // Kept, so a reload opens the replay again.
    expect(window.location.hash).toBe("#replay-viewer=dqKzit4cWu");
    document.removeEventListener("game-starting", gameStarting);
    newsClose.mockRestore();
    closeSpy.mockRestore();
    disarmSpy.mockRestore();
    closeWithoutLeavingSpy.mockRestore();
  });
});
