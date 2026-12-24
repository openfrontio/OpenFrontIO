import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type IntentObservation,
  noopMatchGatekeeper,
} from "../../src/server/Gatekeeper";
import {
  KICK_REASON_INVALID_MESSAGE,
  KICK_REASON_TOO_MUCH_DATA,
  SocketIngress,
  SocketIngressView,
} from "../../src/server/SocketIngress";
import {
  cid,
  makeClient,
  mockLogger,
  mockWsOf,
} from "../util/GameServerHarness";
import { clientFrame } from "../util/Wire";

// The ingress pipeline on its own, with a stubbed rate limiter: what reaches
// the game, what is dropped, who gets kicked, and how a rejected intent is
// reported to the gatekeeper. What a delivered message then does is
// GameServer's handleClientMessage, covered by the frame-level tests
// (GameServerWire, GameServerJoin).

type Rate = "ok" | "limit" | "kick";

function setup(rate: Rate = "ok") {
  const intentObserved = vi.fn((_: IntentObservation) => {});
  const view: SocketIngressView = {
    zbinCtx: () => undefined,
    serverTick: () => 7,
    onMessage: vi.fn(),
    onClose: vi.fn(),
    kick: vi.fn(),
  };
  const check = vi.fn((): Rate => rate);
  const log = mockLogger();
  const ingress = new SocketIngress(
    log,
    view,
    { check },
    { ...noopMatchGatekeeper, intentObserved },
  );
  const observed = () =>
    intentObserved.mock.calls.map(([o]) => ({
      ...o,
      client: o.client.clientID,
    }));
  return { ingress, view, check, observed, log };
}

const P1 = cid("p1");
const P2 = cid("p2");
const spawn = () =>
  clientFrame({ type: "intent", intent: { type: "spawn", tile: 1 } });

