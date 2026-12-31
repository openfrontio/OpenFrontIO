import {
  cycleInks,
  DEFAULT_NUKE_EXPLOSION_COLOR,
  explosionInks,
  type Rgb,
} from "@openfront/shared/ExplosionInks";
import { describe, expect, test } from "vitest";

const red: Rgb = [1, 0, 0];
const green: Rgb = [0, 1, 0];
const blue: Rgb = [0, 0, 1];
const white: Rgb = [1, 1, 1];

function close(actual: readonly Rgb[], expected: readonly Rgb[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((color, i) => {
    color.forEach((v, j) => expect(v).toBeCloseTo(expected[i][j], 6));
  });
}

describe("explosionInks", () => {
  test("uses four colours as given, and no more", () => {
    close(explosionInks([red, green, blue, white, red]), [
      red,
      green,
      blue,
      white,
    ]);
  });

  test("adds the last of three at 45%", () => {
    close(explosionInks([red, green, blue]), [red, green, blue, [0, 0, 0.45]]);
  });

  test("mixes halfway between two, then dims the second", () => {
    close(explosionInks([red, green]), [
      red,
      [0.5, 0.5, 0],
      green,
      [0, 0.45, 0],
    ]);
  });

  test("shades one colour from towards white to dim", () => {
    close(explosionInks([red]), [
      [1, 0.6, 0.6],
      red,
      [0.65, 0, 0],
      [0.35, 0, 0],
    ]);
  });

  test("falls back to the default colour when there are none", () => {
    close(explosionInks([]), explosionInks([DEFAULT_NUKE_EXPLOSION_COLOR]));
    close([explosionInks([])[1]], [DEFAULT_NUKE_EXPLOSION_COLOR]);
  });
});

describe("cycleInks", () => {
  const inks = [red, green, blue, white];

  function cycled(speed: number, seconds: number): Rgb[] {
    const out = new Float32Array(14).fill(-1);
    cycleInks(inks, speed, seconds, out, 1);
    // Only the twelve values from the offset are written.
    expect(out[0]).toBe(-1);
    expect(out[13]).toBe(-1);
    return [0, 1, 2, 3].map(
      (i) => [out[1 + i * 3], out[2 + i * 3], out[3 + i * 3]] as Rgb,
    );
  }

  test("leaves the palette alone at speed 0", () => {
    close(cycled(0, 7), inks);
  });

  test("shifts by one colour a second at speed 1", () => {
    close(cycled(1, 1), [green, blue, white, red]);
  });

  test("goes backwards at a negative speed", () => {
    close(cycled(-1, 1), [white, red, green, blue]);
  });

  test("blends between neighbours and wraps round", () => {
    close(cycled(0.5, 1), [
      [0.5, 0.5, 0],
      [0, 0.5, 0.5],
      [0.5, 0.5, 1],
      [1, 0.5, 0.5],
    ]);
    close(cycled(1, 5), [green, blue, white, red]);
    close(cycled(-1, 9), [white, red, green, blue]);
  });
});
