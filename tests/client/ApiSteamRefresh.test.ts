import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: { jwtAudience: () => "localhost" },
}));
const auth = vi.hoisted(() => ({ logOut: vi.fn(async () => {}) }));
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer t"),
  getPlayToken: vi.fn(async () => null),
  logOut: auth.logOut,
  userAuth: vi.fn(async () => false),
}));

import { refreshSteamEntitlements } from "../../src/client/Api";

const res = (status: number, body: unknown = {}, headers: object = {}) =>
  new Response(JSON.stringify(body), { status, headers: headers as never });

const limited = (retryAfter?: string) =>
  res(429, {}, retryAfter === undefined ? {} : { "Retry-After": retryAfter });

beforeEach(() => {
  process.env.API_DOMAIN = "api.test";
  vi.stubGlobal("fetch", vi.fn());
  vi.spyOn(console, "error").mockImplementation(() => {});
  auth.logOut.mockClear();
});

describe("refreshSteamEntitlements", () => {
  it("posts to the refresh endpoint and returns the answer", async () => {
    vi.mocked(fetch).mockResolvedValue(
      res(200, { answered: true, gained: true, scenarioEditor: true }),
    );
    expect(await refreshSteamEntitlements()).toEqual({
      ok: true,
      answered: true,
      gained: true,
      scenarioEditor: true,
    });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toMatch(/\/users\/@me\/steam\/refresh$/);
    expect(init?.method).toBe("POST");
  });

  it("maps 400 steam_not_linked, and any other 400 to failed", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      res(400, { reason: "steam_not_linked" }),
    );
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "steam_not_linked",
    });
    vi.mocked(fetch).mockResolvedValueOnce(res(400, { reason: "other" }));
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "failed",
    });
  });

  it("logs out on 401", async () => {
    vi.mocked(fetch).mockResolvedValue(res(401));
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "unauthorized",
    });
    expect(auth.logOut).toHaveBeenCalledTimes(1);
  });

  it("fails on a bad body, a server error and a network error", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(res(200, { answered: "yes" }));
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "failed",
    });
    vi.mocked(fetch).mockResolvedValueOnce(res(500));
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "failed",
    });
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    expect(await refreshSteamEntitlements()).toEqual({
      ok: false,
      code: "failed",
    });
  });

  describe("429 Retry-After", () => {
    const seconds = async (header?: string) => {
      vi.mocked(fetch).mockResolvedValueOnce(limited(header));
      const result = await refreshSteamEntitlements();
      expect(result).toMatchObject({ ok: false, code: "rate_limited" });
      return (result as { retryAfterSeconds: number }).retryAfterSeconds;
    };

    it("returns a numeric header", async () => {
      expect(await seconds("45")).toBe(45);
    });

    it("rounds a fraction up", async () => {
      expect(await seconds("1.2")).toBe(2);
    });

    it("falls back to 120 when missing or unparseable", async () => {
      expect(await seconds()).toBe(120);
      expect(await seconds("soon")).toBe(120);
      expect(await seconds("")).toBe(120);
      expect(await seconds("Infinity")).toBe(120);
    });

    it("never yields zero or less: those fall back to 120", async () => {
      expect(await seconds("0")).toBe(120);
      expect(await seconds("-5")).toBe(120);
      expect(await seconds("NaN")).toBe(120);
    });

    it("caps an enormous value, which setTimeout couldn't hold", async () => {
      expect(await seconds("99999999999")).toBe(3600);
    });
  });
});
