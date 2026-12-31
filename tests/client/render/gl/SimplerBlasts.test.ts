/**
 * That a simpler blast is really drawn with less: each style's own shader is run
 * here for a blast in full and for the same one in a crowd.
 */

import {
  NukeExplosionAttributesSchema,
  type NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import type { NewExplosionStyle } from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import { calculateExplosionDurationMs } from "../../../../src/client/render/gl/passes/fx-pass/FxShockwavePass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import { attributesToExplosionParams } from "../../../../src/client/WebGLFrameBuilder";
import {
  BLAST_FLOATS,
  BOIL,
  fakeBlastGl,
  getReady,
  PendingImage,
  pushReady,
  readBlast,
} from "./BlastFixtures";
import { card, drawBlast } from "./runBlastShader";

beforeEach(() => {
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  card.dividesBadly = false;
});

const DAMAGE_RADIUS = { atom: 30, hydro: 100 };
const STYLES = Object.keys(BLAST_STYLES) as NewExplosionStyle[];

/** A blast's pictures through its life, with its own style's default settings. */
async function pictures(
  type: NewExplosionStyle,
  bomb: "atom" | "hydro",
  inCrowd: boolean,
): Promise<ArrayLike<number>[]> {
  const { kind, group } = BLAST_STYLES[type];
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions: true } } as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  let now = 0;
  pass.setTimeFn(() => now);
  getReady(pass, type, bomb);
  await PendingImage.finish();
  if (inCrowd)
    for (let i = 0; i < 12; i++)
      pushReady(pass, 900, i, "mirvWarhead", 18, 0, BOIL);
  const item = NukeExplosionAttributesSchema.parse({
    type,
    nukeType: bomb satisfies NukeExplosionType,
    colors: ["#ffffff"],
    // Those of the base group fly on past the damage area.
    size: (group === "base" ? 6 : 2) * DAMAGE_RADIUS[bomb],
    speed: 70,
    transitionSpeed: 0,
  });
  const params = attributesToExplosionParams(item)!;
  expect(pass.push(5, 5, bomb, DAMAGE_RADIUS[bomb], 0, params)).toBe(true);

  const life = calculateExplosionDurationMs(params, 0);
  return [0.22, 0.4, 0.62, 0.8].map((age) => {
    now = age * life;
    state.uploads.length = state.pictures.length = 0;
    pass.tick();
    pass.drawSheet(new Float32Array(9), 4);
    pass.draw(new Float32Array(9));
    // The processor draws these.
    if (type === "sparklesStars") return state.pictures[0].data;
    const blast = state.uploads
      .flatMap((upload) =>
        Array.from({ length: upload.length / BLAST_FLOATS }, (_, i) =>
          readBlast(upload, i),
        ),
      )
      .find((b) => b.x === 5 && b.kind === kind)!;
    return drawBlast(BLAST_SOURCES[group], blast, 48);
  });
}

// One clean shape each, with nothing loose to leave out.
const STAYS_FULL = [
  "whorl atom",
  "thunder atom",
  "shatter atom",
  "claw atom",
  "circuit atom",
  "crystal atom",
  "bloom atom",
  "glitch atom",
  // These have no more on this one: no second burst to drop.
  "whorl hydro",
  "thunder hydro",
  "shatter hydro",
];

it.each(STYLES.flatMap((type) => [`${type} atom`, `${type} hydro`]))(
  "%s is drawn with less in a crowd, or stays in full on purpose",
  async (name) => {
    const [type, bomb] = name.split(" ") as [NewExplosionStyle, "atom"];
    const full = await pictures(type, bomb, false);
    const simpler = await pictures(type, bomb, true);
    // It did draw something each time.
    for (const picture of full)
      expect(new Set(Array.from(picture)).size).toBeGreaterThan(1);
    const isSame = JSON.stringify(full) === JSON.stringify(simpler);
    expect(isSame).toBe(STAYS_FULL.includes(name));
  },
);

// Or a petal or a ray gets another random number, and half of it goes early.
it.each(STYLES.flatMap((type) => [`${type} atom`, `${type} hydro`]))(
  "%s looks the same on a card that divides badly",
  async (name) => {
    const [type, bomb] = name.split(" ") as [NewExplosionStyle, "atom"];
    const right = await pictures(type, bomb, false);
    card.dividesBadly = true;
    const rough = await pictures(type, bomb, false);
    expect(JSON.stringify(rough) === JSON.stringify(right)).toBe(true);
  },
);
