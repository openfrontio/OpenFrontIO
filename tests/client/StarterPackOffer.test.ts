// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from "vitest";
import type { StarterPackView } from "../../src/client/StarterPack";
import {
  HOME_OFFER_INTERVAL_MS,
  type OfferMemory,
  STARTER_OFFER_KEY,
  readOfferMemory,
  recordOfferShown,
  resetOfferSessionForTest,
  starterOfferDue,
  starterOfferEligible,
} from "../../src/client/StarterPackOffer";

const NEVER: OfferMemory = {
  winShown: false,
  homeShows: 0,
  lastHomeAt: 0,
  lastShownAt: 0,
  shownTo: null,
};
const NOW = 1_800_000_000_000;

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

beforeEach(() => resetOfferSessionForTest());

describe("readOfferMemory", () => {
  test("nothing stored reads as never shown", () => {
    expect(readOfferMemory(memoryStorage())).toEqual(NEVER);
  });

  test("corrupt JSON reads as never shown", () => {
    const s = memoryStorage({ [STARTER_OFFER_KEY]: "{not json" });
    expect(readOfferMemory(s)).toEqual(NEVER);
  });

  test("wrong field types are dropped one by one", () => {
    const s = memoryStorage({
      [STARTER_OFFER_KEY]: JSON.stringify({
        winShown: true,
        homeShows: "two",
        lastHomeAt: 5,
      }),
    });
    expect(readOfferMemory(s)).toEqual({
      winShown: true,
      homeShows: 0,
      lastHomeAt: 5,
      lastShownAt: 0,
      shownTo: null,
    });
  });

  test("storage that throws reads as never shown", () => {
    const s = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    expect(readOfferMemory(s)).toEqual(NEVER);
  });
});

describe("recordOfferShown", () => {
  test("a win show sets winShown and keeps the home count", () => {
    const s = memoryStorage();
    recordOfferShown("win", NOW, "alice", s);
    expect(readOfferMemory(s)).toEqual({
      ...NEVER,
      winShown: true,
      lastShownAt: NOW,
      shownTo: "alice",
    });
  });

  test("a home show counts up and stamps the time", () => {
    const s = memoryStorage();
    recordOfferShown("home", NOW, "alice", s);
    recordOfferShown("home", NOW + 1, "alice", s);
    expect(readOfferMemory(s)).toEqual({
      winShown: false,
      homeShows: 2,
      lastHomeAt: NOW + 1,
      lastShownAt: NOW + 1,
      shownTo: "alice",
    });
  });

  test("storage that throws on write doesn't throw", () => {
    const s = {
      getItem: () => null,
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(() => recordOfferShown("home", NOW, "alice", s)).not.toThrow();
  });
});

describe("starterOfferDue", () => {
  const home = (memory: OfferMemory, gamesPlayed: number, now = NOW) =>
    starterOfferDue("home", {
      memory,
      now,
      gamesPlayed,
      isSingleplayerWin: false,
    });

  test.each([
    [1, false],
    [2, true],
    [5, true],
    [6, false],
  ])("home after %i games played: %s", (games, due) => {
    expect(home(NEVER, games)).toBe(due);
  });

  test("home stops after two shows", () => {
    expect(home({ ...NEVER, homeShows: 2 }, 3)).toBe(false);
  });

  test("home waits 24 hours between shows", () => {
    const memory = { ...NEVER, homeShows: 1, lastHomeAt: NOW };
    expect(home(memory, 3, NOW + HOME_OFFER_INTERVAL_MS - 1)).toBe(false);
    expect(home(memory, 3, NOW + HOME_OFFER_INTERVAL_MS)).toBe(true);
  });

  test("win is due on a single-player win until it has shown", () => {
    const win = (memory: OfferMemory, isSingleplayerWin: boolean) =>
      starterOfferDue("win", {
        memory,
        now: NOW,
        gamesPlayed: 9,
        isSingleplayerWin,
      });
    expect(win(NEVER, true)).toBe(true);
    expect(win(NEVER, false)).toBe(false);
    expect(win({ ...NEVER, winShown: true }, true)).toBe(false);
  });

  test("after a win offer, a reload doesn't bring the home offer for a day", () => {
    const s = memoryStorage();
    recordOfferShown("win", NOW, "alice", s);
    // Leaving the finished game reloads the page: a new session.
    resetOfferSessionForTest();
    const memory = readOfferMemory(s);
    expect(home(memory, 3, NOW + 5000)).toBe(false);
    expect(home(memory, 3, NOW + HOME_OFFER_INTERVAL_MS)).toBe(true);
  });

  test("one offer a session, whichever comes first", () => {
    recordOfferShown("win", NOW, "alice", memoryStorage());
    expect(home(NEVER, 3)).toBe(false);
  });

  test("a session that showed one still blocks when storage failed", () => {
    recordOfferShown("home", NOW, "alice", {
      getItem: () => null,
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(home(NEVER, 3)).toBe(false);
  });
});

describe("starterOfferEligible", () => {
  const view = (state: StarterPackView["state"]) =>
    ({ state }) as unknown as StarterPackView;
  const clear = {
    promotionsHidden: false,
    inIframe: false,
    onGamePortal: false,
  };

  test("a buyable pack with nothing in the way", () => {
    expect(starterOfferEligible({ view: view("buyable"), ...clear })).toBe(
      true,
    );
  });

  test.each(["blocked", "owned"] as const)("not when the pack is %s", (s) => {
    expect(starterOfferEligible({ view: view(s), ...clear })).toBe(false);
  });

  test("not without a pack", () => {
    expect(starterOfferEligible({ view: null, ...clear })).toBe(false);
  });

  test.each(["promotionsHidden", "inIframe", "onGamePortal"] as const)(
    "not when %s",
    (flag) => {
      expect(
        starterOfferEligible({ view: view("buyable"), ...clear, [flag]: true }),
      ).toBe(false);
    },
  );
});
