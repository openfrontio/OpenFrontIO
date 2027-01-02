import { effectStyle, WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import { MAX_TRAIL_COLORS } from "../src/client/render/gl/utils/ColorUtils";
import {
  EFFECT_ENTRY_FLOATS,
  packEffectEntry,
  parseEffectColors,
  WAKE_LINE_ROW,
} from "../src/client/render/gl/utils/EffectPalette";

const row = (entry: Float32Array, r: number) =>
  Array.from(entry.subarray(r * 4, r * 4 + 4));

describe("EffectPalette", () => {
  it("parses catalog colors to 0..1 RGB, dropping bad ones and capping at the row count", () => {
    expect(parseEffectColors(["#ff0000", "nope", "#0000ff"])).toEqual([
      [1, 0, 0],
      [0, 0, 1],
    ]);
    const many = Array.from({ length: MAX_TRAIL_COLORS + 3 }, () => "#ffffff");
    expect(parseEffectColors(many)).toHaveLength(MAX_TRAIL_COLORS);
  });

  it("packs a gradient: colors per row, [count, 0, colorSize, movementSpeed] in alpha", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS);
    packEffectEntry(
      {
        type: "gradient",
        colors: ["#ff0000", "#00ff00"],
        colorSize: 6,
        movementSpeed: 20,
      },
      entry,
    );
    expect(row(entry, 0)).toEqual([1, 0, 0, 2]);
    expect(row(entry, 1)).toEqual([0, 1, 0, 0]);
    expect(row(entry, 2)).toEqual([0, 0, 0, 6]);
    expect(row(entry, 3)).toEqual([0, 0, 0, 20]);
    for (let r = 4; r < MAX_TRAIL_COLORS; r++) {
      expect(row(entry, r)).toEqual([0, 0, 0, 0]);
    }
  });

  it("packs transition and spiral style ids with their scalar", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS);
    packEffectEntry(
      { type: "transition", colors: ["#ffffff"], frequency: 5 },
      entry,
    );
    expect(row(entry, 0)).toEqual([1, 1, 1, 1]);
    expect(row(entry, 1)[3]).toBe(1);
    expect(row(entry, 2)[3]).toBe(5);
    expect(row(entry, 3)[3]).toBe(0);

    packEffectEntry(
      {
        type: "spiral",
        colors: ["#000000"],
        radius: 3,
        strands: 2,
        rotationSpeed: 7,
      },
      entry,
    );
    expect(row(entry, 1)[3]).toBe(2);
    expect(row(entry, 2)[3]).toBe(7);
  });

  it("packs a wake as flat in the first colour while wakes are off", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS).fill(9);
    for (const type of WAKE_STYLES) {
      packEffectEntry(
        { type, colors: ["#ff0000", "#0000ff"], frequency: 2, pitch: 5 },
        entry,
      );
      expect(row(entry, 0), type).toEqual([1, 0, 0, 2]);
      expect(row(entry, 1), type).toEqual([0, 0, 1, 2]);
      for (let r = 2; r < MAX_TRAIL_COLORS; r++)
        expect(row(entry, r), type).toEqual([0, 0, 0, 0]);
    }
  });

  // Style number, then the settings' defaults in the order of the list.
  it.each([
    ["wakeGradient", 3, [5, 5, 0]],
    ["wakeTransition", 4, [2, 0, 0]],
    ["wakePaddles", 5, [4, 6, 2.5]],
    ["wakeFoamBeads", 6, [6, 2, 0]],
    ["wakeScales", 7, [6, 7, 4]],
    ["wakeEddies", 8, [8, 2.5, 5]],
    ["wakePlait", 9, [12, 3, 3]],
    ["wakeLine", 10, [5, 0, 0]],
    ["wakeFade", 11, [24, 0, 0]],
    ["wakeFlame", 12, [2, 1, 0]],
    ["wakeSplit", 13, [2, 1, 0]],
    ["wakeStepped", 14, [2, 1, 0]],
  ] as const)("packs %s as style %i once wakes are on", (type, id, values) => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS).fill(9);
    const alphas = () =>
      Array.from({ length: MAX_TRAIL_COLORS }, (_, r) => row(entry, r)[3]);
    const packed = (count: number, own: readonly number[]) => [
      count,
      id,
      ...own.map(Math.fround),
      // Which colours the line behind it has: both, and the second is the clearest.
      1 + 16 * 2,
      2,
      0,
    ];
    const colors = ["#ff0000", "#0000ff"];

    // A setting that is missing or no number is its default.
    packEffectEntry({ type, colors }, entry, true);
    expect(alphas()).toEqual(packed(2, values));
    expect(row(entry, 0).slice(0, 3)).toEqual([1, 0, 0]);
    expect(row(entry, 1).slice(0, 3)).toEqual([0, 0, 1]);

    // One past an end is moved to it.
    const { settings } = effectStyle("transportShipTrail", type)!;
    for (const [value, end] of [
      [-999, "min"],
      [999, "max"],
    ] as const) {
      const own = Object.fromEntries(settings.map((s) => [s.key, value]));
      packEffectEntry({ type, colors, ...own }, entry, true);
      const ends = values.map((_, i) => (settings[i]?.[end] as number) ?? 0);
      expect(alphas()).toEqual(packed(2, ends));
    }
  });

  it("gives the line behind a wake the colours that stand out from water, in their order, and says which does most", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS);
    const sea = "#3f7fb0";
    for (const [colors, line, most] of [
      [[sea, "#ffffff", sea, "#000000", "#fff1b8"], [2, 4, 5], 4],
      [["#ffffff", "nope", sea], [1, 2, 0], 1],
      [[sea, "#ffffff"], [1, 2, 0], 2],
      [[sea], [1, 0, 0], 1],
      [["nope"], [0, 0, 0], 0],
    ] as [string[], number[], number][]) {
      packEffectEntry({ type: "wakeScales", colors }, entry, true);
      const numbers = [0, 1, 2].map((i) => row(entry, WAKE_LINE_ROW + i)[3]);
      expect(numbers).toEqual([line[0] + 16 * most, line[1], line[2]]);
    }
  });

  it("drops the colours a wake has no use for", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS);
    const colors = ["nope", ...Array<string>(9).fill("#ffffff")];
    for (const [type, count] of [
      ["wakeLine", 2],
      ["wakeFlame", 4],
      ["wakeScales", 8],
    ] as const) {
      packEffectEntry({ type, colors }, entry, true);
      const reds = Array.from(
        { length: MAX_TRAIL_COLORS },
        (_, r) => row(entry, r)[0],
      );
      expect(row(entry, 0)[3], type).toBe(count);
      expect(reds, type).toEqual(reds.map((_, r) => (r < count ? 1 : 0)));
    }
  });

  it("packs the old trails the same with wakes on or off", () => {
    const colors = ["#ff0000", "#0000ff"];
    for (const attributes of [
      { type: "gradient", colors, colorSize: 99, movementSpeed: -99 },
      { type: "transition", colors, frequency: 50 },
    ] as const) {
      const off = new Float32Array(EFFECT_ENTRY_FLOATS);
      const on = new Float32Array(EFFECT_ENTRY_FLOATS);
      packEffectEntry(attributes, off, false);
      packEffectEntry(attributes, on, true);
      expect(on).toEqual(off);
    }
  });

  it("overwrites every float, so a reused scratch entry carries nothing over", () => {
    const entry = new Float32Array(EFFECT_ENTRY_FLOATS).fill(9);
    packEffectEntry(
      { type: "transition", colors: ["#ffffff"], frequency: 1 },
      entry,
    );
    expect(entry.some((v) => v === 9)).toBe(false);
  });
});
