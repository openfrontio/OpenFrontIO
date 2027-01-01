/**
 * FxBlastPass drawing through its sheet, on a recording WebGL context: which
 * blasts get an area, what is drawn where and in which order, and that a blast
 * without one is drawn straight on the map. That both ways give the same
 * picture needs a real graphics chip, so it isn't tested here.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { NukeExplosionRenderParams } from "../../../../src/client/render/types";
import {
  BLAST_FLOATS,
  BOIL,
  type Draw,
  fakeBlastGl,
  getReady,
  PendingImage,
  PIXELS,
  pushReady,
  readBlast,
  SHOCKWAVE,
  SPARKLES,
} from "./BlastFixtures";

/** It has its full size from the start. */
const PEONY: NukeExplosionRenderParams = { ...BOIL, type: "fireworksPeony" };
/** In the shader that draws a blast on the map from the sheet. */
const LOOKUP = "uniform highp sampler2D sheet";
const isLookup = (draw: Draw) => draw.shader.includes(LOOKUP);

/** The matrix of a camera at x, y on the fake context's screen of 800 x 600. */
const camera = (zoom: number, x = 0, y = 0) =>
  new Float32Array([
    ...[zoom / 400, 0, 0],
    ...[0, -zoom / 300, 0],
    ...[(-x * zoom) / 400, (y * zoom) / 300, 1],
  ]);

function makePass({ redrawnExplosions = true, prepare = true } = {}) {
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions } } as unknown as RenderSettings;
  const pass = new FxBlastPass(gl, settings, () => false);
  let now = 1000;
  pass.setTimeFn(() => now);
  if (prepare) getReady(pass, "fireworksPeony", "atom");
  return {
    pass,
    state,
    push: (
      params: NukeExplosionRenderParams,
      {
        x = 0,
        y = 0,
        bomb = "atom" as NukeExplosionType,
        damageRadius = 100,
        startMs = 1000,
      } = {},
    ) => pushReady(pass, x, y, bomb, damageRadius, startMs, params),
    /** Draws a frame. Returns its draw calls and the blasts it uploaded. */
    frame({ ms = 1100, zoom = 4, sheet = true } = {}) {
      now = ms;
      state.uploads.length = 0;
      state.details.length = 0;
      pass.tick();
      if (sheet) pass.drawSheet(camera(zoom), zoom);
      const onSheet = state.details.splice(0);
      pass.draw(camera(zoom));
      const blasts = state.uploads.flatMap((upload) =>
        Array.from({ length: upload.length / BLAST_FLOATS }, (_, i) =>
          readBlast(upload, i),
        ),
      );
      return { onSheet, onMap: state.details.splice(0), blasts };
    },
  };
}
type Blast = ReturnType<typeof readBlast>;

