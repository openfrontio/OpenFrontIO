import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  CloseCode,
  CloseReason,
  isTerminalClose,
} from "@openfront/shared/CloseCodes";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  getUserMe: vi.fn(),
  invalidateUserMe: vi.fn(),
  broadcastFreshUserMe: vi.fn(async () => false),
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

// The two ClientEnv reads the version check below depends on: this bundle's
// commit, and the commit the matched game's server runs (the API's list).
const envMocks = vi.hoisted(() => ({
  siteHost: vi.fn((): string | undefined => "openfront.test"),
  gitCommit: vi.fn(() => "bfd5563a11111111111111111111111111111111"),
  gameVersion: vi.fn((_gameID: string): string | undefined => undefined),
}));

// Deliberately NOT mocking the identity predicate. The previous version of
// this file stubbed it to `() => true`, which is precisely why these tests
// stayed green while Steam-only players were being hard-rejected from ranked
// (OPE-260). The gate is exercised for real below.
vi.mock("../../src/client/Api", () => ({
  getUserMe: apiMocks.getUserMe,
  invalidateUserMe: apiMocks.invalidateUserMe,
}));

vi.mock("../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Cosmetics")>()),
  broadcastFreshUserMe: apiMocks.broadcastFreshUserMe,
}));

vi.mock("../../src/client/Auth", () => ({
  getPlayToken: vi.fn(async () => "play-token"),
}));

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: {
    instanceId: vi.fn(() => "test-instance"),
    jwtIssuer: vi.fn(() => "ws://matchmaking.test"),
    workerPath: vi.fn(() => "w0"),
    gitCommit: envMocks.gitCommit,
    gameVersion: envMocks.gameVersion,
    siteHost: envMocks.siteHost,
    gamePath: vi.fn((gameID: string) => `/w0/game/${gameID}`),
    gameHttpBase: vi.fn(() => "https://falk2-a.openfront.io"),
    gameWorkerPath: vi.fn(() => "w0"),
  },
}));

// Only the network half is stubbed. redirectToGameVersion is the real
// decision -- it is the thing under test below, and stubbing it would prove
// nothing about which games actually navigate.
vi.mock("../../src/client/ServerList", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/ServerList")>()),
  ensureServerList: vi.fn(async () => "api" as const),
}));

vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: vi.fn(() => false),
    getUserProfile: vi.fn(async () => null),
  },
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
}));

import { gamePortal } from "../../src/client/GamePortal";
import {
  MatchmakingModal,
  type MatchmakingMode,
} from "../../src/client/Matchmaking";
import { UserSettings } from "../../src/client/UserSettings";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    sockets.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  serverClose(code: number, reason: string) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const sockets: FakeWebSocket[] = [];

// A Steam-only session, exactly as the API sends it: `user.steam` and nothing
// else. See infra `users/@me/GET.ts` — buildLinkedIdentities() emits each
// identity independently, and the steam login path never writes players.email.
const STEAM_ONLY_USER = {
  steam: {
    steamId: "76561198000000000",
    personaName: "Player",
    avatarUrl: null,
  },
} as UserMeResponse["user"];

function userMe(
  clanTags: string[] = [],
  user: UserMeResponse["user"] = {
    email: "player@example.com",
  } as UserMeResponse["user"],
): UserMeResponse {
  return {
    user,
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    pendingWarnings: [],
    player: {
      publicId: "player-id",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [], player: [] },
      clans: clanTags.map((tag) => ({
        tag,
        name: `Clan ${tag}`,
        role: "member" as const,
        joinedAt: "2026-01-01T00:00:00.000Z",
        memberCount: 2,
      })),
      friends: [],
      subscription: null,
    },
  };
}

function installClanSelection(tag: string | null) {
  const input = document.createElement("div") as HTMLDivElement & {
    getClanTag: () => string | null;
    clearClanTag: ReturnType<typeof vi.fn>;
  };
  input.setAttribute("data-test-username-input", "");
  input.getClanTag = () => tag;
  input.clearClanTag = vi.fn();
  vi.spyOn(document, "querySelector").mockImplementation((selector) =>
    selector === "username-input" ? input : null,
  );
  return input;
}

async function openAndJoin(mode: MatchmakingMode) {
  const modal = new MatchmakingModal();
  modal.mode = mode;
  modal.open();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));

  sockets[0].open();
  await vi.advanceTimersByTimeAsync(2000);
  expect(sockets[0].sent).toHaveLength(1);
  return {
    modal,
    socket: sockets[0],
    message: JSON.parse(sockets[0].sent[0]) as Record<string, unknown>,
  };
}

