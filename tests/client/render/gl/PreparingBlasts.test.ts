/**
 * How FxBlastPass gets its shaders ready while a match loads: it never makes the
 * page wait, builds only what players have equipped, and takes no blast until all
 * that its style needs is ready.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import type { NewExplosionStyle } from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FxBlastPass } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { NukeExplosionRenderParams } from "../../../../src/client/render/types";
import {
  BOIL,
  fakeBlastGl,
  FRAMES_TO_PREPARE,
  PendingImage,
  PIXELS,
  SHOCKWAVE,
  SPARKLES,
} from "./BlastFixtures";

/** Something only in that program's shader. */
const PROGRAMS = {
  base: "int shockwave(",
  shapes: "int boil(",
  pictures: "int mushroom(",
  skull: "int skull(",
  fireworks: "int tinyWillow(",
  sheet: "uniform highp sampler2D sheet",
};

function makePass({ on = true, isSlow = false, hasParallel = true } = {}) {
  const { gl, state } = fakeBlastGl();
  Object.assign(state, { isSlow, hasParallel });
  const settings = { fx: { redrawnExplosions: on } } as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  pass.setTimeFn(() => 1000);
  const built: string[] = [];
  const { shaderSource } = gl;
  gl.shaderSource = (shader, source) => {
    for (const [name, piece] of Object.entries(PROGRAMS))
      if (source.includes(piece)) built.push(name);
    shaderSource(shader, source);
  };
  return {
    pass,
    state,
    /** The programs it has started to build, in order. */
    built,
    push: (
      params: NukeExplosionRenderParams,
      bomb: NukeExplosionType = "atom",
    ) => pass.push(10, 20, bomb, 30, 1000, params),
    /** Draws frames. Returns the calls made in each. */
    frames(count = FRAMES_TO_PREPARE) {
      return Array.from({ length: count }, () => {
        state.calls.length = 0;
        clock += 17;
        pass.tick();
        pass.drawSheet(new Float32Array(9), 4);
        pass.draw(new Float32Array(9));
        return [...state.calls];
      });
    },
  };
}

/** What performance.now() says. */
let clock = 0;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const count = (calls: string[], name: string) =>
  calls.filter((call) => call === name).length;

describe("while the driver is busy", () => {
  it("takes no blast and never waits, however long it takes", () => {
    const h = makePass({ isSlow: true });
    h.pass.prepare("boil", "atom");
    for (let i = 0; i < 5; i++) {
      h.frames();
      expect(h.push(BOIL)).toBe(false);
      expect(h.pass.isPending("boil", "atom")).toBe(true);
    }
    h.state.finish();
    h.frames();
    expect(h.pass.isPending("boil", "atom")).toBe(false);
    expect(h.push(BOIL)).toBe(true);
    expect(h.state.waits).toEqual([]);
    expect(h.built.sort()).toEqual(["shapes", "sheet"]);
  });

  it("needs the sheet's program too, or a blast would be slow to start", () => {
    const h = makePass();
    h.pass.prepare("shockwaveRing", "atom"); // the group of Pixels, without a sheet
    h.frames();
    expect(h.built).toEqual(["base"]);
    h.state.isSlow = true;
    h.pass.prepare("pixelsSlam", "atom");
    h.frames();
    expect(h.push(PIXELS)).toBe(false);
    h.state.finish();
    h.frames();
    expect(h.push(PIXELS)).toBe(true);
    expect(h.built).toEqual(["base", "sheet"]);
  });

  it("leaves the stars' picture until every program is built", async () => {
    // Asking whether there was memory for it waits for all of them.
    const h = makePass({ isSlow: true });
    h.pass.prepare("sparklesStars", "atom");
    h.pass.prepare("mushroom", "atom"); // another style's counts too
    h.frames();
    h.state.finish(PROGRAMS.base);
    h.frames();
    expect(h.pass.isPending("sparklesStars", "atom")).toBe(true);
    h.state.finish();
    h.frames();
    await PendingImage.finish();
    expect(h.push(SPARKLES)).toBe(true);
    expect(h.state.waits).toEqual([]);
  });
});

