import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/ClientEnv", () => ({
  ClientEnv: { jwtAudience: () => "localhost" },
}));

vi.mock("../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => ""),
  getPlayToken: vi.fn(async () => null),
  logOut: vi.fn(async () => {}),
  userAuth: vi.fn(async () => false),
}));

import { fetchRankedSeason, fetchSeasonStandings } from "../../src/client/Api";

const res = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

beforeEach(() => {
  process.env.API_DOMAIN = "api.test";
  vi.stubGlobal("fetch", vi.fn());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("fetchSeasonStandings", () => {
  it("reads a season the API has not frozen (404) as one with no standings", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      res({ error: "Not found" }, 404) as any,
    );
    expect(await fetchSeasonStandings(1, "2v2")).toEqual({
      season: 1,
      ladder: "2v2",
      entries: [],
    });
  });

  it("is null when the request fails", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(res({}, 500) as any);
    expect(await fetchSeasonStandings(1, "1v1")).toBeNull();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    expect(await fetchSeasonStandings(1, "1v1")).toBeNull();
  });
});

describe("fetchRankedSeason", () => {
  it("reads the 1v1/2v2 schedule and picks the season running today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const seasons = [
      { number: 1, startDate: "2026-11-09", endDate: "2026-12-21" },
      { number: 2, startDate: "2026-12-22", endDate: "2027-03-21" },
    ];
    vi.mocked(fetch).mockResolvedValue(res({ seasons }) as any);
    expect(await fetchRankedSeason()).toEqual(seasons[1]);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toMatch(
      /\/public\/ranked\/seasons$/,
    );
    vi.setSystemTime(new Date("2026-12-21T23:59:00Z"));
    expect(await fetchRankedSeason()).toEqual(seasons[0]);
    vi.setSystemTime(new Date("2027-03-22T00:01:00Z"));
    expect(await fetchRankedSeason()).toBeNull();
    vi.useRealTimers();
  });
});
