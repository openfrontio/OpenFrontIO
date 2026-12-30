import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";
import {
  storeItemKey,
  storeOpenSource,
  StoreTracker,
} from "../../../src/client/tracking/StoreTracking";

type Entry = {
  target: Element;
  isIntersecting: boolean;
  intersectionRatio: number;
};

class FakeIO {
  static last: FakeIO;
  observed = new Set<Element>();
  constructor(
    public cb: (entries: Entry[]) => void,
    public opts: IntersectionObserverInit,
  ) {
    FakeIO.last = this;
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  trigger(
    el: Element,
    isIntersecting: boolean,
    intersectionRatio = isIntersecting ? 1 : 0,
  ) {
    this.cb([{ target: el, isIntersecting, intersectionRatio }]);
  }
}

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
}

const placement = { kind: "tab", tab: "cosmetics" } as const;
const impression = (item: string): AnalyticsEvent => ({
  event: "item_impression",
  item,
  placement,
});
const click = (item: string): AnalyticsEvent => ({
  event: "item_click",
  item,
  placement,
});

describe("StoreTracker", () => {
  let track: ReturnType<typeof vi.fn<(e: AnalyticsEvent) => void>>;
  let flush: ReturnType<typeof vi.fn<() => void>>;
  let onHide: (() => void)[];
  let tracker: StoreTracker;
  const tracked = () => track.mock.calls.map((c) => c[0]);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", FakeIO);
    track = vi.fn();
    flush = vi.fn();
    onHide = [];
    tracker = new StoreTracker({
      events: {
        track,
        flush,
        onHide: (fn) => {
          onHide.push(fn);
          return () => onHide.splice(onHide.indexOf(fn), 1);
        },
      },
    });
  });
  afterEach(() => {
    tracker.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("tracks an impression after 1s at 50% visibility", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    expect(FakeIO.last.opts.threshold).toBe(0.5);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(999);
    expect(track).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tracked()).toEqual([impression("flag:a")]);
  });

  it("watches a reused element afresh when it shows another item", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(500);
    tracker.observe(el, "flag:b", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    expect(tracked()).toEqual([impression("flag:b")]);
  });

  it("releases a detached card, and its pending impression is never tracked", () => {
    const gone = mount();
    tracker.observe(gone, "flag:a", placement);
    FakeIO.last.trigger(gone, true);
    gone.remove();
    tracker.releaseDetached();
    expect(FakeIO.last.observed.has(gone)).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(track).not.toHaveBeenCalled();
  });

  it("observe() leaves pruning to one releaseDetached() per pass", () => {
    // Pruning inside every observe() walked every watched card per card: O(n²)
    // for each store update.
    const gone = mount();
    tracker.observe(gone, "flag:a", placement);
    gone.remove();
    tracker.observe(mount(), "flag:b", placement);
    expect(FakeIO.last.observed.has(gone)).toBe(true);
    tracker.releaseDetached();
    expect(FakeIO.last.observed.has(gone)).toBe(false);
  });

  it("tracks a pattern palette under its pattern card", () => {
    const el = mount();
    tracker.observe(el, "pattern:stripes:red", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    tracker.click("pattern:stripes:blue", placement);
    tracker.click("pattern:stripes", placement);
    expect(tracked()).toEqual([
      impression("pattern:stripes"),
      click("pattern:stripes"),
    ]);
  });

  it("no impression when the card leaves before 1s", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(500);
    FakeIO.last.trigger(el, false);
    vi.advanceTimersByTime(2000);
    expect(track).not.toHaveBeenCalled();
  });

  it("dedupes within a page view", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    for (let i = 0; i < 2; i++) {
      FakeIO.last.trigger(el, true);
      vi.advanceTimersByTime(1000);
      FakeIO.last.trigger(el, false);
    }
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("counts again after reset", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    tracker.beginPageView();
    FakeIO.last.trigger(el, false);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    expect(track).toHaveBeenCalledTimes(2);
  });

  it("click is deduped per page view", () => {
    tracker.click("flag:a", placement);
    tracker.click("flag:a", placement);
    expect(tracked()).toEqual([click("flag:a")]);
    tracker.beginPageView();
    tracker.click("flag:a", placement);
    expect(track).toHaveBeenCalledTimes(2);
  });

  it("tracks a store open with its source", () => {
    tracker.open("insufficient_currency");
    expect(tracked()).toEqual([
      { event: "shop_open", source: "insufficient_currency" },
    ]);
  });

  it("tracks tab changes within a visit, not the tab it opened on", () => {
    tracker.tab("featured");
    tracker.open("nav");
    tracker.tab("featured");
    tracker.tab("cosmetics", "new");
    tracker.tab("cosmetics", "flags");
    tracker.tab("cosmetics", "flags");
    tracker.tab("packs");
    expect(tracked()).toEqual([
      { event: "shop_open", source: "nav" },
      { event: "shop_tab", tab: "cosmetics", sub_tab: "new" },
      { event: "shop_tab", tab: "cosmetics", sub_tab: "flags" },
      { event: "shop_tab", tab: "packs" },
    ]);
  });

  it("closes a visit with its length and the items it showed", () => {
    vi.setSystemTime(0);
    tracker.open("nav");
    for (const key of ["flag:a", "flag:b"]) {
      const el = mount();
      tracker.observe(el, key, placement);
      FakeIO.last.trigger(el, true);
    }
    vi.advanceTimersByTime(41_400);
    tracker.close();
    expect(tracked()[tracked().length - 1]).toEqual({
      event: "shop_close",
      seconds: 41,
      items_seen: 2,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("no shop_close outside a visit, and none for impressions elsewhere", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    tracker.close();
    onHide.forEach((fn) => fn());
    expect(tracked()).toEqual([impression("flag:a")]);
  });

  it("sends shop_close when the page is hidden, once per hide", () => {
    vi.setSystemTime(0);
    tracker.open("nav");
    vi.advanceTimersByTime(5000);
    onHide.forEach((fn) => fn());
    onHide.forEach((fn) => fn());
    vi.advanceTimersByTime(5000);
    tracker.close();
    expect(tracked()).toEqual([
      { event: "shop_open", source: "nav" },
      { event: "shop_close", seconds: 5, items_seen: 0 },
      // The visit went on after the hide: the last is longest.
      { event: "shop_close", seconds: 10, items_seen: 0 },
    ]);
  });

  it("subscribes to page hide once, and dispose() unsubscribes", () => {
    tracker.open("nav");
    tracker.close();
    tracker.open("nav");
    expect(onHide).toHaveLength(1);
    tracker.dispose();
    expect(onHide).toHaveLength(0);
  });

  it("flush() sends what the event tracker holds now", () => {
    tracker.flush();
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("no impression while less than half the card is in view", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true, 0.3);
    vi.advanceTimersByTime(2000);
    expect(track).not.toHaveBeenCalled();
  });

  it("a drop below half the card cancels the pending impression", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true, 0.6);
    vi.advanceTimersByTime(500);
    FakeIO.last.trigger(el, true, 0.1);
    vi.advanceTimersByTime(2000);
    expect(track).not.toHaveBeenCalled();
  });

  it("hiding the tab cancels a pending impression; coming back needs a fresh second", () => {
    const setVisibility = (value: string) => {
      Object.defineProperty(document, "visibilityState", {
        value,
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      const el = mount();
      tracker.observe(el, "flag:a", placement);
      FakeIO.last.trigger(el, true);
      vi.advanceTimersByTime(100);
      setVisibility("hidden");
      vi.advanceTimersByTime(5000);
      expect(track).not.toHaveBeenCalled();
      setVisibility("visible");
      vi.advanceTimersByTime(999);
      expect(track).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(tracked()).toEqual([impression("flag:a")]);
    } finally {
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
    }
  });

  it("counts the same card in the same slot again on the next view", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);

    // The next view shows the same item in the same element: observe()
    // changes nothing, and a real observer reports nothing new on its own.
    const observe = vi.spyOn(FakeIO.last, "observe");
    const unobserve = vi.spyOn(FakeIO.last, "unobserve");
    tracker.beginPageView();
    tracker.observe(el, "flag:a", placement);
    expect(unobserve).toHaveBeenCalledWith(el);
    expect(observe).toHaveBeenCalledWith(el);
    // The re-observed element's first report starts a fresh second.
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(1000);
    expect(tracked()).toEqual([impression("flag:a"), impression("flag:a")]);
  });

  it("drops a pending second when the next view begins", () => {
    const el = mount();
    tracker.observe(el, "flag:a", placement);
    FakeIO.last.trigger(el, true);
    vi.advanceTimersByTime(500);
    tracker.beginPageView();
    vi.advanceTimersByTime(1000);
    expect(track).not.toHaveBeenCalled();
  });
});

