import type { EditorCommand } from "@openfront/engine-api/EditorCommands";
import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  BuildableUnit,
  Cell,
  HumanDisconnects,
  HumanStatsSnapshot,
  PlayerActions,
  PlayerBorderTiles,
  PlayerBuildableUnitType,
  PlayerID,
  PlayerProfile,
} from "@openfront/engine-api/game/GameTypes";
import {
  ErrorUpdate,
  GameUpdateViewData,
} from "@openfront/engine-api/game/GameUpdates";
import { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { SnapshotHeader } from "@openfront/engine-api/game/SnapshotHeader";
import { ClientID, GameStartInfo, Turn } from "@openfront/engine-api/Schemas";
import {
  EditorCommandMessage,
  InitMessage,
  ReadSnapshotHeaderMessage,
  WorkerMessage,
} from "@openfront/engine-api/worker/WorkerMessages";
import {
  loadMapFiles,
  mapFilesTransfer,
} from "@openfront/shared/GameMapLoader";
import { generateID } from "@openfront/shared/SharedUtil";
import { terrainMapFileLoader } from "./TerrainMapFileLoader";

// Inlined as a same-origin Blob (Vite's `?worker&inline`), sidestepping the
// cross-origin `new Worker(url)` restriction that would otherwise apply when
// the worker bundle is served from the CDN. The dynamic import keeps the
// ~700 KB base64 payload in its own chunk, fetched when a game starts,
// instead of inside the main bundle.
export async function createGameWorker(): Promise<Worker> {
  const { default: GameWorker } =
    await import("@openfront/engine/worker/Worker.worker?worker&inline");
  return new GameWorker();
}

// A header is one decode of a few MB; far past that, the worker is stuck.
const READ_SNAPSHOT_HEADER_TIMEOUT_MS = 30_000;

/**
 * Reads a snapshot's header on a worker of its own: the page can't load the
 * engine, and a resume has to know the game's config and humans before it
 * can start one. The bytes are copied, not transferred, so the caller can
 * still start the game from them.
 */
/** readSnapshotHeader's worker read the bytes and found no snapshot it decodes. */
export class UnreadableSnapshotError extends Error {}

export async function readSnapshotHeader(
  snapshot: Uint8Array,
): Promise<SnapshotHeader> {
  const worker = await createGameWorker();
  try {
    return await new Promise<SnapshotHeader>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out reading the snapshot")),
        READ_SNAPSHOT_HEADER_TIMEOUT_MS,
      );
      worker.addEventListener("message", (e: MessageEvent<WorkerMessage>) => {
        if (e.data.type !== "read_snapshot_header_result") return;
        clearTimeout(timer);
        if (e.data.header === null) {
          reject(
            new UnreadableSnapshotError(e.data.error ?? "Not a game snapshot"),
          );
        } else {
          resolve(e.data.header);
        }
      });
      worker.addEventListener("error", (e: ErrorEvent) => {
        clearTimeout(timer);
        reject(new Error(e.message || "The snapshot reader failed"));
      });
      worker.postMessage({
        type: "read_snapshot_header",
        snapshot,
      } satisfies ReadSnapshotHeaderMessage);
    });
  } finally {
    worker.terminate();
  }
}

export class WorkerClient {
  private worker: Worker | null = null;
  private isInitialized = false;
  private messageHandlers: Map<string, (message: WorkerMessage) => void>;
  private pendingSnapshotDataCancels = new Set<() => void>();
  private gameUpdateCallback?: (
    update: GameUpdateViewData | ErrorUpdate,
  ) => void;

  constructor(
    private gameStartInfo: GameStartInfo,
    private clientID: ClientID | undefined,
    /** Resume from this game snapshot instead of starting a new game. */
    private snapshotToRestore?: Uint8Array,
    /**
     * The scenario editor: start an editor engine on these map files
     * instead of loading the game's map.
     */
    private editorMap?: MapFiles,
    /**
     * Whether restoring `snapshotToRestore` should run scenario nation
     * assignments. True for fresh scenario starts; false for live game
     * reconnect snapshots where players are already assigned.
     */
    private applyScenarioAssignments = true,
  ) {
    this.messageHandlers = new Map();
  }

  private handleWorkerMessage(event: MessageEvent<WorkerMessage>) {
    const message = event.data;

    switch (message.type) {
      case "game_update":
        if (this.gameUpdateCallback && message.gameUpdate) {
          this.gameUpdateCallback(message.gameUpdate);
        }
        break;
      case "game_update_batch":
        if (this.gameUpdateCallback && message.gameUpdates) {
          for (const gu of message.gameUpdates) {
            this.gameUpdateCallback(gu);
          }
        }
        break;
      case "game_error":
        if (this.gameUpdateCallback && message.error) {
          this.gameUpdateCallback(message.error);
        }
        break;

      case "initialized":
      default:
        if (message.id && this.messageHandlers.has(message.id)) {
          const handler = this.messageHandlers.get(message.id)!;
          handler(message);
          this.messageHandlers.delete(message.id);
        }
        break;
    }
  }

