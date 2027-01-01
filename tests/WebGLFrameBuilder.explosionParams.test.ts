// @vitest-environment jsdom
import {
  EFFECT_SETTINGS,
  effectStyle,
  NEW_EXPLOSION_STYLES,
} from "@openfront/shared/EffectSettings";
import { describe, expect, it } from "vitest";
import { attributesToExplosionParams } from "../src/client/WebGLFrameBuilder";

describe("attributesToExplosionParams", () => {
  const base = {
    nukeType: "atom" as const,
    colors: ["#ffffff", "#ff8a28"],
    size: 20,
    speed: 5,
    thickness: 1,
    transitionSpeed: 0,
  };

  it("maps embers to embers render params carrying density", () => {
    const p = attributesToExplosionParams({
      ...base,
      type: "embers",
      density: 100,
    });
    expect(p.type).toBe("embers");
    expect((p as { type: "embers"; density: number }).density).toBe(100);
  });

  it("still maps sparkles to sparkles", () => {
    const p = attributesToExplosionParams({
      ...base,
      type: "sparkles",
      density: 7,
    });
    expect(p.type).toBe("sparkles");
  });

  it("maps shockwave to shockwave", () => {
    const p = attributesToExplosionParams({ ...base, type: "shockwave" });
    expect(p.type).toBe("shockwave");
  });

  // Colours are author-configurable per cosmetic: the catalogue's hex list is
  // converted to rgb 0..1 and passed straight through, so changing them in the
  // catalogue recolours the effect. Same path for every explosion style.
  it("passes the cosmetic's colours through (hex -> rgb 0..1) for each style", () => {
    for (const type of ["shockwave", "sparkles", "embers"] as const) {
      const p = attributesToExplosionParams({
        ...base,
        type,
        density: 100,
        colors: ["#ff0000", "#00ff00", "#0000ff"],
      });
      expect(p.colors).toEqual([
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ]);
    }
  });

  it("scales embers by the cosmetic's size the same way as the other styles", () => {
    // size is the final diameter in tiles; maxRadius = size / 2, identical across
    // shockwave/sparkles/embers. Per-bomb sizing is therefore per-cosmetic.
    const embers = attributesToExplosionParams({
      ...base,
      type: "embers",
      density: 100,
      size: 60,
    });
    const shockwave = attributesToExplosionParams({
      ...base,
      type: "shockwave",
      size: 60,
    });
    expect(embers.maxRadius).toBe(30);
    expect(embers.maxRadius).toBe(shockwave.maxRadius);
  });

  it("falls back to the default colour when the list has no valid colours", () => {
    const p = attributesToExplosionParams({
      ...base,
      type: "embers",
      density: 100,
      colors: ["not-a-colour"],
    });
    expect(p.colors.length).toBe(1);
  });
});

describe("attributesToExplosionParams for owned items", () => {
  const base = {
    nukeType: "atom" as const,
    colors: ["#ffffff"],
    size: 5000,
    speed: -3,
    thickness: 99,
    transitionSpeed: 50,
  };
  const passed = {
    colors: [[1, 1, 1]],
    maxRadius: 2500,
    speed: -3,
    thickness: 99,
    transitionSpeed: 50,
  };

  it("does not clamp or add anything to the three old styles", () => {
    expect(
      attributesToExplosionParams({ ...base, type: "shockwave" }),
    ).toStrictEqual({ ...passed, type: "shockwave" });
    for (const type of ["sparkles", "embers"] as const) {
      expect(
        attributesToExplosionParams({ ...base, type, density: 9000 }),
      ).toStrictEqual({ ...passed, type, density: 9000 });
    }
  });
});

