import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: async () => "Bearer t",
  logOut: vi.fn(),
}));
vi.mock("../../src/client/ClientEnv", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/ClientEnv")>()),
}));

import {
  setStaffTagVisibility,
  STAFF_TAG_SAVE_TIMEOUT_MS,
} from "../../src/client/Api";
import { logOut } from "../../src/client/Auth";
import { ClientEnv } from "../../src/client/ClientEnv";

function response(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("setStaffTagVisibility", () => {
  const fetchSpy = vi.fn();
  beforeEach(() => {
    fetchSpy.mockReset();
    vi.mocked(logOut).mockClear();
    vi.stubGlobal("fetch", fetchSpy);
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "localhost",
      instanceId: "test",
      gitCommit: "test",
    };
    ClientEnv.reset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (window as any).BOOTSTRAP_CONFIG;
    ClientEnv.reset();
  });

  it("PUTs { show } with the auth header and returns the echo", async () => {
    fetchSpy.mockResolvedValue(response(200, { showStaffTag: false }));

    expect(await setStaffTagVisibility(false)).toEqual({
      ok: true,
      showStaffTag: false,
    });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/users\/@me\/staff_tag$/);
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bearer t");
    expect(JSON.parse(init.body)).toEqual({ show: false });
  });

  it("gives up after a bounded time, as a failed save", async () => {
    // The timeout signal, fired by the test instead of after 10 s.
    const timer = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timer.signal);
    fetchSpy.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          );
        }),
    );
    const pending = setStaffTagVisibility(true);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(timeout).toHaveBeenCalledWith(STAFF_TAG_SAVE_TIMEOUT_MS);
    timer.abort();
    expect(await pending).toEqual({ ok: false, code: "failed" });
  });

  it("maps 403 (not staff) to a refused failure: certainly not stored", async () => {
    fetchSpy.mockResolvedValue(response(403, { error: "Forbidden" }));
    expect(await setStaffTagVisibility(true)).toEqual({
      ok: false,
      code: "failed",
      refused: true,
    });
    expect(logOut).not.toHaveBeenCalled();
  });

  it("maps a 5xx to a failure that may have been stored", async () => {
    fetchSpy.mockResolvedValue(response(503, {}));
    expect(await setStaffTagVisibility(true)).toEqual({
      ok: false,
      code: "failed",
    });
  });

  it("maps 401 to logged_out", async () => {
    fetchSpy.mockResolvedValue(response(401, {}));
    expect(await setStaffTagVisibility(true)).toEqual({
      ok: false,
      code: "logged_out",
    });
    expect(logOut).toHaveBeenCalled();
  });

  it("sends nothing once the account it was for is gone", async () => {
    expect(await setStaffTagVisibility(false, () => false)).toEqual({
      ok: false,
      code: "cancelled",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("doesn't sign out an account that replaced the one the 401 was for", async () => {
    fetchSpy.mockResolvedValue(response(401, {}));
    let calls = 0;
    // Still the account when the PUT goes out; another one by the answer.
    const stillWanted = () => ++calls === 1;
    expect(await setStaffTagVisibility(false, stillWanted)).toEqual({
      ok: false,
      code: "cancelled",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(logOut).not.toHaveBeenCalled();
  });

  it("maps a malformed answer to failed", async () => {
    fetchSpy.mockResolvedValue(response(200, { hidden: true }));
    expect(await setStaffTagVisibility(true)).toEqual({
      ok: false,
      code: "failed",
    });
  });
});
