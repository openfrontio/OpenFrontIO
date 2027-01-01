/**
 * FxPass when a sub-pass's shader program fails to build.
 *
 * Some Adreno drivers fail to link FxSpritePass's program with no info log.
 * The sprite FX are cosmetic, so FxPass must still construct (renderer setup
 * goes on) and every call routed to the failed sub-pass must be a no-op,
 * while the sub-passes that did build keep working. A lost context is not a
 * shader problem and still propagates.
 *
 * Those sub-pass classes are replaced: only their constructors' outcome matters
 * here, and the real ones need a full WebGL2 context.
 *
 * The second half is about FxBlastPass, which draws the new explosion styles:
 * it is the real one on a recording context, and whenever it doesn't take a
 * blast the normal explosion must play exactly as before.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import {
  isNewExplosionStyle,
  NEW_EXPLOSION_STYLES,
} from "@openfront/shared/EffectSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLAST_STYLES } from "../../../../src/client/render/gl/passes/fx-pass/BlastStyles";
import { MAX_STAMPS } from "../../../../src/client/render/gl/passes/fx-pass/SparklesStamp";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import { GLContextLostError } from "../../../../src/client/render/gl/utils/GlUtils";
import {
  type DeadUnitFx,
  type NukeExplosionRenderParams,
  type RendererConfig,
  UNIT_TYPE_TO_NUKE_TYPE,
} from "../../../../src/client/render/types";
import {
  BLAST_FLOATS,
  BOIL,
  fakeBlastGl,
  FRAMES_TO_PREPARE,
  OLD_STYLES,
  PendingImage,
  PIXELS,
  PIXELS_SPLIT,
  PIXELS_SURGE,
  readBlast,
  SHOCKWAVE,
  SPARKLES,
  STAND_IN_SHAPES,
} from "./BlastFixtures";

const failures = vi.hoisted(() => ({
  sprite: null as Error | null,
  shockwave: null as Error | null,
  attackRing: null as Error | null,
  blast: null as Error | null,
}));
const calls = vi.hoisted(() => [] as string[]);
/** The arguments of each call in `calls`. */
const args = vi.hoisted(() => [] as unknown[][]);

function recorder(name: string, failure: () => Error | null) {
  return class {
    constructor() {
      const err = failure();
      if (err) throw err;
      return new Proxy(this, {
        get:
          (_t, method) =>
          (...given: unknown[]) => {
            calls.push(`${name}.${String(method)}`);
            args.push(given);
          },
      });
    }
  };
}

vi.mock("../../../../src/client/render/gl/passes/fx-pass/FxSpritePass", () => ({
  FxSpritePass: recorder("sprite", () => failures.sprite),
}));
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass/FxShockwavePass",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    FxShockwavePass: recorder("shockwave", () => failures.shockwave),
  }),
);
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass/FxAttackRingPass",
  () => ({
    FxAttackRingPass: recorder("attackRing", () => failures.attackRing),
  }),
);
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass",
  async (importOriginal) => {
    type Module =
      typeof import("../../../../src/client/render/gl/passes/fx-pass/FxBlastPass");
    const { BLAST_SOURCES, FxBlastPass } = await importOriginal<Module>();
    return {
      BLAST_SOURCES,
      FxBlastPass: class extends FxBlastPass {
        constructor(...given: ConstructorParameters<typeof FxBlastPass>) {
          if (failures.blast) throw failures.blast;
          const [gl, settings, reducedMotion, simplifiesFarOut] = given;
          super(gl, settings, reducedMotion, simplifiesFarOut, {
            ...BLAST_SOURCES,
            shapes: STAND_IN_SHAPES,
          });
        }
      },
    };
  },
);

const { FxPass } =
  await import("../../../../src/client/render/gl/passes/fx-pass");

const linkError = (name: string) =>
  new Error(
    `Program link error [${name}, GPU: ANGLE (Qualcomm, Adreno (TM) 642, OpenGL ES 3.2)]: (no info log, glGetError=0)`,
  );

