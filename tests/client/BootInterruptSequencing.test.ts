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

// Drives Main's boot sequence against a REAL <username-input>, because the
// thing under test is an interaction between the two: whether the lapse notice
// actually spoke. A stubbed component would answer whatever the stub was told
// to, which is exactly the assumption that was wrong.
const { onCrazyGames, showInGameAlert, translations } = vi.hoisted(() => ({
  onCrazyGames: { value: false },
  showInGameAlert: vi.fn(async (_message: string) => true),
  // Stands in for <lang-selector>: when false, translateText echoes the key
  // back, which is what it really does before the language files land.
  translations: { loaded: true },
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameAlert: (message: string) => showInGameAlert(message),
  showInGameConfirm: vi.fn(async () => false),
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, vars?: Record<string, unknown>) =>
    translations.loaded ? `t(${key})${vars ? JSON.stringify(vars) : ""}` : key,
  showToast: vi.fn(),
}));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: () => onCrazyGames.value,
    getUsername: vi.fn(async () => null),
    addAuthListener: vi.fn(),
  },
}));
vi.mock("../../src/client/SteamSDK", () => ({
  steamSDK: { isOnSteam: () => false, getUser: vi.fn(async () => null) },
}));

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import {
  lapseShownAfterDispatch,
  nextBootInterrupt,
  nextBootInterruptResolvingSkinDrop,
  runBootInterrupt,
  type BootInterruptPorts,
} from "../../src/client/BootInterrupts";
import type { ResolvedCosmetic } from "../../src/client/Cosmetics";
import { LAPSE_NOTICE_KEY } from "../../src/client/PlayerName";
import {
  resetSteamSkinDropForTest,
  steamSkinDropDueThisLaunch,
  steamSkinDropWhenClean,
} from "../../src/client/SteamSkinDrop";
import { UsernameInput } from "../../src/client/UsernameInput";

// Lapsed, still inside the grace window, and holding unclaimed rewards — the
// pair that collides.
function lapsedWithRewards(): UserMeResponse {
  return {
    user: { email: "player@example.com" },
    player: {
      publicId: "p",
      usernameStatus: "claimed",
      usernameBase: "RyanTheGreat",
      username: "RyanTheGreat",
      usernameClaimExpiresAt: "2099-01-01T00:00:00.000Z",
      nextUsernameChangeAt: null,
      rewards: [{ id: "r1" }],
    },
  } as unknown as UserMeResponse;
}

