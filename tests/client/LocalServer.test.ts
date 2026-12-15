import type { GameStartInfo } from "@openfront/engine-api/Schemas";
import { EventBus } from "@openfront/shared/EventBus";
import type { ClientMessage } from "@openfront/shared/WireSchemas";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer test-jwt"),
  getPersistentID: vi.fn(() => "123e4567-e89b-12d3-a456-426614174000"),
}));

vi.mock("../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

vi.mock("src/client/ClientEnv", () => ({
  ClientEnv: {
    turnIntervalMs: vi.fn(() => 100),
    gitCommit: vi.fn(() => "DEV"),
  },
}));

import { LocalServer } from "../../src/client/LocalServer";

// jsdom doesn't provide CompressionStream; use Node's implementation.
if (typeof globalThis.CompressionStream === "undefined") {
  const streamWeb = await import("node:stream/web");
  (globalThis as any).CompressionStream = streamWeb.CompressionStream;
}

const CLIENT_ID = "abCD1234";

function makeGameStartInfo(): GameStartInfo {
  return {
    gameID: "gameID12",
    lobbyCreatedAt: 1000,
    config: {
      gameMap: "Africa",
      difficulty: "Medium",
      donateGold: false,
      donateTroops: false,
      gameType: "Singleplayer",
      gameMode: "Free For All",
      gameMapSize: "Normal",
      nations: "default",
      bots: 400,
      infiniteGold: false,
      infiniteTroops: false,
      instantBuild: false,
      randomSpawn: false,
    },
    players: [
      {
        clientID: CLIENT_ID,
        username: "TestUser",
        clanTag: null,
      },
    ],
  } as GameStartInfo;
}

function makeServer(isReplay: boolean, snapshot?: Uint8Array): LocalServer {
  const server = new LocalServer(
    {
      gameStartInfo: makeGameStartInfo(),
      playerName: "TestUser",
      playerClanTag: null,
      snapshot,
    } as any,
    isReplay,
    new EventBus(),
  );
  server.updateCallback(
    () => {},
    () => {},
  );
  return server;
}

const winnerMsg: ClientMessage = {
  type: "winner",
  winner: ["player", CLIENT_ID],
  allPlayersStats: { [CLIENT_ID]: { attacks: [100n] } },
};

function archivedRecord(call: any) {
  const body = call[1].body as ArrayBuffer;
  return JSON.parse(gunzipSync(Buffer.from(body)).toString());
}

describe("LocalServer archiving", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("archives at win time, without keepalive, and not again at endGame", async () => {
    const server = makeServer(false);
    server.start();

    server.onMessage(winnerMsg);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.test/archive_singleplayer_game");
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(false);
    expect(init.headers.Authorization).toBe("Bearer test-jwt");

    const record = archivedRecord(fetchMock.mock.calls[0]);
    expect(record.gitCommit).toBe("DEV");
    expect(record.info.winner).toEqual(["player", CLIENT_ID]);
    expect(record.info.players[0].clientID).toBe(CLIENT_ID);
    // No server vote backs a singleplayer record's stats.
    expect(record.info.statsAgreed).toBeUndefined();

    // Exiting afterwards must not archive the same game twice.
    server.endGame();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries at endGame with keepalive when the win-time upload failed", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const server = makeServer(false);
    server.start();

    server.onMessage(winnerMsg);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Let the failed attempt settle so it is no longer in flight.
    await new Promise((r) => setTimeout(r, 0));

    server.endGame();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [, init] = fetchMock.mock.calls[1];
    expect(init.keepalive).toBe(true);
    expect(archivedRecord(fetchMock.mock.calls[1]).info.winner).toEqual([
      "player",
      CLIENT_ID,
    ]);
  });

  it("does not start a second upload while one is in flight", async () => {
    let resolveFetch!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((r) => (resolveFetch = r)),
    );
    const server = makeServer(false);
    server.start();

    server.onMessage(winnerMsg);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Exit while the win-time upload is still pending.
    server.endGame();
    resolveFetch(new Response(null, { status: 200 }));
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("still archives at endGame when the game had no winner", async () => {
    const server = makeServer(false);
    server.start();

    server.endGame();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [, init] = fetchMock.mock.calls[0];
    expect(init.keepalive).toBe(true);
    expect(archivedRecord(fetchMock.mock.calls[0]).info.winner).toBeUndefined();
  });

  it("never archives replays", async () => {
    const server = makeServer(true);
    server.start();

    server.onMessage(winnerMsg);
    server.endGame();
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never archives a game resumed from a save, won or not", async () => {
    const server = makeServer(false, new Uint8Array([1, 2, 3]));
    server.start();

    server.onMessage(winnerMsg);
    server.endGame();
    await new Promise((r) => setTimeout(r, 10));
    const archiveCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/archive_singleplayer_game"),
    );
    expect(archiveCalls).toEqual([]);
  });

  it("never archives a game on a published custom map", async () => {
    const info = makeGameStartInfo();
    info.config.gameMap = "Custom";
    info.config.customMap = {
      id: "abcd1234",
      version: 1,
      hash: "a".repeat(64),
    };
    const server = new LocalServer(
      {
        gameStartInfo: info,
        playerName: "TestUser",
        playerClanTag: null,
      } as any,
      false,
      new EventBus(),
    );
    server.updateCallback(
      () => {},
      () => {},
    );
    server.start();

    server.onMessage(winnerMsg);
    server.endGame();
    await new Promise((r) => setTimeout(r, 10));
    const archiveCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/archive_singleplayer_game"),
    );
    expect(archiveCalls).toEqual([]);
  });
});

