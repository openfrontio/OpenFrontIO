import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "winston";
import { FailOpenPrivilegeChecker } from "../../src/server/Privilege";
import { PrivilegeRefresher } from "../../src/server/PrivilegeRefresher";

vi.mock("../../src/server/Logger", () => ({
  logger: { child: () => ({ error: vi.fn() }) },
}));

const COSMETICS_URL = "https://api.test/cosmetics";
const TAGS_URL = "https://api.test/reserved_clan_tags";

const cosmetics = { patterns: {}, flags: {} };

interface FakeEndpoint {
  // Delay before the response headers arrive.
  headersMs: number;
  // Delay reading the body once json() is called.
  bodyMs: number;
  status?: number;
  body: unknown;
}

function abortError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

// Waits `ms` on the (fake) clock, rejecting if `signal` aborts first, the way
// undici treats a request's signal for both the response and its body.
function waitUnlessAborted<T>(
  ms: number,
  signal: AbortSignal,
  value: () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => resolve(value()), ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(abortError());
    });
  });
}

function stubFetch(endpoints: Record<string, FakeEndpoint>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: { signal: AbortSignal }) => {
      const ep = endpoints[url];
      return waitUnlessAborted(ep.headersMs, init.signal, () => {
        const status = ep.status ?? 200;
        return {
          ok: status >= 200 && status < 300,
          status,
          json: () => waitUnlessAborted(ep.bodyMs, init.signal, () => ep.body),
        };
      });
    }),
  );
}

function makeLog() {
  const child = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const parent = { child: () => child } as unknown as Logger;
  return { parent, child };
}

describe("PrivilegeRefresher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // AbortSignal.timeout runs on Node's own timers; drive it from the fake
    // clock so the test can step through the 5s budget.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(abortError()), ms);
      return controller.signal;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads when a slow reserved_clan_tags would outlast the cosmetics body's budget", async () => {
    // Cosmetics answers at once and its body takes 2s; reserved tags answers
    // at 4s. Reading the cosmetics body only after both responses arrived
    // would end at 6s, past its 5s timeout.
    stubFetch({
      [COSMETICS_URL]: { headersMs: 0, bodyMs: 2000, body: cosmetics },
      [TAGS_URL]: { headersMs: 4000, bodyMs: 0, body: ["abc"] },
    });
    const { parent, child } = makeLog();
    const refresher = new PrivilegeRefresher(
      COSMETICS_URL,
      "key",
      TAGS_URL,
      parent,
    );

    const done = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(6000);
    await done;

    expect(child.error).not.toHaveBeenCalled();
    expect(child.warn).not.toHaveBeenCalled();
    expect(refresher.get()).not.toBeInstanceOf(FailOpenPrivilegeChecker);
  });

  it("keeps the previous checker and logs only a warning when a refresh fails", async () => {
    stubFetch({
      [COSMETICS_URL]: { headersMs: 0, bodyMs: 0, body: cosmetics },
      [TAGS_URL]: { headersMs: 0, bodyMs: 0, body: ["abc"] },
    });
    const { parent, child } = makeLog();
    const refresher = new PrivilegeRefresher(
      COSMETICS_URL,
      "key",
      TAGS_URL,
      parent,
    );
    const first = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(10);
    await first;
    const loaded = refresher.get();
    expect(loaded).not.toBeInstanceOf(FailOpenPrivilegeChecker);

    // Both endpoints now hang past the timeout.
    stubFetch({
      [COSMETICS_URL]: { headersMs: 10_000, bodyMs: 0, body: cosmetics },
      [TAGS_URL]: { headersMs: 10_000, bodyMs: 0, body: ["abc"] },
    });
    const second = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(6000);
    await expect(second).resolves.toBeUndefined();

    expect(refresher.get()).toBe(loaded);
    expect(child.error).not.toHaveBeenCalled();
    expect(child.warn).toHaveBeenCalledTimes(1);
  });

  it("logs an error when no checker has loaded yet", async () => {
    stubFetch({
      [COSMETICS_URL]: { headersMs: 0, bodyMs: 0, status: 500, body: null },
      [TAGS_URL]: { headersMs: 0, bodyMs: 0, body: ["abc"] },
    });
    const { parent, child } = makeLog();
    const refresher = new PrivilegeRefresher(
      COSMETICS_URL,
      "key",
      TAGS_URL,
      parent,
    );

    const done = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(10);
    await expect(done).resolves.toBeUndefined();

    expect(child.error).toHaveBeenCalledTimes(1);
    expect(refresher.get()).toBeInstanceOf(FailOpenPrivilegeChecker);
  });

  it("keeps the previous checker when reserved clan tags are malformed", async () => {
    stubFetch({
      [COSMETICS_URL]: { headersMs: 0, bodyMs: 0, body: cosmetics },
      [TAGS_URL]: { headersMs: 0, bodyMs: 0, body: ["abc"] },
    });
    const { parent, child } = makeLog();
    const refresher = new PrivilegeRefresher(
      COSMETICS_URL,
      "key",
      TAGS_URL,
      parent,
    );
    const first = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(10);
    await first;
    const loaded = refresher.get();

    stubFetch({
      [COSMETICS_URL]: { headersMs: 0, bodyMs: 0, body: cosmetics },
      [TAGS_URL]: { headersMs: 0, bodyMs: 0, body: { not: "a list" } },
    });
    const second = refresher.loadPrivilegeChecker();
    await vi.advanceTimersByTimeAsync(10);
    await second;

    expect(refresher.get()).toBe(loaded);
    expect(child.warn).toHaveBeenCalledTimes(1);
  });
});
