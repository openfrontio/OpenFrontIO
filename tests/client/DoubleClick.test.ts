import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clickAt, isSecondClick } from "../../src/client/utilities/DoubleClick";

const click = (clientX: number, clientY: number) =>
  new MouseEvent("click", { clientX, clientY });
// jsdom has TouchEvent but no Touch: the touch point is set by hand.
const tap = (clientX: number, clientY: number) =>
  Object.defineProperty(new TouchEvent("touchstart"), "changedTouches", {
    value: [{ clientX, clientY }],
  });

describe("double click", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads a tap's place from its touch point", () => {
    expect(clickAt(tap(30, 40))).toMatchObject({ x: 30, y: 40 });
    expect(clickAt(click(30, 40))).toMatchObject({ x: 30, y: 40 });
  });

  it.each([
    { what: "a click soon after, close by", ms: 200, dx: 10, second: true },
    {
      what: "a tap soon after, close by",
      ms: 200,
      dx: 10,
      second: true,
      touch: true,
    },
    { what: "a click elsewhere", ms: 200, dx: 40, second: false },
    { what: "a tap elsewhere", ms: 200, dx: 40, second: false, touch: true },
    { what: "a click after the interval", ms: 500, dx: 0, second: false },
  ])("takes $what as a second click: $second", ({ ms, dx, second, touch }) => {
    const event = touch ? tap : click;
    const first = clickAt(event(100, 100));
    vi.advanceTimersByTime(ms);
    expect(isSecondClick(first, event(100 + dx, 100))).toBe(second);
  });

  it("has no second click without a first", () => {
    expect(isSecondClick(null, click(0, 0))).toBe(false);
  });
});