describe("LocalServer resuming a save", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function startServer(snapshot?: Uint8Array) {
    const sent: any[] = [];
    const server = new LocalServer(
      {
        gameStartInfo: makeGameStartInfo(),
        playerName: "TestUser",
        playerClanTag: null,
        snapshot,
      } as any,
      false,
      new EventBus(),
    );
    server.updateCallback(
      () => {},
      (msg) => sent.push(msg),
    );
    server.start();
    const turns = () => sent.filter((m) => m.type === "turn");
    return { server, turns };
  }

  it("opens paused, with the pause as its first turn", async () => {
    const { server, turns } = startServer(new Uint8Array([1, 2, 3]));

    expect(turns()).toHaveLength(1);
    expect(turns()[0].turn.intents).toEqual([
      { type: "toggle_pause", paused: true, clientID: CLIENT_ID },
    ]);
    await new Promise((r) => setTimeout(r, 300));
    expect(turns()).toHaveLength(1);

    server.onMessage({
      type: "intent",
      intent: { type: "toggle_pause", paused: false },
    } as ClientMessage);
    expect(turns()[1].turn.intents).toEqual([
      { type: "toggle_pause", paused: false, clientID: CLIENT_ID },
    ]);
    server.endGame();
  });

  it("holds crowd_control intents for the resume and drops the rest", () => {
    const { server, turns } = startServer(new Uint8Array([1, 2, 3]));
    const crowdControl = {
      type: "crowd_control",
      effect: "famine",
      seed: 7,
      stop: true,
    } as const;
    server.onMessage({ type: "intent", intent: crowdControl });
    server.onMessage({ type: "intent", intent: { type: "spawn", tile: 1 } });
    server.onMessage({
      type: "intent",
      intent: { type: "toggle_pause", paused: false },
    } as ClientMessage);
    expect(turns()[1].turn.intents).toEqual([
      { ...crowdControl, clientID: CLIENT_ID },
      { type: "toggle_pause", paused: false, clientID: CLIENT_ID },
    ]);
    server.endGame();
  });

  it("starts a new game running", async () => {
    const { server, turns } = startServer();
    await vi.waitFor(() => expect(turns()).toHaveLength(1));
    expect(turns()[0].turn.intents).toEqual([]);
    server.endGame();
  });
});
