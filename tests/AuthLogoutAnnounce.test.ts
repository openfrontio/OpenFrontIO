// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/client/UserSettings", () => ({
  UserSettings: { setPlayerId: vi.fn() },
}));
vi.mock("../src/client/SteamSDK", () => ({
  steamSDK: {
    isOnSteam: () => false,
    getTicket: async () => ({ ok: false, reason: "unavailable" }),
  },
}));
vi.mock("../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: () => false,
    getUserToken: async () => null,
  },
}));

const { clearLocalSession, logOut, reauthAfterPortalChange, userAuth } =
  await import("../src/client/Auth");
const { ClientEnv } = await import("../src/client/ClientEnv");

// Deliberately not userMeResponse: account state lives partly outside that
// event (the nav button's cached profile, window.adsEnabled), so Main answers
// this by running its no-session path, which broadcasts userMeResponse itself.
function listen(): { seen: unknown[]; stop: () => void } {
  const seen: unknown[] = [];
  const listener = (e: Event) => seen.push(e.type);
  document.addEventListener("session-cleared", listener);
  return {
    seen,
    stop: () => document.removeEventListener("session-cleared", listener),
  };
}

// Every logout path — an expired refresh token, a JWT issued for another
// origin, a 401 on any endpoint — runs through clearLocalSession. Consumers
// holding account state can't infer a sign-out otherwise: the calls that fail
// just resolve false, which is also what a network error looks like.
describe("clearLocalSession", () => {
  beforeEach(() => {
    localStorage.clear();
    // getApiBase() reads this.
    (window as unknown as { BOOTSTRAP_CONFIG: unknown }).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "openfront.dev",
      instanceId: "desktop",
      gitCommit: "test",
    };
    ClientEnv.reset();
  });

  afterEach(() => {
    delete (window as unknown as { BOOTSTRAP_CONFIG?: unknown })
      .BOOTSTRAP_CONFIG;
    ClientEnv.reset();
  });

  it("announces the sign-out when a session was in place", async () => {
    // userAuth() with no JWT refreshes, and a 200 from /auth/refresh is what
    // stores one. The token itself is unparseable, so userAuth still resolves
    // false — irrelevant here: the session is established either way, which is
    // what clearLocalSession keys off.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        status: 200,
        json: async () => ({ jwt: "jwt-value", expiresIn: 3600 }),
      })) as unknown as typeof fetch,
    );
    await userAuth();

    const { seen, stop } = listen();
    clearLocalSession();
    stop();

    expect(seen).toEqual(["session-cleared"]);
  });

  it("stays quiet when there was no session to clear", () => {
    const { seen, stop } = listen();
    clearLocalSession();
    stop();

    // Guests clear on every failed refresh; announcing each one would churn
    // every consumer for no change.
    expect(seen).toEqual([]);
  });
});

// A portal account change swaps the session for another account's without a
// sign-out in between. Anything queued for the old account (the card save
// queue) has to hear it before the new token is in place.
describe("reauthAfterPortalChange", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("announces the session change before re-authenticating", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ status: 401, json: async () => ({}) })),
    );
    const seen: string[] = [];
    const listener = (e: Event) => seen.push(e.type);
    document.addEventListener("session-reauth", listener);
    const done = reauthAfterPortalChange();
    // Synchronously: no save may be sent once the old token is dropped.
    expect(seen).toEqual(["session-reauth"]);
    await done.catch(() => {});
    document.removeEventListener("session-reauth", listener);
  });
});

// logOut() clears the local session once its request is done, which can be after
// a portal sign-in has already put a new session in place.
describe("logOut", () => {
  beforeEach(() => {
    localStorage.clear();
    (window as unknown as { BOOTSTRAP_CONFIG: unknown }).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "openfront.dev",
      instanceId: "desktop",
      gitCommit: "test",
    };
    ClientEnv.reset();
  });

  afterEach(() => {
    clearLocalSession();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (window as unknown as { BOOTSTRAP_CONFIG?: unknown })
      .BOOTSTRAP_CONFIG;
    ClientEnv.reset();
  });

  // A token userAuth() accepts: unsigned (the client only decodes it), with the iss
  // and aud of the BOOTSTRAP_CONFIG above. `n` makes each one distinct.
  function jwt(n: number): string {
    const part = (o: object) =>
      Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    return [
      part({ alg: "none", typ: "JWT" }),
      part({
        jti: `jti-${n}`,
        sub: Buffer.alloc(16, n).toString("base64url"),
        iat: now,
        exp: now + 3600,
        iss: "https://api.openfront.dev",
        aud: "openfront.dev",
      }),
      "sig",
    ].join(".");
  }

  // /auth/refresh hands out a new session each call; /auth/logout waits until
  // `answer` is called.
  function api() {
    let answer: () => void = () => {};
    let issued = 0;
    const refreshes = () =>
      fetchMock.mock.calls.filter(([url]) => url.endsWith("/auth/refresh"))
        .length;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/logout")) {
        return new Promise((resolve, reject) => {
          answer = () => resolve({ ok: true, status: 200 });
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          );
        });
      }
      return {
        status: 200,
        json: async () => ({ jwt: jwt(++issued), expiresIn: 3600 }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, refreshes, answer: () => answer() };
  }

  it("clears the session it was asked to end", async () => {
    const { answer } = api();
    await userAuth();
    const { seen, stop } = listen();
    const done = logOut();
    answer();
    expect(await done).toBe(true);
    stop();
    expect(seen).toEqual(["session-cleared"]);
  });

  it("leaves a session a portal sign-in installed while it was in flight", async () => {
    const { answer, refreshes } = api();
    const first = await userAuth();
    expect(first).not.toBe(false);
    const { seen, stop } = listen();
    const done = logOut();
    const replacement = await reauthAfterPortalChange();
    expect(replacement).not.toBe(false);
    if (replacement === false || first === false) return;
    expect(replacement.jwt).not.toBe(first.jwt);
    const refreshesBefore = refreshes();
    answer();
    await done;
    stop();
    expect(seen).toEqual([]);
    const after = await userAuth(false);
    expect(after === false ? null : after.jwt).toBe(replacement.jwt);
    expect(refreshes()).toBe(refreshesBefore);
  });

  it("gives up on a logout request that never answers, and still clears", async () => {
    const timers: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(10_000);
      const c = new AbortController();
      timers.push(c);
      return c.signal;
    });
    const { fetchMock } = api();
    await userAuth();
    const { seen, stop } = listen();
    const done = logOut();
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/auth/logout"),
        expect.anything(),
      ),
    );
    timers.forEach((c) => c.abort());
    expect(await done).toBe(false);
    stop();
    expect(seen).toEqual(["session-cleared"]);
  });
});