describe("attributesToExplosionParams for new styles", () => {
  const boil = {
    type: "boil" as const,
    nukeType: "hydro" as const,
    colors: ["#ff0000", "#00ff00"],
    size: 150,
    speed: 200,
    transitionSpeed: 1,
  };

  it("reads the settings, with defaults for the ones left out", () => {
    expect(attributesToExplosionParams(boil)).toStrictEqual({
      type: "boil",
      colors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      maxRadius: 75,
      speed: 200,
      transitionSpeed: 1,
      knobs: [8, 1, 1.69],
      pixelSize: 3,
      hold: 0,
    });
  });

  it("reads Impact, clamped, with the style's default when it is no number", () => {
    const hold = (
      type: "pixelsSlam" | "crystal" | "boil",
      nukeType: "atom" | "hydro" | "mirvWarhead",
      value?: unknown,
    ) => {
      const p = attributesToExplosionParams({
        ...boil,
        type,
        nukeType,
        hold: value,
      });
      return (p as { hold?: number }).hold;
    };
    for (const type of ["pixelsSlam", "crystal"] as const) {
      expect(hold(type, "atom")).toBe(120);
      expect(hold(type, "hydro")).toBe(120);
      expect(hold(type, "mirvWarhead")).toBe(80);
      expect(hold(type, "atom", 0)).toBe(0);
    }
    expect(hold("boil", "atom")).toBe(0);
    expect(hold("crystal", "atom", "long")).toBe(120);
    expect(hold("crystal", "atom", NaN)).toBe(120);
    expect(hold("crystal", "atom", -5)).toBe(0);
    expect(hold("crystal", "atom", 1e9)).toBe(200);
    expect(hold("crystal", "atom", 95.4)).toBe(95);
  });

  it("gives no Impact to a style that doesn't offer it", () => {
    for (const { type, settings } of EFFECT_SETTINGS.nukeExplosion.styles) {
      const attrs = { ...boil, type, thickness: 4, density: 80, hold: 100 };
      const p = attributesToExplosionParams(
        attrs as Parameters<typeof attributesToExplosionParams>[0],
      );
      expect("hold" in p, type).toBe(settings.some((s) => s.key === "hold"));
    }
  });

  const pictures = NEW_EXPLOSION_STYLES.filter((type) =>
    effectStyle("nukeExplosion", type)!.settings.some(
      (s) => s.key === "pixelSize",
    ),
  );
  it.each(pictures)("gives %s exactly three numbers", (type) => {
    for (const nukeType of ["atom", "hydro", "mirvWarhead"] as const) {
      const p = attributesToExplosionParams({ ...boil, type, nukeType });
      const { knobs } = p as Extract<typeof p, { knobs: unknown }>;
      expect(knobs).toHaveLength(3);
      expect(knobs.every(Number.isFinite)).toBe(true);
    }
  });

  it("clamps shockwaveRing, and defaults what is missing", () => {
    const { nukeType, colors } = boil;
    const type = "shockwaveRing";
    const item = {
      type,
      nukeType,
      colors,
      size: 480,
      speed: 320,
      transitionSpeed: 0,
    } as const;
    const same = { type, transitionSpeed: 0, colors: expect.any(Array) };
    expect(attributesToExplosionParams(item)).toStrictEqual({
      ...same,
      maxRadius: 240,
      speed: 320,
      thickness: 4,
    });
    expect(
      attributesToExplosionParams({
        ...item,
        size: 5000,
        speed: -3,
        thickness: 99,
        transitionSpeed: "fast",
      }),
    ).toStrictEqual({ ...same, maxRadius: 300, speed: 1, thickness: 15 });
  });

  it("brings a colour change stored above 5 a second down to it", () => {
    const { nukeType, colors } = boil;
    const at = (type: (typeof NEW_EXPLOSION_STYLES)[number], speed: number) =>
      attributesToExplosionParams({
        ...{ type, nukeType, colors, size: 250, speed: 160 },
        ...{ thickness: 4, density: 300, transitionSpeed: speed },
      }).transitionSpeed;
    for (const type of [
      "shockwaveRing",
      "pixelsSlam",
      "pixelsSplit",
      "pixelsSurge",
    ] as const) {
      expect(at(type, 10)).toBe(5);
      expect(at(type, -10)).toBe(-5);
      expect(at(type, 4.5)).toBe(4.5);
    }
  });

  it("keeps a shockwaveRing warhead small, whatever the item says", () => {
    const { colors } = boil;
    const type = "shockwaveRing";
    const nukeType = "mirvWarhead";
    const at = (value: unknown) => {
      const p = attributesToExplosionParams({
        ...{ type, nukeType, colors, transitionSpeed: 0 },
        ...{ size: value, speed: value, thickness: value },
      } as Parameters<typeof attributesToExplosionParams>[0]);
      const { maxRadius, speed, thickness } = p as Extract<
        typeof p,
        { thickness: number }
      >;
      return { maxRadius, speed, thickness };
    };
    expect(at(1)).toEqual({ maxRadius: 24, speed: 90, thickness: 1.6 });
    expect(at(undefined)).toEqual({ maxRadius: 32, speed: 120, thickness: 2 });
    expect(at(1e9)).toEqual({ maxRadius: 48, speed: 180, thickness: 3 });
  });

  it("clamps sparklesStars, and defaults what is missing", () => {
    const { nukeType, colors } = boil;
    const type = "sparklesStars";
    const same = { type, colors: expect.any(Array) };
    const item = { type, nukeType, colors, size: 300, speed: 200 } as const;
    // A setting it doesn't have, like thickness, isn't passed on.
    const more = { transitionSpeed: 0.5, density: 100, thickness: 9 };
    expect(attributesToExplosionParams({ ...item, ...more })).toStrictEqual({
      ...same,
      maxRadius: 150,
      speed: 200,
      transitionSpeed: 0.5,
      density: 100,
      starArm: 6,
    });
    const at = (value: unknown) =>
      attributesToExplosionParams({
        ...item,
        size: value,
        speed: value,
        transitionSpeed: value,
        density: value,
        starArm: value,
      });
    const [maxRadius, speed, transitionSpeed] = [100, 110, 0];
    expect(at(-9)).toStrictEqual({
      ...same,
      ...{ maxRadius, speed, transitionSpeed, density: 32, starArm: 4 },
    });
    expect(at(1e9)).toStrictEqual({
      ...same,
      ...{ maxRadius: 190, speed: 250, transitionSpeed: 1 },
      ...{ density: 136, starArm: 8 },
    });
    expect(at("lots")).toStrictEqual({
      ...same,
      ...{ maxRadius: 125, speed: 160, transitionSpeed: 0 },
      ...{ density: 80, starArm: 6 },
    });
  });

  describe.each(["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const)(
    "%s",
    (type) => {
      const item = {
        nukeType: "atom" as const,
        colors: ["#ff0000"],
        size: 210,
        speed: 140,
        thickness: 6,
        transitionSpeed: -2,
        density: 300,
        dither: 0.5,
      };
      // Surge has no Impact.
      const hold = {
        pixelsSlam: { hold: 120 },
        pixelsSplit: { hold: 0 },
        pixelsSurge: {},
      }[type];

      it("reads its settings", () => {
        expect(attributesToExplosionParams({ ...item, type })).toStrictEqual({
          type,
          colors: [[1, 0, 0]],
          maxRadius: 105,
          speed: 140,
          thickness: 6,
          transitionSpeed: -2,
          density: 300,
          dither: 0.5,
          ...hold,
        });
      });

      it("clamps bad values, and defaults what is missing", () => {
        expect(
          attributesToExplosionParams({
            ...item,
            type,
            size: 5000,
            speed: -3,
            thickness: 99,
            transitionSpeed: "fast",
            density: 0,
            dither: 7,
          }),
        ).toStrictEqual({
          type,
          colors: [[1, 0, 0]],
          maxRadius: 300,
          speed: 1,
          thickness: 12,
          density: 50,
          transitionSpeed: 0,
          dither: 1.5,
          ...hold,
        });
        const { nukeType, colors, size, speed, transitionSpeed } = item;
        const least = { nukeType, colors, size, speed, transitionSpeed };
        expect(attributesToExplosionParams({ ...least, type })).toMatchObject({
          thickness: 4,
          density: 300,
          dither: 1,
        });
      });
    },
  );

  it("puts the three knobs in list order", () => {
    expect(
      attributesToExplosionParams({
        ...boil,
        burnout: 2,
        lobes: 5,
        overlap: 1.2,
        pixelSize: 4,
      }),
    ).toMatchObject({ knobs: [5, 1.2, 2], pixelSize: 4 });
  });

  it("clamps to the range for the bomb, and defaults what is not a number", () => {
    expect(
      attributesToExplosionParams({
        ...boil,
        size: 9999,
        speed: -5,
        transitionSpeed: "fast",
        lobes: 4.6,
        overlap: 0,
        burnout: null,
        pixelSize: 40,
      }),
    ).toMatchObject({
      maxRadius: 100,
      speed: 83,
      transitionSpeed: 0,
      knobs: [5, 0.7, 1.69],
      pixelSize: 6,
    });
  });

  it("uses the default for a setting the bomb does not offer", () => {
    expect(
      attributesToExplosionParams({
        ...boil,
        nukeType: "mirvWarhead",
        size: "big",
        lobes: 4,
        overlap: 1.4,
        burnout: 2,
        pixelSize: 6,
      }),
    ).toMatchObject({ maxRadius: 18, knobs: [8, 1, 2], pixelSize: 1 });
  });
});
