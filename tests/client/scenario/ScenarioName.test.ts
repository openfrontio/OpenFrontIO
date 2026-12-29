import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/Api", () => ({
  getApiBase: vi.fn(() => "https://api.test"),
}));

import {
  publishedScenarioAuthor,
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

  it("asks again after a while, showing what it had meanwhile", async () => {
    vi.useFakeTimers();
    const onLoaded = vi.fn();
    fetchMock.mockResolvedValueOnce(
      json({ id: "Stale123", name: "Islands", author: "Volt.0042" }),
    );
    publishedScenarioName("Stale123", onLoaded);
    await vi.advanceTimersByTimeAsync(0);
    expect(publishedScenarioAuthor("Stale123")).toBe("Volt.0042");

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(publishedScenarioName("Stale123", onLoaded)).toBe("Islands");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    fetchMock.mockResolvedValueOnce(json({ id: "Stale123", name: "Atolls" }));
    expect(publishedScenarioName("Stale123", onLoaded)).toBe("Islands");
    expect(publishedScenarioName("Stale123", onLoaded)).toBe("Islands");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(publishedScenarioName("Stale123", onLoaded)).toBe("Atolls");
    // The API no longer names an author: no credit.
    expect(publishedScenarioAuthor("Stale123")).toBeUndefined();
    expect(onLoaded).toHaveBeenCalledTimes(2);
  });

  it("stops naming and crediting a scenario taken down", async () => {
    vi.useFakeTimers();
    const onLoaded = vi.fn();
    fetchMock.mockResolvedValueOnce(
      json({ id: "Gone1234", name: "Islands", author: "Volt.0042" }),
    );
    publishedScenarioName("Gone1234", onLoaded);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fetchMock.mockResolvedValueOnce(json({ reason: "not_found" }, 404));
    expect(publishedScenarioName("Gone1234", onLoaded)).toBe("Islands");
    await vi.advanceTimersByTimeAsync(0);
    expect(onLoaded).toHaveBeenCalledTimes(2);
    expect(publishedScenarioName("Gone1234", onLoaded)).toBeUndefined();
    expect(publishedScenarioAuthor("Gone1234")).toBeUndefined();
  });

  it("keeps what it had when asking again fails", async () => {
    vi.useFakeTimers();
    const onLoaded = vi.fn();
    fetchMock.mockResolvedValueOnce(
      json({ id: "Down1234", name: "Islands", author: "Volt.0042" }),
    );
    publishedScenarioName("Down1234", onLoaded);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fetchMock.mockResolvedValueOnce(json({ reason: "down" }, 503));
    publishedScenarioName("Down1234", onLoaded);
    await vi.advanceTimersByTimeAsync(0);
    expect(publishedScenarioName("Down1234", onLoaded)).toBe("Islands");
    expect(publishedScenarioAuthor("Down1234")).toBe("Volt.0042");
    expect(onLoaded).toHaveBeenCalledTimes(1);
    // Not again on every render: after another while.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("names the thumbnail's URL", () => {
    expect(scenarioThumbnailUrl("Scen1234", 3)).toBe(
      "https://api.test/scenarios/Scen1234/versions/3/thumbnail",
    );
  });
});
