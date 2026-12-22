// @vitest-environment jsdom
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { StarterPackView } from "../../src/client/StarterPack";

vi.mock("../../src/client/StarterPack", () => ({
  starterPackView: vi.fn(),
}));

const { starterPackView } = await import("../../src/client/StarterPack");
const { maybeOfferStarterPack, resetOfferAttemptForTest } =
  await import("../../src/client/StarterPackOfferTrigger");
const { STARTER_OFFER_KEY, readOfferMemory, resetOfferSessionForTest } =
  await import("../../src/client/StarterPackOffer");
type Deps = Parameters<typeof maybeOfferStarterPack>[2] & object;

const catalogue = {} as Cosmetics;
const buyable = { state: "buyable" } as unknown as StarterPackView;
let show = vi.fn();

function deps(over: Partial<Deps> = {}): Deps {
  const userMe = over.userMe ?? (() => false as const);
  return {
    now: () => 1_800_000_000_000,
    gamesPlayed: () => 3,
    cosmetics: async () => catalogue,
    userMe,
    // The session is the profile's own unless a test says otherwise.
    sessionPublicId: () => {
      const me = userMe();
      return me === false ? null : (me.player.publicId ?? null);
    },
    promotionsHidden: () => false,
    inIframe: () => false,
    onGamePortal: () => false,
    stillWanted: () => true,
    arm: async () => "treatment",
    expose: vi.fn(),
    prepare: async () => show,
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetOfferSessionForTest();
  resetOfferAttemptForTest();
  show = vi.fn();
  vi.mocked(starterPackView).mockReturnValue(buyable);
});

