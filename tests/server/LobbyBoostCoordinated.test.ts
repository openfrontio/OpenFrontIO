import EventEmitter from "events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CoordinatorSocket,
  LobbyCoordinatorClient,
} from "../../src/server/LobbyCoordinatorClient";
import { MasterLobbyService } from "../../src/server/MasterLobbyService";
import { startPolling } from "../../src/server/PollingLoop";
import { ServerEnv } from "../../src/server/ServerEnv";
import { WorkerLobbyService } from "../../src/server/WorkerLobbyService";
import { mockLogger } from "../util/GameServerHarness";

vi.mock("../../src/server/Logger", () => ({
  logger: { child: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) },
}));
vi.mock("../../src/server/PollingLoop", () => ({ startPolling: vi.fn() }));

// With shared lobbies on, a site's queue order comes from the lobby
// coordinator, and a lobby boosted on one server has to read as boosted on
// every other: its queuedAt keeps it ahead and stops a boost behind it from
// being sold as a move up, and browsers show the Boosted chip. These run a
// coordinator roster through the real client, master and worker.

class FakeSocket extends EventEmitter implements CoordinatorSocket {
  send() {}
  close() {}
  terminate() {}
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(startPolling).mockClear();
});

function lobby(gameID: string, extra = {}) {
  return { gameID, numClients: 0, publicGameType: "ffa", ...extra };
}

// Delivers `ffa` as a coordinator roster and returns the worker that
// received the master's broadcast of it.
async function workerAfterRoster(ffa: unknown[]): Promise<WorkerLobbyService> {
  vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(1);
  const master = new MasterLobbyService(
    { gameConfig: vi.fn() } as any,
    mockLogger() as any,
  );
  const socket = new FakeSocket();
  const client = new LobbyCoordinatorClient({
    url: "wss://coordinator.test",
    apiKey: "key",
    hello: { letter: "a", host: "a.test", version: "v", numWorkers: 1 },
    handlers: master.coordinatorHandlers(),
    log: mockLogger() as any,
    connect: () => socket,
  });
  master.attachCoordinator(client);
  client.start();

  const masterSide = new EventEmitter() as EventEmitter & { send: any };
  masterSide.send = vi.fn();
  master.registerWorker(0, masterSide as any);
  masterSide.emit("message", { type: "workerReady", workerId: 0 });

  socket.emit("open");
  socket.emit(
    "message",
    JSON.stringify({
      type: "roster",
      serverTime: Date.now(),
      games: { ffa, team: [], special: [], hosted: [] },
    }),
  );
  const broadcast = vi
    .mocked(startPolling)
    .mock.calls.find(([, ms]) => ms === 500)![0];
  await broadcast();
  client.stop();

  const worker = new WorkerLobbyService(
    new EventEmitter() as any,
    { handleUpgrade: vi.fn() } as any,
    {
      publicLobbies: () => [],
      listedLobbies: () => [],
      game: () => null,
      activeGames: () => 0,
    } as any,
    mockLogger(),
  );
  (worker as any).sendToMaster = vi.fn();
  const msg = masterSide.send.mock.calls
    .map((c: any[]) => c[0])
    .find((m: any) => m.type === "lobbiesBroadcast");
  (worker as any).handleMasterMessage(msg);
  return worker;
}

describe("boosting with shared lobbies", () => {
  it("treats a lobby boosted on another server as paid", async () => {
    const worker = await workerAfterRoster([
      lobby("bFRONT0001", { startsAt: Date.now() + 60_000 }),
      lobby("bBOOSTED01", { queuedAt: 100, boosted: true }),
      lobby("aOWN000001", { createdAt: 1 }),
      lobby("bPLAIN0001", { createdAt: 2 }),
    ]);

    // Right behind a lobby boosted elsewhere: a boost would not move it.
    expect(worker.boostWouldMove("aOWN000001", "ffa")).toBe(false);
    // Behind an unpaid lobby from another server: it would.
    expect(worker.boostWouldMove("bPLAIN0001", "ffa")).toBe(true);

    const lobbies = (worker as any).sanitizeGames(
      (worker as any).lastPublicGames.games,
    ).ffa;
    expect(lobbies.map((l: any) => l.boosted)).toEqual([
      undefined,
      true,
      undefined,
      undefined,
    ]);
    expect(lobbies[1].queuedAt).toBeUndefined();
  });
});
