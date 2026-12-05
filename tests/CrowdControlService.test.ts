import {
  CrowdControlEffectHandler,
  CrowdControlService,
  SocketLike,
} from "../src/client/crowdcontrol/CrowdControlService";

const NOW = 1_800_000_000_000;

function jwt(payload: object): string {
  const enc = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc(payload)}.sig`;
}
const TOKEN = jwt({
  ccUID: "ccuid-streamer",
  name: "streamer",
  exp: NOW / 1000 + 86_400,
});

class FakeSocket {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(type: string, payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ domain: "x", type, payload }) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  last(): Record<string, any> {
    return this.sent[this.sent.length - 1] as Record<string, any>;
  }
}

function harness(storedToken: string | null = null) {
  const sockets: FakeSocket[] = [];
  const store = new Map<string, string>();
  if (storedToken !== null) store.set("crowdControl.token", storedToken);
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/auth/application/token")) {
      return new Response(JSON.stringify({ token: TOKEN }));
    }
    return new Response(JSON.stringify({ gameSessionID: "session" }));
  });
  const service = new CrowdControlService({
    appID: "app",
    gamePackID: "OpenFront",
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s as unknown as SocketLike;
    },
    fetch: fetch as unknown as typeof globalThis.fetch,
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    now: () => NOW,
  });
  return { service, sockets, store, fetch };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function connected(storedToken: string | null = TOKEN) {
  const h = harness(storedToken);
  h.service.connect();
  h.sockets[0].open();
  h.sockets[0].receive("subscription-result", {
    success: ["pub/ccuid-streamer"],
    failure: [],
  });
  await flush();
  return { ...h, socket: h.sockets[0] };
}

function request(effectID: string, duration?: number) {
  return {
    requestID: "req-1",
    effect: { effectID, duration },
    requester: { name: "viewer" },
  };
}

describe("CrowdControlService", () => {
  test("is unavailable without an app id", () => {
    const service = new CrowdControlService({
      appID: "",
      gamePackID: "",
      openSocket: () => {
        throw new Error("no socket");
      },
      fetch: globalThis.fetch,
      storage: localStorageStub(),
      now: () => NOW,
    });
    service.connect();
    expect(service.state()).toEqual({ kind: "unavailable" });
  });

  test("signs in with PKCE and subscribes", async () => {
    const { service, sockets, store, fetch } = harness();
    service.connect();
    const socket = sockets[0];
    socket.open();
    await vi.waitFor(() => expect(socket.sent).toHaveLength(1));

    const auth = socket.last();
    expect(auth.action).toBe("generate-auth-code");
    expect(auth.data).toMatchObject({
      appID: "app",
      codeChallengeMethod: "S256",
      packs: ["OpenFront"],
    });

    socket.receive("application-auth-code", {
      code: "ABC",
      url: "https://auth.crowdcontrol.live/code/ABC",
    });
    expect(service.state()).toEqual({
      kind: "awaiting_auth",
      code: "ABC",
      url: "https://auth.crowdcontrol.live/code/ABC",
    });

    socket.receive("application-auth-code-redeemed", { code: "ABC" });
    await flush();
    const tokenBody = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    expect(tokenBody).toMatchObject({ appID: "app", code: "ABC" });
    // The verifier must hash to the challenge sent with the code request.
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(tokenBody.codeVerifier),
    );
    expect(Buffer.from(digest).toString("base64url")).toBe(
      auth.data.codeChallenge,
    );
    expect(store.get("crowdControl.token")).toBe(TOKEN);
    expect(socket.last()).toEqual({
      action: "subscribe",
      data: { token: TOKEN, topics: ["pub/ccuid-streamer"] },
    });

    socket.receive("subscription-result", {
      success: ["pub/ccuid-streamer"],
      failure: [],
    });
    expect(service.state()).toEqual({ kind: "connected", name: "streamer" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("runs a game session only while the player is in a game", async () => {
    const { service, fetch } = await connected();
    expect(fetch).not.toHaveBeenCalled();

    service.enterGame();
    await flush();
    expect(fetch.mock.calls[0][0]).toBe(
      "https://openapi.crowdcontrol.live/game-session/start",
    );
    expect(fetch.mock.calls[0][1]!.headers).toMatchObject({
      Authorization: `cc-auth-token ${TOKEN}`,
    });
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({
      gamePackID: "OpenFront",
      effectReportArgs: [
        { identifierType: "group", ids: ["screen"], status: "menuUnavailable" },
        {
          identifierType: "group",
          ids: ["gameplay"],
          status: "menuUnavailable",
        },
      ],
    });

    service.leaveGame();
    expect(fetch.mock.calls[1][0]).toBe(
      "https://openapi.crowdcontrol.live/game-session/stop",
    );
    expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({
      gameSessionID: "session",
    });
  });

  test("starts the session once connected if a game is already running", async () => {
    const { service, sockets, fetch } = harness(TOKEN);
    service.enterGame();
    service.setAvailable("gameplay", true);
    service.connect();
    sockets[0].open();
    expect(fetch).not.toHaveBeenCalled();
    sockets[0].receive("subscription-result", {
      success: ["pub/ccuid-streamer"],
      failure: [],
    });
    await flush();
    expect(
      JSON.parse(fetch.mock.calls[0][1]!.body as string).effectReportArgs[1]
        .status,
    ).toBe("menuAvailable");
  });

  test("reports availability changes to a running session", async () => {
    const { service, socket } = await connected();
    service.setAvailable("screen", true);
    expect(socket.sent).toHaveLength(1);

    service.enterGame();
    await flush();
    service.setAvailable("screen", true);
    service.setAvailable("screen", true);
    expect(socket.sent).toHaveLength(2);
    expect(socket.last().data.call).toMatchObject({
      method: "effectReport",
      args: [{ ids: ["screen"], status: "menuAvailable" }],
    });
  });

  test("closes a session that started after the player left", async () => {
    const { service, fetch } = await connected();
    service.enterGame();
    service.leaveGame();
    await flush();
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "https://openapi.crowdcontrol.live/game-session/start",
      "https://openapi.crowdcontrol.live/game-session/stop",
    ]);
  });

  test("stops a session that started for a game the player already left", async () => {
    const { service, fetch } = await connected();
    let finishStart!: (r: Response) => void;
    fetch.mockImplementationOnce(
      () => new Promise<Response>((r) => (finishStart = r)),
    );
    service.enterGame();
    service.leaveGame();
    service.enterGame();
    finishStart(new Response(JSON.stringify({ gameSessionID: "stale" })));
    await flush();
    await flush();
    service.leaveGame();
    const calls = fetch.mock.calls.map(
      (c) => `${c[0].split("/").pop()} ${c[1]!.body}`,
    );
    expect(calls).toEqual([
      expect.stringMatching(/^start /),
      'stop {"gameSessionID":"stale"}',
      expect.stringMatching(/^start /),
      'stop {"gameSessionID":"session"}',
    ]);
  });

  test("retries a session stop that failed", async () => {
    const { service, fetch } = await connected();
    service.enterGame();
    await flush();
    vi.useFakeTimers();
    try {
      fetch.mockImplementationOnce(
        async () => new Response("", { status: 503 }),
      );
      service.leaveGame();
      await vi.advanceTimersByTimeAsync(5_000);
      const stops = fetch.mock.calls.filter((c) => c[0].endsWith("/stop"));
      expect(stops).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("retries a failed session stop after a disconnect", async () => {
    const { service, fetch } = await connected();
    service.enterGame();
    await flush();
    vi.useFakeTimers();
    try {
      fetch.mockImplementationOnce(
        async () => new Response("", { status: 503 }),
      );
      service.disconnect();
      await vi.advanceTimersByTimeAsync(5_000);
      const stops = fetch.mock.calls.filter((c) => c[0].endsWith("/stop"));
      expect(stops).toHaveLength(2);
      expect(stops[1][1]!.headers).toMatchObject({
        Authorization: `cc-auth-token ${TOKEN}`,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("signs out and stops the session a minute before the token expires", async () => {
    const expiring = jwt({
      ccUID: "ccuid-streamer",
      name: "streamer",
      exp: NOW / 1000 + 60.05,
    });
    const { service, fetch, store } = await connected(expiring);
    service.enterGame();
    await flush();
    await vi.waitFor(() =>
      expect(service.state()).toEqual({
        kind: "disconnected",
        error: "token_expired",
      }),
    );
    const stops = fetch.mock.calls.filter((c) => c[0].endsWith("/stop"));
    expect(stops).toHaveLength(1);
    expect(stops[0][1]!.headers).toMatchObject({
      Authorization: `cc-auth-token ${expiring}`,
    });
    expect(store.has("crowdControl.token")).toBe(false);
  });

  test("stops a session that started after a disconnect", async () => {
    const { service, fetch } = await connected();
    let finishStart!: (r: Response) => void;
    fetch.mockImplementationOnce(
      () => new Promise<Response>((r) => (finishStart = r)),
    );
    service.enterGame();
    service.disconnect();
    finishStart(new Response(JSON.stringify({ gameSessionID: "late" })));
    await flush();
    await flush();
    const stop = fetch.mock.calls.find((c) => c[0].endsWith("/stop"));
    expect(stop?.[1]!.body).toBe('{"gameSessionID":"late"}');
  });

  test("stops the session when a resubscribe is refused", async () => {
    const { service, sockets, socket, fetch } = await connected();
    service.enterGame();
    await flush();
    vi.useFakeTimers();
    try {
      socket.drop();
      vi.advanceTimersByTime(1_000);
      sockets[1].open();
      sockets[1].receive("subscription-result", { success: [], failure: [] });
      const stop = fetch.mock.calls.find((c) => c[0].endsWith("/stop"));
      expect(stop?.[1]!.headers).toMatchObject({
        Authorization: `cc-auth-token ${TOKEN}`,
      });
      expect(service.state()).toMatchObject({ kind: "disconnected" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("re-reports availability after a reconnect mid-game", async () => {
    const { service, sockets, socket } = await connected();
    service.enterGame();
    await flush();
    vi.useFakeTimers();
    try {
      socket.drop();
      service.setAvailable("gameplay", true);
      vi.advanceTimersByTime(1_000);
      sockets[1].open();
      sockets[1].receive("subscription-result", {
        success: ["pub/ccuid-streamer"],
        failure: [],
      });
      expect(sockets[1].last().data.call).toMatchObject({
        method: "effectReport",
        args: [
          { ids: ["screen"], status: "menuUnavailable" },
          { ids: ["gameplay"], status: "menuAvailable" },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("drops a sign-in whose socket was lost", async () => {
    const { service, sockets, store } = harness();
    service.connect();
    sockets[0].open();
    await vi.waitFor(() => expect(sockets[0].sent).toHaveLength(1));
    sockets[0].receive("application-auth-code-redeemed", { code: "ABC" });
    sockets[0].drop();
    await flush();
    expect(store.has("crowdControl.token")).toBe(false);
    expect(service.state()).toEqual({
      kind: "disconnected",
      error: "connection_lost",
    });
  });

  test("drops a sign-in the player cancelled", async () => {
    const { service, sockets, store } = harness();
    service.connect();
    sockets[0].open();
    await vi.waitFor(() => expect(sockets[0].sent).toHaveLength(1));
    sockets[0].receive("application-auth-code-redeemed", { code: "ABC" });
    service.disconnect();
    await flush();
    expect(store.has("crowdControl.token")).toBe(false);
    expect(service.state()).toEqual({ kind: "disconnected" });
  });

  test("resume skips sign-in with a stored token", async () => {
    const { service, socket } = await connected();
    expect(socket.sent[0].action).toBe("subscribe");
    expect(service.isConnected()).toBe(true);
  });

  test("resume ignores an expired token", () => {
    const expired = jwt({ ccUID: "c", name: "n", exp: NOW / 1000 - 10 });
    const { service, sockets, store } = harness(expired);
    service.resume();
    expect(sockets).toHaveLength(0);
    expect(store.has("crowdControl.token")).toBe(false);
  });

  test("leaves requests to the tab running the session", async () => {
    const { service, socket } = await connected();
    const apply = vi.fn(() => ({ status: "success" as const }));
    service.setEffectHandler({ apply, cancel: vi.fn() });
    const sent = socket.sent.length;
    socket.receive("effect-request", request("plague"));
    expect(socket.sent).toHaveLength(sent);
    expect(apply).not.toHaveBeenCalled();
  });

  test("answers a request the game can't take yet with failTemporary", async () => {
    const { service, socket } = await connected();
    service.enterGame();
    await flush();
    service.setEffectHandler({
      apply: () => ({ status: "failTemporary", message: "Game is paused" }),
      cancel: vi.fn(),
    });
    socket.receive("effect-request", request("plague"));
    expect(socket.last().data.call.method).toBe("effectResponse");
    expect(socket.last().data.call.args[0]).toMatchObject({
      request: "req-1",
      status: "failTemporary",
      stamp: NOW / 1000,
    });
  });

  test("retries a session start that failed", async () => {
    const { service, fetch } = await connected();
    vi.useFakeTimers();
    try {
      fetch.mockImplementationOnce(
        async () => new Response("", { status: 503 }),
      );
      service.enterGame();
      await vi.advanceTimersByTimeAsync(5_000);
      const starts = fetch.mock.calls.filter((c) => c[0].endsWith("/start"));
      expect(starts).toHaveLength(2);
      service.leaveGame();
      expect(fetch.mock.calls[fetch.mock.calls.length - 1][1]!.body).toBe(
        '{"gameSessionID":"session"}',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("answers a timed effect with success and timedBegin", async () => {
    const { service, socket } = await connected();
    service.enterGame();
    await flush();
    const handler: CrowdControlEffectHandler = {
      apply: vi.fn(() => ({ status: "timed" as const, durationMs: 15_000 })),
      cancel: vi.fn(),
    };
    service.setEffectHandler(handler);
    socket.receive("effect-request", request("blur", 15));

    expect(handler.apply).toHaveBeenCalledWith({
      requestID: "req-1",
      effectID: "blur",
      durationSec: 15,
      requester: "viewer",
    });
    const statuses = socket.sent
      .slice(-2)
      .map((m: any) => m.data.call.args[0].status);
    expect(statuses).toEqual(["success", "timedBegin"]);
    expect(socket.last().data.call.args[0].timeRemaining).toBe(15_000);

    socket.receive("timed-effect-update", {
      requestID: "req-1",
      status: "end",
    });
    expect(handler.cancel).toHaveBeenCalledWith("req-1");
  });

  test("reconnects after the socket drops", async () => {
    const { service, sockets, socket } = await connected();
    vi.useFakeTimers();
    try {
      socket.drop();
      expect(service.state()).toEqual({ kind: "connecting" });
      vi.advanceTimersByTime(1_000);
      expect(sockets).toHaveLength(2);
      sockets[1].open();
      expect(sockets[1].last().action).toBe("subscribe");
    } finally {
      vi.useRealTimers();
    }
  });

  test("treats a missed pong as a dropped socket", async () => {
    vi.useFakeTimers();
    try {
      const { service, sockets } = harness(TOKEN);
      service.connect();
      const socket = sockets[0];
      socket.open();
      socket.receive("subscription-result", {
        success: ["pub/ccuid-streamer"],
        failure: [],
      });
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(9 * 60_000);
      expect(socket.last()).toEqual({ action: "ping" });
      socket.onmessage?.({ data: "pong" });
      vi.advanceTimersByTime(9 * 60_000);
      expect(service.state()).toEqual({ kind: "connected", name: "streamer" });

      vi.advanceTimersByTime(15_000);
      expect(socket.closed).toBe(true);
      expect(service.state()).toEqual({ kind: "connecting" });
      vi.advanceTimersByTime(1_000);
      expect(sockets).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("disconnect forgets the token and stops the session", async () => {
    const { service, socket, store, fetch } = await connected();
    service.enterGame();
    await flush();
    service.disconnect();
    expect(socket.closed).toBe(true);
    expect(store.has("crowdControl.token")).toBe(false);
    expect(fetch.mock.calls[fetch.mock.calls.length - 1][0]).toBe(
      "https://openapi.crowdcontrol.live/game-session/stop",
    );
    expect(service.state()).toEqual({ kind: "disconnected" });
  });
});

function localStorageStub() {
  return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}