describe("boot sequencing against a real <username-input>", () => {
  let el: UsernameInput;

  // Main's onUserMe, reduced to the parts that decide which interrupt wins.
  // Kept in the same order as Main.ts: snapshot, dispatch, compare, sequence.
  async function boot(userMe: UserMeResponse) {
    // The snapshot is the caller's job and has to predate the getUserMe()
    // await; everything after it — dispatch, then compare — belongs to
    // lapseShownAfterDispatch, which is the same function Main calls. Calling
    // it here rather than re-implementing the sequence is the point: a change
    // to the order inside it fails these tests instead of passing them.
    const shown = lapseShownAfterDispatch(
      userMe,
      localStorage.getItem(LAPSE_NOTICE_KEY),
      () => {
        document.dispatchEvent(
          new CustomEvent("userMeResponse", { detail: userMe, bubbles: true }),
        );
      },
      () => localStorage.getItem(LAPSE_NOTICE_KEY),
    );
    await el.updateComplete;

    const calls = { navigated: [] as string[], rewardsOpened: 0 };
    const ports: BootInterruptPorts = {
      translate: (key) => `t(${key})`,
      confirm: async () => false,
      alert: async () => {},
      tierName: (tier) => tier,
      navigate: (hash) => calls.navigated.push(hash),
      openRewards: () => calls.rewardsOpened++,
      storeClaimPrompt: () => {},
      updateSteamGrant: () => {},
      markNoticeSeen: () => {},
      markMessageSeen: () => {},
      openSteamSkinDrop: async () => "dismiss",
      equipCosmetic: () => {},
      markPromotionsPromptSeen: () => {},
      setHidePromotions: () => {},
      now: () => Date.now(),
    };
    const player = userMe.player;
    const interrupt = nextBootInterrupt({
      cleanHomepage: true,
      usernameStatus: player.usernameStatus,
      username: player.username,
      usernameBase: player.usernameBase,
      lapseNoticeDue: shown,
      grantWelcomeDue: false,
      grantEndedDue: false,
      grantStringsReady: true,
      steamNotice: null,
      steamNoticeStringsReady: true,
      rewardCount: (player.rewards ?? []).length,
      claimPromptDue: true,
      claimStringsReady: true,
      reportThanksDue: false,
      reportThanksStringsReady: true,
      steamSkinDropDue: false,
      steamSkinDropStringsReady: true,
      promotionsPromptDue: false,
      promotionsPromptStringsReady: true,
      giftEndingDue: false,
      giftEndingStringsReady: true,
      renewalPushedDue: false,
      renewalPushedStringsReady: true,
    });
    await runBootInterrupt(
      interrupt,
      {
        claimStore: {},
        grantStore: {},
        publicId: "p",
        steamNotice: null,
        steamSkinDrop: null,
      },
      ports,
    );
    return { interrupt, ...calls };
  }

  // Exactly ONE element for the whole file. <username-input> registers its
  // userMeResponse listener on `document` and never removes it, so a detached
  // instance still announces — a second element would answer the dispatch
  // alongside this one and write the marker under it.
  beforeAll(async () => {
    if (!customElements.get("username-input")) {
      customElements.define("username-input", UsernameInput);
    }
    el = document.createElement("username-input") as UsernameInput;
    document.body.appendChild(el);
    await el.updateComplete;
  });

  afterAll(() => {
    el?.remove();
  });

  beforeEach(() => {
    localStorage.clear();
    translations.loaded = true;
    showInGameAlert.mockClear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("stands aside for a lapse notice that actually spoke", async () => {
    const result = await boot(lapsedWithRewards());
    expect(showInGameAlert).toHaveBeenCalledTimes(1);
    expect(result.interrupt).toBe("lapse-notice");
    // The whole point of naming it in the ordering: nothing else opens on top.
    expect(result.rewardsOpened).toBe(0);
  });

  // The same bail, for the other reason announceLapse has: translateText
  // echoes the key back until the language files land, and announcing the
  // literal string "username.lapse_notice" would burn the one-shot marker.
  it("falls through to rewards when the strings have not landed", async () => {
    translations.loaded = false;
    const result = await boot(lapsedWithRewards());
    expect(showInGameAlert).not.toHaveBeenCalled();
    expect(result.interrupt).toBe("rewards");
    expect(result.rewardsOpened).toBe(1);
  });

  // Second boot: the marker is already stored, so nothing is owed and nothing
  // was written this time either. Rewards gets its turn.
  it("gives rewards the next boot, once the notice has been said", async () => {
    await boot(lapsedWithRewards());
    showInGameAlert.mockClear();
    const result = await boot(lapsedWithRewards());
    expect(showInGameAlert).not.toHaveBeenCalled();
    expect(result.interrupt).toBe("rewards");
    expect(result.rewardsOpened).toBe(1);
  });
});

describe("the Steam skin drop in the boot sequence", () => {
  const drop = {
    type: "skin" as const,
    name: "mountain",
    colorPalette: null,
    notice: "steam_skin:mountain",
  };
  const entry = {
    type: "skin",
    cosmetic: null,
    colorPalette: null,
    relationship: "owned",
    key: "skin:mountain",
  } as ResolvedCosmetic;

  // Main's wiring, reduced: the same helper and the same ordering call.
  async function boot(
    catalog: ResolvedCosmetic[],
    rewardCount: number,
    homepageIsClean: () => boolean = () => true,
    fetchCatalog: () => Promise<Cosmetics | null> = async () =>
      ({}) as Cosmetics,
    grantEndedDue = false,
  ) {
    const calls = {
      opened: [] as ResolvedCosmetic[],
      seen: [] as string[],
      rewardsOpened: 0,
      catalogFetches: 0,
      alerts: 0,
    };
    const countedFetch = () => {
      calls.catalogFetches++;
      return fetchCatalog();
    };
    const { interrupt, steamSkinDrop } =
      await nextBootInterruptResolvingSkinDrop(
        {
          cleanHomepage: homepageIsClean(),
          usernameStatus: "claimed",
          username: "p",
          usernameBase: "p",
          lapseNoticeDue: false,
          grantWelcomeDue: false,
          grantEndedDue,
          grantStringsReady: true,
          steamNotice: null,
          steamNoticeStringsReady: true,
          rewardCount,
          claimPromptDue: false,
          claimStringsReady: true,
          reportThanksDue: false,
          reportThanksStringsReady: true,
          giftEndingDue: false,
          giftEndingStringsReady: true,
          renewalPushedDue: false,
          renewalPushedStringsReady: true,
          steamSkinDropDue: steamSkinDropDueThisLaunch("me", drop.notice),
          steamSkinDropStringsReady: true,
          promotionsPromptDue: false,
          promotionsPromptStringsReady: true,
        },
        () =>
          steamSkinDropWhenClean(
            "me",
            drop,
            homepageIsClean,
            countedFetch,
            () => catalog,
          ),
      );
    await runBootInterrupt(
      interrupt,
      {
        claimStore: {},
        grantStore: {},
        publicId: "p",
        steamNotice: null,
        steamSkinDrop,
      },
      {
        translate: (key) => `t(${key})`,
        confirm: async () => false,
        alert: async () => {
          calls.alerts++;
        },
        tierName: (tier) => tier,
        navigate: () => {},
        openRewards: () => calls.rewardsOpened++,
        storeClaimPrompt: () => {},
        updateSteamGrant: () => {},
        markNoticeSeen: (notice) => calls.seen.push(notice),
        markMessageSeen: () => {},
        openSteamSkinDrop: async (resolved) => {
          calls.opened.push(resolved);
          return "dismiss";
        },
        equipCosmetic: () => {},
        markPromotionsPromptSeen: () => {},
        setHidePromotions: () => {},
        now: () => Date.now(),
      },
    );
    return { interrupt, ...calls };
  }

  beforeEach(resetSteamSkinDropForTest);

  it("a due drop opens the popup on a clean homepage", async () => {
    const result = await boot([entry], 0);
    expect(result.interrupt).toBe("steam-skin-drop");
    expect(result.opened).toEqual([entry]);
    expect(result.seen).toEqual([drop.notice]);
  });

  it("a notice that outranks the popup shows without waiting on the catalog", async () => {
    const result = await boot([entry], 0, undefined, undefined, true);
    expect(result.interrupt).toBe("grant-ended");
    expect(result.catalogFetches).toBe(0);
    expect(result.opened).toEqual([]);
    expect(result.seen).toEqual([]);
  });

  it("fetches the catalog once when the popup is the one to show", async () => {
    const result = await boot([entry], 1);
    expect(result.catalogFetches).toBe(1);
    expect(result.interrupt).toBe("steam-skin-drop");
  });

  it("a drop missing from the catalog does not open it, marks nothing seen, and lets the next interrupt run", async () => {
    const result = await boot([], 1);
    expect(result.opened).toEqual([]);
    expect(result.seen).toEqual([]);
    expect(result.interrupt).toBe("rewards");
    expect(result.rewardsOpened).toBe(1);
  });

  it("a join starting during the catalog fetch means no popup, nothing marked seen", async () => {
    let clean = true;
    let land: (c: Cosmetics) => void = () => {};
    const fetchCatalog = () =>
      new Promise<Cosmetics | null>((resolve) => {
        land = resolve;
      });
    const booting = boot([entry], 1, () => clean, fetchCatalog);
    // The player clicks Join while the catalog is still on the wire.
    clean = false;
    land({} as Cosmetics);
    const result = await booting;
    expect(result.interrupt).toBeNull();
    expect(result.opened).toEqual([]);
    expect(result.seen).toEqual([]);
    expect(result.rewardsOpened).toBe(0);
  });
});