describe("maybeOfferStarterPack", () => {
  test("home: opens from the homepage source and records the show", async () => {
    const d = deps();
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(true);
    expect(show).toHaveBeenCalledWith(
      buyable,
      catalogue,
      false,
      "starter_offer_home",
    );
    expect(readOfferMemory().homeShows).toBe(1);
  });

  test("win: opens only for a single-player win", async () => {
    const d = deps();
    expect(await maybeOfferStarterPack("win", {}, d)).toBe(false);
    expect(
      await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d),
    ).toBe(true);
    expect(show).toHaveBeenCalledWith(
      buyable,
      catalogue,
      false,
      "starter_offer_win",
    );
    expect(readOfferMemory().winShown).toBe(true);
  });

  test("a win then a return to the homepage: only one offer", async () => {
    const d = deps();
    await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d);
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
  });

  test("no catalogue: nothing opens and nothing is recorded", async () => {
    const d = deps({ cosmetics: async () => null });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
  });

  test("the moment passed while the catalogue loaded: nothing opens", async () => {
    const d = deps({ stillWanted: () => false });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  test.each(["blocked", "owned"] as const)(
    "a %s pack isn't offered",
    async (state) => {
      vi.mocked(starterPackView).mockReturnValue({
        state,
      } as unknown as StarterPackView);
      const d = deps();
      expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
      expect(show).not.toHaveBeenCalled();
    },
  );

  test("no pack on sale isn't offered", async () => {
    vi.mocked(starterPackView).mockReturnValue(null);
    expect(await maybeOfferStarterPack("home", {}, deps())).toBe(false);
  });

  test("promotions turned off on Steam: not offered", async () => {
    const d = deps({ promotionsHidden: () => true });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });

  test("the pack is looked up with no affiliate code", async () => {
    await maybeOfferStarterPack("home", {}, deps());
    expect(starterPackView).toHaveBeenCalledWith(catalogue, false, null);
  });

  test("anything going wrong is swallowed", async () => {
    const d = deps({
      cosmetics: async () => {
        throw new Error("network");
      },
    });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });

  test("first game: not yet", async () => {
    const d = deps({ gamesPlayed: () => 1 });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
  });
  test("a win, then a reload back to the homepage: no second offer", async () => {
    await maybeOfferStarterPack("win", { isSingleplayerWin: true }, deps());
    // Leaving the finished game reloads the page: a new session.
    resetOfferSessionForTest();
    expect(await maybeOfferStarterPack("home", {}, deps())).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
  });

  test("the moment passed while the pop-out loaded: nothing shows or is recorded", async () => {
    let wanted = true;
    const d = deps({
      stillWanted: () => wanted,
      prepare: async () => {
        wanted = false; // e.g. Keep playing pressed during the load
        return show;
      },
    });
    expect(
      await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d),
    ).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(readOfferMemory().winShown).toBe(false);
  });

  test("the pop-out failing to load records nothing", async () => {
    const d = deps({
      prepare: async () => {
        throw new Error("chunk failed");
      },
    });
    expect(
      await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d),
    ).toBe(false);
    expect(readOfferMemory().winShown).toBe(false);
    // And the next chance can still show it.
    expect(
      await maybeOfferStarterPack("win", { isSingleplayerWin: true }, deps()),
    ).toBe(true);
  });

  test("a second attempt while one is loading gives up", async () => {
    let release: (s: typeof show) => void = () => {};
    const slow = deps({
      prepare: () => new Promise((resolve) => (release = resolve)),
    });
    const first = maybeOfferStarterPack("home", {}, slow);
    await new Promise((r) => setTimeout(r, 0));
    expect(await maybeOfferStarterPack("home", {}, deps())).toBe(false);
    release(show);
    expect(await first).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["a pending warning", { pendingWarnings: [{ id: "w" }], ban: null }],
    ["a ban", { pendingWarnings: [], ban: { category: "c" } }],
  ])("%s keeps the screen to itself", async (_name, me) => {
    const d = deps({
      userMe: () => ({ player: {}, ...me }) as never,
    });
    expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  describe("as a test", () => {
    test("treatment: shows, records the show, and counts the player", async () => {
      const d = deps();
      expect(await maybeOfferStarterPack("home", {}, d)).toBe(true);
      expect(show).toHaveBeenCalledTimes(1);
      expect(d.expose).toHaveBeenCalledTimes(1);
    });

    test("control: counted at the same moment, shown nothing, records nothing", async () => {
      const d = deps({ arm: async () => "control" });
      expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
      expect(show).not.toHaveBeenCalled();
      expect(d.expose).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
    });

    test("not in the test (none running, or Steam): nothing shows, nobody is counted", async () => {
      const d = deps({ arm: async () => null });
      expect(
        await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d),
      ).toBe(false);
      expect(show).not.toHaveBeenCalled();
      expect(d.expose).not.toHaveBeenCalled();
    });

    test.each(["treatment", "control"])(
      "%s isn't counted when the moment passes or the offer isn't due",
      async (arm) => {
        const gone = deps({ arm: async () => arm, stillWanted: () => false });
        await maybeOfferStarterPack("home", {}, gone);
        expect(gone.expose).not.toHaveBeenCalled();

        const early = deps({ arm: async () => arm, gamesPlayed: () => 1 });
        await maybeOfferStarterPack("home", {}, early);
        expect(early.expose).not.toHaveBeenCalled();
      },
    );

    test.each(["treatment", "control"])(
      "%s isn't counted when the pop-out fails to load",
      async (arm) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const d = deps({
          arm: async () => arm,
          prepare: async () => {
            throw new Error("chunk failed");
          },
        });
        await maybeOfferStarterPack("home", {}, d);
        expect(d.expose).not.toHaveBeenCalled();
      },
    );

    const alice = { player: { publicId: "alice" } } as never;
    const bob = { player: { publicId: "bob" } } as never;

    test.each(["treatment", "control"])(
      "%s: the moment passing while the pop-out loads counts and shows nothing",
      async (arm) => {
        let wanted = true;
        const d = deps({
          arm: async () => arm,
          stillWanted: () => wanted,
          prepare: async () => {
            wanted = false;
            return show;
          },
        });
        expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
        expect(d.expose).not.toHaveBeenCalled();
        expect(show).not.toHaveBeenCalled();
        expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
      },
    );

    test.each(["treatment", "control"])(
      "%s: a sign-out while the pop-out loads counts and shows nothing",
      async (arm) => {
        // The session has gone, but no userMeResponse has said so yet.
        let current: string | null = arm;
        const d = deps({
          arm: async () => current,
          userMe: () => alice,
          prepare: async () => {
            current = null;
            return show;
          },
        });
        const win = { isSingleplayerWin: true };
        expect(await maybeOfferStarterPack("win", win, d)).toBe(false);
        expect(d.expose).not.toHaveBeenCalled();
        expect(show).not.toHaveBeenCalled();
        expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
      },
    );

    test("a switch to another account in the same arm shows nothing", async () => {
      let me = alice;
      const d = deps({
        userMe: () => me,
        prepare: async () => {
          me = bob;
          return show;
        },
      });
      expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
      expect(show).not.toHaveBeenCalled();
      expect(d.expose).not.toHaveBeenCalled();
    });

    test.each(["treatment", "control"])(
      "%s: a token refreshed into another account during the load counts and shows nothing",
      async (arm) => {
        // Signed in as bob in another tab: no userMeResponse here, same arm.
        let session = "alice";
        const d = deps({
          arm: async () => arm,
          userMe: () => alice,
          sessionPublicId: () => session,
          prepare: async () => {
            session = "bob";
            return show;
          },
        });
        expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
        expect(show).not.toHaveBeenCalled();
        expect(d.expose).not.toHaveBeenCalled();
        expect(localStorage.getItem(STARTER_OFFER_KEY)).toBeNull();
      },
    );

    describe("after a show on an earlier page", () => {
      beforeEach(async () => {
        const d = deps({ userMe: () => alice });
        await maybeOfferStarterPack("win", { isSingleplayerWin: true }, d);
        expect(readOfferMemory().shownTo).toBe("alice");
        resetOfferSessionForTest();
        show.mockClear();
      });

      test("the player is counted again without a second offer", async () => {
        // Past the home window too: nothing else would ever reach expose.
        const d = deps({ userMe: () => alice, gamesPlayed: () => 50 });
        expect(await maybeOfferStarterPack("home", {}, d)).toBe(false);
        expect(d.expose).toHaveBeenCalledTimes(1);
        expect(show).not.toHaveBeenCalled();
      });

      test("a session that is now another account isn't counted for it", async () => {
        const d = deps({ userMe: () => alice, sessionPublicId: () => "bob" });
        await maybeOfferStarterPack("home", {}, d);
        expect(d.expose).not.toHaveBeenCalled();
      });

      test("nor is one that changes account while the arm loads", async () => {
        let session = "alice";
        const d = deps({
          userMe: () => alice,
          sessionPublicId: () => session,
          arm: async () => {
            session = "bob";
            return "treatment";
          },
        });
        await maybeOfferStarterPack("home", {}, d);
        expect(d.expose).not.toHaveBeenCalled();
      });

      test.each([
        ["another account", { userMe: () => bob }],
        ["signed out", { userMe: () => false as const }],
        ["no test running", { arm: async () => null }],
        ["the control arm", { arm: async () => "control" }],
      ])("%s isn't counted for it", async (_name, over) => {
        const d = deps({ userMe: () => alice, ...over });
        await maybeOfferStarterPack("home", {}, d);
        expect(d.expose).not.toHaveBeenCalled();
      });
    });
  });
});
