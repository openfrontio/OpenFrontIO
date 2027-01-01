/**
 * What the sliders may offer, against the real drawing: the passes for what they
 * limit themselves, and the shaders, run in JavaScript, for the rest.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { Config } from "@openfront/engine-lib/configuration/Config";
import {
  NukeExplosionAttributesSchema,
  type EffectType,
  type NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import {
  checkEffectAttributes,
  EFFECT_SETTINGS,
  effectStyle,
  isPixelsStyle,
  offersBomb,
  perBomb,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import { effectLimits } from "../../src/client/cosmetic-preview/checks";
import {
  DAMAGE_RADIUS,
  RING_STEPS,
  ringSpread,
} from "../../src/client/render/gl/passes/fx-pass/BlastLimits";
import {
  BLAST_STYLES,
  type BlastGroup,
} from "../../src/client/render/gl/passes/fx-pass/BlastStyles";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import { calculateExplosionDurationMs } from "../../src/client/render/gl/passes/fx-pass/FxShockwavePass";
import renderSettings from "../../src/client/render/gl/render-settings.json";
import type { RenderSettings } from "../../src/client/render/gl/RenderSettings";
import shockwaveFragSrc from "../../src/client/render/gl/shaders/fx/shockwave.frag.glsl?raw";
import { attributesToExplosionParams } from "../../src/client/WebGLFrameBuilder";
import { fakeBlastGl, pushReady, readBlast } from "./render/gl/BlastFixtures";
import { drawBlast } from "./render/gl/runBlastShader";

type Own = Record<string, unknown>;
const BOMBS = ["atom", "hydro", "mirvWarhead"] as const;
const COLORS = ["#ffd543", "#972e27"];

const settingsOf = (type: string, bomb: NukeExplosionType) =>
  effectStyle("nukeExplosion", type)!.settings.filter((s) =>
    offersBomb(s, bomb),
  );
/** Every explosion style on every bomb it is for. Classic has no settings. */
const CASES = EFFECT_SETTINGS.nukeExplosion.styles
  .filter((style) => style.type !== "classic")
  .flatMap((style) =>
    BOMBS.filter((bomb) => offersBomb(style, bomb)).map(
      (bomb) => [style.type, bomb] as const,
    ),
  );
/** An item with every setting at its default, but for its own. */
const item = (type: string, bomb: NukeExplosionType, own: Own = {}): Own => ({
  type,
  nukeType: bomb,
  colors: COLORS,
  ...Object.fromEntries(
    settingsOf(type, bomb).map((s) => [s.key, perBomb(s.default, bomb)]),
  ),
  ...own,
});
const limitsOf = (type: string, bomb: NukeExplosionType, own?: Own) =>
  effectLimits("nukeExplosion", item(type, bomb, own));
const paramsOf = (attributes: Own) =>
  attributesToExplosionParams(NukeExplosionAttributesSchema.parse(attributes));
/** The smallest, usual and largest size of a style. */
const sizesOf = (type: string, bomb: NukeExplosionType) => {
  const size = settingsOf(type, bomb).find((s) => s.key === "size")!;
  return [size.min, size.default, size.max].map((s) => perBomb(s, bomb));
};
const rangeOf = (type: string, bomb: NukeExplosionType, key: string) => {
  const setting = settingsOf(type, bomb).find((s) => s.key === key)!;
  const { min, max } = setting;
  return { min: perBomb(min, bomb), max: perBomb(max, bomb), setting };
};

/** What the shader gets for an item, and how long Impact holds it. */
function drawn(attributes: Own, age = 0) {
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions: true } } as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  let now = 0;
  pass.setTimeFn(() => now);
  const bomb = attributes.nukeType as NukeExplosionType;
  const params = paramsOf(attributes);
  expect(pushReady(pass, 5, 5, bomb, DAMAGE_RADIUS[bomb], 0, params)).toBe(
    true,
  );
  const { groups } = pass as unknown as {
    groups: { active: { holdMs: number; durationMs: number }[] }[];
  };
  const { holdMs, durationMs } = groups.flatMap((g) => g.active)[0];
  now = age * durationMs;
  pass.tick();
  pass.draw(new Float32Array(9));
  return { ...readBlast(state.uploads[0]), holdMs };
}