describe("MatchmakingModal clan-aware joins", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.invalidateUserMe.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the selected current membership for 2v2", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY", "BETA"]));
    installClanSelection("ally");

    const { message } = await openAndJoin("2v2");

    expect(message).toEqual({
      type: "join",
      jwt: "play-token",
      clanTag: "ALLY",
    });
  });

  it("omits clanTag when 2v2 has no selected current membership", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
    installClanSelection("STALE");

    const { message } = await openAndJoin("2v2");

    expect(message).toEqual({ type: "join", jwt: "play-token" });
    expect(message).not.toHaveProperty("clanTag");
  });

  it("leaves 1v1 joins unchanged", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
    installClanSelection("ALLY");

    const { message } = await openAndJoin("1v1");

    expect(message).toEqual({ type: "join", jwt: "play-token" });
    expect(message).not.toHaveProperty("clanTag");
  });

  it("queues clan wars for the selected current membership", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY", "BETA"]));
    installClanSelection("beta");

    const { socket, message } = await openAndJoin("clanwars");

    expect(socket.url).toContain("mode=clanwars");
    expect(message).toEqual({
      type: "join",
      jwt: "play-token",
      clanTag: "BETA",
    });
  });

  it.each([
    ["clanwars", { count: 5, clanCount: 2 }, true],
    ["2v2", { count: 5 }, false],
  ] as const)(
    "shows how many are queued for the player's clan in %s",
    async (mode, broadcast, showsClan) => {
      apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
      installClanSelection("ALLY");
      const { modal, socket } = await openAndJoin(mode);
      document.body.appendChild(modal);

      socket.onmessage!({
        data: JSON.stringify({ type: "queue-size", ...broadcast }),
      });
      await modal.updateComplete;

      expect(modal.textContent).toContain("matchmaking_modal.queue_size");
      expect(
        modal.textContent?.includes("matchmaking_modal.clan_queue_size"),
      ).toBe(showsClan);
      modal.remove();
    },
  );

  it.each([null, "STALE"])(
    "does not queue clan wars without a selected current membership (%s)",
    async (tag) => {
      apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
      installClanSelection(tag);
      const messages: string[] = [];
      const onMessage = (e: Event) =>
        messages.push((e as CustomEvent<{ message: string }>).detail.message);
      window.addEventListener("show-message", onMessage);

      const modal = new MatchmakingModal();
      modal.mode = "clanwars";
      modal.open();
      await vi.waitFor(() =>
        expect(messages).toEqual(["matchmaking_modal.clan_required"]),
      );
      window.removeEventListener("show-message", onMessage);

      expect(sockets).toHaveLength(0);
      expect(modal.isOpen()).toBe(false);
    },
  );

  it("refreshes memberships and clears a stale selection on invalid_clan", async () => {
    apiMocks.getUserMe
      .mockResolvedValueOnce(userMe(["ALLY"]))
      .mockResolvedValueOnce(userMe());
    const input = installClanSelection("ALLY");
    const showMessage = vi.fn();
    window.addEventListener("show-message", showMessage);

    const { modal, socket } = await openAndJoin("2v2");
    socket.serverClose(CloseCode.InvalidClan, CloseReason.InvalidClan);

    await vi.waitFor(() => expect(apiMocks.getUserMe).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(input.clearClanTag).toHaveBeenCalledWith("ALLY"),
    );
    expect(apiMocks.invalidateUserMe).toHaveBeenCalledOnce();
    expect(modal.isOpen()).toBe(false);
    expect(showMessage).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
    window.removeEventListener("show-message", showMessage);
  });

  it("shows a retryable error without reconnecting on verification failure", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
    installClanSelection("ALLY");
    const showMessage = vi.fn();
    window.addEventListener("show-message", showMessage);

    const { modal, socket } = await openAndJoin("2v2");
    socket.serverClose(
      CloseCode.ClanVerificationFailed,
      CloseReason.ClanVerificationFailed,
    );
    await vi.runAllTimersAsync();

    expect(modal.isOpen()).toBe(false);
    expect(apiMocks.invalidateUserMe).not.toHaveBeenCalled();
    expect(showMessage).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
    window.removeEventListener("show-message", showMessage);
  });

  it("shows the retired-queue message without reconnecting on ModeRetired", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe());
    const showMessage = vi.fn();
    window.addEventListener("show-message", showMessage);

    const { modal, socket } = await openAndJoin("1v1");
    socket.serverClose(CloseCode.ModeRetired, CloseReason.ModeRetired);
    await vi.runAllTimersAsync();

    expect(modal.isOpen()).toBe(false);
    expect(showMessage).toHaveBeenCalledOnce();
    const { translateText } = await import("../../src/client/Utils");
    const shown = (showMessage.mock.calls[0][0] as CustomEvent).detail.message;
    expect(shown).toBe(translateText(CloseReason.ModeRetired));
    expect(shown).not.toBe(translateText("matchmaking_modal.rejected"));
    expect(sockets).toHaveLength(1);
    window.removeEventListener("show-message", showMessage);
  });

  it("says the casual queue is closed, without reconnecting, on QueueClosed", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe());
    const showMessage = vi.fn();
    window.addEventListener("show-message", showMessage);

    const { modal, socket } = await openAndJoin("casual1v1");
    socket.serverClose(CloseCode.QueueClosed, CloseReason.QueueClosed);
    await vi.runAllTimersAsync();

    expect(modal.isOpen()).toBe(false);
    const { translateText } = await import("../../src/client/Utils");
    const shown = (showMessage.mock.calls[0][0] as CustomEvent).detail.message;
    expect(shown).toBe(translateText(CloseReason.QueueClosed));
    expect(sockets).toHaveLength(1);
    window.removeEventListener("show-message", showMessage);
  });

  it("stops and re-reads the account on WarningPending, so the warning shows", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe());
    const showMessage = vi.fn();
    window.addEventListener("show-message", showMessage);
    const { modal, socket } = await openAndJoin("1v1");

    apiMocks.broadcastFreshUserMe.mockClear();
    socket.serverClose(CloseCode.WarningPending, CloseReason.WarningPending);
    await vi.runAllTimersAsync();

    expect(modal.isOpen()).toBe(false);
    const { translateText } = await import("../../src/client/Utils");
    const shown = (showMessage.mock.calls[0][0] as CustomEvent).detail.message;
    expect(shown).toBe(translateText(CloseReason.WarningPending));
    expect(apiMocks.broadcastFreshUserMe).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(1);
    window.removeEventListener("show-message", showMessage);
  });

  it.each([
    [false, "matchmaking_modal.limit_reached_info", true],
    [true, "matchmaking_modal.limit_reached_info_portal", false],
  ])(
    "out of ranked matches (portal: %s) says %s, subscribe offered: %s",
    async (onPortal, info, offered) => {
      apiMocks.getUserMe.mockResolvedValue(userMe());
      const { modal, socket } = await openAndJoin("1v1");
      // After the join: a portal join also asks the portal for its account.
      const portal = vi
        .spyOn(gamePortal, "isOnGamePortal")
        .mockReturnValue(onPortal);
      try {
        document.body.append(modal);
        socket.serverClose(
          CloseCode.RankedLimitReached,
          CloseReason.RankedLimitReached,
        );
        await vi.runAllTimersAsync();
        await modal.updateComplete;

        expect(modal.textContent).toContain(info);
        expect(
          modal.textContent?.includes("matchmaking_modal.limit_upsell"),
        ).toBe(offered);
      } finally {
        portal.mockRestore();
        modal.remove();
      }
    },
  );

  // The deployed matchmaking service still closes with 1008/1011 and a bare
  // reason. Until it ships the 41xx codes, those must land on the same
  // branches — not on the generic rejoin-with-backoff path.
  describe("legacy 1008/1011 rejections from the live service", () => {
    it("still stops on ranked_limit_reached", async () => {
      apiMocks.getUserMe.mockResolvedValue(userMe());
      const { modal, socket } = await openAndJoin("1v1");
      socket.serverClose(1008, "ranked_limit_reached");
      await vi.runAllTimersAsync();

      expect(modal.isOpen()).toBe(true);
      expect((modal as unknown as { limitReached: boolean }).limitReached).toBe(
        true,
      );
      expect(sockets).toHaveLength(1);
    });

    it("still clears the clan selection on invalid_clan", async () => {
      apiMocks.getUserMe
        .mockResolvedValueOnce(userMe(["ALLY"]))
        .mockResolvedValueOnce(userMe());
      const input = installClanSelection("ALLY");

      const { modal, socket } = await openAndJoin("2v2");
      socket.serverClose(1008, "invalid_clan");

      await vi.waitFor(() =>
        expect(input.clearClanTag).toHaveBeenCalledWith("ALLY"),
      );
      expect(modal.isOpen()).toBe(false);
      expect(sockets).toHaveLength(1);
    });

    it("still reports clan_verification_failed without reconnecting", async () => {
      apiMocks.getUserMe.mockResolvedValue(userMe(["ALLY"]));
      installClanSelection("ALLY");
      const showMessage = vi.fn();
      window.addEventListener("show-message", showMessage);

      const { modal, socket } = await openAndJoin("2v2");
      socket.serverClose(1011, "clan_verification_failed");
      await vi.runAllTimersAsync();

      expect(modal.isOpen()).toBe(false);
      expect(showMessage).toHaveBeenCalledOnce();
      expect(sockets).toHaveLength(1);
      window.removeEventListener("show-message", showMessage);
    });
  });
});

