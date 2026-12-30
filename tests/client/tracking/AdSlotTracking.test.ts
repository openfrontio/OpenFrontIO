import { afterEach, describe, expect, it, vi } from "vitest";
import type { PubAdsService } from "../../../src/client/GoogleTag";
import {
  AdSlotTracker,
  gptSlot,
  type AdSlotTrackerDeps,
} from "../../../src/client/tracking/AdSlotTracking";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";

function setup(over: Partial<AdSlotTrackerDeps> = {}) {
  const track = vi.fn<(e: AnalyticsEvent) => void>();
  let hide = () => {};
  let now = 0;
  const shown = new Set<string>();
  let canSend = true;
  let pageVisible = true;
  const tracker = new AdSlotTracker({
    tracker: {
      track,
      onHide: (fn) => {
        hide = fn;
        return () => {};
      },
    },
    canSend: () => canSend,
    onScreen: (unitId) => shown.has(unitId),
    pageVisible: () => pageVisible,
    now: () => now,
    ...over,
  });
  return {
    tracker,
    shown,
    tracked: () => track.mock.calls.map((c) => c[0]),
    hide: () => hide(),
    advance: (ms: number) => {
      now += ms;
      tracker.tick();
    },
    setCanSend: (v: boolean) => (canSend = v),
    setPageVisible: (v: boolean) => (pageVisible = v),
  };
}

describe("gptSlot", () => {
  it("maps Playwire's element ids to slots and ignores the rest", () => {
    expect(gptSlot("pw-oop-left_rail")).toBe("left_rail");
    expect(gptSlot("pw-oop-right_rail")).toBe("right_rail");
    expect(gptSlot("pw-oop-flex")).toBe("flex");
    expect(gptSlot("standard_iab_left1")).toBe("in_game_banner");
    expect(gptSlot("standard_iab_left3")).toBe("in_game_banner");
    expect(gptSlot("standard_iab_left4")).toBe("in_game_banner");
    expect(gptSlot("in-game-bottom-left-ad")).toBe("in_game_banner");
    expect(gptSlot("in-game-bottom-left-ad3")).toBe("in_game_banner");
    expect(gptSlot("in-game-bottom-left-ad4")).toBe("in_game_banner");
    expect(gptSlot("div-gpt-ad-123")).toBeNull();
  });
});

describe("AdSlotTracker", () => {
  it("sums a slot's refreshes into one event per flush", () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.tracker.answered("pw-oop-left_rail", "left_rail", i !== 1);
    }
    t.tracker.answered("pw-oop-right_rail", "right_rail", false);
    t.hide();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "left_rail",
        requests: 3,
        filled: 2,
        seconds_visible: 0,
      },
      {
        event: "ad_slot",
        slot: "right_rail",
        requests: 1,
        filled: 0,
        seconds_visible: 0,
      },
    ]);
  });

  it("starts each flush from zero and skips a slot with nothing new", () => {
    const t = setup();
    t.tracker.answered("pw-oop-flex", "flex", true);
    t.tracker.flush();
    t.tracker.flush();
    t.tracker.answered("pw-oop-flex", "flex", false);
    t.tracker.flush();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "flex",
        requests: 1,
        filled: 1,
        seconds_visible: 0,
      },
      {
        event: "ad_slot",
        slot: "flex",
        requests: 1,
        filled: 0,
        seconds_visible: 0,
      },
    ]);
  });

  it("counts time only while a filled unit is on screen and the tab is visible", () => {
    const t = setup();
    t.advance(1000); // nothing filled yet
    t.tracker.answered("pw-oop-left_rail", "left_rail", true);
    t.advance(1000); // filled but off screen
    t.shown.add("pw-oop-left_rail");
    t.advance(1000);
    t.advance(1000);
    t.setPageVisible(false);
    t.advance(1000);
    t.setPageVisible(true);
    t.advance(1000); // part of this was hidden: not counted
    t.advance(1000);
    // An empty answer: the unit no longer shows an ad.
    t.tracker.answered("pw-oop-left_rail", "left_rail", false);
    t.advance(1000);
    t.tracker.flush();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "left_rail",
        requests: 2,
        filled: 1,
        seconds_visible: 3,
      },
    ]);
  });

  it("doesn't count an interval the tab was hidden in between two ticks", () => {
    const t = setup();
    t.tracker.answered("pw-oop-left_rail", "left_rail", true);
    t.shown.add("pw-oop-left_rail");
    t.advance(1000);
    t.hide(); // sends the second so far
    t.advance(1000); // back before this tick: not counted
    t.advance(1000);
    t.tracker.flush();
    expect(
      t.tracked().map((e) => "seconds_visible" in e && e.seconds_visible),
    ).toEqual([1, 1]);
  });

  it("doesn't count the first interval when it starts in a hidden tab", () => {
    let visible = false;
    const t = setup({ pageVisible: () => visible });
    t.tracker.answered("pw-oop-left_rail", "left_rail", true);
    t.shown.add("pw-oop-left_rail");
    visible = true;
    t.advance(1000); // started hidden: not counted
    t.advance(1000);
    t.tracker.flush();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "left_rail",
        requests: 1,
        filled: 1,
        seconds_visible: 1,
      },
    ]);
  });

  it("caps a late tick and keeps the part of a second for the next flush", () => {
    const t = setup();
    t.tracker.answered("pw-oop-right_rail", "right_rail", true);
    t.shown.add("pw-oop-right_rail");
    t.advance(60_000); // a throttled tab: 2 s at most
    t.advance(500);
    t.tracker.flush();
    t.advance(500);
    t.tracker.flush();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "right_rail",
        requests: 1,
        filled: 1,
        seconds_visible: 2,
      },
      {
        event: "ad_slot",
        slot: "right_rail",
        requests: 0,
        filled: 0,
        seconds_visible: 1,
      },
    ]);
  });

  it("counts the in-game units as one slot: summed requests, time once", () => {
    const t = setup();
    for (const unit of ["standard_iab_left1", "standard_iab_left3"]) {
      t.tracker.answered(unit, "in_game_banner", true);
      t.shown.add(unit);
    }
    t.tracker.answered("standard_iab_left4", "in_game_banner", false);
    t.advance(1000);
    t.advance(1000);
    t.tracker.flush();
    expect(t.tracked()).toEqual([
      {
        event: "ad_slot",
        slot: "in_game_banner",
        requests: 3,
        filled: 2,
        seconds_visible: 2,
      },
    ]);
  });

  it("drops what it counted while ads can't be shown", () => {
    const t = setup();
    t.setCanSend(false);
    t.tracker.answered("pw-oop-left_rail", "left_rail", true);
    t.hide();
    t.setCanSend(true);
    t.hide();
    expect(t.tracked()).toEqual([]);
  });
});