/** Whether two items look the same at every one of a few ages. */
function looksSame(a: Own, b: Own): boolean {
  const { group } = BLAST_STYLES[a.type as keyof typeof BLAST_STYLES];
  const source = BLAST_SOURCES[group as BlastGroup];
  return [0.3, 0.45, 0.6].every((age) => {
    const [one, two] = [a, b].map((of) =>
      drawBlast(source, drawn({ ...of, hold: 0 }, age), 90),
    );
    expect(one.some((col) => col >= 0)).toBe(true);
    return one.every((col, i) => col === two[i]);
  });
}

it("knows the ordinary bombs' damage radii", () => {
  const config = new Config({} as never, false);
  const outer = (unit: UnitType) => config.nukeMagnitudes(unit).outer;
  expect(DAMAGE_RADIUS).toEqual({
    atom: outer(UnitType.AtomBomb),
    hydro: outer(UnitType.HydrogenBomb),
    mirvWarhead: outer(UnitType.MIRVWarhead),
  });
});

describe("every style on every bomb", () => {
  it.each(CASES)("%s on %s has its own settings, narrowed", (type, bomb) => {
    for (const size of sizesOf(type, bomb)) {
      const { settings } = limitsOf(type, bomb, { size });
      expect(Object.keys(settings)).toEqual(
        settingsOf(type, bomb).map((s) => s.key),
      );
      for (const [key, { min, max }] of Object.entries(settings)) {
        const range = rangeOf(type, bomb, key);
        const why = `${key} at size ${size}`;
        expect(min, why).toBeGreaterThanOrEqual(range.min);
        expect(max, why).toBeLessThanOrEqual(range.max);
        expect(min, why).toBeLessThanOrEqual(max);
        if (range.setting.integer) {
          expect([min, max].every(Number.isInteger), why).toBe(true);
        }
      }
    }
  });

  it.each(CASES)("%s on %s holds its defaults", (type, bomb) => {
    const { settings } = limitsOf(type, bomb);
    for (const { key, default: value } of settingsOf(type, bomb)) {
      expect(perBomb(value, bomb), key).toBeGreaterThanOrEqual(
        settings[key].min,
      );
      expect(perBomb(value, bomb), key).toBeLessThanOrEqual(settings[key].max);
    }
  });

  it.each(CASES)(
    "%s on %s lasts as long as the game plays it",
    (type, bomb) => {
      const speeds = rangeOf(type, bomb, "speed");
      for (const size of sizesOf(type, bomb)) {
        for (const speed of [speeds.min, undefined, speeds.max]) {
          const own = speed === undefined ? { size } : { size, speed };
          const { seconds, settings } = limitsOf(type, bomb, own);
          const played = (more: Own = {}) =>
            calculateExplosionDurationMs(
              paramsOf(item(type, bomb, { ...own, ...more })),
              0,
            );
          expect(seconds! * 1000).toBeCloseTo(played(), 6);
          // Past its limits the speed changes nothing.
          const { min, max } = settings.speed;
          expect(played({ speed: speeds.min })).toBeCloseTo(
            played({ speed: min }),
            6,
          );
          expect(played({ speed: speeds.max })).toBeCloseTo(
            played({ speed: max }),
            6,
          );
          expect(played({ speed: min * 1.01 })).toBeLessThan(
            played({ speed: min }),
          );
          expect(played({ speed: max * 0.99 })).toBeGreaterThan(
            played({ speed: max }),
          );
        }
      }
    },
  );
});

describe("seconds and speed", () => {
  it("a wide, slow Shockwave stops at 15 seconds", () => {
    const own = { size: 480, speed: 1 };
    const { seconds, settings } = limitsOf("shockwave", "hydro", own);
    expect(seconds).toBe(15);
    expect(settings.speed).toEqual({ min: 32, max: 1000, hasEffect: true });
  });

  it("a tiny one stops at a tenth of a second", () => {
    for (const type of ["shockwave", "sparkles", "embers", "pixelsSlam"]) {
      const { seconds, settings } = limitsOf(type, "atom", {
        size: 10,
        speed: 400,
      });
      expect(seconds, type).toBe(0.1);
      expect(settings.speed, type).toEqual({
        min: 1,
        max: 100,
        hasEffect: true,
      });
    }
  });
});