// The ranked lockout (OPE-260). A Steam-only account is a real, authenticated
// session, but the retired `hasLinkedAccount` predicate had no steam term, so
// this gate rejected it: must_login toast, modal closed, redirect to the
// account page — with no way through. Steam-only is the default state for
// anyone who buys on Steam and never links another provider.
describe("MatchmakingModal identity gate", () => {
  let showPage: Mock<(page: string) => void>;
  let showMessage: Mock<(event: Event) => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.invalidateUserMe.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    showPage = vi.fn<(page: string) => void>();
    (window as unknown as { showPage: unknown }).showPage = showPage;
    showMessage = vi.fn<(event: Event) => void>();
    window.addEventListener("show-message", showMessage);
    installClanSelection(null);
  });

  afterEach(() => {
    window.removeEventListener("show-message", showMessage);
    delete (window as unknown as { showPage?: unknown }).showPage;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function openWith(response: UserMeResponse | false) {
    apiMocks.getUserMe.mockResolvedValue(response);
    const modal = new MatchmakingModal();
    modal.mode = "1v1";
    modal.open();
    await vi.waitFor(() => expect(apiMocks.getUserMe).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(0);
    return modal;
  }

  it("admits a Steam-only account to ranked matchmaking", async () => {
    const modal = await openWith(userMe([], STEAM_ONLY_USER));

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(modal.isOpen()).toBe(true);
    expect(showPage).not.toHaveBeenCalled();
    expect(showMessage).not.toHaveBeenCalled();
  });

  it("admits an email account to ranked matchmaking", async () => {
    await openWith(userMe());

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(showPage).not.toHaveBeenCalled();
  });

  it("still rejects a genuinely absent session", async () => {
    const modal = await openWith(false);

    await vi.waitFor(() =>
      expect(showPage).toHaveBeenCalledWith("page-account"),
    );
    expect(sockets).toHaveLength(0);
    expect(modal.isOpen()).toBe(false);
    expect(showMessage).toHaveBeenCalledOnce();
  });

  it("still rejects a session with no linked identity at all", async () => {
    const modal = await openWith(userMe([], {} as UserMeResponse["user"]));

    await vi.waitFor(() =>
      expect(showPage).toHaveBeenCalledWith("page-account"),
    );
    expect(sockets).toHaveLength(0);
    expect(modal.isOpen()).toBe(false);
  });
});

describe("MatchmakingModal trust gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    installClanSelection(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function withTrust(
    trustTier: UserMeResponse["player"]["trustTier"],
  ): UserMeResponse {
    const response = userMe();
    return { ...response, player: { ...response.player, trustTier } };
  }

  function notTrusted(modal: MatchmakingModal): boolean {
    return (modal as unknown as { notTrusted: boolean }).notTrusted;
  }

  // The service gates ranked on trust behind a flag, so the client must
  // queue whatever the tier says and leave the decision to the 4103 close.
  it.each(["untrusted", "trusted", null, undefined] as const)(
    "queues an account whose tier is %s",
    async (tier) => {
      apiMocks.getUserMe.mockResolvedValue(withTrust(tier));
      const modal = new MatchmakingModal();
      modal.open();
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      expect(notTrusted(modal)).toBe(false);
    },
  );

  it("stops without reconnecting when the service refuses as untrusted", async () => {
    apiMocks.getUserMe.mockResolvedValue(withTrust("trusted"));
    const { modal, socket } = await openAndJoin("1v1");
    socket.serverClose(CloseCode.NotTrusted, CloseReason.NotTrusted);
    await vi.runAllTimersAsync();

    expect(modal.isOpen()).toBe(true);
    expect(notTrusted(modal)).toBe(true);
    expect(sockets).toHaveLength(1);
  });

  it("stops without reconnecting when the service says the mode is retired", async () => {
    apiMocks.getUserMe.mockResolvedValue(withTrust("trusted"));
    const { socket } = await openAndJoin("1v1");
    socket.serverClose(CloseCode.ModeRetired, CloseReason.ModeRetired);
    await vi.runAllTimersAsync();
    expect(sockets).toHaveLength(1);
    expect(isTerminalClose(CloseCode.ModeRetired)).toBe(true);
  });
});

