import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { NukeExplosionAttributesSchema } from "@openfront/shared/CosmeticSchemas";
import {
  BADGE_LOOKS,
  BOAT_SPRITES,
  BOAT_WAKES_LIVE,
  BUILDING_LOOKS_LIVE,
  checkEffectAttributes,
  DRAWN_BUILDING_LOOKS,
  EFFECT_SETTINGS,
  effectStyle,
  type EffectType,
  FINE_STYLES,
  isBadgeLook,
  isBuildingLook,
  isDrawnBuildingLook,
  isKnobStyle,
  isNewExplosionStyle,
  isNukeTrailStyle,
  isWakeStyle,
  maxColorsOf,
  NEW_EXPLOSION_STYLES,
  NUKE_SPRITES,
  NUKE_TRAIL_STYLES,
  NUKE_TRAILS_LIVE,
  offersBomb,
  perBomb,
  readSetting,
  type SpriteAttributes,
  SPRITES_LIVE,
  WAKE_STYLES,
} from "@openfront/shared/EffectSettings";
import {
  BOMB_DRAWINGS,
  SHIP_LOOKS,
  TRACK_LOOKS,
  TRAIN_LOOKS,
} from "@openfront/shared/UnitLooks";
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
  const colors = Array<string>(style.colors ?? 1).fill("#ff0000");
  const out: Record<string, unknown> = { type, colors };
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
/** The same for nuke trails. */
const OLD_TRAILS = ["gradient", "transition", "spiral"] as const;
/** The same for boat trails. */
const OLD_WAKES = ["gradient", "transition"] as const;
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
  test("lists the 26 explosion styles", () => {
    const types = EFFECT_SETTINGS.nukeExplosion.styles.map((s) => s.type);
    expect(types).toEqual([...OLD, "classic", ...NEW_EXPLOSION_STYLES]);
    expect(types).toHaveLength(26);
    // The three Pixels sit together in every list.
    expect(types.slice(6, 9)).toEqual(PIXELS);
  });

  test("has Classic for every bomb, with two colours and no settings", () => {
    expect(effectStyle("nukeExplosion", "classic")).toEqual({
      type: "classic",
      label: "Classic",
      about: "The game's normal explosion in your own colours.",
      maxColors: 2,
      settings: [],
    });
  });

  test("takes a style's own colour limit, or else the kind's", () => {
    expect(maxColorsOf("nukeExplosion", "classic")).toBe(2);
    expect(maxColorsOf("nukeExplosion", "boil")).toBe(4);
    expect(maxColorsOf("nukeExplosion", "shockwave")).toBe(4);
    expect(maxColorsOf("warship", "gradient")).toBe(8);
    expect(maxColorsOf("nukeExplosion", "nope")).toBe(4);
  });

  test("retires the three old styles, and names the new ones after them", () => {
    const styles = EFFECT_SETTINGS.nukeExplosion.styles;
    expect(styles.slice(0, 7).map((s) => [s.type, s.label])).toEqual([
      ["shockwave", "Shockwave (old)"],
      ["sparkles", "Sparkles (old)"],
      ["embers", "Embers (old)"],
      ["classic", "Classic"],
      ["shockwaveRing", "Shockwave"],
      ["sparklesStars", "Sparkles"],
      ["pixelsSlam", "Pixels slam"],
    ]);
    const retired = Object.entries(EFFECT_SETTINGS).flatMap(
      ([kind, { styles }]) =>
        styles.filter((s) => s.retired).map((s) => [kind, s.type]),
    );
    expect(retired).toEqual([
      ...OLD_WAKES.map((type) => ["transportShipTrail", type]),
      ...OLD_TRAILS.map((type) => ["nukeTrail", type]),
      ...OLD.map((type) => ["nukeExplosion", type]),
    ]);
    expect(new Set(styles.map((s) => s.label)).size).toBe(26);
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
    expect(abouts("transportShipTrail").slice(0, 2)).toEqual(trail);
    expect(abouts("nukeTrail").slice(0, 3)).toEqual([
      ...trail,
      "Strands twist around the flight path.",
    ]);
    for (const [effectType, thing] of [
      ["structures", "building"],
      ["warship", "warship"],
      ["train", "train"],
      ["railroad", "stretch of track"],
    ] as const)
      expect(abouts(effectType).slice(0, 2)).toEqual([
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
      if (type === "classic") continue; // it has none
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

  test("tells the new explosion styles from the three old ones and Classic", () => {
    for (const type of NEW_EXPLOSION_STYLES) {
      expect(isNewExplosionStyle({ type })).toBe(true);
    }
    for (const type of [...OLD, "classic"]) {
      expect(isNewExplosionStyle({ type })).toBe(false);
    }
  });

  test("offers the styles today's editors offer for the other effects", () => {
    const types = (t: EffectType) =>
      EFFECT_SETTINGS[t].styles.map((s) => s.type);
    expect(types("nukeTrail")).toEqual([...OLD_TRAILS, ...NUKE_TRAIL_STYLES]);
    const both = ["gradient", "transition"];
    expect(types("transportShipTrail")).toEqual([...OLD_WAKES, ...WAKE_STYLES]);
    expect(types("structures")).toEqual([
      ...both,
      ...BADGE_LOOKS,
      ...DRAWN_BUILDING_LOOKS,
    ]);
    expect(types("warship")).toEqual([...both, ...SHIP_LOOKS]);
    expect(types("train")).toEqual([...both, ...TRAIN_LOOKS]);
    expect(types("railroad")).toEqual([...both, ...TRACK_LOOKS]);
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

  describe("Classic", () => {
    const classic = { type: "classic", colors: ["#fff", "#000"] };

    test.each(BOMBS)("takes one or two colours for %s", (nukeType) => {
      for (const colors of [["#fff"], ["#fff", "#000"]]) {
        const attributes = { ...classic, nukeType, colors };
        expect(check(attributes)).toEqual({ ok: true, attributes });
      }
    });

    test("refuses a third colour, or none", () => {
      const item = { ...classic, nukeType: "atom" };
      expect(check({ ...item, colors: ["#fff", "#000", "#f00"] })).toEqual(
        refused("At most 2 colours"),
      );
      expect(check({ ...item, colors: [] })).toEqual(
        refused("Add at least one colour"),
      );
    });

    test("drops the settings of the style it had before", () => {
      const before = { ...boil, ...classic };
      expect(check(before)).toEqual({
        ok: true,
        attributes: { ...classic, nukeType: "atom" },
      });
    });
  });

  test("refuses a fifth colour on the other explosions", () => {
    const colors = ["#fff", "#000", "#f00", "#0f0"];
    expect(check({ ...boil, colors }).ok).toBe(true);
    expect(check({ ...boil, colors: [...colors, "#00f"] })).toEqual(
      refused("At most 4 colours"),
    );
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
    const trail = defaults("nukeTrail", "trailGradient");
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
    // The style of that name is something else.
    for (const [, effectType, type] of everyStyle) {
      for (const { key } of effectStyle(effectType as EffectType, type)!
        .settings) {
        expect(key, type).not.toMatch(/classic/i);
      }
    }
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

describe("the nuke trails", () => {
  const checkTrail = (attributes: unknown, stored?: Record<string, unknown>) =>
    checkEffectAttributes("nukeTrail", attributes, stored);
  const WHOLE = { step: 1, integer: true };
  const spin = (value: number) => [
    "rotationSpeed",
    -6,
    value,
    6,
    { step: 0.1 },
  ];

  // key, min, default, max, then the rest.
  const ROWS: Record<string, unknown[][]> = {
    trailLine: [["bandLength", 2, 5, 60, WHOLE]],
    trailFade: [["fadeLength", 60, 175, 300, WHOLE]],
    trailSpiral: [
      ["radius", 1, 5, 10, { step: 0.5 }],
      ["strands", 1, 2, 8, WHOLE],
      spin(2.5),
    ],
    trailWrap: [["spacing", 12, 16, 24, WHOLE]],
    trailGradient: [["length", 80, 101, 125, WHOLE]],
    // No radius: when small, one of the three strands can't be seen.
    trailSparkSpiral: [spin(2), ["sparkSpacing", 10, 13, 20, WHOLE]],
    trailCrystal: [
      ["spacing", 11, 13, 15, WHOLE],
      ["blade", 10, 13, 15, WHOLE],
      ["base", 6, 7, 9, WHOLE],
    ],
    trailCinder: [
      ["spacing", 7, 8, 10, WHOLE],
      ["puff", 8, 9, 10, WHOLE],
      ["lift", 4, 7, 11, WHOLE],
    ],
    trailThunder: [
      ["spacing", 16, 19, 23, WHOLE],
      ["reach", 7, 9, 11, WHOLE],
      ["width", 4, 5, 6, WHOLE],
    ],
    trailPixels: [
      ["spacing", 8, 9, 10, WHOLE],
      ["spread", 9, 12, 15, WHOLE],
      ["block", 4, 5, 6, WHOLE],
    ],
    trailStepped: [["length", 100, 145, 145, WHOLE]],
    trailCrackle: [["spread", 0.6, 1, 1.2, { step: 0.05 }]],
    trailGhostSmoke: [["puff", 0.7, 1, 1.2, { step: 0.05 }]],
    trailDataBars: [["slide", 2, 5, 8, WHOLE]],
    trailPetals: [["spread", 0.6, 1, 1.2, { step: 0.05 }]],
    trailTransition: [["frequency", 0, 0.6, 2, { step: 0.1 }]],
  };

  test("are off, and in order with Transition last", () => {
    expect(NUKE_TRAILS_LIVE).toBe(false);
    expect(NUKE_TRAIL_STYLES).toEqual(Object.keys(ROWS));
  });

  test.each(Object.entries(ROWS))("%s has its settings", (type, rows) => {
    const { settings, retired } = effectStyle("nukeTrail", type)!;
    expect(retired).toBeUndefined();
    expect(
      settings.map(
        ({ key, label: _, help: __, min, max, default: d, ...rest }) => [
          key,
          min,
          d,
          max,
          rest,
        ],
      ),
    ).toEqual(rows);
    for (const at of ["min", "max"] as const) {
      const attributes = {
        ...defaults("nukeTrail", type),
        ...Object.fromEntries(settings.map((s) => [s.key, s[at]])),
      };
      expect(checkTrail(attributes)).toEqual({ ok: true, attributes });
    }
  });

  test("are told from the old ones", () => {
    for (const type of NUKE_TRAIL_STYLES)
      expect(isNukeTrailStyle(type), type).toBe(true);
    for (const type of [...OLD_TRAILS, "", "toString", "wakeGradient"])
      expect(isNukeTrailStyle(type), type).toBe(false);
  });

  test("have names and words for an artist, each its own", () => {
    const { styles } = EFFECT_SETTINGS.nukeTrail;
    expect(new Set(styles.map((s) => s.label)).size).toBe(styles.length);
    expect(styles.slice(0, 3).map((s) => s.label)).toEqual([
      "Gradient (old)",
      "Transition (old)",
      "Spiral (old)",
    ]);
    for (const type of NUKE_TRAIL_STYLES) {
      const { label, about, settings } = effectStyle("nukeTrail", type)!;
      expect(about, type).toMatch(/^[A-Z].*\.$/);
      const words = [
        label,
        about,
        ...settings.flatMap((s) => [s.label, s.help]),
      ];
      expect(words.join(" "), type).not.toMatch(/trail[A-Z]|slot|radius|helix/);
    }
  });

  test("the old ones keep their ranges", () => {
    const ranges = OLD_TRAILS.flatMap((type) =>
      effectStyle("nukeTrail", type)!.settings.map((s) => [
        ...[type, s.key, s.min, s.default, s.max],
      ]),
    );
    expect(ranges).toEqual([
      ["gradient", "colorSize", 0, 3, 20],
      ["gradient", "movementSpeed", -20, 2, 20],
      ["transition", "frequency", 0, 1, 10],
      ["spiral", "radius", 0.1, 3, 20],
      ["spiral", "strands", 1, 3, 8],
      ["spiral", "rotationSpeed", -10, 2, 10],
    ]);
  });

  test.each(OLD_TRAILS)("%s is only for an item that has it", (type) => {
    const own = defaults("nukeTrail", type);
    const { label } = effectStyle("nukeTrail", type)!;
    const no = refused(`${label} can't be used for a new effect`);
    expect(checkTrail(own)).toEqual(no);
    expect(checkTrail(own, defaults("nukeTrail", "trailLine"))).toEqual(no);
    expect(checkTrail(own, own)).toEqual({ ok: true, attributes: own });
  });

  test.each([
    ["trailLine", { bandLength: 30 }],
    ["trailSpiral", { radius: 5, strands: 2, rotationSpeed: 2.5 }],
    ["trailSpiral", { radius: 10, strands: 1, rotationSpeed: -1 }],
    ["trailSpiral", { radius: 7, strands: 3, rotationSpeed: 1.5 }],
  ])("can make %s as drawn with %o", (type, own) => {
    const attributes = {
      ...defaults("nukeTrail", type),
      ...own,
      colors: ["#ffd166", "#ef476f"],
    };
    expect(checkTrail(attributes)).toEqual({ ok: true, attributes });
  });

  test("no setting stops the bars of Data bars, which make the trail", () => {
    const bars = defaults("nukeTrail", "trailDataBars");
    for (const slide of [0, 1])
      expect(checkTrail({ ...bars, slide })).toEqual(
        refused("Slide must be between 2 and 8"),
      );
  });

  test("take one to eight colours", () => {
    for (const type of NUKE_TRAIL_STYLES) {
      const item = defaults("nukeTrail", type);
      const colors = Array<string>(8).fill("#ffffff");
      expect(checkTrail({ ...item, colors }).ok, type).toBe(true);
      expect(checkTrail({ ...item, colors: [...colors, "#000000"] })).toEqual(
        refused("At most 8 colours"),
      );
      expect(checkTrail({ ...item, colors: [] }).ok, type).toBe(false);
    }
  });
});

describe("the boat wakes", () => {
  const checkWake = (attributes: unknown, stored?: Record<string, unknown>) =>
    checkEffectAttributes("transportShipTrail", attributes, stored);
  const WHOLE = { step: 1, integer: true };
  const HALF = { step: 0.5 };
  const LOOP = [
    ["cycleSeconds", 1.5, 2, 6, HALF],
    ["spread", 0.75, 1, 1.25, { step: 0.05 }],
  ];

  // The most colours, then for each setting: key, min, default, max and the rest.
  const ROWS: Record<string, [number, unknown[][]]> = {
    wakeGradient: [
      8,
      [
        ["colorSize", 2, 5, 50, { step: 1 }],
        ["movementSpeed", -40, 5, 40, { step: 1 }],
      ],
    ],
    wakeTransition: [8, [["frequency", 0, 2, 3, { step: 0.1 }]]],
    wakePaddles: [
      8,
      [
        ["pitch", 3, 4, 8, WHOLE],
        ["spread", 2, 6, 8, HALF],
        ["stroke", 1, 2.5, 4, HALF],
      ],
    ],
    wakeFoamBeads: [
      8,
      [
        ["pitch", 4, 6, 9, WHOLE],
        ["drift", 0, 2, 4, HALF],
        ["spray", 0, 0, 1, { step: 0.1 }],
      ],
    ],
    wakeScales: [
      8,
      [
        ["pitch", 3, 6, 8, WHOLE],
        ["fan", 3, 7, 9, HALF],
        ["bow", 1, 4, 7, HALF],
      ],
    ],
    wakeEddies: [
      8,
      [
        ["pitch", 6, 8, 12, WHOLE],
        ["curl", 1, 2.5, 3, { step: 0.25 }],
        ["spread", 2, 5, 7, HALF],
      ],
    ],
    wakePlait: [
      8,
      [
        ["pitch", 9, 12, 22, WHOLE],
        ["width", 1, 3, 5, HALF],
        ["weave", 0, 3, 4, HALF],
      ],
    ],
    wakeLine: [2, [["bandLength", 2, 5, 20, WHOLE]]],
    wakeFade: [2, [["fadeLength", 12, 24, 48, WHOLE]]],
    wakeFlame: [4, LOOP],
    wakeSplit: [4, LOOP],
    wakeStepped: [4, LOOP],
  };

  test("are off, and in the order their palette numbers go by", () => {
    expect(BOAT_WAKES_LIVE).toBe(false);
    expect(WAKE_STYLES).toEqual(Object.keys(ROWS));
  });

  test.each(Object.entries(ROWS))("%s has its settings", (type, [, rows]) => {
    const { settings, retired } = effectStyle("transportShipTrail", type)!;
    expect(retired).toBeUndefined();
    expect(
      settings.map(
        ({ key, label: _, help: __, min, max, default: d, ...rest }) => [
          key,
          min,
          d,
          max,
          rest,
        ],
      ),
    ).toEqual(rows);
    for (const at of ["min", "default", "max"] as const) {
      const attributes = {
        ...defaults("transportShipTrail", type),
        ...Object.fromEntries(settings.map((s) => [s.key, s[at]])),
      };
      expect(checkWake(attributes)).toEqual({ ok: true, attributes });
    }
  });

  test.each(Object.entries(ROWS))("%s takes up to its colours", (type, [n]) => {
    const item = defaults("transportShipTrail", type);
    const colors = Array<string>(n).fill("#ffffff");
    expect(maxColorsOf("transportShipTrail", type)).toBe(n);
    expect(checkWake({ ...item, colors }).ok).toBe(true);
    expect(checkWake({ ...item, colors: [...colors, "#000000"] })).toEqual(
      refused(`At most ${n} colours`),
    );
    expect(checkWake({ ...item, colors: [] }).ok).toBe(false);
  });

  test("four colours go once along the Gradient wake every four seconds", () => {
    const { colorSize, movementSpeed } = defaults(
      "transportShipTrail",
      "wakeGradient",
    ) as Record<string, number>;
    expect((4 * colorSize) / movementSpeed).toBe(4);
  });

  test("are told from the old ones", () => {
    for (const type of WAKE_STYLES) expect(isWakeStyle(type), type).toBe(true);
    for (const type of [...OLD_WAKES, "", "toString", "trailGradient"])
      expect(isWakeStyle(type), type).toBe(false);
  });

  test("have names and words for an artist, each its own", () => {
    const { styles } = EFFECT_SETTINGS.transportShipTrail;
    expect(styles.map((s) => s.label)).toEqual([
      "Gradient (old)",
      "Transition (old)",
      "Gradient",
      "Transition",
      "Paddles",
      "Foam beads",
      "Scales",
      "Eddies",
      "Plait",
      "Line",
      "Fading line",
      "Flame",
      "Split",
      "Steps",
    ]);
    expect(new Set(styles.map((s) => s.about)).size).toBe(styles.length);
    for (const type of WAKE_STYLES) {
      const { label, about, settings } = effectStyle(
        "transportShipTrail",
        type,
      )!;
      expect(about, type).toMatch(/^[A-Z].*\.$/);
      const words = [
        label,
        about,
        ...settings.flatMap((s) => [s.label, s.help]),
      ];
      expect(words.join(" "), type).not.toMatch(/wake[A-Z]|slot|[Pp]itch/);
    }
  });

  test("the old ones keep their ranges", () => {
    const ranges = OLD_WAKES.flatMap((type) =>
      effectStyle("transportShipTrail", type)!.settings.map((s) => [
        ...[type, s.key, s.min, s.default, s.max],
      ]),
    );
    expect(ranges).toEqual([
      ["gradient", "colorSize", 0, 3, 20],
      ["gradient", "movementSpeed", -20, 2, 20],
      ["transition", "frequency", 0, 1, 10],
    ]);
  });

  test.each(OLD_WAKES)("%s is only for an item that has it", (type) => {
    const own = defaults("transportShipTrail", type);
    const { label } = effectStyle("transportShipTrail", type)!;
    const no = refused(`${label} can't be used for a new effect`);
    expect(checkWake(own)).toEqual(no);
    expect(checkWake(own, defaults("transportShipTrail", "wakeLine"))).toEqual(
      no,
    );
    expect(checkWake(own, own)).toEqual({ ok: true, attributes: own });
  });

  test.each(["structures", "warship", "train", "railroad"] as const)(
    "a new %s can still be Gradient or Transition",
    (effectType) => {
      for (const type of OLD_WAKES) {
        const attributes = defaults(effectType, type);
        expect(checkEffectAttributes(effectType, attributes)).toEqual({
          ok: true,
          attributes,
        });
      }
    },
  );

  test("are for boats only, and nuke trails for nukes only", () => {
    expect(
      checkEffectAttributes(
        "nukeTrail",
        defaults("transportShipTrail", "wakeLine"),
      ),
    ).toEqual(refused('Unknown style "wakeLine"'));
    expect(checkWake(defaults("nukeTrail", "trailLine"))).toEqual(
      refused('Unknown style "trailLine"'),
    );
  });
});

describe("maxColorsOf", () => {
  test("is the kind's, unless the style has its own, which is never higher", () => {
    expect(maxColorsOf("nukeExplosion", "boil")).toBe(4);
    expect(maxColorsOf("nukeTrail", "trailLine")).toBe(8);
    expect(maxColorsOf("railroad", "gradient")).toBe(8);
    expect(maxColorsOf("transportShipTrail", "gradient")).toBe(8);
    // A style that isn't there.
    expect(maxColorsOf("structures", "wakeLine")).toBe(8);
    for (const [kind, { maxColors, styles }] of Object.entries(EFFECT_SETTINGS))
      for (const style of styles)
        if (style.maxColors !== undefined)
          expect(style.maxColors, `${kind} ${style.type}`).toBeLessThanOrEqual(
            maxColors,
          );
  });
});

describe("the detailed units", () => {
  const colors = (count: number) => Array<string>(count).fill("#123456");

  test.each(["warship", "train", "railroad"] as const)(
    "a %s takes exactly its look's colours",
    (effectType) => {
      for (const { type, label, colors: count } of EFFECT_SETTINGS[effectType]
        .styles) {
        if (count === undefined) continue;
        const item = defaults(effectType, type);
        for (const wrong of [count - 1, count + 1, 9]) {
          const error =
            wrong === 0
              ? "Add at least one colour"
              : `${label} needs ${count} ${count === 1 ? "colour" : "colours"}`;
          expect(
            checkEffectAttributes(effectType, {
              ...item,
              colors: colors(wrong),
            }),
          ).toEqual(refused(error));
        }
      }
    },
  );

  test("says how many colours a look needs", () => {
    const submarine = defaults("warship", "shipSubmarine");
    expect(
      checkEffectAttributes("warship", { ...submarine, colors: colors(7) }),
    ).toEqual(refused("Submarine needs 8 colours"));
    const plain = defaults("railroad", "trackPlain");
    // Also for an item that is stored that way.
    const stored = { ...plain, colors: colors(2) };
    expect(checkEffectAttributes("railroad", stored, stored)).toEqual(
      refused("Plain rails needs 1 colour"),
    );
  });

  test("keep to their own kind of unit", () => {
    const hull = defaults("warship", "hullBand");
    for (const other of ["train", "railroad", "structures"] as const)
      expect(checkEffectAttributes(other, hull)).toEqual(
        refused('Unknown style "hullBand"'),
      );
  });

  test("check the loop time, and drop it from a look that doesn't move", () => {
    const moving = defaults("train", "trainDragon");
    for (const cycleSeconds of [1.5, 2, 6]) {
      const attributes = { ...moving, cycleSeconds };
      expect(checkEffectAttributes("train", attributes)).toEqual({
        ok: true,
        attributes,
      });
    }
    for (const cycleSeconds of [1.4, 6.1, undefined, "2"])
      expect(
        checkEffectAttributes("train", { ...moving, cycleSeconds }),
      ).toEqual(refused("Loop time must be between 1.5 and 6"));
    const still = defaults("train", "trainPlain");
    expect(
      checkEffectAttributes("train", { ...still, cycleSeconds: 99 }),
    ).toEqual({ ok: true, attributes: still });
  });

  test("leave Gradient and Transition as they were, new or stored", () => {
    for (const effectType of ["warship", "train", "railroad"] as const) {
      expect(EFFECT_SETTINGS[effectType].maxColors).toBe(8);
      expect(
        EFFECT_SETTINGS[effectType].styles
          .slice(0, 2)
          .map(({ about: _, ...style }) => style),
      ).toEqual(
        EFFECT_SETTINGS.structures.styles
          .slice(0, 2)
          .map(({ about: _, ...style }) => style),
      );
      for (const type of ["gradient", "transition"]) {
        for (const count of [1, 8]) {
          const attributes = {
            ...defaults(effectType, type),
            colors: colors(count),
          };
          const passes = { ok: true, attributes };
          expect(checkEffectAttributes(effectType, attributes)).toEqual(passes);
          expect(
            checkEffectAttributes(effectType, attributes, attributes),
          ).toEqual(passes);
        }
      }
    }
  });
});

describe("a bomb drawing on an explosion", () => {
  const skull = {
    ...boil,
    bombStyle: "skullBomb",
    bombColors: ["#1", "#2", "#3", "#4", "#5"],
  };

  test("only explosions offer the drawings", () => {
    for (const [effectType, kind] of Object.entries(EFFECT_SETTINGS))
      expect(kind.drawings, effectType).toBe(
        effectType === "nukeExplosion" ? BOMB_DRAWINGS : undefined,
      );
    const ship = defaults("warship", "gradient");
    expect(
      checkEffectAttributes("warship", { ...ship, bombStyle: "skullBomb" }),
    ).toEqual(refused('Unknown setting "bombStyle"'));
  });

  test("is kept, with a copy of its own colours", () => {
    const result = check(skull);
    expect(result).toEqual({ ok: true, attributes: skull });
    expect(result.ok && result.attributes.bombColors).not.toBe(
      skull.bombColors,
    );
  });

  test("takes exactly its colours, atom and hydrogen apart", () => {
    for (const { type, label, colors } of BOMB_DRAWINGS) {
      for (const bomb of ["atom", "hydro"] as const) {
        const item = (count: number) => ({
          ...defaults("nukeExplosion", "boil", bomb),
          bombStyle: type,
          bombColors: Array<string>(count).fill("#123456"),
        });
        const count = colors[bomb];
        expect(check(item(count))).toEqual({
          ok: true,
          attributes: item(count),
        });
        for (const wrong of [0, count - 1, count + 1])
          expect(check(item(wrong))).toEqual(
            refused(`${label} needs ${count} colours`),
          );
      }
    }
  });

  test("goes with every new style, and with no retired one", () => {
    for (const type of NEW_EXPLOSION_STYLES) {
      const { bombStyle, bombColors } = skull;
      const item = {
        ...defaults("nukeExplosion", type),
        bombStyle,
        bombColors,
      };
      expect(check(item)).toEqual({ ok: true, attributes: item });
    }
    for (const type of OLD) {
      const stored = defaults("nukeExplosion", type);
      const { label } = effectStyle("nukeExplosion", type)!;
      const { bombStyle, bombColors } = skull;
      // With one key or both: it is never asked for a drawing it can't have.
      for (const keys of [
        { bombStyle, bombColors },
        { bombStyle },
        { bombColors },
      ])
        expect(check({ ...stored, ...keys }, stored)).toEqual(
          refused(`${label} can't have a bomb drawing`),
        );
    }
  });

  test("is refused on a MIRV warhead", () => {
    const warhead = defaults("nukeExplosion", "boil", "mirvWarhead");
    const { bombStyle, bombColors } = skull;
    for (const keys of [
      { bombStyle, bombColors },
      { bombStyle },
      { bombColors },
    ])
      expect(check({ ...warhead, ...keys })).toEqual(
        refused("A bomb drawing is only for atom and hydro"),
      );
  });

  test("needs both keys, a known drawing and a list of colours", () => {
    for (const [patch, error] of [
      [{ bombColors: undefined }, "Skull needs 5 colours"],
      [{ bombStyle: undefined }, "Choose a bomb drawing for its colours"],
      [{ bombStyle: "cakeBomb" }, 'Unknown bomb drawing "cakeBomb"'],
      [{ bombStyle: "toString" }, 'Unknown bomb drawing "toString"'],
      [{ bombStyle: null }, "Unknown bomb drawing"],
      [{ bombStyle: { toString: 1 } }, "Unknown bomb drawing"],
      [{ bombColors: "#fff" }, "Bomb colours must be a list of colours"],
      [
        { bombColors: ["#1", "#2", "#3", "#4", 5] },
        "Bomb colours must be a list of colours",
      ],
      [
        { bombColors: ["#1", "#2", "#3", "#4", ""] },
        "Bomb colours must be a list of colours",
      ],
    ] as const)
      expect(check({ ...skull, ...patch })).toEqual(refused(error));
  });

  test("leaves nothing behind when neither key is given", () => {
    for (const item of [
      boil,
      { ...boil, bombStyle: undefined, bombColors: undefined },
    ]) {
      const result = check(item);
      expect(result).toEqual({ ok: true, attributes: boil });
      expect(result.ok && Object.keys(result.attributes).sort()).toEqual(
        Object.keys(boil).sort(),
      );
    }
  });

  test("leaves the blast its own four colours", () => {
    expect(EFFECT_SETTINGS.nukeExplosion.maxColors).toBe(4);
    expect(check({ ...skull, colors: Array(5).fill("#fff") })).toEqual(
      refused("At most 4 colours"),
    );
  });
});

describe("the building looks", () => {
  const checkLook = (attributes: unknown) =>
    checkEffectAttributes("structures", attributes);
  // How many colours each takes, and whether it moves.
  const LOOKS: Record<string, [colors: number, moves: boolean]> = {
    flat: [1, false],
    diagonalSplit: [2, false],
    centreStripe: [2, false],
    innerRing: [2, false],
    cinder: [4, true],
    crystal: [4, true],
    circuit: [4, true],
    tide: [4, true],
    eclipse: [4, true],
    pixels: [4, true],
    brickTerraces: [8, true],
    iceSpires: [8, true],
    pipeworks: [8, true],
    treeHouses: [8, true],
    canvasTents: [8, true],
    stoneArches: [8, true],
    castle: [8, true],
    skyscrapers: [8, true],
    steamEngines: [8, true],
    glassDomes: [8, true],
    spaceStation: [8, true],
    hauntedManor: [8, true],
  };
  const colors = (count: number) => Array<string>(count).fill("#ffffff");

  test("are off, and in this order", () => {
    expect(BUILDING_LOOKS_LIVE).toBe(false);
    expect([...BADGE_LOOKS, ...DRAWN_BUILDING_LOOKS]).toEqual(
      Object.keys(LOOKS),
    );
  });

  test("are told from today's two styles", () => {
    for (const type of Object.keys(LOOKS)) {
      expect(isBuildingLook(type), type).toBe(true);
      const isDrawn = LOOKS[type][0] === 8;
      expect(isBadgeLook(type), type).toBe(!isDrawn);
      expect(isDrawnBuildingLook(type), type).toBe(isDrawn);
    }
    for (const type of ["gradient", "transition", "", "toString", "boil"])
      expect(isBuildingLook(type), type).toBe(false);
  });

  test.each(Object.entries(LOOKS))(
    "%s takes its number of colours, and no more",
    (type, [count]) => {
      expect(maxColorsOf("structures", type)).toBe(count);
      for (let n = 1; n <= count; n++)
        expect(checkLook({ type, colors: colors(n) })).toEqual({
          ok: true,
          attributes: { type, colors: colors(n) },
        });
      expect(checkLook({ type, colors: colors(count + 1) })).toEqual(
        refused(count === 1 ? "At most 1 colour" : `At most ${count} colours`),
      );
      expect(checkLook({ type, colors: [] })).toEqual(
        refused("Add at least one colour"),
      );
    },
  );

  test("and five wakes and Classic are the only styles with a limit of their own", () => {
    expect(maxColorsOf("structures", "gradient")).toBe(8);
    expect(maxColorsOf("structures", "no such style")).toBe(8);
    expect(maxColorsOf("warship", "gradient")).toBe(8);
    expect(maxColorsOf("nukeExplosion", "boil")).toBe(4);
    // The explosions of the same name have their own limit.
    expect(maxColorsOf("nukeExplosion", "crystal")).toBe(4);
    const limited = Object.entries(EFFECT_SETTINGS).flatMap(
      ([kind, { styles }]) =>
        styles
          .filter((s) => s.maxColors !== undefined)
          .map((s) => `${kind} ${s.type}`),
    );
    expect(limited).toEqual([
      ...["wakeLine", "wakeFade", "wakeFlame", "wakeSplit", "wakeStepped"].map(
        (type) => `transportShipTrail ${type}`,
      ),
      "nukeExplosion classic",
      ...Object.keys(LOOKS).map((type) => `structures ${type}`),
    ]);
  });

  test.each(Object.entries(LOOKS))(
    "%s has a loop time only if it moves",
    (type, [count, moves]) => {
      const { settings } = effectStyle("structures", type)!;
      if (!moves) {
        expect(settings).toEqual([]);
        return;
      }
      // Its pictures change too much for three seconds: see BuildingSheet.test.ts.
      const min = type === "steamEngines" ? 4 : 3;
      expect(settings).toEqual([
        {
          key: "cycleSeconds",
          label: "Loop time",
          help: expect.stringMatching(/^[A-Z].*\.$/),
          min,
          default: 4,
          max: 12,
          step: 1,
          optional: true,
        },
      ]);
      const item = { type, colors: colors(count) };
      for (const cycleSeconds of [min, 4, 12]) {
        const attributes = { ...item, cycleSeconds };
        expect(checkLook(attributes)).toEqual({ ok: true, attributes });
      }
      for (const cycleSeconds of [min - 1, 13, "4"])
        expect(checkLook({ ...item, cycleSeconds })).toEqual(
          refused(`Loop time must be between ${min} and 12`),
        );
    },
  );

  test("drop a loop time left over from another look", () => {
    const attributes = { type: "innerRing", colors: ["#fff", "#000"] };
    expect(checkLook({ ...attributes, cycleSeconds: 6 })).toEqual({
      ok: true,
      attributes,
    });
  });

  test("are for buildings only", () => {
    for (const kind of ["warship", "train", "railroad"] as const)
      expect(
        checkEffectAttributes(kind, { type: "cinder", colors: ["#fff"] }),
      ).toEqual(refused('Unknown style "cinder"'));
  });

  test("leave today's two styles to be made as before", () => {
    const eight = colors(8);
    for (const attributes of [
      { type: "gradient", colors: eight, colorSize: 3, movementSpeed: 2 },
      { type: "transition", colors: eight, frequency: 1 },
    ])
      expect(checkLook(attributes)).toEqual({ ok: true, attributes });
  });

  test("have names and words for an artist, each its own", () => {
    const { styles } = EFFECT_SETTINGS.structures;
    expect(new Set(styles.map((s) => s.label)).size).toBe(styles.length);
    expect(new Set(styles.map((s) => s.about)).size).toBe(styles.length);
    for (const type of BADGE_LOOKS) {
      const { label, about, retired } = effectStyle("structures", type)!;
      expect(label, type).toMatch(/^[A-Z][a-z ]+$/);
      expect(about, type).toMatch(/^[A-Z].*\.$/);
      expect(about, type).not.toMatch(/slot|badge/);
      expect(retired, type).toBeUndefined();
    }
  });
});

describe("the sprites", () => {
  /** Each sprite as it was drawn: name, seconds between two, height or spread, groups. */
  const DRAWN = {
    boatSprite: {
      dolphins: ["Dolphins", 1.3, 4, 1],
      flyingFish: ["Flying fish", 1.5, 4, 1],
      seaSerpent: ["Sea serpent", 1.5, 3, 1],
      ducklings: ["Ducklings", 1.5, 3, 2],
    },
    nukeSprite: {
      stars: ["Stars", 1.25, 5, 2],
      ghosts: ["Ghosts", 2.5, 6, 2],
      butterflies: ["Butterflies", 1.25, 5, 2],
      hearts: ["Hearts", 1.25, 7, 2],
    },
  } as const;
  const each = (["boatSprite", "nukeSprite"] as const).flatMap((kind) =>
    Object.entries(DRAWN[kind]).map(
      ([type, drawn]) => [type, kind, drawn] as const,
    ),
  );

  test("are off, with four for boats and four for nukes", () => {
    expect(SPRITES_LIVE).toBe(false);
    expect(BOAT_SPRITES).toEqual(Object.keys(DRAWN.boatSprite));
    expect(NUKE_SPRITES).toEqual(Object.keys(DRAWN.nukeSprite));
    const types = (kind: "boatSprite" | "nukeSprite") =>
      EFFECT_SETTINGS[kind].styles.map((s) => s.type);
    expect(types("boatSprite")).toEqual(BOAT_SPRITES);
    expect(types("nukeSprite")).toEqual(NUKE_SPRITES);
  });

  test("come last, so that the other effects keep their place", () => {
    expect(Object.keys(EFFECT_SETTINGS).slice(-2)).toEqual([
      "boatSprite",
      "nukeSprite",
    ]);
  });

  test.each(each)("%s starts as it was drawn", (type, kind, drawn) => {
    const [label, interval, lift, groups] = drawn;
    expect(effectStyle(kind, type)!.label).toBe(label);
    const attributes: SpriteAttributes = {
      type,
      colors: ["#ff0000"],
      size: 1,
      interval,
      lift,
      groups,
    } as SpriteAttributes;
    expect(defaults(kind, type)).toEqual(attributes);
    expect(checkEffectAttributes(kind, attributes)).toEqual({
      ok: true,
      attributes,
    });
  });

  test.each(each)("%s has the ranges of every sprite", (type, kind) => {
    const { settings, retired } = effectStyle(kind, type)!;
    expect(retired).toBeUndefined();
    expect(
      settings.map(({ key, min, max, step, integer }) => [
        ...[key, min, max, step, integer],
      ]),
    ).toEqual([
      ["size", 0.75, 1.25, 0.25, undefined],
      ["interval", 1, 3, 0.05, undefined],
      ["lift", 1, 8, 0.5, undefined],
      ["groups", 1, 2, 1, true],
    ]);
    for (const at of ["min", "max"] as const) {
      const attributes = {
        ...defaults(kind, type),
        ...Object.fromEntries(settings.map((s) => [s.key, s[at]])),
      };
      expect(checkEffectAttributes(kind, attributes)).toEqual({
        ok: true,
        attributes,
      });
    }
    expect(
      checkEffectAttributes(kind, { ...defaults(kind, type), groups: 1.5 }),
    ).toEqual(refused("Groups must be a whole number"));
  });

  test("have words for an artist", () => {
    for (const [type, kind] of each) {
      const { label, about, settings } = effectStyle(kind, type)!;
      expect(about, type).toMatch(/^[A-Z].*\.$/);
      const words = [label, about, ...settings.map((s) => s.help)].join(" ");
      expect(words, type).not.toMatch(/[a-z][A-Z]|slot|sprite/);
      expect(settings.map((s) => s.label)).toEqual([
        "Size",
        "Interval",
        kind === "boatSprite" ? "Jump height" : "Spread",
        "Groups",
      ]);
    }
  });

  test("are each for a boat or for a nuke, not both", () => {
    expect(
      checkEffectAttributes("boatSprite", defaults("nukeSprite", "hearts")),
    ).toEqual(refused('Unknown style "hearts"'));
    expect(
      checkEffectAttributes("nukeSprite", defaults("boatSprite", "dolphins")),
    ).toEqual(refused('Unknown style "dolphins"'));
  });

  test("take one to four colours", () => {
    for (const [type, kind] of each) {
      const item = defaults(kind, type);
      const colors = Array<string>(4).fill("#ffffff");
      expect(checkEffectAttributes(kind, { ...item, colors }).ok).toBe(true);
      expect(
        checkEffectAttributes(kind, { ...item, colors: [...colors, "#000"] }),
      ).toEqual(refused("At most 4 colours"));
      expect(checkEffectAttributes(kind, { ...item, colors: [] })).toEqual(
        refused("Add at least one colour"),
      );
    }
  });
});

test("a style has an exact number of colours or a most, never both", () => {
  const both = Object.entries(EFFECT_SETTINGS).flatMap(([kind, { styles }]) =>
    styles
      .filter((s) => s.colors !== undefined && s.maxColors !== undefined)
      .map((s) => `${kind} ${s.type}`),
  );
  expect(both).toEqual([]);
});

test("the JSON copy is current", async () => {
  await expect(
    `${JSON.stringify({ version: 1, effects: EFFECT_SETTINGS }, null, 2)}\n`,
  ).toMatchFileSnapshot("../packages/shared/effect-settings.json");
});
