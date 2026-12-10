import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_END_RETRIES,
  CatalogEndRefetch,
} from "../../src/client/CatalogEndRefetch";

// The refetch loop's per-period bookkeeping: a period that joins a running
// loop gets its own tries, and an automatic start never revives a period
// that already gave up.

function host(options: { done?: () => boolean } = {}) {
  const load = vi.fn(async () => undefined);
  return {
    load,
    done: vi.fn(options.done ?? (() => false)),
    redraw: vi.fn(),
  };
}

describe("CatalogEndRefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("a period joining a loop on its last tries gets its own attempts", async () => {
    const h = host();
    const refetch = new CatalogEndRefetch(h);
    refetch.start(["day"], false);
    // Run the loop up to its last try.
    for (let i = 0; i < CATALOG_END_RETRIES - 1; i++) {
      await vi.advanceTimersToNextTimerAsync();
    }
    expect(h.load).toHaveBeenCalledTimes(CATALOG_END_RETRIES);
    expect(refetch.state("day")).toBe("running");

    // The swap lands as the loop waits for its last try.
    refetch.start(["swap"], true);
    await vi.advanceTimersToNextTimerAsync();
    expect(h.load).toHaveBeenCalledTimes(CATALOG_END_RETRIES + 1);
    // The first period is out of tries; the swap keeps the loop going.
    expect(refetch.state("day")).toBe("finished");
    expect(refetch.state("swap")).toBe("running");
    expect(refetch.busy).toBe(true);

    for (let i = 0; i < CATALOG_END_RETRIES; i++) {
      await vi.advanceTimersToNextTimerAsync();
    }
    // The swap had a first attempt and all its retries.
    expect(h.load).toHaveBeenCalledTimes(2 * CATALOG_END_RETRIES + 1);
    expect(refetch.state("swap")).toBe("finished");
    expect(refetch.busy).toBe(false);
  });

  it("periods joining before the first attempt share it", async () => {
    const h = host();
    const refetch = new CatalogEndRefetch(h);
    refetch.start(["a"], true);
    refetch.start(["b"], true);
    for (let i = 0; i <= CATALOG_END_RETRIES; i++) {
      await vi.advanceTimersToNextTimerAsync();
    }
    expect(h.load).toHaveBeenCalledTimes(CATALOG_END_RETRIES + 1);
    expect(refetch.state("a")).toBe("finished");
    expect(refetch.state("b")).toBe("finished");
    expect(refetch.busy).toBe(false);
  });

  it("another end never revives a period that gave up; its Retry does", async () => {
    let done = false;
    const h = host({ done: () => done });
    const refetch = new CatalogEndRefetch(h);
    refetch.start(["swap"], false);
    for (let i = 0; i <= CATALOG_END_RETRIES; i++) {
      await vi.advanceTimersToNextTimerAsync();
    }
    expect(refetch.state("swap")).toBe("finished");
    const loads = h.load.mock.calls.length;

    // A limited item's window ends later: the loop runs for it, and the
    // swap keeps its section error.
    refetch.start(["swap"], false);
    expect(refetch.state("swap")).toBe("finished");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.load).toHaveBeenCalledTimes(loads + 1);
    done = true;
    await vi.runAllTimersAsync();
    expect(refetch.state("swap")).toBe("finished");

    // The section's Retry runs it again.
    done = false;
    refetch.retry("swap");
    expect(refetch.state("swap")).toBe("running");
  });
});