/**
 * What close() actually does, as opposed to who calls it.
 *
 * Main.blockedJoin calls this modal's close() when it refuses a matchmade
 * join -- on desktop, over a pending update or a lapsed session; backend
 * reachability is not a funnel input (OPE-439) -- and the tests for that spy
 * on close() because their claim is which joins reach it. That spy is only worth anything if the real close()
 * genuinely takes the player out of the queue -- so that half is pinned here,
 * against a real modal and its real socket, where it belongs.
 *
 * The queue is in-memory on the server and keyed to the socket, so "left the
 * queue" IS "the socket is shut". The timers matter just as much: the
 * watchdog exists to reconnect through a dropped connection, and a watchdog
 * left running after a close would put the player straight back in the queue
 * they just left.
 */
describe("MatchmakingModal.close() teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.invalidateUserMe.mockReset();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shuts the queue socket and cancels the watchdog", async () => {
    apiMocks.getUserMe.mockResolvedValue(userMe());
    const { modal, socket } = await openAndJoin("1v1");
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    modal.close();

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    // The watchdog fires after 15s of server silence and reconnects, which
    // would open a second socket and re-queue the player. Well past that and
    // past every reconnect backoff, there is still only the one.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("does not reconnect when the server's close frame lands afterwards", async () => {
    // Shutting a socket produces a close frame, and the ordinary handling of
    // one is "the service restarted, rejoin". After a deliberate close that
    // would silently put the player back in the queue they were just taken
    // out of, which is the failure mode intentionalClose exists to prevent.
    apiMocks.getUserMe.mockResolvedValue(userMe());
    const { modal, socket } = await openAndJoin("1v1");

    modal.close();
    socket.serverClose(1011, "");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });
});