describe("hold", () => {
  const HELD = CASES.filter(([type, bomb]) =>
    settingsOf(type, bomb).some((s) => s.key === "hold"),
  );

  it.each(HELD)("stops where the game stops holding %s on %s", (type, bomb) => {
    const speeds = rangeOf(type, bomb, "speed");
    for (const size of sizesOf(type, bomb))
      for (const speed of [speeds.min, speeds.max]) {
        const own = { size, speed };
        const { max, hasEffect } = limitsOf(type, bomb, own).settings.hold;
        const held = (hold: number) =>
          drawn(item(type, bomb, { ...own, hold })).holdMs;
        expect(hasEffect).toBe(true);
        expect(held(max)).toBe(max);
        // It can go on for less than a millisecond more.
        expect(held(200)).toBeLessThan(max + 1);
      }
  });

  it("is a fifth of the length, in whole milliseconds", () => {
    const most = (type: string, bomb: NukeExplosionType, own?: Own) =>
      limitsOf(type, bomb, own).settings.hold.max;
    expect(most("crystal", "mirvWarhead")).toBe(80); // 400 ms, and its default
    expect(most("mushroom", "mirvWarhead")).toBe(87); // 439 ms
    expect(most("pixelsSlam", "atom")).toBe(200); // the list's own
    expect(most("pixelsSlam", "atom", { size: 10, speed: 400 })).toBe(20);
  });
});

describe("transitionSpeed", () => {
  const has = (type: string, colors: unknown) =>
    limitsOf(type, "atom", { colors }).settings.transitionSpeed.hasEffect;
  const [red, green] = ["#ff0000", "#00ff00"];
  const OLD = ["shockwave", "sparkles", "embers"];
  const NEW = CASES.filter(([, bomb]) => bomb === "atom")
    .map(([type]) => type)
    .filter((type) => !OLD.includes(type));

  it.each(OLD)("needs two colours that differ on the old %s", (type) => {
    expect(has(type, [red, green])).toBe(true);
    expect(has(type, [red, red, green])).toBe(true);
    expect(has(type, [red])).toBe(false);
    // However they are written, and without what the game leaves out.
    expect(has(type, [red, "#F00", "rgb(255, 0, 0)"])).toBe(false);
    expect(has(type, [red, "nope", 7, null])).toBe(false);
    expect(has(type, [red, red, red, red, green])).toBe(false);
    for (const none of [undefined, [], "red", [1, 2], null])
      expect(has(type, none)).toBe(false);
  });

  it.each(NEW)("moves through the shades of a single colour on %s", (type) => {
    for (const colors of [
      ...[[red], [red, red], [red, red, red], [red, green]],
      ...[["#000000"], ["#ffffff"], [red, red, red, green]],
      ...[undefined, [], "red", ["nope"]], // the game's own purple
    ])
      expect(has(type, colors), String(colors)).toBe(true);
    // Four inks that are all the same: nothing to move through.
    expect(has(type, [red, red, "#f00", red])).toBe(false);
    expect(has(type, [red, red, red, red, green])).toBe(false);
    // Darker black is black.
    expect(has(type, ["#000", "#000000"])).toBe(false);
  });

  it("is what the pass draws with", () => {
    for (const colors of [
      [red],
      [red, red],
      [red, red, red, red],
      ["#000", "#000"],
    ]) {
      const inks = (transitionSpeed: number) =>
        drawn(item("boil", "atom", { colors, transitionSpeed }), 0.5).inks;
      const same = JSON.stringify(inks(0)) === JSON.stringify(inks(1));
      expect(has("boil", colors), String(colors)).toBe(!same);
    }
  });
});

