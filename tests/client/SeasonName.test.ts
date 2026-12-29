import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

import {
  seasonName,
  seasonShortName,
} from "../../src/client/components/SeasonName";

describe("seasonName", () => {
  it("names the 1v1/2v2 API season 1 the Beta season", () => {
    expect(seasonName("1v1", 1)).toBe("season_names.beta");
    expect(seasonName("2v2", 1)).toBe("season_names.beta");
  });

  it("numbers later 1v1/2v2 seasons one lower than the API", () => {
    expect(seasonName("1v1", 2)).toBe('season_names.season:{"n":1}');
    expect(seasonName("2v2", 3)).toBe('season_names.season:{"n":2}');
  });

  it("leaves FFA seasons on the API's numbers", () => {
    expect(seasonName("ffa", 1)).toBe('season_names.season:{"n":1}');
    expect(seasonName("ffa", 2)).toBe('season_names.season:{"n":2}');
  });
});

describe("seasonShortName", () => {
  it("shortens the Beta season and numbered seasons the same way", () => {
    expect(seasonShortName("1v1", 1)).toBe("season_names.beta_short");
    expect(seasonShortName("2v2", 2)).toBe('season_names.season_short:{"n":1}');
    expect(seasonShortName("ffa", 1)).toBe('season_names.season_short:{"n":1}');
  });
});
