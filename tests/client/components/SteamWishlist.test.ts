import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/SteamSDK", () => ({
  steamSDK: { isOnSteam: () => false },
}));
vi.mock("../../../src/client/Utils", () => ({
  translateText: (key: string) => key,
}));
const track = vi.hoisted(() => vi.fn());
vi.mock("../../../src/client/tracking/Analytics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/client/tracking/Analytics")
  >()),
  analytics: () => ({ track }),
}));
class FakeResizeObserver {
  // Throws like the browser's, so observing nothing fails the test.
  observe(target: unknown) {
    if (!(target instanceof Element)) {
      throw new TypeError("parameter 1 is not of type 'Element'.");
    }
  }
  disconnect() {}
}

import "../../../src/client/components/SteamWishlist";
import type { SteamWishlist } from "../../../src/client/components/SteamWishlist";
import "../../../src/client/components/SteamWishlistButton";
import { crazyGamesSDK } from "../../../src/client/CrazyGamesSDK";
import { gamePortal } from "../../../src/client/GamePortal";

// jsdom has no IntersectionObserver: this one reports at once, as a real one
// first reports what is on screen, and again on look(); a placement whose box
// has no size is off screen.
let observers: (() => void)[] = [];
function look() {
  for (const report of observers) report();
}
beforeEach(() => {
  observers = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private target: Element | null = null;
      constructor(private readonly seen: IntersectionObserverCallback) {
        observers.push(() => this.report());
      }
      private report() {
        if (this.target === null) return;
        const box = this.target.getBoundingClientRect();
        const onScreen = box.width > 0 && box.height > 0;
        this.seen(
          [
            {
              intersectionRatio: onScreen ? 1 : 0,
              boundingClientRect: box,
            } as IntersectionObserverEntry,
          ],
          this as unknown as IntersectionObserver,
        );
      }
      observe(target: Element) {
        this.target = target;
        queueMicrotask(() => this.report());
      }
      disconnect() {
        this.target = null;
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  track.mockClear();
  document.body.innerHTML = "";
});

// Gives every element a size: jsdom lays nothing out.
function laidOut() {
  return vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValue({ width: 300, height: 40 } as DOMRect);
}

async function mount(tag: string, campaign: string, active = true) {
  const el = document.createElement(tag) as SteamWishlist;
  el.campaign = campaign;
  el.active = active;
  document.body.appendChild(el);
  await el.updateComplete;
  await Promise.resolve();
  return el;
}

describe("steam-wishlist", () => {
  it("gives the widget's iframe Steam's light color scheme on the dark page", async () => {
    const el = document.createElement("steam-wishlist") as SteamWishlist;
    el.campaign = "test";
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const iframe = el.querySelector("iframe");
      expect(iframe).not.toBeNull();
      // A scheme differing from the embedded page's paints a white backdrop.
      expect(iframe!.style.colorScheme).toBe("light");
    } finally {
      el.remove();
    }
  });

  // Poki doesn't allow promoting other platforms.
  it.each(["steam-wishlist", "steam-wishlist-button"])(
    "%s renders nothing on Poki",
    async (tag) => {
      const name = vi.spyOn(gamePortal, "name").mockReturnValue("poki");
      const el = document.createElement(tag) as SteamWishlist;
      document.body.appendChild(el);
      try {
        await el.updateComplete;
        expect(el.querySelector("iframe, a")).toBeNull();
      } finally {
        el.remove();
        name.mockRestore();
      }
    },
  );

  // The Steam app has nothing to wishlist, and the Android app must not send
  // the player to another store.
  it.each([
    ["steam-wishlist", { steam: {} }],
    ["steam-wishlist-button", { steam: {} }],
    ["steam-wishlist", { shell: { platform: "android" } }],
    ["steam-wishlist-button", { shell: { platform: "android" } }],
  ])("%s renders nothing inside %j", async (tag, shell) => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = shell;
    const el = document.createElement(tag) as SteamWishlist;
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      expect(el.querySelector("iframe, a")).toBeNull();
    } finally {
      el.remove();
      delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
    }
  });
});

describe("Steam call-to-action tracking", () => {
  it("tags Steam links with the player's platform as utm_content", async () => {
    const button = await mount("steam-wishlist-button", "utm_web");
    expect(button.querySelector("a")!.href).toContain(
      "utm_source=openfront&utm_medium=link&utm_campaign=utm_web&utm_content=web",
    );
    vi.spyOn(crazyGamesSDK, "isOnCrazyGames").mockReturnValue(true);
    const widget = await mount("steam-wishlist", "utm_cg");
    expect(widget.querySelector("iframe")!.src).toContain(
      "utm_source=openfront&utm_medium=widget&utm_campaign=utm_cg&utm_content=crazygames",
    );
  });

  it("counts a click on the button under its placement", async () => {
    const el = await mount("steam-wishlist-button", "click_place");
    const link = el.querySelector("a")!;
    // Not followed: jsdom would try to navigate.
    link.addEventListener("click", (e) => e.preventDefault());
    link.click();
    expect(track).toHaveBeenCalledWith({
      event: "steam_cta_click",
      placement: "click_place",
      kind: "button",
    });
  });

  it.each([
    ["steam-wishlist", "widget"],
    ["steam-wishlist-button", "button"],
  ])("counts %s seen once per placement per page load", async (tag, kind) => {
    laidOut();
    const placement = `seen_${kind}`;
    const first = await mount(tag, placement);
    look();
    first.remove();
    await mount(tag, placement);
    look();
    const views = track.mock.calls.filter(
      ([e]) => e.event === "steam_cta_view",
    );
    expect(views).toEqual([[{ event: "steam_cta_view", placement, kind }]]);
  });

  it("doesn't count a placement that is hidden", async () => {
    // No size: display:none, as the footer button on a phone.
    await mount("steam-wishlist-button", "hidden_place");
    look();
    expect(track).not.toHaveBeenCalled();
  });

  it("counts the widget seen only once it is active", async () => {
    laidOut();
    const el = await mount("steam-wishlist", "win_place", false);
    look();
    expect(track).not.toHaveBeenCalled();
    el.active = true;
    await el.updateComplete;
    await Promise.resolve();
    expect(track).toHaveBeenCalledWith({
      event: "steam_cta_view",
      placement: "win_place",
      kind: "widget",
    });
  });
});