describe("pixelSize", () => {
  const WITH = CASES.filter(([type, bomb]) =>
    settingsOf(type, bomb).some((s) => s.key === "pixelSize"),
  );

  it.each(WITH)("stops where the game stops, for %s on %s", (type, bomb) => {
    const list = rangeOf(type, bomb, "pixelSize");
    for (const size of sizesOf(type, bomb)) {
      const { max, hasEffect } = limitsOf(type, bomb, { size }).settings
        .pixelSize;
      const got = (pixelSize: number) =>
        drawn(item(type, bomb, { size, pixelSize })).pixelSize;
      if (max > 1) expect(got(max)).toBe(max);
      if (max < list.max) expect(got(max + 1)).toBeLessThan(max + 1);
      expect(hasEffect).toBe(got(list.max) > got(1));
    }
  });

  it("follows each style's own least number of art pixels", () => {
    const most = (type: string, bomb: NukeExplosionType, size: number) =>
      limitsOf(type, bomb, { size }).settings.pixelSize;
    expect(most("boil", "atom", 60).max).toBe(3); // 30 / 10
    // 12 / 10: no room for 2, but an item that has it is drawn a little coarser.
    expect(most("boil", "atom", 24)).toEqual({
      ...{ min: 1, max: 1, hasEffect: true },
    });
    expect(most("skull", "atom", 24)).toEqual({
      ...{ min: 1, max: 1, hasEffect: false }, // 12 / 15
    });
    expect(most("circuit", "hydro", 200).max).toBe(4); // 100 / 25
    expect(most("circuit", "hydro", 120).max).toBe(2); // 60 / 25
    expect(most("skull", "hydro", 80).max).toBe(2); // 40 / 15
  });
});

describe("Pixels' block size", () => {
  const PIXELS = CASES.filter(([type]) => isPixelsStyle(type));

  it.each(PIXELS)("stops where the game stops, for %s on %s", (type, bomb) => {
    for (const size of sizesOf(type, bomb)) {
      const { min, max } = limitsOf(type, bomb, { size }).settings.thickness;
      const got = (thickness: number) =>
        drawn(item(type, bomb, { size, thickness })).knobs[0];
      expect(min).toBe(2);
      expect(got(max)).toBeCloseTo(max, 5);
      expect(got(12)).toBeCloseTo(max, 5);
      expect(got(max - 0.1)).toBeLessThan(got(max));
    }
  });

  it("is 12 at most, and smaller on a small blast", () => {
    const most = (bomb: NukeExplosionType, size: number) =>
      limitsOf("pixelsSlam", bomb, { size }).settings.thickness.max;
    expect(most("hydro", 250)).toBe(12);
    expect(most("mirvWarhead", 80)).toBe(12); // 18 / 1.42 is 12.7
    expect(most("atom", 10)).toBeCloseTo(3.521, 3); // 5 / 1.42
    // The rings keep the list's thickness: that isn't in blocks.
    expect(
      limitsOf("shockwave", "atom", { size: 10 }).settings.thickness.max,
    ).toBe(40);
  });
});