  async initialize(): Promise<void> {
    // The engine fetches nothing: it gets the map in the init message.
    const { gameMap, gameMapSize } = this.gameStartInfo.config;
    const created = createGameWorker();
    let map: MapFiles;
    try {
      map =
        this.editorMap ??
        (await loadMapFiles(terrainMapFileLoader, gameMap, gameMapSize));
    } catch (err) {
      // Nothing will use the worker; don't leave it running.
      created.then(
        (w) => w.terminate(),
        () => {},
      );
      throw err;
    }
    const worker = await created;
    this.worker = worker;
    worker.addEventListener("message", this.handleWorkerMessage.bind(this));

    return new Promise((resolve, reject) => {
      const messageId = generateID();

      this.messageHandlers.set(messageId, (message) => {
        if (message.type === "initialized") {
          this.isInitialized = true;
          resolve();
        } else if (message.type === "init_error") {
          // No game will own this client, so nothing would stop the worker.
          this.cleanup();
          reject(new Error(message.error));
        }
      });

      const init: InitMessage = {
        type: "init",
        id: messageId,
        gameStartInfo: this.gameStartInfo,
        clientID: this.clientID,
        map,
        snapshot: this.snapshotToRestore,
        applyScenarioAssignments: this.applyScenarioAssignments,
        editor: this.editorMap !== undefined,
      };
      worker.postMessage(init, mapFilesTransfer(map));

      setTimeout(() => {
        if (!this.isInitialized) {
          this.cleanup();
          reject(new Error("Worker initialization timeout"));
        }
      }, 60000);
    });
  }

  start(gameUpdate: (gu: GameUpdateViewData | ErrorUpdate) => void) {
    if (!this.isInitialized) {
      throw new Error("Failed to initialize pathfinder");
    }
    this.gameUpdateCallback = gameUpdate;
  }

  sendTurn(turn: Turn) {
    if (!this.isInitialized) {
      throw new Error("Worker not initialized");
    }

    this.worker!.postMessage({
      type: "turn",
      turn,
    });
  }

