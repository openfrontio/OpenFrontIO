import {
  EFFECT_TYPES,
  NUKE_EXPLOSION_TYPES,
} from "@openfront/shared/CosmeticSchemas";
import {
  checkEffectAttributes,
  EFFECT_SETTINGS,
  effectStyle,
  NEW_EXPLOSION_STYLES,
  offersBomb,
} from "@openfront/shared/EffectSettings";
import { describe, expect, test } from "vitest";
import {
  catalogSnippet,
  defaultSlotState,
  EFFECT_EDITOR_TYPES,
  maxColorsFor,
  settingsFor,
  slotAttributes,
  styleValues,
} from "../src/client/render/gl/debug/EffectEditorState";

describe("slotAttributes", () => {
  test("every slot's default state validates for every type it offers", () => {
    for (const effectType of EFFECT_TYPES) {
      for (const type of EFFECT_EDITOR_TYPES[effectType]) {
        const s = { ...defaultSlotState(effectType), type };
        expect(slotAttributes(effectType, s), `${effectType}/${type}`).not.toBe(
          null,
        );
      }
    }
  });

  test("picks only the fields the type uses", () => {
    const s = { ...defaultSlotState("structures"), type: "transition" };
    s.colorCount = 3;
    styleValues("structures", s).frequency = 2.5;
    expect(slotAttributes("structures", s)).toEqual({
      type: "transition",
      colors: s.colors.slice(0, 3),
      frequency: 2.5,
    });

    const spiral = { ...defaultSlotState("nukeTrail"), type: "spiral" };
    expect(slotAttributes("nukeTrail", spiral)).toEqual({
      type: "spiral",
      colors: spiral.colors.slice(0, spiral.colorCount),
      radius: 3,
      strands: 3,
      rotationSpeed: 2,
    });
  });

  test("passes checkEffectAttributes for every style and bomb", () => {
    for (const effectType of EFFECT_TYPES) {
      for (const type of EFFECT_EDITOR_TYPES[effectType]) {
        for (const nukeType of NUKE_EXPLOSION_TYPES) {
          const s = { ...defaultSlotState(effectType), type, nukeType };
          const label = `${effectType}/${type}/${nukeType}`;
          const attrs = slotAttributes(effectType, s);
          if (!offersBomb(effectStyle(effectType, type)!, nukeType)) {
            expect(attrs, label).toBe(null);
            continue;
          }
          // Stored: the old styles are here to compare with the new ones.
          const checked = checkEffectAttributes(effectType, attrs, { type });
          expect(checked, label).toEqual({ ok: true, attributes: attrs });
        }
      }
    }
  });

  test("keeps values per style and bomb, from the list's defaults", () => {
    const s = { ...defaultSlotState("nukeExplosion"), type: "boil" };
    styleValues("nukeExplosion", s).size = 30;
    expect(slotAttributes("nukeExplosion", s)).toMatchObject({ size: 30 });
    s.nukeType = "hydro";
    expect(slotAttributes("nukeExplosion", s)).toMatchObject({
      size: 200,
      speed: 167,
      pixelSize: 3,
    });
    s.type = "shockwave";
    expect(slotAttributes("nukeExplosion", s)).toMatchObject({
      size: 480,
      speed: 320,
    });
    s.type = "boil";
    s.nukeType = "atom";
    expect(slotAttributes("nukeExplosion", s)).toMatchObject({ size: 30 });
  });

  test("nuke explosion carries nukeType; density only for sparkles and Pixels", () => {
    const s = defaultSlotState("nukeExplosion");
    s.nukeType = "hydro";
    const shock = slotAttributes("nukeExplosion", { ...s, type: "shockwave" });
    expect(shock).toMatchObject({ type: "shockwave", nukeType: "hydro" });
    expect(shock && "density" in shock).toBe(false);
    for (const type of ["pixelsSlam", "pixelsSplit", "pixelsSurge"]) {
      const pixels = slotAttributes("nukeExplosion", { ...s, type });
      expect(pixels).toMatchObject({ type, density: 300, dither: 1 });
      expect(pixels).not.toHaveProperty("pixelSize");
    }
  });

  test("rejects state the catalog schema would reject", () => {
    const s = defaultSlotState("nukeExplosion");
    styleValues("nukeExplosion", s).size = 0;
    expect(slotAttributes("nukeExplosion", s)).toBe(null);
    // A trail type on a structures slot is not valid either.
    const spiralStructures = {
      ...defaultSlotState("structures"),
      type: "spiral",
    };
    expect(slotAttributes("structures", spiralStructures)).toBe(null);
  });

  test("clamps the color count to what the renderer can carry", () => {
    const s = { ...defaultSlotState("warship"), colorCount: 99 };
    expect(slotAttributes("warship", s)?.colors).toHaveLength(8);
    // Nuke explosions bind only 4 color attributes; extras would be inert.
    const n = { ...defaultSlotState("nukeExplosion"), colorCount: 99 };
    expect(slotAttributes("nukeExplosion", n)?.colors).toHaveLength(4);
    expect(maxColorsFor("nukeExplosion")).toBe(4);
    expect(maxColorsFor("structures")).toBe(8);
  });
});