describe("storeItemKey", () => {
  it.each([
    ["pattern:stripes:red", "pattern:stripes"],
    ["pattern:stripes", "pattern:stripes"],
    ["pattern:default", "pattern:default"],
    ["effect:nukeTrail:blue", "effect:nukeTrail:blue"],
    ["skin:mtn", "skin:mtn"],
  ])("%s -> %s", (key, base) => {
    expect(storeItemKey(key)).toBe(base);
  });
});

describe("storeOpenSource", () => {
  it("is nav for the menu button's open with no args", () => {
    expect(storeOpenSource(undefined)).toBe("nav");
  });
  it("takes a known from", () => {
    expect(
      storeOpenSource({ modal: "store", from: "insufficient_currency" }),
    ).toBe("insufficient_currency");
  });
  it("keeps an unknown from as other", () => {
    expect(storeOpenSource({ from: "somewhere_new" })).toBe("other");
  });
  it("is affiliate_link for a creator link's code alone", () => {
    expect(storeOpenSource({ affiliateCode: "abc" })).toBe("affiliate_link");
  });
  it("prefers from over an affiliate code (the clan page)", () => {
    expect(storeOpenSource({ affiliateCode: "abc", from: "clan" })).toBe(
      "clan",
    );
  });
  it("is link for a store URL with no entry point", () => {
    expect(storeOpenSource({ modal: "store", tab: "packs" })).toBe("link");
  });
});
