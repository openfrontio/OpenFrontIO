/**
 * FxBlastPass on a recording WebGL context: which explosions it takes, what it
 * uploads for them and what it builds. How FxPass falls back when it doesn't
 * take one is in FxPassFallback.test.ts.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  perBomb,
  REDRAWN_EXPLOSIONS_LIVE,
} from "@openfront/shared/EffectSettings";
import type { Rgb } from "@openfront/shared/ExplosionInks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RING_STEPS,
  ringSpread,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastLimits";
import {
  BLAST_STYLES,
  BURST_KIND,
  STAYS_FULL,
} from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import {
  BLAST_SOURCES,
  FxBlastPass,
} from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import { MAX_STAMPS } from "../../../../src/client/render/gl/passes/fx-pass/SparklesStamp";
import {
  createRenderSettings,
  type RenderSettings,
} from "../../../../src/client/render/gl/RenderSettings";
import type { NukeExplosionRenderParams } from "../../../../src/client/render/types";
import {
  BLAST_FLOATS,
  BOIL,
  fakeBlastGl,
  getReady,
  OLD_STYLES,
  PendingImage,
  PIXELS,
  PIXELS_SPLIT,
  PIXELS_SURGE,
  pushReady,
  readBlast,
  SHOCKWAVE,
  SPARKLES,
  STAND_IN_SHAPES,
} from "./BlastFixtures";

function makePass(
  redrawnExplosions = true,
  reducedMotion = () => false,
  simplifiesFarOut?: boolean,
) {
  const { gl, state } = fakeBlastGl();
  const settings = { fx: { redrawnExplosions } } as unknown as RenderSettings;
  const pass = new FxBlastPass(gl, settings, reducedMotion, simplifiesFarOut, {
    ...BLAST_SOURCES,
    shapes: STAND_IN_SHAPES,
  });
  let now = 1000;
  pass.setTimeFn(() => now);
  return {
    pass,
    state,
    settings,
    push: (
      params: NukeExplosionRenderParams,
      {
        x = 10,
        y = 20,
        bomb = "atom" as NukeExplosionType,
        damageRadius = 30,
        startMs = 1000,
      } = {},
    ) => pushReady(pass, x, y, bomb, damageRadius, startMs, params),
    /** Has a frame drawn at this many pixels to a tile. */
    zoomTo: (zoom: number) => pass.drawSheet(new Float32Array(9), zoom),
    /** Advance to `ms`, draw, and return each upload made for that frame. */
    frame(ms: number) {
      now = ms;
      state.uploads.length = 0;
      state.draws.length = 0;
      pass.tick();
      pass.draw(new Float32Array(9));
      return state.uploads;
    },
    /**
     * The same with what is done off screen first, seen from x. Returns the
     * stamps uploaded and the Sparkles drawn, without their bursts.
     */
    offscreen(ms: number, zoom = 4, x = 0) {
      now = ms;
      state.uploads.length = state.details.length = state.pictures.length = 0;
      const camera = new Float32Array([
        ...[zoom / 400, 0, 0, 0, -zoom / 300, 0],
        ...[(-x * zoom) / 400, 0, 1],
      ]);
      pass.tick();
      pass.drawSheet(camera, zoom);
      expect(state.details).toEqual([]);
      const stamps = [...state.pictures];
      pass.draw(camera);
      expect(state.pictures).toEqual(stamps);
      const stars = state.uploads.flatMap(readAll).filter((b) => b.kind === 31);
      return { stamps, stars };
    },
  };
}

/** The same, with the burst picture loaded. */
async function makeLoadedPass(reducedMotion?: () => boolean) {
  const h = makePass(true, reducedMotion);
  getReady(h.pass, "shockwaveRing", "atom");
  await PendingImage.finish();
  return h;
}

/** Every instance in an upload. */
const readAll = (upload: Float32Array) =>
  Array.from({ length: upload.length / BLAST_FLOATS }, (_, i) =>
    readBlast(upload, i),
  );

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

describe("the switch", () => {
  it("is off for players, whatever a saved settings file says", async () => {
    expect(REDRAWN_EXPLOSIONS_LIVE).toBe(false);
    expect(createRenderSettings().fx.redrawnExplosions).toBe(false);

    // Settings saved from the debug panel hold every value it shows.
    const path = "../../../../src/client/render/gl/render-settings.json";
    const { default: shipped } =
      await import("../../../../src/client/render/gl/render-settings.json");
    expect(shipped.fx).not.toHaveProperty("redrawnExplosions");
    const saved = { ...shipped.fx, debrisDensity: 3, redrawnExplosions: true };
    vi.resetModules();
    vi.doMock(path, () => ({ default: { ...shipped, fx: saved } }));
    const again =
      await import("../../../../src/client/render/gl/RenderSettings");
    expect(again.createRenderSettings().fx).toEqual({
      ...saved,
      redrawnExplosions: false,
    });
    vi.doUnmock(path);
  });

  it("takes nothing, builds nothing and loads nothing while off", () => {
    const h = makePass(false);
    h.pass.prepare("shockwaveRing", "atom");
    h.pass.prepare("sparklesStars", "atom");
    h.pass.prepare("boil", "atom");
    expect(h.push(SHOCKWAVE)).toBe(false);
    expect(h.push(SPARKLES)).toBe(false);
    expect(h.push(BOIL)).toBe(false);
    expect(h.frame(1100)).toEqual([]);
    expect(h.state.calls).toEqual([]);
    expect(PendingImage.waiting).toEqual([]);
  });

  it("can be turned on while running", () => {
    const h = makePass(false);
    expect(h.push(BOIL)).toBe(false);
    h.settings.fx.redrawnExplosions = true;
    expect(h.push(BOIL)).toBe(true);
  });
});

