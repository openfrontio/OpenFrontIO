/**
 * The table of explosion styles against their shaders and the settings list.
 * Tests can't run a shader, so these check that it has the style at all, and
 * that its settings arrive in the order it reads them in.
 */

import {
  NukeExplosionAttributesSchema,
  type NukeExplosionType,
} from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  isKnobStyle,
  type KnobStyle,
  NEW_EXPLOSION_STYLES,
  type NewExplosionStyle,
  perBomb,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import {
  BLAST_STYLES,
  type BlastGroup,
  type BlastStyle,
  BURST_KIND,
} from "../src/client/render/gl/passes/fx-pass/BlastStyles";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { RenderSettings } from "../src/client/render/gl/RenderSettings";
import { attributesToExplosionParams } from "../src/client/WebGLFrameBuilder";
import {
  fakeBlastGl,
  pushReady,
  readBlast,
} from "./client/render/gl/BlastFixtures";
import { drawBlast } from "./client/render/gl/runBlastShader";

const ALL = Object.entries(BLAST_STYLES) as [
  keyof typeof BLAST_STYLES,
  BlastStyle,
][];
/** A group's shader, without comments. */
const codeOf = (group: BlastGroup) =>
  BLAST_SOURCES[group].replace(/\/\/.*/g, "");
/** What is in its main(). */
const mainOf = (group: BlastGroup) =>
  codeOf(group).match(/^void main\(\) \{\n([^]*?)^\}/m)![1];
const isDrawnBy = (source: string, kind: number) =>
  new RegExp(`\\bkind\\s*==\\s*${kind}\\b`).test(source);

const DAMAGE_RADIUS = { atom: 30, hydro: 100, mirvWarhead: 18 };

function makePass() {
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions: true } } as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  pass.setTimeFn(() => 0);
  return { pass, state };
}

function explosion(
  type: NewExplosionStyle,
  nukeType: NukeExplosionType,
  own: Record<string, number> = {},
) {
  // Through the shop's schema, as a player's item comes.
  const item = NukeExplosionAttributesSchema.parse({
    type,
    nukeType,
    colors: ["#ffffff"],
    size: 2 * DAMAGE_RADIUS[nukeType],
    speed: 70,
    transitionSpeed: 0,
    ...own,
  });
  return attributesToExplosionParams(item);
}

/** What the shader gets for a style's own settings on a bomb. */
function drawn(...args: Parameters<typeof explosion>) {
  const { pass, state } = makePass();
  const [type, bomb] = args;
  const params = explosion(...args);
  expect(pushReady(pass, 5, 5, bomb, DAMAGE_RADIUS[bomb], 0, params)).toBe(
    true,
  );
  pass.tick();
  pass.draw(new Float32Array(9));
  const blast = readBlast(state.uploads[0]);
  expect(blast.kind).toBe(BLAST_STYLES[type].kind);
  return blast;
}

/**
 * How far out a look of a blast of this radius gets, in tiles, in the seven steps when
 * it is widest. The ends of its first two settings take turns: every four looks in a row
 * have each step with each of them. Nearer the middle than `from` (0 to 1) it isn't
 * looked at: that takes long.
 */
function reachOf(
  type: KnobStyle,
  bomb: NukeExplosionType,
  radius: number,
  seed: number,
  from: number,
): number {
  const { pass, state } = makePass();
  const item = explosion(type, bomb);
  expect(pushReady(pass, 5, 5, bomb, radius, 0, item)).toBe(true);
  pass.tick();
  pass.draw(new Float32Array(9));
  const plain = readBlast(state.uploads[0]);
  const { pixelSize } = plain;
  const side = 2 * Math.ceil(plain.radius / pixelSize - 1e-4);
  const [first, second] = effectStyle("nukeExplosion", type)!
    .settings.slice(4, 6)
    .map((s) => [s.min, s.max].map((end) => perBomb(end, bomb)));
  const source = BLAST_SOURCES[BLAST_STYLES[type].group];
  let widest = 0;
  for (let step = 5; step < 12; step++) {
    const ends = (seed + step) % 4;
    const knobs = [first[ends % 2], second[ends >> 1], plain.knobs[2]];
    const blast = { ...plain, seed, knobs, age: (step + 0.5) / 12 };
    drawBlast(source, blast, side, from).forEach((ink, at) => {
      if (ink < 0) return;
      // Its art pixel's furthest corner.
      const [x, y] = [at % side, Math.floor(at / side)].map((n) => {
        const at = ((2 * n + 1) / side - 1) * plain.radius;
        const art = Math.floor(at / pixelSize) + 0.5;
        return (Math.abs(art) + 0.5) * pixelSize;
      });
      widest = Math.max(widest, Math.hypot(x, y));
    });
  }
  return widest;
}

it("lists exactly the 22 new styles, each with its own number", () => {
  expect(Object.keys(BLAST_STYLES).sort()).toEqual(
    [
      "shockwaveRing",
      "sparklesStars",
      "pixelsSlam",
      "pixelsSplit",
      "pixelsSurge",
      "boil",
      "whorl",
      "shatter",
      "spill",
      "crust",
      "thunder",
      "claw",
      "mushroom",
      "implode",
      "skull",
      "circuit",
      "crystal",
      "bloom",
      "glitch",
      "fireworksPeony",
      "fireworksWillow",
      "fireworksFinale",
    ].sort(),
  );
  const kinds = ALL.map(([, s]) => s.kind);
  expect(new Set([...kinds, BURST_KIND]).size).toBe(23);
});

