import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/HomepagePromos";
import type { HomepagePromos } from "../../src/client/HomepagePromos";
import { hideMenuChrome, restoreMenuChrome } from "../../src/client/MenuChrome";
import { reportEvent } from "../../src/client/Telemetry";

vi.mock("../../src/client/Telemetry", () => ({ reportEvent: vi.fn() }));

// GPT, already loaded: <homepage-promos> subscribes to renders as it connects.
window.googletag = {
  cmd: {
    push: (fn: () => void) => fn(),
  } as unknown as Array<() => void>,
  pubads: () => ({
    setTargeting: () => {},
    addEventListener: () => {},
  }),
};

// The index.html stub before ramp.js loads: a queue and nothing else. drain()
// stands in for ramp.js arriving and running whatever was queued.
function stubRamp() {
  const que: Array<() => void> = [];
  const ramp = {
    que,
    spaAddAds: vi.fn(),
    destroyUnits: vi.fn(() => Promise.resolve()),
    addUnits: vi.fn(() => Promise.resolve()),
    displayUnits: vi.fn(),
  };
  (window as unknown as { ramp: unknown }).ramp = ramp;
  return {
    ramp,
    drain: () => que.splice(0).forEach((fn) => fn()),
  };
}

function addedTypes(ramp: ReturnType<typeof stubRamp>["ramp"]): string[] {
  return ramp.spaAddAds.mock.calls.flatMap(([ads]) =>
    (ads as Array<{ type: string }>).map((a) => a.type),
  );
}

function userMe(): void {
  document.dispatchEvent(new CustomEvent("userMeResponse", { detail: false }));
}

let promos: HomepagePromos;

beforeEach(() => {
  window.adsEnabled = true;
  localStorage.setItem("gamesPlayed", "2");
  promos = document.createElement("homepage-promos") as HomepagePromos;
  document.body.appendChild(promos);
});

afterEach(() => {
  promos.remove();
  restoreMenuChrome();
  delete (window as unknown as { ramp?: unknown }).ramp;
  localStorage.removeItem("gamesPlayed");
});

describe("HomepagePromos in a running game", () => {
  it("does not reload the homepage ads when userMeResponse fires mid-game", () => {
    const { ramp, drain } = stubRamp();
    promos.close();
    hideMenuChrome();

    userMe();
    drain();

    expect(ramp.spaAddAds).not.toHaveBeenCalled();
  });

  it("drops gutter ads queued before the game when ramp.js loads after it starts", () => {
    const { ramp, drain } = stubRamp();
    userMe();
    promos.close();
    hideMenuChrome();

    drain();

    expect(ramp.spaAddAds).not.toHaveBeenCalled();
  });

  it("loads the gutter ads again once the menu is restored", () => {
    const { ramp, drain } = stubRamp();
    promos.close();
    hideMenuChrome();
    userMe();

    restoreMenuChrome();
    drain();

    expect(addedTypes(ramp)).toEqual(["left_rail", "right_rail", "flex"]);
  });

  it("does not restore the gutter ads for an ad-free player", () => {
    const { ramp, drain } = stubRamp();
    window.adsEnabled = false;
    hideMenuChrome();

    restoreMenuChrome();
    drain();

    expect(ramp.spaAddAds).not.toHaveBeenCalled();
  });

  it("drops queued ads when the player turned out ad-free before ramp.js loaded", () => {
    const { ramp, drain } = stubRamp();
    userMe();
    window.adsEnabled = false;

    drain();

    expect(ramp.spaAddAds).not.toHaveBeenCalled();
  });
});

describe("HomepagePromos flex header ad", () => {
  it("is left out until the player has played two games", () => {
    localStorage.setItem("gamesPlayed", "1");
    const { ramp, drain } = stubRamp();

    userMe();
    drain();

    expect(addedTypes(ramp)).toEqual(["left_rail", "right_rail"]);
  });

  it("is left out for a player with no games played", () => {
    localStorage.removeItem("gamesPlayed");
    const { ramp, drain } = stubRamp();

    userMe();
    drain();

    expect(addedTypes(ramp)).toEqual(["left_rail", "right_rail"]);
  });

  it("loads once the player has played two games", () => {
    const { ramp, drain } = stubRamp();

    userMe();
    drain();

    expect(addedTypes(ramp)).toEqual(["left_rail", "right_rail", "flex"]);
  });
});

