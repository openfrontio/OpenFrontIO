import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../src/client/components/deluxe/DeluxeOffer";
import type { DeluxeOffer } from "../../../src/client/components/deluxe/DeluxeOffer";

const track = vi.hoisted(() => vi.fn());
vi.mock("../../../src/client/Analytics", () => ({
  analytics: () => ({ track }),
}));

const userMe = vi.hoisted(() => ({
  last: null as { response: unknown } | null,
}));
vi.mock("../../../src/client/UserMeBroadcast", () => ({
  lastUserMeResponse: () => userMe.last,
}));

// jsdom has no IntersectionObserver: each one made reports `entry` at once,
// as a real one first reports what is on screen.
let entry: Partial<IntersectionObserverEntry>;
const inView = {
  intersectionRatio: 1,
  boundingClientRect: { width: 300, height: 120 } as DOMRectReadOnly,
};

beforeEach(() => {
  entry = inView;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private off = false;
      constructor(private readonly seen: IntersectionObserverCallback) {}
      observe() {
        queueMicrotask(() => {
          if (this.off) return;
          this.seen(
            [entry as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        });
      }
      disconnect() {
        this.off = true;
      }
    },
  );
});

afterEach(() => {
  document.body.innerHTML = "";
  userMe.last = null;
  track.mockClear();
  vi.unstubAllGlobals();
});

async function mount(): Promise<DeluxeOffer> {
  const el = document.createElement("deluxe-offer");
  el.placement = "scenario_offer";
  el.audience = "game_store";
  document.body.appendChild(el);
  await el.updateComplete;
  await Promise.resolve();
  return el;
}

const impressions = () =>
  track.mock.calls.filter(([e]) => e.event === "editor_cta_impression");

describe("<deluxe-offer>", () => {
  it("counts itself seen once, for the player's own audience", async () => {
    userMe.last = { response: false };
    const el = await mount();
    expect(impressions()).toEqual([
      [
        {
          event: "editor_cta_impression",
          placement: "scenario_offer",
          variant: "game_store",
        },
      ],
    ]);
    // Another answer from the account doesn't count it again.
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await Promise.resolve();
    expect(impressions()).toHaveLength(1);
    expect(el.isConnected).toBe(true);
  });

  it("waits for the account before counting an offer already in view", async () => {
    const el = await mount();
    expect(impressions()).toEqual([]);
    // The account answers: the player owns the game.
    userMe.last = { response: { steamLicence: true } };
    el.audience = "deluxe_store";
    document.dispatchEvent(new CustomEvent("userMeResponse", { detail: {} }));
    await Promise.resolve();
    expect(impressions()).toEqual([
      [
        {
          event: "editor_cta_impression",
          placement: "scenario_offer",
          variant: "deluxe_store",
        },
      ],
    ]);
  });

  it("never counts a box with no size, which reads as wholly in view", async () => {
    userMe.last = { response: false };
    entry = {
      intersectionRatio: 1,
      boundingClientRect: { width: 0, height: 0 } as DOMRectReadOnly,
    };
    await mount();
    expect(impressions()).toEqual([]);
  });
});