describe("the ring's weight", () => {
  /**
   * The new Shockwave at one of its 26 steps, art pixel by art pixel, as the pass
   * gives it to the shader beside its burst.
   */
  const ring = (size: number, thickness: number, step: number, seed: number) =>
    drawBlast(
      BLAST_SOURCES.base,
      {
        ...drawn(item("boil", "atom")),
        ...{ kind: BLAST_STYLES.shockwaveRing.kind, radius: size / 2, seed },
        ...{ age: (step + 0.5) / RING_STEPS, knobs: [thickness, 0, 0] },
        solidPace: ringSpread(step, size / 2, DAMAGE_RADIUS.atom, false),
      },
      Math.ceil(size / 2),
    ).join();
  // When the ring starts, grows, and goes piece by piece.
  const STEPS = [2, 5, 9, 10, 14, 19, 22, 23, 24, 25];
  const ALL_STEPS = Array.from({ length: 26 }, (_, step) => step);
  /** Whether two weights give the same picture all along, in a few looks. */
  const isSame = (
    size: number,
    a: number,
    b: number,
    steps = size > 24 ? STEPS : ALL_STEPS,
  ) =>
    [3, 27, 62].every((seed) =>
      steps.every(
        (step) => ring(size, a, step, seed) === ring(size, b, step, seed),
      ),
    );
  const weightOf = (bomb: NukeExplosionType, size: number) =>
    limitsOf("shockwaveRing", bomb, { size }).settings.thickness;

  it.each([
    ["atom", 20, 1.757, 2.73],
    ["atom", 40, 1.793, 6.63],
    ["atom", 64, 1.871, 11.31],
    ["mirvWarhead", 48, 1.831, 3],
    ["mirvWarhead", 64, 1.871, 3],
    ["mirvWarhead", 96, 1.793, 3],
  ] as const)("on %s, %i wide, goes from %f to %f", (bomb, size, low, high) => {
    const { min, max, hasEffect } = weightOf(bomb, size);
    expect(hasEffect).toBe(true);
    expect(min).toBeCloseTo(low, 2);
    expect(max).toBeCloseTo(high, 2);
    const list = rangeOf("shockwaveRing", bomb, "thickness");
    expect(isSame(size, list.min, min)).toBe(true);
    expect(isSame(size, list.max, max)).toBe(true);
    // And not before.
    if (size === 20) expect(isSame(size, min, max)).toBe(false);
    else expect(isSame(size, min, min + 0.3)).toBe(false);
    if (max < list.max) expect(isSame(size, max - 0.3, max)).toBe(false);
  });

  it("has a low end only on a big one", () => {
    for (const [bomb, size] of [
      ["atom", 210],
      ["hydro", 480],
    ] as const) {
      const { min, max } = weightOf(bomb, size);
      expect(max).toBe(15);
      expect(min).toBeGreaterThan(1.5);
      expect(min).toBeLessThan(1.7);
      expect(isSame(size, 0.1, min, [4])).toBe(true); // one of its thickest
      expect(isSame(size, 0.1, min + 0.5, [4])).toBe(false);
    }
  }, 30_000); // big pictures

  it("does nothing on a tiny one, which is all rim", () => {
    for (const size of [10, 14, 19]) {
      expect(weightOf("atom", size)).toEqual({
        ...{ min: 0.1, max: 15, hasEffect: false },
      });
      expect(isSame(size, 0.1, 15)).toBe(true);
    }
  });

  it("goes no lower than half a tile for the old Embers", () => {
    for (const bomb of BOMBS)
      expect(limitsOf("embers", bomb).settings.thickness).toEqual({
        ...{ min: 0.5, max: 40, hasEffect: true },
      });
    // As their shader has it.
    expect(shockwaveFragSrc).toContain("float block = max(vThickness, 0.5);");
    for (const type of ["shockwave", "sparkles"])
      expect(limitsOf(type, "atom").settings.thickness.min, type).toBe(0.1);
  });
});

