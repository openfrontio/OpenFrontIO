import { PatternDecoder } from "@openfront/shared/PatternDecoder";
import type { PlayerPattern } from "@openfront/shared/WireSchemas";
import { colord } from "colord";
import { base64url } from "jose";
import { resolvePlayerColors } from "../../src/client/view/PlayerColors";
import { teamPattern } from "../../src/client/view/TeamPattern";

const palette = {
  name: "p",
  primaryColor: "#ffffff",
  secondaryColor: "#d42020",
};

/** A 4×2 pattern; a set bit of `bits` is a secondary tile. */
const pattern = (bits: number, colorPalette = true): PlayerPattern => ({
  name: "test",
  // Version 0, scale 0, width 4, height 2.
  patternData: base64url.encode(new Uint8Array([0, 2 << 3, 0, bits])),
  ...(colorPalette ? { colorPalette: palette } : {}),
});

const primaryTiles = (p: PlayerPattern) => {
  const decoder = new PatternDecoder(p, base64url.decode);
  return Array.from({ length: 8 }, (_, i) =>
    decoder.isPrimary(i % 4, Math.floor(i / 4)),
  );
};

describe("teamPattern", () => {
  test("flips a mostly-secondary pattern and exchanges its colours", () => {
    const original = pattern(0b11111000);
    const drawn = teamPattern(original);

    expect(primaryTiles(drawn)).toEqual(primaryTiles(original).map((p) => !p));
    expect(drawn.colorPalette).toEqual({
      name: "p",
      primaryColor: "#d42020",
      secondaryColor: "#ffffff",
    });
    // The equipped pattern itself is left alone.
    expect(original).toEqual(pattern(0b11111000));
  });

  test.each([
    ["mostly primary", pattern(0b00000111)],
    ["half and half", pattern(0b00001111)],
    ["no palette", pattern(0b11111111, false)],
    ["bad data", { name: "bad", patternData: "AQ", colorPalette: palette }],
  ])("leaves a pattern with %s as it is", (_, p) => {
    expect(teamPattern(p)).toBe(p);
  });

  test("applies in team games only", () => {
    const theme = {
      borderColor: () => colord("#111111"),
      focusedBorderColor: () => colord("#ffffff"),
    };
    const cosmetics = { pattern: pattern(0b11111000) };
    const themed = colord("#2962ff");

    const team = resolvePlayerColors(theme, themed, cosmetics, "Blue", false);
    expect(team.territory.toHex()).toBe("#2962ff");
    expect(team.border.toHex()).toBe("#ffffff");
    expect(team.pattern).toEqual(teamPattern(cosmetics.pattern));

    const ffa = resolvePlayerColors(theme, themed, cosmetics, null, false);
    expect(ffa.territory.toHex()).toBe("#ffffff");
    expect(ffa.border.toHex()).toBe("#d42020");
    expect(ffa.pattern).toBe(cosmetics.pattern);
  });
});
