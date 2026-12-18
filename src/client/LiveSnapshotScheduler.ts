import { GameID } from "@openfront/engine-api/Schemas";
import {
  EncodeSnapshotMessage,
  WorkerMessage,
} from "@openfront/engine-api/worker/WorkerMessages";
import { generateID } from "@openfront/shared/SharedUtil";
import { LiveSnapshotStore, liveSnapshotStore } from "./LiveSnapshotStore";
import { createGameWorker } from "./WorkerClient";

export interface LiveSnapshotWorkerSource {
  snapshotData(
    gitCommit?: string,
    force?: boolean,
  ): Promise<{
    data: unknown | null;
    tick?: number;
    captureMs?: number;
    skipped?: "busy" | "unsafe";
  }>;
}

export interface SnapshotEncoder {
  encode(
    data: unknown,
  ): Promise<{ bytes: Uint8Array; compressed: boolean } | null>;
  terminate(): void;
}

export interface LiveSnapshotSchedulerConfig {
  /** Base interval between live snapshots (ms). */
  baseIntervalMs?: number;
  /** Maximum backoff interval when captures are slow (ms). */
  maxIntervalMs?: number;
  /** Don't snapshot before this tick (early game reloads instantly). */
  minTick?: number;
  /** Tick duration threshold considered calm on normal devices (ms). */
  calmTickMs?: number;
  /** Extra wait past targetIntervalMs before adapting to slow devices (ms). */
  slowDeviceGraceMs?: number;
  /** Hard upper bound on deferral past targetIntervalMs (ms). */
  maxDeferMs?: number;
  /** Capture duration above which the interval doubles (ms). */
  slowCaptureMs?: number;
  /** Capture duration below which a backed-off interval recovers (ms). */
  fastCaptureMs?: number;
  /** Sliding window of recent ticks tracked for slow-device detection. */
  tickWindowSize?: number;
  /** Minimum staleness before capturing on tab hide (ms). */
  hideMinAgeMs?: number;
  /** Returns whether the local player is still an alive participant. */
  isPlayerAlive?: () => boolean;
}

const DEFAULTS: Required<Omit<LiveSnapshotSchedulerConfig, "isPlayerAlive">> = {
  baseIntervalMs: 30_000,
  maxIntervalMs: 120_000,
  minTick: 200,
  calmTickMs: 35,
  slowDeviceGraceMs: 30_000,
  maxDeferMs: 60_000,
  slowCaptureMs: 50,
  fastCaptureMs: 20,
  tickWindowSize: 300,
  hideMinAgeMs: 15_000,
};

function collectTransferables(value: unknown): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || typeof cur !== "object") continue;
    if (ArrayBuffer.isView(cur)) {
      const buf = cur.buffer;
      if (buf instanceof ArrayBuffer && buf.byteLength > 0) {
        seen.add(buf);
      }
      continue;
    }
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) stack.push(cur[i]);
      continue;
    }
    for (const v of Object.values(cur as Record<string, unknown>)) {
      if (v !== null && typeof v === "object") stack.push(v);
    }
  }
  return [...seen];
}

class WorkerSnapshotEncoder implements SnapshotEncoder {
  private workerPromise: Promise<Worker> | null = null;
  private worker: Worker | null = null;
  private pending = new Map<
    string,
    (res: { bytes: Uint8Array; compressed: boolean } | null) => void
  >();
  private terminated = false;

  private discardWorker(failed: Worker): void {
    failed.terminate();
    if (this.worker === failed) {
      this.worker = null;
    }
    this.workerPromise = null;
    for (const cb of this.pending.values()) cb(null);
    this.pending.clear();
  }

  private async getWorker(): Promise<Worker | null> {
    if (this.terminated) return null;
    if (this.worker) return this.worker;
    this.workerPromise ??= createGameWorker().then((w) => {
      w.addEventListener("message", (e: MessageEvent<WorkerMessage>) => {
        if (e.data.type !== "encode_snapshot_result" || !e.data.id) return;
        const cb = this.pending.get(e.data.id);
        if (!cb) return;
        this.pending.delete(e.data.id);
        cb(
          e.data.bytes
            ? { bytes: e.data.bytes, compressed: e.data.compressed }
            : null,
        );
      });
      w.addEventListener("error", () => {
        this.discardWorker(w);
      });
      if (this.terminated) {
        w.terminate();
      } else {
        this.worker = w;
      }
      return w;
    });
    try {
      const w = await this.workerPromise;
      return this.terminated ? null : w;
    } catch {
      this.workerPromise = null;
      return null;
    }
  }

