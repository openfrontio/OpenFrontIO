import { uuidToBase64url } from "@openfront/shared/Base64";
import { base64url } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const portal = vi.hoisted(() => ({
  name: vi.fn((): "crazygames" | "poki" | "viverse" | null => null),
  getUserToken: vi.fn(async (): Promise<string | null> => null),
}));
const tracking = vi.hoisted(() => ({ trackGuestSignedIn: vi.fn() }));

vi.mock("../../src/client/UserSettings", () => ({
  UserSettings: { setPlayerId: vi.fn() },
}));
vi.mock("../../src/client/SteamSDK", () => ({
  steamSDK: { isOnSteam: () => false },
}));
vi.mock("../../src/client/GamePortal", () => ({ gamePortal: portal }));
vi.mock("../../src/client/tracking/LoginTracking", async (original) => ({
  ...(await original<
    typeof import("../../src/client/tracking/LoginTracking")
  >()),
  trackGuestSignedIn: tracking.trackGuestSignedIn,
}));

const {
  clearLocalSession,
  PUBLIC_ID_CACHE_PREFIX,
  reauthAfterPortalChange,
  rememberPublicId,
  userAuth,
} = await import("../../src/client/Auth");
const { getApiBase } = await import("../../src/client/ApiBase");
const { ClientEnv } = await import("../../src/client/ClientEnv");

const KEY = "portal_guest_token";
const SUB_KEY = "portal_guest_sub";
const GUEST = "123e4567-e89b-12d3-a456-426614174000";
const ACCOUNT = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

// Unsigned: nothing on this path verifies a signature.
function jwtFor(uuid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    jti: `jti-${uuid}`,
    sub: uuidToBase64url(uuid),
    iat: now,
    iss: getApiBase(),
    aud: "localhost",
    exp: now + 3600,
  };
  return [
    base64url.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64url.encode(JSON.stringify(payload)),
    base64url.encode("signature"),
  ].join(".");
}

type Reply = { status: number; body?: object };
const reply = ({ status, body = {} }: Reply) => ({
  status,
  json: async () => body,
});