function makeFxPass() {
  const settings = {
    fx: { nukeRadiusAtom: 10, nukeRadiusHydro: 20, nukeRadiusMirv: 5 },
  } as unknown as RenderSettings;
  const config = { msPerTick: () => 100 } as unknown as Config;
  const header = { mapWidth: 100 } as unknown as RendererConfig;
  return new FxPass({} as WebGL2RenderingContext, header, settings, config);
}

function exercise(fx: InstanceType<typeof FxPass>) {
  fx.setTimeFn(() => 0);
  fx.applyDeadUnits([
    { unitType: "Atom Bomb", pos: 205, reachedTarget: true, ownerSmallID: 1 },
    { unitType: "Warship", pos: 5, reachedTarget: false, ownerSmallID: 1 },
  ]);
  fx.applyRailroadDust([1, 2]);
  fx.applyConquestEvents([]);
  fx.updateAttackRings([]);
  fx.tick();
  fx.draw(new Float32Array(16), 1);
  fx.clear();
  fx.dispose();
}

describe("FxPass sub-pass fallback", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    failures.sprite = failures.shockwave = failures.attackRing = null;
    failures.blast = null;
    calls.length = args.length = 0;
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it("constructs and keeps the other sub-passes when FxSpritePass fails to link", () => {
    const err = linkError("FxSpritePass");
    failures.sprite = err;

    const fx = makeFxPass();
    expect(() => exercise(fx)).not.toThrow();

    expect(calls.some((c) => c.startsWith("sprite."))).toBe(false);
    expect(calls).toContain("shockwave.pushNukeShockwave");
    expect(calls).toContain("shockwave.draw");
    expect(calls).toContain("attackRing.update");
    expect(calls).toContain("attackRing.draw");
    // Still reported, so telemetry keeps naming the program.
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(err);
  });

  it("falls back for the shockwave and attack-ring passes too", () => {
    failures.shockwave = linkError("FxShockwavePass");
    failures.attackRing = linkError("FxAttackRingPass");

    const fx = makeFxPass();
    expect(() => exercise(fx)).not.toThrow();

    expect(calls).toContain("sprite.spawnFxForUnit");
    expect(calls).toContain("sprite.draw");
    expect(calls.some((c) => c.startsWith("shockwave."))).toBe(false);
    expect(calls.some((c) => c.startsWith("attackRing."))).toBe(false);
    expect(consoleError).toHaveBeenCalledTimes(2);
  });

  it("still throws on a lost context", () => {
    failures.sprite = new GLContextLostError("link");

    expect(() => makeFxPass()).toThrow(GLContextLostError);
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe("FxPass redrawn explosions", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    failures.sprite = failures.shockwave = failures.attackRing = null;
    failures.blast = null;
    calls.length = args.length = 0;
    PendingImage.waiting.length = 0;
    vi.stubGlobal("Image", PendingImage);
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** What performance.now() says. */
  let clock = 0;

  function make({
    on = true,
    atomRadius = 30,
    reducedMotion = undefined as (() => boolean) | undefined,
    simplifiesFarOut = undefined as boolean | undefined,
  } = {}) {
    const { gl, state } = fakeBlastGl();
    const settings = {
      fx: {
        nukeRadiusAtom: 10,
        nukeRadiusHydro: 20,
        nukeRadiusMirv: 5,
        redrawnExplosions: on,
      },
    } as unknown as RenderSettings;
    const config = {
      msPerTick: () => 100,
      nukeMagnitudes: () => ({ inner: 1, outer: atomRadius }),
    } as unknown as Config;
    const header = { mapWidth: 100 } as unknown as RendererConfig;
    const fx = new FxPass(
      gl,
      header,
      settings,
      config,
      undefined,
      reducedMotion,
      simplifiesFarOut,
    );
    let now = 5000;
    fx.setTimeFn(() => now);
    calls.length = args.length = 0;
    return {
      fx,
      state,
      /**
       * Lands an atom bomb, and returns what the old passes were asked for. Its
       * explosion gets ready first, unless isEarly.
       */
      land(
        explosion?: NukeExplosionRenderParams,
        more?: Partial<DeadUnitFx>,
        isEarly = false,
      ) {
        const unit: DeadUnitFx = {
          unitType: "Atom Bomb",
          pos: 205,
          reachedTarget: true,
          ownerSmallID: 1,
          explosion,
          ...more,
        };
        if (!isEarly && explosion && isNewExplosionStyle(explosion)) {
          const bomb = UNIT_TYPE_TO_NUKE_TYPE[unit.unitType];
          fx.prepareExplosion(explosion.type, bomb);
          for (let i = 0; i < FRAMES_TO_PREPARE; i++) {
            clock += 17;
            fx.tick();
          }
        }
        calls.length = args.length = 0;
        fx.applyDeadUnits([unit]);
        return [...calls];
      },
      frame(ms = now, zoom = 1) {
        now = ms;
        clock += 17;
        state.uploads.length = 0;
        fx.tick();
        fx.drawOffscreen(new Float32Array(9), zoom);
        fx.draw(new Float32Array(9), zoom);
        return state.uploads;
      },
    };
  }

  const NORMAL = ["sprite.spawnFxForUnit", "shockwave.pushNukeShockwave"];
  /** The ring the normal explosion plays: x, y, its radius, the item's look. */
  const ring = () => args[calls.indexOf("shockwave.pushNukeShockwave")];

  it("leaves today's explosion alone while the switch is off", () => {
    const h = make({ on: false });
    for (const type of NEW_EXPLOSION_STYLES) {
      const item = { ...BOIL, type } as NukeExplosionRenderParams;
      expect(h.land(item)).toEqual(NORMAL);
      expect(ring()).toEqual([5, 2, 10, undefined]);
    }
    expect(h.land(undefined)).toEqual(NORMAL);
    expect(ring()).toEqual([5, 2, 10, undefined]);
    h.frame();
    expect(h.state.calls).toEqual([]);
  });

  it("replaces the burst and ring when it takes a blast", () => {
    const h = make();
    expect(h.land(BOIL)).toEqual([]);
    expect(readBlast(h.frame()[0])).toMatchObject({ x: 5, y: 2, kind: 0 });
  });

  it("draws a blast off screen first, then on the screen", () => {
    const h = make();
    h.land(BOIL);
    h.state.details.length = 0;
    h.frame(undefined, 20); // close enough to be worth it
    const isOnScreen = h.state.details.map((d) => d.target === null);
    expect(isOnScreen).toEqual([false, true]);
  });

  it("plays the normal explosion without a cosmetic", () => {
    const h = make();
    expect(h.land(undefined)).toEqual(NORMAL);
    expect(h.state.calls).toEqual([]);
  });

  it("plays the normal explosion when a style's shader fails", () => {
    const h = make();
    h.state.broken = "// shapes";
    for (let i = 0; i < 2; i++) {
      expect(h.land(BOIL)).toEqual(NORMAL);
      expect(ring()).toEqual([5, 2, 10, undefined]);
    }
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("plays the normal explosion for Pixels when their shader fails", () => {
    const h = make();
    h.state.broken = "int pixels(";
    for (const item of [PIXELS, PIXELS_SPLIT, PIXELS_SURGE]) {
      expect(h.land(item)).toEqual(NORMAL);
      expect(ring()).toEqual([5, 2, 10, undefined]);
    }
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("plays the normal explosion when the whole pass fails", () => {
    failures.blast = new Error("no blast pass");
    const h = make();
    expect(h.land(BOIL)).toEqual(NORMAL);
    expect(() => {
      h.frame();
      h.fx.clear();
      h.fx.dispose();
    }).not.toThrow();
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("still draws other styles when one group's shader fails", async () => {
    const h = make();
    h.state.broken = "// shapes";
    h.land(BOIL);
    h.land(SHOCKWAVE);
    await PendingImage.finish();
    expect(h.land(SHOCKWAVE)).toEqual([]);
    expect(h.frame()).toHaveLength(1);
  });

  it("plays the normal burst until the burst picture has loaded", async () => {
    const h = make();
    expect(h.land(SHOCKWAVE)).toEqual(NORMAL);
    expect(ring()).toEqual([5, 2, 10, undefined]);
    await PendingImage.finish();
    expect(h.land(SHOCKWAVE)).toEqual([]);
  });

  it.each([true, false])(
    "keeps the old look for the old styles, with the switch on: %s",
    async (on) => {
      const h = make({ on });
      h.land(SHOCKWAVE);
      await PendingImage.finish();
      for (const item of OLD_STYLES) {
        expect(h.land(item)).toEqual(NORMAL);
        expect(ring()).toEqual([5, 2, 10, item]);
      }
    },
  );

  it("plays the normal explosion for Sparkles on a warhead", async () => {
    const h = make();
    h.fx.prepareExplosion("sparklesStars", "atom");
    await PendingImage.finish();
    expect(h.land(SPARKLES)).toEqual([]);
    expect(h.land(SPARKLES, { unitType: "MIRV Warhead" })).toEqual(NORMAL);
    expect(ring()).toEqual([5, 2, 5, undefined]);
  });

  it("plays the normal explosion for Sparkles when there is no stamp left", async () => {
    const h = make();
    h.fx.prepareExplosion("sparklesStars", "atom");
    await PendingImage.finish();
    for (let i = 0; i < MAX_STAMPS; i++) expect(h.land(SPARKLES)).toEqual([]);
    expect(h.land(SPARKLES)).toEqual(NORMAL);
    expect(ring()).toEqual([5, 2, 10, undefined]);
  });

  it("shrinks to the tutorial's 16-tile bomb", () => {
    const h = make({ atomRadius: 16 });
    h.land(BOIL);
    expect(readBlast(h.frame()[0]).radius).toBe(16);
  });

  it("passes prepare on, so the first blast is drawn", async () => {
    const h = make();
    h.fx.prepareExplosion("shockwaveRing", "atom");
    for (let i = 0; i < FRAMES_TO_PREPARE; i++) h.frame();
    await PendingImage.finish();
    expect(h.land(SHOCKWAVE, {}, true)).toEqual([]);
  });

  it("prepares nothing while the switch is off or the pass failed", () => {
    const off = make({ on: false });
    off.fx.prepareExplosion("shockwaveRing", "atom");
    expect(off.state.calls).toEqual([]);
    failures.blast = new Error("no blast pass");
    const failed = make();
    expect(() =>
      failed.fx.prepareExplosion("shockwaveRing", "atom"),
    ).not.toThrow();
    expect(PendingImage.waiting).toEqual([]);
  });

  it("tells it about Reduce motion, and nobody else", () => {
    const h = make({ reducedMotion: () => true });
    h.land(BOIL, { tickAge: 4 });
    const { stillAge } = BLAST_STYLES.boil;
    expect(readBlast(h.frame()[0]).age).toBeCloseTo(stillAge, 6);
    for (const item of [undefined, ...OLD_STYLES]) {
      expect(h.land(item)).toEqual(NORMAL);
      expect(ring()).toEqual([5, 2, 10, item]);
    }
  });

  // The new explosions' crowds are no reason to change the old ones.
  it("keeps the old styles' look in a crowd and zoomed out", () => {
    const h = make();
    for (let i = 0; i < 60; i++) h.land(BOIL);
    h.fx.drawOffscreen(new Float32Array(9), 0.1);
    for (const item of OLD_STYLES) {
      expect(h.land(item)).toEqual(NORMAL);
      expect(ring()).toEqual([5, 2, 10, item]);
    }
  });

  it("passes the zoom on, so a blast far out gets less detail", () => {
    const landFarOut = (simplifiesFarOut?: boolean) => {
      const h = make({ simplifiesFarOut });
      h.fx.drawOffscreen(new Float32Array(9), 0.5);
      h.land(BOIL);
      return readBlast(h.frame()[0]).plain;
    };
    expect(landFarOut()).toBe(1);
    expect(landFarOut(true)).toBe(1);
    // A preview shows a player their own item, however small.
    expect(landFarOut(false)).toBe(0);
  });

  it("starts late blasts part-way through", () => {
    const h = make();
    h.land(BOIL, { tickAge: 4 });
    expect(readBlast(h.frame()[0]).age).toBeCloseTo(0.4);
  });

  // An error in a frame would be the last frame, also once the context is back.
  it("carries on drawing frames while the context is lost", () => {
    const h = make();
    h.state.lost = true;
    expect(h.land(BOIL)).toEqual(NORMAL);
    expect(() => h.frame()).not.toThrow();
    expect(consoleError).not.toHaveBeenCalled();
  });

  describe("while a style is getting ready", () => {
    const WAITS = { waitsForExplosion: true };

    it("plays the normal explosion, and doesn't change it part way", () => {
      const h = make();
      h.state.isSlow = true;
      expect(h.land(BOIL, {}, true)).toEqual(NORMAL);
      h.frame();
      h.state.finish();
      h.state.isSlow = false;
      for (let ms = 5000; ms < 5900; ms += 17) expect(h.frame(ms)).toEqual([]);
      expect(h.land(BOIL, {}, true)).toEqual([]);
    });

    it("holds the blasts of the effect editor, which then start from 0", () => {
      const h = make();
      h.state.isSlow = true;
      expect(h.land(BOIL, { ...WAITS, tickAge: 2 }, true)).toEqual([]);
      for (let ms = 5000; ms < 9000; ms += 17) expect(h.frame(ms)).toEqual([]);
      expect(calls).not.toContain("sprite.spawnFxForUnit");
      h.state.finish();
      h.state.isSlow = false;
      let ms = 9000;
      while (h.frame(ms).length === 0 && ms < 10_500) ms += 17;
      expect(readBlast(h.state.uploads[0])).toMatchObject({
        x: 5,
        y: 2,
        age: 0,
      });
      // Once only.
      expect(h.frame(ms + 17)[0]).toHaveLength(BLAST_FLOATS);
      expect(calls).not.toContain("sprite.spawnFxForUnit");
    });

    it("lets them go to the normal explosion if it can't be drawn", () => {
      const h = make();
      h.state.broken = "// shapes";
      expect(h.land(BOIL, WAITS, true)).toEqual([]);
      for (let i = 0; i < FRAMES_TO_PREPARE; i++) h.frame();
      expect(calls.filter((call) => NORMAL.includes(call))).toEqual(NORMAL);
    });

    it("doesn't hold what it needn't: other units, styles and bombs", () => {
      const h = make();
      const warhead = { ...WAITS, unitType: "MIRV Warhead" };
      expect(h.land(undefined, WAITS)).toEqual(NORMAL);
      expect(h.land(OLD_STYLES[0], WAITS)).toEqual(NORMAL);
      expect(h.land(SPARKLES, warhead, true)).toEqual(NORMAL);
      expect(h.land(BOIL, { ...WAITS, reachedTarget: false }, true)).toEqual([
        "sprite.spawnFxForUnit",
        "shockwave.pushSAMShockwave",
      ]);
      expect(make({ on: false }).land(BOIL, WAITS, true)).toEqual(NORMAL);
    });

    it("forgets them on clear", () => {
      const h = make();
      h.land(BOIL, WAITS, true);
      h.fx.clear();
      for (let i = 0; i < FRAMES_TO_PREPARE; i++) expect(h.frame()).toEqual([]);
    });
  });

  it("leaves shot-down nukes and other units unchanged", () => {
    const h = make();
    expect(h.land(BOIL, { reachedTarget: false }, true)).toEqual([
      "sprite.spawnFxForUnit",
      "shockwave.pushSAMShockwave",
    ]);
    expect(h.land(undefined, { unitType: "Warship" })).toEqual([
      "sprite.spawnFxForUnit",
    ]);
    expect(h.state.calls).toEqual([]);
  });

  it("clears and disposes the blasts with everything else", () => {
    const h = make();
    h.land(BOIL);
    h.frame();
    h.fx.clear();
    expect(h.frame()).toEqual([]);
    expect(h.state.live.size).toBeGreaterThan(0);
    h.fx.dispose();
    expect(h.state.live.size).toBe(0);
  });
});
