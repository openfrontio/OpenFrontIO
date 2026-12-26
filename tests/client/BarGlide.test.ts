import { describe, expect, it } from "vitest";
import { BarGlide, GLIDE_MIN_PERCENT } from "../../src/client/hud/BarGlide";

describe("BarGlide", () => {
  it("draws the first lengths at once", () => {
    expect(new BarGlide().next([40, 10])).toEqual({
      lengths: [40, 10],
      glide: false,
    });
  });

  it("jumps a step smaller than the least glide, as troops grow each tick", () => {
    const bar = new BarGlide();
    bar.next([40, 10]);
    const step = GLIDE_MIN_PERCENT / 2;
    expect(bar.next([40 + step, 10])).toEqual({
      lengths: [40 + step, 10],
      glide: false,
    });
    // Nothing to end: no glide ran.
    expect(bar.settle()).toBe(false);
  });

  it("glides a large change, in any of its fills", () => {
    const bar = new BarGlide();
    bar.next([40, 10]);
    expect(bar.next([20, 10]).glide).toBe(true);
    bar.settle();
    expect(bar.next([20, 30]).glide).toBe(true);
  });

  it("keeps its target while gliding, then takes what changed", () => {
    const bar = new BarGlide();
    bar.next([80, 0]);
    expect(bar.next([40, 40])).toEqual({ lengths: [40, 40], glide: true });
    // The next ticks come before the glide ends: the bar keeps going.
    expect(bar.next([40.2, 39])).toEqual({ lengths: [40, 40], glide: true });
    expect(bar.next([40.4, 38])).toEqual({ lengths: [40, 40], glide: true });

    expect(bar.settle()).toBe(true);
    expect(bar.next([40.4, 38])).toEqual({
      lengths: [40.4, 38],
      glide: true,
    });
    expect(bar.settle()).toBe(true);
    expect(bar.next([40.6, 38])).toEqual({
      lengths: [40.6, 38],
      glide: false,
    });
  });

  it("starts where it is when drawn again after being hidden", () => {
    const bar = new BarGlide();
    bar.next([80, 0]);
    bar.next([20, 0]);
    bar.forget();
    expect(bar.next([60, 0])).toEqual({ lengths: [60, 0], glide: false });
  });

  // A fill with this many transitions running.
  const fill = (running: number) =>
    ({ getAnimations: () => Array(running).fill({}) }) as unknown as Element;

  it("ends a glide only once no fill runs it", () => {
    const bar = new BarGlide();
    bar.next([80, 0]);
    bar.next([40, 40]);
    // One fill ended, the other still runs: an end from an earlier glide
    // finds the new one running.
    expect(bar.check([fill(0), fill(1)], { ended: true })).toBe(false);
    expect(bar.next([40.2, 39]).lengths).toEqual([40, 40]);

    expect(bar.check([fill(0), fill(0)], { ended: true })).toBe(true);
    expect(bar.next([40.2, 39.5]).lengths).toEqual([40.2, 39.5]);
  });

  it("lets go of a glide whose fills never started one", () => {
    // Drawn anew (another player's card), the fills don't transition.
    const bar = new BarGlide();
    bar.next([80, 0]);
    bar.next([20, 0]);
    expect(bar.check([fill(0), fill(0)])).toBe(true);
    expect(bar.next([20.4, 0])).toEqual({ lengths: [20.4, 0], glide: false });
  });

  it("forgets a bar that is no longer drawn", () => {
    const bar = new BarGlide();
    bar.next([80, 0]);
    bar.next([20, 0]);
    expect(bar.check([])).toBe(false);
    expect(bar.next([60, 0])).toEqual({ lengths: [60, 0], glide: false });
  });

  it("without the Web Animations API, waits for a fill's end event", () => {
    const bar = new BarGlide();
    bar.next([80, 0]);
    bar.next([20, 0]);
    const old = {} as Element;
    expect(bar.check([old])).toBe(false);
    expect(bar.check([old], { ended: true })).toBe(true);
  });
});
