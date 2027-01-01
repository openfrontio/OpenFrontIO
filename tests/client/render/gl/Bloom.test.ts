/**
 * No picture of Bloom may lean the same way all round, as a pinwheel does: that could
 * be misread. The land can have the same color as a part of it, so each color is also
 * left out, and drawn alone.
 */

import { describe, expect, it } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { readBlast } from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

const ANGLES = 120;
const RINGS = 12;

/**
 * How much more a picture looks like itself after a part of a turn (a third to a
 * twelfth) than in a mirror: near 1 for a pinwheel, 0 or less for a star or a flower.
 */
function lean(isDrawn: (x: number, y: number) => boolean): number {
  const rings = Array.from({ length: RINGS }, (_, ring) => {
    const r = (ring + 0.5) / RINGS;
    const row = Array.from({ length: ANGLES }, (_, i) => {
      const a = (i / ANGLES) * 2 * Math.PI;
      return +isDrawn(r * Math.cos(a), r * Math.sin(a));
    });
    const mean = row.reduce((sum, x) => sum + x, 0) / ANGLES;
    return row.map((x) => (x - mean) * Math.sqrt(r));
  });
  const alike = (other: (angle: number) => number) => {
    let sum = 0;
    for (const row of rings)
      for (let i = 0; i < ANGLES; i++)
        sum += row[i] * row[(other(i) + 2 * ANGLES) % ANGLES];
    return sum;
  };
  const all = alike((i) => i);
  if (all < 0.01) return 0; // rings, or nothing at all
  const parts = Array.from({ length: 10 }, (_, i) => i + 3);
  const turned = parts.map((n) => alike((i) => i + Math.round(ANGLES / n)));
  const mirrored = rings[0].map((_, axis) => alike((i) => axis - i));
  return (Math.max(...turned) - Math.max(...mirrored)) / all;
}

describe("what is measured", () => {
  it("is high for a pinwheel, and low for a cross, a star or a flower", () => {
    const arm = 0.12;
    const cross = (x: number, y: number) =>
      Math.min(Math.abs(x), Math.abs(y)) < arm;
    const pinwheel = (x: number, y: number) =>
      [0, 1, 2, 3].some((quarter) => {
        for (let i = 0; i < quarter; i++) [x, y] = [y, -x];
        return (
          (Math.abs(y) < arm && x > 0 && x < 0.65) ||
          (Math.abs(x - 0.55) < arm && y > 0 && y < 0.65)
        );
      });
    const flower = (n: number) => (x: number, y: number) =>
      Math.hypot(x, y) < 0.6 + 0.3 * Math.cos(n * Math.atan2(y, x) + 1);
    expect(lean(pinwheel)).toBeGreaterThan(0.4);
    expect(lean((x, y) => pinwheel(-x, y))).toBeGreaterThan(0.4);
    expect(lean(cross)).toBeLessThan(0.05);
    for (const n of [5, 6, 8]) expect(lean(flower(n))).toBeLessThan(0.05);
  });
});

/** Every color but one, one alone, or all: 1 for each color that shows. */
const SHOWN = [0b1111, 0b1110, 0b1101, 0b1011, 0b0111, 1, 2, 4, 8];
/** Radius and art pixel in tiles: from the finest at full size to the coarsest. */
const SIZES = {
  atom: [
    [30, 1],
    [30, 2],
    [12, 1],
    [30, 3],
  ],
  hydro: [
    [99, 3],
    [40, 4],
    [102, 6],
  ],
  mirvWarhead: [
    [18, 1],
    [12, 1],
    [9, 0.9],
    [7, 0.7],
  ],
};
/** Petals, width and middle: the ends of each setting, and the usual ones. */
const KNOBS = [
  [8, 1, 0.22],
  [7, 0.7, 0.1],
  [7, 1.4, 0.35],
  [8, 1.4, 0.1],
  [9, 0.7, 0.35],
  [10, 1, 0.1],
  [11, 0.7, 0.1],
  [11, 1.4, 0.35],
];
const LOOKS = [1, 2, 16, 23, 97];

describe.each(["atom", "hydro", "mirvWarhead"] as const)(
  "Bloom on %s",
  (bomb) => {
    // Warheads have eight petals at most.
    const knobs = KNOBS.filter(([n]) => bomb !== "mirvWarhead" || n <= 8);

    // Only a hydrogen bomb has a layer to leave out when there are many blasts.
    const cases = [0, 1].flatMap((plain) =>
      plain > 0 && bomb !== "hydro"
        ? []
        : SIZES[bomb].map(([radius, pixelSize]) => ({
            ...{ radius, pixelSize, plain },
          })),
    );

    it.each(cases)(
      "does not lean at $radius tiles with art pixels of $pixelSize (plain: $plain)",
      ({ radius, pixelSize, plain }) => {
        const side = (2 * radius) / pixelSize;
        let worst = { lean: 0, picture: "" };
        // Opening, open (0.45 is the still picture) and falling apart.
        for (const age of [0.05, 0.14, 0.25, 0.44, 0.45, 0.58, 0.67, 0.74])
          for (const [i, given] of knobs.entries()) {
            if ((i + Math.round(age * 100)) % 2 > 0) continue; // half of them each time
            const seed = LOOKS[(i + Math.round(age * 100)) % LOOKS.length];
            const blast = {
              ...{ kind: BLAST_STYLES.bloom.kind, age, seed, plain },
              ...{ radius, solidRadius: radius, solidPace: 1, pixelSize },
              ...{ lite: +(bomb === "mirvWarhead"), big: +(bomb === "hydro") },
              knobs: given,
            } as ReturnType<typeof readBlast>;
            const picture = drawBlast(
              BLAST_SOURCES[BLAST_STYLES.bloom.group],
              blast,
              side,
            );
            const at = (x: number) => Math.floor(((x + 1) / 2) * side);
            for (const shown of SHOWN) {
              const found = lean((x, y) => {
                const color = picture[at(y) * side + at(x)];
                return color >= 0 && ((shown >> color) & 1) === 1;
              });
              if (found > worst.lean)
                worst = {
                  lean: found,
                  picture: `age ${age}, knobs ${given.join()}, look ${seed}, colors ${shown.toString(2)}`,
                };
            }
          }
        expect(worst.lean, worst.picture).toBeLessThan(0.25);
      },
    );
  },
);
