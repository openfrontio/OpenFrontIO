/**
 * The blasts BlastReach, BlastHole and BlastShortcuts.test.ts draw: items with their
 * settings at the lowest, usual and highest, and what the shader gets for them. Drawing
 * them takes long, so the tests are in three files that run at the same time.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  type NewExplosionStyle,
  offersBomb,
  perBomb,
} from "@openfront/shared/EffectSettings";
import { DAMAGE_RADIUS } from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { FxBlastPass } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { NukeExplosionRenderParams } from "../../../../src/client/render/types";
import { attributesToExplosionParams } from "../../../../src/client/WebGLFrameBuilder";
import {
  BLAST_FLOATS,
  fakeBlastGl,
  getReady,
  PendingImage,
  readBlast,
} from "./BlastFixtures";

export type Blast = ReturnType<typeof readBlast>;
export const SETTINGS = ["min", "default", "max"] as const;
export const BOMBS = Object.keys(DAMAGE_RADIUS) as NukeExplosionType[];
/** Those whose square grows with them. Willow's is as wide as it gets very soon. */
export const GROWING = [
  "shockwaveRing",
  "pixelsSlam",
  "pixelsSplit",
  "pixelsSurge",
] as const satisfies readonly NewExplosionStyle[];

/** An item with every setting but the speeds at its lowest, usual or highest. */
export function item(
  type: NewExplosionStyle,
  bomb: NukeExplosionType,
  at: (typeof SETTINGS)[number],
  own: Record<string, unknown> = {},
): NukeExplosionRenderParams {
  const settings = effectStyle("nukeExplosion", type)!.settings.filter((s) =>
    offersBomb(s, bomb),
  );
  return attributesToExplosionParams({
    ...{ type, nukeType: bomb, colors: ["#ffffff"] },
    ...Object.fromEntries(
      settings.map((s) => [
        s.key,
        perBomb(s[/speed/i.test(s.key) ? "default" : at], bomb),
      ]),
    ),
    ...own,
  } as never)!;
}

/** What the shader gets for one blast at each of these ages. */
export async function blasts(
  type: NewExplosionStyle,
  bomb: NukeExplosionType,
  params: NukeExplosionRenderParams,
  ages: readonly number[],
  x = 5,
): Promise<Blast[]> {
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions: true } } as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  let now = 0;
  pass.setTimeFn(() => now);
  getReady(pass, type, bomb);
  await PendingImage.finish();
  pass.push(x, 5, bomb, DAMAGE_RADIUS[bomb], 0, params);
  const { groups } = pass as unknown as {
    groups: { active: { kind: number; durationMs: number }[] }[];
  };
  const { kind } = BLAST_STYLES[type];
  const { durationMs } = groups
    .flatMap((g) => g.active)
    .find((b) => b.kind === kind)!;
  return ages.map((age) => {
    now = age * durationMs;
    state.uploads.length = 0;
    pass.tick();
    pass.draw(new Float32Array(9));
    return state.uploads
      .flatMap((upload) =>
        Array.from({ length: upload.length / BLAST_FLOATS }, (_, i) =>
          readBlast(upload, i),
        ),
      )
      .find((b) => b.kind === kind)!;
  });
}

/** Each of those on each bomb, at each of the settings. */
export const CASES = GROWING.flatMap((type) =>
  BOMBS.flatMap((bomb) => SETTINGS.map((at) => [type, bomb, at] as const)),
);

/** Along which lines a wide blast is looked at: down from the middle for each across. */
const LINES = [0, 0.2, Math.SQRT2 - 1, 0.7, 1];

/** The art pixels a blast is made of, from its middle: every one, or those on LINES. */
export function* artPixels(across: number): Generator<[number, number]> {
  const isWide = across > 45;
  for (let i = -across; i < across; i++) {
    if (!isWide) for (let j = -across; j < across; j++) yield [i, j];
    else
      for (const slope of LINES) {
        const j = Math.floor((i + 0.5) * slope);
        yield* [
          [i, j],
          [i, -1 - j],
          [j, i],
          [-1 - j, i],
        ] as [number, number][];
      }
  }
}
