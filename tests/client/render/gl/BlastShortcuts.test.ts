/**
 * The shaders leave out the sums they can do without. They are run here as they are and
 * with all of their sums, and both have to draw the same.
 */

import {
  effectStyle,
  type NewExplosionStyle,
  offersBomb,
} from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import { blasts, BOMBS, CASES, item, SETTINGS } from "./BlastCases";
import { PendingImage } from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

// Whole squares are drawn, point by point: some tests take seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
});
afterEach(() => vi.unstubAllGlobals());

// The shader leaves out the sums where it says there is nothing. It has to be right.
describe("the empty parts of a wide blast", () => {
  const RING = "if (r > hole && r < R + 0.81 * PX) {";
  const BLOCKS =
    "if (r > start + room * first * last - tail && r < start + room * last + past) {";
  const thorough = BLAST_SOURCES.base
    .replace(RING, "if (r >= 0.0) {")
    .replace(BLOCKS, "if (r >= 0.0) {");

  it.each(CASES)("%s on %s, %s settings: are empty", async (type, bomb, at) => {
    expect(BLAST_SOURCES.base).toContain(RING);
    expect(BLAST_SOURCES.base).toContain(BLOCKS);
    const ages = [0.07, 0.15, 0.3, 0.5, 0.7, 0.85];
    for (const blast of await blasts(type, bomb, item(type, bomb, at), ages))
      for (const plain of type === "shockwaveRing" ? [0, 1] : [0]) {
        const look = { ...blast, plain };
        const side = Math.min(64, Math.ceil(blast.radius));
        expect(
          drawBlast(BLAST_SOURCES.base, look, side),
          `age ${blast.age}, look ${blast.seed}, plain ${plain}`,
        ).toEqual(drawBlast(thorough, look, side));
      }
  });
});

// And where it leaves out the prisms, petals or sparks that can't be at a point.
describe("the pieces a point can't be in", () => {
  /** What leaves them out, and the same with all of them. */
  const SHORTCUTS = {
    crystal: [
      ["int i = int(max(ceil(here - around), 0.0))", "int i = 0"],
      ["if (j >= n || j > here + around) break;", "if (j >= n) break;"],
    ],
    bloom: [["if (r > reach * longest", "if (r > 9.0 + reach * longest"]],
    fireworksPeony: [
      ["int i = int(max(ceil((t - 0.596) / gap), 1.0))", "int i = 1"],
      ["if (u < 0.0) break;", "if (u < 0.0) continue;"],
    ],
    fireworksWillow: [
      ["int i = int(max(ceil(from), 0.0))", "int i = 0"],
      ["if (j >= n || j > to) break;", "if (j >= n) break;"],
    ],
  } as const satisfies Partial<
    Record<NewExplosionStyle, readonly (readonly [string, string])[]>
  >;
  const STYLES = [
    ...(Object.keys(SHORTCUTS) as (keyof typeof SHORTCUTS)[]),
    "fireworksFinale" as const,
  ];
  const cases = STYLES.flatMap((type) =>
    BOMBS.filter((bomb) =>
      offersBomb(effectStyle("nukeExplosion", type)!, bomb),
    ).flatMap((bomb) => SETTINGS.map((at) => [type, bomb, at] as const)),
  );

  it.each(cases)("%s on %s, %s settings: are not there", async (...of) => {
    const [type, bomb, at] = of;
    const source = BLAST_SOURCES[BLAST_STYLES[type].group];
    let all = source;
    const its = type === "fireworksFinale" ? "fireworksPeony" : type;
    for (const [shortcut, instead] of SHORTCUTS[its]) {
      expect(source).toContain(shortcut);
      all = all.replace(shortcut, instead);
    }
    const ages = [0.04, 0.12, 0.2, 0.3, 0.42, 0.55, 0.68, 0.8, 0.95];
    const params = item(type, bomb, at);
    for (const blast of await blasts(type, bomb, params, ages, 38)) {
      const side = Math.min(46, Math.ceil(blast.radius * 1.5));
      expect(drawBlast(source, blast, side), `age ${blast.age}`).toEqual(
        drawBlast(all, blast, side),
      );
    }
  });
});