/** The square a blast has in the sheet, from its first texel to past its last. */
const square = ({ area: [x, y, half] }: Blast) => [
  x - half,
  y - half,
  x + half,
  y + half,
];

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a blast that goes through the sheet", () => {
  it("is drawn on the sheet first, and then on the map from there", () => {
    const h = makePass();
    h.push(PEONY);
    h.push(PEONY, { x: 5 });
    const { onSheet, onMap, blasts } = h.frame();
    expect(onSheet).toEqual([
      expect.objectContaining({
        target: expect.anything(),
        viewport: [0, 0, 1024, 1024],
        blend: false, // the texels are numbers
        first: 0,
        count: 2,
        uniforms: { uSheet: 1024 },
      }),
    ]);
    expect(onSheet[0].shader).toContain(BLAST_SOURCES.fireworks);
    expect(onMap).toEqual([
      expect.objectContaining({ target: null, blend: true, count: 2 }),
    ]);
    expect(isLookup(onMap[0])).toBe(true);
    // Uploaded once for both. 30 tiles are 15 blocks of 2, and one to spare.
    expect(blasts.map((b) => b.area)).toEqual([
      [16, 16, 16, 2],
      [48, 16, 16, 2],
    ]);
  });

  it("has room for the largest hydrogen bomb in the smallest blocks", () => {
    // 200 tiles of 1 tile each, and the widest Pixels on sale: 600 in twos.
    const largest = { ...PEONY, maxRadius: 100, pixelSize: 1 };
    const widest = { ...PIXELS, maxRadius: 300, thickness: 0.1 };
    // Pixels is as wide as it gets near its end.
    for (const [params, ms] of [
      [largest, 1100],
      [widest, 5000],
    ] as const) {
      const h = makePass();
      h.push(params);
      const { onMap, blasts } = h.frame({ ms });
      expect(onMap.map(isLookup)).toEqual([true]);
      expect(blasts[0].reach).toBe(1);
      const [, , half, block] = blasts[0].area;
      expect(half * block).toBeGreaterThan(blasts[0].radius);
      const [left, top, right, bottom] = square(blasts[0]);
      expect(Math.min(left, top)).toBeGreaterThanOrEqual(0);
      expect(Math.max(right, bottom)).toBeLessThanOrEqual(1024);
    }
  });

  it("takes no more room than it needs so far", () => {
    const h = makePass();
    h.push({ ...PIXELS, maxRadius: 300 }, { damageRadius: 30 });
    const halves = [1010, 1500, 3000, 5000].map(
      (ms) => h.frame({ ms, zoom: 8 }).blasts[0].area[2],
    );
    // In blocks of 4: the damage area first, and one block more than fit.
    expect(halves[0]).toBe(8);
    expect(halves).toEqual([...halves].sort((a, b) => a - b));
    expect(new Set(halves).size).toBe(4);
    expect(halves[3]).toBe(76);
  });

  it("gets an area to itself", () => {
    const h = makePass();
    for (let i = 0; i < 60; i++) {
      const maxRadius = 5 + ((i * 7) % 90);
      h.push({ ...PEONY, maxRadius, pixelSize: 1 + (i % 4) });
    }
    const { blasts } = h.frame();
    const squares = blasts.filter((b) => b.area[2] > 0).map(square);
    expect(squares.length).toBeGreaterThan(30);
    for (const [i, a] of squares.entries()) {
      expect(Math.min(...a)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...a)).toBeLessThanOrEqual(1024);
      for (const b of squares.slice(0, i))
        expect(
          a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3],
        ).toBe(true);
    }
  });

  it("gives its area back when it is over", () => {
    const h = makePass();
    const big = { ...PEONY, maxRadius: 100, pixelSize: 1, speed: 200 }; // 1 s
    let areas: number[][] | undefined;
    for (let round = 0; round < 40; round++) {
      const startMs = 1000 + round * 1000;
      for (let i = 0; i < 25; i++) h.push(big, { startMs });
      const { onMap, blasts } = h.frame({ ms: startMs + 500 });
      expect(onMap.map((d) => [isLookup(d), d.count])).toEqual([[true, 25]]);
      areas ??= blasts.map((b) => b.area);
      expect(blasts.map((b) => b.area)).toEqual(areas);
    }
  });

  it("is drawn on the sheet for Pixels, but not for Shockwave and Sparkles", async () => {
    const h = makePass({ prepare: false });
    getReady(h.pass, "shockwaveRing", "atom");
    await PendingImage.finish();
    h.push(SHOCKWAVE);
    h.push(SPARKLES);
    expect(h.state.calls).not.toContain("createFramebuffer");
    expect(h.frame().onSheet).toEqual([]);
    h.push(PIXELS);
    const { onSheet, onMap, blasts } = h.frame();
    // The others have no size there.
    expect(onSheet.map((d) => [d.first, d.count])).toEqual([
      [0, 4],
      [4, 1],
    ]);
    expect(blasts.map((b) => [b.kind, b.area[2] > 0])).toEqual([
      [21, false],
      [30, false],
      [31, false],
      [21, false],
      [33, true],
    ]);
    expect(onMap.map((d) => [isLookup(d), d.first, d.count])).toEqual([
      [false, 0, 4],
      [true, 4, 1],
    ]);
  });

  it("is an octagon for Pixels, and a square for all others in its order", async () => {
    const h = makePass({ prepare: false });
    getReady(h.pass, "shockwaveRing", "atom");
    await PendingImage.finish();
    h.push(PIXELS);
    h.push(PIXELS);
    h.push(SHOCKWAVE);
    h.push(PIXELS);
    const SQUARE = [0, 4];
    const OCTAGON = [4, 8];
    const shapes = (draws: Draw[]) =>
      draws.map((d) => [isLookup(d), d.first, d.count, d.corners]);
    // On the sheet the burst and the ring have no size.
    const first = h.frame();
    expect(shapes(first.onSheet)).toEqual([
      [false, 0, 2, OCTAGON],
      [false, 2, 2, SQUARE],
      [false, 4, 1, OCTAGON],
    ]);
    expect(shapes(first.onMap)).toEqual([
      [true, 0, 2, OCTAGON],
      [false, 2, 2, SQUARE],
      [true, 4, 1, OCTAGON],
    ]);
    expect(shapes(h.frame({ sheet: false }).onMap)).toEqual([
      [false, 0, 2, OCTAGON],
      [false, 2, 2, SQUARE],
      [false, 4, 1, OCTAGON],
    ]);
    // Surge gets one with a hole, from its first frame to its last.
    const surge = makePass();
    surge.push({ ...PIXELS, type: "pixelsSurge" });
    surge.push({ ...PIXELS, type: "pixelsSurge" }, { startMs: 1300 });
    for (const ms of [1310, 2300])
      expect(shapes(surge.frame({ ms }).onMap)).toEqual([
        [true, 0, 2, [12, 18]],
      ]);
  });
});

