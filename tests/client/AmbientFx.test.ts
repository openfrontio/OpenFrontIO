import { describe, expect, it, vi } from "vitest";
import { AmbientFx } from "../../src/client/AmbientFx";

function make(isLand: (ref: number) => boolean) {
  const map = {
    width: () => 100,
    height: () => 50,
    ref: (x: number, y: number) => y * 100 + x,
    isLand: vi.fn(isLand),
  };
  const spawn = vi.fn<(tile: number) => void>();
  return { fx: new AmbientFx(map, spawn), spawn, isLand: map.isLand };
}

describe("AmbientFx", () => {
  it("pushes one effect per interval", () => {
    const { fx, spawn } = make(() => true);
    fx.update(1000); // the first interval starts here
    fx.update(5900);
    expect(spawn).not.toHaveBeenCalled();
    fx.update(6000);
    fx.update(6100);
    expect(spawn).toHaveBeenCalledTimes(1);
    fx.update(11_000);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("only picks land", () => {
    const { fx, spawn } = make((ref) => ref % 2 === 0);
    for (let now = 0; now <= 500_000; now += 5000) fx.update(now);
    expect(spawn.mock.calls.length).toBeGreaterThan(50);
    for (const [tile] of spawn.mock.calls) expect(tile % 2).toBe(0);
  });

  it("gives up quietly when it finds no land", () => {
    const { fx, spawn, isLand } = make(() => false);
    fx.update(0);
    fx.update(5000);
    fx.update(5100); // waits for the next interval instead of retrying
    expect(spawn).not.toHaveBeenCalled();
    expect(isLand).toHaveBeenCalledTimes(10);
  });

  it("does not catch up after a long gap", () => {
    const { fx, spawn } = make(() => true);
    fx.update(0);
    fx.update(600_000);
    fx.update(600_016);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
