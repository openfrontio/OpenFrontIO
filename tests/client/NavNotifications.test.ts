import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  fetchFriendRequests,
  getCosmeticsHash,
  getGamesPlayed,
  getUserProfile,
  isOnCrazyGames,
  latestUserMeResponse,
  nextFriendRequestsSeq,
} = vi.hoisted(() => {
  let seq = 0;
  return {
    fetchFriendRequests: vi.fn(),
    getCosmeticsHash: vi.fn(async () => "hash-2"),
    getGamesPlayed: vi.fn(() => 0),
    getUserProfile: vi.fn(async () => null),
    isOnCrazyGames: vi.fn(() => false),
    latestUserMeResponse: vi.fn(),
    nextFriendRequestsSeq: () => ++seq,
  };
});

vi.mock("../../src/client/Cosmetics", () => ({ getCosmeticsHash }));
vi.mock("../../src/client/Utils", () => ({ getGamesPlayed }));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: { getUserProfile, isOnCrazyGames },
}));
vi.mock("../../src/client/NavAccountButton", () => ({ latestUserMeResponse }));
vi.mock("../../src/client/FriendsApi", () => ({
  fetchFriendRequests,
  FRIEND_REQUESTS_UPDATED_EVENT: "friend-requests-updated",
  nextFriendRequestsSeq,
  publishFriendRequests: (requests: object, seq: number) =>
    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { ...requests, seq },
      }),
    ),
}));
vi.mock("resources/version.txt?raw", () => ({ default: "v9.9.9" }));

import {
  NavNotificationsController,
  navNotifications,
} from "../../src/client/components/NavNotificationsController";
import { initNavigation } from "../../src/client/Navigation";

const linkedUser = {
  user: { email: "player@example.com" },
  player: { publicId: "me" },
} as never;

const pendingRequest = {
  publicId: "friend.1234",
  username: "friend.1234",
  createdAt: "2026-10-02T12:00:00.000Z",
};

