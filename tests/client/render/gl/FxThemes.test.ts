import { describe, expect, it } from "vitest";
import { newYearArt } from "../../../../src/client/render/gl/NewYearArt";
import {
  FX_NUKE,
  FX_TYPE_COUNT,
  NORMAL_FX,
} from "../../../../src/client/render/gl/passes/fx-pass/FxThemes";

const NEW_YEAR_FX = newYearArt(() => true).fx;

describe.each([
  ["normal", NORMAL_FX],
  ["new year", NEW_YEAR_FX],
])("%s effect sprites", (_name, theme) => {
  it("has one table entry and one atlas row per effect type", () => {
    expect(theme.sprites).toHaveLength(FX_TYPE_COUNT);
    expect(theme.meta.rows).toHaveLength(FX_TYPE_COUNT);
  });

  it("cuts frames at the atlas's own frame width, inside the atlas", () => {
    theme.sprites.forEach((sprite, i) => {
      const row = theme.meta.rows[i];
      expect(sprite.frameWidth, `row ${i}`).toBe(row.worldWidth);
      expect(sprite.frameWidth * sprite.frameCount).toBeLessThanOrEqual(
        theme.meta.width,
      );
      expect(row.yOffset + row.height).toBeLessThanOrEqual(theme.meta.height);
    });
  });
});

describe("normal effects", () => {
  it("keep their nuke timing, long-lived debris and no random effects", () => {
    expect(NORMAL_FX.sprites[FX_NUKE]).toEqual({
      frameWidth: 60,
      frameCount: 9,
      frameDurationMs: 70,
      looping: false,
    });
    expect(NORMAL_FX.debris).toHaveLength(4);
    expect(NORMAL_FX.debrisPlaysOnce).toBe(false);
    expect(NORMAL_FX.ambient).toBeUndefined();
  });
});