// A match can land on a server running another build, and being bounced at
// join time costs a ranked game its start deadline (OPE-471). The question
// is asked exactly once: /exists has said there is a game, nothing has been
// joined yet.
describe("MatchmakingModal opens the match at its server's version", () => {
  const OWN = "bfd5563a11111111111111111111111111111111";
  const OLD = "5ccc50a722222222222222222222222222222222";
  // What `/v/<commit>/` carries: the bucket layout and the static Worker
  // both key on the first 7 characters.
  const SHORT_OLD = "5ccc50a";
  const GAME_ID = "cAbCd12345";

  const realLocation = window.location;
  let fetchMock: ReturnType<typeof vi.fn>;

  function stubLocation(host: string, pathname = "/") {
    const loc = {
      protocol: "https:",
      host,
      hostname: host,
      pathname,
      search: "",
      href: `https://${host}${pathname}`,
    };
    Object.defineProperty(window, "location", {
      value: loc,
      writable: true,
      configurable: true,
    });
    return loc;
  }

  // Drives a modal from an empty queue to just after checkGame has seen the
  // match's game exist.
  async function matchAndCheck() {
    const joined = vi.fn();
    const { modal, socket } = await openAndJoin("1v1");
    modal.addEventListener("join-lobby", joined);

    socket.onmessage!({
      data: JSON.stringify({ type: "match-assignment", gameId: GAME_ID }),
    });
    await vi.advanceTimersByTimeAsync(1000);

    return { modal, joined };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.getUserMe.mockResolvedValue(userMe());
    apiMocks.invalidateUserMe.mockReset();
    envMocks.gitCommit.mockReturnValue(OWN);
    envMocks.gameVersion.mockReturnValue(undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ exists: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    delete (window as unknown as { openfrontDesktop?: unknown })
      .openfrontDesktop;
    stubLocation("openfront.io");
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: realLocation,
      writable: true,
      configurable: true,
    });
    delete (window as unknown as { openfrontDesktop?: unknown })
      .openfrontDesktop;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("joins directly when the match landed on this build", async () => {
    envMocks.gameVersion.mockReturnValue(OWN);
    const loc = stubLocation("openfront.io");

    const { joined } = await matchAndCheck();

    expect(joined).toHaveBeenCalledOnce();
    expect((joined.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      gameID: GAME_ID,
      source: "matchmaking",
    });
    expect(loc.href).toBe("https://openfront.io/");
  });

  it("goes to the game's version instead of joining on another build", async () => {
    envMocks.gameVersion.mockReturnValue(OLD);
    const loc = stubLocation("openfront.io");

    const { joined } = await matchAndCheck();

    expect(loc.href).toBe(`/v/${SHORT_OLD}/game/${GAME_ID}`);
    expect(joined).not.toHaveBeenCalled();
  });

  // Another beat would fire a second /exists, and a second navigation, at a
  // page already on its way out.
  it("stops polling once it has navigated", async () => {
    envMocks.gameVersion.mockReturnValue(OLD);

    await matchAndCheck();
    expect(fetchMock).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("joins when no version is known for the game", async () => {
    // Navigating on a guess is worse than joining and finding out.
    envMocks.gameVersion.mockReturnValue(undefined);
    const loc = stubLocation("openfront.io");

    const { joined } = await matchAndCheck();

    expect(joined).toHaveBeenCalledOnce();
    expect(loc.href).toBe("https://openfront.io/");
  });

  it("never navigates the desktop shell, which owns its own version", async () => {
    envMocks.gameVersion.mockReturnValue(OLD);
    const loc = stubLocation("openfront.io");
    (window as unknown as { openfrontDesktop?: unknown }).openfrontDesktop = {};

    const { joined } = await matchAndCheck();

    expect(joined).toHaveBeenCalledOnce();
    expect(loc.href).toBe("https://openfront.io/");
  });

  // replay.<domain> has no /v/<commit>/ routes, so that would 404.
  it("never navigates a replay shell", async () => {
    envMocks.gameVersion.mockReturnValue(OLD);
    const loc = stubLocation("replay.openfront.io");

    const { joined } = await matchAndCheck();

    expect(joined).toHaveBeenCalledOnce();
    expect(loc.href).toBe("https://replay.openfront.io/");
  });
});

// The shared queue is partitioned by build (OPE-470), so the join has to
// say which one this page is. A value that names no commit is left off: the
// API rejects a malformed version with a 400.
describe("MatchmakingModal queue join carries the page's build", () => {
  const OWN = "bfd5563a11111111111111111111111111111111";

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.getUserMe.mockResolvedValue(userMe());
    envMocks.gitCommit.mockReturnValue(OWN);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    envMocks.gitCommit.mockReturnValue(OWN);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the commit this page was built from", async () => {
    const { socket } = await openAndJoin("1v1");

    expect(socket.url).toBe(
      `ws://matchmaking.test/matchmaking/join?instance_id=test-instance&mode=1v1&version=${OWN}&site=openfront.test`,
    );
  });

  it("omits the version for a build that names no commit", async () => {
    envMocks.gitCommit.mockReturnValue("DEV");

    const { socket } = await openAndJoin("2v2");

    expect(socket.url).toBe(
      "ws://matchmaking.test/matchmaking/join?instance_id=test-instance&mode=2v2&site=openfront.test",
    );
  });
});