it("leaves the driver some time before a program's first draw", () => {
  // It then does in the background what the draw would wait for.
  const h = makePass();
  h.pass.prepare("boil", "atom");
  const frames = h.frames();
  const finished = frames.findIndex((calls) => calls.includes("useProgram"));
  const drawn = frames.findIndex((calls) =>
    calls.includes("drawArraysInstanced"),
  );
  expect((drawn - finished) * 17).toBeGreaterThanOrEqual(400);
  expect((drawn - finished) * 17).toBeLessThan(500);
});

describe("what it builds", () => {
  it("is what a style nobody announced still lacks, for its next blast", async () => {
    const h = makePass();
    h.pass.prepare("shockwaveRing", "atom"); // all but the stamps of Sparkles
    h.frames();
    await PendingImage.finish();
    expect(h.push(SPARKLES)).toBe(false);
    h.frames();
    expect(h.push(SPARKLES)).toBe(true);
  });

  it("is only the groups that were asked for, once each", () => {
    const h = makePass();
    h.pass.prepare("mushroom", "atom");
    h.pass.prepare("implode", "hydro"); // the same group
    h.frames();
    h.pass.prepare("mushroom", "hydro");
    h.frames();
    expect(h.built.sort()).toEqual(["pictures", "sheet"]);
  });

  it.each(["sparklesStars", "fireworksWillow"] as const)(
    "is nothing for %s on a warhead, which it isn't for",
    (type) => {
      const h = makePass();
      h.pass.prepare(type, "mirvWarhead");
      expect(h.pass.isPending(type, "mirvWarhead")).toBe(false);
      h.frames();
      expect(h.built).toEqual([]);
      expect(h.state.live.size).toBe(0);
      expect(PendingImage.waiting).toEqual([]);
    },
  );

  it("is nothing while the switch is off", () => {
    const h = makePass({ on: false });
    h.pass.prepare("boil", "atom");
    h.pass.prepare("sparklesStars", "atom");
    expect(h.pass.isPending("boil", "atom")).toBe(false);
    expect(h.frames().flat()).toEqual([]);
    expect(PendingImage.waiting).toEqual([]);
  });

  it("starts at a blast whose style nobody announced, which plays the normal one", () => {
    const h = makePass();
    expect(h.push(BOIL)).toBe(false);
    h.frames();
    expect(h.push(BOIL)).toBe(true);
  });
});

describe("one thing a frame", () => {
  const EVERY_GROUP: NewExplosionStyle[] = [
    "pixelsSlam",
    "boil",
    "mushroom",
    "skull",
    "fireworksPeony",
  ];

  it.each([true, false])(
    "spreads the work, with the extension: %s",
    (hasParallel) => {
      const h = makePass({ hasParallel });
      for (const type of EVERY_GROUP) h.pass.prepare(type, "atom");
      expect(h.state.calls).toEqual([]);
      const frames = h.frames(400);
      expect(h.built).toHaveLength(6);
      for (const type of EVERY_GROUP)
        expect(h.pass.isPending(type, "atom"), type).toBe(false);
      for (const calls of frames) {
        const heavy =
          count(calls, "linkProgram") + count(calls, "drawArraysInstanced");
        expect(heavy).toBeLessThanOrEqual(1);
        // Whether it linked; the others only ask whether it is done.
        const uses = count(calls, "createVertexArray");
        expect(heavy + uses).toBeLessThanOrEqual(1);
      }
    },
  );

  it("draws once with each new program, where nobody can see it", () => {
    const h = makePass();
    h.pass.prepare("boil", "atom");
    h.frames();
    const { details } = h.state;
    const isSheet = details.map((d) => d.shader.includes(PROGRAMS.sheet));
    expect(isSheet.sort()).toEqual([false, true]);
    // Without a camera nothing has a size.
    expect(details.map((d) => d.camera)).toEqual([
      Array(9).fill(0),
      Array(9).fill(0),
    ]);
    expect(details.map((d) => [d.target, d.count])).toEqual([
      [null, 1],
      [null, 1],
    ]);
    expect(h.state.uploads).toEqual([]);
  });
});

