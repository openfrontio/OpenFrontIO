import { beforeEach, describe, expect, it, vi } from "vitest";

const telemetry = vi.hoisted(() => ({
  reportGraphicsError: vi.fn(),
  reportEvent: vi.fn(),
}));
vi.mock("../../src/client/Telemetry", () => telemetry);
vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: { gitCommit: () => "abc" },
}));

import { GraphicsMonitor } from "../../src/client/GraphicsMonitor";
import type {
  GLContextEvent,
  MapRenderer,
} from "../../src/client/render/gl/MapRenderer";

function fakeView() {
  return {
    onContextEvent: null as ((e: GLContextEvent) => void) | null,
    contextLossCount: 0,
    gpu: {
      renderer: "ANGLE (AMD)",
      maxTextureSize: 16384,
      memory: { bytes: 3 * 1024 * 1024, peakBytes: 0, reset: () => {} },
    },
  };
}

function monitor(view: ReturnType<typeof fakeView>) {
  return new GraphicsMonitor(view as unknown as MapRenderer, {
    gameID: "g1",
    map: "World",
    players: () => 1500,
    tick: () => 900,
  });
}

describe("GraphicsMonitor", () => {
  beforeEach(() => {
    localStorage.clear();
    telemetry.reportGraphicsError.mockClear();
    telemetry.reportEvent.mockClear();
  });

  it("reports a context loss as a graphics error with the game and GPU", () => {
    const view = fakeView();
    const m = monitor(view);
    m.start();

    view.onContextEvent!({
      kind: "lost",
      lossCount: 2,
      rendererAgeMs: 61_000,
      gpuBytes: 700 * 1024 * 1024,
      gpuPeakBytes: 900 * 1024 * 1024,
    });

    expect(telemetry.reportGraphicsError).toHaveBeenCalledWith(
      "WebGL context lost",
      expect.objectContaining({
        gameID: "g1",
        map: "World",
        players: "1500",
        tick: "900",
        gpu: "ANGLE (AMD)",
        lossCount: "2",
        rendererAgeS: "61",
        gpuMB: "700",
        gpuPeakMB: "900",
      }),
    );
    m.stop();
    expect(view.onContextEvent).toBeNull();
  });

  it("reports a restore as an event and a failed restore as an error", () => {
    const view = fakeView();
    const m = monitor(view);
    m.start();

    view.onContextEvent!({ kind: "restored", lossCount: 1, restoreMs: 250 });
    view.onContextEvent!({
      kind: "restore_failed",
      lossCount: 2,
      restoreMs: 80,
      error: new Error("WebGL2 unavailable: software"),
    });

    expect(telemetry.reportEvent).toHaveBeenCalledWith(
      "gl_context_restored",
      expect.objectContaining({ restoreMs: "250", lossCount: "1" }),
    );
    expect(telemetry.reportGraphicsError).toHaveBeenCalledWith(
      "WebGL context restore failed",
      expect.objectContaining({
        error: "Error: WebGL2 unavailable: software",
      }),
    );
    m.stop();
  });

  it("starts the crash marker on the first frame, not before", () => {
    const m = monitor(fakeView());
    m.start();
    const keys = () =>
      Object.keys(localStorage).filter((k) => k.startsWith("of.liveGame."));

    expect(keys()).toHaveLength(0);
    m.onFrame();
    expect(keys()).toHaveLength(1);
    expect(m.gpuMB()).toBe(3);

    m.stop();
    expect(keys()).toHaveLength(0);
  });
});
