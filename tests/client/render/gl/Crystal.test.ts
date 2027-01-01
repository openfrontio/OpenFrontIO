/** How Crystal opens: the middle prism first, then the others from the inside out. */

import { NukeExplosionAttributesSchema } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import { calculateExplosionDurationMs } from "../../../../src/client/render/gl/passes/fx-pass/FxShockwavePass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import { attributesToExplosionParams } from "../../../../src/client/WebGLFrameBuilder";
import {
  fakeBlastGl,
  getReady,
  PendingImage,
  readBlast,
} from "./BlastFixtures";
import { drawBlast } from "./runBlastShader";

const SOURCE = BLAST_SOURCES[BLAST_STYLES.crystal.group];
/** As it was before it had an opening of its own: all grow at the same time. */
const PLAIN_GROWTH = SOURCE.replace(
  /bool opening = .*;/,
  "bool opening = false;",
);

/**
 * Pictures in a whole blast, the one from which the fan is whole, full Impact, and how
 * far to the side the middle prism ends.
 */
const BOMBS = {
  atom: {
    steps: 23,
    whole: 10,
    release: 0.25,
    radius: 30,
    hold: 120,
    beside: 0.19,
  },
  hydro: {
    steps: 32,
    whole: 14,
    release: 0.25,
    radius: 100,
    hold: 120,
    beside: 0.13,
  },
  mirvWarhead: {
    steps: 10,
    whole: 4,
    release: 0.2,
    radius: 18,
    hold: 80,
    beside: 0.19,
  },
};
type Bomb = keyof typeof BOMBS;
const NAMES = Object.keys(BOMBS) as Bomb[];

function blastOf(bomb: Bomb, age: number, given: { [key: string]: unknown }) {
  const { radius, release } = BOMBS[bomb];
  return {
    ...{ kind: BLAST_STYLES.crystal.kind, age, seed: 31, plain: 0 },
    ...{ radius, solidRadius: radius, solidPace: release, knobs: [5, 1, 1] },
    ...{ pixelSize: radius / 30, lite: +(bomb === "mirvWarhead") },
    ...{ big: +(bomb === "hydro"), ...given },
  } as ReturnType<typeof readBlast>;
}
const SIDE = 60;

describe.each(NAMES)("Crystal on %s", (bomb) => {
  const { steps, whole, release, beside } = BOMBS[bomb];

  it("is as it always was once the fan is whole", () => {
    expect(PLAIN_GROWTH).not.toBe(SOURCE);
    // A big one has four more than the setting says, unless it is simpler.
    const counts = bomb === "mirvWarhead" ? [5] : [3, 4, 9];
    for (const count of counts)
      for (let step = whole; step < steps; step++) {
        const plain = count % 2;
        const solidPace = plain * release;
        const knobs = [count, 1, 1];
        const at = (step + 0.01) / steps;
        const blast = blastOf(bomb, at, { solidPace, plain, knobs });
        expect(
          drawBlast(SOURCE, blast, 40),
          `${count} prisms, step ${step}`,
        ).toEqual(drawBlast(PLAIN_GROWTH, blast, 40));
      }
  }, 20_000); // many pictures

  /** The last moment of each picture of the opening, with the time Impact leaves. */
  const poses = (from: number) => {
    const end = whole / steps;
    return Array.from({ length: whole }, (_, pose) =>
      pose === 0 ? from : from + ((pose - 0.01) / (whole - 1)) * (end - from),
    );
  };
  // The foot is 0.48 below the middle of the blast.
  const x = (i: number) => (2 * (i % SIDE) + 1) / SIDE - 1;
  const y = (i: number) => (2 * Math.floor(i / SIDE) + 1) / SIDE - 1;

  it.each([
    ["with full Impact", release],
    ["with none", 0],
  ])("starts with the middle prism, %s", (_, from) => {
    const pictures = poses(from).map((age) =>
      drawBlast(SOURCE, blastOf(bomb, age, { solidPace: from }), SIDE),
    );
    const isDrawn = (picture: number[], where: (i: number) => boolean) =>
      picture.some((color, i) => color >= 0 && where(i));
    const first = pictures.findIndex((p) =>
      isDrawn(p, (i) => Math.abs(x(i)) > beside),
    );
    expect(first).toBe({ atom: 5, hydro: 6, mirvWarhead: 2 }[bomb]);
    // Both sides come at the same time.
    for (const side of [-1, 1])
      expect(isDrawn(pictures[first], (i) => side * x(i) > beside)).toBe(true);

    // How far up the middle one is, against when it is whole.
    const heights = pictures.map((picture) =>
      Math.max(
        ...picture.map((color, i) =>
          color >= 0 && Math.abs(x(i)) < 0.04 ? 0.48 - y(i) : 0,
        ),
      ),
    );
    const full = heights[heights.length - 1];
    const lead = {
      atom: [0.47, 0.72, 0.92, 1, 0.965, 1, 1, 1, 1, 1],
      hydro: [0.47, 0.64, 0.81, 0.94, 1, 0.96, 0.98, ...Array(7).fill(1)],
      mirvWarhead: [0.47, 0.86, 1, 1],
    }[bomb] as number[];
    lead.forEach((part, pose) => {
      expect(
        Math.abs(heights[pose] / full - part),
        `pose ${pose}`,
      ).toBeLessThan(0.05);
    });
  });
});

describe("its timing in the game", () => {
  beforeEach(() => {
    PendingImage.waiting.length = 0;
    vi.stubGlobal("Image", PendingImage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(NAMES)("opens as Impact lets go, and ends on time, on %s", (bomb) => {
    const { radius, release, hold: full } = BOMBS[bomb];
    for (const hold of [0, full / 2, full, 200])
      for (const speed of bomb === "hydro" ? [78, 312] : [45, 130]) {
        const { gl, state } = fakeBlastGl();
        const settings = { fx: { redrawnExplosions: true } } as RenderSettings;
        const pass = new FxBlastPass(gl, settings, () => false);
        let now = 0;
        pass.setTimeFn(() => now);
        getReady(pass, "crystal", bomb);
        const item = NukeExplosionAttributesSchema.parse({
          ...{ type: "crystal", nukeType: bomb, colors: ["#ffffff"] },
          ...{ size: 2 * radius, speed, transitionSpeed: 0, hold },
        });
        const params = attributesToExplosionParams(item)!;
        pass.push(5, 5, bomb, radius, 0, params);
        const life = calculateExplosionDurationMs(params, 0);
        const holdMs = Math.min(hold, 0.2 * life);
        const at = (ms: number) => {
          now = ms;
          state.uploads.length = 0;
          pass.tick();
          pass.draw(new Float32Array(9));
          return state.uploads.length > 0
            ? readBlast(state.uploads[0])
            : undefined;
        };
        // The shader starts the opening at this age, just after the hold.
        const { age, solidPace } = at(holdMs + 0.01)!;
        expect(age).toBeGreaterThan(solidPace);
        expect(age).toBeCloseTo(solidPace, 3);
        expect(solidPace).toBeLessThanOrEqual(Math.fround(release));
        if (hold === 0) expect(solidPace).toBe(0);
        else expect(at(holdMs / 2)!.age).toBe(0);
        expect(at(life - 1)!.age).toBeLessThan(1);
        expect(at(life + 1)).toBeUndefined();
      }
  });
});