// infra #738: the API keeps one ranked queue per SITE, so a match can only
// land on a server this page's list resolves. The site is the one the list
// is read for (serverListSite), not the document host.
describe("MatchmakingModal queue join carries the page's site", () => {
  const OWN = "bfd5563a11111111111111111111111111111111";

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset();
    apiMocks.getUserMe.mockResolvedValue(userMe());
    envMocks.gitCommit.mockReturnValue(OWN);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    envMocks.siteHost.mockReturnValue("openfront.test");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the site whose server list this page reads", async () => {
    envMocks.siteHost.mockReturnValue("beta.openfront.test");

    const { socket } = await openAndJoin("1v1");

    expect(socket.url).toContain("&site=beta.openfront.test");
  });

  it("omits the site when it is not a name the API accepts", async () => {
    // The API refuses a malformed site rather than ignoring it, so a dev
    // page's host:port must not reach the join URL.
    envMocks.siteHost.mockReturnValue("localhost:9000");

    const { socket } = await openAndJoin("1v1");

    expect(socket.url).not.toContain("site=");
  });
});

describe("MatchmakingModal game-start alert", () => {
  const notificationTitles: string[] = [];
  const closeNotification = vi.fn();

  class FakeNotification {
    static permission: NotificationPermission = "default";
    static requestPermission = vi.fn(async () => "granted" as const);

    onclick: ((event: Event) => void) | null = null;
    close = closeNotification;

    constructor(title: string) {
      notificationTitles.push(title);
    }
  }

  let modal: MatchmakingModal | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset().mockResolvedValue(userMe());
    apiMocks.invalidateUserMe.mockReset();
    alertMocks.construct.mockReset();
    alertMocks.play.mockReset();
    notificationTitles.length = 0;
    closeNotification.mockReset();
    FakeNotification.permission = "default";
    FakeNotification.requestPermission.mockClear();
    localStorage.clear();
    const statics = UserSettings as unknown as {
      cache: Map<string, string | null>;
      playerId: string | null;
    };
    statics.cache.clear();
    statics.playerId = null;
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("Notification", FakeNotification);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    modal?.close();
    modal?.remove();
    modal = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses the lobby bell and alerts only after a ranked match is assigned", async () => {
    const joined = await openAndJoin("1v1");
    modal = joined.modal;
    document.body.append(modal);
    await modal.updateComplete;

    const bell = modal.querySelector<HTMLButtonElement>(
      '[aria-label="public_lobby.notify_off"]',
    );
    expect(bell).not.toBeNull();
    expect(bell?.getAttribute("aria-pressed")).toBe("false");

    bell?.click();
    await modal.updateComplete;

    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
    expect(alertMocks.construct).toHaveBeenCalledWith({
      src: ["/sounds/effects/game-start-alert.mp3"],
    });
    expect(
      modal.querySelector('[aria-label="public_lobby.notify_on"]'),
    ).not.toBeNull();

    // Queueing alone is not a game start. The shared event is ignored until
    // matchmaking has actually assigned this modal a game.
    document.dispatchEvent(new CustomEvent("game-starting"));
    expect(alertMocks.play).not.toHaveBeenCalled();

    joined.socket.onmessage?.({
      data: JSON.stringify({
        type: "match-assignment",
        gameId: "cAbCd12345",
      }),
    });
    FakeNotification.permission = "granted";
    document.dispatchEvent(new CustomEvent("game-starting"));

    expect(alertMocks.play).toHaveBeenCalledOnce();
    expect(notificationTitles).toEqual(["public_lobby.notify_started"]);
  });

  it("stays armed across a cancellation requeue but resets when leaving", async () => {
    const joined = await openAndJoin("1v1");
    modal = joined.modal;
    document.body.append(modal);
    await modal.updateComplete;

    modal
      .querySelector<HTMLButtonElement>(
        '[aria-label="public_lobby.notify_off"]',
      )
      ?.click();
    await modal.updateComplete;

    joined.socket.onmessage?.({
      data: JSON.stringify({
        type: "match-assignment",
        gameId: "cAbCd12345",
      }),
    });
    expect(modal.requeue()).toBe(true);
    await modal.updateComplete;
    expect(
      modal.querySelector('[aria-label="public_lobby.notify_on"]'),
    ).not.toBeNull();

    modal.close();
    await modal.updateComplete;
    expect(
      modal.querySelector('[aria-label="public_lobby.notify_off"]'),
    ).not.toBeNull();
  });

  it("arms from the saved default without a toast or permission prompt", async () => {
    new UserSettings().setLobbyStartAlerts(true);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const joined = await openAndJoin("1v1");
    modal = joined.modal;
    document.body.append(modal);
    await modal.updateComplete;

    expect(
      modal.querySelector('[aria-label="public_lobby.notify_on"]'),
    ).not.toBeNull();
    expect(alertMocks.construct).toHaveBeenCalledOnce();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(
      dispatchSpy.mock.calls.filter(
        ([event]) => (event as Event).type === "show-message",
      ),
    ).toHaveLength(0);

    joined.socket.onmessage?.({
      data: JSON.stringify({
        type: "match-assignment",
        gameId: "cAbCd12345",
      }),
    });
    document.dispatchEvent(new CustomEvent("game-starting"));

    expect(alertMocks.play).toHaveBeenCalledOnce();
    // The setting is a default, not a lock: the bell still turns it off.
    modal
      .querySelector<HTMLButtonElement>('[aria-label="public_lobby.notify_on"]')
      ?.click();
    await modal.updateComplete;
    expect(
      modal.querySelector('[aria-label="public_lobby.notify_off"]'),
    ).not.toBeNull();
    expect(new UserSettings().lobbyStartAlerts()).toBe(true);
  });

  it("cleans up resources and closes socket on disconnectedCallback", async () => {
    const joined = await openAndJoin("1v1");
    modal = joined.modal;
    document.body.append(modal);
    await modal.updateComplete;

    const closeSpy = vi.spyOn(joined.socket, "close");
    modal.remove();
    expect(closeSpy).toHaveBeenCalled();
    expect(joined.socket.readyState).toBe(FakeWebSocket.CLOSED);
  });
});