describe("SocketIngress.receive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hands a valid message to the game after charging it to the rate limiter", () => {
    const { ingress, view, check, observed } = setup();
    const client = makeClient({ clientID: P1 });
    const frame = clientFrame({ type: "ping", sentAt: 0 });

    ingress.receive(client, frame);

    expect(check).toHaveBeenCalledWith(P1, "ping", frame.length);
    expect(view.onMessage).toHaveBeenCalledWith(client, {
      type: "ping",
      sentAt: 0,
    });
    expect(view.kick).not.toHaveBeenCalled();
    expect(observed()).toEqual([]);
  });

  it("kicks corrupt bytes as invalid_message, with nothing to attribute", () => {
    const { ingress, view, check, observed } = setup();
    const client = makeClient({ clientID: P1 });

    ingress.receive(client, Buffer.from([0xff, 0xff, 0xff, 0xff]));

    expect(view.kick).toHaveBeenCalledWith(P1, KICK_REASON_INVALID_MESSAGE);
    expect(view.onMessage).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(observed()).toEqual([]);
  });

  it("kicks a schema-invalid intent and attributes its raw payload first", () => {
    const { ingress, view, observed } = setup();
    const client = makeClient({ clientID: P1, publicId: "p1-pub" });

    // Decodes (the target is a plain string on the wire) but fails zod.
    ingress.receive(
      client,
      clientFrame({
        type: "intent",
        intent: { type: "targetPlayer", target: "not a client id" },
      }),
    );

    expect(observed()).toMatchObject([
      {
        client: P1,
        intentType: "targetPlayer",
        outcome: "rejected",
        turn: 7,
        reasonCode: KICK_REASON_INVALID_MESSAGE,
        intent: { type: "targetPlayer", target: "not a client id" },
      },
    ]);
    expect(view.kick).toHaveBeenCalledWith(P1, KICK_REASON_INVALID_MESSAGE);
    expect(view.onMessage).not.toHaveBeenCalled();
  });

  it("kicks a schema-invalid non-intent without attributing anything", () => {
    const { ingress, view, observed } = setup();
    const client = makeClient({ clientID: P1 });

    ingress.receive(
      client,
      clientFrame({
        type: "rejoin",
        gameID: "not a game id",
        lastTurn: 0,
        token: "secret",
      }),
    );

    expect(view.kick).toHaveBeenCalledWith(P1, KICK_REASON_INVALID_MESSAGE);
    expect(observed()).toEqual([]);
  });

  it.each([
    ["limit", "limit", false],
    ["kick", KICK_REASON_TOO_MUCH_DATA, true],
  ] as const)(
    "on a rate-limiter %s, attributes the intent as rejected and keeps it from the game",
    (rate, reasonCode, kicked) => {
      const { ingress, view, observed } = setup(rate);
      const client = makeClient({ clientID: P1, publicId: "p1-pub" });

      ingress.receive(client, spawn());

      expect(observed()).toMatchObject([
        {
          client: P1,
          intentType: "spawn",
          outcome: "rejected",
          turn: 7,
          reasonCode,
          intent: { type: "spawn", tile: 1, clientID: P1 },
        },
      ]);
      expect(view.onMessage).not.toHaveBeenCalled();
      if (kicked) {
        expect(view.kick).toHaveBeenCalledWith(P1, KICK_REASON_TOO_MUCH_DATA);
      } else {
        expect(view.kick).not.toHaveBeenCalled();
      }
    },
  );

  it("drops a rate-limited non-intent quietly", () => {
    const { ingress, view, observed, log } = setup("limit");
    ingress.receive(
      makeClient({ clientID: P1 }),
      clientFrame({ type: "ping", sentAt: 0 }),
    );
    expect(view.onMessage).not.toHaveBeenCalled();
    expect(view.kick).not.toHaveBeenCalled();
    expect(observed()).toEqual([]);
    // A misbehaving client can produce thousands of these a minute; the
    // intent is already reported to the gatekeeper, so this must not be warn.
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining("rate limit exceeded"),
      expect.objectContaining({ clientID: P1 }),
    );
  });

  it("drops what a spectator sends for the simulation, but not housekeeping", () => {
    const { ingress, view, observed, log } = setup();
    const spectator = makeClient({ clientID: P1, spectator: true });

    ingress.receive(spectator, spawn());
    ingress.receive(
      spectator,
      clientFrame({ type: "hash", turnNumber: 0, hash: 1 }),
    );
    expect(view.onMessage).not.toHaveBeenCalled();
    // Not a rejection of the intent, just a drop: nothing to attribute.
    expect(observed()).toEqual([]);
    // A probing spectator can produce one line per message; must not be warn.
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining("from spectator"),
      expect.objectContaining({ clientID: P1 }),
    );

    ingress.receive(spectator, clientFrame({ type: "ping", sentAt: 0 }));
    expect(view.onMessage).toHaveBeenCalledWith(spectator, {
      type: "ping",
      sentAt: 0,
    });
  });

  it("allows lobby and moderation intents from a spectator through to the game", () => {
    const { ingress, view, observed, log } = setup();
    const spectator = makeClient({ clientID: P1, spectator: true });

    const allowedMessages = [
      {
        type: "intent" as const,
        intent: { type: "update_game_config" as const, config: { bots: 5 } },
      },
      {
        type: "intent" as const,
        intent: { type: "toggle_game_start_timer" as const },
      },
      {
        type: "intent" as const,
        intent: { type: "kick_player" as const, targetClientID: P2 },
      },
      {
        type: "intent" as const,
        intent: { type: "set_lobby_scenario" as const, scenario: null },
      },
      {
        type: "intent" as const,
        intent: { type: "set_lobby_map" as const, customMap: null },
      },
    ];

    for (const msg of allowedMessages) {
      ingress.receive(spectator, clientFrame(msg));
      expect(view.onMessage).toHaveBeenCalledWith(spectator, msg);
    }

    expect(view.onMessage).toHaveBeenCalledTimes(allowedMessages.length);
    expect(view.kick).not.toHaveBeenCalled();
    expect(observed()).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).not.toHaveBeenCalled();
  });

  it("silently drops toggle_pause, gameplay intents, winner, live_stats, hash, and report from a spectator", () => {
    const { ingress, view, observed, log } = setup();
    const spectator = makeClient({ clientID: P1, spectator: true });

    const blockedFrames = [
      clientFrame({
        type: "intent",
        intent: { type: "toggle_pause", paused: true },
      }),
      spawn(),
      clientFrame({
        type: "winner",
        winner: ["player", P1],
        allPlayersStats: {},
      }),
      clientFrame({
        type: "live_stats",
        stats: { turn: 1, players: [] },
      }),
      clientFrame({ type: "hash", turnNumber: 0, hash: 1 }),
      clientFrame({ type: "report", reported: P2, reason: "griefing" }),
    ];

    for (const frame of blockedFrames) {
      ingress.receive(spectator, frame);
    }

    expect(view.onMessage).not.toHaveBeenCalled();
    expect(view.kick).not.toHaveBeenCalled();
    expect(observed()).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledTimes(blockedFrames.length);
  });
});

describe("SocketIngress.attach", () => {
  it("routes the socket's frames through receive and its close to the game", async () => {
    const { ingress, view } = setup();
    const client = makeClient({ clientID: P1 });
    ingress.attach(client);

    await mockWsOf(client).trigger(
      "message",
      clientFrame({ type: "ping", sentAt: 0 }),
    );
    expect(view.onMessage).toHaveBeenCalledWith(client, {
      type: "ping",
      sentAt: 0,
    });

    await mockWsOf(client).trigger("close", 4200);
    expect(view.onClose).toHaveBeenCalledWith(client, 4200);
  });

  it("reports a socket that closed before it was attached", () => {
    const { ingress, view } = setup();
    const client = makeClient({ clientID: P1 });
    mockWsOf(client).readyState = 3;
    ingress.attach(client);
    expect(view.onClose).toHaveBeenCalledWith(client);
  });

  it("keeps an error thrown by the game from escaping the socket handler", async () => {
    const { ingress, view } = setup();
    (view.onMessage as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error("boom");
    });
    const client = makeClient({ clientID: P1 });
    ingress.attach(client);
    await expect(
      mockWsOf(client).trigger(
        "message",
        clientFrame({ type: "ping", sentAt: 0 }),
      ),
    ).resolves.toBeUndefined();
    expect(view.kick).not.toHaveBeenCalled();
  });
});
