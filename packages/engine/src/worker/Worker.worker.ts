import {
  ErrorUpdate,
  GameUpdateViewData,
} from "@openfront/engine-api/game/GameUpdates";
import { MapFiles } from "@openfront/engine-api/game/MapFiles";
import {
  AttackClusteredPositionsResultMessage,
  EditorCommandResultMessage,
  EncodeSnapshotResultMessage,
  ExtractSnapshotErrorMessage,
  ExtractSnapshotResultMessage,
  HumanDisconnectsResultMessage,
  HumanStatsResultMessage,
  InitErrorMessage,
  InitializedMessage,
  MainThreadMessage,
  PlayerActionsErrorMessage,
  PlayerActionsResultMessage,
  PlayerBorderTilesResultMessage,
  PlayerBuildablesResultMessage,
  PlayerProfileResultMessage,
  ReadSnapshotHeaderResultMessage,
  RunTurnsResultMessage,
  SnapshotDataResultMessage,
  SnapshotResultMessage,
  TransportShipSpawnResultMessage,
  WorkerMessage,
} from "@openfront/engine-api/worker/WorkerMessages";
import {
  createGameRunner,
  createGameRunnerFromSnapshot,
  GameRunner,
} from "../GameRunner";
import {
  collectSnapshotTransferables,
  readSnapshotHeader,
} from "../snapshot/GameSnapshot";
import { encodeSnapshotValue } from "../snapshot/SnapshotCodec";
import { extractSnapshot } from "../snapshot/SnapshotExtractor";

async function gzipBytes(
  raw: Uint8Array,
): Promise<{ bytes: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream === "undefined") {
    return { bytes: raw, compressed: false };
  }
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const writeDone = writer
    .write(raw as Uint8Array<ArrayBuffer>)
    .then(() => writer.close());
  const readAll = async (): Promise<Uint8Array> => {
    const chunks: Uint8Array[] = [];
    let totalLength = 0;
    const reader = stream.readable.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalLength += value.byteLength;
    }
    const out = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  };
  const [out] = await Promise.all([readAll(), writeDone]);
  return { bytes: out, compressed: true };
}

const ctx: Worker = self as any;
// Where answers go: the page that started this worker, or the port it
// handed over (connect).
let out: Pick<MessagePort, "postMessage"> = ctx;
let gameRunner: Promise<GameRunner> | null = null;
// Set by init: only the scenario editor's engine takes editor commands.
let editor = false;
// Yield threshold; not a backlog cap. Used to avoid monopolizing the worker task
// and flooding the main thread with messages during catch-up.
const MAX_TICKS_BEFORE_YIELD = 4;

let drainScheduled = false;
let draining = false;
let drainRequested = false;

// Yields through a message instead of setTimeout(0): browsers hold nested
// timeouts back for 4 ms, which adds up to seconds during catch-up. Messages
// from the page still get their turn in between.
const drainChannel = new MessageChannel();
drainChannel.port1.onmessage = () => {
  void drain().catch((e) => {
    console.error("Worker drain failed:", e);
  });
};

function scheduleDrain(): void {
  drainRequested = true;
  if (drainScheduled || draining) {
    return;
  }
  drainScheduled = true;
  drainChannel.port2.postMessage(null);
}

async function drain(): Promise<void> {
  drainScheduled = false;
  if (draining) {
    return;
  }
  if (!gameRunner) {
    return;
  }

  draining = true;
  drainRequested = false;
  let shouldContinue: boolean;
  try {
    const gr = await gameRunner;
    if (!gr) {
      return;
    }

    const batch: GameUpdateViewData[] = [];
    const onTickUpdate = (gu: GameUpdateViewData | ErrorUpdate) => {
      if (!("updates" in gu)) {
        if ("errMsg" in gu) {
          sendMessage({ type: "game_error", error: gu } as WorkerMessage);
        }
        return;
      }
      batch.push(gu);
    };

    // Temporarily route tick callbacks into this drain's batch.
    tickUpdateSink = onTickUpdate;

    let ticksRun = 0;
    while (ticksRun < MAX_TICKS_BEFORE_YIELD && gr.pendingTurns() > 0) {
      const ok = gr.executeNextTick(gr.pendingTurns());
      if (!ok) {
        break;
      }
      ticksRun++;
    }

    tickUpdateSink = null;

    sendGameUpdateBatch(batch);

    shouldContinue = gr.pendingTurns() > 0;
  } finally {
    tickUpdateSink = null;
    draining = false;
  }

  if (shouldContinue || drainRequested) {
    scheduleDrain();
  }
}