  async encode(
    data: unknown,
  ): Promise<{ bytes: Uint8Array; compressed: boolean } | null> {
    const worker = await this.getWorker();
    if (!worker) return null;
    const id = generateID();
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      const transfers = collectTransferables(data);
      worker.postMessage(
        { type: "encode_snapshot", id, data } satisfies EncodeSnapshotMessage,
        transfers,
      );
    });
  }

  terminate(): void {
    this.terminated = true;
    for (const cb of this.pending.values()) cb(null);
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerPromise = null;
  }
}

/**
 * Coordinates periodic, low-impact live game snapshots:
 * 1. Waits for calm ticks (or adapts to slow devices that never dip below
 *    the calm cap, using a rolling window of recent tick durations).
 * 2. Captures plain snapshot data synchronously on the engine worker at a
 *    safe tick boundary (pendingTurns === 0 and stable water graph).
 * 3. Transfers typed-array buffers zero-copy to a separate background worker
 *    instance for binary encoding + gzip, then persists to IndexedDB.
 */
export class LiveSnapshotScheduler {
  private readonly cfg: Required<
    Omit<LiveSnapshotSchedulerConfig, "isPlayerAlive">
  >;
  private readonly isPlayerAlive: () => boolean;
  private readonly encoder: SnapshotEncoder;
  private readonly tickSamples: number[] = [];
  private tickSampleIdx = 0;

  private targetIntervalMs: number;
  private lastAttemptAt: number;
  private lastSavedAt: number;
  private lastSavedTick = 0;
  private inFlight = false;
  private stopped = false;
  private invalidated = false;
  private pendingPersist: Promise<void> | null = null;
  private pendingSave: Promise<boolean> | null = null;

  constructor(
    private readonly gameID: GameID,
    private readonly gitCommit: string,
    private readonly worker: LiveSnapshotWorkerSource,
    private readonly store: LiveSnapshotStore = liveSnapshotStore,
    config: LiveSnapshotSchedulerConfig = {},
    encoder?: SnapshotEncoder,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.cfg = { ...DEFAULTS, ...config };
    this.isPlayerAlive = config.isPlayerAlive ?? (() => true);
    this.targetIntervalMs = this.cfg.baseIntervalMs;
    const startNow = this.now();
    this.lastAttemptAt = startNow;
    this.lastSavedAt = startNow;
    this.encoder = encoder ?? new WorkerSnapshotEncoder();
  }

  /** Exposed for diagnostics and tests. */
  currentIntervalMs(): number {
    return this.targetIntervalMs;
  }

  /** Exposed for diagnostics and tests. */
  lastCapturedTick(): number {
    return this.lastSavedTick;
  }

  /**
   * Called after each tick update reaches the client. Decides whether to
   * trigger a non-blocking snapshot capture on this tick.
   */
  onTick(params: {
    tick: number;
    inSpawnPhase: boolean;
    catchingUp: boolean;
    paused: boolean;
    tickDurationMs: number | undefined;
  }): void {
    if (this.stopped || this.invalidated || !this.gitCommit) return;

    if (
      params.tickDurationMs !== undefined &&
      Number.isFinite(params.tickDurationMs)
    ) {
      if (this.tickSamples.length < this.cfg.tickWindowSize) {
        this.tickSamples.push(params.tickDurationMs);
      } else {
        this.tickSamples[this.tickSampleIdx] = params.tickDurationMs;
        this.tickSampleIdx = (this.tickSampleIdx + 1) % this.cfg.tickWindowSize;
      }
    }

    if (
      this.inFlight ||
      params.inSpawnPhase ||
      params.catchingUp ||
      params.paused ||
      params.tick < this.cfg.minTick ||
      params.tick <= this.lastSavedTick
    ) {
      return;
    }

    const elapsed = this.now() - this.lastAttemptAt;
    if (elapsed < this.targetIntervalMs) {
      return;
    }

    const tickMs = params.tickDurationMs ?? 0;
    if (!this.isTickCalmEnough(tickMs, elapsed)) {
      return;
    }

    void this.capture(false);
  }

