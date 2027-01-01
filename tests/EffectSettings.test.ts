import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { Config } from "@openfront/engine-lib/configuration/Config";
import {
  type EffectType,
  NukeExplosionAttributesSchema,
} from "@openfront/shared/CosmeticSchemas";
import {
  checkEffectAttributes,
  EFFECT_SETTINGS,
  effectStyle,
  FINE_STYLES,
  isKnobStyle,
  isNewExplosionStyle,
  NEW_EXPLOSION_STYLES,
  offersBomb,
  perBomb,
  readSetting,
} from "@openfront/shared/EffectSettings";
import { describe, expect, test } from "vitest";

const BOMBS = ["atom", "hydro", "mirvWarhead"] as const;
type Bomb = (typeof BOMBS)[number];

const everyStyle = Object.entries(EFFECT_SETTINGS).flatMap(
  ([effectType, kind]) =>
    kind.styles.map(
      (style) =>
        [`${effectType} ${style.type}`, effectType, style.type] as const,
    ),
);

/** An effect's attributes with every setting offered at its default. */
function defaults(
  effectType: EffectType,
  type: string,
  bomb: Bomb = "atom",
): Record<string, unknown> {
  const style = effectStyle(effectType, type)!;
  const out: Record<string, unknown> = { type, colors: ["#ff0000"] };
  if (EFFECT_SETTINGS[effectType].needsBomb) out.nukeType = bomb;
  for (const s of style.settings) {
    if (s.bombs && !s.bombs.includes(bomb)) continue;
    out[s.key] = perBomb(s.default, bomb);
  }
  return out;
}