describe("startAdSlotTracking", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.doUnmock("../../../src/client/tracking/Analytics");
    vi.doUnmock("../../../src/client/AdGatekeeper");
    delete window.googletag;
    document.body.innerHTML = "";
  });

  it("counts GPT and Playwire's corner video, and sends on hide", async () => {
    // The file's static import already loaded the module with the real
    // analytics().
    vi.resetModules();
    vi.useFakeTimers();
    const track = vi.fn<(e: AnalyticsEvent) => void>();
    let hide = () => {};
    vi.doMock("../../../src/client/tracking/Analytics", () => ({
      analytics: () => ({
        track,
        onHide: (fn: () => void) => {
          hide = fn;
          return () => {};
        },
      }),
    }));
    vi.doMock("../../../src/client/AdGatekeeper", () => ({
      adGatekeeper: { canShowAds: true },
    }));

    const listeners: Record<string, (e: unknown) => void> = {};
    window.googletag = {
      cmd: { push: (fn: () => void) => fn() } as unknown as Array<() => void>,
      pubads: () =>
        ({
          setTargeting: () => {},
          addEventListener: (type: string, fn: (e: unknown) => void) => {
            listeners[type] = fn;
          },
        }) as unknown as PubAdsService,
    };
    const impression = vi.fn();
    const blank = vi.fn();
    const ramp = {
      que: { push: (fn: () => void) => fn() },
      videoAdImpressionTriggered: impression,
      handleBlankCornerVideoAd: blank,
    };
    vi.stubGlobal("ramp", ramp);

    const { startAdSlotTracking } =
      await import("../../../src/client/tracking/AdSlotTracking");
    startAdSlotTracking();
    startAdSlotTracking(); // once only

    const slot = (id: string) => ({ getSlotElementId: () => id });
    listeners.slotRenderEnded({
      slot: slot("pw-oop-left_rail"),
      isEmpty: false,
    });
    listeners.slotRenderEnded({
      slot: slot("someone-elses-unit"),
      isEmpty: false,
    });

    // A rail on screen: the GPT iframe inside Playwire's element.
    const rail = document.createElement("div");
    rail.id = "pw-oop-left_rail";
    const frame = document.createElement("iframe");
    frame.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 160,
        bottom: 600,
        width: 160,
        height: 600,
      }) as DOMRect;
    rail.appendChild(frame);
    document.body.appendChild(rail);

    // The corner player, under the id Playwire gives other no-selector units.
    const corner = document.createElement("div");
    corner.id = "pw-oop-corner_ad_video";
    corner.getBoundingClientRect = () =>
      ({
        left: 700,
        top: 500,
        right: 1000,
        bottom: 669,
        width: 300,
        height: 169,
      }) as DOMRect;
    document.body.appendChild(corner);

    ramp.handleBlankCornerVideoAd();
    ramp.videoAdImpressionTriggered("corner_ad_video", { creativeId: 1 });
    ramp.videoAdImpressionTriggered("some_other_unit", {});
    expect(impression).toHaveBeenCalledTimes(2);
    expect(blank).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(3000);
    hide();
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      {
        event: "ad_slot",
        slot: "left_rail",
        requests: 1,
        filled: 1,
        seconds_visible: 3,
      },
      {
        event: "ad_slot",
        slot: "corner_ad_video",
        requests: 2,
        filled: 1,
        seconds_visible: 3,
      },
    ]);
    vi.unstubAllGlobals();
  });
});