let tickUpdateSink: ((gu: GameUpdateViewData | ErrorUpdate) => void) | null =
  null;

function gameUpdate(gu: GameUpdateViewData | ErrorUpdate) {
  tickUpdateSink?.(gu);
}

function sendGameUpdateBatch(gameUpdates: GameUpdateViewData[]): void {
  if (gameUpdates.length === 0) {
    return;
  }

  out.postMessage(
    {
      type: "game_update_batch",
      gameUpdates,
    } as WorkerMessage,
    transfersOf(gameUpdates),
  );
}

/** The updates' packed buffers, moved to the receiver instead of copied. */
function transfersOf(gameUpdates: GameUpdateViewData[]): Transferable[] {
  const transfers: Transferable[] = [];
  for (const gu of gameUpdates) {
    transfers.push(gu.packedTileUpdates.buffer);
    if (gu.packedMotionPlans) {
      transfers.push(gu.packedMotionPlans.buffer);
    }
    if (gu.packedPlayerUpdates) {
      transfers.push(gu.packedPlayerUpdates.buffer);
    }
    if (gu.packedAttackUpdates) {
      transfers.push(gu.packedAttackUpdates.buffer);
    }
    if (gu.packedNukeImpacts) {
      transfers.push(gu.packedNukeImpacts.buffer);
    }
    if (gu.packedUnitUpdates) {
      transfers.push(gu.packedUnitUpdates.buffer);
    }
    if (gu.packedMissileTimers) {
      transfers.push(gu.packedMissileTimers.buffer);
    }
  }
  return transfers;
}

function sendMessage(message: WorkerMessage) {
  out.postMessage(message);
}