describe("the burst's picture", () => {
  it("has to be there too, for Shockwave and Sparkles", async () => {
    const h = makePass();
    h.pass.prepare("shockwaveRing", "atom");
    h.pass.prepare("sparklesStars", "atom");
    h.frames();
    expect(h.pass.isPending("shockwaveRing", "atom")).toBe(true);
    expect([h.push(SHOCKWAVE), h.push(SPARKLES)]).toEqual([false, false]);
    await PendingImage.finish();
    expect(h.pass.isPending("shockwaveRing", "atom")).toBe(false);
    expect([h.push(SHOCKWAVE), h.push(SPARKLES)]).toEqual([true, true]);
  });

  it("isn't waited for when it can't be loaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = makePass();
    h.pass.prepare("shockwaveRing", "atom");
    h.frames();
    await PendingImage.finish(false);
    expect(h.pass.isPending("shockwaveRing", "atom")).toBe(false);
    expect(h.push(SHOCKWAVE)).toBe(false);
  });
});

describe("when something goes wrong", () => {
  it("doesn't leave anybody waiting for a shader that won't build", () => {
    const h = makePass();
    h.state.broken = PROGRAMS.shapes;
    h.pass.prepare("boil", "atom");
    h.frames();
    expect(h.pass.isPending("boil", "atom")).toBe(false);
    expect(h.push(BOIL)).toBe(false);
    h.frames();
    expect(count(h.built, "shapes")).toBe(1);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not started", []],
    ["being built", ["shapes"]],
    ["built", ["sheet", "shapes"]],
  ] as const)(
    "lets go of a sheet that is %s when nothing is left to draw on it",
    (_, done) => {
      const h = makePass({ isSlow: done.length > 0 });
      h.state.broken = PROGRAMS.shapes;
      h.pass.prepare("boil", "atom");
      h.frames();
      for (const name of done) {
        h.state.finish(PROGRAMS[name]);
        h.frames();
      }
      expect(h.state.live.size).toBe(0);
      // The next style gets one, drawn with once before its first blast.
      h.state.isSlow = false;
      h.pass.prepare("mushroom", "atom");
      h.frames();
      expect(h.push({ ...BOIL, type: "mushroom" })).toBe(true);
      expect(h.state.details.map((d) => d.count)).toEqual([1, 1]);
    },
  );

  it("keeps the sheet for a group that does build", () => {
    const h = makePass();
    h.state.broken = PROGRAMS.shapes;
    h.pass.prepare("boil", "atom");
    h.pass.prepare("mushroom", "atom");
    h.frames();
    expect(h.push({ ...BOIL, type: "mushroom" })).toBe(true);
    expect(count(h.built, "sheet")).toBe(1);
  });

  // An error in a frame would end the loop that draws the map, for good.
  it.each([
    ["a shader", "boil", BOIL],
    ["the stamps of Sparkles", "sparklesStars", SPARKLES],
  ] as const)(
    "carries on when the context is lost while it makes %s, and tries again",
    async (_, type, params) => {
      const h = makePass();
      h.pass.prepare(type, "atom");
      h.state.lost = true;
      expect(() => h.frames()).not.toThrow();
      expect(h.push(params)).toBe(false);
      expect(consoleError).not.toHaveBeenCalled();
      h.state.lost = false;
      h.pass.prepare(type, "atom");
      h.frames();
      await PendingImage.finish();
      expect(h.push(params)).toBe(true);
    },
  );

  it("frees what it was still building", () => {
    const h = makePass({ isSlow: true });
    h.pass.prepare("boil", "atom");
    h.pass.prepare("sparklesStars", "atom");
    h.frames();
    expect(h.state.live.size).toBeGreaterThan(0);
    h.pass.dispose();
    h.pass.tick();
    expect(h.state.live.size).toBe(0);
  });
});
