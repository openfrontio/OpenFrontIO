import { describe, expect, it, vi } from "vitest";
import {
  LiveSnapshotScheduler,
  type LiveSnapshotWorkerSource,
  type SnapshotEncoder,
} from "../../src/client/LiveSnapshotScheduler";
import type { LiveSnapshotStore } from "../../src/client/LiveSnapshotStore";

function makeHarness(overrides?: {
  captureMs?: number;
  skipped?: "busy" | "unsafe";
}) {
  let now = 100_000;
  let captureMs = overrides?.captureMs ?? 10;
  let skipped = overrides?.skipped;

  const saved: Array<{ gameID: string; tick: number }> = [];
  const snapshotData = vi.fn(async (_gitCommit?: string, _force?: boolean) => {
    if (skipped) {
      return { data: null, skipped };
    }
    return {
      data: { tick: currentTick },
      tick: currentTick,
      captureMs,
    };
  });
  const worker: LiveSnapshotWorkerSource = { snapshotData };
  const encoder: SnapshotEncoder = {
    encode: vi.fn(async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      compressed: true,
    })),
    terminate: vi.fn(),
  };
  const store = {
    save: vi.fn(async (rec: { gameID: string; tick: number }) => {
      saved.push({ gameID: rec.gameID, tick: rec.tick });
      return true;
    }),
    delete: vi.fn(async () => {
      saved.length = 0;
    }),
  } as unknown as LiveSnapshotStore;

  let currentTick = 250;
  const scheduler = new LiveSnapshotScheduler(
    "game_1",
    "commit_sha",
    worker,
    store,
    {},
    encoder,
    () => now,
  );

  return {
    scheduler,
    snapshotData,
    encoder,
    store,
    saved,
    advanceTime: (ms: number) => {
      now += ms;
    },
    setTick: (t: number) => {
      currentTick = t;
    },
    setCaptureMs: (ms: number) => {
      captureMs = ms;
    },
    setSkipped: (s: "busy" | "unsafe" | undefined) => {
      skipped = s;
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe("LiveSnapshotScheduler", () => {
  it("skips during spawn phase, before minTick, while catching up, or while paused", async () => {
    const h = makeHarness();
    h.advanceTime(35_000);

    h.scheduler.onTick({
      tick: 250,
      inSpawnPhase: true,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    h.scheduler.onTick({
      tick: 100,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    h.scheduler.onTick({
      tick: 250,
      inSpawnPhase: false,
      catchingUp: true,
      paused: false,
      tickDurationMs: 5,
    });
    h.scheduler.onTick({
      tick: 250,
      inSpawnPhase: false,
      catchingUp: false,
      paused: true,
      tickDurationMs: 5,
    });
    await flushMicrotasks();
    expect(h.snapshotData).not.toHaveBeenCalled();
  });

  it("defers on heavy ticks and captures on a calm tick", async () => {
    const h = makeHarness();
    h.advanceTime(30_000);

    // Heavy tick (55ms > 35ms calm cap) -> deferred
    h.scheduler.onTick({
      tick: 250,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 55,
    });
    await flushMicrotasks();
    expect(h.snapshotData).not.toHaveBeenCalled();

    // Calm tick (12ms <= 35ms) -> captures & saves
    h.setTick(251);
    h.scheduler.onTick({
      tick: 251,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 12,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledTimes(1);
    expect(h.saved).toEqual([{ gameID: "game_1", tick: 251 }]);
  });

  it("adapts to slow devices whose ticks never dip below 35ms", async () => {
    const h = makeHarness();

    // Record slow-device baseline ticks (50-65ms)
    for (let i = 0; i < 20; i++) {
      h.scheduler.onTick({
        tick: 200 + i,
        inSpawnPhase: false,
        catchingUp: false,
        paused: false,
        tickDurationMs: 50 + (i % 15),
      });
    }

    // At 30s (baseInterval), 55ms is deferred
    h.advanceTime(30_000);
    h.setTick(300);
    h.scheduler.onTick({
      tick: 300,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 55,
    });
    await flushMicrotasks();
    expect(h.snapshotData).not.toHaveBeenCalled();

    // After slowDeviceGraceMs (+30s -> 60s elapsed), 55ms <= min(75, 50+15) triggers
    h.advanceTime(30_000);
    h.setTick(350);
    h.scheduler.onTick({
      tick: 350,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 55,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledTimes(1);
    expect(h.saved).toEqual([{ gameID: "game_1", tick: 350 }]);
  });

  it("backs off interval on slow captures and recovers on fast captures", async () => {
    const h = makeHarness({ captureMs: 65 });
    expect(h.scheduler.currentIntervalMs()).toBe(30_000);

    h.advanceTime(30_000);
    h.setTick(300);
    h.scheduler.onTick({
      tick: 300,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 10,
    });
    await flushMicrotasks();
    expect(h.scheduler.currentIntervalMs()).toBe(60_000);

    // Fast capture brings it back down to 30s
    h.setCaptureMs(12);
    h.advanceTime(60_000);
    h.setTick(900);
    h.scheduler.onTick({
      tick: 900,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 10,
    });
    await flushMicrotasks();
    expect(h.scheduler.currentIntervalMs()).toBe(30_000);
  });

  it("retries later when worker skips due to busy or unsafe water graph", async () => {
    const h = makeHarness({ skipped: "unsafe" });
    h.advanceTime(30_000);
    h.setTick(300);
    h.scheduler.onTick({
      tick: 300,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledTimes(1);
    expect(h.saved).toHaveLength(0);

    // Next tick once safe succeeds immediately (lastSnapshotAt wasn't bumped)
    h.setSkipped(undefined);
    h.setTick(301);
    h.scheduler.onTick({
      tick: 301,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledTimes(2);
    expect(h.saved).toEqual([{ gameID: "game_1", tick: 301 }]);
  });

  it("captures on visibilitychange hidden when stale", async () => {
    const h = makeHarness();
    h.advanceTime(20_000);
    h.setTick(320);

    h.scheduler.onVisibilityHidden({
      tick: 320,
      inSpawnPhase: false,
      catchingUp: false,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledWith("commit_sha", true);
    expect(h.saved).toEqual([{ gameID: "game_1", tick: 320 }]);
  });

  it("invalidate() cancels in-flight encodes, prevents future captures, and clears cache", async () => {
    let resolveEncode!: (
      val: { bytes: Uint8Array; compressed: boolean } | null,
    ) => void;
    const h = makeHarness();
    (h.encoder.encode as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEncode = resolve;
        }),
    );

    h.advanceTime(30_000);
    h.setTick(400);
    h.scheduler.onTick({
      tick: 400,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    await flushMicrotasks();

    // Invalidate while encode is still pending
    const invDone = h.scheduler.invalidate();
    resolveEncode({ bytes: new Uint8Array([9, 9]), compressed: true });
    await invDone;
    await flushMicrotasks();

    // The invalidated capture must not have saved, and delete must have run.
    expect(h.saved).toEqual([]);
    expect(h.store.delete).toHaveBeenCalledWith("game_1");

    // Subsequent ticks must never start new captures.
    h.advanceTime(60_000);
    h.setTick(900);
    h.scheduler.onTick({
      tick: 900,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    await flushMicrotasks();
    expect(h.snapshotData).toHaveBeenCalledTimes(1);
  });

  it("does not suppress tab-hide capture after a failed encode", async () => {
    const h = makeHarness();
    (h.encoder.encode as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

    // Periodic attempt at 30s fails encoding -> nothing saved.
    h.advanceTime(30_000);
    h.setTick(300);
    h.scheduler.onTick({
      tick: 300,
      inSpawnPhase: false,
      catchingUp: false,
      paused: false,
      tickDurationMs: 5,
    });
    await flushMicrotasks();
    expect(h.saved).toEqual([]);

    // 5s later (still < 15s since attempt, but > 15s since lastSavedAt),
    // hiding the tab on a newer tick still captures and saves.
    h.advanceTime(5_000);
    h.setTick(350);
    h.scheduler.onVisibilityHidden({
      tick: 350,
      inSpawnPhase: false,
      catchingUp: false,
    });
    await flushMicrotasks();
    expect(h.saved).toEqual([{ gameID: "game_1", tick: 350 }]);
  });
});
