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

  it("reports a stale marker left visible as a graphics error, once", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const marker = new CrashMarker(() => state, "abc");
    marker.start();
    // The page dies: no stop(), no pagehide.

    reportStalePages(1_000_000 + 60_000);
    reportStalePages(1_000_000 + 60_000);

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

  it("leaves another tab's live marker alone", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const marker = new CrashMarker(() => state, "abc");
    marker.start();

    reportStalePages(1_000_000 + 5_000);

    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
    expect(markerKeys()).toHaveLength(1);
    marker.stop();
  });

  it("reports a page last seen hidden only as an event", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    setVisibility("hidden");
    const marker = new CrashMarker(() => state, "abc");
    marker.start();

    reportStalePages(1_000_000 + 60_000);

    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
    expect(telemetry.reportEvent).toHaveBeenCalledWith(
      "game_page_lost_hidden",
      expect.objectContaining({ gameID: "g1", discarded: "false" }),
    );
  });

  it("drops an unreadable marker", () => {
    localStorage.setItem("of.liveGame.bad", "{not json");

    reportStalePages();

    expect(markerKeys()).toHaveLength(0);
    expect(telemetry.reportGraphicsError).not.toHaveBeenCalled();
  });
});
