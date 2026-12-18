import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsEvent } from "../../src/client/Analytics";
import {
  crazyGamesSDK,
  midgameErrorOutcome,
} from "../../src/client/CrazyGamesSDK";

const { track } = vi.hoisted(() => ({
  track: vi.fn<(e: AnalyticsEvent) => void>(),
}));
vi.mock("../../src/client/Analytics", () => ({
  analytics: () => ({ track }),
}));

type Callbacks = {
  adFinished: () => void;
  adError: (error: unknown) => void;
  adStarted: () => void;
};

function stubSdk(requestAd: (type: string, cb: Callbacks) => void) {
  vi.spyOn(crazyGamesSDK, "isReady").mockReturnValue(true);
  (window as unknown as { CrazyGames: unknown }).CrazyGames = {
    SDK: { ad: { requestAd } },
  };
}

describe("midgameErrorOutcome", () => {
  it("maps the SDK's error codes", () => {
    expect(midgameErrorOutcome({ code: "unfilled" })).toBe("no_fill");
    expect(midgameErrorOutcome({ code: "adCooldown" })).toBe("no_fill");
    expect(midgameErrorOutcome({ code: "adsDisabled" })).toBe("no_fill");
    expect(midgameErrorOutcome({ code: "adblock" })).toBeNull();
    expect(midgameErrorOutcome({ code: "other" })).toBe("error");
    expect(midgameErrorOutcome(undefined)).toBe("error");
    expect(midgameErrorOutcome("boom")).toBe("error");
  });
});

describe("requestMidgameAd", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    track.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as unknown as { CrazyGames?: unknown }).CrazyGames;
  });

  it("sends one shown break with the seconds it took", async () => {
    stubSdk((_type, cb) => {
      cb.adStarted();
      setTimeout(() => {
        cb.adFinished();
        cb.adFinished();
      }, 15_400);
    });
    const done = crazyGamesSDK.requestMidgameAd();
    vi.advanceTimersByTime(15_400);
    await done;
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      {
        event: "ad_break",
        slot: "crazygames_midgame",
        outcome: "shown",
        seconds: 15,
      },
    ]);
  });

  it("sends no_fill for an unfilled ad", async () => {
    stubSdk((_type, cb) => cb.adError({ code: "unfilled", message: "x" }));
    await crazyGamesSDK.requestMidgameAd();
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      {
        event: "ad_break",
        slot: "crazygames_midgame",
        outcome: "no_fill",
        seconds: 0,
      },
    ]);
  });

  it("sends error when the request throws", async () => {
    stubSdk(() => {
      throw new Error("sdk broke");
    });
    await crazyGamesSDK.requestMidgameAd();
    expect(track.mock.calls.map((c) => c[0])).toMatchObject([
      { event: "ad_break", outcome: "error" },
    ]);
  });

  it("sends nothing for an ad blocker", async () => {
    stubSdk((_type, cb) => cb.adError({ code: "adblock", message: "x" }));
    await crazyGamesSDK.requestMidgameAd();
    expect(track).not.toHaveBeenCalled();
  });

  it("sends nothing when the SDK isn't ready, and the game goes on", async () => {
    await crazyGamesSDK.requestMidgameAd();
    expect(track).not.toHaveBeenCalled();
  });

  it("still resolves when analytics throws", async () => {
    track.mockImplementationOnce(() => {
      throw new Error("analytics broke");
    });
    stubSdk((_type, cb) => cb.adFinished());
    await expect(crazyGamesSDK.requestMidgameAd()).resolves.toBeUndefined();
  });
});
