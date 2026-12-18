import { EventBus } from "@openfront/shared/EventBus";
import { ServerMessage } from "@openfront/shared/WireSchemas";
import {
  createGameWireContext,
  decodeClientMessage,
  encodeServerMessage,
} from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testGameConfig } from "../util/Wire";

// Transport's send paths: intent events on the bus leave the socket as
// decodable frames (or reach the local server in singleplayer), and the
// guards around a torn-down socket stay quiet instead of throwing.

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: {
    workerPath: () => "w0",
    serverWsBase: () => "ws://game.test",
    gameWorkerPath: () => "w0",
    gameWsBase: () => "ws://game.test",
    gameHttpBase: () => "http://game.test",
    gitCommit: () => "test-commit",
  },
}));
vi.mock("../../src/client/Auth", () => ({
  getPlayToken: async () => "8f1d2c3e-4b5a-4c6d-8e7f-90a1b2c3d4e5",
}));
const localServer = vi.hoisted(() => ({
  onMessage: vi.fn(),
  start: vi.fn(),
  updateCallback: vi.fn(),
  endGame: vi.fn(),
}));
vi.mock("../../src/client/LocalServer", () => ({
  LocalServer: class {
    onMessage = localServer.onMessage;
    start = localServer.start;
    updateCallback = localServer.updateCallback;
    endGame = localServer.endGame;
  },
}));
vi.mock("../../src/client/InGameModal", () => ({
  showInGameConfirm: async () => false,
}));
vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string) => key,
  homeHref: () => "/",
  exitGame: vi.fn(() => {
    window.location.href = "/";
  }),
}));

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  type GameUpdateViewData,
} from "@openfront/engine-api/game/GameUpdates";
import type { LobbyConfig } from "../../src/client/ClientGameRunner";
import { SendKickPlayerIntentEvent } from "../../src/client/LobbyEvents";
import { FrameNormalizer } from "../../src/client/replay/codec/FrameNormalizer";
import {
  BuildUnitIntentEvent,
  CancelAttackIntentEvent,
  counterAttackTroops,
  SendAttackIntentEvent,
  SendBoatAttackIntentEvent,
  SendDonateGoldIntentEvent,
  SendHashEvent,
  SendSpawnIntentEvent,
  SendWinnerEvent,
  SetIntentGateEvent,
  Transport,
} from "../../src/client/Transport";
import type { PlayerView } from "../../src/client/view";

// Just enough of the browser socket for Transport: readyState constants,
// handler properties, captured outgoing frames.
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "blob";
  sent: Uint8Array[] = [];
  clientClosed = false;

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.clientClosed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  serverSend(msg: ServerMessage) {
    this.onmessage?.({ data: encodeServerMessage(msg, undefined).buffer });
  }
}

function makeTransport(extra: Partial<LobbyConfig> = {}) {
  const lobbyConfig = {
    gameID: "game1234",
    playerName: "tester",
    spectator: false,
    ...extra,
  } as unknown as LobbyConfig;
  const eventBus = new EventBus();
  return { transport: new Transport(lobbyConfig, eventBus), eventBus };
}

// Connect, open the socket, and complete the join handshake; gameplay
// messages are buffered until the server's start frame proves admission.
function handshake(transport: Transport): FakeWebSocket {
  transport.connect(
    () => {},
    () => {},
  );
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  ws.serverOpen();
  ws.serverSend({
    type: "start",
    turns: [],
    lobbyCreatedAt: 1_700_000_000_000,
    myClientID: "c0000001",
    gameStartInfo: {
      gameID: "game1234",
      lobbyCreatedAt: 1_700_000_000_000,
      config: testGameConfig(),
      players: [],
      tribes: [],
    },
  });
  return ws;
}

// Decode with the same (empty-roster) dictionary the transport seeded from
// the start message.
function decodeFrames(ws: FakeWebSocket) {
  return ws.sent.map((f) => decodeClientMessage(f, createGameWireContext([])));
}

