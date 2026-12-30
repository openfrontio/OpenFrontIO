import { base64url } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidToBase64url } from "../../../packages/shared/src/Base64";
import { getApiBase } from "../../../src/client/ApiBase";
import {
  clearLocalSession,
  peekAuthHeader,
  userAuth,
} from "../../../src/client/Auth";
import { ClientEnv } from "../../../src/client/ClientEnv";
import {
  analyticsPlatform,
  EventTracker,
  sendEvents,
  type AnalyticsEvent,
  type EventsBody,
  type SendResult,
  withClientPlatform,
} from "../../../src/client/tracking/Analytics";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const placement = { kind: "tab", tab: "cosmetics" } as const;
const click = (item: string): AnalyticsEvent => ({
  event: "item_click",
  item,
  placement,
});

describe("EventTracker", () => {
  let send: ReturnType<typeof vi.fn<(b: EventsBody) => Promise<SendResult>>>;
  let tracker: EventTracker;
  const bodies = () => send.mock.calls.map((c) => c[0]);
  const itemsSent = (body: EventsBody) =>
    body.events.map((e) =>
      "item" in e ? e.item : "source" in e ? e.source : e.event,
    );

  beforeEach(() => {
    vi.useFakeTimers();
    send = vi.fn(async () => "ok" as const);
    tracker = new EventTracker({ send });
  });
  afterEach(() => {
    tracker.dispose();
    vi.useRealTimers();
  });

  it("sends the page's session, platform, version and device with each event's id and time", () => {
    vi.setSystemTime(1_700_000_000_000);
    tracker.track(click("flag:a"));
    tracker.track({ event: "shop_open", source: "nav" });
    tracker.flush();
    tracker.track(click("flag:b"));
    tracker.flush();

    const [first, second] = bodies();
    expect(first.platform).toBe("web");
    expect(first.device).toBe("desktop");
    expect(first.client_version).toMatch(/^[A-Za-z0-9._+-]{1,32}$/);
    expect(first.session_id).toMatch(UUID_RE);
    expect(second.session_id).toBe(first.session_id);
    expect(first.events).toEqual([
      {
        ...click("flag:a"),
        event_id: expect.stringMatching(UUID_RE),
        client_ts: 1_700_000_000_000,
      },
      {
        event: "shop_open",
        source: "nav",
        event_id: expect.stringMatching(UUID_RE),
        client_ts: 1_700_000_000_000,
      },
    ]);
    const ids = [...first.events, ...second.events].map((e) => e.event_id);
    expect(new Set(ids).size).toBe(3);
  });

  it("flushes every 30s", () => {
    tracker.track(click("flag:a"));
    vi.advanceTimersByTime(29_999);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("splits batches over 50, the API's limit", () => {
    for (let i = 0; i < 120; i++) tracker.track(click(`flag:${i}`));
    tracker.flush();
    expect(bodies().map((b) => b.events.length)).toEqual([50, 50, 20]);
  });

  it("flushes once on pagehide", () => {
    tracker.track(click("flag:a"));
    window.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("flushes when the page becomes hidden", () => {
    tracker.track(click("flag:a"));
    try {
      Object.defineProperty(document, "visibilityState", {
        value: "hidden",
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
    }
  });

  it("runs onHide listeners before the hide flush, so their events go with it", () => {
    tracker.onHide(() => tracker.track({ event: "session_end", seconds: 7 }));
    window.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(bodies()[0].events).toEqual([
      expect.objectContaining({ event: "session_end", seconds: 7 }),
    ]);
  });

  it("stops running an onHide listener once it is removed", () => {
    const fn = vi.fn();
    tracker.onHide(fn)();
    window.dispatchEvent(new Event("pagehide"));
    expect(fn).not.toHaveBeenCalled();
  });

  it("no send when empty", () => {
    tracker.flush();
    vi.advanceTimersByTime(60_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a failed batch once more with the next one, then drops it", async () => {
    send.mockResolvedValueOnce("retry");
    tracker.track(click("flag:a"));
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    const [first] = bodies();

    send.mockResolvedValueOnce("retry");
    tracker.track(click("flag:b"));
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    const second = bodies()[1];
    // The same events, ids and all, so the API stores them once if the
    // first request did arrive.
    expect(second.events[0]).toEqual(first.events[0]);
    expect(itemsSent(second)).toEqual(["flag:a", "flag:b"]);

    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    // flag:a has had its second try; flag:b gets its own.
    expect(itemsSent(bodies()[2])).toEqual(["flag:b"]);
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("never resends a batch the API refused", async () => {
    send.mockResolvedValueOnce("drop");
    tracker.track(click("flag:a"));
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

function jwt(): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    jti: "j",
    sub: uuidToBase64url("123e4567-e89b-12d3-a456-426614174000"),
    iat: now,
    iss: getApiBase(),
    aud: "localhost",
    exp: now + 3600,
  };
  return [
    base64url.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64url.encode(JSON.stringify(payload)),
    base64url.encode("sig"),
  ].join(".");
}

describe("EventTracker, events about the account", () => {
  const A = "123e4567-e89b-12d3-a456-426614174000";
  const B = "223e4567-e89b-12d3-a456-426614174000";
  let send: ReturnType<
    typeof vi.fn<(b: EventsBody, auth: string) => Promise<SendResult>>
  >;
  // What the page holds: the signed-in account, the token a flush would send
  // ("" while it is about to expire), and whether no one is, for sure.
  let account: string | null;
  let auth: string;
  let signedOut: boolean;
  let tracker: EventTracker;
  const cta: AnalyticsEvent = {
    event: "editor_cta_click",
    placement: "lobby_map",
    variant: "deluxe_store",
  };
  const sent = () =>
    send.mock.calls.map(([body, token]) => [
      token === "" ? null : token,
      body.events.map((e) => e.event),
    ]);
  const signIn = (sub: string | null) => {
    account = sub;
    auth = sub === null ? "" : `Bearer ${token(sub)}`;
    signedOut = sub === null;
  };
  // A renewal that went unanswered: the token is gone, the session isn't.
  const dropToken = () => {
    account = null;
    auth = "";
    signedOut = false;
  };
  // Only its subject is read here.
  const token = (sub: string) =>
    [
      base64url.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
      base64url.encode(JSON.stringify({ sub: uuidToBase64url(sub) })),
      base64url.encode("sig"),
    ].join(".");

  beforeEach(() => {
    vi.useFakeTimers();
    send = vi.fn(async () => "ok" as const);
    signIn(A);
    tracker = new EventTracker({
      send,
      auth: () => auth,
      account: () => account,
      signedOut: () => signedOut,
    });
  });
  afterEach(() => {
    tracker.dispose();
    vi.useRealTimers();
  });

  it("sends them with the token of the account they were tracked for", () => {
    tracker.track(cta);
    tracker.flush();
    expect(sent()).toEqual([[auth, ["editor_cta_click"]]]);
  });

  it("drops them once that account signed out, and keeps the rest", () => {
    tracker.track(cta);
    tracker.track(click("flag:a"));
    signIn(null);
    tracker.flush();
    expect(sent()).toEqual([[null, ["item_click"]]]);
  });

  it("drops them when another account signed in, either way round", () => {
    tracker.track(cta);
    signIn(B);
    tracker.flush();
    signIn(null);
    tracker.track(cta);
    signIn(B);
    tracker.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("holds them while the account's token is about to expire", () => {
    tracker.track(cta);
    auth = "";
    tracker.flush();
    expect(send).not.toHaveBeenCalled();
    signIn(A);
    tracker.flush();
    expect(sent()).toEqual([[auth, ["editor_cta_click"]]]);
  });

  it("holds them while a renewal goes unanswered", () => {
    tracker.track(cta);
    dropToken();
    tracker.flush();
    expect(send).not.toHaveBeenCalled();
    signIn(A);
    tracker.flush();
    expect(sent()).toEqual([[auth, ["editor_cta_click"]]]);
  });

  it("counts one tracked during an unanswered renewal as the account last seen", () => {
    tracker.track(cta);
    dropToken();
    tracker.track(cta);
    signIn(A);
    tracker.flush();
    expect(sent()).toEqual([[auth, ["editor_cta_click", "editor_cta_click"]]]);
  });

  it("drops it when the renewal comes back as another account", () => {
    tracker.track(cta);
    dropToken();
    tracker.track(cta);
    tracker.flush();
    signIn(B);
    tracker.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends one tracked with no account ever seen with no token", () => {
    signIn(null);
    tracker.track(click("flag:a"));
    dropToken();
    tracker.track(cta);
    tracker.flush();
    expect(sent()).toEqual([[null, ["item_click", "editor_cta_click"]]]);
  });

  it("stops waiting for a token that never comes back", () => {
    tracker.track(cta);
    dropToken();
    for (let i = 0; i < 10; i++) tracker.flush();
    tracker.flush();
    signIn(A);
    tracker.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("still sends one that waited less than that", () => {
    tracker.track(cta);
    dropToken();
    for (let i = 0; i < 10; i++) tracker.flush();
    signIn(A);
    tracker.flush();
    expect(sent()).toEqual([[auth, ["editor_cta_click"]]]);
  });

  it("checks a retried one again", async () => {
    send.mockResolvedValueOnce("retry");
    tracker.track(cta);
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    signIn(B);
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends a signed-out player's with no token", () => {
    signIn(null);
    tracker.track(cta);
    tracker.flush();
    expect(sent()).toEqual([[null, ["editor_cta_click"]]]);
  });
});

describe("sendEvents and peekAuthHeader", () => {
  const body: EventsBody = {
    platform: "web",
    client_version: "v0.1.0",
    device: "desktop",
    session_id: "123e4567-e89b-42d3-a456-426614174000",
    events: [
      {
        ...click("flag:a"),
        event_id: "223e4567-e89b-42d3-a456-426614174000",
        client_ts: 1,
      },
    ],
  };

  beforeEach(() => {
    localStorage.clear();
    (window as unknown as { BOOTSTRAP_CONFIG: unknown }).BOOTSTRAP_CONFIG = {
      gameEnv: "dev",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "localhost",
      instanceId: "test",
      gitCommit: "test",
    };
    ClientEnv.reset();
  });
  afterEach(() => {
    clearLocalSession();
    vi.unstubAllGlobals();
    delete (window as unknown as { BOOTSTRAP_CONFIG?: unknown })
      .BOOTSTRAP_CONFIG;
    ClientEnv.reset();
    localStorage.clear();
  });

  it("calls fetch synchronously, keepalive, without Authorization when signed out", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(peekAuthHeader()).toBe("");
    const result = sendEvents(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${getApiBase()}/events`);
    expect(init.keepalive).toBe(true);
    expect(init.method).toBe("POST");
    expect(
      (init.headers as Record<string, string>).Authorization,
    ).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual(body);
    await expect(result).resolves.toBe("ok");
  });

  it("sends the cached token and makes no refresh call", async () => {
    const token = jwt();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        json: async () => ({ jwt: token, expiresIn: 3600 }),
      })),
    );
    await userAuth();
    const fetchMock = vi.fn(async () => ({ ok: true, status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(peekAuthHeader()).toBe(`Bearer ${token}`);
    void sendEvents(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (
      fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${token}`,
    );
  });

  it("keeps the token until 30 seconds before it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const token = jwt();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          status: 200,
          json: async () => ({ jwt: token, expiresIn: 3600 }),
        })),
      );
      await userAuth();
      vi.advanceTimersByTime((3600 - 120) * 1000);
      expect(peekAuthHeader()).toBe(`Bearer ${token}`);
      vi.advanceTimersByTime(100 * 1000);
      expect(peekAuthHeader()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [503, "retry"],
    [429, "retry"],
    [400, "drop"],
  ] as const)("answers %i with %s", async (status, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status })),
    );
    await expect(sendEvents(body)).resolves.toBe(expected);
  });

  it("retries after a rejected fetch, without throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );
    await expect(sendEvents(body)).resolves.toBe("retry");
  });
});

describe("analyticsPlatform", () => {
  afterEach(() => {
    delete window.openfrontDesktop;
    delete (window as { Capacitor?: unknown }).Capacitor;
  });

  it("is web outside any app shell", () => {
    expect(analyticsPlatform()).toBe("web");
  });

  it("is steam in the Steam shell", () => {
    window.openfrontDesktop = { steam: {} };
    expect(analyticsPlatform()).toBe("steam");
  });

  it("is android in the Android app", () => {
    window.openfrontDesktop = {};
    expect(analyticsPlatform()).toBe("android");
  });

  // The iOS app may define the same shell global as the Android app.
  it("is ios in the iOS app, with or without the shell global", () => {
    (window as { Capacitor?: unknown }).Capacitor = {};
    expect(analyticsPlatform()).toBe("ios");
    window.openfrontDesktop = {};
    expect(analyticsPlatform()).toBe("ios");
  });
});

describe("withClientPlatform", () => {
  afterEach(() => {
    delete window.openfrontDesktop;
  });

  it("adds the platform as the URL's query", () => {
    window.openfrontDesktop = { steam: {} };
    expect(withClientPlatform("https://api.test/shop/purchase")).toBe(
      "https://api.test/shop/purchase?client_platform=steam",
    );
  });

  it("appends to a URL that already has a query", () => {
    expect(withClientPlatform("wss://game.test/w1?x=1")).toBe(
      "wss://game.test/w1?x=1&client_platform=web",
    );
  });
});
