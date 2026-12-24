/**
 * UnitPass with seasonal art: which atlas it loads, and when it tells the
 * shader that bombs are painted (keep their own colors) rather than grey
 * (filled in by the shader). The real pass runs on a stub WebGL context.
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
    const painted = makePass(newYearArt(() => true));
    expect(painted()).toBe(0);
    await settle();
    expect(requested).toEqual([
      expect.stringContaining("unit-atlas-newyear.png"),
    ]);
    expect(painted()).toBe(1);
  });

  it("leaves the context alone if disposed while loading", async () => {
    makePass(newYearArt(() => true)).dispose();
    await settle();
    expect(uploads).toBe(0);
  });

  it("doesn't start the fallback load once disposed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = () => true;
    makePass(newYearArt(() => true)).dispose();
    await settle();
    expect(requested).toHaveLength(1);
  });

  it("falls back to the normal atlas if the image fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = (src) => src.includes("newyear");
    const painted = makePass(newYearArt(() => true));
    await settle();
    expect(requested[requested.length - 1]).toContain("unit-atlas.png");
    expect(painted()).toBe(0);
  });
});