it("names the pose to hold for exactly the styles that offer Impact", () => {
  for (const [type, { holdAge }] of ALL) {
    const { settings } = effectStyle("nukeExplosion", type)!;
    const isOffered = settings.some((s) => s.key === "hold");
    expect(holdAge !== undefined, type).toBe(isOffered);
  }
  // These two hold their very first pose.
  expect(BLAST_STYLES.pixelsSlam.holdAge).toBe(0);
  expect(BLAST_STYLES.crystal.holdAge).toBe(0);
  // The shapes fade in first, and change pose 12 times: a hold right on a
  // change could show either pose.
  for (const [type, { group, holdAge }] of ALL) {
    if (group !== "shapes" || holdAge === undefined) continue;
    expect(holdAge, type).toBeGreaterThan(0.055);
    expect((holdAge * 12) % 1, type).toBeGreaterThan(0.1);
    expect((holdAge * 12) % 1, type).toBeLessThan(0.9);
  }
});

it("has a still picture of every style, well inside a pose", () => {
  const STEPS = { base: [32], shapes: [12], pictures: [10, 23, 32] };
  for (const [type, { group, stillAge }] of ALL) {
    expect(stillAge, type).toBeGreaterThan(0.1);
    expect(stillAge, type).toBeLessThan(0.7);
    // Right on a change it could show either pose.
    const steps = group in STEPS ? STEPS[group as "shapes"] : STEPS.pictures;
    for (const count of steps) {
      expect((stillAge * count) % 1, `${type}, ${count}`).toBeGreaterThan(0.03);
      expect((stillAge * count) % 1, `${type}, ${count}`).toBeLessThan(0.97);
    }
  }
});

it("every style has a branch in its group's main()", () => {
  const missing = ALL.filter(([, s]) => !isDrawnBy(mainOf(s.group), s.kind));
  expect(missing.map(([type]) => type)).toEqual([]);
});