describe("MatchmakingModal Back and leave-lobby lifecycle", () => {
  const OWN = "bfd5563a11111111111111111111111111111111";
  const OLD = "5ccc50a722222222222222222222222222222222";
  const realLocation = window.location;
  let modal: MatchmakingModal | null = null;

  function stubLocation(host: string, pathname = "/") {
    const loc = {
      protocol: "https:",
      host,
      hostname: host,
      pathname,
      search: "",
      href: `https://${host}${pathname}`,
    };
    Object.defineProperty(window, "location", {
      value: loc,
      writable: true,
      configurable: true,
    });
    return loc;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
    apiMocks.getUserMe.mockReset().mockResolvedValue(userMe());
    apiMocks.invalidateUserMe.mockReset();
    envMocks.gitCommit.mockReturnValue(OWN);
    envMocks.gameVersion.mockReturnValue(undefined);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    stubLocation("openfront.io");
  });

  afterEach(() => {
    modal?.close();
    modal?.remove();
    modal = null;
    Object.defineProperty(window, "location", {
      value: realLocation,
      writable: true,
      configurable: true,
    });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("emits leave-lobby when user clicks Back after join-lobby was dispatched", async () => {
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

    const joinEvents: CustomEvent[] = [];
    const leaveEvents: CustomEvent[] = [];
    const onJoin = (e: Event) => joinEvents.push(e as CustomEvent);
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("join-lobby", onJoin);
    document.addEventListener("leave-lobby", onLeave);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "cAbCd12345",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);

      expect(joinEvents).toHaveLength(1);
      expect(joinEvents[0].cancelable).toBe(true);
      expect(joinEvents[0].detail).toEqual({
        gameID: "cAbCd12345",
        source: "matchmaking",
      });

      const backBtn = modal.querySelector<HTMLButtonElement>(
        '[aria-label="common.back"]',
      );
      expect(backBtn).not.toBeNull();
      backBtn!.click();

      expect(leaveEvents).toHaveLength(1);
      expect(leaveEvents[0].detail).toEqual({ lobby: "cAbCd12345" });

      // Disconnecting afterwards must not emit a duplicate leave-lobby.
      modal.remove();
      expect(leaveEvents).toHaveLength(1);
    } finally {
      document.removeEventListener("join-lobby", onJoin);
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("aborts in-flight checkGame() on Back without navigating or dispatching join-lobby", async () => {
    envMocks.gameVersion.mockReturnValue(OLD);
    const loc = stubLocation("openfront.io");

    let resolveFetch!: (res: Response) => void;
    let fetchSignal: AbortSignal | undefined;
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          fetchSignal = init?.signal ?? undefined;
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const joinEvents: CustomEvent[] = [];
    const leaveEvents: CustomEvent[] = [];
    const onJoin = (e: Event) => joinEvents.push(e as CustomEvent);
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("join-lobby", onJoin);
    document.addEventListener("leave-lobby", onLeave);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "cAbCd12345",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchSignal?.aborted).toBe(false);

      modal
        .querySelector<HTMLButtonElement>('[aria-label="common.back"]')!
        .click();
      expect(fetchSignal?.aborted).toBe(true);

      resolveFetch(
        new Response(JSON.stringify({ exists: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(joinEvents).toHaveLength(0);
      expect(leaveEvents).toHaveLength(0);
      expect(loc.href).toBe("https://openfront.io/");
    } finally {
      document.removeEventListener("join-lobby", onJoin);
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("does not overlap slow checkGame() polls across interval ticks", async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const joinEvents: CustomEvent[] = [];
    const onJoin = (e: Event) => joinEvents.push(e as CustomEvent);
    document.addEventListener("join-lobby", onJoin);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "cAbCd12345",
        }),
      });

      // Advance across multiple 1s interval ticks while the first fetch is still pending.
      await vi.advanceTimersByTimeAsync(3500);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(joinEvents).toHaveLength(0);

      resolveFetch(
        new Response(JSON.stringify({ exists: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(joinEvents).toHaveLength(1);
      expect(joinEvents[0].detail).toEqual({
        gameID: "cAbCd12345",
        source: "matchmaking",
      });
    } finally {
      document.removeEventListener("join-lobby", onJoin);
    }
  });

  it("suppresses leave-lobby via disarmLeaveOnClose() and closeWithoutLeaving(), and re-arms on next open()", async () => {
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

    const leaveEvents: CustomEvent[] = [];
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("leave-lobby", onLeave);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "cAbCd12345",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);

      modal.disarmLeaveOnClose();
      modal.close();
      expect(leaveEvents).toHaveLength(0);

      // Re-opening must re-arm leaveLobbyOnClose.
      modal.open();
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      sockets[1].open();
      await vi.advanceTimersByTimeAsync(2000);
      sockets[1].onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "dEfGh67890",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);

      modal.close();
      expect(leaveEvents).toHaveLength(1);
      expect(leaveEvents[0].detail).toEqual({ lobby: "dEfGh67890" });

      // closeWithoutLeaving() also suppresses leave-lobby on a subsequent match.
      modal.open();
      await vi.waitFor(() => expect(sockets).toHaveLength(3));
      sockets[2].open();
      await vi.advanceTimersByTimeAsync(2000);
      sockets[2].onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "eIjKl11111",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);

      modal.closeWithoutLeaving();
      expect(leaveEvents).toHaveLength(1);
    } finally {
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("does not emit leave-lobby on close if join-lobby was prevented", async () => {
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

    const prevented: boolean[] = [];
    const preventJoin = vi.fn((e: Event) => {
      e.preventDefault();
      prevented.push(e.defaultPrevented);
    });
    const leaveEvents: CustomEvent[] = [];
    const onLeave = (e: Event) => leaveEvents.push(e as CustomEvent);
    document.addEventListener("join-lobby", preventJoin);
    document.addEventListener("leave-lobby", onLeave);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "cAbCd12345",
        }),
      });
      await vi.advanceTimersByTimeAsync(1000);

      expect(preventJoin).toHaveBeenCalledTimes(1);
      expect(prevented).toEqual([true]);

      modal.close();
      expect(leaveEvents).toHaveLength(0);
    } finally {
      document.removeEventListener("join-lobby", preventJoin);
      document.removeEventListener("leave-lobby", onLeave);
    }
  });

  it("aborts a stalled /exists check after its deadline so the next poll can dispatch join-lobby", async () => {
    let firstAborted = false;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              firstAborted = true;
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      )
      .mockImplementationOnce(
        async () =>
          new Response(JSON.stringify({ exists: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const joinEvents: CustomEvent[] = [];
    const onJoin = (e: Event) => joinEvents.push(e as CustomEvent);
    document.addEventListener("join-lobby", onJoin);

    try {
      const joined = await openAndJoin("1v1");
      modal = joined.modal;
      document.body.append(modal);
      await modal.updateComplete;

      joined.socket.onmessage?.({
        data: JSON.stringify({
          type: "match-assignment",
          gameId: "stalled123",
        }),
      });

      // Tick at 1s starts the first fetch; ticks at 2s and 3s are skipped while in flight.
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(firstAborted).toBe(false);

      // At 4s total (3s after poll 1 started), the deadline aborts poll 1; the
      // next interval tick at 5s sends poll 2, which succeeds and dispatches join-lobby once.
      await vi.advanceTimersByTimeAsync(1000);
      expect(firstAborted).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(joinEvents).toHaveLength(1);
      expect(joinEvents[0].detail).toEqual({
        gameID: "stalled123",
        source: "matchmaking",
      });
    } finally {
      document.removeEventListener("join-lobby", onJoin);
    }
  });
});