describe("HomepagePromos ad frames over the game", () => {
  function joinLobby(): void {
    document.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail: { gameID: "cSkwPxCLWx", source: "public" },
      }),
    );
  }

  function drawOverlay(): HTMLElement {
    const overlay = document.createElement("div");
    overlay.id = "takeover";
    const frame = document.createElement("iframe");
    frame.getBoundingClientRect = () => new DOMRect(0, 600, 728, 90);
    overlay.appendChild(frame);
    return document.body.appendChild(overlay);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    // Reconnected so its escaped-ad timer runs on the fake clock.
    promos.remove();
    document.body.appendChild(promos);
    vi.mocked(reportEvent).mockClear();
    stubRamp();
    hideMenuChrome();
    joinLobby();
  });

  afterEach(() => {
    document.getElementById("takeover")?.remove();
    vi.useRealTimers();
  });

  it("reports an ad frame drawn over the game once, and leaves it there", async () => {
    promos.spawnPhaseEnded();
    await vi.advanceTimersByTimeAsync(0);

    const overlay = drawOverlay();
    await vi.advanceTimersByTimeAsync(1000);
    document.body.appendChild(document.createElement("div")).remove();
    await vi.advanceTimersByTimeAsync(1000);

    expect(reportEvent).toHaveBeenCalledExactlyOnceWith(
      "ad_frame_in_game",
      expect.objectContaining({
        gameID: "cSkwPxCLWx",
        lobbySource: "public",
        elementId: "takeover",
        frameRect: "0,600,728,90",
        action: "reported",
      }),
    );
    expect(overlay.isConnected).toBe(true);
  });

  it("reports an ad frame already over the game when the spawn phase ends", async () => {
    drawOverlay();
    promos.spawnPhaseEnded();
    await vi.advanceTimersByTimeAsync(1000);

    expect(reportEvent).toHaveBeenCalledWith(
      "ad_frame_in_game",
      expect.objectContaining({ elementId: "takeover" }),
    );
  });

  it("reports an ad frame that a style change alone brings on screen", async () => {
    promos.spawnPhaseEnded();
    const overlay = drawOverlay();
    const frame = overlay.querySelector("iframe")!;
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reportEvent).not.toHaveBeenCalled();

    frame.getBoundingClientRect = () => new DOMRect(0, 600, 728, 90);
    await vi.advanceTimersByTimeAsync(1000);

    expect(reportEvent).toHaveBeenCalledWith(
      "ad_frame_in_game",
      expect.objectContaining({ elementId: "takeover" }),
    );
  });

  function drawTtxOverlay(): HTMLElement {
    const overlay = document.createElement("div");
    overlay.className = "ttx-lb";
    overlay.appendChild(document.createElement("iframe"));
    return document.body.appendChild(overlay);
  }

  it("removes The Trade Desk's overlay as it lands, spawn phase included", async () => {
    const overlay = drawTtxOverlay();
    await vi.advanceTimersByTimeAsync(0);

    expect(overlay.isConnected).toBe(false);
    expect(reportEvent).toHaveBeenCalledExactlyOnceWith(
      "ad_frame_in_game",
      expect.objectContaining({
        gameID: "cSkwPxCLWx",
        elementClass: "ttx-lb",
        secondsAfterDestroy: "",
        action: "removed",
      }),
    );
  });

  it("removes an element that becomes The Trade Desk's overlay during spawn", async () => {
    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.appendChild(document.createElement("iframe"));
    await vi.advanceTimersByTimeAsync(0);
    overlay.className = "ttx-lb";

    await vi.advanceTimersByTimeAsync(1000);

    expect(overlay.isConnected).toBe(false);
    expect(reportEvent).toHaveBeenCalledWith(
      "ad_frame_in_game",
      expect.objectContaining({ action: "removed" }),
    );
  });

  it("reports an overlay that turns escaped mid-game once, as removed", async () => {
    // Offsets the stray-frame scan (ticks at 1.5s, 2.5s) from the
    // escaped-ad check (ticks at 1s, 2s, 3s), so the scan sees it first.
    await vi.advanceTimersByTimeAsync(500);
    promos.spawnPhaseEnded();
    await vi.advanceTimersByTimeAsync(1600);
    const stray = document.body.appendChild(document.createElement("div"));
    const frame = stray.appendChild(document.createElement("iframe"));
    frame.getBoundingClientRect = () => new DOMRect(0, 600, 728, 90);
    await vi.advanceTimersByTimeAsync(0);
    stray.className = "ttx-lb";

    await vi.advanceTimersByTimeAsync(400);

    expect(stray.isConnected).toBe(false);
    expect(reportEvent).toHaveBeenCalledExactlyOnceWith(
      "ad_frame_in_game",
      expect.objectContaining({ elementClass: "ttx-lb", action: "removed" }),
    );
  });

  it("leaves The Trade Desk's overlay alone on the menu", async () => {
    restoreMenuChrome();
    const overlay = drawTtxOverlay();
    await vi.advanceTimersByTimeAsync(1000);

    expect(overlay.isConnected).toBe(true);
    expect(reportEvent).not.toHaveBeenCalled();
    overlay.remove();
  });

  it("ignores ad frames during spawn", async () => {
    drawOverlay();
    await vi.advanceTimersByTimeAsync(1000);

    expect(reportEvent).not.toHaveBeenCalled();
  });

  it("ignores ad frames once the player is back on the menu", async () => {
    promos.spawnPhaseEnded();
    await vi.advanceTimersByTimeAsync(0);
    restoreMenuChrome();

    drawOverlay();
    await vi.advanceTimersByTimeAsync(1000);

    expect(reportEvent).not.toHaveBeenCalled();
  });
});