describe("a picture on the sheet that is still right", () => {
  // Atoms move in 23 steps. These last 1 s: one every 43.5 ms.
  const peony = { ...PEONY, speed: 60 };
  const drawn = ({ onSheet }: { onSheet: Draw[] }) =>
    onSheet.map((d) => [d.first, d.count]);

  it("isn't drawn again before its next step", () => {
    const h = makePass();
    h.push(peony);
    const frames = Array.from({ length: 58 }, (_, i) =>
      h.frame({ ms: 1005 + i * 17 }),
    );
    // One frame in three, and the map gets it in all of them.
    const count = frames.filter((f) => f.onSheet.length > 0).length;
    expect(count).toBeGreaterThanOrEqual(22);
    expect(count).toBeLessThanOrEqual(24);
    for (const { onMap, blasts } of frames) {
      expect(onMap.map(isLookup)).toEqual([true]);
      expect(blasts.map((b) => b.area)).toEqual([[16, 16, 16, 2]]);
    }
  });

  it("stays when another blast lands or moves on", () => {
    const h = makePass();
    for (const x of [0, 1, 2]) h.push(peony, { x });
    expect(drawn(h.frame({ ms: 1010 }))).toEqual([[0, 3]]);
    h.state.wiped.length = 0;
    h.push(peony, { x: 3, startMs: 1015 });
    expect(drawn(h.frame({ ms: 1020 }))).toEqual([[3, 1]]);
    expect(h.state.wiped).toEqual([[96, 0, 32, 32]]);
    expect(h.state.scissor).toBeUndefined();
    // Three of four go on: all of them are drawn, in one call.
    h.state.wiped.length = 0;
    expect(drawn(h.frame({ ms: 1050 }))).toEqual([[0, 4]]);
    expect(h.state.wiped).toEqual(["all"]);
    expect(drawn(h.frame({ ms: 1065 }))).toEqual([[3, 1]]);
    expect(drawn(h.frame({ ms: 1070 }))).toEqual([]);
  });

  it("is drawn again in another place", () => {
    const h = makePass();
    h.push(peony, { x: 0 });
    h.push(peony, { x: 1 });
    h.push(peony, { x: 2 });
    h.frame({ ms: 1010 });
    h.pass.clear();
    h.push(peony, { x: 0 });
    expect(drawn(h.frame({ ms: 1012 }))).toEqual([[0, 1]]);
    // The one before it is over: the area is another one now.
    const h2 = makePass();
    h2.push(peony, { x: 0, startMs: 10 });
    h2.push(peony, { x: 1 });
    expect(h2.frame({ ms: 1005 }).blasts.map((b) => b.x)).toEqual([0, 1]);
    const { onSheet, blasts } = h2.frame({ ms: 1012 }); // in the same step
    expect(drawn({ onSheet })).toEqual([[0, 1]]);
    expect(blasts.map((b) => b.x)).toEqual([1]);
  });

  it("is drawn again after a frame in which it wasn't there", () => {
    const h = makePass();
    h.push(peony);
    h.frame({ ms: 1010 });
    // Too far out for the sheet, and another blast could have been drawn there.
    expect(h.frame({ ms: 1012, zoom: 0.2 }).onMap.map(isLookup)).toEqual([
      false,
    ]);
    expect(drawn(h.frame({ ms: 1014 }))).toEqual([[0, 1]]);
    expect(drawn(h.frame({ ms: 1016 }))).toEqual([]);
  });

  it("stays through zooming, moving the map and new colors", () => {
    const h = makePass();
    h.push({ ...peony, transitionSpeed: 5 });
    h.frame({ ms: 1010 });
    const before = h.frame({ ms: 1012, zoom: 4 });
    const after = h.frame({ ms: 1030, zoom: 7 });
    expect([drawn(before), drawn(after)]).toEqual([[], []]);
    expect(after.blasts[0].inks).not.toEqual(before.blasts[0].inks);
    expect(after.onMap.map(isLookup)).toEqual([true]);
  });
});

