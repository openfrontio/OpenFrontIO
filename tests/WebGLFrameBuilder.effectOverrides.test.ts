// @vitest-environment jsdom
import { WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import {
  MAX_TRAIL_COLORS,
  RAILROAD_EFFECT_BLOCK,
  STRUCTURES_EFFECT_BLOCK,
  TRAIN_EFFECT_BLOCK,
} from "../src/client/render/gl/utils/ColorUtils";
import { FIRST_WAKE_STYLE_ID } from "../src/client/render/gl/utils/EffectPalette";
import { WebGLFrameBuilder } from "../src/client/WebGLFrameBuilder";

const PALETTE_SIZE = 4096;
const LOCAL = 5;

// Exercises syncPlayerEffects with no cosmetics catalog cached (as in dev,
// where there is no API) — the effect-editor override path.
function setup() {
  const uploads: Float32Array[] = [];
  const mapOverlay = { boatWakes: false };
  const renderer = { isLost: false };
  const boatPaths: unknown[] = [];
  const view = {
    // Without a renderer there are no settings, as in MapRenderer.
    getSettings: () => (renderer.isLost ? {} : { mapOverlay }),
    updateEffectPalette: (p: Float32Array) => uploads.push(p),
  };
  const builder = new WebGLFrameBuilder(view as never) as unknown as {
    localPlayerSmallID: number;
    effectResolved: Set<number>;
    setEffectOverride: WebGLFrameBuilder["setEffectOverride"];
    clearCaches: WebGLFrameBuilder["clearCaches"];
    syncPlayerEffects(gameView: unknown): void;
  };
  builder.localPlayerSmallID = LOCAL;
  const gameView = {
    players: () => [{ smallID: () => LOCAL, cosmetics: { effects: {} } }],
    setNukeTrailSpiral: () => {},
    clearNukeTrailSpiral: () => {},
    setBoatTrailPath: (_: number, use: unknown) => boatPaths.push(use),
  };
  const countIn = (p: Float32Array, block: number) =>
    p[(block * MAX_TRAIL_COLORS * PALETTE_SIZE + LOCAL) * 4 + 3];
  const countOf = (p: Float32Array) => countIn(p, STRUCTURES_EFFECT_BLOCK);
  return {
    ...{ builder, gameView, uploads, countOf, countIn },
    ...{ mapOverlay, boatPaths, renderer },
  };
}

describe("WebGLFrameBuilder effect overrides", () => {
  it("packs a boat's wake as one only while those are on", () => {
    const { builder, gameView, mapOverlay, uploads, boatPaths, renderer } =
      setup();
    builder.setEffectOverride("transportShipTrail", {
      type: "wakeScales",
      colors: ["#ff0000", "#0000ff"],
    } as never);
    const style = () => {
      builder.syncPlayerEffects(gameView);
      const palette = uploads[uploads.length - 1];
      return [palette[(PALETTE_SIZE + LOCAL) * 4 + 3], boatPaths.pop()];
    };
    expect(style()).toEqual([2, null]);
    // Switched on in the debug panel, and off again.
    mapOverlay.boatWakes = true;
    const id = FIRST_WAKE_STYLE_ID + WAKE_STYLES.indexOf("wakeScales");
    expect(style()).toEqual([id, "wake"]);
    // Nothing changes while the graphics context is lost.
    renderer.isLost = true;
    expect(style()).toEqual([id, "wake"]);
    renderer.isLost = false;
    mapOverlay.boatWakes = false;
    expect(style()).toEqual([2, null]);
  });

  it("re-uploads the palette when the last override is removed", () => {
    const { builder, gameView, uploads, countOf } = setup();
    builder.setEffectOverride("structures", {
      type: "gradient",
      colors: ["#ff0000", "#00ff00"],
      colorSize: 4,
      movementSpeed: 10,
    });
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(1);
    expect(countOf(uploads[0])).toBe(2);

    // Nothing changed → no redundant upload.
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(1);

    // Disabling the only override must clear the GPU entry too.
    builder.setEffectOverride("structures", null);
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(2);
    expect(countOf(uploads[1])).toBe(0);
  });

  it("re-uploads after clearCaches (WebGL context restore zeroes the GPU texture)", () => {
    const { builder, gameView, uploads, countOf } = setup();
    builder.setEffectOverride("structures", {
      type: "transition",
      colors: ["#ff0000", "#00ff00", "#0000ff"],
      frequency: 2,
    });
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(1);

    builder.clearCaches();
    builder.localPlayerSmallID = LOCAL;
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(2);
    expect(countOf(uploads[1])).toBe(3);
  });

  it("writes train and railroad overrides into their own palette blocks", () => {
    const { builder, gameView, uploads, countIn } = setup();
    builder.setEffectOverride("train", {
      type: "gradient",
      colors: ["#ff0000", "#ffffff", "#0000ff"],
      colorSize: 5,
      movementSpeed: 10,
    });
    builder.setEffectOverride("railroad", {
      type: "transition",
      colors: ["#ff0000", "#ffff00"],
      frequency: 2,
    });
    builder.syncPlayerEffects(gameView);
    expect(uploads).toHaveLength(1);
    expect(countIn(uploads[0], TRAIN_EFFECT_BLOCK)).toBe(3);
    expect(countIn(uploads[0], RAILROAD_EFFECT_BLOCK)).toBe(2);
    expect(countIn(uploads[0], STRUCTURES_EFFECT_BLOCK)).toBe(0);
  });

  it("keeps an override-only player unresolved until the catalog loads", () => {
    const { builder, gameView } = setup();
    builder.setEffectOverride("warship", {
      type: "transition",
      colors: ["#ffffff"],
      frequency: 1,
    });
    builder.syncPlayerEffects(gameView);
    expect(builder.effectResolved.has(LOCAL)).toBe(false);
  });
});