// Direct3D's compiler can lose the art, or the whole context, without an error
// when a discard is in a branch with a big function.
// Only paint() and artPixel() in common.glsl have one.
it("every shader leaves pixels out in main() only, outside its branches", () => {
  for (const group of Object.keys(BLAST_SOURCES) as BlastGroup[]) {
    const code = codeOf(group);
    expect(code, group).not.toMatch(/\bdiscard\b/);
    // main()'s own lines have two spaces before them, those in a branch more.
    const paints = mainOf(group).match(/^ {2}paint\(col\);\s*$/gm);
    expect(paints, group).toHaveLength(1);
    expect(code.match(/\bpaint\(/g), group).toHaveLength(1);
    // The base group has none: its styles do their own sums.
    const artPixels = mainOf(group).match(
      /^ {2}vec2 p = artPixel\(.*\);\s*$/gm,
    );
    const expected = group === "base" ? 0 : 1;
    expect(artPixels ?? [], group).toHaveLength(expected);
    expect(code.match(/\bartPixel\(/g) ?? [], group).toHaveLength(expected);
  }
});

// A constant of the small drawing, not a setting: they once were thinner, and too
// hard to see on the map.
it("draws wide trails on a warhead", () => {
  const [, tinyWillow] = codeOf("fireworks").split("int tinyWillow(");
  expect(tinyWillow).toMatch(/abs\(g\.y - y\) < 1\.1 \* sqrt\(/);
});

// They once all broke into the same dark patches, and couldn't be told apart.
it("only Boil and Crust go out in chunks, the other shapes in their own way", () => {
  const main = mainOf("shapes");
  expect(main).toContain("if (kind <= 1 && t >= 0.66) {");
  expect(main.match(/\bchunk = /g)).toHaveLength(1);
  // On a hydrogen bomb Spill and Claw draw their own second burst; the others have none.
  expect(main).toContain(
    "if (big > 0.5 && PLAIN < 0.5 && t > 0.16 && kind < 2) {",
  );
  const own = ALL.filter(([, s]) => s.group === "shapes" && s.kind > 1);
  expect(own.map(([type]) => type).sort()).toEqual(
    ["whorl", "shatter", "thunder", "spill", "claw"].sort(),
  );
  // An early return beside an atan can break Direct3D's compiler.
  for (const [type] of own) {
    const [, rest] = codeOf("shapes").split(`int ${type}(`);
    const body = rest.slice(0, rest.indexOf("\n}"));
    expect(body.match(/\breturn\b/g), type).toHaveLength(1);
    expect(body, type).toMatch(/\n {2}return col;$/);
  }
});

// Three or four arms or bent lines turning the same way around a middle could be
// misread. An item can still have a number of them.
describe("never three or four of the same around a middle", () => {
  describe("where it is drawn, past the settings list's own limits", () => {
    /** What the shader gets when these knobs reach the pass as they are. */
    const passed = (
      type: NewExplosionStyle,
      bomb: NukeExplosionType,
      knobs: [number, number, number],
    ) => {
      const { pass, state } = makePass();
      const params = { ...explosion(type, bomb), knobs };
      expect(pushReady(pass, 5, 5, bomb, DAMAGE_RADIUS[bomb], 0, params)).toBe(
        true,
      );
      pass.tick();
      pass.draw(new Float32Array(9));
      return readBlast(state.uploads[0]).knobs;
    };
    const stored = (...knobs: number[]) => [...new Float32Array(knobs)];

    // Every pair of settings has been looked at within these, and none past them. With
    // less bend Thunder looks like Shockwave.
    it.each(["atom", "hydro", "mirvWarhead"] as const)(
      "Whorl, Thunder and Shatter keep to their settings' limits on %s",
      (bomb) => {
        const LIMITS = {
          whorl: { low: [0, 0.15], high: [4, 0.5], inside: [0.3, 0.17] },
          thunder: { low: [0.15, 0.06], high: [0.4, 0.2], inside: [0.3, 0.17] },
          shatter: { low: [0.25, 0.25], high: [0.48, 0.7], inside: [0.3, 0.6] },
        };
        for (const type of ["whorl", "thunder", "shatter"] as const) {
          const { low, high, inside } = LIMITS[type];
          const got = (...knobs: number[]) =>
            passed(type, bomb, [knobs[0], knobs[1], 0]);
          expect(got(-9, -9)).toEqual(stored(...low, 0));
          expect(got(99, 99)).toEqual(stored(...high, 0));
          expect(got(low[0], high[1])).toEqual(stored(low[0], high[1], 0));
          expect(got(...inside)).toEqual(stored(...inside, 0));
        }
        // And the same through an item, which can also leave it out.
        const bent = (bend?: number) =>
          drawn("thunder", bomb, bend === undefined ? {} : { bend }).knobs[0];
        expect([0, 0.14, 0.15, 0.2, 0.8, undefined].map(bent)).toEqual(
          stored(0.15, 0.15, 0.15, 0.2, 0.4, 0.4),
        );
      },
    );

    // Twelve petals or points could be misread. An item from before can still have them.
    it.each([
      ["bloom", "petals", "atom"],
      ["bloom", "petals", "hydro"],
      ["spill", "peaks", "atom"],
      ["spill", "peaks", "hydro"],
    ] as const)("%s has eleven %s at most on %s", (type, key, bomb) => {
      for (const count of [12, 13, 99]) {
        expect(passed(type, bomb, [count, 0.3, 0.4])).toEqual(
          stored(11, 0.3, 0.4),
        );
        expect(drawn(type, bomb, { [key]: count }).knobs[0]).toBe(11);
      }
      for (const count of [7, 8, 9, 10, 11]) {
        expect(passed(type, bomb, [count, 0.3, 0.4])).toEqual(
          stored(count, 0.3, 0.4),
        );
        expect(drawn(type, bomb, { [key]: count }).knobs[0]).toBe(count);
      }
    });

    // Drawn small, eleven around a dark middle still come close to one.
    it("Bloom has eight petals at most on a warhead", () => {
      const petals = (count: number) => [
        passed("bloom", "mirvWarhead", [count, 0.3, 0.4])[0],
        drawn("bloom", "mirvWarhead", { petals: count }).knobs[0],
      ];
      for (const count of [7, 8]) expect(petals(count)).toEqual([count, count]);
      for (const count of [9, 11, 12, 99])
        expect(petals(count), `${count}`).toEqual([8, 8]);
    });

    it("leaves every other style's knobs as they are", () => {
      let styles = 0;
      for (const [type] of ALL) {
        if (["whorl", "thunder", "shatter"].includes(type)) continue;
        if (!("knobs" in explosion(type, "atom"))) continue;
        styles++;
        expect(passed(type, "atom", [6, 0.8, 0.9]), type).toEqual(
          stored(6, 0.8, 0.9),
        );
      }
      expect(styles).toBeGreaterThan(10);
    });
  });

  // Four or twelve around a middle could be misread with parts hidden.
  it("no layer of Bloom has fewer than five petals, or twelve", () => {
    const [, bloom] = codeOf("pictures").split("int bloom(");
    // The shader's own sums, worked out here: they are also valid JavaScript.
    const sum = (line: RegExp, ...given: string[]) =>
      // oxlint-disable-next-line typescript/no-implied-eval
      new Function(...given, `return ${bloom.match(line)![1]};`);
    const layersOf = sum(/float layers = (.*);/, "lite", "big", "PLAIN");
    const petalsOf = sum(/float n = (.*), u = /, "knobs", "j", "max");

    const petals = (bomb: NukeExplosionType, stored: number, plain = 0) => {
      const { knobs } = drawn("bloom", bomb, { petals: stored });
      const layers = layersOf(
        +(bomb === "mirvWarhead"),
        +(bomb === "hydro"),
        plain,
      );
      return Array.from({ length: layers }, (_, j) =>
        petalsOf({ x: knobs[0] }, j, Math.max),
      );
    };
    const { min, max } = effectStyle("nukeExplosion", "bloom")!.settings.find(
      (s) => s.key === "petals",
    )!;
    for (const bomb of ["atom", "hydro", "mirvWarhead"] as const)
      // Also what is stored past the setting's range.
      for (let n = perBomb(min, bomb) - 3; n <= perBomb(max, bomb) + 5; n++)
        for (const count of petals(bomb, n)) {
          expect(count, `${n} petals on ${bomb}`).toBeGreaterThanOrEqual(5);
          expect(count, `${n} petals on ${bomb}`).toBeLessThan(12);
        }
    expect(petals("mirvWarhead", 8)).toEqual([8]);
    expect([7, 8].map((n) => petals("atom", n))).toEqual([
      [7, 5],
      [8, 6],
    ]);
    expect([7, 8, 9, 12].map((n) => petals("hydro", n))).toEqual([
      [7, 5, 5],
      [8, 6, 5],
      [9, 7, 5],
      [11, 9, 7],
    ]);
    // One layer fewer in a crowd or far out. With a single one, big pixels leave a
    // small bent hole in the middle of an atom bomb.
    expect(petals("atom", 8, 1)).toEqual([8, 6]);
    expect(petals("hydro", 8, 1)).toEqual([8, 6]);
  });

  // Counts that no setting changes. The shader's own code is run here, as it is also
  // valid JavaScript once its types are gone.
  describe("in the shapes shader's own counts", () => {
    const shapes = codeOf("shapes");
    const inGlsl = {
      ...{ TAU: 2 * Math.PI, lite: 0, PLAIN: 0, sin: Math.sin, cos: Math.cos },
      ...{ min: Math.min, max: Math.max, atan: Math.atan2 },
      fract: (x: number) => x - Math.floor(x),
      sat: (x: number) => Math.min(Math.max(x, 0), 1),
      mix: (x: number, y: number, part: number) => x + (y - x) * part,
      length: (v: { x: number; y: number }) => Math.hypot(v.x, v.y),
      angleOf: (v: { x: number; y: number }) => Math.atan2(v.y, v.x),
    };
    /** Shader code as a function of the variables it is given. */
    const running = (code: string, ...given: string[]) => {
      const script = code.replace(/\b(float|int) (?=\w+ =)/g, "let ");
      // oxlint-disable-next-line typescript/no-implied-eval
      const run = new Function(...Object.keys(inGlsl), ...given, script);
      return (...values: unknown[]): number =>
        run(...Object.values(inGlsl), ...values);
    };
    const bodyOf = (name: string) => {
      const [, rest] = shapes.split(`int ${name}(`);
      return rest.slice(rest.indexOf("{\n") + 2, rest.indexOf("\n}"));
    };

    const TURN = Array.from({ length: 360 }, (_, i) => (i / 180 - 1) * Math.PI);
    /** How many waves a line has on its way around, the strongest first. */
    const wavesOf = (line: (angle: number) => number) => {
      const heights = TURN.map(line);
      const strength = (waves: number) =>
        Math.hypot(
          ...[Math.sin, Math.cos].map((wave) =>
            TURN.reduce((sum, a, i) => sum + heights[i] * wave(a * waves), 0),
          ),
        ) / 180;
      return Array.from({ length: 20 }, (_, i) => i + 1)
        .filter((waves) => strength(waves) > 0.01)
        .sort((x, y) => strength(y) - strength(x));
    };

    it("Spill's hole has five sides", () => {
      const [first] = bodyOf("spill").split("if (big > 0.5");
      const spill = running(`${first} return col;`, "v", "t", "late", "knobs");
      for (const peaks of [4, 7, 11])
        for (const hollowing of [0.6, 1.04]) {
          const knobs = { x: peaks, y: 0.07, z: hollowing };
          const hole = (a: number) => {
            let r = 0;
            const at = () => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
            while (r < 1 && spill(at(), 0.5, 0, knobs) < 0) r += 0.002;
            return r;
          };
          expect(wavesOf(hole), `${peaks} peaks, ${hollowing}`).toEqual([5]);
        }
    });

    it("Boil's small puffs have five sides", () => {
      const [, sum] = bodyOf("boilAgain").match(/float d = ([^;]+);/)!;
      const puff = running(`return ${sum};`, "q", "late");
      const side = (a: number) =>
        puff({ x: 0.15 * Math.cos(a), y: 0.15 * Math.sin(a) }, 0);
      expect(wavesOf(side)).toEqual([5]);
    });

    it("gives a second burst to a hydrogen Boil and Crust only", () => {
      const [block] = mainOf("shapes").match(/if \(big > 0\.5 [^]*?\n  \}/)!;
      const bursts = [...new Set(block.match(/\w+Again/g))];
      const main = running(
        `${block} return col;`,
        ...[...bursts, "easeOut", "kind", "big", "t"],
        ...["late", "seed", "col", "v", "PLAIN"],
      );
      /** The bursts main() draws through a blast. */
      const drawnBy = (
        type: keyof typeof BLAST_STYLES,
        big: number,
        plain = 0,
      ) => {
        const calls = new Set<string>();
        const spies = bursts.map((name) => (col: number) => {
          calls.add(name);
          return col;
        });
        const { kind } = BLAST_STYLES[type];
        const easeOut = (x: number) => x;
        for (const t of [0.1, 0.2, 0.5, 0.9])
          main(
            ...[...spies, easeOut, kind, big, t, 0, 1, -1],
            ...[{ x: 0.2, y: 0.1 }, plain],
          );
        return [...calls];
      };
      expect(drawnBy("boil", 1)).toEqual(["boilAgain"]);
      expect(drawnBy("crust", 1)).toEqual(["ringAgain"]);
      for (const type of [
        "whorl",
        "shatter",
        "thunder",
        "spill",
        "claw",
      ] as const)
        expect(drawnBy(type, 1), type).toEqual([]);
      for (const type of ["whorl", "boil", "crust", "shatter"] as const)
        expect(drawnBy(type, 0), type).toEqual([]);
      // The first thing to go in a crowd or far out.
      for (const type of ["boil", "crust"] as const)
        expect(drawnBy(type, 1, 1), type).toEqual([]);
    });

    it("Crust's inner burst has seven points, not six or four", () => {
      const given = ["col", "r", "a", "reach", "late"];
      const ring = running(bodyOf("ringAgain"), ...given);
      const edge = (a: number) => {
        let r = 1.2;
        while (r > 0 && ring(-1, r, a, 1, 0) < 0) r -= 0.002;
        return r;
      };
      expect(wavesOf(edge)).toEqual([7, 11]);
    });
  });
});

// Separate arms could be misread when something covers one of them. So Whorl is a
// single ribbon, Thunder a broken ring around nothing, and Shatter a pane whose pieces
// are all different and never turn.
describe("Whorl's ribbon, Thunder's ring and Shatter's pane", () => {
  const LINES = ["whorl", "thunder"] as const;
  const ALONE = [...LINES, "shatter"] as const;
  const BOMBS = ["atom", "hydro", "mirvWarhead"] as const;
  type Blast = ReturnType<typeof drawn>;

  /**
   * One of its 12 steps, art pixel by art pixel, and how many there are across. A
   * picture can start at `from`, to leave out the middle: it takes long to draw.
   */
  const stepOf = (blast: Blast, step: number, from = 0) => {
    const side = 2 * Math.ceil(blast.radius / blast.pixelSize - 1e-4);
    const age = (step + 0.5) / 12;
    const at = { ...blast, age };
    return { side, picture: drawBlast(BLAST_SOURCES.shapes, at, side, from) };
  };
  const inText = ({ side, picture }: ReturnType<typeof stepOf>) =>
    Array.from({ length: side }, (_, y) =>
      picture
        .slice(y * side, (y + 1) * side)
        .map((ink) => (ink < 0 ? "." : ink))
        .join(""),
    );

  // From the designs' own drawing: whorl-round-2 E, thunder-round-4 C and
  // shatter-round-2 A, look 27. That of Shatter's process.py is its shader's mirrored.
  it.each([
    [
      "whorl",
      5,
      `
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ................33..................
      ............3322222233..............
      ..........32211111111223............
      .........321100....001123...........
      ........32100........01123..........
      .......3210............112..........
      .......210......33.....0123.........
      ......321.....322223....012.........
      ......210....32111223....123........
      .....321....3211001123...123........
      .....310...32110..0123...013........
      .....310...3210....123...013........
      .....210...321....1123...123........
      .....210...321.....33...0123........
      .....310...3210.........012.........
      .....310...3210........0123.........
      .....321....3210......0112..........
      ......210....2211000011223....0.....
      ......320....332111111223.....12....
      .......210.....32222223......02.....
      .......3210.......33........013.....
      ........3210...............013......
      .........3210.............123.......
      ..........32110........01123........
      ...........322111000011123..........
      .............332222222233...........
      .................3333...............
      ....................................
      ....................................
      ....................................
      `,
    ],
    [
      "whorl",
      9,
      `
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      .............33222233...............
      ...........322111111223.............
      .........321100....00122............
      ........3210..........012...........
      .......3210............012..........
      .......210..............013.........
      ......310................123........
      ......21.................013........
      .....310..................12........
      .....21.....2.............12........
      .....20....310............023.......
      ....310....21.............023.......
      ....310....21.............12.....13.
      ....310....21.............12.....13.
      ....310....210...........013....02..
      .....20....210...........123....12..
      .....21....3210.........113.....13..
      .....31.....3210......0112.....02...
      ......20.....321100001122......12...
      ......21......3221111223......02....
      .......21.......332233.......013....
      .......320..................012.....
      ........321................012......
      .........3210............0123.......
      ..........32110........01123........
      ............32211100111223..........
      ...............322222233............
      ....................................
      ....................................
      ....................................
      `,
    ],
    [
      "thunder",
      2,
      `
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      .................33.3...............
      ................300202..............
      ............320.00001022............
      ............000...1.1002............
      ............011.......02............
      ..........2001..1111..1..2..........
      ..........20...100001...02..........
      .........3001.10000001.1002.........
      .........001..10000001..103.........
      ..........201.10000001.103..........
      ..............10000001..10..........
      ..........2011.100001....2..........
      ..........320...1111................
      ...........011.......1000...........
      ...........200..1...01023...........
      ...............20101000.............
      ................00002...............
      ................23.2................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      `,
    ],
    [
      "thunder",
      5,
      `
      ....................................
      ....................................
      .................3.....3............
      ................302..300............
      ................010220103...........
      ..........30...00.1001.02...........
      .......32221...0...1...10002........
      .......00001....11.....10000........
      .......01.......1.........10........
      .......01.................10........
      ......320.................100.......
      ...320000......................2....
      ....01........................02....
      ....20.....................1.102....
      ....301....................1.1003...
      ...2011.......................1003..
      ..201..........................103..
      ..201..1......................102...
      ...201.1.....................102....
      ....301......................102....
      ..............................103...
      ..............................102...
      ....001.......................02....
      ....3000............................
      ......01.................11.........
      ......01.................1..........
      .....30...................11110.....
      .....200001..............102223.....
      .....322201...1.......111103........
      .........3...00.......00000.........
      ............2.01.101.103322.........
      ..............201000102.............
      ..............3002.2003.............
      ...............33...32..............
      ....................................
      ....................................
      `,
    ],
    [
      "thunder",
      9,
      `
      ....................................
      ..................3.................
      ..................0030002...........
      ..................11011103..........
      ........................103.........
      .........................0000.......
      ......0....................1........
      ......0.............................
      .....30.............................
      .....20.............................
      ...2011.............................
      ..301...............................
      ..30................................
      ..30.............................3..
      ..20............................10..
      .301.............................02.
      ..1..............................02.
      ................................10..
      ................................02..
      ................................03..
      ....................................
      ....................................
      ....................................
      ....................................
      .....1..............................
      ....21..............................
      ....21..............................
      ....21..............................
      ....3011............................
      .....32.............................
      ........................1110........
      .......................00002........
      .................11...02............
      .................000000.............
      ...................322..............
      ....................................
      `,
    ],
    [
      "shatter",
      2,
      `
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ...............003000...............
      .............0003022000.............
      ............002230222200............
      ...........00223322233330...........
      ..........0000230233300000..........
      ..........0000333330002220..........
      .........000003330002222200.........
      .........000333000222222220.........
      .........333300022222222333.........
      .........330000002333333333.........
      .........003333333333000000.........
      .........333333000000022200.........
      ..........0000000002222220..........
      ..........0000000002222200..........
      ...........00000000022220...........
      ............000000002200............
      .............0000000000.............
      ...............000000...............
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      `,
    ],
    [
      "shatter",
      5,
      `
      ....................................
      ....................................
      ....................................
      ....................................
      ...................33...............
      .............0003..00000............
      ...........00003..00220000..........
      .........3000233..022222300.........
      ........0002223..002223333..........
      .......30002233..0223333............
      ......30000023..033333....300.......
      ......00000033..333.....300003......
      .....30000003..33......3002200......
      .....00000033.......0..00222203.....
      .....0000333......003..00222200.....
      .....333333.....00033..02222200.....
      .....3333....30001133.302222333.....
      .....33....3000111133.333333333.....
      .........3..00033333..33333.........
      .......303..03333333................
      .....00333..33.............3300.....
      .....33.............33000000000.....
      .............33...0000000022203.....
      ......330000000..3012222222200......
      ......000000003..0022222222200......
      ......300000033..000222222200.......
      .......0000003..3000022222003.......
      ........003033..300002222003........
      .........33333..0000002000..........
      ..........3333..000000003...........
      ............3..30000003.............
      ....................................
      ....................................
      ....................................
      ....................................
      ....................................
      `,
    ],
    [
      "shatter",
      9,
      `
      ....................................
      ....................................
      ....................3003............
      .............33.....0000003.........
      ..........3000.....302220000........
      ........300000.....0323333..........
      .......000220......33333............
      ......0002203.....3333..............
      .....3002223......33................
      ....30022233.....3..................
      ....00222233........................
      ....0022233.........................
      ...30223333.........................
      ...003333...........................
      ...3333............3................
      ...33............303................
      ...............30003................
      .............0000333................
      .............0333333................
      .............33.....................
      ....................................
      ....................................
      ..............................333...
      .......................330000000....
      ...................3000000000200....
      .........3300......000222222200.....
      ....000000000......002222222200.....
      .....00022203.....302222222200......
      .....3002223......00222222000.......
      ......300233......0022220000........
      .......30333......000000003.........
      .........333.....3000003............
      ....................................
      ....................................
      ....................................
      ....................................
      `,
    ],
  ] as const)("draws %s as it was designed, step %i", (type, step, design) => {
    const blast = { ...drawn(type, "mirvWarhead"), seed: 27 };
    expect(inText(stepOf(blast, step))).toEqual(design.trim().split(/\s+/));
  });

  it.each(BOMBS)(
    "ignores what is stored for the old arms, bolts and plates on %s",
    (bomb) => {
      const [whorl, thunder, shatter] = ALONE.map((type) => drawn(type, bomb));
      for (const count of [-1, 0, 3, 4, 5, 7, 99]) {
        expect(drawn("whorl", bomb, { arms: count })).toEqual(whorl);
        expect(drawn("thunder", bomb, { branches: count })).toEqual(thunder);
        expect(drawn("shatter", bomb, { plates: count })).toEqual(shatter);
      }
    },
  );

  it.each(ALONE)(
    "draws %s the same simpler, small or on a big bomb",
    (type) => {
      const blast = drawn(type, "atom");
      for (const step of [1, 4, 8]) {
        const full = stepOf(blast, step);
        for (const less of [{ plain: 1 }, { lite: 1 }, { big: 1 }])
          expect(stepOf({ ...blast, ...less }, step)).toEqual(full);
      }
    },
  );

  it("starts each from a flash of its own, not the one the others share", () => {
    for (const bomb of BOMBS)
      for (const seed of [27, 97]) {
        /** Which of the four art pixels in the middle have a color. */
        const middle = (type: (typeof LINES)[number], step: number) => {
          const { side, picture } = stepOf(
            { ...drawn(type, bomb), seed },
            step,
          );
          const half = side / 2;
          return [half - 1, half].flatMap((y) =>
            [half - 1, half].map((x) => picture[y * side + x] >= 0),
          );
        };
        const look = `look ${seed} on ${bomb}`;
        expect(middle("whorl", 0), look).toEqual(Array(4).fill(true));
        // The ribbon's end lies there, and beside it the map shows.
        for (const step of [1, 2, 3, 4, 5])
          expect(middle("whorl", step), `${look}, ${step}`).toContain(false);
        for (const step of [0, 1, 2, 3])
          expect(middle("thunder", step), look).toEqual(Array(4).fill(true));
        for (const step of [4, 5, 6])
          expect(middle("thunder", step), look).toEqual(Array(4).fill(false));
      }
  });

  it("keeps the shared flash out of Shatter", () => {
    for (const bomb of BOMBS)
      for (const seed of [27, 97]) {
        /** How far out its first step has a color, against the bomb's radius. */
        const reach = () => {
          const at = { ...drawn("shatter", bomb), seed };
          const { side, picture } = stepOf(at, 0);
          const lit = picture.flatMap((ink, i) =>
            ink < 0 ? [] : [Math.abs((2 * (i % side) + 1) / side - 1)],
          );
          return Math.max(...lit);
        };
        // The pane itself, a sixth of the way out; the flash would hide its rim.
        expect(reach(), bomb).toBeLessThan(0.2);
        const { picture } = stepOf({ ...drawn("shatter", bomb), seed }, 0);
        expect([...new Set(picture)].sort()).toEqual([-1, 0, 1, 2]);
        // Later the flash would close every gap around the middle.
        const at = { ...drawn("shatter", bomb), seed };
        const { side, picture: later } = stepOf(at, 3);
        const middle = later.filter((_, i) => {
          const [x, y] = [i % side, Math.floor(i / side)].map(
            (n) => (2 * n + 1) / side - 1,
          );
          return Math.hypot(x, y) < 0.3 * 0.65;
        });
        expect(new Set(middle).size, `${bomb} ${seed}`).toBeGreaterThan(2);
      }
  });

  it("Impact holds Shatter's pane before it comes apart", () => {
    for (const bomb of BOMBS)
      for (const seed of [9, 27, 44, 62, 97]) {
        /** How many pixels are bright, and how many holes the pane has, at an age. */
        const pane = (age: number) => {
          const blast = { ...drawn("shatter", bomb), seed };
          const { side, picture } = stepOf(blast, Math.floor(age * 12));
          const isInside = (i: number) => {
            const [x, y] = [i % side, Math.floor(i / side)].map(
              (n) => (2 * n + 1) / side - 1,
            );
            return Math.hypot(x, y) < 0.45;
          };
          return {
            bright: picture.filter((ink) => ink === 0 || ink === 1).length,
            holes: picture.filter((ink, i) => ink < 0 && isInside(i)).length,
          };
        };
        const { holdAge } = BLAST_STYLES.shatter;
        const held = pane(holdAge!);
        expect(held.holes, `${bomb} ${seed}`).toBe(0);
        expect(held.bright).toBeGreaterThan(pane(holdAge! - 1 / 12).bright);
        expect(pane(holdAge! + 2 / 12).holes).toBeGreaterThan(0);
      }
  });

  it("has at least 18 art pixels from the middle to the edge", () => {
    for (const type of ALONE)
      for (const bomb of BOMBS)
        for (const size of [0.4, 0.7, 1].map(
          (x) => 2 * x * DAMAGE_RADIUS[bomb],
        ))
          for (const pixelSize of [1, 2, 6]) {
            const own: Record<string, number> = { size };
            if (bomb !== "mirvWarhead") own.pixelSize = pixelSize;
            const blast = drawn(type, bomb, own);
            const across = blast.radius / blast.pixelSize;
            expect(across, `${type} ${bomb} ${size}`).toBeGreaterThan(17.999);
          }
  });

  it.each([
    ["whorl", "atom", 0, 4],
    ["whorl", "hydro", 0, 5],
    ["thunder", "atom", 2, 5],
    ["thunder", "hydro", 2, 6],
  ] as const)(
    "draws the flash of %s on %s as wide as designed",
    (type, bomb, step, wide) => {
      const { side, picture } = stepOf(drawn(type, bomb), step);
      const middle = side / 2;
      const outwards = picture.slice(
        middle * side + middle,
        (middle + 1) * side,
      );
      expect(outwards.indexOf(-1)).toBe(wide);
    },
  );

  // The flash on an atom bomb comes to 4.5 art pixels, which graphics cards don't all
  // round the same way.
  it("draws the same flash however a card rounds", () => {
    for (const type of LINES)
      for (const bomb of BOMBS)
        for (const step of [0, 1, 2, 3]) {
          const blast = drawn(type, bomb);
          const [less, more] = [1 - 1e-6, 1 + 1e-6].map(
            (off) =>
              stepOf({ ...blast, pixelSize: blast.pixelSize * off }, step)
                .picture,
          );
          expect(less, `${type} ${bomb} ${step}`).toEqual(more);
        }
  });

  it.each(BOMBS)(
    "draws Whorl's ribbon in one piece on %s",
    (bomb) => {
      const broken: string[] = [];
      for (let seed = 1; seed <= 97; seed += 8)
        for (let step = 1; step < 12; step++) {
          const { side, picture } = stepOf(
            { ...drawn("whorl", bomb), seed },
            step,
          );
          const left = new Set(
            picture.flatMap((ink, i) => (ink < 0 ? [] : [i])),
          );
          const todo = [[...left][0]];
          while (todo.length > 0) {
            const i = todo.pop()!;
            if (!left.delete(i)) continue;
            for (const down of [-side, 0, side])
              for (const right of [-1, 0, 1]) todo.push(i + down + right);
          }
          if (left.size > 0) broken.push(`look ${seed} step ${step}`);
        }
      expect(broken).toEqual([]);
    },
    30_000,
  );

  /** The tutorial's atom bomb reaches less far. */
  const AREAS = [
    ...BOMBS.map((bomb) => [bomb, DAMAGE_RADIUS[bomb]] as const),
    ["atom", 16] as const,
  ];
  it.each(
    ALONE.flatMap((type) => AREAS.map(([bomb, r]) => [type, bomb, r] as const)),
  )(
    "keeps %s inside the damage area on %s of %i tiles in every look",
    (type, bomb, radius) => {
      let widest = 0;
      for (let seed = 1; seed <= 97; seed++)
        widest = Math.max(widest, reachOf(type, bomb, radius, seed, 0.9));
      expect(widest).toBeLessThanOrEqual(radius * (1 + 1e-6));
      expect(widest).toBeGreaterThan(radius * 0.9);
    },
    30_000, // hundreds of pictures
  );
});

// Shockwave, Sparkles and Pixels have a glow or stars beyond it on purpose.
it.each(NEW_EXPLOSION_STYLES.filter(isKnobStyle))(
  "keeps %s inside the tutorial's small damage area",
  (type) => {
    const looks = [1, 2, 3, 4, 27, 28, 29, 30];
    const widest = Math.max(
      ...looks.map((seed) => reachOf(type, "atom", 16, seed, 0.8)),
    );
    expect(widest).toBeLessThanOrEqual(16 * (1 + 1e-6));
    expect(widest).toBeGreaterThan(16 * 0.8);
  },
);

it("a blast of full size gets the pixel size it asks for", () => {
  for (const type of NEW_EXPLOSION_STYLES) {
    const setting = effectStyle("nukeExplosion", type)!.settings.find(
      (s) => s.key === "pixelSize",
    );
    if (!setting) continue; // Shockwave, Sparkles and Pixels
    for (const bomb of ["atom", "hydro"] as const) {
      const pixelSize = perBomb(setting.max, bomb);
      // These need a little finer pixels than the largest.
      const isFiner = ["whorl", "thunder", "shatter"].includes(type);
      expect(drawn(type, bomb, { pixelSize }).pixelSize, type).toBeCloseTo(
        isFiner ? DAMAGE_RADIUS[bomb] / 18 : pixelSize,
      );
    }
  }
});

it("the three Pixels get the same numbers for the same item, except their kind", () => {
  for (const bomb of ["atom", "hydro", "mirvWarhead"] as const) {
    const directions = bomb === "mirvWarhead" ? 8 : 30;
    const density = 10 * directions;
    const item = { size: 210, thickness: 6, density, dither: 0.5 };
    const [slam, split, surge] = (
      ["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const
    ).map((type) => drawn(type, bomb, item));
    expect([slam.kind, split.kind, surge.kind]).toEqual([33, 34, 35]);
    expect(slam).toMatchObject({ radius: 105, knobs: [6, 0.5, directions] });
    expect(slam.solidRadius).toBe(DAMAGE_RADIUS[bomb]);
    expect(split).toEqual({ ...slam, kind: 34 });
    expect(surge).toEqual({ ...slam, kind: 35 });
  }
});

describe("a style's own settings", () => {
  // As the shader reads them: knobs.x, knobs.y, knobs.z.
  it("reach Mushroom as cap width, stem width and puffs", () => {
    const own = { puffs: 9, stemWidth: 1.25, capWidth: 0.75 };
    expect(drawn("mushroom", "atom", own).knobs).toEqual([0.75, 1.25, 9]);
    // Puffs doesn't apply to a warhead.
    expect(drawn("mushroom", "mirvWarhead", own).knobs).toEqual([
      0.75, 1.25, 7,
    ]);
  });

  it("reach Implode as streaks, core radius and flare height", () => {
    const own = { flareHeight: 1.25, coreRadius: 0.375, streaks: 20 };
    expect(drawn("implode", "hydro", own).knobs).toEqual([20, 0.375, 1.25]);
    expect(drawn("implode", "mirvWarhead", own).knobs).toEqual([
      14, 0.375, 1.25,
    ]);
  });

  it("reach Skull as flame height, eye fire and ember size", () => {
    const own = { emberSize: 1.75, eyeFire: 1.5, flameHeight: 0.75 };
    expect(drawn("skull", "atom", own).knobs).toEqual([0.75, 1.5, 1.75]);
    expect(drawn("skull", "mirvWarhead", own).knobs).toEqual([0.75, 1, 1]);
  });

  it("reach Boil as lobes, overlap and burnout", () => {
    const own = { burnout: 1.5, overlap: 1.25, lobes: 6 };
    expect(drawn("boil", "hydro", own).knobs).toEqual([6, 1.25, 1.5]);
    expect(drawn("boil", "mirvWarhead", own).knobs).toEqual([8, 1, 1.5]);
  });

  // Last: what a warhead gets, with the default for what it doesn't offer, if the
  // style is for warheads.
  it.each<
    [NewExplosionStyle, Record<string, number>, number[], number[] | undefined]
  >([
    ["whorl", { armThickness: 0.25, curl: 3 }, [3, 0.25, 0], [3, 0.32, 0]],
    ["shatter", { depth: 0.5, plateWidth: 0.3 }, [0.3, 0.5, 0], [0.39, 0.5, 0]],
    [
      "spill",
      { hollowing: 1.25, droplets: 0.125, peaks: 10 },
      [10, 0.125, 1.25],
      [7, 0.093, 1.25],
    ],
    [
      "crust",
      { opening: 1, seams: 0.2, plateCount: 4.5 },
      [4.5, 0.2, 1],
      [3.45, 0.123, 1],
    ],
    [
      "thunder",
      { boltThickness: 0.15, bend: 0.25 },
      [0.25, 0.15, 0],
      [0.25, 0.15, 0],
    ],
    [
      "claw",
      { cutThickness: 0.1, spacing: 0.25, cuts: 5 },
      [5, 0.25, 0.1],
      [5, 0.25, 0.1],
    ],
    [
      "circuit",
      { terminalSize: 1.25, trackWidth: 2, tracks: 4 },
      [4, 2, 1.25],
      [3, 2, 1.25],
    ],
    [
      "crystal",
      { fanSpread: 1.25, prismWidth: 0.75, prisms: 7 },
      [7, 0.75, 1.25],
      [5, 0.75, 1.25],
    ],
    [
      "bloom",
      { centreSize: 0.3, petalWidth: 1.25, petals: 10 },
      [10, 1.25, 0.3],
      [8, 1.25, 0.3],
    ],
    [
      "glitch",
      { echoWidth: 1.5, sideShift: 0.5, slices: 20 },
      [20, 0.5, 1.5],
      [12, 0.5, 1.5],
    ],
    [
      "fireworksPeony",
      { trailLength: 1.25, rays: 44, bursts: 7 },
      [7, 44, 1.25],
      [5, 36, 1],
    ],
    [
      "fireworksWillow",
      { gravity: 0.75, trailLength: 1.25, branches: 40 },
      [40, 1.25, 0.75],
      undefined,
    ],
    [
      "fireworksFinale",
      { starSize: 0.5, spread: 1.25, shells: 6 },
      [6, 1.25, 0.5],
      [9, 1, 0.73],
    ],
  ])("reach %s in the list's order", (type, own, large, warhead) => {
    const near = (values: number[]) =>
      values.map((v) => expect.closeTo(v, 5) as number);
    expect(drawn(type, "atom", own).knobs).toEqual(near(large));
    expect(drawn(type, "hydro", own).knobs).toEqual(near(large));
    if (warhead)
      expect(drawn(type, "mirvWarhead", own).knobs).toEqual(near(warhead));
  });
});
