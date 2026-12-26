import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const telemetry = vi.hoisted(() => ({
  reportGraphicsError: vi.fn(),
  reportEvent: vi.fn(),
}));
vi.mock("../../src/client/Telemetry", () => telemetry);

import {
  CrashMarker,
  type LiveGameState,
  reportStalePages,
} from "../../src/client/GraphicsCrashMarker";

const state: LiveGameState = {
  gameID: "g1",
  map: "World",
  players: 1200,
  tick: 4000,
  gpu: "ANGLE (NVIDIA)",
  gpuMB: 512,
  contextLosses: 1,
};

function markerKeys(): string[] {
  return Object.keys(localStorage).filter((k) => k.startsWith("of.liveGame."));
}

function setVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => value,
  });
}

describe("GraphicsCrashMarker", () => {
  beforeEach(() => {
    localStorage.clear();
    telemetry.reportGraphicsError.mockClear();
    telemetry.reportEvent.mockClear();
    setVisibility("visible");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a marker while the game runs and removes it on stop", () => {
    const marker = new CrashMarker(() => state, "abc");

    marker.start();
    expect(markerKeys()).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(markerKeys()[0])!)).toMatchObject({
      gameID: "g1",
      players: 1200,
      visible: true,
      version: "abc",
    });

    marker.stop();
    expect(markerKeys()).toHaveLength(0);
  });

  it("removes the marker when the page unloads normally", () => {
    const marker = new CrashMarker(() => state, "abc");
    marker.start();

    window.dispatchEvent(new Event("pagehide"));

    expect(markerKeys()).toHaveLength(0);
    marker.stop();
  });

  it("reports a stale marker left visible as a graphics error, once", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const marker = new CrashMarker(() => state, "abc");
    marker.start();
    // The page dies: no stop(), no pagehide.

    await reportStalePages(1_000_000 + 60_000);
    await reportStalePages(1_000_000 + 60_000);

    expect(telemetry.reportGraphicsError).toHaveBeenCalledOnce();
    expect(telemetry.reportGraphicsError).toHaveBeenCalledWith(
      "Game page died without unloading",
      expect.objectContaining({
        gameID: "g1",
        gpu: "ANGLE (NVIDIA)",
        silentS: "60",
      }),
    );
    expect(markerKeys()).toHaveLength(0);
  });

  it("leaves another tab's live marker alone", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const marker = new CrashMarker(() => state, "abc");
    marker.start();

    await reportStalePages(1_000_000 + 5_000);

    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
    expect(markerKeys()).toHaveLength(1);
    marker.stop();
  });

  it("reports a page last seen hidden only as an event", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    setVisibility("hidden");
    const marker = new CrashMarker(() => state, "abc");
    marker.start();

    // Without Web Locks a hidden tab's heartbeat may just be throttled.
    await reportStalePages(1_000_000 + 60_000);
    expect(telemetry.reportEvent).not.toHaveBeenCalled();

    await reportStalePages(1_000_000 + 20 * 60_000);
    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
    expect(telemetry.reportEvent).toHaveBeenCalledWith(
      "game_page_lost_hidden",
      expect.objectContaining({ gameID: "g1" }),
    );
  });

  it("does not let a discarded tab's reload downgrade another page's crash", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    new CrashMarker(() => state, "abc").start();
    Object.defineProperty(document, "wasDiscarded", {
      configurable: true,
      value: true,
    });

    await reportStalePages(1_000_000 + 60_000);

    expect(telemetry.reportGraphicsError).toHaveBeenCalledWith(
      "Game page died without unloading",
      expect.objectContaining({ reporterDiscarded: "true" }),
    );
    delete (document as { wasDiscarded?: boolean }).wasDiscarded;
  });

  it("skips a marker whose page still holds its lock, however stale", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const held: string[] = [];
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (name: string) => {
          held.push(name);
          return new Promise(() => {});
        },
        query: async () => ({ held: held.map((name) => ({ name })) }),
      },
    });
    try {
      new CrashMarker(() => state, "abc").start();

      await reportStalePages(1_000_000 + 60 * 60_000);
      expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
      expect(markerKeys()).toHaveLength(1);

      // The page died: the browser released its lock.
      held.length = 0;
      await reportStalePages(1_000_000 + 60 * 60_000);
      expect(telemetry.reportGraphicsError).toHaveBeenCalledOnce();
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it("reports a crash found too fresh at boot once its window passes", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    new CrashMarker(() => state, "abc").start();
    // The page dies and the player reloads straight away.
    vi.clearAllTimers();
    vi.setSystemTime(1_000_000 + 5_000);

    await reportStalePages();
    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(telemetry.reportGraphicsError).toHaveBeenCalledOnce();
    expect(markerKeys()).toHaveLength(0);
  });

  it("drops an unreadable marker", async () => {
    localStorage.setItem("of.liveGame.bad", "{not json");

    await reportStalePages();

    expect(markerKeys()).toHaveLength(0);
    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
  });
});