async function onMessage(e: MessageEvent<MainThreadMessage>) {
  const message = e.data;

  switch (message.type) {
    case "connect":
      out = message.port;
      message.port.onmessage = onMessage;
      break;
    case "init":
      editor = message.editor === true;
      try {
        gameRunner = (
          editor && message.snapshot !== undefined
            ? // The editing engine is built by replaying the document
              // (docs/ScenarioEditor.md), never restored from a snapshot.
              Promise.reject<GameRunner>(
                new Error("an editor engine can't start from a snapshot"),
              )
            : message.snapshot !== undefined
              ? createGameRunnerFromSnapshot(
                  message.gameStartInfo,
                  message.snapshot,
                  message.clientID,
                  message.map,
                  gameUpdate,
                  message.applyScenarioAssignments ?? true,
                ).then((gr) => {
                  // The page's view starts empty, so the first tick carries
                  // the state the snapshot restored.
                  gr.game.queueViewResync();
                  return gr;
                })
              : createGameRunner(
                  message.gameStartInfo,
                  message.clientID,
                  message.map,
                  gameUpdate,
                  editor,
                )
        ).then(
          (gr) => {
            sendMessage({
              type: "initialized",
              id: message.id,
            } as InitializedMessage);
            return gr;
          },
          (error: unknown) => {
            sendMessage({
              type: "init_error",
              id: message.id,
              error: error instanceof Error ? error.message : String(error),
            } as InitErrorMessage);
            throw error;
          },
        );
        // The failure is reported above; later messages still see it when
        // they await gameRunner.
        gameRunner.catch(() => {});
      } catch (error) {
        console.error("Failed to initialize game runner:", error);
        throw error;
      }
      break;

    case "turn":
      // The editing engine never ticks.
      if (editor) {
        console.warn("an editor engine doesn't take turns");
        break;
      }
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const gr = await gameRunner;
        gr.addTurn(message.turn);
        scheduleDrain();
      } catch (error) {
        console.error("Failed to process turn:", error);
        throw error;
      }
      break;

    case "run_turns": {
      if (editor) {
        sendMessage({
          type: "run_turns_result",
          id: message.id,
          gameUpdates: [],
          error: { errMsg: "an editor engine doesn't take turns" },
        } as RunTurnsResultMessage);
        break;
      }
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }
      const gr = await gameRunner;
      const gameUpdates: GameUpdateViewData[] = [];
      let error: ErrorUpdate | undefined;
      tickUpdateSink = (gu) => {
        if ("updates" in gu) gameUpdates.push(gu);
        else if ("errMsg" in gu) error = gu;
      };
      try {
        for (const turn of message.turns) gr.addTurn(turn);
        while (gr.pendingTurns() > 0 && gr.executeNextTick()) {
          // Each tick's update arrives through tickUpdateSink.
        }
      } finally {
        tickUpdateSink = null;
      }
      out.postMessage(
        {
          type: "run_turns_result",
          id: message.id,
          gameUpdates,
          error,
        } as RunTurnsResultMessage,
        transfersOf(gameUpdates),
      );
      break;
    }
    case "player_actions":
      if (!gameRunner) {
        sendMessage({
          type: "player_actions_error",
          id: message.id,
          error: "Game runner not initialized",
        } as PlayerActionsErrorMessage);
        break;
      }

      try {
        const actions = (await gameRunner).playerActions(
          message.playerID,
          message.x,
          message.y,
          message.units,
        );
        sendMessage({
          type: "player_actions_result",
          id: message.id,
          result: actions,
        } as PlayerActionsResultMessage);
      } catch (error) {
        console.error("Failed to get actions:", error);
        sendMessage({
          type: "player_actions_error",
          id: message.id,
          error: error instanceof Error ? error.message : String(error),
        } as PlayerActionsErrorMessage);
      }
      break;
    case "player_buildables":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const buildables = (await gameRunner).playerBuildables(
          message.playerID,
          message.x,
          message.y,
          message.units,
          message.includeBuildPreview,
        );
        sendMessage({
          type: "player_buildables_result",
          id: message.id,
          result: buildables,
        } as PlayerBuildablesResultMessage);
      } catch (error) {
        console.error("Failed to get buildables:", error);
        throw error;
      }
      break;
    case "player_profile":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const profile = (await gameRunner).playerProfile(message.playerID);
        sendMessage({
          type: "player_profile_result",
          id: message.id,
          result: profile,
        } as PlayerProfileResultMessage);
      } catch (error) {
        console.error("Failed to get profile:", error);
        throw error;
      }
      break;
    case "human_stats":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        // Messages are handled between drain batches: a tick boundary.
        const result = (await gameRunner).humanStats();
        sendMessage({
          type: "human_stats_result",
          id: message.id,
          result,
        } as HumanStatsResultMessage);
      } catch (error) {
        console.error("Failed to get human stats:", error);
        throw error;
      }
      break;
    case "human_disconnects":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        // As human_stats: between drain batches, a tick boundary.
        const result = (await gameRunner).humanDisconnects();
        sendMessage({
          type: "human_disconnects_result",
          id: message.id,
          result,
        } as HumanDisconnectsResultMessage);
      } catch (error) {
        console.error("Failed to get human disconnects:", error);
        throw error;
      }
      break;
    case "player_border_tiles":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const borderTiles = (await gameRunner).playerBorderTiles(
          message.playerID,
        );
        sendMessage({
          type: "player_border_tiles_result",
          id: message.id,
          result: borderTiles,
        } as PlayerBorderTilesResultMessage);
      } catch (error) {
        console.error("Failed to get border tiles:", error);
        throw error;
      }
      break;
    case "attack_clustered_positions":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const attacks = (await gameRunner).attackClusteredPositions(
          message.playerID,
          message.attackID,
        );
        sendMessage({
          type: "attack_clustered_positions_result",
          id: message.id,
          attacks,
        } as AttackClusteredPositionsResultMessage);
      } catch (error) {
        console.error("Failed to get attack front line centers:", error);
        sendMessage({
          type: "attack_clustered_positions_result",
          id: message.id,
          attacks: [],
        } as AttackClusteredPositionsResultMessage);
      }
      break;
    case "transport_ship_spawn":
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }

      try {
        const spawnTile = (await gameRunner).bestTransportShipSpawn(
          message.playerID,
          message.targetTile,
        );
        sendMessage({
          type: "transport_ship_spawn_result",
          id: message.id,
          result: spawnTile,
        } as TransportShipSpawnResultMessage);
      } catch (error) {
        console.error("Failed to spawn transport ship:", error);
      }
      break;
    case "snapshot": {
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }
      let snapshot: Uint8Array | null = null;
      try {
        // Messages are handled between drain batches, so this is always a
        // tick boundary.
        snapshot = (await gameRunner).snapshot(message.gitCommit);
      } catch (error) {
        console.error("Failed to snapshot game:", error);
      }
      out.postMessage(
        {
          type: "snapshot_result",
          id: message.id,
          snapshot,
        } as SnapshotResultMessage,
        snapshot ? [snapshot.buffer] : [],
      );
      break;
    }
    case "snapshot_data": {
      if (!gameRunner) {
        throw new Error("Game runner not initialized");
      }
      const gr = await gameRunner;
      if (!message.force && gr.pendingTurns() > 0) {
        sendMessage({
          type: "snapshot_data_result",
          id: message.id,
          data: null,
          skipped: "busy",
        } as SnapshotDataResultMessage);
        break;
      }
      if (!gr.isSafeToSnapshot()) {
        sendMessage({
          type: "snapshot_data_result",
          id: message.id,
          data: null,
          skipped: "unsafe",
        } as SnapshotDataResultMessage);
        break;
      }
      let data: unknown = null;
      let tick: number | undefined;
      let captureMs: number | undefined;
      let transfers: Transferable[] = [];
      try {
        const start = performance.now();
        const raw = gr.snapshotData(message.gitCommit);
        captureMs = performance.now() - start;
        tick = raw.tick;
        data = raw;
        transfers = collectSnapshotTransferables(raw);
      } catch (error) {
        console.error("Failed to capture snapshot data:", error);
      }
      out.postMessage(
        {
          type: "snapshot_data_result",
          id: message.id,
          data,
          tick,
          captureMs,
        } as SnapshotDataResultMessage,
        transfers,
      );
      break;
    }
    case "encode_snapshot": {
      // Needs no game: runs on a dedicated background worker instance so
      // encoding and gzip never block the live simulation worker or UI thread.
      try {
        const encoded = encodeSnapshotValue(message.data);
        const { bytes, compressed } = await gzipBytes(encoded);
        out.postMessage(
          {
            type: "encode_snapshot_result",
            id: message.id,
            bytes,
            compressed,
          } as EncodeSnapshotResultMessage,
          [bytes.buffer],
        );
      } catch (err) {
        sendMessage({
          type: "encode_snapshot_result",
          id: message.id,
          bytes: null,
          compressed: false,
          error: err instanceof Error ? err.message : String(err),
        } as EncodeSnapshotResultMessage);
      }
      break;
    }
    case "read_snapshot_header": {
      // Needs no game: the page asks before it knows what to start.
      let result: ReadSnapshotHeaderResultMessage;
      try {
        result = {
          type: "read_snapshot_header_result",
          id: message.id,
          header: readSnapshotHeader(message.snapshot),
        };
      } catch (error) {
        result = {
          type: "read_snapshot_header_result",
          id: message.id,
          header: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      sendMessage(result);
      break;
    }
    case "extract_snapshot": {
      try {
        const result = await extractSnapshot({
          gameStartInfo: message.gameStartInfo,
          turns: message.turns,
          mapFiles: message.map,
          targetTick: message.targetTick,
          chosenPlayerID: message.chosenPlayerID,
          localClientID: message.localClientID,
          difficulty: message.difficulty,
          newGameID: message.newGameID,
        });
        out.postMessage(
          {
            type: "extract_snapshot_result",
            id: message.id,
            snapshot: result.snapshot,
            gameStartInfo: result.gameStartInfo,
            tick: result.tick,
          } as ExtractSnapshotResultMessage,
          [result.snapshot.buffer],
        );
      } catch (error) {
        console.error("Failed to extract snapshot:", error);
        out.postMessage({
          type: "extract_snapshot_error",
          id: message.id,
          error: error instanceof Error ? error.message : String(error),
        } as ExtractSnapshotErrorMessage);
      }
      break;
    }
    case "editor_command": {
      let error: string | undefined;
      let map: MapFiles | undefined;
      if (!editor || !gameRunner) {
        error = "this engine is not in editor mode";
      } else {
        try {
          const gr = await gameRunner;
          const gameUpdates: GameUpdateViewData[] = [];
          tickUpdateSink = (gu) => {
            if ("updates" in gu) gameUpdates.push(gu);
          };
          try {
            map = gr.applyEditorCommand(message.command);
          } finally {
            tickUpdateSink = null;
          }
          sendGameUpdateBatch(gameUpdates);
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      out.postMessage(
        {
          type: "editor_command_result",
          id: message.id,
          ...(error !== undefined ? { error } : {}),
          ...(map !== undefined ? { map } : {}),
        } as EditorCommandResultMessage,
        map !== undefined
          ? [map.mapBin!.buffer, map.map4xBin!.buffer, map.map16xBin!.buffer]
          : [],
      );
      break;
    }
    default:
      console.warn("Unknown message :", message);
  }
}

ctx.addEventListener("message", onMessage);

// Error handling
ctx.addEventListener("error", (error) => {
  console.error("Worker error:", error);
});

ctx.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection in worker:", event);
});
