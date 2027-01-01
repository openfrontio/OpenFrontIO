/**
 * Twelve of the same around a middle could be misread. The settings list keeps
 * to other numbers where it can: these are the counts a shader works out for itself.
 */

import { describe, expect, it } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { readBlast } from "./BlastFixtures";
import { drawBlast, watched } from "./runBlastShader";

type Blast = ReturnType<typeof readBlast>;
const BOMBS = ["atom", "hydro", "mirvWarhead"] as const;
type Bomb = (typeof BOMBS)[number];
const RADIUS = { atom: 30, hydro: 100, mirvWarhead: 18 };

const blastOf = (
  type: keyof typeof BLAST_STYLES,
  bomb: Bomb,
  given: Partial<Blast>,
) =>
  ({
    ...{ kind: BLAST_STYLES[type].kind, age: 0.03, seed: 23, plain: 0 },
    ...{ radius: RADIUS[bomb], solidRadius: RADIUS[bomb], solidPace: 1 },
    ...{ pixelSize: 1, lite: +(bomb === "mirvWarhead") },
    ...{ big: +(bomb === "hydro"), knobs: [1, 1, 1] },
    ...given,
  }) as Blast;

describe("Skull's opening flash", () => {
  const SIDE = 200;
  /** How far it reaches at each degree. */
  const outline = (given: Partial<Blast>, bomb: Bomb = "atom") => {
    const fine = { ...given, pixelSize: 0.05 };
    const picture = drawBlast(
      BLAST_SOURCES.skull,
      blastOf("skull", bomb, fine),
      SIDE,
    );
    return Array.from({ length: 360 }, (_, degree) => {
      const a = (degree / 180) * Math.PI;
      let r = 0;
      const at = (x: number) => Math.floor((x + 1) * 0.5 * SIDE);
      while (
        r < 1 &&
        picture[at(r * Math.sin(a)) * SIDE + at(r * Math.cos(a))] >= 0
      )
        r += 0.002;
      return r;
    });
  };
  /** How strongly the outline goes in and out this many times. */
  const strength = (reach: number[], waves: number) =>
    Math.hypot(
      ...[Math.sin, Math.cos].map((wave) =>
        reach.reduce(
          (sum, r, i) => sum + r * wave((i / 180) * Math.PI * waves),
          0,
        ),
      ),
    ) / 180;

  it.each(["atom", "hydro"] as const)(
    "has eleven points on %s, all alike",
    (bomb) => {
      for (const plain of [0, 1])
        for (const seed of [1, 23, 97]) {
          const reach = outline({ seed, plain }, bomb);
          const waves = Array.from({ length: 24 }, (_, i) => i + 1);
          const [most] = waves.sort(
            (x, y) => strength(reach, y) - strength(reach, x),
          );
          expect(most, `look ${seed}`).toBe(11);
          expect(strength(reach, 11)).toBeCloseTo(0.095, 1);
          // One point more or fewer where the angle starts again would show here.
          expect(strength(reach, 10)).toBeLessThan(0.01);
          expect(strength(reach, 12)).toBeLessThan(0.01);
        }
    },
  );
});

describe("a firework", () => {
  // Both kinds of shell have this line, once they know how many rays there are.
  const source = BLAST_SOURCES.fireworks.replace(
    /float a = atan\((?=[gq]\.y)/g,
    "watch(n); $&",
  );
  /** How many rays the shells of these blasts have. A few points are enough. */
  const raysOf = (...blasts: Blast[]) => {
    watched.clear();
    for (const blast of blasts)
      for (const age of [0.1, 0.3, 0.5, 0.7])
        drawBlast(source, { ...blast, age }, 6);
    return [...watched].sort((a, b) => a - b);
  };
  /** From full size down to where a shell has the fewest rays. */
  const sizes = (bomb: Bomb) =>
    [1, 0.9, 0.8, 0.65, 0.5, 0.3].map((part) => part * RADIUS[bomb]);

  it.each([
    ["fireworksPeony", "atom", 20, 56],
    ["fireworksPeony", "hydro", 20, 56],
    ["fireworksWillow", "atom", 20, 48],
    ["fireworksWillow", "hydro", 20, 48],
  ] as const)(
    "%s has no shell of twelve rays on %s, at any number of them",
    (type, bomb, from, to) => {
      for (let count = from; count <= to; count++) {
        const knobs = type === "fireworksPeony" ? [9, count, 1] : [count, 1, 1];
        const rays = raysOf(
          ...sizes(bomb).map((radius) =>
            blastOf(type, bomb, { radius, knobs: knobs as Blast["knobs"] }),
          ),
        );
        expect(rays.length, `${count}`).toBeGreaterThan(1);
        expect(rays, `${count}`).not.toContain(12);
      }
    },
  );

  it.each(["atom", "hydro"] as const)("nor has Finale on %s", (bomb) => {
    const rays = raysOf(
      ...sizes(bomb).map((radius) =>
        blastOf("fireworksFinale", bomb, { radius, knobs: [9, 1, 1] }),
      ),
    );
    expect(rays.length).toBeGreaterThan(1);
    expect(rays).not.toContain(12);
  });

  it("nor has a warhead", () => {
    const of = (type: "fireworksPeony" | "fireworksFinale") =>
      raysOf(blastOf(type, "mirvWarhead", { knobs: [5, 36, 1] }));
    expect(of("fireworksPeony")).toEqual([10]);
    expect(of("fireworksFinale")).toEqual([5]);
  });

  it("has thirteen instead, and every other number as it was", () => {
    // 20 and 22 times 0.62 are 12.4 and 13.6 for the first shell.
    const first = (count: number) =>
      Math.max(
        ...raysOf(blastOf("fireworksPeony", "atom", { knobs: [1, count, 1] })),
      );
    expect([20, 22, 24, 56].map(first)).toEqual([13, 14, 15, 35]);
  });
});
