import type {
  PrestigeResponse,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mocks as in AccountModal.rendering.test.ts.
vi.mock("../../src/client/Api", () => ({
  getUserMe: vi.fn(async () => false as const),
  fetchUserMeUncached: vi.fn(async () => false as const),
  invalidateUserMe: vi.fn(),
  fetchPlayerById: vi.fn(async () => null),
  setMarketingConsent: vi.fn(async () => true),
  getApiBase: vi.fn(() => ""),
}));

vi.mock("../../src/client/Auth", () => ({
  discordLogin: vi.fn(),
  googleLogin: vi.fn(),
  linkGoogle: vi.fn(async () => true),
  linkSteam: vi.fn(async () => true),
  steamLogin: vi.fn(),
  logOut: vi.fn(async () => true),
  reauthAfterPortalChange: vi.fn(async () => false),
  sendMagicLink: vi.fn(async () => true),
  getAuthHeader: vi.fn(async () => "Bearer test-token"),
  currentSessionSub: vi.fn(() => "sub-a"),
  isOtherSession: vi.fn(() => false),
  currentPublicId: vi.fn(() => null),
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
  showToast: vi.fn(),
  getDiscordAvatarUrl: vi.fn(() => null),
  copyToClipboard: vi.fn(),
  renderNumber: vi.fn((n: number) => String(n)),
  getMapName: vi.fn((m: string) => m),
  renderDuration: vi.fn(() => ""),
}));

vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: vi.fn(() => false),
    getUserProfile: vi.fn(async () => null),
    showAuthPrompt: vi.fn(async () => null),
    isAvailable: false,
  },
}));

vi.mock("../../src/client/Cosmetics", () => ({
  fetchCosmetics: vi.fn(async () => null),
  translateCosmetic: vi.fn((v: unknown) => v),
}));

vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
}));

vi.stubGlobal("localStorage", {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
});

import { AccountModal } from "../../src/client/AccountModal";
import {
  fetchPlayerById,
  fetchUserMeUncached,
  getUserMe,
  invalidateUserMe,
} from "../../src/client/Api";
import { currentPublicId, isOtherSession } from "../../src/client/Auth";
import type { PrestigeFlow } from "../../src/client/components/PrestigeFlow";
import { gamePortal, type PortalUser } from "../../src/client/GamePortal";
import { showInGameAlert } from "../../src/client/InGameModal";

const AT_100 = {
  prestige: 3,
  level: 100,
  xpInLevel: 0,
  xpForNext: 0,
  lifetimeXp: 820000,
  legend: false,
  canPrestige: true,
};
const AFTER = { ...AT_100, prestige: 4, level: 1, xpForNext: 150 };
const REWARD = {
  id: "r1",
  currencyType: "soft" as const,
  amount: "5000",
  reason: "prestige",
  note: null,
};

function userMe(
  progress: typeof AT_100,
  rewards: (typeof REWARD)[] = [],
): UserMeResponse {
  return {
    user: { discord: { id: "1", username: "lewis" } },
    player: {
      publicId: "me",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
      currency: { soft: 100, hard: 10 },
      progress,
      rewards,
    },
  } as unknown as UserMeResponse;
}

