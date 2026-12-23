import { describe, expect, it } from "vitest";
import { analyticsPlatformFromUrl } from "../../src/server/AnalyticsPlatform";

describe("analyticsPlatformFromUrl", () => {
  it("reads client_platform from the query", () => {
    expect(analyticsPlatformFromUrl("/w0?client_platform=ios")).toBe("ios");
    expect(
      analyticsPlatformFromUrl("/api/game/abc/queue?x=1&client_platform=steam"),
    ).toBe("steam");
  });

  it("is undefined when missing or not a known platform", () => {
    expect(analyticsPlatformFromUrl(undefined)).toBeUndefined();
    expect(analyticsPlatformFromUrl("/w0")).toBeUndefined();
    expect(
      analyticsPlatformFromUrl("/w0?client_platform=xbox"),
    ).toBeUndefined();
    // The join message's platform list is not this one.
    expect(
      analyticsPlatformFromUrl("/w0?client_platform=poki"),
    ).toBeUndefined();
  });
});