describe("HomepagePromos docked header ad", () => {
  // jsdom has no ResizeObserver; the tests drive the unit through style
  // changes instead.
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;

  function dockFlex(height: number): HTMLElement {
    const flex = document.createElement("div");
    flex.id = "pw-oop-flex";
    flex.style.position = "fixed";
    resize(flex, height);
    return document.body.appendChild(flex);
  }

  function resize(flex: HTMLElement, height: number): void {
    flex.getBoundingClientRect = () => new DOMRect(0, 0, 1280, height);
  }

  const topAdHeight = () =>
    document.documentElement.style.getPropertyValue("--top-ad-height");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(reportEvent).mockClear();
    document.body.classList.add("page-open");
  });

  afterEach(() => {
    document.getElementById("pw-oop-flex")?.remove();
    document.body.classList.remove("page-open");
    vi.useRealTimers();
  });

  it("makes room for a docked leaderboard", async () => {
    const { ramp } = stubRamp();
    const flex = dockFlex(90);
    await vi.advanceTimersByTimeAsync(1000);

    expect(topAdHeight()).toBe("90px");
    expect(flex.style.visibility).toBe("");
    expect(ramp.destroyUnits).not.toHaveBeenCalled();
  });

  it("destroys a skin that stays docked tall instead of pushing the page under it", async () => {
    const { ramp } = stubRamp();
    const flex = dockFlex(280);
    await vi.advanceTimersByTimeAsync(1000);
    flex.style.top = "0px";
    await vi.advanceTimersByTimeAsync(1000);

    expect(topAdHeight()).toBe("");
    expect(ramp.destroyUnits).toHaveBeenCalledExactlyOnceWith("pw-oop-flex");
    expect(reportEvent).toHaveBeenCalledExactlyOnceWith(
      "top_ad_oversized",
      expect.objectContaining({ height: "280" }),
    );
  });

  it("leaves a tall legacy #adBanner alone", async () => {
    const { ramp } = stubRamp();
    const banner = dockFlex(280);
    banner.id = "adBanner";
    await vi.advanceTimersByTimeAsync(1000);

    expect(banner.style.visibility).toBe("");
    expect(ramp.destroyUnits).not.toHaveBeenCalled();
    banner.remove();
  });

  it("leaves a docked skin alone on the homepage", async () => {
    const { ramp } = stubRamp();
    document.body.classList.remove("page-open");
    const flex = dockFlex(280);
    await vi.advanceTimersByTimeAsync(1000);

    expect(flex.isConnected).toBe(true);
    expect(topAdHeight()).toBe("280px");
    expect(ramp.destroyUnits).not.toHaveBeenCalled();
  });

  it("destroys a docked skin once a page opens over it", async () => {
    const { ramp } = stubRamp();
    document.body.classList.remove("page-open");
    dockFlex(280);
    await vi.advanceTimersByTimeAsync(1000);
    document.body.classList.add("page-open");
    await vi.advanceTimersByTimeAsync(1000);

    expect(ramp.destroyUnits).toHaveBeenCalledExactlyOnceWith("pw-oop-flex");
  });

  it("keeps a skin whose page closes while it settles", async () => {
    const { ramp } = stubRamp();
    dockFlex(280);
    await vi.advanceTimersByTimeAsync(500);
    document.body.classList.remove("page-open");
    await vi.advanceTimersByTimeAsync(1000);

    expect(ramp.destroyUnits).not.toHaveBeenCalled();
  });

  it("keeps a leaderboard that measures tall for a moment as it docks", async () => {
    const { ramp } = stubRamp();
    const flex = dockFlex(350);
    await vi.advanceTimersByTimeAsync(0);
    resize(flex, 90);
    flex.style.top = "0px";
    await vi.advanceTimersByTimeAsync(1000);

    expect(topAdHeight()).toBe("90px");
    expect(ramp.destroyUnits).not.toHaveBeenCalled();
  });

  it("checks a skin that replaces the unit while a check is pending", async () => {
    const { ramp } = stubRamp();
    const first = dockFlex(350);
    await vi.advanceTimersByTimeAsync(500);
    first.remove();
    dockFlex(280);
    await vi.advanceTimersByTimeAsync(1000);

    expect(ramp.destroyUnits).toHaveBeenCalledExactlyOnceWith("pw-oop-flex");
  });

  it("removes a skin its destroy left on the page", async () => {
    const { ramp } = stubRamp();
    ramp.destroyUnits.mockRejectedValue(new Error("unknown unit"));
    const flex = dockFlex(280);
    await vi.advanceTimersByTimeAsync(1000);

    expect(flex.isConnected).toBe(false);
    expect(topAdHeight()).toBe("");
  });
});