// Two components with their own controller — the bell lives in
// <nav-utility-icons>, the store dot in the nav bars.
function host() {
  const requestUpdate = vi.fn();
  const stub = {
    requestUpdate,
    addController: () => {},
    removeController: () => {},
    updateComplete: Promise.resolve(true),
  };
  const controller = new NavNotificationsController(stub as never);
  controller.hostConnected();
  return { controller, requestUpdate };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("nav notifications", () => {
  beforeEach(() => {
    navNotifications.reset();
    document.body.classList.remove("in-game");
    localStorage.clear();
    latestUserMeResponse.mockReturnValue(false);
    fetchFriendRequests.mockResolvedValue({ incoming: [], outgoing: [] });
    // Seen an older version and an older cosmetics hash: news and store both
    // have something new.
    localStorage.setItem("newsSeenVersion", "v9.9.8");
    localStorage.setItem("storeSeenHash", "hash-1");
  });

  afterEach(() => {
    navNotifications.reset();
    vi.useRealTimers();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("shares state across components, so reading the release reveals the store dot", async () => {
    const bell = host();
    const navBar = host();
    await flush();

    // Bell notifications outrank store, so only the bell shows a dot.
    expect(bell.controller.showBellDot()).toBe(true);
    expect(navBar.controller.showStoreDot()).toBe(false);

    bell.controller.markVersionSeen();

    expect(bell.controller.showBellDot()).toBe(false);
    expect(navBar.controller.showStoreDot()).toBe(true);
    // Both components re-render off the shared state.
    expect(navBar.requestUpdate).toHaveBeenCalled();
  });

  it("keeps pending friend requests on the bell until the request is resolved", async () => {
    latestUserMeResponse.mockReturnValue(linkedUser);
    fetchFriendRequests.mockResolvedValue({
      incoming: [pendingRequest],
      outgoing: [],
    });
    const bell = host();
    await navNotifications.refreshFriendRequests();

    expect(bell.controller.friendRequests()).toEqual([pendingRequest]);
    bell.controller.markVersionSeen();
    expect(bell.controller.showBellDot()).toBe(true);

    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { incoming: [], outgoing: [], seq: nextFriendRequestsSeq() },
      }),
    );
    expect(bell.controller.showBellDot()).toBe(false);
  });

  it("uses one poller for every nav host and refreshes on focus", async () => {
    vi.useFakeTimers();
    latestUserMeResponse.mockReturnValue(linkedUser);
    host();
    host();
    await flush();

    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchFriendRequests).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(3);
  });

  it("pauses polling in-game and refreshes once when the menu returns", async () => {
    vi.useFakeTimers();
    latestUserMeResponse.mockReturnValue(linkedUser);
    host();
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new CustomEvent("game-starting"));
    await vi.advanceTimersByTimeAsync(120_000);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new CustomEvent("menu-restored"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(2);

    // Duplicate lifecycle events cannot create another interval or refresh.
    document.dispatchEvent(new CustomEvent("menu-restored"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchFriendRequests).toHaveBeenCalledTimes(3);
  });

  it("does not start polling when the notification store loads in-game", async () => {
    document.body.classList.add("in-game");
    latestUserMeResponse.mockReturnValue(linkedUser);
    host();
    await flush();
    expect(fetchFriendRequests).not.toHaveBeenCalled();

    document.dispatchEvent(new CustomEvent("menu-restored"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);
  });

  it("drops a pre-game response even when it resolves after the menu returns", async () => {
    let resolvePreGamePoll!: (value: {
      incoming: (typeof pendingRequest)[];
      outgoing: never[];
    }) => void;
    fetchFriendRequests.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePreGamePoll = resolve;
      }),
    );
    latestUserMeResponse.mockReturnValue(linkedUser);
    const bell = host();

    document.dispatchEvent(new CustomEvent("game-starting"));
    document.dispatchEvent(new CustomEvent("menu-restored"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(2);

    resolvePreGamePoll({ incoming: [pendingRequest], outgoing: [] });
    await flush();
    expect(bell.controller.friendRequests()).toEqual([]);
  });

  it("does not poll signed-out players and stops after logout", async () => {
    latestUserMeResponse.mockReturnValue(false);
    host();
    await flush();
    expect(fetchFriendRequests).not.toHaveBeenCalled();

    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: linkedUser }),
    );
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);

    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);
  });

  it("preserves the last successful requests when a refresh fails", async () => {
    latestUserMeResponse.mockReturnValue(linkedUser);
    fetchFriendRequests
      .mockResolvedValueOnce({ incoming: [pendingRequest], outgoing: [] })
      .mockResolvedValueOnce(false);
    const bell = host();
    await navNotifications.refreshFriendRequests();

    window.dispatchEvent(new Event("focus"));
    await flush();

    expect(bell.controller.friendRequests()).toEqual([pendingRequest]);
  });

  it("drops a poll response that started before a local request update", async () => {
    let resolvePoll!: (value: {
      incoming: (typeof pendingRequest)[];
      outgoing: never[];
    }) => void;
    fetchFriendRequests.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    );
    latestUserMeResponse.mockReturnValue(linkedUser);
    const bell = host();

    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { incoming: [], outgoing: [], seq: nextFriendRequestsSeq() },
      }),
    );
    resolvePoll({ incoming: [pendingRequest], outgoing: [] });
    await flush();

    expect(bell.controller.friendRequests()).toEqual([]);
  });

  it("applies a poll that started after an older snapshot that arrives first", async () => {
    // The Friends tab's fetch started before this poll, so its snapshot is
    // older, but its response lands first and still lists a request the poll
    // knows is resolved. Fetch-start order decides, not arrival order.
    const olderFetch = nextFriendRequestsSeq();
    let resolvePoll!: (value: { incoming: never[]; outgoing: never[] }) => void;
    fetchFriendRequests.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }),
    );
    latestUserMeResponse.mockReturnValue(linkedUser);
    const bell = host();

    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { incoming: [pendingRequest], outgoing: [], seq: olderFetch },
      }),
    );
    expect(bell.controller.friendRequests()).toEqual([pendingRequest]);

    resolvePoll({ incoming: [], outgoing: [] });
    await flush();
    expect(bell.controller.friendRequests()).toEqual([]);
  });

  it("ignores a snapshot older than the one already applied", async () => {
    latestUserMeResponse.mockReturnValue(linkedUser);
    const bell = host();
    await flush();

    // A Friends tab detached mid-fetch publishes its response after a newer
    // snapshot has already been applied.
    const staleFetch = nextFriendRequestsSeq();
    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { incoming: [], outgoing: [], seq: nextFriendRequestsSeq() },
      }),
    );
    document.dispatchEvent(
      new CustomEvent("friend-requests-updated", {
        detail: { incoming: [pendingRequest], outgoing: [], seq: staleFetch },
      }),
    );
    expect(bell.controller.friendRequests()).toEqual([]);
  });

  it("does not overlap refreshes for one account or apply a stale account response", async () => {
    let resolveFirst!: (value: {
      incoming: (typeof pendingRequest)[];
      outgoing: never[];
    }) => void;
    fetchFriendRequests
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ incoming: [], outgoing: [] });
    latestUserMeResponse.mockReturnValue(linkedUser);
    const bell = host();

    window.dispatchEvent(new Event("focus"));
    expect(fetchFriendRequests).toHaveBeenCalledTimes(1);

    const nextUser = {
      user: { email: "other@example.com" },
      player: { publicId: "other" },
    } as never;
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: nextUser }),
    );
    await flush();
    expect(fetchFriendRequests).toHaveBeenCalledTimes(2);

    resolveFirst({ incoming: [pendingRequest], outgoing: [] });
    await flush();
    expect(bell.controller.friendRequests()).toEqual([]);
  });

  it("keeps help last in the priority chain", async () => {
    const bell = host();
    await flush();

    expect(bell.controller.showHelpDot()).toBe(false);
    bell.controller.markVersionSeen();
    expect(bell.controller.showHelpDot()).toBe(false); // store still pending
    bell.controller.onStoreClick();
    expect(bell.controller.showHelpDot()).toBe(true);
  });

  describe("the Inventory dot for XP boosters", () => {
    const xp = (id: string, state: "unused" | "active" | "queued") => ({
      id,
      kind: "xp",
      multiplierPermille: 2000,
      chargesTotal: 2,
      chargesLeft: 2,
      state,
      source: "steam_dlc",
      grantedAt: 0,
      activatedAt: null,
    });
    const profile = (boosters: object[] | undefined, publicId = "me") =>
      document.dispatchEvent(
        new CustomEvent("userMeResponse", {
          detail: {
            user: {},
            player: { publicId, xpBoosters: boosters },
          },
        }),
      );

    beforeEach(() => {
      // Nothing new on the bell, so the lower dots can show.
      localStorage.setItem("newsSeenVersion", "v9.9.9");
    });

    it("shows for an unseen unused booster and clears on opening the Inventory", async () => {
      const nav = host();
      await flush();
      profile([xp("a", "unused")]);
      expect(nav.controller.showInventoryDot()).toBe(true);
      nav.controller.onInventoryClick();
      expect(nav.controller.showInventoryDot()).toBe(false);
      // Seen stays seen on the next profile.
      profile([xp("a", "unused")]);
      expect(nav.controller.showInventoryDot()).toBe(false);
    });

    it("comes back for a new booster", async () => {
      const nav = host();
      await flush();
      profile([xp("a", "unused")]);
      nav.controller.onInventoryClick();
      profile([xp("a", "unused"), xp("b", "unused")]);
      expect(nav.controller.showInventoryDot()).toBe(true);
    });

    it("clears however the Inventory opens (pack modal, route)", async () => {
      const nav = host();
      await flush();
      profile([xp("a", "unused")]);
      expect(nav.controller.showInventoryDot()).toBe(true);
      // Another page doesn't count.
      window.dispatchEvent(
        new CustomEvent("showPage", { detail: "page-store" }),
      );
      expect(nav.controller.showInventoryDot()).toBe(true);
      window.dispatchEvent(
        new CustomEvent("showPage", { detail: "page-inventory" }),
      );
      expect(nav.controller.showInventoryDot()).toBe(false);
      profile([xp("a", "unused")]);
      expect(nav.controller.showInventoryDot()).toBe(false);
    });

    describe("with the Inventory already open", () => {
      // A page as index.html has it: an inline modal whose close() goes back
      // to the play page, the way BaseModal's does.
      function page(id: string) {
        const el = document.createElement("div") as HTMLDivElement & {
          isOpen(): boolean;
          open(): void;
          close(): void;
        };
        let open = false;
        el.id = id;
        el.className = "page-content hidden";
        el.setAttribute("inline", "");
        el.isOpen = () => open;
        el.open = () => {
          open = true;
        };
        el.close = () => {
          open = false;
          el.classList.add("hidden");
          window.showPage?.("page-play");
        };
        document.body.appendChild(el);
      }

      beforeEach(() => {
        page("page-inventory");
        page("page-item-store");
        initNavigation();
      });

      afterEach(() => {
        document.body.innerHTML = "";
        document.body.className = "";
        delete window.currentPageId;
        delete (window as { showPage?: unknown }).showPage;
      });

      it("marks the boosters seen when the profile arrives after it opened", async () => {
        const nav = host();
        await flush();
        window.showPage?.("page-inventory");
        profile([xp("a", "unused")]);
        expect(nav.controller.showInventoryDot()).toBe(false);
        // Saved as seen, not only hidden while it's open.
        window.showPage?.("page-play");
        profile([xp("a", "unused")]);
        expect(nav.controller.showInventoryDot()).toBe(false);
        // One that arrives after leaving is new.
        profile([xp("a", "unused"), xp("b", "unused")]);
        expect(nav.controller.showInventoryDot()).toBe(true);
      });

      it("also when the Inventory replaced another open page", async () => {
        const nav = host();
        await flush();
        window.showPage?.("page-item-store");
        window.showPage?.("page-inventory");
        // Closing the store re-entered showPage("page-play"), so
        // currentPageId doesn't say the Inventory is showing.
        expect(window.currentPageId).toBe("page-play");
        profile([xp("a", "unused")]);
        expect(nav.controller.showInventoryDot()).toBe(false);
      });
    });

    it("keeps each account's seen boosters apart", async () => {
      const nav = host();
      await flush();
      profile([xp("a1", "unused")], "pub-a");
      nav.controller.onInventoryClick();
      profile([xp("b1", "unused")], "pub-b");
      nav.controller.onInventoryClick();
      // Back on A: a1 was seen there, so no dot.
      profile([xp("a1", "unused")], "pub-a");
      expect(nav.controller.showInventoryDot()).toBe(false);
    });

    it("shows for an unseen Caps booster, and not for a kind it doesn't know", async () => {
      const nav = host();
      await flush();
      profile([{ ...xp("g", "unused"), kind: "gold" }]);
      expect(nav.controller.showInventoryDot()).toBe(false);
      profile([{ ...xp("c", "unused"), kind: "caps" }]);
      expect(nav.controller.showInventoryDot()).toBe(true);
    });

    it("doesn't show without an unused booster", async () => {
      const nav = host();
      await flush();
      for (const list of [
        undefined,
        [],
        [xp("a", "active"), xp("b", "queued")],
      ]) {
        profile(list);
        expect(nav.controller.showInventoryDot()).toBe(false);
      }
    });

    it("ranks the dots bell > Inventory > Store > Help", async () => {
      localStorage.setItem("newsSeenVersion", "v9.9.8");
      const nav = host();
      await flush();
      profile([xp("a", "unused")]);
      // A new release: only the bell.
      expect(nav.controller.showBellDot()).toBe(true);
      expect(nav.controller.showInventoryDot()).toBe(false);
      nav.controller.markVersionSeen();
      // Then the booster, over the new Store items.
      expect(nav.controller.showInventoryDot()).toBe(true);
      expect(nav.controller.showStoreDot()).toBe(false);
      expect(nav.controller.showHelpDot()).toBe(false);
      nav.controller.onInventoryClick();
      expect(nav.controller.showStoreDot()).toBe(true);
    });
  });
});
