/**
 * Tests the live-snapshot worker messages (`encode_snapshot` and
 * `snapshot_data`) directly against Worker.worker.ts.
 */

import type {
  EncodeSnapshotResultMessage,
  InitializedMessage,
  SnapshotDataResultMessage,
} from "@openfront/engine-api/worker/WorkerMessages";
import { readSnapshotHeader } from "@openfront/engine/snapshot/GameSnapshot";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { gunzipSync } from "zlib";
import { scriptedGameStart, TestDataMapLoader } from "../../util/ScriptedGame";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_FIXTURE = new Uint8Array(
  gunzipSync(
    fs.readFileSync(
      path.join(__dirname, "../../testdata/snapshots/format-1.snapshot.gz"),
    ),
  ),
);

const self = Object.assign(new EventTarget(), { postMessage: vi.fn() });

beforeAll(async () => {
  vi.stubGlobal("self", self);
  await import("@openfront/engine/worker/Worker.worker");
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  self.postMessage.mockClear();
});

test("encode_snapshot encodes, gzips, and transfers the result buffer", async () => {
  const payload = {
    tick: 420,
    gitCommit: "test-commit",
    values: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
  };

  self.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "encode_snapshot", id: "enc1", data: payload },
    }),
  );

  await vi.waitFor(() => expect(self.postMessage).toHaveBeenCalledTimes(1));
  const [msg, transfers] = self.postMessage.mock.calls[0] as [
    EncodeSnapshotResultMessage,
    Transferable[],
  ];

  expect(msg.type).toBe("encode_snapshot_result");
  expect(msg.id).toBe("enc1");
  expect(msg.error).toBeUndefined();
  expect(msg.bytes).toBeInstanceOf(Uint8Array);
  expect(msg.bytes!.byteLength).toBeGreaterThan(0);
  expect(transfers).toEqual([msg.bytes!.buffer]);

  if (msg.compressed) {
    const raw = gunzipSync(msg.bytes!);
    expect(raw.byteLength).toBeGreaterThan(0);
  }
});

test("encode_snapshot returns an error result for unencodable values", async () => {
  const unencodable = () => {};
  self.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "encode_snapshot", id: "enc_err", data: unencodable },
    }),
  );

  await vi.waitFor(() => expect(self.postMessage).toHaveBeenCalledTimes(1));
  const [msg] = self.postMessage.mock.calls[0] as [EncodeSnapshotResultMessage];
  expect(msg.type).toBe("encode_snapshot_result");
  expect(msg.id).toBe("enc_err");
  expect(msg.bytes).toBeNull();
  expect(msg.compressed).toBe(false);
  expect(msg.error).toBeDefined();
});

test("snapshot_data captures transferable data after init and respects busy/force", async () => {
  const header = readSnapshotHeader(SNAPSHOT_FIXTURE);
  const mapFiles = await loadMapFiles(
    new TestDataMapLoader("world"),
    header.gameConfig.gameMap,
    header.gameConfig.gameMapSize,
  );

  self.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "init",
        id: "init1",
        gameStartInfo: scriptedGameStart(),
        clientID: header.humans[0].clientID,
        map: mapFiles,
        snapshot: SNAPSHOT_FIXTURE,
        applyScenarioAssignments: false,
      },
    }),
  );

  await vi.waitFor(() => {
    const initCall = self.postMessage.mock.calls.find(
      (call) => (call[0] as InitializedMessage).type === "initialized",
    );
    expect(initCall).toBeDefined();
  });
  self.postMessage.mockClear();

  // 1. Clean capture at idle returns data, tick, captureMs, and transferable buffers.
  self.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "snapshot_data",
        id: "snap1",
        gitCommit: "test-commit",
      },
    }),
  );
  await vi.waitFor(() => expect(self.postMessage).toHaveBeenCalledTimes(1));
  const [okMsg, okTransfers] = self.postMessage.mock.calls[0] as [
    SnapshotDataResultMessage,
    Transferable[],
  ];
  expect(okMsg.type).toBe("snapshot_data_result");
  expect(okMsg.id).toBe("snap1");
  expect(okMsg.skipped).toBeUndefined();
  expect(okMsg.tick).toBe(header.tick);
  expect(okMsg.data).not.toBeNull();
  expect(okTransfers.length).toBeGreaterThan(0);

  // 2. Queue a turn without starting the loop so pendingTurns() > 0, and
  // dispatch both non-forced and forced requests before awaiting either so
  // both execute under the exact same queued-turn busy condition.
  self.postMessage.mockClear();
  self.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "turn",
        turn: { turnNumber: header.tick + 1, intents: [] },
      },
    }),
  );
  self.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "snapshot_data",
        id: "snap_busy",
        gitCommit: "test-commit",
        force: false,
      },
    }),
  );
  self.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "snapshot_data",
        id: "snap_force",
        gitCommit: "test-commit",
        force: true,
      },
    }),
  );

  let busyMsg: SnapshotDataResultMessage | undefined;
  let forceMsg: SnapshotDataResultMessage | undefined;
  await vi.waitFor(() => {
    const busyCall = self.postMessage.mock.calls.find(
      (call) => (call[0] as SnapshotDataResultMessage).id === "snap_busy",
    );
    const forceCall = self.postMessage.mock.calls.find(
      (call) => (call[0] as SnapshotDataResultMessage).id === "snap_force",
    );
    expect(busyCall).toBeDefined();
    expect(forceCall).toBeDefined();
    busyMsg = busyCall![0] as SnapshotDataResultMessage;
    forceMsg = forceCall![0] as SnapshotDataResultMessage;
  });
  expect(busyMsg!.data).toBeNull();
  expect(busyMsg!.skipped).toBe("busy");
  expect(forceMsg!.skipped).toBeUndefined();
  expect(forceMsg!.data).not.toBeNull();
});
