/**
 * The explosions sold before the redrawn ones: Shockwave, Sparkles and Embers.
 * Their owners must keep exactly the look they bought, so each item here goes
 * the whole way, from what the shop stores to what the ring shader is given.
 * TODAY was written by running this file on the game as it was before the
 * redrawn styles (1adf8ca0d). Don't update it: a difference is a bug.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import { NukeExplosionAttributesSchema } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRenderSettings } from "../../../../src/client/render/gl/RenderSettings";
import type { RendererConfig } from "../../../../src/client/render/types";
import { attributesToExplosionParams } from "../../../../src/client/WebGLFrameBuilder";
import { fakeBlastGl, PendingImage } from "./BlastFixtures";

/** How many normal bursts were asked for. */
const bursts = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../../../src/client/render/gl/passes/fx-pass/FxSpritePass", () => ({
  FxSpritePass: class {
    spawnFxForUnit = () => bursts.count++;
    tick = () => {};
    draw = () => {};
    setTimeFn = () => {};
    clear = () => {};
  },
}));

const { FxPass } =
  await import("../../../../src/client/render/gl/passes/fx-pass");

const UNITS = {
  atom: "Atom Bomb",
  hydro: "Hydrogen Bomb",
  mirvWarhead: "MIRV Warhead",
};
type Bomb = keyof typeof UNITS;

const usual = {
  colors: ["#ffffff", "#ff8a28"],
  size: 210,
  speed: 140,
  thickness: 4,
  transitionSpeed: 1,
  density: 300,
};
const huge = {
  ...usual,
  size: 5000,
  speed: -3,
  thickness: 99,
  transitionSpeed: 50,
  density: 9000,
};
const tiny = {
  colors: ["not a colour", "#f00", "#0f0", "#00f", "#ff0", "#0ff"],
  size: 3.5,
  speed: 9999,
  thickness: 0.01,
  transitionSpeed: -50,
  density: 0.5,
};
const ITEMS: [string, Bomb, object][] = [
  ["usual, atom", "atom", usual],
  ["usual, hydro", "hydro", { ...usual, size: 480, speed: 320 }],
  ["usual, warhead", "mirvWarhead", usual],
  ["huge", "atom", huge],
  ["tiny", "mirvWarhead", tiny],
  ["no colours", "atom", { ...usual, colors: [] }],
  // What the game doesn't know about is ignored.
  ["unknown settings", "atom", { ...usual, dither: 1.5, look: "new" }],
  // These never reach the renderer.
  ["no size", "atom", { ...usual, size: undefined }],
  ["size 0", "atom", { ...usual, size: 0 }],
  ["speed in words", "atom", { ...usual, speed: "fast" }],
  ["no thickness", "atom", { ...usual, thickness: undefined }],
  ["thickness 0", "atom", { ...usual, thickness: 0 }],
  ["no colour change", "atom", { ...usual, transitionSpeed: undefined }],
  ["no density", "atom", { ...usual, density: undefined }],
  ["density 0", "atom", { ...usual, density: 0 }],
];

/** The ring shader's numbers 50 ms after an item lands, or "dropped". */
async function play(isRedrawn: boolean, type: string, bomb: Bomb, own: object) {
  const stored = JSON.parse(JSON.stringify({ type, nukeType: bomb, ...own }));
  const item = NukeExplosionAttributesSchema.safeParse(stored);
  if (!item.success) return "dropped";

  const { gl, state } = fakeBlastGl();
  const settings = createRenderSettings();
  Object.assign(settings.fx, { redrawnExplosions: isRedrawn });
  const config = {
    msPerTick: () => 100,
    nukeMagnitudes: () => ({ inner: 12, outer: 30 }),
  } as unknown as Config;
  const header = { mapWidth: 100 } as unknown as RendererConfig;
  const fx = new FxPass(gl, header, settings, config);
  let now = 1000;
  fx.setTimeFn(() => now);
  const land = () =>
    fx.applyDeadUnits([
      {
        unitType: UNITS[bomb],
        pos: 205,
        reachedTarget: true,
        ownerSmallID: 1,
        explosion: attributesToExplosionParams(item.data),
      },
    ]);
  // Twice, with time for any picture it asked for to load in between.
  land();
  await PendingImage.finish();
  fx.clear();
  bursts.count = 0;
  land();
  now += 50;
  fx.tick();
  state.uploads.length = 0;
  fx.draw(new Float32Array(9), 1);
  expect(bursts.count).toBe(1);
  expect(state.uploads).toHaveLength(1);
  return [...state.uploads[0]].map((v) => Number(v.toFixed(4))).join(" ");
}