describe("Transport send paths", () => {
  let transports: Transport[];

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    localServer.onMessage.mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    transports = [];
  });

  afterEach(() => {
    for (const t of transports) t.leaveGame();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function connected() {
    const made = makeTransport();
    transports.push(made.transport);
    return { ...made, ws: handshake(made.transport) };
  }

  describe("intents", () => {
    it("turns bus intent events into intent frames the server can decode", () => {
      const { eventBus, ws } = connected();
      eventBus.emit(new SendSpawnIntentEvent(123));
      eventBus.emit(new SendAttackIntentEvent("player01", 50));
      eventBus.emit(
        new SendDonateGoldIntentEvent(
          { id: () => "player02" } as unknown as PlayerView,
          25n,
        ),
      );
      eventBus.emit(new CancelAttackIntentEvent("atk-1"));

      expect(decodeFrames(ws)).toEqual([
        { type: "intent", intent: { type: "spawn", tile: 123 } },
        {
          type: "intent",
          intent: { type: "attack", targetID: "player01", troops: 50 },
        },
        {
          type: "intent",
          intent: { type: "donate_gold", recipient: "player02", gold: 25 },
        },
        {
          type: "intent",
          intent: { type: "cancel_attack", attackID: "atk-1" },
        },
      ]);
    });

    // The server kicks a client whose message fails to parse, and the intent
    // schemas reject a NaN troop count: drop the one intent, not the player.
    it("drops attack and boat intents whose troops are not a finite count", () => {
      const { eventBus, ws } = connected();
      const before = ws.sent.length;
      eventBus.emit(new SendAttackIntentEvent("player01", NaN));
      eventBus.emit(new SendAttackIntentEvent(null, Infinity));
      eventBus.emit(new SendBoatAttackIntentEvent(7, NaN));
      eventBus.emit(new SendBoatAttackIntentEvent(7, -1));

      expect(ws.sent).toHaveLength(before);
      expect(console.error).toHaveBeenCalledTimes(4);

      eventBus.emit(new SendBoatAttackIntentEvent(7, 0));
      expect(decodeFrames(ws)).toContainEqual({
        type: "intent",
        intent: { type: "boat", troops: 0, dst: 7 },
      });
    });

    it("turns a kick-player event into a kick_player intent frame", () => {
      const { eventBus, ws } = connected();
      eventBus.emit(new SendKickPlayerIntentEvent("player01"));

      expect(decodeFrames(ws)).toContainEqual({
        type: "intent",
        intent: { type: "kick_player", targetClientID: "player01" },
      });
    });

    it("forwards build_unit allowBetrayal when true, false, or omitted", () => {
      const { eventBus, ws } = connected();
      eventBus.emit(
        new BuildUnitIntentEvent(UnitType.AtomBomb, 10, true, 1, true),
      );
      eventBus.emit(
        new BuildUnitIntentEvent(UnitType.AtomBomb, 11, false, 1, false),
      );
      eventBus.emit(new BuildUnitIntentEvent(UnitType.City, 12));
      eventBus.emit(
        new BuildUnitIntentEvent(
          UnitType.HydrogenBomb,
          13,
          true,
          undefined,
          false,
        ),
      );
      eventBus.emit(
        new BuildUnitIntentEvent(
          UnitType.MIRV,
          14,
          undefined,
          undefined,
          false,
        ),
      );
      eventBus.emit(
        new BuildUnitIntentEvent(UnitType.MIRV, 15, undefined, undefined, true),
      );

      expect(decodeFrames(ws)).toEqual([
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.AtomBomb,
            tile: 10,
            rocketDirectionUp: true,
            amount: 1,
            allowBetrayal: true,
          },
        },
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.AtomBomb,
            tile: 11,
            rocketDirectionUp: false,
            amount: 1,
            allowBetrayal: false,
          },
        },
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.City,
            tile: 12,
          },
        },
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.HydrogenBomb,
            tile: 13,
            rocketDirectionUp: true,
            allowBetrayal: false,
          },
        },
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.MIRV,
            tile: 14,
            allowBetrayal: false,
          },
        },
        {
          type: "intent",
          intent: {
            type: "build_unit",
            unit: UnitType.MIRV,
            tile: 15,
            allowBetrayal: true,
          },
        },
      ]);
    });

    it("FrameNormalizer drops NukeLaunchBlocked updates from replay misc output", () => {
      const normalizer = new FrameNormalizer();
      const emptyUpdates = Object.fromEntries(
        Object.values(GameUpdateType)
          .filter((v): v is GameUpdateType => typeof v === "number")
          .map((k) => [k, []]),
      ) as unknown as GameUpdateViewData["updates"];
      emptyUpdates[GameUpdateType.NukeLaunchBlocked] = [
        {
          type: GameUpdateType.NukeLaunchBlocked,
          playerID: 1,
          tile: 42,
        },
      ];
      const frame = normalizer.push({
        tick: 1,
        updates: emptyUpdates,
        packedTileUpdates: new Uint32Array(0),
        packedMotionPlans: new Uint32Array(0),
        packedPlayerUpdates: new Float64Array(0),
        packedAttackUpdates: new Float64Array(0),
        playerNameViewData: {},
        packedNukeImpacts: new Uint32Array(0),
        packedUnitUpdates: new Float64Array(0),
        packedMissileTimers: new Uint32Array(0),
        tickExecutionDuration: 0,
        pendingTurns: 0,
      });
      expect(frame.misc).toBeNull();
    });

    it("does nothing when an intent arrives before any socket exists", () => {
      const { transport, eventBus } = makeTransport();
      transports.push(transport);

      expect(() => eventBus.emit(new SendSpawnIntentEvent(123))).not.toThrow();
      expect(FakeWebSocket.instances).toHaveLength(0);
    });
  });

  describe("counterAttackTroops", () => {
    it("caps the counter at what the player would send", () => {
      expect(counterAttackTroops(500, 200)).toBe(200);
      expect(counterAttackTroops(100, 200)).toBe(100);
    });

    it("ignores an incoming attack whose count is not finite", () => {
      expect(counterAttackTroops(NaN, 200)).toBe(200);
    });
  });

  describe("join", () => {
    // The host's first join presents the token the lobby was created under,
    // so an identity change between create and join (a cookieless guest's
    // JWT refresh mints a new one) can't cost them the creator seat.
    it("joins with the creator token once, then with a fresh play token", async () => {
      const creatorToken = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
      const { transport } = makeTransport({
        creatorToken,
        turnstileToken: null,
        cosmetics: {},
      });
      transports.push(transport);
      transport.connect(
        () => {},
        () => {},
      );
      const ws = FakeWebSocket.instances[0];
      ws.serverOpen();

      await transport.joinGame();
      await transport.joinGame();

      const tokens = decodeFrames(ws).map((m) =>
        m.type === "join" ? m.token : m.type,
      );
      expect(tokens).toEqual([
        creatorToken,
        "8f1d2c3e-4b5a-4c6d-8e7f-90a1b2c3d4e5",
      ]);
    });
  });

  describe("winner and hash", () => {
    it("sends the winner over an open socket", () => {
      const { eventBus, ws } = connected();
      eventBus.emit(new SendWinnerEvent(["player", "player01"], {}));

      expect(decodeFrames(ws)).toContainEqual({
        type: "winner",
        winner: ["player", "player01"],
        allPlayersStats: {},
      });
    });

    it("sends the hash over an open socket", () => {
      const { eventBus, ws } = connected();
      eventBus.emit(new SendHashEvent(10, 42));

      expect(decodeFrames(ws)).toContainEqual({
        type: "hash",
        turnNumber: 10,
        hash: 42,
      });
    });

    it("forwards the winner to the local server in singleplayer", () => {
      const { transport, eventBus } = makeTransport({
        gameRecord: {} as LobbyConfig["gameRecord"],
      });
      transports.push(transport);
      transport.connect(
        () => {},
        () => {},
      );
      eventBus.emit(new SendWinnerEvent(["player", "player01"], {}));

      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(localServer.onMessage).toHaveBeenCalledWith({
        type: "winner",
        winner: ["player", "player01"],
        allPlayersStats: {},
      });
    });
  });

  describe("the intent gate", () => {
    function local() {
      const made = makeTransport({
        gameRecord: {} as LobbyConfig["gameRecord"],
      });
      transports.push(made.transport);
      made.transport.connect(
        () => {},
        () => {},
      );
      return made.eventBus;
    }
    const sentIntents = () =>
      localServer.onMessage.mock.calls.map(([msg]) => msg.intent?.type);

    it("drops the intents it refuses and sends the rest", () => {
      const eventBus = local();
      eventBus.emit(
        new SetIntentGateEvent((intent) => intent.type !== "attack"),
      );
      eventBus.emit(new SendAttackIntentEvent(null, 10));
      eventBus.emit(new SendSpawnIntentEvent(5));

      expect(sentIntents()).toEqual(["spawn"]);
    });

    it("sends everything again once removed", () => {
      const eventBus = local();
      eventBus.emit(new SetIntentGateEvent(() => false));
      eventBus.emit(new SendAttackIntentEvent(null, 10));
      eventBus.emit(new SetIntentGateEvent(null));
      eventBus.emit(new SendAttackIntentEvent(null, 10));

      expect(sentIntents()).toEqual(["attack"]);
    });
  });

  describe("after leaving the game", () => {
    // The bus is shared by every transport the page ever made, so a
    // superseded one must stop answering or it logs on every hash the live
    // game sends.

    it("stops answering bus events while the live transport still does", () => {
      const { transport: stale, eventBus, ws: staleWs } = connected();
      const live = new Transport(
        { gameID: "game5678", playerName: "tester" } as unknown as LobbyConfig,
        eventBus,
      );
      transports.push(live);
      const liveWs = handshake(live);

      stale.leaveGame();
      vi.mocked(console.log).mockClear();
      eventBus.emit(new SendHashEvent(10, 42));
      eventBus.emit(new SendWinnerEvent(["player", "player01"], {}));

      expect(decodeFrames(liveWs)).toContainEqual({
        type: "hash",
        turnNumber: 10,
        hash: 42,
      });
      expect(decodeFrames(staleWs)).not.toContainEqual(
        expect.objectContaining({ type: "hash" }),
      );
      expect(
        vi
          .mocked(console.log)
          .mock.calls.some(
            (call) => call[0] === "WebSocket is not open. Current state:",
          ),
      ).toBe(false);
    });

    it("stops forwarding to the local server in singleplayer", () => {
      const { transport, eventBus } = makeTransport({
        gameRecord: {} as LobbyConfig["gameRecord"],
      });
      transports.push(transport);
      transport.connect(
        () => {},
        () => {},
      );

      transport.leaveGame();
      eventBus.emit(new SendWinnerEvent(["player", "player01"], {}));

      expect(localServer.onMessage).not.toHaveBeenCalled();
    });
  });

  describe("torn-down socket guards", () => {
    // The browser can fire a queued handler after killExistingSocket nulled
    // the transport's reference; each guard must bail without acting.

    it("ignores onopen when the socket was torn down before it fired", () => {
      const onconnect = vi.fn();
      const { transport } = makeTransport();
      transports.push(transport);
      transport.connect(onconnect, () => {});
      const ws = FakeWebSocket.instances[0];

      (transport as any).socket = null;
      ws.serverOpen();

      expect(onconnect).not.toHaveBeenCalled();
    });

    it("ignores onerror when the socket was torn down before it fired", () => {
      const { transport } = makeTransport();
      transports.push(transport);
      transport.connect(
        () => {},
        () => {},
      );
      const ws = FakeWebSocket.instances[0];

      (transport as any).socket = null;
      ws.onerror?.(new Error("boom"));

      expect(ws.clientClosed).toBe(false);
    });

    it("drops a frame that fails to decode without reaching the game", () => {
      const onmessage = vi.fn();
      const { transport } = makeTransport();
      transports.push(transport);
      transport.connect(() => {}, onmessage);
      const ws = FakeWebSocket.instances[0];
      ws.serverOpen();

      ws.onmessage?.({ data: new Uint8Array([255, 255, 255]).buffer });

      expect(onmessage).not.toHaveBeenCalled();
      // The log's trailing args are incidental detail; only the branch
      // itself is under test.
      expect(
        vi
          .mocked(console.error)
          .mock.calls.some((call) => call[0] === "Error in onmessage handler:"),
      ).toBe(true);
    });
  });
});
