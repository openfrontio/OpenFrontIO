import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadAgain } from "../../src/client/utilities/LoadAgain";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("loads once for everyone who asks", async () => {
  const load = vi.fn(async () => "code");
  const get = loadAgain("the cards", load);
  expect(load).not.toHaveBeenCalled();
  expect(await Promise.all([get(), get()])).toEqual(["code", "code"]);
  expect(await get()).toBe("code");
  expect(load).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

it("tries again for those who wait, with one warning", async () => {
  const error = new Error("offline");
  const load = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockResolvedValue("code");
  const get = loadAgain("the cards", load);
  const all = Promise.all([get(), get()]);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await all).toEqual(["code", "code"]);
  expect(load).toHaveBeenCalledTimes(3);
  expect(warn.mock.calls).toEqual([["Failed to load the cards:", error]]);
});

it("gives up after a while, until somebody asks again", async () => {
  const load = vi.fn(() => Promise.reject(new Error("gone")));
  const get = loadAgain<string>("the cards", load);
  const first = expect(get()).rejects.toThrow("gone");
  await vi.advanceTimersByTimeAsync(600_000);
  await first;
  expect(load).toHaveBeenCalledTimes(5);
  load.mockResolvedValue("code" as never);
  expect(await get()).toBe("code");
  expect(warn).toHaveBeenCalledTimes(1);
});
