import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  announceStaffTagSaved,
  staffTagConfirmations,
} from "../../src/client/StaffTagEvents";

// ─── Mocks (mirrors tests/client/clan/ClanModalTestUtils.ts factories) ──────

vi.mock("../../src/client/Api", () => ({
  getUserMe: vi.fn(async () => false as const),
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
  currentSessionSub: vi.fn(() => null as string | null),
  reauthAfterPortalChange: vi.fn(async () => false),
  sendMagicLink: vi.fn(async () => true),
  getAuthHeader: vi.fn(async () => "Bearer test-token"),
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
  showToast: vi.fn(),
  getDiscordAvatarUrl: vi.fn(() => null),
  copyToClipboard: vi.fn(),
  getMapName: vi.fn((m: string) => m),
  renderDuration: vi.fn(() => ""),
}));
vi.mock("@openfront/engine-lib/Format", () => ({
  renderNumber: vi.fn((n: number) => String(n)),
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

vi.stubGlobal("localStorage", {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
});

import { AccountModal } from "../../src/client/AccountModal";
import { getUserMe } from "../../src/client/Api";
import {
  currentSessionSub,
  discordLogin,
  googleLogin,
  linkGoogle,
  linkSteam,
} from "../../src/client/Auth";
import { fetchCosmetics } from "../../src/client/Cosmetics";
import { gamePortal } from "../../src/client/GamePortal";

function makeUserMe(
  overrides: Partial<UserMeResponse["user"]>,
): UserMeResponse {
  return {
    user: { ...overrides },
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    pendingWarnings: [],
    player: {
      publicId: "test-player",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
      currency: { soft: 100, hard: 10 },
    },
  };
}

describe("AccountModal — rendering", () => {
  let modal: AccountModal;

  beforeEach(async () => {
    if (!customElements.get("account-modal")) {
      customElements.define("account-modal", AccountModal);
    }
    modal = document.createElement("account-modal") as AccountModal;
    modal.setAttribute("inline", "");
    document.body.appendChild(modal);
    await modal.updateComplete;
  });

  afterEach(() => {
    document.body.removeChild(modal);
    vi.clearAllMocks();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  // Directly install a resolved userMeResponse and flip off the loading state,
  // bypassing onOpen()'s network calls — this mirrors ClanModalTestUtils'
  // setState() helper, but userMeResponse is a plain private field (not a Lit
  // @state), so we force a render manually afterward.
  async function setLoggedInUser(userMe: UserMeResponse): Promise<void> {
    (
      modal as unknown as { userMeResponse: UserMeResponse | null }
    ).userMeResponse = userMe;
    (modal as unknown as { isLoadingUser: boolean }).isLoadingUser = false;
    modal.requestUpdate();
    await modal.updateComplete;
  }

  // onOpen kicks off getUserMe(); let the microtasks settle before asserting on
  // the rendered output.
  async function flushOpen(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await modal.updateComplete;
  }

  describe("the player card header", () => {
    function withCard(owns: boolean): UserMeResponse {
      const me = makeUserMe({ email: "a@b.c" });
      me.player.username = "iamlewis";
      me.player.flares = owns ? ["cardBackground:bg_pacific"] : [];
      me.player.progress = {
        level: 80,
        prestige: 2,
        legend: false,
        xp: 204,
        xpInLevel: 204,
        xpForNext: 690,
      } as unknown as UserMeResponse["player"]["progress"];
      me.player.card = owns ? { background: "bg_pacific", trackers: [] } : null;
      return me;
    }

    it("a failed catalogue read is retried at the next opening; a good one is kept", async () => {
      const fetchMock = vi.mocked(fetchCosmetics);
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce(null);
      const openAsOwner = async () => {
        modal.open();
        await flushOpen();
        await setLoggedInUser(withCard(true));
        await flushOpen();
      };
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // Not on every render: offline, that would be a request loop.
      modal.requestUpdate();
      await flushOpen();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      modal.close();
      fetchMock.mockResolvedValueOnce({} as never);
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      modal.close();
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("account tab header is the player card for owners", async () => {
      await setLoggedInUser(withCard(true));
      expect(
        modal.querySelector("[data-account-card-header] player-card"),
      ).toBeTruthy();
      expect(
        modal.querySelector("[data-account-card-header] [data-xp-bar]"),
      ).toBeTruthy();
      // The header is one of the cards that animates.
      const card = modal.querySelector(
        "[data-account-card-header] player-card",
      ) as unknown as { animated: boolean };
      expect(card.animated).toBe(true);
      expect(modal.querySelector("[data-account-edit-card]")).toBeTruthy();
    });

    describe("on the Stats tab", () => {
      async function openStats(me: UserMeResponse): Promise<void> {
        await setLoggedInUser(me);
        (modal as unknown as { activeTab: string }).activeTab = "stats";
        modal.requestUpdate();
        await flushOpen();
      }

      it("an owner's player card heads the stats, with the XP under it", async () => {
        await openStats(withCard(true));
        const card = modal.querySelector(
          "[data-profile-with-card] player-card",
        ) as unknown as {
          view: { username: string; badge: { level: number } };
        } | null;
        expect(card?.view.username).toBe("iamlewis");
        expect(card?.view.badge.level).toBe(80);
        expect(
          modal.querySelector("[data-profile-with-card] [data-xp-bar]"),
        ).toBeTruthy();
      });

      it("an owner's player card shows with progression off", async () => {
        const me = withCard(true);
        delete me.player.progress;
        await openStats(me);
        expect(modal.querySelector("player-card")).toBeTruthy();
        expect(modal.querySelector("profile-card")).toBeNull();
      });

      it("without a card, or with none equipped, it stays the profile card", async () => {
        await openStats(withCard(false));
        expect(modal.querySelector("profile-card")).toBeTruthy();
        expect(modal.querySelector("player-card")).toBeNull();

        const unequipped = withCard(true);
        unequipped.player.card = { trackers: [] };
        await openStats(unequipped);
        expect(modal.querySelector("profile-card")).toBeTruthy();
        expect(modal.querySelector("player-card")).toBeNull();
      });
    });

    it("non-owners keep the profile card header and a get-a-background link", async () => {
      await setLoggedInUser(withCard(false));
      expect(modal.querySelector("player-card")).toBeNull();
      expect(modal.querySelector("profile-card")).toBeTruthy();
      expect(
        modal.querySelector("[data-account-get-card]")!.textContent,
      ).toContain("account_modal.get_card_background");
    });

    it("a background alone is the card: the header is the card", async () => {
      const me = withCard(false);
      me.player.flares = ["cardBackground:bg_pacific"];
      me.player.card = { background: "bg_pacific", trackers: [] };
      await setLoggedInUser(me);
      expect(modal.querySelector("player-card")).toBeTruthy();
      expect(modal.querySelector("[data-account-get-card]")).toBeNull();
    });

    it("an owner with no card equipped gets the profile card, and Edit card to equip one", async () => {
      const me = withCard(true);
      me.player.card = { trackers: [{ stat: "wins", value: 3 }] };
      await setLoggedInUser(me);
      expect(modal.querySelector("player-card")).toBeNull();
      expect(modal.querySelector("profile-card")).toBeTruthy();
      expect(modal.querySelector("[data-account-get-card]")).toBeNull();
      window.location.hash = "";
      (modal.querySelector("[data-account-edit-card]") as HTMLElement).click();
      expect(window.location.hash).toBe("#modal=inventory&tab=card");
    });

    it("Edit card opens the Inventory's Player card tab", async () => {
      await setLoggedInUser(withCard(true));
      window.location.hash = "";
      (modal.querySelector("[data-account-edit-card]") as HTMLElement).click();
      expect(window.location.hash).toBe("#modal=inventory&tab=card");
    });

    it("Get the card opens the Inventory's Player card tab too", async () => {
      await setLoggedInUser(withCard(false));
      window.location.hash = "";
      (modal.querySelector("[data-account-get-card]") as HTMLElement).click();
      expect(window.location.hash).toBe("#modal=inventory&tab=card");
    });

    it("connected accounts and the creator panel sit side by side", async () => {
      await setLoggedInUser(withCard(true));
      const panels = modal.querySelector("[data-account-panels]");
      expect(panels).toBeTruthy();
      expect(panels!.querySelector("creator-code-panel")).toBeTruthy();
    });
  });

  it("shows the Steam account (no link/login CTAs) for a Steam-primary user", async () => {
    const userMe = makeUserMe({
      steam: {
        steamId: "76561198000000001",
        personaName: "SnugglePuppy",
        avatarUrl: "https://cdn/x.jpg",
      },
    });
    await setLoggedInUser(userMe);

    // Logged-in Account tab is rendered (not the login-options screen).
    const steamHeader = modal.querySelector("steam-user-header");
    expect(steamHeader).toBeTruthy();

    // No login CTAs (Discord/Google login buttons, email field) — those only
    // render on the logged-out `renderLoginOptions()` screen.
    const text = modal.textContent ?? "";
    expect(text).not.toContain("main.login_discord");
    expect(text).not.toContain("main.login_google");

    // No Google-link CTA either — Steam is primary in v1, no linking UI.
    expect(text).not.toContain("account_modal.link_google");

    // Currency IS rendered for the Steam branch of renderLoggedInAs(); logging
    // out moved to the nav profile menu, so no log-out control here.
    expect(modal.querySelector("currency-display")).toBeTruthy();
    expect(text).not.toContain("nav_account_menu.log_out");
  });

  // The complement of the test above, and it earns its keep twice over:
  //
  // 1. It covers the direction the isSteamPrimary() primacy fix was about —
  //    a non-Steam user must keep their account-linking UI.
  // 2. It pins `account_modal.link_google` *positively*. The assertions above
  //    are negative checks against translation-key literals, which silently
  //    decay into no-ops if a key is ever renamed. Asserting the same key is
  //    present here means a rename breaks this test loudly instead.
  it("keeps the Google-link CTA for a Discord user (unaffected by the Steam branch)", async () => {
    const userMe = makeUserMe({
      discord: {
        id: "1",
        avatar: null,
        username: "player",
        global_name: null,
        discriminator: "0",
      },
    });
    await setLoggedInUser(userMe);

    const text = modal.textContent ?? "";

    // Discord takes the first branch of renderLoggedInAs() — no Steam header.
    expect(modal.querySelector("steam-user-header")).toBeNull();

    // The linking CTA a Steam-primary user does NOT get.
    expect(text).toContain("account_modal.link_google");

    // Still a logged-in view, not the login-options screen.
    expect(modal.querySelector("currency-display")).toBeTruthy();
    // Logging out lives in the nav profile menu now.
    expect(text).not.toContain("nav_account_menu.log_out");
  });

  // Desktop re-entry to the account-linking gate. The Electron preload exposes
  // `window.openfrontDesktop.showLinkGate()` for exactly this purpose; it is
  // absent entirely on plain web, which is the signal the action guards on.
  describe("desktop link-gate action", () => {
    function findLinkGateButton(): HTMLButtonElement | undefined {
      return Array.from(modal.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("account_modal.link_existing_account"),
      );
    }

    it("renders and calls showLinkGate() when the desktop bridge is present", async () => {
      const showLinkGate = vi.fn(async () => undefined);
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        showLinkGate,
      };

      const userMe = makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      });
      await setLoggedInUser(userMe);

      const button = findLinkGateButton();
      expect(button).toBeTruthy();

      button!.click();
      expect(showLinkGate).toHaveBeenCalledTimes(1);
    });

    it("does not render when the desktop bridge is absent (plain web)", async () => {
      const userMe = makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      });
      await setLoggedInUser(userMe);

      expect(findLinkGateButton()).toBeUndefined();
    });

    // Pins the resolved ambiguity from the plan: guard on the function we
    // actually call, not a sibling property. A bridge exposing `linkGate` but
    // no callable `showLinkGate` must not render a dead button.
    it("does not render when the bridge exists but showLinkGate is not a function", async () => {
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        linkGate: { open: vi.fn() },
      };

      const userMe = makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      });
      await setLoggedInUser(userMe);

      expect(findLinkGateButton()).toBeUndefined();
    });
  });
  // The duplicate-account rejection: the auth callback bounced us back with
  // `login=email_exists` rather than creating a second account, and the user
  // needs to be told why nothing happened and what to do instead.
  it("shows the duplicate-account error after a rejected sign-in", async () => {
    modal.open({ login: "email_exists" });
    await flushOpen();

    // Logged out, so the login options screen is what renders.
    const text = modal.textContent ?? "";
    expect(text).toContain("main.login_google");
    expect(text).toContain("account_modal.login_email_exists");
  });

  it("shows no login error on an ordinary open", async () => {
    modal.open();
    await flushOpen();

    const text = modal.textContent ?? "";
    expect(text).toContain("main.login_google");
    expect(text).not.toContain("account_modal.login_email_exists");
  });

  it("drops the error when the modal is reopened", async () => {
    modal.open({ login: "email_exists" });
    await flushOpen();
    expect(modal.textContent ?? "").toContain(
      "account_modal.login_email_exists",
    );

    modal.close();
    modal.open();
    await flushOpen();

    expect(modal.textContent ?? "").not.toContain(
      "account_modal.login_email_exists",
    );
  });

  // OPE-343. On the desktop shell the provider buttons cannot run an OAuth
  // redirect (the redirect_uri would be app://openfront), so Auth.ts routes
  // them through the shell's browser link flow -- and the captions must say
  // so, keyed on the same bridge check Auth.ts routes on. On the web the
  // login screen is untouched.
  describe("desktop login screen", () => {
    function findButtonByText(key: string): HTMLButtonElement | undefined {
      return Array.from(modal.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === key,
      );
    }

    it("captions the provider buttons as continuing in the browser when the bridge is present", async () => {
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        steam: {},
        showLinkGate: vi.fn(async () => undefined),
      };
      modal.open();
      await flushOpen();

      const text = modal.textContent ?? "";
      expect(text).toContain("account_modal.desktop_login_discord");
      expect(text).toContain("account_modal.desktop_login_google");
      expect(text).toContain("account_modal.desktop_sign_in_desc");
      expect(text).not.toContain("main.login_discord");
      expect(text).not.toContain("main.login_google");

      // Still the same handlers: the routing lives in Auth.ts, not here.
      findButtonByText("account_modal.desktop_login_discord")!.click();
      expect(discordLogin).toHaveBeenCalledTimes(1);
      findButtonByText("account_modal.desktop_login_google")!.click();
      expect(googleLogin).toHaveBeenCalledTimes(1);
    });

    it("hides Clear Session on Steam, where the ticket restores the session", async () => {
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        steam: {},
      };
      modal.open();
      await flushOpen();

      const text = modal.textContent ?? "";
      expect(text).toContain("account_modal.desktop_login_discord");
      expect(text).not.toContain("account_modal.clear_session");
    });

    it("keeps the web captions on plain web", async () => {
      modal.open();
      await flushOpen();

      const text = modal.textContent ?? "";
      expect(text).toContain("main.login_discord");
      expect(text).toContain("account_modal.clear_session");
      expect(text).toContain("main.login_google");
      expect(text).not.toContain("account_modal.desktop_login_discord");
      expect(text).not.toContain("account_modal.desktop_sign_in_desc");
    });

    // Label and behaviour must agree: Auth.ts never builds the web redirect
    // on any desktop shell (an older shell without showLinkGate gets an
    // update prompt), so the web caption is wrong on every shell, bridge or
    // not.
    it("keeps the browser captions when the bridge lacks showLinkGate", async () => {
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        steam: {},
        linkGate: {},
      };
      modal.open();
      await flushOpen();

      const text = modal.textContent ?? "";
      expect(text).toContain("account_modal.desktop_login_discord");
      expect(text).not.toContain("main.login_discord");
    });

    // The Google LINK button (a signed-in Discord/email account attaching
    // Google) goes to the website on desktop -- see linkGoogle in Auth.ts --
    // and its caption says so. Matched on the whole caption, since the web
    // key is a prefix of the desktop one.
    it("captions the Google link button as opening the website on desktop", async () => {
      (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
        steam: {},
        showLinkGate: vi.fn(async () => undefined),
      };
      await setLoggedInUser(
        makeUserMe({
          discord: {
            id: "1",
            avatar: null,
            username: "player",
            global_name: null,
            discriminator: "0",
          },
        }),
      );

      expect(findButtonByText("account_modal.link_google_on_web")).toBeTruthy();
      expect(findButtonByText("account_modal.link_google")).toBeUndefined();

      findButtonByText("account_modal.link_google_on_web")!.click();
      expect(linkGoogle).toHaveBeenCalledTimes(1);
    });
  });

  // OPE-115. The Steam link is PERMANENT: Steam recommends that users cannot
  // self-unlink Steam from an external account, so there is no unlink control
  // and the warning has to be readable before the click. Both halves are
  // asserted because a regression in either is invisible in review and
  // irreversible for the player who hits it.
  it("offers a Steam link with the permanence warning to a Discord user", async () => {
    await setLoggedInUser(
      makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      }),
    );

    const text = modal.textContent ?? "";
    expect(text).toContain("account_modal.link_steam");
    // The warning, before the click — afterwards the link already exists.
    expect(text).toContain("account_modal.link_steam_permanent");
  });

  it("shows the linked Steam account and NO unlink control", async () => {
    await setLoggedInUser(
      makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
        steam: {
          steamId: "76561198000000001",
          personaName: "SnugglePuppy",
          avatarUrl: "https://cdn/x.jpg",
        },
      }),
    );

    const text = modal.textContent ?? "";
    // The linked state, not the CTA.
    expect(text).toContain("account_modal.linked_to_steam");
    // The attached account is NAMED, not just reported as linked: a wrong link
    // cannot be undone by the player, so noticing it immediately is what makes
    // a support fix possible.
    //
    // querySelectorAll with a length, NOT querySelector: the singular form is
    // true for one header OR two, which is exactly how a duplicate render got
    // past this test. renderAccountTab already renders the header for every
    // branch, so the Steam row must not render its own.
    expect(modal.querySelectorAll("steam-user-header")).toHaveLength(1);
    // The explanation for why there is no unlink button stays visible.
    expect(text).toContain("account_modal.link_steam_permanent");
    // There is no unlink affordance anywhere, by key or by label.
    expect(text).not.toContain("unlink");
    expect(text).not.toContain("Unlink");
  });

  it("starts the Steam link when the button is clicked", async () => {
    await setLoggedInUser(
      makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      }),
    );

    const button = Array.from(modal.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes("account_modal.link_steam"),
    );
    expect(button).toBeTruthy();
    button!.click();
    await modal.updateComplete;

    expect(linkSteam).toHaveBeenCalledTimes(1);
  });

  it("offers no Steam sign-in or link inside the desktop shell", async () => {
    // A shell player already holds the Steam identity through the native
    // ticket, so both surfaces would be no-ops that look like options.
    (window as unknown as { openfrontDesktop: unknown }).openfrontDesktop = {
      steam: {},
    };
    await setLoggedInUser(
      makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "player",
          global_name: null,
          discriminator: "0",
        },
      }),
    );

    const text = modal.textContent ?? "";
    expect(text).not.toContain("account_modal.link_steam");
    expect(text).not.toContain("main.login_steam");
  });

  // Pins main.login_steam POSITIVELY. The desktop-shell test above asserts its
  // absence against a translation-key literal, which decays into a no-op if
  // the key is ever renamed; this one breaks loudly instead.
  it("offers Sign in with Steam on the logged-out web login screen", async () => {
    (modal as unknown as { userMeResponse: unknown }).userMeResponse = null;
    (modal as unknown as { isLoadingUser: boolean }).isLoadingUser = false;
    modal.requestUpdate();
    await modal.updateComplete;

    const text = modal.textContent ?? "";
    expect(text).toContain("main.login_steam");
    expect(text).toContain("main.login_discord");
  });

  // Web sign-in never creates an account, so this is an ordinary outcome and
  // the message has to name the two routes that do work.
  it("explains that no account uses this Steam account yet", async () => {
    (modal as unknown as { userMeResponse: unknown }).userMeResponse = null;
    (modal as unknown as { isLoadingUser: boolean }).isLoadingUser = false;
    (modal as unknown as { loginError: string }).loginError = "no_account";
    modal.requestUpdate();
    await modal.updateComplete;

    const text = modal.textContent ?? "";
    expect(text).toContain("account_modal.login_no_account");
    expect(text).not.toContain("account_modal.login_email_exists");
  });

  it("takes a saved 'Show staff tag' choice for its own account, keeping the rest", async () => {
    const me = makeUserMe({ email: "a@b.c" });
    me.player.username = "Quill";
    (me.player as any).staffRole = "mod";
    (me.player as any).showStaffTag = true;
    await setLoggedInUser(me);
    const held = () =>
      (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse;
    announceStaffTagSaved({ publicId: "someone-else", showStaffTag: false });
    expect((held().player as any).showStaffTag).toBe(true);
    announceStaffTagSaved({
      publicId: me.player.publicId,
      showStaffTag: false,
    });
    expect((held().player as any).showStaffTag).toBe(false);
    expect(held().player.username).toBe("Quill");
  });

  describe("its own profile reads and a 'Show staff tag' save", () => {
    type Refresh = { refreshUserMe(): Promise<UserMeResponse | false> };
    const staffMe = (show: boolean) => {
      const me = makeUserMe({ email: "a@b.c" });
      (me.player as any).staffRole = "mod";
      (me.player as any).showStaffTag = show;
      return me;
    };
    const held = () =>
      (modal as unknown as { userMeResponse: UserMeResponse }).userMeResponse;
    // A read held open until `land` is called with what the server says.
    function heldRead() {
      let land!: (me: UserMeResponse) => void;
      vi.mocked(getUserMe).mockImplementationOnce(
        () => new Promise((resolve) => (land = resolve)),
      );
      return (me: UserMeResponse) => land(me);
    }
    function broadcasts() {
      const seen: (UserMeResponse | false)[] = [];
      const listener = (e: Event) =>
        seen.push((e as CustomEvent<UserMeResponse | false>).detail);
      document.addEventListener("userMeResponse", listener);
      return {
        seen,
        stop: () => document.removeEventListener("userMeResponse", listener),
      };
    }

    it("applies a save confirmed while the read was out", async () => {
      const land = heldRead();
      const read = (modal as unknown as Refresh).refreshUserMe();
      announceStaffTagSaved({ publicId: "test-player", showStaffTag: false });
      const { seen, stop } = broadcasts();
      land(staffMe(true));
      const fresh = await read;
      stop();
      expect((fresh as any).player.showStaffTag).toBe(false);
      expect((seen[0] as any).player.showStaffTag).toBe(false);
    });

    it("still applies it when the save's own re-read was broadcast first", async () => {
      const land = heldRead();
      const read = (modal as unknown as Refresh).refreshUserMe();
      announceStaffTagSaved({ publicId: "test-player", showStaffTag: false });
      // The save's follow-up read lands first and is broadcast.
      document.dispatchEvent(
        new CustomEvent("userMeResponse", { detail: staffMe(false) }),
      );
      land(staffMe(true));
      const fresh = await read;
      expect((fresh as any).player.showStaffTag).toBe(false);
    });

    it("keeps what the server says for a read that starts after the save", async () => {
      announceStaffTagSaved({ publicId: "test-player", showStaffTag: false });
      // Turned back on elsewhere (another device), so this tab never heard.
      const land = heldRead();
      const read = (modal as unknown as Refresh).refreshUserMe();
      const { seen, stop } = broadcasts();
      land(staffMe(true));
      const fresh = await read;
      stop();
      expect((fresh as any).player.showStaffTag).toBe(true);
      expect((seen[0] as any).player.showStaffTag).toBe(true);
    });

    it("adopts a read that started after the save as the server has it", () => {
      announceStaffTagSaved({ publicId: "test-player", showStaffTag: false });
      const before = staffTagConfirmations();
      (
        modal as unknown as {
          adoptUserMe(u: UserMeResponse, b: boolean, before: number): void;
        }
      ).adoptUserMe(staffMe(true), false, before);
      expect((held().player as any).showStaffTag).toBe(true);
    });
  });

  describe("handlePortalSignIn", () => {
    it("dispatches userMeResponse and sets portalUser when initial exchange fails but getUserMe retry succeeds", async () => {
      const portalProfile = { username: "PortalUser", id: "portal-1" };
      const freshMe = makeUserMe({
        discord: {
          id: "1",
          avatar: null,
          username: "PortalUser",
          global_name: null,
          discriminator: "0",
        },
      });
      vi.spyOn(gamePortal, "showAuthPrompt").mockResolvedValue(undefined);
      vi.spyOn(gamePortal, "getUserProfile").mockResolvedValue(
        portalProfile as any,
      );
      vi.mocked(currentSessionSub).mockReturnValue(null);
      vi.mocked(getUserMe).mockImplementationOnce(async () => {
        vi.mocked(currentSessionSub).mockReturnValue("portal-sub-1");
        return freshMe;
      });

      const seen: unknown[] = [];
      const onUserMe = (e: Event) => seen.push((e as CustomEvent).detail);
      document.addEventListener("userMeResponse", onUserMe);
      try {
        await (
          modal as unknown as { handlePortalSignIn(): Promise<void> }
        ).handlePortalSignIn();
      } finally {
        document.removeEventListener("userMeResponse", onUserMe);
      }

      expect(seen).toEqual([freshMe]);
      expect((modal as unknown as { portalUser: unknown }).portalUser).toEqual(
        portalProfile,
      );
    });
  });
});