describe("EFFECT_EDITOR_TYPES", () => {
  test("offers the 25 explosion ids", () => {
    expect(EFFECT_EDITOR_TYPES.nukeExplosion).toEqual([
      "shockwave",
      "sparkles",
      "embers",
      ...NEW_EXPLOSION_STYLES,
    ]);
    expect(EFFECT_EDITOR_TYPES.nukeExplosion).toHaveLength(25);
    expect(EFFECT_EDITOR_TYPES.nukeExplosion).toEqual(
      EFFECT_SETTINGS.nukeExplosion.styles
        .map((style) => style.type)
        // The catalogue doesn't take Classic yet.
        .filter((type) => type !== "classic"),
    );
  });

  test("only nuke trails offer the spiral vortex", () => {
    expect(EFFECT_EDITOR_TYPES.nukeTrail).toContain("spiral");
    expect(EFFECT_EDITOR_TYPES.transportShipTrail).not.toContain("spiral");
    expect(EFFECT_EDITOR_TYPES.train).not.toContain("spiral");
    expect(EFFECT_EDITOR_TYPES.railroad).not.toContain("spiral");
  });

  test("train and railroad slots validate through the structures-shaped schema", () => {
    for (const effectType of ["train", "railroad"] as const) {
      const s = { ...defaultSlotState(effectType), type: "gradient" };
      expect(slotAttributes(effectType, s)).toEqual({
        type: "gradient",
        colors: s.colors.slice(0, s.colorCount),
        colorSize: 3,
        movementSpeed: 2,
      });
      expect(slotAttributes(effectType, { ...s, type: "spiral" })).toBe(null);
      expect(JSON.parse(catalogSnippet(effectType, s)!).effectType).toBe(
        effectType,
      );
    }
  });
});

describe("settingsFor", () => {
  const keys = (...args: Parameters<typeof settingsFor>) =>
    settingsFor(...args).map((setting) => setting.key);

  test("offers what the style and bomb use", () => {
    expect(keys("nukeExplosion", "shockwave", "atom")).not.toContain("density");
    expect(keys("nukeExplosion", "sparkles", "atom")).toContain("density");
    expect(keys("transportShipTrail", "gradient", "atom")).not.toContain(
      "frequency",
    );
    expect(keys("nukeExplosion", "boil", "atom")).toContain("lobes");
    expect(keys("nukeExplosion", "boil", "mirvWarhead")).toEqual([
      "size",
      "speed",
      "transitionSpeed",
      "burnout",
      "hold",
    ]);
  });
});

describe("catalogSnippet", () => {
  test("emits a paste-ready effectType + attributes entry", () => {
    const s = defaultSlotState("warship");
    const parsed = JSON.parse(catalogSnippet("warship", s)!);
    expect(parsed.effectType).toBe("warship");
    expect(parsed.attributes).toEqual(slotAttributes("warship", s));
  });
});