const TODAY: Record<string, Record<string, string>> = {
  shockwave: {
    "usual, atom":
      "5 2 3.5 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
    "usual, hydro":
      "5 2 8 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
    "usual, warhead":
      "5 2 3.5 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
    huge: "5 2 8.3333 0.9967 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 0.1 50 99 0",
    tiny: "5 2 0.875 0.5 1 1 0 0 0 1 0 0 0 1 1 1 0 4 15 -50 0.01 0",
    "no colours":
      "5 2 3.5 0.9667 1 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 1 1 1 4 0",
    "unknown settings":
      "5 2 3.5 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
    "no size": "dropped",
    "size 0": "dropped",
    "speed in words": "dropped",
    "no thickness": "dropped",
    "thickness 0": "dropped",
    "no colour change": "dropped",
    "no density":
      "5 2 3.5 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
    "density 0":
      "5 2 3.5 0.9667 1 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0",
  },
  sparkles: {
    "usual, atom":
      "5 2 3.5 0.9667 2 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.0836",
    "usual, hydro":
      "5 2 8 0.9667 2 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.0836",
    "usual, warhead":
      "5 2 3.5 0.9667 2 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.0836",
    huge: "5 2 8.3333 0.9967 2 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 0.1 50 99 0.0205",
    tiny: "5 2 0.875 0.5 2 1 0 0 0 1 0 0 0 1 1 1 0 4 15 -50 0.01 1.0233",
    "no colours":
      "5 2 3.5 0.9667 2 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 1 1 1 4 0.0836",
    "unknown settings":
      "5 2 3.5 0.9667 2 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.0836",
    "no size": "dropped",
    "size 0": "dropped",
    "speed in words": "dropped",
    "no thickness": "dropped",
    "thickness 0": "dropped",
    "no colour change": "dropped",
    "no density": "dropped",
    "density 0": "dropped",
  },
  embers: {
    "usual, atom":
      "5 2 3.5 0.9667 3 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.6",
    "usual, hydro":
      "5 2 8 0.9667 3 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.6",
    "usual, warhead":
      "5 2 3.5 0.9667 3 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.6",
    huge: "5 2 8.3333 0.9967 3 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 0.1 50 99 0.6",
    tiny: "5 2 0.875 0.5 3 1 0 0 0 1 0 0 0 1 1 1 0 4 15 -50 0.01 0.04",
    "no colours":
      "5 2 3.5 0.9667 3 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 0.6 0.1 1 1 1 1 4 0.6",
    "unknown settings":
      "5 2 3.5 0.9667 3 1 1 1 1 0.5412 0.1569 1 0.5412 0.1569 1 0.5412 0.1569 2 1 1 4 0.6",
    "no size": "dropped",
    "size 0": "dropped",
    "speed in words": "dropped",
    "no thickness": "dropped",
    "thickness 0": "dropped",
    "no colour change": "dropped",
    "no density": "dropped",
    "density 0": "dropped",
  },
};

beforeEach(() => {
  PendingImage.waiting.length = 0;
  vi.stubGlobal("Image", PendingImage);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ["off", false],
  ["on", true],
])("with the redrawn explosions %s", (_, isRedrawn) => {
  it.each(["shockwave", "sparkles", "embers"])(
    "plays an owned %s as it always has",
    async (type) => {
      const played: Record<string, string> = {};
      for (const [name, bomb, own] of ITEMS) {
        played[name] = await play(isRedrawn, type, bomb, own);
      }
      expect(played).toEqual(TODAY[type]);
    },
  );
});
