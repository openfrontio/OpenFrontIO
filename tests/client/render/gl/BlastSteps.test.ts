/**
 * A blast on the sheet is only drawn again when blastStep() changes, so its picture
 * has to stay the same for as long as that does. The shaders are run here to see
 * whether it does.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  NEW_EXPLOSION_STYLES,
  offersBomb,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import { DAMAGE_RADIUS } from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import { blastStep } from "../../../../src/client/render/gl/passes/fx-pass/BlastSteps";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { BLAST_SOURCES } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { readBlast } from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

type Blast = ReturnType<typeof readBlast>;

const ON_SHEET = NEW_EXPLOSION_STYLES.filter(
  (type) => type !== "shockwaveRing" && type !== "sparklesStars",
);
const CASES = ON_SHEET.flatMap((type) =>
  (["atom", "hydro", "mirvWarhead"] as NukeExplosionType[])
    .filter((bomb) => offersBomb(effectStyle("nukeExplosion", type)!, bomb))
    .map((bomb) => [type, bomb] as const),
);

/** Knobs that suit the style, though not those of an item on sale. */
const KNOBS: Partial<Record<(typeof ON_SHEET)[number], number[]>> = {
  crystal: [9, 1, 1],
  pixelsSlam: [2, 1, 16],
  pixelsSplit: [2, 1, 16],
  pixelsSurge: [2, 1, 16],
};

function blastOf(
  type: (typeof ON_SHEET)[number],
  bomb: NukeExplosionType,
  own: Partial<Blast> = {},
): Blast {
  const radius = DAMAGE_RADIUS[bomb];
  return {
    ...{ kind: BLAST_STYLES[type].kind, seed: 23, plain: 0, radius },
    ...{ lite: bomb === "mirvWarhead" ? 1 : 0, big: bomb === "hydro" ? 1 : 0 },
    ...{ solidRadius: radius, solidPace: type === "crystal" ? 0.11 : 1.7 },
    ...{ pixelSize: 1, knobs: KNOBS[type] ?? [5, 1, 1] },
    ...own,
  } as Blast;
}

/** Points across the picture, not on its middle lines. */
const SIDE = 12;
/** As the graphics card gets it. */
const AGES = Array.from({ length: 120 }, (_, i) =>
  Math.fround((i + 0.4) / 120),
);

/** Another place, and a big bomb drawn simpler, as in a crowd or far out. */
const LOOKS = {
  usual: {},
  "somewhere else": { seed: 71 },
  simpler: { seed: 71, plain: 1 },
} satisfies Record<string, Partial<Blast>>;

describe("a blast that stays at the same step", () => {
  it.each(CASES)("%s on %s: looks the same", (type, bomb) => {
    const { group, usesSmall } = BLAST_STYLES[type];
    for (const [name, look] of Object.entries(LOOKS)) {
      const own: Partial<Blast> = { ...look };
      if (name === "simpler" && usesSmall) own.lite = 1;
      const steps = new Set<number>();
      let last: { step: number; picture: string } | undefined;
      for (const age of AGES) {
        const blast = { ...blastOf(type, bomb, own), age };
        const step = blastStep(blast);
        const picture = drawBlast(BLAST_SOURCES[group], blast, SIDE).join();
        if (step === last?.step)
          expect(picture, `${name}, age ${age}`).toBe(last.picture);
        last = { step, picture };
        steps.add(step);
      }
      // It isn't a new step each frame, or nothing would be saved.
      expect(steps.size, name).toBeLessThan(48);
    }
  });

  it("opens Crystal at its own pace, from where Impact lets go of it", () => {
    for (const bomb of ["atom", "hydro", "mirvWarhead"] as const)
      for (const solidPace of [0, 0.2]) {
        let last: { step: number; picture: string } | undefined;
        for (let i = 0; i < 100; i++) {
          const age = Math.fround((i + 0.4) / 230);
          const blast = { ...blastOf("crystal", bomb, { solidPace }), age };
          const step = blastStep(blast);
          const picture = drawBlast(BLAST_SOURCES.pictures, blast, SIDE).join();
          if (step === last?.step)
            expect(picture, `${bomb}, pace ${solidPace}, age ${age}`).toBe(
              last.picture,
            );
          last = { step, picture };
        }
      }
  });
});

it("is sure at the very start, where Impact can hold a blast", () => {
  for (const [type, bomb] of CASES)
    for (const lite of [0, 1]) {
      const at = (age: number) =>
        blastStep({ ...blastOf(type, bomb, { lite }), age });
      expect(at(0), type).toBe(0);
      expect(at(0.0001), type).toBe(0);
    }
});

it("isn't sure just before the start, where the card is still a step behind", () => {
  for (const [type, bomb] of CASES)
    expect(
      blastStep({ ...blastOf(type, bomb), age: -0.00001 }),
      type,
    ).toBeNaN();
});

it("is never sure right between two steps, where a card can round either way", () => {
  const at = (age: number) => {
    const step = blastStep({ ...blastOf("skull", "atom"), age });
    return Object.is(step, NaN);
  };
  for (const step of [1, 7, 22]) {
    expect(at(step / 23)).toBe(true);
    expect(at(step / 23 + 1e-7)).toBe(true);
    expect(at(step / 23 - 1e-7)).toBe(true);
    expect(at((step + 0.01) / 23)).toBe(false);
  }
});