// A portal guest keeps their account across page loads with a token in
// localStorage, sent in the /auth/refresh body: the cross-site iframe never
// gets the refresh cookie.
describe("portal guest refresh", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const answer = (...replies: Reply[]) => {
    for (const r of replies) fetchMock.mockResolvedValueOnce(reply(r));
  };
  const body = (call: number) =>
    JSON.parse(fetchMock.mock.calls[call][1].body as string);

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
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    portal.name.mockReturnValue("crazygames");
  });

  afterEach(() => {
    clearLocalSession();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    tracking.trackGuestSignedIn.mockReset();
    portal.name.mockReset().mockReturnValue(null);
    portal.getUserToken.mockReset().mockResolvedValue(null);
    delete (window as unknown as { BOOTSTRAP_CONFIG?: unknown })
      .BOOTSTRAP_CONFIG;
    ClientEnv.reset();
    localStorage.clear();
  });

  it("a new guest asks for a token and keeps the one it gets", async () => {
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "first" },
    });
    expect(await userAuth()).not.toBe(false);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${getApiBase()}/auth/refresh`);
    expect(body(0)).toEqual({ portal: true });
    expect(init.credentials).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBe("first");
    expect(localStorage.getItem(SUB_KEY)).toBe(uuidToBase64url(GUEST));
  });

  it("a returning guest sends its token and keeps the replacement", async () => {
    localStorage.setItem(KEY, "first");
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "second" },
    });
    expect(await userAuth()).not.toBe(false);
    expect(body(0)).toEqual({ portal: true, guestToken: "first" });
    expect(localStorage.getItem(KEY)).toBe("second");
  });

  it("a refused token is dropped and a new guest started", async () => {
    localStorage.setItem(KEY, "stale");
    answer(
      { status: 401 },
      {
        status: 200,
        body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "fresh" },
      },
    );
    expect(await userAuth()).not.toBe(false);
    expect(body(0)).toEqual({ portal: true, guestToken: "stale" });
    expect(body(1)).toEqual({ portal: true });
    expect(localStorage.getItem(KEY)).toBe("fresh");
  });

  it.each([500, 503, 429])("keeps the token through a %i", async (status) => {
    localStorage.setItem(KEY, "first");
    answer({ status });
    expect(await userAuth()).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(localStorage.getItem(KEY)).toBe("first");
  });

  it("an API without portal guests: nothing stored, as before", async () => {
    answer({ status: 200, body: { jwt: jwtFor(GUEST), expiresIn: 900 } });
    expect(await userAuth()).not.toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("a portal sign-in drops the guest token", async () => {
    localStorage.setItem(KEY, "first");
    localStorage.setItem(SUB_KEY, uuidToBase64url(GUEST));
    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await userAuth()).not.toBe(false);
    expect(fetchMock.mock.calls[0][0]).toBe(`${getApiBase()}/auth/crazygames`);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();
  });

  it("a sign-in on a fresh page records the guest it leaves behind", async () => {
    // VIVERSE reloads the page to sign in: nothing in memory, only storage.
    portal.name.mockReturnValue("viverse");
    localStorage.setItem(KEY, "first");
    localStorage.setItem(SUB_KEY, uuidToBase64url(GUEST));
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await userAuth()).not.toBe(false);
    expect(fetchMock.mock.calls[0][0]).toBe(`${getApiBase()}/auth/viverse`);
    expect(tracking.trackGuestSignedIn).toHaveBeenCalledExactlyOnceWith(
      "GuestPub1",
      "viverse",
    );
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();
  });

  it("a sign-in with no guest token records nothing", async () => {
    localStorage.setItem(SUB_KEY, uuidToBase64url(GUEST));
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await userAuth()).not.toBe(false);
    expect(tracking.trackGuestSignedIn).not.toHaveBeenCalled();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();
  });

  it("signing in from a guest records the guest left behind", async () => {
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "first" },
    });
    await userAuth();

    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await reauthAfterPortalChange()).not.toBe(false);
    expect(tracking.trackGuestSignedIn).toHaveBeenCalledExactlyOnceWith(
      "GuestPub1",
      "crazygames",
    );
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();
  });

  it("with storage blocked, an in-place sign-in still records the guest", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "first" },
    });
    await userAuth();
    rememberPublicId(GUEST, "GuestPub1"); // as /users/@me does

    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await reauthAfterPortalChange()).not.toBe(false);
    expect(tracking.trackGuestSignedIn).toHaveBeenCalledExactlyOnceWith(
      "GuestPub1",
      "crazygames",
    );

    // Consumed: the next renewal of the portal session records nothing.
    clearLocalSession();
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    await userAuth();
    expect(tracking.trackGuestSignedIn).toHaveBeenCalledOnce();
  });

  it("a guest refresh doesn't write back a token a sign-in consumed", async () => {
    localStorage.setItem(KEY, "first");
    localStorage.setItem(SUB_KEY, uuidToBase64url(GUEST));
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    let release!: (r: ReturnType<typeof reply>) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (release = r)));
    const refresh = userAuth();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    // Another tab signs in meanwhile and consumes the guest's keys.
    localStorage.removeItem(KEY);
    localStorage.removeItem(SUB_KEY);
    release(
      reply({
        status: 200,
        body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "second" },
      }),
    );
    expect(await refresh).not.toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();

    // So this tab's own sign-in doesn't record the guest a second time.
    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await reauthAfterPortalChange()).not.toBe(false);
    expect(tracking.trackGuestSignedIn).not.toHaveBeenCalled();
  });

  it("without the lock, the newest replacement wins", async () => {
    localStorage.setItem(KEY, "first");
    let release!: (r: ReturnType<typeof reply>) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (release = r)));
    const refresh = userAuth();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    // Another tab, with no lock to wait on, rotated "first" meanwhile; the
    // server then answered this tab's "first" with a newer replacement.
    localStorage.setItem(KEY, "second");
    release(
      reply({
        status: 200,
        body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "third" },
      }),
    );
    expect(await refresh).not.toBe(false);
    expect(localStorage.getItem(KEY)).toBe("third");
  });

  it("a sign-in retried after a 503 records the guest once", async () => {
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "first" },
    });
    await userAuth();

    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 503 });
    expect(await reauthAfterPortalChange()).toBe(false);
    expect(tracking.trackGuestSignedIn).not.toHaveBeenCalled();

    answer({ status: 200, body: { jwt: jwtFor(ACCOUNT), expiresIn: 900 } });
    expect(await userAuth()).not.toBe(false);
    expect(tracking.trackGuestSignedIn).toHaveBeenCalledExactlyOnceWith(
      "GuestPub1",
      "crazygames",
    );
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(SUB_KEY)).toBeNull();
  });

  it("a sign-in that fails records nothing", async () => {
    localStorage.setItem(PUBLIC_ID_CACHE_PREFIX + GUEST, "GuestPub1");
    answer({
      status: 200,
      body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "first" },
    });
    await userAuth();

    portal.getUserToken.mockResolvedValue("portal-token");
    answer({ status: 401 });
    expect(await reauthAfterPortalChange()).toBe(false);
    expect(tracking.trackGuestSignedIn).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe("first");
    expect(localStorage.getItem(SUB_KEY)).toBe(uuidToBase64url(GUEST));
  });

  it("refreshes without the tab lock when the lock is refused", async () => {
    const request = vi.fn(async () => {
      throw new DOMException("opaque origin", "SecurityError");
    });
    Object.defineProperty(navigator, "locks", {
      value: { request },
      configurable: true,
    });
    try {
      localStorage.setItem(KEY, "first");
      answer({
        status: 200,
        body: { jwt: jwtFor(GUEST), expiresIn: 900, guestToken: "second" },
      });
      expect(await userAuth()).not.toBe(false);
      expect(request).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(localStorage.getItem(KEY)).toBe("second");
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it("off a portal, /auth/refresh is the cookie refresh, unchanged", async () => {
    portal.name.mockReturnValue(null);
    localStorage.setItem(KEY, "first");
    answer({ status: 200, body: { jwt: jwtFor(GUEST), expiresIn: 900 } });
    await userAuth();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${getApiBase()}/auth/refresh`);
    expect(init.body).toBeUndefined();
    expect(init.credentials).toBe("include");
  });
});