describe("AccountModal — after a prestige", () => {
  let modal: AccountModal;
  let broadcasts: UserMeResponse[];
  const onUserMe = (e: Event) =>
    broadcasts.push((e as CustomEvent<UserMeResponse>).detail);

  beforeEach(async () => {
    if (!customElements.get("account-modal")) {
      customElements.define("account-modal", AccountModal);
    }
    broadcasts = [];
    document.addEventListener("userMeResponse", onUserMe);
    modal = document.createElement("account-modal") as AccountModal;
    modal.setAttribute("inline", "");
    document.body.appendChild(modal);
    await modal.updateComplete;
    // Signed in at level 100, the reward already listed.
    (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse =
      userMe(AT_100, [REWARD]);
    (modal as unknown as { isLoadingUser: boolean }).isLoadingUser = false;
    modal.requestUpdate();
    await modal.updateComplete;
  });

  afterEach(() => {
    document.removeEventListener("userMeResponse", onUserMe);
    modal.remove();
    vi.clearAllMocks();
  });

  const flow = () => modal.querySelector("prestige-flow")!;
  const own = () =>
    (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse;
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 0));
    await modal.updateComplete;
  };

  it("tells the rewards panel a linked account is signed in", () => {
    const panel = modal.querySelector("rewards-panel") as unknown as {
      signedIn: boolean;
    } | null;
    expect(panel).not.toBeNull();
    expect(panel!.signedIn).toBe(true);
  });

  it("opens the prestige flow on the press", async () => {
    // Already on its way: the card offers Prestige.
    await modal.loadPrestigeFlow();
    expect(customElements.get("prestige-flow")).toBeDefined();
    modal
      .querySelector("profile-card")!
      .dispatchEvent(
        new CustomEvent("prestige-request", { bubbles: true, composed: true }),
      );
    await vi.waitFor(() =>
      expect((flow() as unknown as PrestigeFlow).isOpen).toBe(true),
    );
  });

  it("a card owner's header still offers Prestige", async () => {
    // The player card replaces the compact profile card for an owner; the
    // Prestige press must not go with it.
    const me = userMe(AT_100, [REWARD]);
    me.player.flares = ["cardBackground:bg_pacific"];
    me.player.card = { background: "bg_pacific", trackers: [] };
    (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse =
      me;
    await settle();
    expect(modal.querySelector("[data-account-card-header]")).not.toBeNull();
    expect(modal.querySelector("profile-card")).toBeNull();
    await modal.loadPrestigeFlow();
    const press = modal.querySelector<HTMLButtonElement>(
      "[data-account-card-header] [data-account-prestige]",
    );
    expect(press?.textContent).toContain("prestige.button");
    press!.click();
    await vi.waitFor(() =>
      expect((flow() as unknown as PrestigeFlow).isOpen).toBe(true),
    );
  });

  it("a card owner who can't prestige sees the XP bar, no Prestige", async () => {
    const me = userMe({ ...AT_100, canPrestige: false });
    me.player.flares = ["cardBackground:bg_pacific"];
    me.player.card = { background: "bg_pacific", trackers: [] };
    (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse =
      me;
    await settle();
    expect(modal.querySelector("[data-account-prestige]")).toBeNull();
  });

  it("fetches the prestige flow when /users/@me lands, not on render", async () => {
    const load = vi.fn(async () => undefined);
    modal.loadPrestigeFlow = load;
    modal.requestUpdate();
    await modal.updateComplete;
    expect(modal.querySelector("profile-card")).not.toBeNull();
    expect(load).not.toHaveBeenCalled();

    // Opening reads /users/@me: a player who can prestige.
    vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
    modal.open();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await settle();
    modal.requestUpdate();
    await modal.updateComplete;
    expect(load).toHaveBeenCalledTimes(1);

    // A broadcast /users/@me (the header's re-read, a sign-in) too.
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: userMe(AT_100) }),
    );
    expect(load).toHaveBeenCalledTimes(2);

    // Not for a player who can't.
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: userMe({ ...AFTER, canPrestige: false }),
      }),
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  describe("opened from a Prestige link (prestige=1)", () => {
    // No flow on the page (a portal player's sign-in) counts as not open.
    const isOpen = () =>
      (flow() as unknown as PrestigeFlow | null)?.isOpen ?? false;

    beforeEach(async () => {
      await modal.loadPrestigeFlow();
      window.location.hash = "#modal=account&prestige=1";
    });

    afterEach(() => {
      history.replaceState(null, "", window.location.pathname);
      vi.restoreAllMocks();
    });

    // The Prestige link's own /users/@me read, released when the test wants.
    function deferredFresh() {
      let resolve!: (me: UserMeResponse | false) => void;
      vi.mocked(fetchUserMeUncached).mockReturnValueOnce(
        new Promise<UserMeResponse | false>((r) => (resolve = r)),
      );
      return (me: UserMeResponse | false) => resolve(me);
    }

    // The page's read (cached) and the link's own (fresh).
    function reads(cached: UserMeResponse, fresh: UserMeResponse | false) {
      vi.mocked(getUserMe).mockResolvedValueOnce(cached);
      vi.mocked(fetchUserMeUncached).mockResolvedValueOnce(fresh);
    }

    it("decides on a fresh /users/@me, not the cached one", async () => {
      // The cached account is still at level 99; the fresh one is at 100.
      const at99 = {
        ...AT_100,
        level: 99,
        xpForNext: 2000,
        canPrestige: false,
      };
      reads(userMe(at99), userMe(AT_100));
      const open = vi.spyOn(
        customElements.get("prestige-flow")!.prototype as PrestigeFlow,
        "open",
      );
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(isOpen()).toBe(true));
      expect(open).toHaveBeenCalledWith(AT_100);
      // The shared cache is left alone: a failed read can't sign the page out.
      expect(invalidateUserMe).not.toHaveBeenCalled();
      // The page and the header take the fresh account in place of the old.
      expect(own().player.progress).toEqual(AT_100);
      expect(broadcasts[broadcasts.length - 1]?.player.progress).toEqual(
        AT_100,
      );
    });

    it("after a cancel, the card's own Prestige opens it again", async () => {
      const at99 = {
        ...AT_100,
        level: 99,
        xpForNext: 2000,
        canPrestige: false,
      };
      reads(userMe(at99), userMe(AT_100));
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(isOpen()).toBe(true));
      // Escape cancels the confirmation.
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await vi.waitFor(() => expect(isOpen()).toBe(false));
      modal.querySelector("profile-card")!.dispatchEvent(
        new CustomEvent("prestige-request", {
          bubbles: true,
          composed: true,
        }),
      );
      await vi.waitFor(() => expect(isOpen()).toBe(true));
    });

    it("still reads afresh when the cached /users/@me is a failure", async () => {
      // An earlier failed read stays cached as false; the server is back.
      (
        modal as unknown as { userMeResponse: UserMeResponse | null }
      ).userMeResponse = null;
      vi.mocked(getUserMe).mockResolvedValueOnce(false);
      vi.mocked(fetchUserMeUncached).mockResolvedValueOnce(userMe(AT_100));
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(isOpen()).toBe(true));
      expect(own().player.progress).toEqual(AT_100);
      expect(invalidateUserMe).not.toHaveBeenCalled();
      // What a normal load starts: the stats and clan tag behind the tabs.
      expect(fetchPlayerById).toHaveBeenCalledWith("me");
    });

    it("drops the read when another session took over meanwhile", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      const answer = deferredFresh();
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      vi.mocked(isOtherSession).mockReturnValue(true);
      answer(userMe(AT_100));
      await settle();
      await settle();
      vi.mocked(isOtherSession).mockReturnValue(false);
      expect(broadcasts).toHaveLength(0);
      expect(isOpen()).toBe(false);
    });

    it("drops the read when the session's player is another", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      const answer = deferredFresh();
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      vi.mocked(currentPublicId).mockReturnValue("someone-else");
      answer(userMe(AT_100));
      await settle();
      await settle();
      vi.mocked(currentPublicId).mockReturnValue(null);
      expect(broadcasts).toHaveLength(0);
      expect(isOpen()).toBe(false);
    });

    it("keeps the new account when one is broadcast mid-read", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      const answer = deferredFresh();
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      const other = userMe(AT_100);
      other.player.publicId = "other";
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: other }),
      );
      answer(userMe(AT_100));
      await settle();
      await settle();
      expect(broadcasts).toEqual([other]);
      expect(own().player.publicId).toBe("other");
      expect(isOpen()).toBe(false);
    });

    it("doesn't broadcast over a newer read of the same account", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      const answer = deferredFresh();
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      const newer = userMe(AT_100);
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: newer }),
      );
      answer(userMe(AT_100));
      await vi.waitFor(() => expect(isOpen()).toBe(true));
      expect(broadcasts).toEqual([newer]);
    });

    it("keeps the fresh account's stats when the page's land last", async () => {
      type Profile = Awaited<ReturnType<typeof fetchPlayerById>>;
      const answers: ((p: Profile) => void)[] = [];
      vi.mocked(fetchPlayerById)
        .mockReturnValueOnce(new Promise((r) => answers.push(r)))
        .mockReturnValueOnce(new Promise((r) => answers.push(r)));
      reads(userMe(AT_100), userMe(AT_100));
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchPlayerById).toHaveBeenCalledTimes(2));
      const profile = (displayClanTag: string) =>
        ({ stats: {}, displayClanTag }) as unknown as Profile;
      answers[1](profile("NEW"));
      await settle();
      answers[0](profile("OLD"));
      await settle();
      expect(
        (modal as unknown as { displayClanTag: string }).displayClanTag,
      ).toBe("NEW");
    });

    it("puts nothing up when the fresh read fails", async () => {
      reads(userMe(AT_100), false);
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      await settle();
      await settle();
      expect(isOpen()).toBe(false);
      expect(invalidateUserMe).not.toHaveBeenCalled();
    });

    it("puts nothing up once Account has closed", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      const answer = deferredFresh();
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      modal.close();
      answer(userMe(AT_100));
      await settle();
      await settle();
      expect(isOpen()).toBe(false);
    });

    it("neither opens nor reports a load that ends after Account closed", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const fails: ((err: Error) => void)[] = [];
      const load = vi.fn(
        () => new Promise<unknown>((_, reject) => fails.push(reject)),
      );
      modal.loadPrestigeFlow = load;
      reads(userMe(AT_100), userMe(AT_100));
      modal.open({ prestige: "1" });
      // The page read's prefetch, then the fresh account's (this modal's
      // userMeResponse listener and adoptUserMe), then the request's own load.
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(4));
      modal.close();
      for (const fail of fails) fail(new Error("offline"));
      await settle();
      await settle();
      expect(showInGameAlert).not.toHaveBeenCalled();
      expect(isOpen()).toBe(false);
    });

    it("waits for a portal player's profile, then puts it up", async () => {
      // A portal session: no linked identity, signed in through the portal.
      const me = userMe(AT_100);
      (me as unknown as { user: object }).user = {};
      let profile!: (user: PortalUser) => void;
      vi.spyOn(gamePortal, "isOnGamePortal").mockReturnValue(true);
      vi.spyOn(gamePortal, "getUserProfile").mockReturnValue(
        new Promise<PortalUser>((r) => (profile = r)),
      );
      reads(me, me);
      modal.open({ prestige: "1" });
      await settle();
      await settle();
      // Still the portal sign-in: not asked yet, and not lost either.
      expect(isOpen()).toBe(false);
      profile({ username: "poki-player", profilePictureUrl: null });
      await vi.waitFor(() => expect(isOpen()).toBe(true));
    });

    it("puts the confirmation up once /users/@me says it can prestige", async () => {
      reads(userMe(AT_100), userMe(AT_100));
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(isOpen()).toBe(true));
      // One-shot: gone from the URL, so a refresh doesn't ask again.
      expect(window.location.hash).toBe("#modal=account");
    });

    it("just shows the page for a player who can't prestige", async () => {
      // Already done in another tab: the fresh read says so.
      reads(userMe(AT_100), userMe({ ...AFTER, canPrestige: false }));
      modal.open({ prestige: "1" });
      await vi.waitFor(() => expect(fetchUserMeUncached).toHaveBeenCalled());
      await settle();
      await settle();
      expect(isOpen()).toBe(false);
      expect(window.location.hash).toBe("#modal=account");
    });

    it("doesn't put it up on an ordinary opening", async () => {
      vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AT_100));
      modal.open();
      await vi.waitFor(() => expect(getUserMe).toHaveBeenCalled());
      await settle();
      await settle();
      expect(isOpen()).toBe(false);
    });
  });

  it("says so when the prestige flow can't be fetched", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    modal.loadPrestigeFlow = () => Promise.reject(new Error("offline"));
    modal
      .querySelector("profile-card")!
      .dispatchEvent(
        new CustomEvent("prestige-request", { bubbles: true, composed: true }),
      );
    await vi.waitFor(() =>
      expect(showInGameAlert).toHaveBeenCalledWith("prestige.load_failed"),
    );
  });

  it("shows the new rank, lists a replayed reward once, and tells the header", async () => {
    vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AFTER, [REWARD]));
    flow().dispatchEvent(
      new CustomEvent<PrestigeResponse>("prestiged", {
        detail: { progress: AFTER, rewards: [REWARD] },
      }),
    );
    await settle();

    expect(own().player.progress).toEqual(AFTER);
    expect(own().player.rewards).toHaveLength(1);
    expect(invalidateUserMe).toHaveBeenCalled();
    // The header's account menu re-renders on this event.
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].player.progress).toEqual(AFTER);
  });

  it("reloads and says so when the server refuses", async () => {
    vi.mocked(getUserMe).mockResolvedValueOnce(userMe(AFTER));
    flow().dispatchEvent(new CustomEvent("prestige-stale"));
    await settle();

    expect(broadcasts).toHaveLength(1);
    expect(own().player.progress).toEqual(AFTER);
    expect(showInGameAlert).toHaveBeenCalledWith("prestige.stale");
  });

  it("asks for a reload when the account can't be re-read", async () => {
    vi.mocked(getUserMe).mockResolvedValueOnce(false);
    flow().dispatchEvent(new CustomEvent("prestige-stale"));
    await settle();

    // Nothing is broadcast: a failed read must not look like signing out.
    expect(broadcasts).toHaveLength(0);
    expect(showInGameAlert).toHaveBeenCalledWith("prestige.stale_failed");
  });
});
