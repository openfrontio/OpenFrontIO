import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: { jwtAudience: () => "localhost" },
}));

// fetchPlayerLeaderboard is unauthenticated; Auth is only mocked because
// Api.ts imports it at module scope.
vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => ""),
  getPlayToken: vi.fn(async () => null),
  logOut: vi.fn(async () => {}),
  userAuth: vi.fn(async () => false),
}));

import { fetchPlayerLeaderboard } from "../../src/client/Api";

const entry = (rank: number) => ({
  rank,
  elo: 1500,
  peakElo: 1600,
  wins: 10,
  losses: 5,
  total: 15,
  public_id: `player-${rank}`,
  accountUsername: "alpha.0001",
});

const res = (body: unknown, ok = true, status = 200) => ({
  ok,
  status,
  statusText: ok ? "OK" : "Error",
  json: async () => body,
});

beforeEach(() => {
  // Short-circuits getApiBase before it reads localStorage.
  process.env.API_DOMAIN = "api.test";
  vi.stubGlobal("fetch", vi.fn());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("fetchPlayerLeaderboard", () => {
  it("returns the parsed page", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res({ "1v1": [entry(1)], "2v2": [] }),
    );

    const result = await fetchPlayerLeaderboard(1);
    expect(result).not.toBe(false);
    expect(result).not.toBe("reached_limit");
    expect((result as { "1v1": unknown[] })["1v1"]).toHaveLength(1);
  });

  it("keeps an FFA entry's uncertainty and tier", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res({
        "1v1": [],
        "2v2": [],
        ffa: [{ ...entry(1), uncertainty: 61.2, tier: "Diamond II" }],
      }),
    );

    const result = (await fetchPlayerLeaderboard(1)) as { ffa: unknown[] };
    expect(result.ffa[0]).toMatchObject({
      uncertainty: 61.2,
      tier: "Diamond II",
    });
  });

  it("keeps the FFA season", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res({
        "1v1": [entry(1)],
        ffaSeason: { number: 1, startDate: "2026-11-09" },
      }),
    );

    const result = await fetchPlayerLeaderboard(1);

    expect(result).toMatchObject({
      ffaSeason: { number: 1, startDate: "2026-11-09" },
    });
  });

  it("keeps the 1v1/2v2 season beside it, and drops only a malformed one", async () => {
    const ffaSeason = { number: 1, startDate: "2026-11-09" };
    const rankedSeason = {
      number: 2,
      startDate: "2026-12-22",
      endDate: "2027-03-21",
    };
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(
        res({ "1v1": [entry(1)], ffaSeason, rankedSeason }),
      )
      .mockResolvedValueOnce(
        res({
          "1v1": [entry(1)],
          ffaSeason,
          rankedSeason: { ...rankedSeason, startDate: "soon" },
        }),
      );

    expect(await fetchPlayerLeaderboard(1)).toMatchObject({
      ffaSeason,
      rankedSeason,
    });
    const bad = await fetchPlayerLeaderboard(1);
    if (bad === false || bad === "reached_limit") {
      throw new Error("expected a parsed page");
    }
    expect(bad.ffaSeason).toEqual(ffaSeason);
    expect(bad.rankedSeason).toBeUndefined();
  });

  it("keeps a season's end date, and accepts one with none", async () => {
    for (const endDate of ["2026-12-20", null]) {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        res({
          "1v1": [entry(1)],
          ffaSeason: { number: 1, startDate: "2026-11-09", endDate },
        }),
      );

      const result = await fetchPlayerLeaderboard(1);

      expect(result).toMatchObject({ ffaSeason: { endDate } });
    }
  });

  it("drops a season with a malformed end date, and keeps the page", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res({
        "1v1": [entry(1)],
        ffaSeason: { number: 1, startDate: "2026-11-09", endDate: "soon" },
      }),
    );

    const result = await fetchPlayerLeaderboard(1);

    if (result === false || result === "reached_limit") {
      throw new Error("expected a parsed page");
    }
    expect(result.ffaSeason).toBeUndefined();
    expect(result["1v1"]).toHaveLength(1);
  });

  it("drops a season with a malformed date, and keeps the page", async () => {
    for (const startDate of ["soon", "2026-13-45", ""]) {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        res({ "1v1": [entry(1)], ffaSeason: { number: 1, startDate } }),
      );

      const result = await fetchPlayerLeaderboard(1);

      if (result === false || result === "reached_limit") {
        throw new Error("expected a parsed page");
      }
      expect(result.ffaSeason).toBeUndefined();
      expect(result["1v1"]).toHaveLength(1);
    }
  });

  it("requests the page it was asked for", async () => {
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(res({ "1v1": [], "2v2": [] }));

    await fetchPlayerLeaderboard(3);
    expect(String(fetchMock.mock.calls[0][0])).toContain("page=3");
  });

  it("reports a page past the end as reached_limit", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res(
        { error: "Bad request", message: "Page must be between 1 and 2" },
        false,
        400,
      ),
    );

    expect(await fetchPlayerLeaderboard(3)).toBe("reached_limit");
  });

  // The bounds are open so a dynamic page cap keeps matching.
  it("accepts any numeric bounds in the message", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res(
        { error: "Bad request", message: "Page must be between 1 and 137" },
        false,
        400,
      ),
    );

    expect(await fetchPlayerLeaderboard(200)).toBe("reached_limit");
  });

  // Anything looser than the exact page-bounds wording would hide real errors.
  it.each([
    ["a 500", res({}, false, 500)],
    ["a 400 with no message", res({ error: "Bad request" }, false, 400)],
    [
      "an unrelated 400 mentioning a page",
      res(
        { error: "Bad request", message: "Invalid page parameter" },
        false,
        400,
      ),
    ],
    [
      "a 400 with a non-string message",
      res({ error: "Bad request", message: { page: 3 } }, false, 400),
    ],
    [
      "a 400 that only embeds the bounds phrase",
      res(
        {
          error: "Bad request",
          message: "Upstream rejected the query: Page must be between 1 and 2",
        },
        false,
        400,
      ),
    ],
    [
      "a 400 with the phrase but no bounds",
      res(
        { error: "Bad request", message: "Page must be between" },
        false,
        400,
      ),
    ],
  ])("returns false for %s", async (_label, response) => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(response);
    expect(await fetchPlayerLeaderboard(3)).toBe(false);
  });

  it("returns false when the error body is not JSON", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    });

    expect(await fetchPlayerLeaderboard(3)).toBe(false);
  });

  it("returns false when the payload fails validation", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      res({ "1v1": [{ rank: "first" }] }),
    );

    expect(await fetchPlayerLeaderboard(1)).toBe(false);
  });

  it("returns false when the request throws", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new TypeError("network down"),
    );

    expect(await fetchPlayerLeaderboard(1)).toBe(false);
  });
});
