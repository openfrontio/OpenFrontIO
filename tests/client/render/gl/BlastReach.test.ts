/**
 * No blast may draw outside the square it is given at each moment, or a part of it
 * would be missing. The shaders are run here for the whole square, and asked how far
 * they really go.
 */

import { NEW_EXPLOSION_STYLES } from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RING_ART_PIXEL,
  RING_STEPS,
  ringSpread,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import {
  blastCut,
  blastReach,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastReach";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import {
  artPixels,
  type Blast,
  blasts,
  BOMBS,
  CASES,
  GROWING,
  item,
  SETTINGS,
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

/** The art pixels of its picture that stick out of the shape it is drawn in, in tiles. */
function outside(blast: Blast): string[] {
  const { kind, radius, reach, cut, knobs } = blast;
  const isRing = kind === BLAST_STYLES.shockwaveRing.kind;
  const size = isRing ? RING_ART_PIXEL : knobs[0];
  const colorAt = blastPainter(BLAST_SOURCES.base, blast);
  const found: string[] = [];
  for (const [i, j] of artPixels(Math.ceil(radius / size))) {
    // Its middle, unless only a part of it is in the widest square there can be.
    const x = (i + 0.5) * size;
    const y = (j + 0.5) * size;
    const most = radius * 0.9999;
    if (
      colorAt(clamp(x, -most, most) / radius, clamp(y, -most, most) / radius) <
      0
    )
      continue;
    // Its furthest corner, which shows no further than that square.
    const right = Math.min(Math.abs(x) + size / 2, radius);
    const down = Math.min(Math.abs(y) + size / 2, radius);
    const half = reach * radius + 1e-9;
    if (Math.max(right, down) > half || right + down > half * (1 + cut))
      found.push(`${x}, ${y}`);
  }
  return found;
}
const clamp = (x: number, low: number, high: number) =>
  Math.min(Math.max(x, low), high);

const AGES = Array.from({ length: 16 }, (_, i) => (i + 0.3) / 16);

describe("the square a blast is drawn in", () => {
  it.each(CASES)("%s on %s, %s settings: holds all of it", async (...of) => {
    const [type, bomb, at] = of;
    let least = 1;
    for (const x of [5, 38]) {
      for (const blast of await blasts(
        type,
        bomb,
        item(type, bomb, at),
        AGES,
        x,
      )) {
        expect(outside(blast), `age ${blast.age}, look ${blast.seed}`).toEqual(
          [],
        );
        if (blast.reach > 0) least = Math.min(least, blast.reach);
      }
    }
    // It does start small, unless the item is no wider than the damage area.
    if (at === "max") expect(least).toBeLessThan(0.6);
  });

  it.each(["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const)(
    "%s in its smallest blocks: holds the widest there is",
    async (type) => {
      const params = item(type, "atom", "max", { thickness: 2 });
      for (const blast of await blasts(type, "atom", params, AGES))
        expect(outside(blast), `age ${blast.age}`).toEqual([]);
    },
  );

  it("is the whole of it for the styles that stay in the damage area", async () => {
    const others = NEW_EXPLOSION_STYLES.filter(
      (type) =>
        !(GROWING as readonly string[]).includes(type) &&
        type !== "fireworksWillow",
    );
    for (const type of others)
      for (const blast of await blasts(
        type,
        "atom",
        item(type, "atom", "default"),
        [0.05, 0.5],
      ))
        expect([blast.reach, blast.cut], type).toEqual([1, 1]);
  });

  it("loses its corners for Pixels, and only there", async () => {
    for (const type of GROWING)
      for (const bomb of BOMBS)
        for (const blast of await blasts(
          type,
          bomb,
          item(type, bomb, "max"),
          AGES,
        ))
          if (type === "shockwaveRing") expect(blast.cut).toBe(1);
          else if (blast.reach > 0) {
            // A circle needs no less, and the corners of its blocks a little more.
            expect(blast.cut).toBeGreaterThan(Math.SQRT2 - 1);
            expect(blast.cut).toBeLessThan(0.62);
          }
  });

  it("is nothing at all once the last block of Pixels is gone", () => {
    for (const type of ["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const)
      for (const solidPace of [1, 1.7, 4, 9]) {
        const last = Math.ceil(16 * solidPace) - 1;
        for (let step = 0; step <= last; step++) {
          const blast = {
            ...{ kind: BLAST_STYLES[type].kind, seed: 23, plain: 0, lite: 0 },
            ...{ age: (step + 0.5) / (16 * solidPace), radius: 60, big: 0 },
            ...{ solidRadius: 30, solidPace, pixelSize: 1, knobs: [3, 1, 16] },
          } as Blast;
          const reach = blastReach(blast);
          const isOver = step >= 16 && step / (16 * solidPace) > 0.976;
          const at = `${type}, pace ${solidPace}, step ${step}`;
          expect(reach === 0, at).toBe(isOver);
          const cut = blastCut(blast, reach);
          expect(outside({ ...blast, reach, cut }), at).toEqual([]);
        }
        // Right at a step, a card can still be at the one before.
        const over = Math.ceil(16 * solidPace * 0.976);
        const age = over / (16 * solidPace);
        if (age < 1 && over > 16)
          expect(
            blastReach({
              ...{ kind: BLAST_STYLES[type].kind, age, radius: 60, solidPace },
              ...{ solidRadius: 30, knobs: [3, 1, 16] },
              ...{ pixelSize: 1, lite: 0, big: 0 },
            }),
          ).toBeGreaterThan(0);
      }
  });

  it.each(
    (["atom", "hydro"] as const).flatMap((bomb) =>
      SETTINGS.map((at) => [bomb, at] as const),
    ),
  )("Willow on %s, %s settings: holds all of it", async (bomb, at) => {
    const source = BLAST_SOURCES.fireworks;
    const steps = bomb === "hydro" ? 32 : 23;
    // Every step until it is as wide as it gets, and some after that.
    const early = Array.from({ length: 6 }, (_, i) => (i + 0.5) / steps);
    const gravity = { min: [0.4, 1.6], default: [1], max: [0.4, 1.6] }[at];
    let least = 1;
    for (const x of [5, 38, 71])
      for (const usual of await blasts(
        "fireworksWillow",
        bomb,
        item("fireworksWillow", bomb, at),
        [...early, 0.4, 0.7, 0.95],
        x,
      ))
        for (const fall of gravity)
          for (const plain of [0, 1]) {
            const knobs = [usual.knobs[0], usual.knobs[1], fall];
            const look = { ...usual, plain, knobs };
            const reach = blastReach(look);
            const blast = { ...look, reach, cut: blastCut(look, reach) };
            const { age, radius, pixelSize: size } = blast;
            const colorAt = blastPainter(source, blast);
            const half = reach * radius + 1e-9;
            const across = Math.ceil(radius / size);
            for (let i = -across; i < across; i++)
              for (let j = -across; j < across; j++) {
                const [a, b] = [(i + 0.5) * size, (j + 0.5) * size];
                const right = Math.abs(a) + size / 2;
                const down = Math.abs(b) + size / 2;
                // Only those that stick out are worth asking for.
                if (Math.max(right, down) <= half)
                  if (right + down <= half * (1 + blast.cut)) continue;
                const isEdge = Math.max(Math.abs(a), Math.abs(b)) >= radius;
                if (!isEdge && colorAt(a / radius, b / radius) >= 0)
                  expect.fail(`${a}, ${b} at age ${age}, look ${blast.seed}`);
              }
            least = Math.min(least, reach);
            if (age > 0.17) expect(reach).toBe(1);
            expect(blast.cut).toBe(1);
          }
    // It does start small.
    expect(least).toBeLessThan(0.62);
  });

  /** A Shockwave as far out as its ring is at this step. */
  const ring = (step: number, radius: number, knobs: number[], plain = 0) => {
    const blast = {
      ...{ kind: BLAST_STYLES.shockwaveRing.kind, seed: 23, plain, lite: 0 },
      ...{ age: (step + 0.5) / RING_STEPS, radius, solidRadius: 30, big: 0 },
      ...{ solidPace: ringSpread(step, 105, 30, false), pixelSize: 1, knobs },
    } as Blast;
    return { ...blast, reach: blastReach(blast), cut: 1, hole: 0 };
  };

  it("holds a calmer ring, and one without its burst", () => {
    for (let step = 0; step < RING_STEPS; step++)
      for (const blast of [
        ring(step, 30, [4, 0, 1], 1),
        ring(step, 30, [15, 1, 1], 1),
        ring(step, 105, [4, 1, 0]),
        ring(step, 105, [0.1, 1, 0]),
      ])
        expect(outside(blast), `step ${step}, knobs ${blast.knobs}`).toEqual(
          [],
        );
  });

  it("is nothing at all before the ring shows", () => {
    expect(ring(1, 105, [4, 0, 0]).reach).toBe(0);
    expect(ring(1, 105, [4, 1, 0]).reach).toBeGreaterThan(0);
  });
});