it("never reads from the sheet while drawing on it", () => {
  // Pixels' shader also draws the burst, from a picture.
  const h = makePass({ prepare: false });
  h.push(PIXELS);
  for (const ms of [1100, 1300])
    expect(h.frame({ ms }).onSheet.map((d) => d.count)).toEqual([1]);
});

describe("a blast that is drawn straight on the map", () => {
  const expectDirect = ({
    onSheet,
    onMap,
  }: {
    onSheet: Draw[];
    onMap: Draw[];
  }) => {
    expect(onSheet).toEqual([]);
    expect(onMap).toHaveLength(1);
    expect(onMap[0]).toMatchObject({ target: null, blend: true, count: 1 });
    expect(onMap[0].shader).toContain(BLAST_SOURCES.fireworks);
    expect(onMap[0].uniforms).toEqual({ uSheet: 0 });
  };

  it("has more blocks than it is worth", () => {
    const h = makePass();
    // Blocks of 2 tiles.
    h.push({ ...PEONY, maxRadius: 400 }, { damageRadius: 400 });
    expectDirect(h.frame({ zoom: 0.34 }));
    expect(h.state.target).toBeNull();
    expect(h.frame({ zoom: 0.36 }).onSheet).toHaveLength(1);
  });

  it("is a warhead with blocks of less than two pixels", () => {
    const h = makePass();
    const finale = { ...PEONY, type: "fireworksFinale" } as const;
    // Blocks of 1 tile, and enough of them.
    for (let i = 0; i < 20; i++)
      h.push(finale, { bomb: "mirvWarhead", damageRadius: 18 });
    const { onSheet, onMap } = h.frame({ zoom: 1.9 });
    expect(onSheet).toEqual([]);
    expect(onMap.map((d) => [isLookup(d), d.count])).toEqual([[false, 20]]);
    expect(h.frame({ zoom: 2 }).onSheet).toHaveLength(1);
  });

  it("covers little of the screen, with all the others", () => {
    const h = makePass();
    h.push(PEONY); // 60 tiles wide: 120 pixels
    expectDirect(h.frame({ zoom: 2 }));
    // One off the screen doesn't count.
    for (const x of [1, 2, 5000]) h.push(PEONY, { x });
    expect(h.frame({ zoom: 2 }).onSheet).toEqual([]);
    h.push(PEONY, { x: 3 });
    expect(h.frame({ zoom: 2 }).onSheet).toHaveLength(1);
    // By itself again.
    h.pass.clear();
    h.push(PEONY);
    expect(h.frame({ zoom: 3.9 }).onSheet).toEqual([]);
    expect(h.frame({ zoom: 4 }).onSheet).toHaveLength(1);
    // The others are quicker to draw, so it pays later: from 300 pixels.
    h.pass.clear();
    h.push(BOIL);
    expect(h.frame({ zoom: 4.9 }).onSheet).toEqual([]);
    expect(h.frame({ zoom: 5 }).onSheet).toHaveLength(1);
    // Of Pixels, five or more pay later still: from 425 pixels across, together.
    const pixels = { ...PIXELS, maxRadius: 300 };
    for (const [count, least] of [
      [1, 300],
      [4, 300],
      [5, 300 * Math.SQRT2],
    ]) {
      h.pass.clear();
      for (let x = 0; x < count; x++) h.push(pixels, { x, damageRadius: 30 });
      const { reach, radius } = h.frame({ ms: 1500, zoom: 0.8 }).blasts[0];
      const from = least / (2 * reach * radius * Math.sqrt(count));
      const drawn = [from - 0.01, from + 0.01].map(
        (zoom) => h.frame({ ms: 1500, zoom }).onSheet.length,
      );
      expect(drawn, `${count} at ${from}`).toEqual([0, 1]);
    }
    // A hydrogen bomb's Willow is the slowest of all, and then its Finale.
    const hydro = { bomb: "hydro", damageRadius: 100 } as const;
    for (const [type, zoom] of [
      ["fireworksWillow", 0.7],
      ["fireworksFinale", 0.8],
      ["fireworksPeony", 1.19],
    ] as const) {
      h.pass.clear();
      h.push({ ...PEONY, type, maxRadius: 100, pixelSize: 1 }, hydro);
      // By then Willow has spread, too.
      const ms = 2000;
      expect(h.frame({ ms, zoom: zoom - 0.01 }).onSheet).toEqual([]);
      expect(h.frame({ ms, zoom }).onSheet).toHaveLength(1);
    }
    // An atom bomb's Finale counts like the other fireworks.
    h.pass.clear();
    h.push({ ...PEONY, type: "fireworksFinale" });
    expect(h.frame({ zoom: 3.9 }).onSheet).toEqual([]);
    expect(h.frame({ zoom: 4 }).onSheet).toHaveLength(1);
  });

  it("found no room left, and nothing is lost", () => {
    const h = makePass();
    const big = { ...PEONY, maxRadius: 100, pixelSize: 1 };
    for (let x = 0; x < 30; x++) h.push(big, { x });
    const { onMap, blasts } = h.frame();
    expect(blasts.map((b) => b.x)).toEqual(
      Array.from({ length: 30 }, (_, i) => i),
    );
    expect(onMap.map((d) => [isLookup(d), d.first, d.count])).toEqual([
      [true, 0, 25],
      [false, 25, 5],
    ]);
    // The next frame fits again.
    h.pass.clear();
    h.push(big);
    expect(h.frame().onMap.map(isLookup)).toEqual([true]);
  });

  it("is wider than the whole sheet", () => {
    const h = makePass();
    h.push({ ...PIXELS, maxRadius: 1100, thickness: 2 });
    h.push(PIXELS, { startMs: 15_400 });
    // Not at first, but by the time it is that wide.
    const { onMap } = h.frame({ ms: 15_500 });
    expect(onMap.map((d) => [isLookup(d), d.count])).toEqual([
      [false, 1],
      [true, 1],
    ]);
  });

  it("met a framebuffer that doesn't work", () => {
    const h = makePass({ prepare: false });
    h.state.isComplete = false;
    expect(h.push(PEONY)).toBe(true);
    expect(h.state.target).toBeNull();
    // Only the group's program, vertex array and buffers are left.
    expect(h.state.live.size).toBe(4);
    expectDirect(h.frame());
    // It isn't tried again.
    h.state.isComplete = true;
    h.push({ ...PEONY, type: "crystal" });
    expect(h.state.calls.filter((c) => c === "createFramebuffer")).toHaveLength(
      1,
    );
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("met a lookup shader that won't build", () => {
    const h = makePass({ prepare: false });
    h.state.broken = LOOKUP;
    expect(h.push(PEONY)).toBe(true);
    expectDirect(h.frame());
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("is in a frame that didn't ask for the sheet", () => {
    const h = makePass();
    h.push(PEONY);
    expect(h.frame().onSheet).toHaveLength(1);
    expectDirect(h.frame({ sheet: false }));
  });
});

it("tries again after a context lost while it makes the sheet", () => {
  const h = makePass({ prepare: false });
  getReady(h.pass, "shockwaveRing", "atom"); // the same shader, but it needs no sheet
  h.state.lost = true;
  expect(h.push(PIXELS)).toBe(false);
  h.state.lost = false;
  expect(h.push(PIXELS)).toBe(true);
  expect(h.frame().onSheet).toHaveLength(1);
  expect(consoleError).not.toHaveBeenCalled();
});

it("keeps overlapping blasts in order when only some are on the sheet", () => {
  const h = makePass();
  const large = { ...PEONY, maxRadius: 200 };
  const small = { ...large, pixelSize: 1 };
  const order = [large, large, small, large, small, small];
  order.forEach((params, x) => h.push(params, { x, damageRadius: 200 }));
  const { onSheet, onMap, blasts } = h.frame({ zoom: 0.4 });
  expect(onSheet).toMatchObject([{ first: 0, count: 6 }]);
  // The small ones have no area, so nothing of them lands on the sheet.
  expect(blasts.map((b) => [b.x, b.area[2]])).toEqual([
    [0, 101],
    [1, 101],
    [2, 0],
    [3, 101],
    [4, 0],
    [5, 0],
  ]);
  expect(onMap.map((d) => [isLookup(d), d.first, d.count])).toEqual([
    [true, 0, 2],
    [false, 2, 1],
    [true, 3, 1],
    [false, 4, 2],
  ]);
  // And from the first one again.
  expect(h.frame({ ms: 1300, zoom: 0.4 }).onSheet).toMatchObject([
    { first: 0, count: 6 },
  ]);
});

it("does no work for blasts off the screen", () => {
  const h = makePass();
  h.push(PEONY, { x: 0 });
  h.push(PEONY, { x: 5000 });
  h.push(PEONY, { x: 129 }); // 100 tiles from the middle to the screen's edge
  h.push(PEONY, { y: -110 }); // no further than 75 up
  const { onMap, blasts } = h.frame();
  expect(blasts.map((b) => b.area[2])).toEqual([16, 0, 16, 0]);
  expect(onMap).toHaveLength(1); // and still one call
  h.pass.clear();
  h.push(PEONY, { x: 5000 });
  expect(h.frame().onSheet).toEqual([]);
});

it("leaves the screen as it found it, at its present size", () => {
  const h = makePass();
  for (const size of [
    [800, 600],
    [1170, 2532],
  ])
    for (const blend of [true, false]) {
      h.state.size = size;
      h.state.blend = blend;
      h.state.details.length = 0;
      h.pass.clear();
      h.push(PEONY); // a new one, whose picture isn't there yet
      h.pass.tick();
      h.pass.drawSheet(camera(4), 4);
      expect(h.state.details.map((d) => d.blend)).toEqual([false]);
      expect(h.state.target).toBeNull();
      expect(h.state.viewport).toEqual([0, 0, ...size]);
      expect(h.state.blend).toBe(blend);
    }
});

it("draws a full MIRV with one upload, one sheet call and one map call", () => {
  const h = makePass();
  const small = { bomb: "mirvWarhead" as const, damageRadius: 18 };
  const finale = { ...PEONY, type: "fireworksFinale" } as const;
  for (let i = 0; i < 350; i++) h.push(finale, { ...small, x: i % 90 });
  const { onSheet, onMap } = h.frame();
  expect(onSheet.map((d) => d.count)).toEqual([350]);
  expect(onMap.map((d) => [isLookup(d), d.count])).toEqual([[true, 350]]);
  expect(h.state.uploads).toHaveLength(1);
});

it("frees the sheet with the rest on dispose", () => {
  const h = makePass();
  h.push(PEONY);
  h.frame();
  expect(h.state.live.size).toBeGreaterThan(0);
  h.pass.dispose();
  expect(h.state.live.size).toBe(0);
  h.pass.drawSheet(camera(4), 4);
  expect(h.state.live.size).toBe(0);
});

it("makes and draws nothing while the switch is off", () => {
  const h = makePass({ redrawnExplosions: false });
  expect(h.push(PEONY)).toBe(false);
  expect(h.frame()).toEqual({ onSheet: [], onMap: [], blasts: [] });
  expect(h.state.calls).toEqual([]);
});