describe("limits in the shaders", () => {
  /** Checks a setting that stops at `max`: the picture does, and not before. */
  function stopsAt(
    type: string,
    bomb: NukeExplosionType,
    key: string,
    own: Own,
    expected: number,
    step: number,
  ) {
    const { max, hasEffect } = limitsOf(type, bomb, own).settings[key];
    const list = rangeOf(type, bomb, key).max;
    expect(max).toBeCloseTo(expected, 2);
    expect(hasEffect).toBe(true);
    const at = (value: number) => item(type, bomb, { ...own, [key]: value });
    if (max < list) expect(looksSame(at(max), at(list))).toBe(true);
    expect(looksSame(at(max - step), at(max))).toBe(false);
  }

  it.each([
    ["atom", { cuts: 3 }, 0.45],
    ["atom", { cuts: 5 }, 0.36],
    ["atom", { cuts: 5, size: 24 }, 0.36],
    ["hydro", { cuts: 5 }, 0.36],
    ["hydro", { cuts: 5, size: 80 }, 0.36],
    ["mirvWarhead", { cuts: 5 }, 0.36],
    ["mirvWarhead", { cuts: 5, size: 14 }, 0.36],
  ] as const)("Claw's spacing on %s with %o", (bomb, own, expected) => {
    stopsAt("claw", bomb, "spacing", own, expected, 0.05);
  });

  it.each([
    ["atom", 0.134, 0.268],
    ["atom", 0.2, 0.4],
    ["hydro", 0.134, 0.268],
    ["hydro", 0.2, 0.4],
    ["mirvWarhead", 0.2, 0.4],
  ] as const)(
    "a single cut of Claw on %s, %f thick, is trimmed up to %f",
    (bomb, cutThickness, expected) => {
      const own = { cuts: 1, cutThickness };
      stopsAt("claw", bomb, "spacing", own, expected, 0.06);
    },
  );

  it("a thin single cut of Claw isn't trimmed at all", () => {
    for (const bomb of BOMBS)
      for (const cutThickness of [0.08, 0.1]) {
        const at = (spacing: number) =>
          item("claw", bomb, { cuts: 1, cutThickness, spacing });
        const { spacing } = effectLimits("nukeExplosion", at(0.32)).settings;
        expect(spacing.hasEffect).toBe(false);
        expect(looksSame(at(0.2), at(0.45))).toBe(true);
      }
  });

  it("a low spacing makes a single cut of Claw narrower", () => {
    const { help } = rangeOf("claw", "atom", "spacing").setting;
    expect(help).toBe(
      "How far apart the cuts are. With a single cut, a low number makes it narrower.",
    );
    for (const bomb of BOMBS) {
      const area = (spacing: number) =>
        drawBlast(
          BLAST_SOURCES.shapes,
          drawn(item("claw", bomb, { cuts: 1, hold: 0, spacing }), 0.5),
          90,
        ).filter((ink) => ink >= 0).length;
      const widths = [0.2, 0.23, 0.268].map(area);
      expect(widths[0], bomb).toBeLessThan(widths[1]);
      expect(widths[1], bomb).toBeLessThan(widths[2]);
      expect(area(0.45), bomb).toBe(widths[2]);
    }
  });

  it.each([
    ["atom", {}, 0.0805],
    ["atom", { pixelSize: 2 }, 0.14], // its plates have stopped too
    ["atom", { size: 24 }, 0.14],
    ["atom", { plateCount: 2 }, 0.05],
    ["hydro", {}, 0.0725],
    ["hydro", { pixelSize: 6, plateCount: 6 }, 0.14],
  ] as const)("Crust's seams on %s with %o start at %f", (bomb, own, low) => {
    const { min, max, hasEffect } = limitsOf("crust", bomb, own).settings.seams;
    expect(min).toBeCloseTo(low, 4);
    expect(max).toBe(0.25);
    expect(hasEffect).toBe(true);
    const at = (seams: number) => item("crust", bomb, { ...own, seams });
    expect(looksSame(at(0.05), at(min))).toBe(true);
    expect(looksSame(at(min), at(min + 0.02))).toBe(false);
  });

  it.each([
    ["atom", {}, 3],
    ["atom", { size: 24 }, 1.36],
    ["atom", { tracks: 5 }, 2.04],
    ["hydro", { tracks: 5, size: 80 }, 1.23],
    ["mirvWarhead", { size: 20 }, 1.7],
  ] as const)("Circuit's track width on %s with %o", (bomb, own, expected) => {
    // A narrower track can fall on the same pixels: a big step.
    const step = expected > 2 ? 1 : 0.4;
    const floor = limitsOf("circuit", bomb, own).settings.trackWidth.min;
    stopsAt(
      "circuit",
      bomb,
      "trackWidth",
      own,
      expected,
      Math.min(step, expected - floor),
    );
  });

  it("Circuit's tracks are no thinner than about an art pixel", () => {
    const big = { pixelSize: 3 };
    const { min, max } = limitsOf("circuit", "hydro", big).settings.trackWidth;
    expect(min).toBeCloseTo(2.09, 2);
    expect(max).toBe(3);
    const hydro = (trackWidth: number) =>
      item("circuit", "hydro", { ...big, trackWidth });
    expect(looksSame(hydro(1), hydro(min))).toBe(true);
    expect(looksSame(hydro(min), hydro(max))).toBe(false);
    // With five tracks and big pixels there is no room for a wider one either.
    const five = { pixelSize: 2, tracks: 5 };
    const { trackWidth } = limitsOf("circuit", "atom", five).settings;
    expect(trackWidth.hasEffect).toBe(false);
    expect(trackWidth.min).toBe(trackWidth.max);
    const atom = (width: number) =>
      item("circuit", "atom", { ...five, trackWidth: width });
    expect(looksSame(atom(1), atom(3))).toBe(true);
  });

  it.each([
    ["atom", {}, 1.6],
    ["atom", { tracks: 5 }, 1.08],
    ["atom", { tracks: 5, size: 24 }, 0.93],
    ["atom", { tracks: 5, pixelSize: 2 }, 0.93],
    ["hydro", { tracks: 5 }, 1.31],
    ["hydro", { tracks: 5, pixelSize: 4 }, 1.11],
    ["mirvWarhead", { size: 14 }, 1.6],
  ] as const)(
    "Circuit's terminal size on %s with %o",
    (bomb, own, expected) => {
      stopsAt("circuit", bomb, "terminalSize", own, expected, 0.2);
    },
  );

  it.each([
    ["atom", {}, 6],
    ["atom", { pixelSize: 2 }, 3],
    ["atom", { size: 24 }, 3], // its pixels shrink to a fifteenth
    ["hydro", { pixelSize: 6 }, 3.33],
    ["hydro", { size: 80 }, 3],
  ] as const)("Crust's plates on %s with %o", (bomb, own, expected) => {
    stopsAt("crust", bomb, "plateCount", own, expected, 0.05);
  });
});

