/**
 * FxSpritePass with seasonal art: which atlas it loads, what it falls back to,
 * and the extra effects it spawns. The real pass runs on a stub WebGL context;
 * spawned effects are read back from its instance uploads.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newYearArt } from "../../../../src/client/render/gl/NewYearArt";
import { FxSpritePass } from "../../../../src/client/render/gl/passes/fx-pass/FxSpritePass";
import type { RenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { SeasonalArt } from "../../../../src/client/render/gl/SeasonalArt";
import type { RendererConfig } from "../../../../src/client/render/types";
import { UT_ATOM_BOMB } from "../../../../src/client/render/types";

const requested: string[] = [];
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

interface Drawn {
  type: number;
  frame: number;
  y: number;
}

function makePass(seasonal?: SeasonalArt) {
  let drawn: Drawn[] = [];
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, name) {
      if (name === "bufferSubData") {
        return (
          _target: number,
          _offset: number,
          data: Float32Array,
          _start: number,
          length: number,
        ) => {
          const bytes = new Uint8Array(data.buffer);
          drawn = [];
          for (let i = 0; i < length; i += 4) {
            drawn.push({
              type: data[i + 2],
              frame: bytes[i * 4 + 12],
              y: data[i + 1],
            });
          }
        };
      }
      // Constants read as numbers; every call returns a truthy handle.
      return /^[A-Z0-9_]+$/.test(String(name)) ? 1 : () => ({});
    },
  }) as unknown as WebGL2RenderingContext;

  let now = 0;
  const pass = new FxSpritePass(
    gl,
    { mapWidth: 100, mapHeight: 100 } as unknown as RendererConfig,
    {
      fx: {
        nukeRadiusAtom: 140,
        nukeRadiusHydro: 280,
        nukeRadiusMirv: 70,
        debrisDensity: 1,
        debrisLifetimeMs: 6000,
        debrisFadeIn: 0.1,
        debrisFadeOut: 0.8,
        conquestLifetimeMs: 2500,
        conquestFadeIn: 0.1,
        conquestFadeOut: 0.6,
      },
    } as unknown as RenderSettings,
    { msPerTick: () => 100 } as unknown as Config,
    seasonal,
  );
  pass.setTimeFn(() => now);
  return {
    pass,
    /** Advance to `ms` and return what the pass draws there. */
    at(ms: number): Drawn[] {
      now = ms;
      drawn = [];
      pass.tick();
      pass.draw(new Float32Array(9));
      return drawn;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function nukeAt(pass: FxSpritePass) {
  pass.spawnFxForUnit(
    { unitType: UT_ATOM_BOMB, pos: 5050, reachedTarget: true } as Parameters<
      FxSpritePass["spawnFxForUnit"]
    >[0],
    0,
  );
}

beforeEach(() => {
  requested.length = 0;
  failing = () => false;
  vi.stubGlobal("Image", StubImage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FxSpritePass seasonal art", () => {
  it("loads only the normal atlas without seasonal art", async () => {
    const h = makePass();
    await settle();
    expect(requested).toEqual([expect.stringContaining("fx-atlas.png")]);
    expect(h.at(600_000)).toEqual([]);
  });

  it("plays each New Year firework once, by its own length", async () => {
    const h = makePass(newYearArt(() => false));
    await settle();
    expect(requested).toEqual([
      expect.stringContaining("fx-atlas-newyear.png"),
    ]);
    nukeAt(h.pass);
    const typesAt = (ms: number) => new Set(h.at(ms).map((d) => d.type));
    expect(typesAt(850)).toEqual(new Set([0, 6, 7, 8]));
    expect(typesAt(950)).toEqual(new Set([0, 7, 8])); // red ends at 900
    expect(typesAt(1400)).toEqual(new Set([8])); // cyan 1300, blast 1350
    expect(typesAt(1550)).toEqual(new Set()); // yellow 1500
  });

  it("falls back to the normal atlas and timings if the image fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = (src) => src.includes("newyear");
    const h = makePass(newYearArt(() => true));
    await settle();
    expect(requested[requested.length - 1]).toContain("fx-atlas.png");
    nukeAt(h.pass);
    // The normal blast is 9 frames of 70 ms, and its debris outlives it.
    expect(h.at(600).find((d) => d.type === 0)?.frame).toBe(8);
    expect(new Set(h.at(5900).map((d) => d.type))).toEqual(
      new Set([6, 7, 8, 9]),
    );
    expect(h.at(600_000)).toEqual([]);
  });
});

describe("effects spawned before a failed load", () => {
  it("are dropped, since their timings fit the seasonal sprites", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = (src) => src.includes("newyear");
    const h = makePass(newYearArt(() => true));
    nukeAt(h.pass);
    await settle();
    expect(h.at(100)).toEqual([]);
  });
});

describe("conquest", () => {
  const conquerAt = async (seasonal?: SeasonalArt) => {
    const h = makePass(seasonal);
    await settle();
    h.pass.applyConquestEvents([{ x: 50, y: 50, gold: 1000 }]);
    return h.at(1000)[0].y;
  };

  it("raises the champagne glasses clear of the gold text", async () => {
    expect(await conquerAt(newYearArt(() => true))).toBe(45);
  });

  it("leaves the normal swords where they were", async () => {
    expect(await conquerAt()).toBe(50);
  });

  it("puts the swords back in place if the image fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    failing = (src) => src.includes("newyear");
    expect(await conquerAt(newYearArt(() => true))).toBe(50);
  });
});

describe("random fireworks", () => {
  it("spawns one per interval, over land", async () => {
    const isLand = vi.fn(() => true);
    const h = makePass(newYearArt(isLand));
    await settle();
    expect(h.at(0)).toEqual([]);
    expect(h.at(4900)).toEqual([]);
    const first = h.at(5000);
    expect(first).toHaveLength(1);
    expect([6, 7, 8]).toContain(first[0].type);
    expect(isLand).toHaveBeenCalled();
  });

  it("gives up quietly when it finds no land", async () => {
    const isLand = vi.fn(() => false);
    const h = makePass(newYearArt(isLand));
    await settle();
    h.at(0);
    expect(h.at(5000)).toEqual([]);
    expect(isLand).toHaveBeenCalledTimes(10);
    h.at(5100); // waits for the next interval rather than retrying each frame
    expect(isLand).toHaveBeenCalledTimes(10);
  });

  it("does not catch up after a long gap", async () => {
    const h = makePass(newYearArt(() => true));
    await settle();
    h.at(0);
    expect(h.at(600_000)).toHaveLength(1);
    expect(h.at(600_016)).toHaveLength(1);
  });
});