  /**
   * Triggers a best-effort snapshot when the tab is hidden or the player is
   * leaving, provided enough time has passed since the last checkpoint.
   */
  onVisibilityHidden(params: {
    tick: number;
    inSpawnPhase: boolean;
    catchingUp: boolean;
  }): void {
    if (
      this.stopped ||
      this.invalidated ||
      !this.gitCommit ||
      this.inFlight ||
      params.inSpawnPhase ||
      params.catchingUp ||
      params.tick < this.cfg.minTick ||
      params.tick <= this.lastSavedTick
    ) {
      return;
    }
    if (this.now() - this.lastSavedAt < this.cfg.hideMinAgeMs) {
      return;
    }
    void this.capture(true);
  }

  /**
   * Permanently disables snapshots for this game (used on desync or win),
   * prevents any in-flight encode from saving, waits for any in-progress save
   * to finish, and deletes the cached snapshot so IndexedDB stays empty.
   */
  async invalidate(): Promise<void> {
    this.invalidated = true;
    this.stopped = true;
    this.encoder.terminate();
    if (this.pendingSave) {
      try {
        await this.pendingSave;
      } catch {
        // Ignore save errors; we are deleting the entry next.
      }
    }
    await this.store.delete(this.gameID);
  }

  /**
   * Stops scheduling new snapshots on a normal leave. Any already-captured
   * valid snapshot finishing encoding/saving in the background encoder is
   * allowed to complete before the encoder worker is terminated.
   */
  stop(): void {
    this.stopped = true;
    const inflight = this.pendingPersist;
    if (inflight) {
      void inflight.finally(() => this.encoder.terminate());
    } else {
      this.encoder.terminate();
    }
  }

  private isTickCalmEnough(tickMs: number, elapsedMs: number): boolean {
    if (tickMs <= this.cfg.calmTickMs) {
      return true;
    }
    const overDueMs = elapsedMs - this.targetIntervalMs;
    if (overDueMs >= this.cfg.maxDeferMs) {
      return true;
    }
    if (
      overDueMs >= this.cfg.slowDeviceGraceMs &&
      this.tickSamples.length > 0
    ) {
      let minMs = Infinity;
      for (let i = 0; i < this.tickSamples.length; i++) {
        if (this.tickSamples[i] < minMs) minMs = this.tickSamples[i];
      }
      // On slow devices whose baseline ticks never drop under calmTickMs,
      // snapshot on a tick that is relatively calm for that device.
      const adaptiveCap = Math.min(75, minMs + 15);
      return tickMs <= adaptiveCap;
    }
    return false;
  }

  private adjustInterval(captureMs: number | undefined): void {
    if (captureMs === undefined) return;
    if (captureMs > this.cfg.slowCaptureMs) {
      this.targetIntervalMs = Math.min(
        this.cfg.maxIntervalMs,
        this.targetIntervalMs * 2,
      );
    } else if (
      captureMs < this.cfg.fastCaptureMs &&
      this.targetIntervalMs > this.cfg.baseIntervalMs
    ) {
      this.targetIntervalMs = Math.max(
        this.cfg.baseIntervalMs,
        Math.floor(this.targetIntervalMs / 2),
      );
    }
  }

  private capture(force: boolean): Promise<void> {
    if (this.inFlight || this.stopped || this.invalidated) {
      return Promise.resolve();
    }
    this.inFlight = true;
    const task = (async () => {
      try {
        const res = await this.worker.snapshotData(this.gitCommit, force);
        if (this.invalidated || res.data === null || res.tick === undefined) {
          // Skipped ("busy" or "unsafe") or invalidated mid-capture.
          return;
        }

        this.adjustInterval(res.captureMs);
        this.lastAttemptAt = this.now();

        const capturedTick = res.tick;
        const encoded = await this.encoder.encode(res.data);
        if (!encoded || this.invalidated) return;
        const saveTask = this.store.save({
          gameID: this.gameID,
          tick: capturedTick,
          gitCommit: this.gitCommit,
          savedAt: this.now(),
          compressed: encoded.compressed,
          bytes: encoded.bytes,
          playerAlive: this.isPlayerAlive(),
        });
        this.pendingSave = saveTask;
        try {
          const committed = await saveTask;
          if (committed && !this.invalidated) {
            this.lastSavedAt = this.now();
            this.lastSavedTick = capturedTick;
          }
        } finally {
          if (this.pendingSave === saveTask) {
            this.pendingSave = null;
          }
        }
      } catch (err) {
        console.warn("live snapshot capture failed:", err);
      } finally {
        this.pendingPersist = null;
        this.inFlight = false;
      }
    })();
    this.pendingPersist = task;
    return task;
  }
}