describe("whatever it is given", () => {
  it("uses the defaults for what is missing or no number", () => {
    const usual = limitsOf("circuit", "hydro");
    const { type, nukeType, colors } = item("circuit", "hydro");
    const bare = { type, nukeType, colors };
    expect(effectLimits("nukeExplosion", bare)).toEqual(usual);
    for (const bad of [NaN, "9", null, {}, [], undefined, true]) {
      const all = Object.fromEntries(
        settingsOf("circuit", "hydro").map((s) => [s.key, bad]),
      );
      expect(effectLimits("nukeExplosion", { ...bare, ...all })).toEqual(usual);
    }
  });

  it("takes an unknown bomb for an atom bomb", () => {
    for (const nukeType of [undefined, "mirv", 7, "toString"]) {
      expect(limitsOf("boil", "atom", { nukeType })).toEqual(
        limitsOf("boil", "atom"),
      );
    }
  });

  it("has nothing for an unknown effect, style or a bomb it isn't for", () => {
    const none = { settings: {} };
    const ask = (type: unknown, attributes: unknown) =>
      effectLimits(type as EffectType, attributes as Own);
    for (const type of ["nope", "toString", "__proto__", undefined, null, 3])
      expect(ask(type, { type: "boil" })).toEqual(none);
    for (const type of ["nope", "toString", undefined, null, 3, {}])
      expect(ask("nukeExplosion", { type })).toEqual(none);
    for (const attributes of [undefined, null, 3, "boil", []])
      expect(ask("nukeExplosion", attributes)).toEqual(none);
    expect(
      ask("nukeExplosion", { type: "sparklesStars", nukeType: "mirvWarhead" }),
    ).toEqual(none);
  });

  it("gives the list's ranges for the other effects, and no length", () => {
    expect(effectLimits("nukeTrail", { type: "spiral" })).toEqual({
      settings: {
        radius: { min: 0.1, max: 20, hasEffect: true },
        strands: { min: 1, max: 8, hasEffect: true },
        rotationSpeed: { min: -10, max: 10, hasEffect: true },
      },
    });
  });

  // BlastLimits.ts has its own copy of the number: the JSON would put every render
  // setting into the preview package's server entry.
  it("says Classic plays for as long as the normal explosion's ring", () => {
    const { nukeShockwaveDurationMs } = renderSettings.fx;
    for (const bomb of BOMBS) {
      expect(limitsOf("classic", bomb).seconds).toBe(
        nukeShockwaveDurationMs / 1000,
      );
    }
  });

  it("refuses nothing: a value past a limit can still be saved", () => {
    const attributes = item("claw", "atom", { cuts: 5, spacing: 0.45 });
    const { spacing } = effectLimits("nukeExplosion", attributes).settings;
    expect(spacing.max).toBeLessThan(0.45);
    expect(checkEffectAttributes("nukeExplosion", attributes).ok).toBe(true);
  });
});