const boil = defaults("nukeExplosion", "boil");
/** The styles that were on sale before the others, and can't be made now. */
const OLD = ["shockwave", "sparkles", "embers"] as const;
const PIXELS = ["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const;
/** The new styles with a pixel size and three settings of their own. */
const PICTURES = NEW_EXPLOSION_STYLES.filter((type) =>
  effectStyle("nukeExplosion", type)!.settings.some(
    (s) => s.key === "pixelSize",
  ),
);
const check = (attributes: unknown, stored?: Record<string, unknown>) =>
  checkEffectAttributes("nukeExplosion", attributes, stored);
const refused = (error: string) => ({ ok: false, error });

describe("EFFECT_SETTINGS", () => {
  test("lists the 25 explosion styles", () => {
    const types = EFFECT_SETTINGS.nukeExplosion.styles.map((s) => s.type);
    expect(types).toEqual([...OLD, ...NEW_EXPLOSION_STYLES]);
    expect(types).toHaveLength(25);
    // The three Pixels sit together in every list.
    expect(types.slice(5, 8)).toEqual(PIXELS);
  });

  test("retires the three old styles, and names the new ones after them", () => {
    const styles = EFFECT_SETTINGS.nukeExplosion.styles;
    expect(styles.slice(0, 6).map((s) => [s.type, s.label])).toEqual([
      ["shockwave", "Shockwave (old)"],
      ["sparkles", "Sparkles (old)"],
      ["embers", "Embers (old)"],
      ["shockwaveRing", "Shockwave"],
      ["sparklesStars", "Sparkles"],
      ["pixelsSlam", "Pixels slam"],
    ]);
    const retired = Object.values(EFFECT_SETTINGS)
      .flatMap((kind) => kind.styles)
      .filter((s) => s.retired);
    expect(retired.map((s) => s.type)).toEqual(OLD);
    expect(new Set(styles.map((s) => s.label)).size).toBe(25);
  });

  test("limits only Sparkles and Fireworks willow to some bombs", () => {
    const limited = Object.values(EFFECT_SETTINGS)
      .flatMap((kind) => kind.styles)
      .filter((s) => s.bombs);
    expect(limited.map((s) => [s.type, s.bombs])).toEqual([
      ["sparklesStars", ["atom", "hydro"]],
      ["fireworksWillow", ["atom", "hydro"]],
    ]);
  });

  // The most the debug panel's editor and OpenDash's gave before this list.
  test("keeps the settings and ranges the old styles were made with", () => {
    const list = (type: string) =>
      effectStyle("nukeExplosion", type)!.settings.map((s) => [
        s.key,
        s.min,
        s.max,
      ]);
    const ring = [
      ["size", 10, 800],
      ["speed", 1, 1000],
      ["thickness", 0.1, 40],
      ["transitionSpeed", -10, 10],
    ];
    expect(list("shockwave")).toEqual(ring);
    expect(list("sparkles")).toEqual([...ring, ["density", 1, 2000]]);
    expect(list("embers")).toEqual([...ring, ["density", 1, 2000]]);
  });

  test("gives the three Pixels the same settings", () => {
    const [slam, split, surge] = PIXELS.map(
      (type) => effectStyle("nukeExplosion", type)!.settings,
    );
    expect(slam.map((s) => s.key)).toEqual([
      "size",
      "speed",
      "thickness",
      "transitionSpeed",
      "density",
      "dither",
      "hold",
    ]);
    // Only Surge has no Impact, which comes last.
    expect(surge).toEqual(slam.slice(0, -1));
    expect(split.slice(0, -1)).toEqual(surge);
  });

  test("offers Impact on the styles with a pose to hold", () => {
    const offered = EFFECT_SETTINGS.nukeExplosion.styles.flatMap((s) =>
      s.settings
        .filter((x) => x.key === "hold")
        .map((x) => [s.type, BOMBS.map((b) => perBomb(x.default, b))]),
    );
    expect(Object.fromEntries(offered)).toEqual({
      pixelsSlam: [120, 120, 80],
      crystal: [120, 120, 80],
      pixelsSplit: [0, 0, 0],
      boil: [0, 0, 0],
      shatter: [0, 0, 0],
      crust: [0, 0, 0],
      thunder: [0, 0, 0],
      claw: [0, 0, 0],
      mushroom: [0, 0, 0],
      skull: [0, 0, 0],
      circuit: [0, 0, 0],
      bloom: [0, 0, 0],
    });
    for (const [type] of offered) {
      const { settings } = effectStyle("nukeExplosion", type as string)!;
      const last = settings[settings.length - 1];
      expect(last).toMatchObject({
        key: "hold",
        label: "Impact hold (ms)",
        help: "How long the opening shape holds. 0 skips the hold. The total time stays the same.",
        min: 0,
        max: 200,
        step: 10,
        integer: true,
        optional: true,
      });
      expect(last).not.toHaveProperty("bombs");
    }
  });

  test("says what size, speed and colour change do, where it is true", () => {
    const help = (type: string, key: string) =>
      effectStyle("nukeExplosion", type)!.settings.find((s) => s.key === key)!
        .help;
    for (const type of NEW_EXPLOSION_STYLES) {
      expect(help(type, "speed")).toBe(
        "Higher values make the blast shorter. It lasts from 0.1 to 15 seconds.",
      );
      // The others can be wider than the damage area.
      expect(help(type, "size")).toBe(
        PICTURES.includes(type)
          ? "How wide the blast gets. At most, it fills the damage area."
          : "How wide the effect gets.",
      );
      // Sparkles takes no negative numbers.
      expect(help(type, "transitionSpeed")).toBe(
        type === "sparklesStars"
          ? "How fast it moves through your colours. 0 keeps them still."
          : "0 keeps the colours still. Negative values reverse the order.",
      );
    }
    for (const type of OLD) {
      expect(help(type, "size")).toBe("How wide the effect gets.");
      expect(help(type, "speed")).toMatch(/^How fast it plays\./);
      expect(help(type, "transitionSpeed")).toMatch(/^How fast it moves/);
    }
    expect(help("boil", "lobes")).toBe("Number of bulges in the fireball.");
  });

  test("says what each trail and sprite style does", () => {
    const abouts = (effectType: EffectType) =>
      EFFECT_SETTINGS[effectType].styles.map((s) => s.about);
    const trail = [
      "Bands of colour move along the trail.",
      "The whole trail changes colour.",
    ];
    expect(abouts("transportShipTrail")).toEqual(trail);
    expect(abouts("nukeTrail")).toEqual([
      ...trail,
      "Strands twist around the flight path.",
    ]);
    for (const [effectType, thing] of [
      ["structures", "building"],
      ["warship", "warship"],
      ["train", "train"],
      ["railroad", "stretch of track"],
    ] as const)
      expect(abouts(effectType)).toEqual([
        `Bands slide across the ${thing}.`,
        `The whole ${thing} changes colour.`,
      ]);
  });

  test("checks Impact, and drops it where it isn't offered", () => {
    expect(check({ ...boil, hold: 200 })).toEqual({
      ok: true,
      attributes: { ...boil, hold: 200 },
    });
    expect(check({ ...boil, hold: undefined }).ok).toBe(true);
    expect(check({ ...boil, hold: 210 })).toEqual(
      refused("Impact hold (ms) must be between 0 and 200"),
    );
    expect(check({ ...boil, hold: 12.5 })).toEqual(
      refused("Impact hold (ms) must be a whole number"),
    );
    for (const type of [...OLD, "whorl", "sparklesStars"]) {
      const item = defaults("nukeExplosion", type);
      expect(item).not.toHaveProperty("hold");
      expect(check({ ...item, hold: 999 }, item)).toEqual({
        ok: true,
        attributes: item,
      });
    }
  });

  test("changes colours at most 5 a second, or two colours could flash too fast", () => {
    const range = (type: string) => {
      const { settings } = effectStyle("nukeExplosion", type)!;
      const { min, max } = settings.find((s) => s.key === "transitionSpeed")!;
      return [min, max];
    };
    for (const type of ["shockwaveRing", ...PIXELS])
      expect(range(type)).toEqual([-5, 5]);
    for (const type of OLD) expect(range(type)).toEqual([-10, 10]);
  });

  test("gives Shockwave's warhead a small ring, and leaves the bigger bombs", () => {
    const list = (type: string, bomb: Bomb) =>
      effectStyle("nukeExplosion", type)!.settings.map((s) => [
        s.key,
        ...[s.min, s.default, s.max].map((v) => perBomb(v, bomb)),
      ]);
    expect(list("shockwaveRing", "mirvWarhead")).toEqual([
      ["size", 48, 64, 96],
      ["speed", 90, 120, 180],
      ["thickness", 1.6, 2, 3],
      ["transitionSpeed", -5, 0, 5],
    ]);
    for (const [bomb, size, speed] of [
      ["atom", 210, 140],
      ["hydro", 480, 320],
    ] as const) {
      expect(list("shockwaveRing", bomb)).toEqual([
        ["size", 10, size, 600],
        ["speed", 1, speed, 400],
        ["thickness", 0.1, 4, 15],
        ["transitionSpeed", -5, 0, 5],
      ]);
    }
    const ring = defaults("nukeExplosion", "shockwaveRing", "mirvWarhead");
    expect(check({ ...ring, size: 210 })).toEqual(
      refused("Diameter (tiles) must be between 48 and 96"),
    );
  });

  test("starts Shatter and Spill warheads deeper than the bigger bombs", () => {
    const start = (type: string, key: string) =>
      effectStyle("nukeExplosion", type)!.settings.find((s) => s.key === key)!
        .default;
    const big = (value: number) => ({ atom: value, hydro: value });
    expect(start("shatter", "depth")).toEqual({
      ...big(0.46),
      mirvWarhead: 0.6,
    });
    expect(start("spill", "hollowing")).toEqual({
      ...big(1.04),
      mirvWarhead: 0.7,
    });
  });

  test("offers only the block sizes and spreads Pixels can show", () => {
    const pick = (type: string, key: string) => {
      const s = effectStyle("nukeExplosion", type)!.settings.find(
        (s) => s.key === key,
      )!;
      return BOMBS.map((b) => [perBomb(s.min, b), perBomb(s.max, b), s.step]);
    };
    for (const type of PIXELS) {
      expect(pick(type, "thickness")).toEqual(Array(3).fill([2, 12, 0.1]));
      expect(pick(type, "density")).toEqual([
        [50, 400, 10],
        [50, 400, 10],
        [50, 100, 10],
      ]);
    }
  });

  test("offers Whorl's ribbon a curl and a width, and no number of arms", () => {
    const style = effectStyle("nukeExplosion", "whorl")!;
    expect(style.about).toBe(
      "One ribbon that spirals outwards, then burns away from the middle.",
    );
    expect(style.settings.map((s) => s.key)).toEqual([
      "size",
      "speed",
      "transitionSpeed",
      "pixelSize",
      "curl",
      "armThickness",
    ]);
    const [curl, width] = style.settings.slice(-2);
    expect(curl).toMatchObject({
      label: "Curl",
      help: "How tightly the ribbon winds.",
      ...{ min: 0, max: 4, step: 0.05, default: 2.18 },
    });
    expect(curl).not.toHaveProperty("bombs");
    expect(width).toMatchObject({
      label: "Ribbon width",
      help: "How wide the ribbon is.",
      ...{ min: 0.15, max: 0.5, step: 0.01, default: 0.32 },
      bombs: ["atom", "hydro"],
    });
    // The game takes an item that still has a number of them. BlastStyles.test.ts
    // checks that it draws the same.
    const own = defaults("nukeExplosion", "whorl");
    for (const arms of [3, 4, 5, 99])
      expect(
        NukeExplosionAttributesSchema.parse({ ...own, arms }),
      ).toMatchObject(own);
    // It can't be saved again with one.
    expect(check({ ...own, arms: 5 }, own)).toEqual(
      refused('Unknown setting "arms"'),
    );
  });

  test("offers Shatter a fit and a bevel, and no number of plates", () => {
    const style = effectStyle("nukeExplosion", "shatter")!;
    expect(style.about).toBe(
      "A bright pane that cracks into uneven pieces, which slide apart.",
    );
    expect(style.settings.map((s) => s.key)).toEqual([
      "size",
      "speed",
      "transitionSpeed",
      "pixelSize",
      "plateWidth",
      "depth",
      "hold",
    ]);
    const [width, depth] = style.settings.slice(-3);
    expect(width).toEqual({
      key: "plateWidth",
      label: "Plate width",
      help: "How closely the pieces fit. Higher closes the gaps.",
      ...{ min: 0.25, max: 0.48, step: 0.01, default: 0.39 },
      optional: true,
      bombs: ["atom", "hydro"],
    });
    expect(depth).toEqual({
      key: "depth",
      label: "Bevel depth",
      help: "How deep the cut edges of the pieces look.",
      ...{ min: 0.25, max: 0.7, step: 0.01, optional: true },
      default: { atom: 0.46, hydro: 0.46, mirvWarhead: 0.6 },
    });
    // The game takes an item that still has a number of them. BlastStyles.test.ts
    // checks that it draws the same.
    const own = defaults("nukeExplosion", "shatter");
    for (const plates of [5, 8, 12, 99]) {
      expect(
        NukeExplosionAttributesSchema.parse({ ...own, plates }),
      ).toMatchObject(own);
      // It can't be saved again with one.
      expect(check({ ...own, plates }, own)).toEqual(
        refused('Unknown setting "plates"'),
      );
    }
  });

  test("offers no twelve of the same, which could be misread", () => {
    const count = (type: string, key: string) =>
      effectStyle("nukeExplosion", type)!.settings.find((s) => s.key === key);
    // Petals or points. What Bloom's other layers get is in BlastStyles.test.ts.
    expect(count("bloom", "petals")).toMatchObject({
      min: 7,
      max: { atom: 11, hydro: 11, mirvWarhead: 8 },
      default: 8,
    });
    expect(count("spill", "peaks")).toMatchObject({ min: 4, max: 11 });
  });

  test("offers Thunder a jagged edge and a thickness, and no number of bolts", () => {
    const style = effectStyle("nukeExplosion", "thunder")!;
    expect(style.about).toBe(
      "A crackling ring of lightning that bursts outwards.",
    );
    expect(style.settings.map((s) => s.key)).toEqual([
      "size",
      "speed",
      "transitionSpeed",
      "pixelSize",
      "bend",
      "boltThickness",
      "hold",
    ]);
    const [bend, thickness] = style.settings.slice(-3);
    // With less it looks like Shockwave.
    expect(bend).toMatchObject({
      label: "Bend",
      help: "How jagged the lightning is.",
      ...{ min: 0.15, max: 0.4, step: 0.01, default: 0.4 },
    });
    expect(thickness).toMatchObject({
      label: "Thickness",
      help: "How thick the lightning is.",
      ...{ min: 0.06, max: 0.2, step: 0.005, default: 0.114 },
    });
    const own = defaults("nukeExplosion", "thunder");
    for (const bend of [0.15, 0.2, 0.4])
      expect(check({ ...own, bend })).toMatchObject({ ok: true });
    for (const bend of [-0.01, 0, 0.14, 0.41, 0.8]) {
      expect(check({ ...own, bend })).toEqual(
        refused("Bend must be between 0.15 and 0.4"),
      );
      // The game still takes a stored one.
      expect(
        NukeExplosionAttributesSchema.parse({ ...own, bend }),
      ).toMatchObject({ bend });
    }
    // An item that still has a number of them is fine, and loses it.
    for (const branches of [4, 7, 99])
      expect(check({ ...own, branches }, own)).toEqual({
        ok: true,
        attributes: own,
      });
    // Willow's branches are another setting.
    expect(
      effectStyle("nukeExplosion", "fireworksWillow")!.settings.map(
        (s) => s.key,
      ),
    ).toContain("branches");
  });

  test("knows the styles with a pixel size and settings of their own", () => {
    const { styles } = EFFECT_SETTINGS.nukeExplosion;
    const pixelled = styles.filter((s) =>
      s.settings.some((x) => x.key === "pixelSize"),
    );
    expect(pixelled).toHaveLength(17);
    for (const style of styles)
      expect(isKnobStyle(style.type), style.type).toBe(
        pixelled.includes(style),
      );
    for (const type of ["", "nope", "toString"])
      expect(isKnobStyle(type)).toBe(false);
  });

  test("names the settings by what they do", () => {
    const label = (type: string, key: string) =>
      effectStyle("nukeExplosion", type)!.settings.find((s) => s.key === key)!
        .label;
    for (const { type } of EFFECT_SETTINGS.nukeExplosion.styles) {
      expect(label(type, "size")).toBe("Diameter (tiles)");
      expect(label(type, "speed")).toBe("Playback speed");
    }
    // The old ring really is that many tiles thick.
    expect(label("shockwave", "thickness")).toBe("Thickness");
    expect(label("shockwaveRing", "thickness")).toBe("Ring weight");
    for (const type of PIXELS)
      expect(label(type, "density")).toBe("Spread density");
    expect(label("whorl", "armThickness")).toBe("Ribbon width");
    expect(label("spill", "droplets")).toBe("Drop size");
    expect(label("crust", "plateCount")).toBe("Crack density");
    // An error names the setting, so no two of a style may share a name.
    for (const [, effectType, type] of everyStyle) {
      const labels = effectStyle(effectType as EffectType, type)!.settings.map(
        (s) => s.label,
      );
      expect(new Set(labels).size, type).toBe(labels.length);
    }
  });

  test.each(everyStyle)(
    "%s starts inside its ranges, and the game draws exactly that",
    (_, effectType, type) => {
      for (const s of effectStyle(effectType as EffectType, type)!.settings) {
        for (const bomb of BOMBS) {
          const start = perBomb(s.default, bomb);
          expect(start, s.key).toBeGreaterThanOrEqual(perBomb(s.min, bomb));
          expect(start, s.key).toBeLessThanOrEqual(perBomb(s.max, bomb));
          expect(readSetting(s, start, bomb), s.key).toBe(start);
        }
      }
    },
  );

  test.each(PIXELS)("starts %s from its usual look", (type) => {
    const { settings } = effectStyle("nukeExplosion", type)!;
    const start = (bomb: Bomb) =>
      Object.fromEntries(
        settings.map((s) => [s.key, perBomb(s.default, bomb)]),
      );
    const same = { transitionSpeed: 0, dither: 1 };
    // Surge has no Impact.
    const hold = (ms: number) =>
      ({
        pixelsSlam: { hold: ms },
        pixelsSplit: { hold: 0 },
        pixelsSurge: {},
      })[type];
    expect(start("atom")).toEqual({
      ...same,
      ...hold(120),
      size: 210,
      speed: 140,
      thickness: 4,
      density: 300,
    });
    expect(start("hydro")).toEqual({
      ...same,
      ...hold(120),
      size: 250,
      speed: 160,
      thickness: 7,
      density: 300,
    });
    expect(start("mirvWarhead")).toEqual({
      ...same,
      ...hold(80),
      size: 80,
      speed: 100,
      thickness: 3,
      density: 80,
    });
  });

  test("gives the new Sparkles its own settings", () => {
    const { settings } = effectStyle("nukeExplosion", "sparklesStars")!;
    const list = (bomb: Bomb) =>
      settings.map((s) => [
        s.key,
        ...[s.min, s.default, s.max].map((v) => perBomb(v, bomb)),
      ]);
    expect(list("atom")).toEqual([
      ["size", 80, 210, 290],
      ["speed", 90, 140, 210],
      ["density", 24, 72, 112],
      ["starArm", 3, 5, 7],
      ["transitionSpeed", 0, 0, 1],
    ]);
    expect(list("hydro")).toEqual([
      ["size", 200, 250, 380],
      ["speed", 110, 160, 250],
      ["density", 32, 80, 136],
      ["starArm", 4, 6, 8],
      ["transitionSpeed", 0, 0, 1],
    ]);
    const stars = defaults("nukeExplosion", "sparklesStars");
    expect(check({ ...stars, starArm: undefined }).ok).toBe(true);
    expect(check({ ...stars, starArm: 4.5 })).toEqual(
      refused("Star size must be a whole number"),
    );
    expect(check({ ...stars, density: 300 })).toEqual(
      refused("Amount must be between 24 and 112"),
    );
  });

  test("gives Pixels the usual ranges for size and speed", () => {
    const list = (type: string) =>
      effectStyle("nukeExplosion", type)!.settings.filter((s) =>
        ["size", "speed"].includes(s.key),
      );
    const range = ({ key, min, max, step }: (typeof pixels)[number]) => ({
      key,
      min,
      max,
      step,
    });
    const pixels = list("pixelsSlam");
    expect(pixels.map(range)).toEqual([
      { key: "size", min: 10, max: 600, step: 1 },
      { key: "speed", min: 1, max: 400, step: 1 },
    ]);
    for (const type of OLD) {
      expect(defaults("nukeExplosion", type, "mirvWarhead")).toMatchObject({
        size: 210,
        speed: 140,
        thickness: 4,
      });
      expect(defaults("nukeExplosion", type, "hydro")).toMatchObject({
        size: 480,
        speed: 320,
        thickness: 4,
      });
    }
  });

  test("tells the new explosion styles from the three old ones", () => {
    for (const type of NEW_EXPLOSION_STYLES) {
      expect(isNewExplosionStyle({ type })).toBe(true);
    }
    for (const type of OLD) {
      expect(isNewExplosionStyle({ type })).toBe(false);
    }
  });

  test("offers the styles today's editors offer for the other effects", () => {
    const types = (t: EffectType) =>
      EFFECT_SETTINGS[t].styles.map((s) => s.type);
    expect(types("nukeTrail")).toEqual(["gradient", "transition", "spiral"]);
    for (const t of [
      "transportShipTrail",
      "structures",
      "warship",
      "train",
      "railroad",
    ] as const) {
      expect(types(t)).toEqual(["gradient", "transition"]);
    }
  });

  test.each(everyStyle)(
    "%s defaults pass its own check for every bomb",
    (_, effectType, type) => {
      const t = effectType as EffectType;
      for (const bomb of BOMBS) {
        if (!offersBomb(effectStyle(t, type)!, bomb)) continue;
        const attributes = defaults(t, type, bomb);
        // Stored, since a retired style can't be new.
        expect(checkEffectAttributes(t, attributes, { type })).toEqual({
          ok: true,
          attributes,
        });
      }
    },
  );

  // Pixels' loose blocks do; its shader keeps the solid part inside.
  test("new styles other than Pixels never exceed the damage area", () => {
    const config = new Config({} as never, false);
    const units = {
      atom: UnitType.AtomBomb,
      hydro: UnitType.HydrogenBomb,
      mirvWarhead: UnitType.MIRVWarhead,
    };
    for (const type of PICTURES) {
      const size = effectStyle("nukeExplosion", type)!.settings.find(
        (s) => s.key === "size",
      )!;
      for (const bomb of BOMBS) {
        const width = 2 * config.nukeMagnitudes(units[bomb]).outer;
        expect(perBomb(size.max, bomb)).toBe(width);
        expect(perBomb(size.default, bomb)).toBe(width);
        expect(perBomb(size.min, bomb)).toBe(Math.round(width * 0.4));
      }
    }
  });

  test("works out speed from each style's life", () => {
    const speed = effectStyle("nukeExplosion", "mushroom")!.settings.find(
      (s) => s.key === "speed",
    )!;
    // round(60 / 1.04), round(200 / 1.47), round(36 / 0.44)
    expect(speed.default).toEqual({ atom: 58, hydro: 136, mirvWarhead: 82 });
    expect(speed.min).toEqual({ atom: 29, hydro: 68, mirvWarhead: 41 });
    expect(speed.max).toEqual({ atom: 116, hydro: 272, mirvWarhead: 164 });
  });

  test("keeps the pixels of a new style small enough to make out", () => {
    for (const type of PICTURES) {
      const settings = effectStyle("nukeExplosion", type)!.settings;
      const max = (key: string, bomb: Bomb) =>
        perBomb(settings.find((s) => s.key === key)!.max, bomb);
      for (const bomb of ["atom", "hydro"] as const) {
        const across = max("size", bomb) / max("pixelSize", bomb);
        // A face or a thin line needs more of them than a cloud does.
        expect(across).toBeGreaterThanOrEqual(type in FINE_STYLES ? 30 : 20);
      }
    }
  });
});

test("stops short on a warhead where hardly anything would be left", () => {
  const end = (type: string, key: string, at: "min" | "max", bomb: Bomb) =>
    perBomb(
      effectStyle("nukeExplosion", type)!.settings.find((s) => s.key === key)![
        at
      ],
      bomb,
    );
  // A splash that is empty halfway through, and slashes thinner than a pixel.
  expect(end("spill", "hollowing", "max", "atom")).toBe(1.6);
  expect(end("spill", "hollowing", "max", "mirvWarhead")).toBe(1.3);
  expect(end("claw", "cutThickness", "min", "hydro")).toBe(0.06);
  expect(end("claw", "cutThickness", "min", "mirvWarhead")).toBe(0.08);
});

describe("checkEffectAttributes", () => {
  test.each(OLD)("the last editor's extremes still pass on %s", (type) => {
    const base = defaults("nukeExplosion", type);
    for (const [key, values] of [
      ["size", [10, 600]],
      ["speed", [1, 400]],
      ["thickness", [0.1, 15]],
      ["transitionSpeed", [-10, 10]],
      ["density", [1, 800]],
    ] as const) {
      for (const value of values) {
        expect(check({ ...base, [key]: value }, base).ok).toBe(true);
      }
    }
  });

  test("lets optional settings be left out, and leaves them out", () => {
    const attributes = {
      type: "boil",
      nukeType: "hydro",
      colors: ["#fff"],
      size: 200,
      speed: 167,
      transitionSpeed: 0,
    };
    expect(check(attributes)).toEqual({ ok: true, attributes });
  });

  test.each(["size", "speed", "transitionSpeed"])(
    "requires %s on a new style",
    (key) => {
      const attributes = { ...boil, [key]: undefined };
      expect(check(attributes).ok).toBe(false);
    },
  );

  test.each(PIXELS)("requires everything but dither on %s", (type) => {
    const base = defaults("nukeExplosion", type);
    for (const key of [
      "size",
      "speed",
      "thickness",
      "transitionSpeed",
      "density",
    ]) {
      expect(check({ ...base, [key]: undefined }).ok).toBe(false);
    }
    expect(check({ ...base, dither: undefined }).ok).toBe(true);
  });

  test("refuses an unknown setting", () => {
    expect(check({ ...boil, sparkle: 1 })).toEqual(
      refused('Unknown setting "sparkle"'),
    );
  });

  test("refuses out of range", () => {
    expect(check({ ...boil, lobes: 11 })).toEqual(
      refused("Lobes must be between 4 and 10"),
    );
  });

  test("refuses a value that is not a number, or is missing", () => {
    const error = "Diameter (tiles) must be between 24 and 60";
    expect(check({ ...boil, size: "60" })).toEqual(refused(error));
    expect(check({ ...boil, size: NaN })).toEqual(refused(error));
    expect(check({ ...boil, size: undefined })).toEqual(refused(error));
  });

  test("refuses a fraction of a whole setting, but not one off the step", () => {
    expect(check({ ...boil, lobes: 8.5 })).toEqual(
      refused("Lobes must be a whole number"),
    );
    expect(check({ ...defaults("nukeExplosion", "claw"), cuts: 2 }).ok).toBe(
      true,
    );
    expect(check({ ...boil, overlap: 0.723 }).ok).toBe(true);
  });

  test("drops another style's leftovers", () => {
    expect(check({ ...boil, density: 5 })).toEqual({
      ok: true,
      attributes: boil,
    });
  });

  test("drops settings the chosen bomb does not have", () => {
    const warhead = defaults("nukeExplosion", "boil", "mirvWarhead");
    expect(warhead).not.toHaveProperty("lobes");
    expect(check({ ...warhead, lobes: 99, pixelSize: 2 })).toEqual({
      ok: true,
      attributes: warhead,
    });
  });

  test.each([
    [undefined, "Add at least one colour"],
    [[], "Add at least one colour"],
    ["#fff", "Colours must be a list of colours"],
    [["#fff", ""], "Colours must be a list of colours"],
    [["#fff", 3], "Colours must be a list of colours"],
    [["a", "b", "c", "d", "e"], "At most 4 colours"],
  ])("refuses colours %j", (colors, error) => {
    expect(check({ ...boil, colors })).toEqual(refused(error));
  });

  test("refuses a colour list with gaps", () => {
    const colors = ["#fff"];
    colors.length = 2;
    expect(check({ ...boil, colors })).toEqual(
      refused("Colours must be a list of colours"),
    );
  });

  test("keeps a stored number outside its limits while it is unchanged", () => {
    const stored = { ...defaults("nukeExplosion", "shockwave"), size: 900 };
    const edited = { ...stored, colors: ["#00ff00"] };
    expect(check(stored, stored)).toEqual({ ok: true, attributes: stored });
    expect(check(edited, stored)).toEqual({ ok: true, attributes: edited });

    const range = refused("Diameter (tiles) must be between 10 and 800");
    expect(check(stored, { ...stored, size: 90 })).toEqual(range);
    expect(check({ ...stored, size: 901 }, stored)).toEqual(range);
    // Another bomb has limits of its own.
    expect(check({ ...stored, nukeType: "hydro" }, stored)).toEqual(range);
    // Another style starts afresh.
    expect(check({ ...boil, size: 900 }, stored).ok).toBe(false);
    for (const size of [NaN, Infinity, "900"]) {
      expect(check({ ...stored, size }, { ...stored, size })).toEqual(range);
    }
  });

  test("allows eight colours away from explosions, and any text", () => {
    const trail = defaults("nukeTrail", "gradient");
    const colors = Array<string>(8).fill("not a colour");
    expect(checkEffectAttributes("nukeTrail", { ...trail, colors }).ok).toBe(
      true,
    );
    expect(
      checkEffectAttributes("nukeTrail", {
        ...trail,
        colors: [...colors, "#fff"],
      }),
    ).toEqual(refused("At most 8 colours"));
  });

  test("refuses a missing or unknown bomb", () => {
    const error = "Choose a bomb: atom, hydro or mirvWarhead";
    expect(check({ ...boil, nukeType: undefined })).toEqual(refused(error));
    expect(check({ ...boil, nukeType: "hydrogen" })).toEqual(refused(error));
  });

  test("refuses an unknown style or effect type, and non-objects", () => {
    expect(check({ ...boil, type: "pixels" })).toEqual(
      refused('Unknown style "pixels"'),
    );
    expect(checkEffectAttributes("flag" as EffectType, boil)).toEqual(
      refused('Unknown effect type "flag"'),
    );
    for (const value of [null, [], "boil"]) {
      expect(check(value)).toEqual(refused("Attributes must be an object"));
    }
  });

  test("refuses a style or effect type that is not text, without throwing", () => {
    for (const type of [{ toString: 1 }, ["boil"], 5, undefined]) {
      expect(check({ ...boil, type })).toEqual(refused("Unknown style"));
    }
    expect(
      checkEffectAttributes({ toString: 1 } as unknown as EffectType, boil),
    ).toEqual(refused("Unknown effect type"));
  });

  describe.each(OLD)("a retired style: %s", (type) => {
    const label = effectStyle("nukeExplosion", type)!.label;
    const no = refused(`${label} can't be used for a new effect`);

    test("is refused for a new effect", () => {
      for (const bomb of BOMBS) {
        expect(check(defaults("nukeExplosion", type, bomb))).toEqual(no);
      }
    });

    test("is refused for an effect stored with another style", () => {
      const slam = defaults("nukeExplosion", "pixelsSlam");
      expect(check({ ...slam, type }, slam)).toEqual(no);
    });

    test("stays valid and can be edited where it is stored", () => {
      for (const bomb of BOMBS) {
        const stored = defaults("nukeExplosion", type, bomb);
        expect(check(stored, stored)).toEqual({ ok: true, attributes: stored });
        const edited = { ...stored, colors: ["#00ff00"], size: 90 };
        expect(check(edited, stored)).toEqual({ ok: true, attributes: edited });
        const largest = { ...stored, size: 800, speed: 1000, thickness: 40 };
        expect(check(largest, stored)).toEqual({
          ok: true,
          attributes: largest,
        });
        expect(check({ ...stored, size: 801 }, stored)).toEqual(
          refused("Diameter (tiles) must be between 10 and 800"),
        );
      }
    });

    test("can be swapped for a new style", () => {
      const stored = defaults("nukeExplosion", type);
      expect(check(boil, stored)).toEqual({ ok: true, attributes: boil });
    });
  });

  test.each([
    ["sparklesStars", "Sparkles"],
    ["fireworksWillow", "Fireworks willow"],
  ])("refuses a bomb %s isn't for", (type, label) => {
    for (const bomb of ["atom", "hydro"] as const) {
      const item = defaults("nukeExplosion", type, bomb);
      expect(check(item)).toEqual({ ok: true, attributes: item });
    }
    const error = refused(`${label} is only for atom and hydro`);
    const warhead = defaults("nukeExplosion", type, "mirvWarhead");
    expect(check(warhead)).toEqual(error);
    expect(check(warhead, warhead)).toEqual(error);
  });

  test("has no classic setting any more", () => {
    expect(JSON.stringify(EFFECT_SETTINGS)).not.toMatch(/classic/i);
    for (const type of ["shockwave", "shockwaveRing"]) {
      const item = defaults("nukeExplosion", type);
      expect(check({ ...item, classic: true }, item)).toEqual(
        refused('Unknown setting "classic"'),
      );
    }
    const old = defaults("nukeExplosion", "embers");
    expect(
      NukeExplosionAttributesSchema.parse({ ...old, classic: true }),
    ).toEqual(old);
  });
});

test("the JSON copy is current", async () => {
  await expect(
    `${JSON.stringify({ version: 1, effects: EFFECT_SETTINGS }, null, 2)}\n`,
  ).toMatchFileSnapshot("../packages/shared/effect-settings.json");
});
