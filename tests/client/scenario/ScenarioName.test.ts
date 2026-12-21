import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

import {
  publishedScenarioName,
  scenarioThumbnailUrl,
} from "../../../src/client/scenario/ScenarioName";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ScenarioName", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("fetches a scenario's name once, and again a while after a failure", async () => {
    vi.useFakeTimers();
    const onLoaded = vi.fn();
    fetchMock.mockResolvedValueOnce(json({ reason: "down" }, 503));
    expect(publishedScenarioName("Retry123", onLoaded)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(publishedScenarioName("Retry123", onLoaded)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.test/scenarios/Retry123",
    );

    await vi.advanceTimersByTimeAsync(30_000);
    fetchMock.mockResolvedValueOnce(json({ id: "Retry123", name: "Islands" }));
    expect(publishedScenarioName("Retry123", onLoaded)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(publishedScenarioName("Retry123", onLoaded)).toBe("Islands");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("names the thumbnail's URL", () => {
    expect(scenarioThumbnailUrl("Scen1234", 3)).toBe(
      "https://api.test/scenarios/Scen1234/versions/3/thumbnail",
    );
  });
});
