/**
 * The hole a blast is drawn without may hold no part of it. The shader is run here for
 * all of the hole.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blastHole } from "../../../../src/client/render/gl/passes/fx-pass/BlastReach";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import {
  artPixels,
  type Blast,
  blasts,
  BOMBS,
  GROWING,
  item,
} from "./BlastCases";
import { PendingImage } from "./BlastFixtures";
import { blastPainter } from "./runBlastShader";

// Whole squares are drawn, point by point: some tests take seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
});
afterEach(() => vi.unstubAllGlobals());

const AGES = Array.from({ length: 16 }, (_, i) => (i + 0.3) / 16);

describe("the square a blast is drawn in", () => {
  /**
   * The art pixels that reach into the hole, on the map or on the sheet. There the
   * square is a whole number of blocks and the hole grows with it, but only the middle
   * of a block counts.
   */
  function inHole(blast: Blast, times = 1): string[] {
    const { radius, reach, hole } = blast;
    const size = blast.knobs[0];
    const colorAt = blastPainter(BLAST_SOURCES.base, blast);
    const half = (reach * radius) / size;
    const onMap = times * hole * half;
    const onSheet = times * hole * (Math.floor(half) + 1);
    /** Less than this wide an octagon doesn't have this point in it, in blocks. */
    const width = (x: number, y: number) =>
      Math.max(x, y, (x + y) * Math.SQRT1_2);
    const found: string[] = [];
    for (const [i, j] of artPixels(Math.ceil(Math.max(onMap, onSheet)) + 1)) {
      const x = i + 0.5;
      const y = j + 0.5;
      const [right, down] = [Math.abs(x), Math.abs(y)];
      const isIn =
        width(Math.max(right - 0.5, 0), Math.max(down - 0.5, 0)) < onMap ||
        width(right, down) < onSheet;
      if (isIn && colorAt((x * size) / radius, (y * size) / radius) >= 0)
        found.push(`${x}, ${y}`);
    }
    return found;
  }

  const SIZES = [
    ...[
      { size: 10, thickness: 2 },
      { size: 80, thickness: 3 },
      { size: 210, thickness: 4 },
    ],
    ...[
      { size: 250, thickness: 12 },
      { size: 600, thickness: 2 },
      { size: 600, thickness: 12 },
    ],
  ];
  it.each(BOMBS.flatMap((bomb) => SIZES.map((own) => [bomb, own] as const)))(
    "has nothing of Surge in its hole: %s, %o",
    async (bomb, own) => {
      let widest = 0;
      let isTight = false;
      for (const density of [10, 100, 400])
        for (const speed of [30, 140, 400]) {
          const params = item("pixelsSurge", bomb, "max", {
            ...own,
            ...{ density, speed },
          });
          const [{ solidPace }] = await blasts(
            "pixelsSurge",
            bomb,
            params,
            [0],
          );
          // A few of its steps, more of them just after its solid part has gone.
          const steps = Math.ceil(16 * solidPace);
          const some = [16, 17, 18, 20, 24, 30, 40, 60, 90, 130, 200, 400];
          const ages = [...some, steps - 4, steps - 1]
            .filter((step) => step >= 16 && step < steps)
            .map((step) => (step + 0.3) / (16 * solidPace))
            .filter((age) => age < 0.9999);
          for (const x of [5, 38, 71])
            for (const usual of await blasts(
              "pixelsSurge",
              bomb,
              params,
              ages,
              x,
            ))
              for (const [lite, plain] of [
                [0, 0],
                [0, 1],
                [1, 1],
              ]) {
                const look = { ...usual, lite, plain };
                const blast = { ...look, hole: blastHole(look, look.reach) };
                expect(
                  inHole(blast),
                  `pace ${solidPace}, age ${blast.age}, look ${blast.seed}, ${lite}`,
                ).toEqual([]);
                widest = Math.max(widest, blast.hole);
                if (!isTight && blast.hole > 0.6)
                  isTight = inHole(blast, 1.25).length > 0;
              }
        }
      // It is worth having for a wide one, and this would notice a hole that is too wide.
      if (own.size === 600)
        expect([widest > 0.6, isTight]).toEqual([true, true]);
    },
  );

  it("has no hole while the solid part of Surge may be there, nor in others", async () => {
    for (const type of GROWING)
      for (const bomb of BOMBS)
        for (const blast of await blasts(
          type,
          bomb,
          item(type, bomb, "max"),
          AGES,
        ))
          if (
            type !== "pixelsSurge" ||
            blast.age * blast.solidPace < 1 ||
            blast.reach === 0
          )
            expect(blast.hole, type).toBe(0);
  });
});