describe("what a blast uploads", () => {
  it("packs 35 floats at locations 1 to 10, one set per blast", () => {
    const h = makePass();
    h.push(BOIL);
    const perBlast = h.state.pointers.filter((p) => p.location > 0);
    expect(perBlast.map((p) => p.location)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    let floats = 0;
    for (const p of perBlast) {
      expect(p.offset).toBe(floats * 4);
      expect(p.stride).toBe(BLAST_FLOATS * 4);
      expect(h.state.divisors.get(p.location)).toBe(1);
      floats += p.size;
    }
    expect(floats).toBe(BLAST_FLOATS);
  });

  it("describes a new style", () => {
    const h = makePass();
    expect(h.push(BOIL, { x: 100, y: 7 })).toBe(true);
    const [upload] = h.frame(1250);
    expect(upload).toHaveLength(BLAST_FLOATS);
    expect(readBlast(upload)).toEqual({
      x: 100,
      y: 7,
      radius: 30,
      age: 0.25,
      seed: 1 + ((100 * 31 + 7 * 17) % 97),
      lite: 0,
      pixelSize: 2,
      fade: 1,
      knobs: [8, 1.5, 1.25],
      solidRadius: 30,
      solidPace: 1,
      kind: 0,
      big: 0,
      plain: 0,
      inks: BOIL.colors,
      area: [0, 0, 0, 0], // not on the sheet
      reach: 1,
      cut: 1,
      hole: 0,
    });
  });

  it("fades the shapes in and out, and nothing else", () => {
    const fades = (params: NukeExplosionRenderParams) => {
      const h = makePass();
      h.push(params);
      return [1000, 1027.5, 1055, 1500, 1920, 1960, 1999].map(
        (ms) => readBlast(h.frame(ms)[0]).fade,
      );
    };
    const [first, rising, up, middle, down, falling, last] = fades(BOIL);
    expect([first, up, middle, down]).toEqual([0, 1, 1, 1]);
    expect(rising).toBeCloseTo(0.5);
    expect(falling).toBeCloseTo(0.5);
    expect(last).toBeLessThan(0.001);
    expect(fades({ ...BOIL, type: "crystal" })).toEqual(Array(7).fill(1));
  });

  it("draws a warhead's Skull and fireworks on 36 blocks, whatever it asks for", () => {
    const pixelSize = (type: typeof BOIL.type, bomb: NukeExplosionType) => {
      const h = makePass();
      h.push({ ...BOIL, type, pixelSize: 1 }, { bomb, damageRadius: 9 });
      return readBlast(h.frame(1100)[0]).pixelSize;
    };
    for (const type of ["skull", "fireworksPeony", "fireworksFinale"] as const)
      expect(pixelSize(type, "mirvWarhead")).toBe(0.5);
    expect(pixelSize("skull", "atom")).toBeCloseTo(9 / 15);
    expect(pixelSize("boil", "mirvWarhead")).toBeCloseTo(0.9);
  });

  it("marks warheads as simple and hydrogen bombs as big", () => {
    const h = makePass();
    h.push(BOIL, { bomb: "mirvWarhead", damageRadius: 18 });
    h.push(BOIL, { bomb: "hydro", damageRadius: 100 });
    const [upload] = h.frame(1100);
    expect(readBlast(upload, 0)).toMatchObject({ lite: 1, big: 0, radius: 18 });
    expect(readBlast(upload, 1)).toMatchObject({ lite: 0, big: 1, radius: 30 });
  });

  it("never reaches past the damage area", async () => {
    const h = makePass();
    h.push(BOIL, { damageRadius: 16 });
    expect(readBlast(h.frame(1100)[0])).toMatchObject({
      radius: 16,
      solidRadius: 16,
    });
    getReady(h.pass, "shockwaveRing", "atom");
    await PendingImage.finish();
    h.push(SHOCKWAVE, { damageRadius: 100, bomb: "hydro" });
    h.push(SHOCKWAVE, { damageRadius: 30 });
    h.push(SHOCKWAVE, { damageRadius: 18, bomb: "mirvWarhead" });
    const bursts = readAll(h.frame(1100)[1]).filter(
      (b) => b.kind === BURST_KIND,
    );
    // The burst picture is 60 tiles wide, whatever the bomb.
    expect(bursts.map((b) => b.radius)).toEqual([30, 30, 18]);
    expect(bursts.map((b) => b.solidRadius)).toEqual([30, 30, 18]);
  });

  it("gives a small blast smaller art pixels, so that it still has enough", () => {
    const pixelSize = (
      size: number,
      damageRadius: number,
      maxRadius: number,
    ) => {
      const h = makePass();
      h.push({ ...BOIL, pixelSize: size, maxRadius }, { damageRadius });
      return readBlast(h.frame(1010)[0]).pixelSize;
    };
    expect(pixelSize(3, 30, 30)).toBe(3);
    expect(pixelSize(6, 100, 100)).toBe(6);
    expect(pixelSize(3, 30, 12)).toBeCloseTo(1.2);
    expect(pixelSize(3, 16, 30)).toBeCloseTo(1.6); // the tutorial's
    expect(pixelSize(1, 18, 7)).toBeCloseTo(0.7);
  });

  it("gives a small blast with fine detail more of them", () => {
    const pixelSize = (
      size: number,
      bomb: NukeExplosionType,
      damageRadius: number,
      maxRadius: number,
      type: typeof BOIL.type = "skull",
    ) => {
      const h = makePass();
      h.push(
        { ...BOIL, type, pixelSize: size, maxRadius },
        { bomb, damageRadius },
      );
      return readBlast(h.frame(1010)[0]).pixelSize;
    };
    expect(pixelSize(2, "atom", 30, 30)).toBe(2);
    expect(pixelSize(1, "atom", 30, 12)).toBeCloseTo(0.8); // the smallest
    expect(pixelSize(2, "atom", 16, 30)).toBeCloseTo(16 / 15); // the tutorial's
    expect(pixelSize(6, "hydro", 100, 100)).toBe(6);
    expect(pixelSize(6, "hydro", 100, 40)).toBeCloseTo(40 / 15);
    expect(pixelSize(2, "atom", 16, 30, "circuit")).toBeCloseTo(16 / 15);
    expect(pixelSize(2, "atom", 16, 30, "bloom")).toBeCloseTo(1.6);
    const firework = "fireworksFinale";
    expect(pixelSize(2, "atom", 16, 30, firework)).toBeCloseTo(16 / 15);
    // A hydrogen bomb's has more shells or tracks to fit in.
    for (const type of [firework, "circuit"] as const) {
      expect(pixelSize(4, "hydro", 100, 100, type)).toBe(4);
      expect(pixelSize(4, "hydro", 100, 40, type)).toBeCloseTo(40 / 25);
    }
  });

  // One line each: with fewer it breaks up, or runs into itself.
  it.each(["whorl", "thunder"] as const)(
    "gives a coarse %s at least 18 art pixels, on every bomb",
    (type) => {
      const pixelSize = (
        size: number,
        bomb: NukeExplosionType,
        damageRadius: number,
        maxRadius: number,
      ) => {
        const h = makePass();
        h.push(
          { ...BOIL, type, pixelSize: size, maxRadius },
          { bomb, damageRadius },
        );
        return readBlast(h.frame(1010)[0]).pixelSize;
      };
      expect(pixelSize(3, "atom", 30, 30)).toBeCloseTo(30 / 18);
      expect(pixelSize(1, "atom", 16, 30)).toBeCloseTo(16 / 18); // the tutorial's
      expect(pixelSize(6, "hydro", 100, 100)).toBeCloseTo(100 / 18);
      expect(pixelSize(3, "hydro", 100, 40)).toBeCloseTo(40 / 18);
      expect(pixelSize(1, "mirvWarhead", 18, 7)).toBeCloseTo(7 / 18);
      // Fine enough already.
      expect(pixelSize(1, "atom", 30, 30)).toBe(1);
      expect(pixelSize(1, "atom", 30, 18)).toBe(1);
      expect(pixelSize(3, "hydro", 100, 100)).toBe(3);
      expect(pixelSize(1, "mirvWarhead", 18, 18)).toBe(1);
    },
  );

  // The picture is square and a few of its flecks lie past the circle. Tests
  // can't run the shader, so this only checks that the trim is there.
  it("trims the burst picture to the solid radius", () => {
    const burst = BLAST_SOURCES.base.match(/int burst\(\) \{[^]*?\n\}/)![0];
    expect(burst).toMatch(/bool isIn = [^;]*<= solid\.x[^;]*;/);
    expect(burst).toMatch(/if \(!isIn \|\| [^;]*\) col = -1;\s*return col;/);
  });

  it("makes four colours of one, and cycles them when asked", () => {
    const h = makePass();
    h.push({ ...BOIL, colors: [[0, 0, 1]] });
    h.push({ ...BOIL, transitionSpeed: 2 });
    const inksAt = (ms: number) => {
      const [upload] = h.frame(ms);
      return [readBlast(upload, 0).inks, readBlast(upload, 1).inks];
    };
    const [still, turning] = inksAt(1000);
    expect(new Set(still.map(String)).size).toBe(4);
    expect(turning).toEqual(BOIL.colors);
    const [later, turned] = inksAt(1500); // half a second: one place along
    expect(later).toEqual(still);
    expect(turned).toEqual([...BOIL.colors.slice(1), BOIL.colors[0]]);
  });
});

describe("Shockwave, Sparkles and Pixels", () => {
  it("draws shockwave as the recoloured burst with its ring on top", async () => {
    const h = await makeLoadedPass();
    expect(h.push(SHOCKWAVE)).toBe(true);
    const [upload] = h.frame(1315);
    const [burst, ring] = readAll(upload);
    expect(upload).toHaveLength(2 * BLAST_FLOATS);
    // Nine frames of 70 ms, like the normal burst.
    expect(burst).toMatchObject({ kind: BURST_KIND, radius: 30, age: 0.5 });
    // 210 tiles wide at 140 a second: a second and a half.
    expect(ring).toMatchObject({ kind: 30, radius: 105, knobs: [4, 0, 0] });
    expect(ring.age).toBeCloseTo(315 / 1500);
    for (const part of [burst, ring]) {
      expect(part).toMatchObject({ x: 10, y: 20, seed: burst.seed });
      expect(part.inks).toEqual(SHOCKWAVE.colors);
    }
    // The ring plays on alone, for as long as it was sold with.
    expect(readAll(h.frame(1629)[0]).map((b) => b.kind)).toEqual([21, 30]);
    expect(readAll(h.frame(1630)[0]).map((b) => b.kind)).toEqual([30]);
    expect(h.frame(2499)).toHaveLength(1);
    expect(h.frame(2500)).toEqual([]);
  });

  // The other way round from Shockwave: over the ball, the first streaks could
  // be misread as another shape.
  it("draws sparkles' stars under the recoloured burst", async () => {
    const h = await makeLoadedPass();
    expect(h.push(SPARKLES)).toBe(true);
    expect(readAll(h.frame(1100)[0]).map((b) => b.kind)).toEqual([31, 21]);
    const alone = readAll(h.frame(1750)[0]); // the burst is over by now
    expect(alone).toHaveLength(1);
    expect(alone[0]).toMatchObject({
      kind: 31,
      radius: 105,
      age: 0.5,
    });
  });

  it("looks sparkles up in their stamps, whatever the zoom", async () => {
    const h = await makeLoadedPass();
    h.push(SPARKLES);
    h.push(SPARKLES, { x: 30 });
    const { stamps, stars } = h.offscreen(1100);
    const middles = stamps.map((s) => [s.x + s.width / 2, s.y + s.height / 2]);
    expect(middles).toHaveLength(2);
    expect(middles[0]).not.toEqual(middles[1]);
    expect(stars.map((b) => b.knobs.slice(0, 2))).toEqual(middles);
    for (const zoom of [0.3, 1, 8]) {
      expect(h.offscreen(1100, zoom).stars).toEqual(stars);
      // Straight on the map, from the burst's picture and the stamps.
      expect(h.state.details).toHaveLength(1);
      expect(h.state.details[0]).toMatchObject({ target: null, count: 4 });
      expect(h.state.details[0].textures).toHaveLength(2);
      expect(h.state.details[0].textures).not.toContain(null);
    }
  });

  it("uploads a stamp only when the pose has changed", async () => {
    const h = await makeLoadedPass();
    h.push(SPARKLES); // 1.5 s in 32 poses: 46.9 ms each
    const uploads = [1000, 1010, 1046, 1047, 1060, 1093, 1094, 1494].map(
      (ms) => h.offscreen(ms).stamps.length,
    );
    expect(uploads).toEqual([1, 0, 0, 1, 0, 0, 1, 1]);
  });

  it("uploads no stamps for blasts off the screen", async () => {
    const h = await makeLoadedPass();
    h.push(SPARKLES, { x: 5000 });
    h.push(SPARKLES, { x: 0 });
    expect(h.offscreen(1100).stamps).toHaveLength(1);
    expect(h.offscreen(1110).stamps).toHaveLength(0);
    // Turning to it gives its stamp at once, in the pose it has by then.
    expect(h.offscreen(1110, 4, 5000).stamps).toHaveLength(1);
  });

  it("gives the same sparkles to every player", async () => {
    const [a, b] = [await makeLoadedPass(), await makeLoadedPass()];
    b.push(SPARKLES, { x: 40 }); // the players saw different ones before it
    a.push(SPARKLES);
    b.push(SPARKLES);
    const bytes = (h: typeof a) =>
      [1300, 1700].map((ms) => h.offscreen(ms).stamps.pop()!.data);
    expect(bytes(a)).toEqual(bytes(b));
  });

  it("leaves sparkles without room for a stamp to the normal explosion", async () => {
    const h = await makeLoadedPass();
    for (let x = 0; x < MAX_STAMPS; x++)
      expect(h.push(SPARKLES, { x })).toBe(true);
    expect(h.push(SPARKLES, { x: 999 })).toBe(false);
    // Not half of it either, and those that have begun go on.
    expect(h.offscreen(1100).stars).toHaveLength(MAX_STAMPS);
    expect(readAll(h.frame(1100)[0])).toHaveLength(MAX_STAMPS + 60); // the first 60 with a burst
    expect(h.push(PIXELS)).toBe(true);
    // They give their place back when they are over.
    h.frame(2500);
    for (let x = 0; x < MAX_STAMPS; x++)
      expect(h.push(SPARKLES, { x, startMs: 2500 })).toBe(true);
    expect(h.push(SPARKLES)).toBe(false);
    h.pass.clear();
    expect(h.push(SPARKLES)).toBe(true);
  });

  it("leaves sparkles to the normal explosion without memory for stamps", async () => {
    const h = await makeLoadedPass();
    h.state.isFull = true;
    getReady(h.pass, "sparklesStars", "atom");
    expect(h.push(SPARKLES)).toBe(false);
    expect(h.push(SPARKLES)).toBe(false);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(h.push(SHOCKWAVE)).toBe(true);
    expect(h.offscreen(1100).stamps).toEqual([]);
  });

  it("makes no room for stamps before sparkles are prepared", async () => {
    const h = await makeLoadedPass();
    const before = h.state.live.size;
    h.push(SHOCKWAVE);
    h.offscreen(1100);
    expect(h.state.live.size).toBe(before);
    getReady(h.pass, "sparklesStars", "atom");
    getReady(h.pass, "sparklesStars", "atom");
    expect(h.state.live.size).toBe(before + 1);
    h.pass.dispose();
    expect(h.state.live.size).toBe(0);
  });

  it.each([
    [PIXELS, 33],
    [PIXELS_SPLIT, 34],
    [PIXELS_SURGE, 35],
  ])("draws $type without waiting for the burst picture", (item, kind) => {
    const h = makePass();
    expect(h.push(item)).toBe(true);
    expect(PendingImage.waiting).toEqual([]);
    const blasts = readAll(h.frame(1750)[0]);
    expect(blasts).toHaveLength(1);
    // Block size, dither and spread density. The solid part is over sooner.
    expect(blasts[0]).toMatchObject({
      kind,
      radius: 105,
      age: 0.5,
      knobs: [4, 1, 30],
      solidRadius: 30,
    });
    expect(blasts[0].solidPace).toBeCloseTo(1500 / 950);
    expect(h.frame(2499)).toHaveLength(1);
    expect(h.frame(2500)).toEqual([]);
  });

  it("keeps overlapping blasts whole: each burst with its own effect", async () => {
    const h = await makeLoadedPass();
    h.push(SHOCKWAVE, { x: 1 });
    h.push(PIXELS, { x: 2 });
    h.push(SPARKLES, { x: 3 });
    expect(readAll(h.frame(1100)[0]).map((b) => [b.x, b.kind])).toEqual([
      [1, 21],
      [1, 30],
      [2, 33],
      [3, 31],
      [3, 21],
    ]);
  });

  describe("with Shockwave after Shockwave on one spot", () => {
    /** Which parts are drawn of the blast at x: 21 is the burst, 30 the ring. */
    const partsAt = (h: ReturnType<typeof makePass>, x: number, ms = 1100) =>
      h
        .frame(ms)
        .flatMap(readAll)
        .filter((b) => b.x === x)
        .map((b) => b.kind);

    /** The ring of the blast at x, or undefined if it only has its burst. */
    const ringAt = (h: ReturnType<typeof makePass>, x: number, ms = 1100) =>
      h
        .frame(ms)
        .flatMap(readAll)
        .find((b) => b.x === x && b.kind === 30);
    const FULL = { radius: 105, plain: 0, knobs: [4, 0, 0] };
    const CALM = { radius: 30, plain: 1, knobs: [4, 0, 1] };
    const HYDRO = { bomb: "hydro", damageRadius: 100 } as const;
    const bigger = { ...SHOCKWAVE, maxRadius: 240 };
    const tiny = { ...SHOCKWAVE, maxRadius: 5 };

    it("gives a bomb on top of two others only its burst", async () => {
      const h = await makeLoadedPass();
      for (const x of [1, 2, 3, 30]) h.push(SHOCKWAVE, { x });
      expect([1, 2, 3, 30].map((x) => partsAt(h, x))).toEqual([
        ...[[21, 30], [21, 30], [21], [21]],
      ]);
    });

    it("gives one beside them a calmer ring, no wider than its damage", async () => {
      const h = await makeLoadedPass();
      for (const x of [1, 2, 60]) h.push(SHOCKWAVE, { x });
      expect(ringAt(h, 1)).toMatchObject(FULL);
      expect(ringAt(h, 2)).toMatchObject(FULL);
      expect(ringAt(h, 60)).toMatchObject(CALM);
      expect(partsAt(h, 60)).toEqual([21, 30]);
      // It sets out as fast as the others. The shader stops it at its own radius.
      expect(ringAt(h, 60)!.solidPace).toBe(ringAt(h, 1)!.solidPace);
      expect(ringAt(h, 60, 1500)!.solidPace).toBeGreaterThan(30);
    });

    it("counts a ring only where the two can meet", async () => {
      const h = await makeLoadedPass();
      for (const x of [1, 2]) h.push(SHOCKWAVE, { x });
      h.push(SHOCKWAVE, { x: 212 }); // 210 from the second, 211 from the first
      expect(ringAt(h, 212)).toMatchObject(FULL);
      h.pass.clear();
      for (const x of [1, 2, 210]) h.push(SHOCKWAVE, { x });
      expect(ringAt(h, 210)).toMatchObject(CALM);
      h.pass.clear();
      for (const x of [1, 2]) h.push(tiny, { x });
      h.push(SHOCKWAVE, { x: 200 });
      h.push(bigger, { x: 290, ...HYDRO });
      expect(ringAt(h, 200)).toMatchObject(FULL);
      expect(ringAt(h, 290)).toMatchObject({ radius: 240, plain: 0 });
    });

    it("counts a calmer ring as far as that one goes", async () => {
      const h = await makeLoadedPass();
      for (const x of [101, 102, 160]) h.push(SHOCKWAVE, { x });
      expect(ringAt(h, 160)).toMatchObject(CALM);
      // In reach of the second full one and, if it was full, of the calm one.
      h.push(SHOCKWAVE, { x: 311 });
      expect(ringAt(h, 311)).toMatchObject(FULL);
    });

    it("goes by the damage radius of the bomb that lands", async () => {
      const third = async (
        x: number,
        params: typeof SHOCKWAVE,
        place: { bomb?: NukeExplosionType; damageRadius: number },
      ) => {
        const h = await makeLoadedPass();
        for (let i = 0; i < 2; i++) h.push(params, { x: 0, ...place });
        h.push(params, { x, ...place });
        return ringAt(h, x);
      };
      expect(await third(101, bigger, HYDRO)).toMatchObject({
        radius: 100,
        plain: 1,
      });
      expect(await third(99, bigger, HYDRO)).toBeUndefined();
      // The tutorial's atom bomb.
      const small = { damageRadius: 16 };
      expect(await third(17, SHOCKWAVE, small)).toMatchObject({ radius: 16 });
      expect(await third(15, SHOCKWAVE, small)).toBeUndefined();
      // Items far smaller than the damage: their rings meet up to 10 tiles away.
      const atom = { damageRadius: 30 };
      const slow = { ...tiny, speed: 10 }; // a second
      expect(await third(9, slow, atom)).toBeUndefined();
      expect(await third(11, slow, atom)).toMatchObject({
        radius: 5,
        plain: 0,
      });
    });

    it("keeps each as it landed to the end", async () => {
      const h = await makeLoadedPass();
      const early = { ...SHOCKWAVE, speed: 400 }; // over at 1525
      for (const x of [1, 2]) h.push(early, { x });
      for (const x of [3, 60]) h.push(SHOCKWAVE, { x });
      for (let ms = 1000; ms < 2500; ms += 50) {
        expect(ringAt(h, 3, ms)).toBeUndefined();
        expect(ringAt(h, 60, ms)).toMatchObject(CALM);
      }
      expect(ringAt(h, 1, 1600)).toBeUndefined();
    });

    it("opens the next one when one of them is over", async () => {
      const h = await makeLoadedPass();
      h.push(SHOCKWAVE, { x: 1 });
      h.push(SHOCKWAVE, { x: 2 });
      h.frame(2490); // they last 1500 ms
      h.push(SHOCKWAVE, { x: 3, startMs: 2490 });
      h.frame(2510);
      h.push(SHOCKWAVE, { x: 4, startMs: 2510 });
      expect(partsAt(h, 3, 2550)).toEqual([21]);
      expect(partsAt(h, 4, 2550)).toEqual([21, 30]);
    });

    it("waits a second at least, however fast they are", async () => {
      const h = await makeLoadedPass();
      const fast = { ...SHOCKWAVE, speed: 400 }; // 525 ms
      h.push(fast, { x: 1 });
      h.push(fast, { x: 2 });
      h.frame(1990);
      h.push(fast, { x: 3, startMs: 1990 });
      h.frame(2000);
      h.push(fast, { x: 4, startMs: 2000 });
      expect(partsAt(h, 3, 2050)).toEqual([21]);
      expect(partsAt(h, 4, 2050)).toEqual([21, 30]);
    });

    it("forgets them when all is cleared", async () => {
      const h = await makeLoadedPass();
      for (const x of [1, 2, 3]) h.push(SHOCKWAVE, { x });
      h.pass.clear();
      h.push(SHOCKWAVE, { x: 4 });
      expect(partsAt(h, 4)).toEqual([21, 30]);
    });

    it("leaves warheads, other styles and still pictures as they are", async () => {
      const h = await makeLoadedPass();
      const warhead = { bomb: "mirvWarhead", damageRadius: 18 } as const;
      for (const x of [1, 2, 3]) h.push(SHOCKWAVE, { x, ...warhead });
      h.push(SHOCKWAVE, { x: 4 });
      for (const x of [5, 6, 7]) h.push(SPARKLES, { x });
      for (const x of [1, 2, 3, 4]) expect(partsAt(h, x)).toEqual([21, 30]);
      for (const x of [5, 6, 7]) expect(partsAt(h, x)).toEqual([31, 21]);

      const still = await makeLoadedPass(() => true);
      for (const x of [1, 2, 3]) still.push(SHOCKWAVE, { x });
      expect(partsAt(still, 3)).toEqual([21, 30]);
    });

    it("always shows something, even in the largest crowd", async () => {
      const h = await makeLoadedPass();
      for (let i = 0; i < 60; i++) h.push(PIXELS, { x: 500 + i });
      for (const x of [1, 2, 3]) h.push(SHOCKWAVE, { x });
      expect([1, 2, 3].map((x) => partsAt(h, x))).toEqual([[30], [30], [21]]);
    });
  });

  it("tells the shader how far Shockwave's ring is at each of its steps", async () => {
    for (const [bomb, damageRadius] of [
      ["atom", 30],
      ["hydro", 100],
      ["mirvWarhead", 18],
    ] as const) {
      const h = await makeLoadedPass();
      h.push(SHOCKWAVE, { bomb, damageRadius });
      const steps = new Set<number>();
      for (let ms = 1000; ms < 2500; ms += 7) {
        const ring = h
          .frame(ms)
          .flatMap(readAll)
          .find((blast) => blast.kind === 30);
        if (!ring) continue;
        const step = Math.floor(Math.fround(ring.age * RING_STEPS)); // as in the shader
        steps.add(step);
        expect(ring.solidPace).toBeCloseTo(
          ringSpread(step, ring.radius, damageRadius, bomb === "hydro"),
          3,
        );
      }
      expect(steps.size).toBe(RING_STEPS);
    }
  });

  it("keeps Pixels' blocks and their number within reason", () => {
    const knobs = (more: Partial<typeof PIXELS> & { dither?: number }) => {
      const h = makePass();
      h.push({ ...PIXELS, ...more });
      return readBlast(h.frame(1100)[0]).knobs;
    };
    expect(knobs({ thickness: 0.8 })[0]).toBe(2);
    expect(knobs({ thickness: 7 })[0]).toBe(7);
    expect(knobs({ thickness: 15 })[0]).toBe(12);
    expect(knobs({ density: 300 })[2]).toBe(30);
    expect(knobs({ density: 800 })[2]).toBe(40);
    expect(knobs({ density: 1 })[2]).toBe(5);
    expect(knobs({ density: 126 })[2]).toBe(13); // no part of a direction
    expect(knobs({ dither: 0 })[1]).toBe(0);
    expect(knobs({ dither: 1.5 })[1]).toBe(1.5);
  });

  it("uses the fallback for a setting that isn't a real number", async () => {
    const h = await makeLoadedPass();
    const knobs = (params: NukeExplosionRenderParams) => {
      h.pass.clear();
      h.push(params);
      return readAll(h.frame(1100)[0]).pop()!.knobs;
    };
    for (const bad of [NaN, Infinity, -Infinity]) {
      const both = { thickness: bad, density: bad };
      expect(knobs({ ...SHOCKWAVE, thickness: bad })).toEqual([4, 0, 0]);
      expect(knobs({ ...PIXELS, ...both, dither: bad })).toEqual([4, 1, 5]);
    }
  });

  it("fits Pixels' solid part to the bomb, and its time to the item's", () => {
    const h = makePass();
    const solid = (
      bomb: NukeExplosionType,
      damageRadius: number,
      more: Partial<typeof PIXELS> = {},
    ) => {
      h.pass.clear();
      h.push({ ...PIXELS, ...more }, { bomb, damageRadius });
      return readBlast(h.frame(1000)[0]);
    };
    expect(solid("hydro", 100).solidRadius).toBe(100);
    expect(solid("hydro", 100).solidPace).toBeCloseTo(1500 / 1300);
    expect(solid("mirvWarhead", 18).solidRadius).toBe(18);
    expect(solid("mirvWarhead", 18).solidPace).toBeCloseTo(1500 / 750);
    expect(solid("atom", 16).solidRadius).toBe(16); // the tutorial's
    // 60 tiles at 400 a second is over in 150 ms, solid part and all.
    expect(solid("atom", 30, { maxRadius: 30, speed: 400 }).solidPace).toBe(1);
  });

  it("shrinks Pixels with an item smaller than the damage area", () => {
    const h = makePass();
    h.push({ ...PIXELS, maxRadius: 5, thickness: 12 }, { damageRadius: 100 });
    const blast = readBlast(h.frame(1010)[0]);
    expect(blast).toMatchObject({ radius: 5, solidRadius: 5 });
    // Four blocks around the middle still fit.
    expect(blast.knobs[0] * Math.SQRT2).toBeLessThanOrEqual(5);
    expect(blast.knobs[0]).toBeGreaterThan(3);
  });

  it("cycles the colours of all three when the item asks for it", async () => {
    for (const item of [SHOCKWAVE, SPARKLES, PIXELS]) {
      const h = await makeLoadedPass();
      h.push({ ...item, transitionSpeed: 1 });
      const now = readAll(h.frame(1000)[0]).map((b) => b.inks);
      const later = readAll(h.frame(1500)[0]).map((b) => b.inks);
      const parts = item.type === "pixelsSlam" ? 1 : 2;
      const [a, b, c, d] = item.colors;
      expect(now).toEqual(Array(parts).fill([a, b, c, d]));
      const between = (from: Rgb, to: Rgb) =>
        from.map((v, i) => (v + to[i]) / 2);
      expect(later).toEqual(
        Array(parts).fill([
          between(a, b),
          between(b, c),
          between(c, d),
          between(d, a),
        ]),
      );

      h.pass.clear();
      h.push(item, { startMs: 1500 });
      const still = readAll(h.frame(1600)[0]).map((b) => b.inks);
      expect(readAll(h.frame(2000)[0]).map((b) => b.inks)).toEqual(still);
    }
  });

  it("draws a full MIRV of them with one upload and one call", async () => {
    const h = await makeLoadedPass();
    for (let i = 0; i < 350; i++) {
      h.push(SHOCKWAVE, { x: i, bomb: "mirvWarhead", damageRadius: 18 });
    }
    expect(h.frame(1100)).toHaveLength(1);
    expect(h.state.draws).toEqual([350 + 60]); // the first 60 with a burst
  });
});

describe("the life of a blast", () => {
  it("starts part-way through when it landed earlier", () => {
    const h = makePass();
    h.push(BOIL, { startMs: 600 });
    expect(readBlast(h.frame(1000)[0]).age).toBeCloseTo(0.4);
  });

  it("drops finished blasts and keeps the others in order", () => {
    const h = makePass();
    h.push(BOIL, { x: 1, startMs: 0 });
    h.push(BOIL, { x: 2, startMs: 500 });
    h.push(BOIL, { x: 3, startMs: 100 });
    h.push(BOIL, { x: 4, startMs: 600 });
    const xs = (upload: Float32Array) =>
      Array.from({ length: upload.length / BLAST_FLOATS }).map(
        (_, i) => readBlast(upload, i).x,
      );
    expect(xs(h.frame(999)[0])).toEqual([1, 2, 3, 4]);
    expect(xs(h.frame(1200)[0])).toEqual([2, 4]);
    expect(h.frame(1600)).toEqual([]);
  });

  it("draws a full MIRV with one upload and one call", () => {
    const h = makePass();
    for (let i = 0; i < 350; i++) {
      h.push(BOIL, { x: i, bomb: "mirvWarhead", damageRadius: 18 });
    }
    const uploads = h.frame(1100);
    expect(h.state.draws).toEqual([350]);
    expect(uploads).toHaveLength(1);
    expect(readBlast(uploads[0], 349).x).toBe(349);
  });

  it("forgets everything on clear", () => {
    const h = makePass();
    h.push(BOIL);
    h.frame(1100);
    h.pass.clear();
    h.state.uploads.length = 0;
    h.pass.draw(new Float32Array(9));
    expect(h.state.uploads).toEqual([]);
    expect(h.frame(1200)).toEqual([]);
  });

  it("frees everything it made on dispose", async () => {
    const h = makePass();
    h.push(BOIL);
    getReady(h.pass, "shockwaveRing", "atom");
    await PendingImage.finish();
    h.push(SHOCKWAVE);
    h.frame(1100);
    // Two programs with a vertex array and two buffers each, the picture, and
    // the sheet's program, texture and framebuffer.
    expect(h.state.live.size).toBe(12);
    h.pass.dispose();
    expect(h.state.live.size).toBe(0);
  });

  it("does not keep a picture that arrives after dispose", async () => {
    const h = makePass();
    h.pass.prepare("shockwaveRing", "atom");
    h.pass.dispose();
    await PendingImage.finish();
    expect(h.state.live.size).toBe(0);
  });
});

describe("Impact", () => {
  /** The age drawn at each of these moments after it lands. */
  const ages = (
    params: NukeExplosionRenderParams,
    times: number[],
    bomb: NukeExplosionType = "atom",
  ) => {
    const h = makePass();
    h.push(params, { bomb });
    return times.map((ms) => readBlast(h.frame(1000 + ms)[0]).age);
  };
  const every = (step: number, until: number) =>
    Array.from({ length: Math.ceil(until / step) }, (_, i) => i * step);
  const CRYSTAL = { ...BOIL, type: "crystal" } as const; // one second long

  it("changes nothing at 0, or left out", () => {
    const times = every(7, 1000);
    const today = times.map((ms) => Math.fround(ms / 1000));
    for (const item of [BOIL, CRYSTAL]) {
      expect(ages(item, times)).toEqual(today);
      expect(ages({ ...item, hold: 0 }, times)).toEqual(today);
    }
    expect(ages({ ...PIXELS, hold: 0 }, times)).toEqual(ages(PIXELS, times));
  });

  /** The age it jumps to when a hold of `heldMs` from `start` ends. */
  const release = (
    params: NukeExplosionRenderParams & { hold: number },
    {
      bomb = "atom" as NukeExplosionType,
      start = 0,
      heldMs = params.hold,
    } = {},
  ) => ages(params, [start + heldMs + 0.001], bomb)[0];

  it("stays on the first pose, then jumps and plays to the usual end", () => {
    const item = { ...CRYSTAL, hold: 120 };
    const times = [0, 60, 120, 120.001, 560, 999];
    const [first, held, last, burst, half, end] = ages(item, times);
    expect([first, held, last]).toEqual([0, 0, 0]);
    expect(burst).toBeCloseTo(0.25, 5);
    expect(half).toBeCloseTo((0.25 + 1) / 2);
    expect(end).toBeCloseTo(1 - 0.75 / 880, 6);
    const h = makePass();
    h.push(item);
    expect(h.frame(1999)).toHaveLength(1);
    expect(h.frame(2000)).toEqual([]);
  });

  it("jumps less after a shorter hold", () => {
    const at = (hold: number, bomb: NukeExplosionType) =>
      release({ ...CRYSTAL, hold }, { bomb });
    for (const bomb of ["atom", "hydro"] as const) {
      expect(at(200, bomb)).toBeCloseTo(0.25, 5);
      expect(at(120, bomb)).toBeCloseTo(0.25, 5);
      expect(at(80, bomb)).toBeCloseTo((0.25 * 80) / 120, 5);
      expect(at(10, bomb)).toBeCloseTo((0.25 * 10) / 120, 5);
      expect(at(0, bomb)).toBeCloseTo(0, 5);
    }
    expect(at(120, "mirvWarhead")).toBeCloseTo(0.2, 5);
    expect(at(80, "mirvWarhead")).toBeCloseTo(0.2, 5);
    expect(at(10, "mirvWarhead")).toBeCloseTo((0.2 * 10) / 80, 5);
  });

  it("jumps on from the pose it holds, never back", () => {
    const boil = BLAST_STYLES.boil.holdAge!;
    const start = boil * 1000;
    const half = release({ ...BOIL, hold: 60 }, { start });
    expect(half).toBeCloseTo((boil + 0.25) / 2, 5);
    expect(release({ ...BOIL, hold: 120 }, { start })).toBeCloseTo(0.25, 5);

    // Already past where a warhead jumps to, so it just plays on.
    const claw = BLAST_STYLES.claw.holdAge!;
    expect(claw).toBeGreaterThan(0.2);
    const item = { ...BOIL, type: "claw", hold: 80 } as const;
    const from = claw * 1000 + 80;
    const seen = ages(item, [from, from + 0.001, 999], "mirvWarhead");
    expect(seen[0]).toBe(Math.fround(claw));
    expect(seen[1]).toBeCloseTo(claw, 5);
    expect(seen[1]).toBeGreaterThanOrEqual(seen[0]);
    expect(seen[2]).toBeCloseTo(1 - (1 - claw) / (1000 - from), 6);
  });

  it("leaves most of the solid part of a long Pixels to see", () => {
    for (const type of ["pixelsSlam", "pixelsSplit"] as const)
      for (const bomb of ["atom", "hydro", "mirvWarhead"] as const)
        for (const seconds of [4, 4.3, 5]) {
          const speed = (2 * PIXELS.maxRadius) / seconds;
          const at = (hold: number) => {
            const h = makePass();
            h.push({ ...PIXELS, type, speed, hold }, { bomb });
            const { age, solidPace } = readBlast(
              h.frame(1000 + hold + 0.001)[0],
            );
            return age * solidPace;
          };
          const name = `${type} ${bomb} ${seconds}`;
          expect(at(200), name).toBeCloseTo(0.4, 4);
          const full = bomb === "mirvWarhead" ? 80 : 120;
          expect(at(full), name).toBeCloseTo(0.4, 4);
          expect(at(full / 2), name).toBeCloseTo(0.2, 4);
        }
    // The other styles have no part that ends early.
    const long = { ...CRYSTAL, speed: 60 / 5, hold: 120 };
    expect(release(long)).toBeCloseTo(0.25, 5);
  });

  it("releases the default Pixels as before", () => {
    const at = (
      bomb: NukeExplosionType,
      maxRadius: number,
      speed: number,
      hold: number,
    ) => release({ ...PIXELS, maxRadius, speed, hold }, { bomb });
    expect(at("atom", 105, 140, 120)).toBeCloseTo(0.25, 5);
    expect(at("hydro", 125, 160, 120)).toBeCloseTo(0.25, 5);
    expect(at("mirvWarhead", 40, 100, 80)).toBeCloseTo(0.2, 5);
  });

  it("plays up to the pose it holds", () => {
    const { holdAge } = BLAST_STYLES.boil;
    const start = holdAge! * 1000;
    const item = { ...BOIL, hold: 120 };
    const [before, at, held, last, after] = ages(item, [
      ...[start / 2, start, start + 60, start + 120, start + 121],
    ]);
    expect(before).toBeCloseTo(holdAge! / 2);
    for (const age of [at, held, last]) expect(age).toBeCloseTo(holdAge!);
    expect(at).toBe(held);
    expect(after).toBeGreaterThan(held);
  });

  it("never goes back, on any style or bomb", () => {
    let count = 0;
    for (const [type, { holdAge }] of Object.entries(BLAST_STYLES)) {
      if (holdAge === undefined) continue;
      count++;
      const base = type.startsWith("pixels") ? PIXELS : BOIL;
      for (const bomb of ["atom", "hydro", "mirvWarhead"] as const) {
        for (const hold of [10, 80, 200]) {
          const item = { ...base, type, hold } as NukeExplosionRenderParams;
          const seen = ages(item, every(3, 1000), bomb);
          const sorted = [...seen].sort((a, b) => a - b);
          expect(seen, `${type} ${bomb} ${hold}`).toEqual(sorted);
          expect(
            seen.filter((a) => a === Math.fround(holdAge)).length,
          ).toBeGreaterThanOrEqual(Math.floor(hold / 3));
          expect(seen[seen.length - 1]).toBeLessThan(1);
        }
      }
    }
    expect(count).toBe(12);
  });

  it("holds a short blast for a fifth of its time at most", () => {
    // 36 tiles at 90 a second: 400 ms, so 80.
    const item = { ...CRYSTAL, maxRadius: 18, speed: 90, hold: 200 };
    const times = [80, 80.001, 399];
    const [held, burst, end] = ages(item, times, "mirvWarhead");
    expect(held).toBe(0);
    expect(burst).toBeCloseTo(0.2, 5);
    expect(end).toBeCloseTo(1 - 0.8 / 320, 6);
    // That is a full hold here, for an atom bomb too, and the jump grows evenly
    // up to it.
    const jump = (hold: number) =>
      release({ ...item, hold }, { heldMs: Math.min(hold, 80) });
    expect(jump(40)).toBeCloseTo(0.25 / 2, 5);
    expect(jump(70)).toBeCloseTo((0.25 * 70) / 80, 5);
    for (const hold of [80, 90, 120, 200])
      expect(jump(hold)).toBeCloseTo(0.25, 5);
    // And never for less than nothing, or no real time.
    for (const hold of [-50, NaN, Infinity])
      expect(ages({ ...CRYSTAL, hold }, [500])).toEqual([0.5]);
  });

  it("fades out by the same age, and keeps the colours to the clock", () => {
    const h = makePass();
    h.push({ ...BOIL, hold: 200, transitionSpeed: 2 });
    const { age, fade, inks } = readBlast(h.frame(1500)[0]);
    expect(age).toBeLessThan(0.45);
    expect(inks).toEqual([...BOIL.colors.slice(1), BOIL.colors[0]]);
    expect(fade).toBe(1);
    const late = readBlast(h.frame(1950)[0]);
    const x = (late.age - 0.92) / 0.08;
    expect(late.fade).toBeCloseTo(1 - x * x * (3 - 2 * x), 4);
    expect(late.fade).toBeLessThan(1);
  });

  it("does nothing on a style without a pose to hold", () => {
    const item = { ...BOIL, type: "whorl", hold: 200 } as const;
    expect(ages(item, [100, 500])).toEqual([Math.fround(0.1), 0.5]);
  });
});

describe("simpler blasts", () => {
  type Harness = ReturnType<typeof makePass>;
  const WARHEAD = { bomb: "mirvWarhead", damageRadius: 18 } as const;
  /** Lands `count` warheads out of the way, all still active. */
  const crowd = (h: Harness, count: number) => {
    for (let i = 0; i < count; i++)
      expect(h.push(BOIL, { ...WARHEAD, x: 500 + i })).toBe(true);
  };
  /** The blasts at x, as they are drawn now. */
  const at = (h: Harness, x: number, ms = 1010) =>
    h
      .frame(ms)
      .flatMap(readAll)
      .filter((b) => b.x === x);
  // Drawn with less on both big bombs: some styles stay as they are.
  const SPILL = { ...BOIL, type: "spill" } as const;

  it.each(["atom", "hydro"] as const)(
    "gives the 13th blast at once less detail, not the 12th, on %s",
    (bomb) => {
      const landAfter = (count: number) => {
        const h = makePass();
        crowd(h, count);
        h.push(SPILL, { x: 1, bomb });
        return at(h, 1)[0];
      };
      expect(landAfter(11).plain).toBe(0);
      expect(landAfter(12).plain).toBe(1);
      // Only the detail goes.
      expect({ ...landAfter(12), plain: 0 }).toEqual(landAfter(11));
    },
  );

  it("counts blasts, whatever they are and not what they are drawn with", async () => {
    const h = await makeLoadedPass();
    // Two instances each.
    for (let i = 0; i < 6; i++) h.push(SHOCKWAVE, { x: 100 + i });
    for (let i = 0; i < 5; i++) h.push(BOIL, { x: 200 + i });
    h.push(SPILL, { x: 1 }); // after 11
    h.push(SPILL, { x: 2 }); // after 12
    expect(at(h, 1)[0].plain).toBe(0);
    expect(at(h, 2)[0].plain).toBe(1);
  });

  it("doesn't count those that are over, even between frames", () => {
    const h = makePass();
    for (let i = 0; i < 12; i++) h.push(BOIL, { x: 500 + i, startMs: -500 });
    h.push(SPILL, { x: 1 });
    expect(at(h, 1)[0].plain).toBe(0);
  });

  it.each([
    ["atom", 30],
    ["hydro", 100],
    ["atom", 16], // the tutorial's
  ] as const)(
    "gives a blast under 24 pixels less detail: %s, %i tiles",
    (bomb, damageRadius) => {
      const landAt = (pixels: number) => {
        const h = makePass();
        h.zoomTo(pixels / damageRadius);
        h.push(SPILL, { x: 1, bomb, damageRadius });
        return at(h, 1)[0].plain;
      };
      expect(landAt(23.9)).toBe(1);
      expect(landAt(24)).toBe(0);
      expect(landAt(400)).toBe(0);
    },
  );

  it("goes by the bomb's own radius, not the item's size", () => {
    const h = makePass();
    h.zoomTo(1);
    h.push({ ...SPILL, maxRadius: 12 }, { x: 1 });
    expect(at(h, 1)[0]).toMatchObject({ radius: 12, plain: 0 });
  });

  it("only goes by the crowd where being far out doesn't count", () => {
    const h = makePass(true, undefined, false);
    h.zoomTo(0.1);
    h.push(SPILL, { x: 1 });
    crowd(h, 11);
    h.push(SPILL, { x: 2 });
    expect(at(h, 1)[0].plain).toBe(0);
    expect(at(h, 2)[0].plain).toBe(1);
  });

  it("draws in full before it has seen a zoom", () => {
    const h = makePass();
    h.push(SPILL, { x: 1 });
    expect(at(h, 1)[0].plain).toBe(0);
  });

  it("never changes a blast that is under way", () => {
    const h = makePass();
    h.zoomTo(4);
    h.push(SPILL, { x: 1 });
    h.zoomTo(0.1); // far out
    h.push(SPILL, { x: 2 });
    crowd(h, 12);
    h.push(SPILL, { x: 3 });
    h.zoomTo(4); // and back in
    const plain = (ms: number) => [1, 2, 3].map((x) => at(h, x, ms)[0].plain);
    expect(plain(1030)).toEqual([0, 1, 1]);
    h.push(SPILL, { x: 4, startMs: 1900 });
    expect(plain(1990)).toEqual([0, 1, 1]);
  });

  it("uses the small drawing at full size only where it still fits the style", () => {
    const drawnWith = (type: typeof BOIL.type, bomb: NukeExplosionType) => {
      const h = makePass();
      crowd(h, 12);
      h.push({ ...BOIL, type }, { x: 1, bomb, damageRadius: 30 });
      const { lite, plain, big, pixelSize } = at(h, 1)[0];
      expect(big).toBe(bomb === "hydro" ? 1 : 0);
      // Nor does a Skull or firework get a warhead's 36 blocks.
      if (perBomb(BLAST_STYLES[type].minArtPixels, bomb) !== 18)
        expect(pixelSize).not.toBeCloseTo(30 / 18);
      return [lite, plain];
    };
    for (const [name, { usesSmall, group }] of Object.entries(BLAST_STYLES)) {
      if (group === "base") continue;
      const type = name as typeof BOIL.type;
      for (const bomb of ["atom", "hydro"] as const)
        expect(drawnWith(type, bomb), `${type} ${bomb}`).toEqual([
          usesSmall ? 1 : 0,
          STAYS_FULL[type]?.includes(bomb) ? 0 : 1,
        ]);
    }
  });

  it("draws a warhead the same alone, zoomed out and in a crowd", async () => {
    for (const item of [BOIL, SHOCKWAVE, { ...BOIL, type: "skull" } as const]) {
      const land = async (count: number, zoom: number) => {
        const h = await makeLoadedPass();
        h.zoomTo(zoom);
        crowd(h, count);
        h.push(item, { ...WARHEAD, x: 1 });
        return at(h, 1);
      };
      const alone = await land(0, 4);
      expect(alone[alone.length - 1]).toMatchObject({ lite: 1, plain: 0 });
      expect(await land(12, 4)).toEqual(alone);
      expect(await land(0, 0.2)).toEqual(alone);
    }
  });

  it("sends fewer loose blocks out of Pixels", () => {
    const directions = (
      item: typeof PIXELS | typeof PIXELS_SURGE,
      land: { bomb?: NukeExplosionType; damageRadius?: number },
      count: number,
    ) => {
      const h = makePass();
      crowd(h, count);
      h.push(item, { ...land, x: 1 });
      return at(h, 1)[0].knobs[2];
    };
    const FEW = { ...PIXELS_SURGE, density: 80 };
    expect(directions(PIXELS, {}, 11)).toBe(30);
    expect(directions(PIXELS, {}, 12)).toBe(10);
    expect(directions(FEW, {}, 12)).toBe(8);
    // Where warheads overlap, the blocks are what flickers.
    expect(directions(FEW, WARHEAD, 11)).toBe(8);
    expect(directions(FEW, WARHEAD, 12)).toBe(5);
    // Zoomed out alone, one doesn't.
    const h = makePass();
    h.zoomTo(0.2);
    h.push(FEW, { ...WARHEAD, x: 1 });
    expect(at(h, 1)[0].knobs[2]).toBe(8);
  });

  // Twelve rays around a disc look like a black sun.
  describe("never twelve rays, in full or simpler", () => {
    const knobs = (
      item: NukeExplosionRenderParams,
      bomb: NukeExplosionType,
      count: number,
    ) => {
      const h = makePass();
      crowd(h, count);
      h.push(item, { bomb, x: 1 });
      return at(h, 1)[0].knobs;
    };

    it("Implode has eleven streaks instead", () => {
      const streaks = (count: number, a: number, bomb: NukeExplosionType) => {
        const item = { ...BOIL, type: "implode", knobs: [a, 0.34, 1] } as const;
        return knobs(item, bomb, count)[0];
      };
      for (const count of [0, 12]) {
        expect(streaks(count, 12, "atom")).toBe(11);
        expect(streaks(count, 11, "atom")).toBe(11);
        expect(streaks(count, 13, "atom")).toBe(13);
      }
      // The shader doubles a hydrogen bomb's, unless it is simpler.
      expect(streaks(0, 12, "hydro")).toBe(12);
      expect(streaks(0, 6, "hydro")).toBe(5.5);
      expect(streaks(12, 12, "hydro")).toBe(11);
      expect(streaks(12, 6, "hydro")).toBe(6);
      expect(BLAST_SOURCES.pictures).toContain(
        "MORE ? knobs.x * 2.0 : knobs.x",
      );
    });

    it("Pixels sends its blocks out in eleven directions instead", () => {
      const [, rule] = BLAST_SOURCES.base.match(/kind == 34 \? (.+?) : knobs/)!;
      // oxlint-disable-next-line typescript/no-implied-eval
      const split = new Function("knobs", "ceil", `return ${rule};`);
      const directions = (item: typeof PIXELS, density: number) => {
        const [, , z] = knobs({ ...item, density }, "atom", 0);
        return item.type === ("pixelsSplit" as string)
          ? (split({ z }, Math.ceil) as number)
          : z;
      };
      const SURGE = PIXELS_SURGE as unknown as typeof PIXELS;
      const SPLIT = PIXELS_SPLIT as unknown as typeof PIXELS;
      const near = (item: typeof PIXELS, densities: number[]) =>
        densities.map((density) => directions(item, density));
      for (const item of [PIXELS, SURGE])
        expect(near(item, [110, 116, 120, 124, 130])).toEqual([
          11, 11, 11, 11, 13,
        ]);
      // It has about half as many clusters.
      expect(near(SPLIT, [180, 190, 200, 210, 220])).toEqual([
        10, 11, 11, 11, 13,
      ]);
      for (const item of [PIXELS, SPLIT, SURGE])
        for (let density = 50; density <= 400; density++)
          expect(directions(item, density), `${density}`).not.toBe(12);
    });
  });

  it("leaves the sparks out of Sparkles, and keeps its stars", async () => {
    const lit = async (count: number) => {
      const h = await makeLoadedPass();
      crowd(h, count);
      h.push(SPARKLES, { x: 1 });
      const { stamps } = h.offscreen(1500, 4, 1);
      return stamps[0].data;
    };
    const [all, fewer] = [await lit(11), await lit(12)];
    const blocks = (data: Uint8Array) => data.filter((v) => v > 0).length;
    expect(blocks(fewer)).toBeLessThan(blocks(all));
    expect(blocks(fewer)).toBeGreaterThan(blocks(all) / 2);
    fewer.forEach((v, i) => v > 0 && expect(all[i]).toBeGreaterThan(0));
  });

  it.each([
    ["Shockwave", SHOCKWAVE, 30],
    ["Sparkles", SPARKLES, 31],
  ] as const)("skips %s's burst with 60 at once", async (_, item, kind) => {
    const land = async (count: number) => {
      const h = await makeLoadedPass();
      crowd(h, count);
      expect(h.push(item, { x: 1 })).toBe(true);
      return at(h, 1).map((b) => b.kind);
    };
    expect((await land(59)).sort()).toEqual([BURST_KIND, kind]);
    expect(await land(60)).toEqual([kind]);
  });

  it("draws Sparkles' first streaks under its burst here too", async () => {
    const land = async (count: number, isStill = false) => {
      const h = await makeLoadedPass(() => isStill);
      crowd(h, count);
      h.push(SPARKLES, { x: 1 });
      return at(h, 1).map((b) => b.kind);
    };
    expect(await land(12)).toEqual([31, BURST_KIND]);
    expect(await land(0, true)).toEqual([31, BURST_KIND]);
  });

  // It leaves the first moments to its burst, which would leave them empty.
  it("starts a Shockwave without a burst at once", async () => {
    const land = async (count: number) => {
      const h = await makeLoadedPass();
      crowd(h, count);
      h.push(SHOCKWAVE, { ...WARHEAD, x: 1 });
      return at(h, 1).pop()!.knobs;
    };
    expect(await land(59)).toEqual([4, 0, 0]);
    expect(await land(60)).toEqual([4, 1, 0]);
    expect(BLAST_SOURCES.base).toMatch(
      /return knobs\.y > 0\.5 \|\| isShown \? col : -1;/,
    );
  });

  it("starts again from nothing after clear", () => {
    const h = makePass();
    crowd(h, 60);
    h.pass.clear();
    h.push(SPILL, { x: 1 });
    expect(at(h, 1)[0].plain).toBe(0);
  });
});

describe("Reduce motion", () => {
  const STILL = { reduce: true };
  const pass = () => makeLoadedPass(() => STILL.reduce);
  beforeEach(() => {
    STILL.reduce = true;
  });
  const ITEMS = [
    BOIL,
    { ...BOIL, type: "crystal" },
    { ...BOIL, type: "skull" },
    SHOCKWAVE,
    SPARKLES,
    PIXELS,
  ] satisfies NukeExplosionRenderParams[];

  it("shows one picture, which fades out over the usual time", async () => {
    for (const item of ITEMS) {
      const h = await pass();
      h.push({ ...item, transitionSpeed: 3 });
      const life = (2000 * item.maxRadius) / item.speed;
      const seen = [0, 0.1, 0.25, 0.5, 0.75, 0.999].map((part) =>
        readAll(h.frame(1000 + part * life)[0]),
      );
      const { stillAge } = BLAST_STYLES[item.type];
      const own = seen.map((blasts) =>
        blasts.find((b) => b.kind !== BURST_KIND)!,
      );
      if (item !== PIXELS)
        for (const b of own) expect(b.age).toBeCloseTo(stillAge, 6);
      for (const blasts of seen) {
        // Nothing but the fade changes, on every part of it.
        const first = seen[0].map((b) => ({ ...b, fade: 0 }));
        expect(blasts.map((b) => ({ ...b, fade: 0 }))).toEqual(first);
        expect(new Set(blasts.map((b) => b.fade)).size).toBe(1);
        for (const b of blasts) expect(b.inks).toEqual(item.colors);
      }
      const fades = own.map((b) => b.fade);
      expect(fades[0]).toBe(1);
      for (let i = 1; i < fades.length; i++)
        expect(fades[i]).toBeLessThan(fades[i - 1]);
      expect(fades[fades.length - 1]).toBeLessThan(0.01);
      expect(h.frame(1000 + life)).toEqual([]);
    }
  });

  it("ignores Impact", async () => {
    for (const item of [BOIL, PIXELS]) {
      const land = async (hold: number) => {
        const h = await pass();
        h.push({ ...item, hold });
        return [1000, 1050, 1150, 1600].map((ms) => readBlast(h.frame(ms)[0]));
      };
      expect(await land(200)).toEqual(await land(0));
    }
  });

  // A long one has burnt out by the usual moment.
  it("shows Pixels before its solid part burns away", async () => {
    for (const speed of [40, 140, 400]) {
      const h = await pass();
      h.push({ ...PIXELS, speed });
      const { age, solidPace } = readBlast(h.frame(1100)[0]);
      expect(age * solidPace).toBeLessThanOrEqual(0.4 + 1e-6);
      expect(age).toBeLessThanOrEqual(BLAST_STYLES.pixelsSlam.stillAge + 1e-6);
      expect(age).toBeGreaterThan(0);
    }
  });

  // As above. Here it would stay for the whole blast.
  it("never shows a ring of twelve", async () => {
    const IMPLODE = { ...BOIL, type: "implode" } as const;
    const seen = async (item: NukeExplosionRenderParams, knob: number) => {
      const h = await pass();
      h.push(item);
      return readBlast(h.frame(1100)[0]).knobs[knob];
    };
    expect(await seen({ ...PIXELS, density: 120 }, 2)).toBe(11);
    expect(await seen({ ...PIXELS, density: 130 }, 2)).toBe(13);
    expect(await seen({ ...IMPLODE, knobs: [12, 0.34, 1] }, 0)).toBe(11);
  });

  it("shows the burst as a round ball", async () => {
    const h = await pass();
    h.push(SHOCKWAVE);
    const [burst] = readAll(h.frame(1100)[0]);
    expect(burst.kind).toBe(BURST_KIND);
    expect(Math.floor(burst.age * 9)).toBe(2); // its third frame of nine
  });

  it("uploads a still Sparkles once", async () => {
    const h = await pass();
    h.push(SPARKLES);
    expect(h.offscreen(1100).stamps).toHaveLength(1);
    expect(h.offscreen(1700).stamps).toHaveLength(0);
  });

  it("leaves a blast that is under way as it started", async () => {
    const h = await pass();
    h.push(BOIL, { x: 1 });
    STILL.reduce = false;
    h.push(BOIL, { x: 2 });
    STILL.reduce = true;
    const ages = readAll(h.frame(1700)[0]).map((b) => b.age);
    expect(ages[0]).toBeCloseTo(BLAST_STYLES.boil.stillAge, 6);
    expect(ages[1]).toBeCloseTo(0.7);
  });

  it("doesn't take the styles that were on sale before", async () => {
    const h = await pass();
    for (const params of OLD_STYLES) expect(h.push(params)).toBe(false);
  });
});

describe("explosions it leaves to the normal ones", () => {
  it("does not take the styles that were on sale before", () => {
    const h = makePass();
    for (const item of OLD_STYLES) expect(h.push(item)).toBe(false);
    expect(h.state.calls).toEqual([]);
    expect(PendingImage.waiting).toEqual([]);
  });

  it("does not take Sparkles on a warhead, which it isn't for", async () => {
    const h = await makeLoadedPass();
    expect(h.push(SPARKLES, { bomb: "mirvWarhead" })).toBe(false);
    expect(h.frame(1100)).toEqual([]);
    expect(h.push(SPARKLES, { bomb: "atom" })).toBe(true);
    expect(h.push(SPARKLES, { bomb: "hydro" })).toBe(true);
  });

  it("does not take Fireworks willow on a warhead either", () => {
    const h = makePass();
    const willow = { ...BOIL, type: "fireworksWillow" } as const;
    expect(h.push(willow, { bomb: "mirvWarhead" })).toBe(false);
    expect(h.push(willow, { bomb: "hydro" })).toBe(true);
  });

  it("waits for the burst picture, and does without it if it fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = makePass();
    expect(h.push(SHOCKWAVE)).toBe(false);
    expect(h.push(SPARKLES)).toBe(false);
    expect(h.frame(1100)).toEqual([]); // not their own effect alone, either
    // The normal atlas, asked for once.
    expect(PendingImage.waiting.map((w) => w.src)).toEqual([
      expect.stringMatching(/atlases\/fx-atlas\.png/),
    ]);
    await PendingImage.finish(false);
    expect(h.push(SHOCKWAVE)).toBe(false);
    expect(h.push(BOIL)).toBe(true);
  });

  it("remembers a shader that won't build, and draws the other groups", async () => {
    const h = makePass();
    h.state.broken = "// shapes";
    getReady(h.pass, "boil", "atom");
    expect(h.push(BOIL)).toBe(false);
    h.state.broken = undefined;
    expect(h.push(BOIL)).toBe(false);
    expect(consoleError).toHaveBeenCalledTimes(1);
    getReady(h.pass, "shockwaveRing", "atom");
    await PendingImage.finish();
    expect(h.push(SHOCKWAVE)).toBe(true);
    expect(h.frame(1100)).toHaveLength(1);
  });

  it("does without while the context is lost, and tries again after it", () => {
    const h = makePass();
    h.state.lost = true;
    expect(h.push(BOIL)).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
    h.state.lost = false;
    expect(h.push(BOIL)).toBe(true);
  });
});

describe("prepare", () => {
  it("builds a style's program and the sheet's once, before its first blast", () => {
    const h = makePass();
    const programs = () =>
      h.state.calls.filter((c) => c === "createProgram").length;
    expect(programs()).toBe(0);
    getReady(h.pass, "mushroom", "atom");
    getReady(h.pass, "implode", "atom"); // same group
    expect(programs()).toBe(2);
    h.push({ ...BOIL, type: "mushroom" });
    expect(programs()).toBe(2);
    getReady(h.pass, "boil", "atom");
    expect(programs()).toBe(3);
  });
});