  /**
   * Applies one command in an editor engine. Its updates reach the
   * callback given to start() before this resolves, with the map files
   * if the command was `export_terrain`. Rejects if the engine refused it,
   * having changed nothing.
   */
  editorCommand(command: EditorCommand): Promise<MapFiles | undefined> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }
      const messageId = generateID();
      this.messageHandlers.set(messageId, (message) => {
        if (message.type !== "editor_command_result") return;
        if (message.error !== undefined) reject(new Error(message.error));
        else resolve(message.map);
      });
      this.worker!.postMessage({
        type: "editor_command",
        id: messageId,
        command,
      } satisfies EditorCommandMessage);
    });
  }

  /** Serializes the worker's game at its current tick (uncompressed). */
  snapshot(gitCommit?: string): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();

      this.messageHandlers.set(messageId, (message) => {
        if (message.type === "snapshot_result") {
          if (message.snapshot === null) {
            reject(new Error("Snapshot failed"));
          } else {
            resolve(message.snapshot);
          }
        }
      });

      this.worker!.postMessage({
        type: "snapshot",
        id: messageId,
        gitCommit,
      });
    });
  }

  /**
   * Captures unencoded snapshot data on the engine worker so encoding,
   * compression, and IndexedDB persistence can run asynchronously off-worker.
   */
  snapshotData(
    gitCommit?: string,
    force = false,
  ): Promise<{
    data: unknown | null;
    tick?: number;
    captureMs?: number;
    skipped?: "busy" | "unsafe";
  }> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized || !this.worker) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();
      const cancel = () => {
        this.pendingSnapshotDataCancels.delete(cancel);
        this.messageHandlers.delete(messageId);
        resolve({ data: null });
      };
      this.pendingSnapshotDataCancels.add(cancel);

      this.messageHandlers.set(messageId, (message) => {
        if (message.type === "snapshot_data_result") {
          this.pendingSnapshotDataCancels.delete(cancel);
          resolve({
            data: message.data,
            tick: message.tick,
            captureMs: message.captureMs,
            skipped: message.skipped,
          });
        }
      });

      this.worker.postMessage({
        type: "snapshot_data",
        id: messageId,
        gitCommit,
        force,
      });
    });
  }

  playerProfile(playerID: number): Promise<PlayerProfile> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();

      this.messageHandlers.set(messageId, (message) => {
        if (
          message.type === "player_profile_result" &&
          message.result !== undefined
        ) {
          resolve(message.result);
        }
      });

      this.worker!.postMessage({
        type: "player_profile",
        id: messageId,
        playerID: playerID,
      });
    });
  }

  /** Every human's stats as they stand now (see HumanStats.ts). */
  humanStats(): Promise<HumanStatsSnapshot> {
    return this.askHumans("human_stats", (message) =>
      message.type === "human_stats_result" ? message.result : undefined,
    );
  }

  /**
   * The tick and who is disconnected right now, without the stats (see
   * HumanStats.ts): no copy of every player's stats where they aren't needed.
   */
  humanDisconnects(): Promise<HumanDisconnects> {
    return this.askHumans("human_disconnects", (message) =>
      message.type === "human_disconnects_result" ? message.result : undefined,
    );
  }

  private askHumans<T>(
    type: "human_stats" | "human_disconnects",
    read: (message: WorkerMessage) => T | undefined,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();
      // The worker has no error reply for these requests: a failure there
      // surfaces here as the timeout.
      const cleanup = (timer: ReturnType<typeof setTimeout>) => {
        clearTimeout(timer);
        this.messageHandlers.delete(messageId);
      };
      const timeout = setTimeout(() => {
        cleanup(timeout);
        console.warn(`${type} request timed out (request ${messageId})`);
        reject(new Error(`${type} request timed out`));
      }, 5000);

      this.messageHandlers.set(messageId, (message) => {
        const result = read(message);
        if (result !== undefined) {
          cleanup(timeout);
          resolve(result);
        }
      });

      this.worker!.postMessage({ type, id: messageId });
    });
  }

  playerBorderTiles(playerID: PlayerID): Promise<PlayerBorderTiles> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();

      this.messageHandlers.set(messageId, (message) => {
        if (
          message.type === "player_border_tiles_result" &&
          message.result !== undefined
        ) {
          resolve(message.result);
        }
      });

      this.worker!.postMessage({
        type: "player_border_tiles",
        id: messageId,
        playerID: playerID,
      });
    });
  }

  playerInteraction(
    playerID: PlayerID,
    x?: number,
    y?: number,
    units?: readonly PlayerBuildableUnitType[] | null,
  ): Promise<PlayerActions> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }
      const messageId = generateID();
      const cleanup = (timer: ReturnType<typeof setTimeout>) => {
        clearTimeout(timer);
        this.messageHandlers.delete(messageId);
      };
      const timeout = setTimeout(() => {
        cleanup(timeout);
        console.warn(`player_actions request timed out (request ${messageId})`);
        reject(new Error("player_actions request timed out"));
      }, 5000);

      this.messageHandlers.set(messageId, (message) => {
        if (message.type === "player_actions_result") {
          cleanup(timeout);
          resolve(message.result);
        } else if (message.type === "player_actions_error") {
          cleanup(timeout);
          reject(new Error(message.error));
        }
      });

      this.worker!.postMessage({
        type: "player_actions",
        id: messageId,
        playerID,
        x,
        y,
        units,
      });
    });
  }

  playerBuildables(
    playerID: PlayerID,
    x?: number,
    y?: number,
    units?: readonly PlayerBuildableUnitType[],
    includeBuildPreview = false,
  ): Promise<BuildableUnit[]> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();
      const cleanup = () => {
        clearTimeout(timeout);
        this.messageHandlers.delete(messageId);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("player_buildables request timed out"));
      }, 5000);

      this.messageHandlers.set(messageId, (message) => {
        if (
          message.type === "player_buildables_result" &&
          message.result !== undefined
        ) {
          cleanup();
          resolve(message.result);
        }
      });

      this.worker!.postMessage({
        type: "player_buildables",
        id: messageId,
        playerID,
        x,
        y,
        units,
        includeBuildPreview,
      });
    });
  }

  attackClusteredPositions(
    playerID: number,
    attackID?: string,
  ): Promise<{ id: string; positions: Cell[] }[]> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();

      const timeout = setTimeout(() => {
        this.messageHandlers.delete(messageId);
        reject(new Error("attack_clustered_positions request timed out"));
      }, 5000);

      this.messageHandlers.set(messageId, (message) => {
        clearTimeout(timeout);
        if (message.type !== "attack_clustered_positions_result") {
          reject(
            new Error(
              `Unexpected message type for attackClusteredPositions: ${message.type}`,
            ),
          );
          return;
        }
        resolve(
          message.attacks.map((a) => ({
            id: a.id,
            positions: a.positions.map((c) => new Cell(c.x, c.y)),
          })),
        );
      });

      this.worker!.postMessage({
        type: "attack_clustered_positions",
        id: messageId,
        playerID,
        attackID,
      });
    });
  }

  transportShipSpawn(
    playerID: PlayerID,
    targetTile: TileRef,
  ): Promise<TileRef | false> {
    return new Promise((resolve, reject) => {
      if (!this.isInitialized) {
        reject(new Error("Worker not initialized"));
        return;
      }

      const messageId = generateID();

      this.messageHandlers.set(messageId, (message) => {
        if (
          message.type === "transport_ship_spawn_result" &&
          message.result !== undefined
        ) {
          resolve(message.result);
        }
      });

      this.worker!.postMessage({
        type: "transport_ship_spawn",
        id: messageId,
        playerID: playerID,
        targetTile: targetTile,
      });
    });
  }

  cleanup() {
    this.worker?.terminate();
    this.worker = null;
    this.isInitialized = false;
    for (const cancel of this.pendingSnapshotDataCancels) {
      cancel();
    }
    this.pendingSnapshotDataCancels.clear();
    this.messageHandlers.clear();
    this.gameUpdateCallback = undefined;
  }
}
