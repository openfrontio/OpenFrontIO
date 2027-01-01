/**
 * UnitPass with seasonal art: which atlas it loads, and when it tells the
 * shader that bombs are painted (keep their own colors) rather than grey
 * (filled in by the shader), and which way rockets point. The real pass runs on a stub WebGL context.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newYearArt } from "../../../../src/client/render/gl/NewYearArt";
import { UnitPass } from "../../../../src/client/render/gl/passes/UnitPass";
import { createRenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { SeasonalArt } from "../../../../src/client/render/gl/SeasonalArt";
import {
  type RendererConfig,
  type UnitState,
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
} from "../../../../src/client/render/types";

const requested: string[] = [];
/** Atlas images uploaded since the pass was built. */
let uploads = 0;
let failing: (src: string) => boolean = () => false;

class StubImage {
  crossOrigin = "";
  private url = "";
  get src() {
    return this.url;
  }
  set src(url: string) {
    this.url = url;
    requested.push(url);
  }
  decode(): Promise<void> {
    return failing(this.url)
      ? Promise.reject(new Error("image failed"))
      : Promise.resolve();
  }
}

/** Build a pass with one bomb in flight; returns what uPaintedArt is drawn as. */
function makePass(seasonal?: SeasonalArt): (() => number | undefined) & {
  dispose(): void;
} {
  const uniforms = new Map<string, number>();
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, name) {
      if (name === "getUniformLocation") return (_p: unknown, n: string) => n;
      if (name === "uniform1i") {
        return (location: string, value: number) =>
          uniforms.set(location, value);
      }
      if (name === "texImage2D") uploads++;
      if (name === "isContextLost") return () => false;
      return /^[A-Z0-9_]+$/.test(String(name)) ? 1 : () => ({});
    },
  }) as unknown as WebGL2RenderingContext;
  const pass = new UnitPass(
    gl,
    { mapWidth: 100, unitTypes: [UT_ATOM_BOMB] } as unknown as RendererConfig,
    {} as WebGLTexture,
    {} as WebGLTexture,
    createRenderSettings(),
    { msPerTick: () => 100 } as unknown as Config,
    seasonal,
  );
  const bomb = {
    id: 1,
    unitType: UT_ATOM_BOMB,
    ownerID: 1,
    pos: 5050,
    lastPos: 5049,
    isActive: true,
    targetable: true,
  } as unknown as UnitState;
  pass.updateUnits(new Map([[1, bomb]]), 1);
  uploads = 0; // the placeholder
  const painted = () => {
    pass.drawMissiles(new Float32Array(9));
    return uniforms.get("uPaintedArt");
  };
  return Object.assign(painted, { dispose: () => pass.dispose() });
}

/** Which way a bomb is drawn, in degrees clockwise from straight up. */
function makeFlight(unitType: string, seasonal?: SeasonalArt) {
  let bytes = new Uint8Array();
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, name) {
      if (name === "bufferSubData") {
        return (_target: number, _offset: number, data: Float32Array) =>
          (bytes = new Uint8Array(new Float32Array(data).buffer));
      }
      if (name === "isContextLost") return () => false;
      return /^[A-Z0-9_]+$/.test(String(name)) ? 1 : () => ({});
    },
  }) as unknown as WebGL2RenderingContext;
  const pass = new UnitPass(
    gl,
    { mapWidth: 100, unitTypes: [unitType] } as unknown as RendererConfig,
    {} as WebGLTexture,
    {} as WebGLTexture,
    createRenderSettings(),
    { msPerTick: () => 100 } as unknown as Config,
    seasonal,
  );
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let tick = 0;
  let at = 5050;
  return {
    /** One tick of movement; the clock then stands at the start of the tick. */
    move(dx: number, dy: number, id = 1) {
      now += 100;
      const lastPos = at;
      at += dx + dy * 100;
      const unit = {
        id,
        unitType,
        ownerID: 1,
        pos: at,
        lastPos,
        isActive: true,
        targetable: true,
      } as unknown as UnitState;
      pass.updateUnits(new Map([[id, unit]]), ++tick);
    },
    degrees(msIntoTick: number) {
      now += msIntoTick;
      pass.drawMissiles(new Float32Array(9));
      now -= msIntoTick;
      return (bytes[15] / 256) * 360;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  requested.length = 0;
  failing = () => false;
  vi.stubGlobal("Image", StubImage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("UnitPass seasonal art", () => {
  it("uses only the normal atlas without seasonal art", async () => {
    const painted = makePass();
    await settle();
    expect(requested).toEqual([expect.stringContaining("unit-atlas.png")]);
    expect(painted()).toBe(0);
  });

  it("switches to painted bombs once the New Year atlas has loaded", async () => {
    const painted = makePass(newYearArt());
    expect(painted()).toBe(0);
    await settle();
    expect(requested).toEqual([
      expect.stringContaining("unit-atlas-newyear.png"),
    ]);
    expect(painted()).toBe(1);
  });

  it("leaves the context alone if disposed while loading", async () => {
    makePass(newYearArt()).dispose();
    await settle();
    expect(uploads).toBe(0);
  });

  it("doesn't start the fallback load once disposed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = () => true;
    makePass(newYearArt()).dispose();
    await settle();
    expect(requested).toHaveLength(1);
  });

  it("falls back to the normal atlas if the image fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = (src) => src.includes("newyear");
    const painted = makePass(newYearArt());
    await settle();
    expect(requested[requested.length - 1]).toContain("unit-atlas.png");
    expect(painted()).toBe(0);
  });
});

describe("rocket direction", () => {
  const art = newYearArt();

  it.each([
    ["up", 0, -4, 0],
    ["right", 4, 0, 90],
    ["down", 0, 4, 180],
    ["left", -4, 0, 270],
    ["down and right", 4, 4, 135],
  ])("points %s when flying that way", async (_name, dx, dy, degrees) => {
    for (const type of [UT_ATOM_BOMB, UT_HYDROGEN_BOMB]) {
      const flight = makeFlight(type, art);
      await settle();
      flight.move(dx, dy);
      expect(flight.degrees(0)).toBeCloseTo(degrees, 0);
    }
  });

  it("turns gradually, the short way round", async () => {
    const flight = makeFlight(UT_ATOM_BOMB, art);
    await settle();
    flight.move(-4, -4); // 315
    flight.move(4, -4); // 45, so the short way is through 0
    expect(flight.degrees(0)).toBeCloseTo(315, 0);
    const midway = flight.degrees(50);
    expect(midway).toBeGreaterThan(315);
    expect(midway).toBeLessThan(360);
    for (let i = 0; i < 10; i++) flight.move(4, -4);
    expect(Math.abs(flight.degrees(100) - 45)).toBeLessThan(2);
  });

  it("keeps pointing the same way while the bomb is still", async () => {
    const flight = makeFlight(UT_ATOM_BOMB, art);
    await settle();
    flight.move(4, 0);
    flight.move(0, 0);
    expect(flight.degrees(50)).toBeCloseTo(90, 0);
  });

  it("points a new rocket straight away from its own silo", async () => {
    const flight = makeFlight(UT_ATOM_BOMB, art);
    await settle();
    flight.move(4, 0, 1);
    flight.move(-4, 0, 2);
    expect(flight.degrees(0)).toBeCloseTo(270, 0);
  });

  it("leaves the glitter ball and normal bombs upright", async () => {
    for (const flight of [makeFlight(UT_MIRV, art), makeFlight(UT_ATOM_BOMB)]) {
      await settle();
      flight.move(4, 0);
      expect(flight.degrees(50)).toBe(0);
    }
  });
});
