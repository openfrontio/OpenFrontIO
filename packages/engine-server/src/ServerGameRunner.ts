import {
  createGameRunner,
  type GameRunner,
} from "@openfront/engine/GameRunner";
import type { Game } from "@openfront/engine/game/Game";
import type { ErrorUpdate } from "@openfront/engine-api/game/GameUpdates";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import type { GameStartInfo, Turn } from "@openfront/engine-api/Schemas";

export type ServerGameStatus = "active" | "suspended" | "disposed";

export interface CreateServerGameOptions {
  gameStartInfo: GameStartInfo;
  map: MapFiles;
}

export interface ServerTickResult {
  executed: boolean;
  tick: number;
  pendingTurns: number;
  error?: {
    message: string;
    stack?: string;
  };
}

interface CallbackState {
  error: ErrorUpdate | null;
}

/**
 * Owns one deterministic engine instance inside the server process.
 *
 * Important: GameRunner currently produces global GameUpdateViewData. This
 * adapter deliberately discards those updates. They must never be broadcast
 * to clients; recipient-specific views will be added by the server ViewBuilder.
 */
export class ServerGameRunner {
  private statusValue: ServerGameStatus = "active";

  private constructor(
    private readonly runner: GameRunner,
    private readonly callbackState: CallbackState,
  ) {}

  static async create(
    options: CreateServerGameOptions,
  ): Promise<ServerGameRunner> {
    const callbackState: CallbackState = { error: null };

    // No browser client owns this simulation. The callback captures engine
    // errors but intentionally drops global update payloads.
    const runner = await createGameRunner(
      options.gameStartInfo,
      undefined,
      options.map,
      (update) => {
        if ("errMsg" in update) {
          callbackState.error = update;
        }
      },
    );

    return new ServerGameRunner(runner, callbackState);
  }

  get status(): ServerGameStatus {
    return this.statusValue;
  }

  get tick(): number {
    return this.runner.game.ticks();
  }

  get pendingTurns(): number {
    return this.runner.pendingTurns();
  }

  /**
   * Queues a turn after the hosting server has authenticated its sender and
   * validated every intent. This method does not perform authorization.
   */
  queueTurn(turn: Turn): void {
    this.assertActive();
    this.runner.addTurn(turn);
  }

  /**
   * Executes one queued tick. An engine error suspends this session; it never
   * falls back to client-side simulation.
   */
  executeNextTick(pendingTurns?: number): ServerTickResult {
    this.assertActive();
    this.callbackState.error = null;

    const executed = this.runner.executeNextTick(pendingTurns);
    const engineError = this.callbackState.error;

    if (engineError !== null) {
      this.statusValue = "suspended";
    }

    return {
      executed: executed && engineError === null,
      tick: this.runner.game.ticks(),
      pendingTurns: this.runner.pendingTurns(),
      ...(engineError
        ? {
            error: {
              message: engineError.errMsg,
              ...(engineError.stack ? { stack: engineError.stack } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * Returns a server-internal reference for trusted view-building code only.
   * Never serialize this object or pass it to a connected client.
   */
  getGameForServer(): Game {
    this.assertNotDisposed();
    return this.runner.game;
  }

  /**
   * Serializes the authoritative engine state at a tick boundary.
   * Recovery orchestration is intentionally handled in a later P0 step.
   */
  snapshot(gitCommit?: string): Uint8Array {
    this.assertActive();
    return this.runner.snapshot(gitCommit);
  }

  dispose(): void {
    if (this.statusValue === "disposed") return;
    this.statusValue = "disposed";
  }

  private assertActive(): void {
    if (this.statusValue !== "active") {
      throw new Error(
        `authoritative game is ${this.statusValue}; operation rejected`,
      );
    }
  }

  private assertNotDisposed(): void {
    if (this.statusValue === "disposed") {
      throw new Error("authoritative game is disposed");
    }
  }
}
