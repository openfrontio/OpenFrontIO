// Every setting of every cosmetic effect: its range, default and words. The
// game, the debug sliders, the API and the artist tool all read this list
// (the last two as ../effect-settings.json, which tests/EffectSettings.test.ts
// writes), so names, values and error wording matter.
//
// Imports from CosmeticSchemas must stay type-only: it imports this file.
import type { EffectType, NukeExplosionType } from "./CosmeticSchemas";

export type PerBomb<T> = T | Record<NukeExplosionType, T>;

export interface EffectSetting {
  key: string;
  label: string;
  help: string;
  min: PerBomb<number>;
  max: PerBomb<number>;
  /**
   * Guides sliders only: a value off the step is not refused. Some defaults are
   * off it, so an editor must show and save a value as it is until the artist
   * moves the slider.
   */
  step: number;
  default: PerBomb<number>;
  integer?: true;
  /** May be left out; the default is used. */
  optional?: true;
  /** Left out = every bomb. */
  bombs?: readonly NukeExplosionType[];
}

export interface EffectStyle {
  type: string;
  label: string;
  about: string;
  /**
   * No new effect may have this style; effects that have it keep it. This is
   * about the style: a shop item's own `retired` says that the item left the
   * shop, whatever its style.
   */
  retired?: true;
  /** The bombs an effect with this style may be for. Left out = every bomb. */
  bombs?: readonly NukeExplosionType[];
  /** For a style with its own shader values, those are in shader order. */
  settings: readonly EffectSetting[];
}

export interface EffectKind {
  maxColors: number;
  needsBomb?: true;
  styles: readonly EffectStyle[];
}

/** The looks of Pixels, which have the same settings. */
const PIXELS_STYLES = ["pixelsSlam", "pixelsSplit", "pixelsSurge"] as const;
export type PixelsStyle = (typeof PIXELS_STYLES)[number];

export function isPixelsStyle(type: string): type is PixelsStyle {
  return (PIXELS_STYLES as readonly string[]).includes(type);
}

/** The new styles with the settings of the old ones, more or less. */
const USUAL_STYLES = [
  "shockwaveRing",
  "sparklesStars",
  ...PIXELS_STYLES,
] as const;

export const NEW_EXPLOSION_STYLES = [
  ...USUAL_STYLES,
  "boil",
  "whorl",
  "shatter",
  "spill",
  "crust",
  "thunder",
  "claw",
  "mushroom",
  "implode",
  "skull",
  "circuit",
  "crystal",
  "bloom",
  "glitch",
  "fireworksPeony",
  "fireworksWillow",
  "fireworksFinale",
] as const;
export type NewExplosionStyle = (typeof NEW_EXPLOSION_STYLES)[number];

/**
 * Whether an explosion has one of the new styles, not one of the three retired
 * ones. Those keep the drawing they were sold with.
 */
export function isNewExplosionStyle<T extends { type: string }>(
  explosion: T,
): explosion is Extract<T, { type: NewExplosionStyle }> {
  return (NEW_EXPLOSION_STYLES as readonly string[]).includes(explosion.type);
}

/** Whether an explosion style is a Sparkles, retired or new. */
export function isSparklesStyle(
  type: string,
): type is "sparkles" | "sparklesStars" {
  return type === "sparkles" || type === "sparklesStars";
}

/** The styles with a pixel size and up to three settings of their own. */
export type KnobStyle = Exclude<
  NewExplosionStyle,
  (typeof USUAL_STYLES)[number]
>;

export function isKnobStyle(type: string): type is KnobStyle {
  return (
    isNewExplosionStyle({ type }) &&
    !(USUAL_STYLES as readonly string[]).includes(type)
  );
}

/**
 * The styles that take more and so smaller art pixels to make out: for a face, thin
 * lines or a ragged edge ("fine"), and for those that also have more in their picture
 * on a hydrogen bomb than on an atom bomb ("crowded"). The largest pixel size follows
 * from it here, and in BlastStyles.ts how many art pixels a small blast has at least.
 */
export const FINE_STYLES: Partial<Record<KnobStyle, "fine" | "crowded">> = {
  shatter: "fine",
  spill: "fine",
  crust: "fine",
  claw: "fine",
  skull: "fine",
  crystal: "fine",
  circuit: "crowded",
  fireworksPeony: "crowded",
  fireworksWillow: "crowded",
  fireworksFinale: "crowded",
};

/**
 * Whether players see the new explosion styles. While off, those show the
 * normal explosion. The three retired styles look the same either way.
 */
export const REDRAWN_EXPLOSIONS_LIVE = false;

const BOMBS: readonly NukeExplosionType[] = ["atom", "hydro", "mirvWarhead"];
// The settings that don't apply to a warhead, which is too small for them.
const NOT_WARHEADS: readonly NukeExplosionType[] = ["atom", "hydro"];

function setting(
  key: string,
  label: string,
  help: string,
  value: PerBomb<number>,
  min: PerBomb<number>,
  max: PerBomb<number>,
  step: number,
  flags: Pick<EffectSetting, "integer" | "optional" | "bombs"> = {},
): EffectSetting {
  return { key, label, help, min, max, step, default: value, ...flags };
}

// ---- Trails, structures, warships, trains and railroads --------------------

const colorSize = setting(
  "colorSize",
  "Colour band size",
  "How wide each band of colour is, in tiles.",
  3,
  0,
  20,
  0.1,
);
const movementSpeed = setting(
  "movementSpeed",
  "Movement speed",
  "How fast the colours move, in tiles a second. 0 keeps them still.",
  2,
  -20,
  20,
  0.1,
);
const frequency = setting(
  "frequency",
  "Colour changes",
  "How many times a second the colour changes.",
  1,
  0,
  10,
  0.1,
);
const radius = setting(
  "radius",
  "Spiral width",
  "How far the strands reach from the path, in tiles.",
  3,
  0.1,
  20,
  0.1,
);
const strands = setting(
  "strands",
  "Strands",
  "How many strands twist around the path.",
  3,
  1,
  8,
  1,
  { integer: true },
);
const rotationSpeed = setting(
  "rotationSpeed",
  "Spin speed",
  "How fast the spiral turns. A negative number turns it the other way.",
  2,
  -10,
  10,
  0.1,
);

/** The gradient and transition styles every effect but explosions has. */
function paletteStyles(
  gradientAbout: string,
  transitionAbout: string,
): EffectStyle[] {
  return [
    {
      type: "gradient",
      label: "Gradient",
      about: gradientAbout,
      settings: [colorSize, movementSpeed],
    },
    {
      type: "transition",
      label: "Transition",
      about: transitionAbout,
      settings: [frequency],
    },
  ];
}

function paletteKind(styles: EffectStyle[]): EffectKind {
  return { maxColors: 8, styles };
}

function trailStyles(): EffectStyle[] {
  return paletteStyles(
    "Bands of colour move along the trail.",
    "The whole trail changes colour.",
  );
}

function spriteKind(thing: string): EffectKind {
  return paletteKind(
    paletteStyles(
      `Bands slide across the ${thing}.`,
      `The whole ${thing} changes colour.`,
    ),
  );
}

// ---- Shockwave, Sparkles, Embers and Pixels --------------------------------

const USUAL_DEFAULTS: Record<
  "size" | "speed" | "thickness",
  PerBomb<number>
> = {
  size: { atom: 210, hydro: 480, mirvWarhead: 210 },
  speed: { atom: 140, hydro: 320, mirvWarhead: 140 },
  thickness: 4,
};

interface Range {
  min: PerBomb<number>;
  max: PerBomb<number>;
}

interface UsualRanges {
  size: Range;
  speed: Range;
  thickness: Range;
  /** The fastest the colours change, either way round. */
  transitionSpeed: number;
}

/**
 * What the retired styles need: every value that the two editors before this
 * list could give, OpenDash's and the one in the debug panel.
 */
const RETIRED_RANGES: UsualRanges = {
  size: { min: 10, max: 800 },
  speed: { min: 1, max: 1000 },
  thickness: { min: 0.1, max: 40 },
  transitionSpeed: 10,
};
const USUAL_RANGES: UsualRanges = {
  size: { min: 10, max: 600 },
  speed: { min: 1, max: 400 },
  thickness: { min: 0.1, max: 15 },
  transitionSpeed: 10,
};
/**
 * The fastest colours for the new Shockwave and Pixels. A light and a dark colour that take turns
 * then flash 2.5 times a second; three is the most that is safe.
 */
const CALM_TRANSITION_SPEED = 5;

function size(
  value: PerBomb<number>,
  { min, max }: Range,
  help = "How wide the effect gets.",
): EffectSetting {
  return setting("size", "Diameter (tiles)", help, value, min, max, 1);
}

// Not how fast the edge moves: that slows down as the effect spreads.
function speed(
  value: PerBomb<number>,
  { min, max }: Range,
  help = "Higher values make the blast shorter. It lasts from 0.1 to 15 seconds.",
): EffectSetting {
  return setting("speed", "Playback speed", help, value, min, max, 1);
}

/** Size, speed, thickness and colour fade. */
function usualSettings(
  thicknessLabel: string,
  thicknessHelp: string,
  defaults = USUAL_DEFAULTS,
  ranges = USUAL_RANGES,
  help: { speed?: string; transitionSpeed?: string } = {},
): EffectSetting[] {
  return [
    size(defaults.size, ranges.size),
    speed(defaults.speed, ranges.speed, help.speed),
    setting(
      "thickness",
      thicknessLabel,
      thicknessHelp,
      defaults.thickness,
      ranges.thickness.min,
      ranges.thickness.max,
      0.1,
    ),
    transitionSpeed(ranges.transitionSpeed, help.transitionSpeed),
  ];
}

function transitionSpeed(
  limit: number,
  help = "0 keeps the colours still. Negative values reverse the order.",
): EffectSetting {
  return setting(
    "transitionSpeed",
    "Colour change speed",
    help,
    0,
    -limit,
    limit,
    0.1,
  );
}

/** For the retired styles, with the range of their editors. */
function density(label: string, help: string): EffectSetting {
  return setting("density", label, help, 300, 1, 2000, 1);
}

/** The retired styles keep the words they were sold with. */
function retiredSettings(
  thicknessLabel: string,
  thicknessHelp: string,
): EffectSetting[] {
  return usualSettings(
    thicknessLabel,
    thicknessHelp,
    USUAL_DEFAULTS,
    RETIRED_RANGES,
    {
      speed:
        "How fast it plays. It lasts the diameter divided by this, in seconds, but never less than 0.1 or more than 15.",
      transitionSpeed:
        "How fast it moves through your colours. 0 keeps them still, and a negative number runs backwards.",
    },
  );
}

/** The styles sold before the new ones. */
const RETIRED_STYLES: EffectStyle[] = [
  {
    type: "shockwave",
    label: "Shockwave (old)",
    about: "A crackling ring that spreads and fades.",
    retired: true,
    settings: retiredSettings("Thickness", "How thick the ring is, in tiles."),
  },
  {
    type: "sparkles",
    label: "Sparkles (old)",
    about: "A burst of twinkling sparkles that spreads and fades.",
    retired: true,
    settings: [
      ...retiredSettings(
        "Thickness",
        "The average size of a sparkle, in tiles.",
      ),
      density("Amount", "Roughly how many sparkles there are."),
    ],
  },
  {
    type: "embers",
    label: "Embers (old)",
    about: "Small square embers that scatter and cool.",
    retired: true,
    settings: [
      ...retiredSettings("Ember size", "How big each ember is, in tiles."),
      density("Amount", "Roughly how many embers there are."),
    ],
  },
];

/** A value for the two bigger bombs, and one for a warhead. */
const bigAndWarhead = (big: number, mirvWarhead: number): ByBomb => ({
  atom: big,
  hydro: big,
  mirvWarhead,
});

/**
 * The new Shockwave. Its warhead has a small ring: a MIRV drops them close
 * together, and one as wide as an atom bomb's would cross all its neighbours.
 */
const RING_SETTINGS: readonly EffectSetting[] = usualSettings(
  "Ring weight",
  "How heavy the ring looks. It isn't in tiles: the ring changes as it spreads.",
  {
    size: { atom: 210, hydro: 480, mirvWarhead: 64 },
    speed: { atom: 140, hydro: 320, mirvWarhead: 120 },
    thickness: bigAndWarhead(4, 2),
  },
  {
    size: { min: bigAndWarhead(10, 48), max: bigAndWarhead(600, 96) },
    speed: { min: bigAndWarhead(1, 90), max: bigAndWarhead(400, 180) },
    thickness: { min: bigAndWarhead(0.1, 1.6), max: bigAndWarhead(15, 3) },
    transitionSpeed: CALM_TRANSITION_SPEED,
  },
);

/**
 * The settings of all three Pixels styles, before withImpact(). Block size and
 * spread stop where they no longer make a difference: see pixelsKnobs() in
 * FxBlastPass.ts, and for a warhead also the limit on slices in pixels() in
 * base.frag.glsl.
 */
const PIXELS_SETTINGS: readonly EffectSetting[] = [
  ...usualSettings(
    "Block size",
    "How big each block is, in tiles.",
    {
      size: { atom: 210, hydro: 250, mirvWarhead: 80 },
      speed: { atom: 140, hydro: 160, mirvWarhead: 100 },
      thickness: { atom: 4, hydro: 7, mirvWarhead: 3 },
    },
    {
      ...USUAL_RANGES,
      thickness: { min: 2, max: 12 },
      transitionSpeed: CALM_TRANSITION_SPEED,
    },
  ),
  setting(
    "density",
    "Spread density",
    "How many ways the loose blocks fly out. Higher leaves smaller gaps.",
    bigAndWarhead(300, 80),
    50,
    bigAndWarhead(400, 100),
    10,
  ),
  setting(
    "dither",
    "Dither",
    "How much neighbouring colours mix along their edges.",
    1,
    0,
    1.5,
    0.05,
    { optional: true },
  ),
];

// ---- The new explosion styles -----------------------------------------------

type ByBomb = Record<NukeExplosionType, number>;

function byBomb(fn: (bomb: NukeExplosionType) => number): ByBomb {
  return {
    atom: fn("atom"),
    hydro: fn("hydro"),
    mirvWarhead: fn("mirvWarhead"),
  };
}

// These are never wider than the damage area (twice the outer radius).
const WIDTH: ByBomb = { atom: 60, hydro: 200, mirvWarhead: 36 };

// With bigger pixels than this there are too few to make out the picture.
const MAX_PIXEL_SIZE: ByBomb = { atom: 3, hydro: 6, mirvWarhead: 1 };
// The same for the styles that take more of them: see FINE_STYLES.
const MAX_FINE_PIXEL_SIZE: Record<"fine" | "crowded", ByBomb> = {
  fine: { ...MAX_PIXEL_SIZE, atom: 2 },
  crowded: { ...MAX_PIXEL_SIZE, atom: 2, hydro: 4 },
};

/**
 * The least and most of Whorl's, Thunder's and Shatter's own settings, in the list and
 * where they are drawn: an item can be stored with others. Every end was checked for
 * shapes that could be misread, and with less bend Thunder looks like Shockwave.
 */
export const WHORL_LIMITS = { curl: [0, 4], width: [0.15, 0.5] } as const;
export const THUNDER_LIMITS = {
  bend: [0.15, 0.4],
  thickness: [0.06, 0.2],
} as const;
export const SHATTER_LIMITS = {
  width: [0.25, 0.48],
  depth: [0.25, 0.7],
} as const;
/**
 * The most petals Bloom has, and points Spill has: twelve could be misread.
 * Drawn small, as warheads are, eleven petals around a dark middle still come close to
 * twelve.
 */
export const MAX_BLOOM_PETALS: ByBomb = { atom: 11, hydro: 11, mirvWarhead: 8 };
export const MAX_SPILL_PEAKS = 11;

/**
 * A style with settings of its own: size, speed, colour change speed and pixel
 * size, then its own settings in shader order, three at most.
 */
function newStyle(
  type: KnobStyle,
  label: string,
  about: string,
  life: [atom: number, hydro: number, mirvWarhead: number],
  hydroPixelSize: number,
  own: EffectSetting[],
): EffectStyle {
  const fine = FINE_STYLES[type];
  const lifeMs: ByBomb = {
    atom: life[0],
    hydro: life[1],
    mirvWarhead: life[2],
  };
  // The speed that reaches full size just as the effect ends.
  const pace = byBomb((b) => Math.round((WIDTH[b] * 1000) / lifeMs[b]));
  return {
    type,
    label,
    about,
    settings: [
      size(
        WIDTH,
        { min: byBomb((b) => Math.round(WIDTH[b] * 0.4)), max: WIDTH },
        "How wide the blast gets. At most, it fills the damage area.",
      ),
      speed(pace, {
        min: byBomb((b) => Math.floor(pace[b] / 2)),
        max: byBomb((b) => pace[b] * 2),
      }),
      transitionSpeed(3),
      setting(
        "pixelSize",
        "Pixel size",
        "How chunky the pixels are.",
        { atom: 1, hydro: hydroPixelSize, mirvWarhead: 1 },
        1,
        fine ? MAX_FINE_PIXEL_SIZE[fine] : MAX_PIXEL_SIZE,
        1,
        { integer: true, optional: true, bombs: NOT_WARHEADS },
      ),
      ...own,
    ],
  };
}

/** One of a new style's own settings. */
function own(
  key: string,
  label: string,
  help: string,
  value: PerBomb<number>,
  min: PerBomb<number>,
  max: PerBomb<number>,
  step: number,
  flags: Pick<EffectSetting, "integer" | "bombs"> = {},
): EffectSetting {
  return setting(key, label, help, value, min, max, step, {
    optional: true,
    ...flags,
  });
}

const COUNT = { integer: true } as const;
const BIG_ONLY = { bombs: NOT_WARHEADS } as const;
const BIG_COUNT = { integer: true, bombs: NOT_WARHEADS } as const;

/** Values for a style that isn't for warheads: the type wants those as well. */
const large = (atom: number, hydro: number): ByBomb => ({
  atom,
  hydro,
  mirvWarhead: atom,
});

const SPARKLES_SETTINGS: readonly EffectSetting[] = [
  size(large(210, 250), { min: large(80, 200), max: large(290, 380) }),
  speed(large(140, 160), { min: large(90, 110), max: large(210, 250) }),
  setting(
    "density",
    "Amount",
    "How many streaks fly out. The mix of big and small stars stays the same.",
    large(72, 80),
    large(24, 32),
    large(112, 136),
    1,
    COUNT,
  ),
  setting(
    "starArm",
    "Star size",
    "How far the points of the biggest stars reach, in blocks.",
    large(5, 6),
    large(3, 4),
    large(7, 8),
    1,
    { integer: true, optional: true },
  ),
  setting(
    "transitionSpeed",
    "Colour change speed",
    "How fast it moves through your colours. 0 keeps them still.",
    0,
    0,
    1,
    0.1,
  ),
];

// Lives in milliseconds: atom, hydrogen, warhead.
const FIRE_LIFE: [number, number, number] = [850, 1200, 670];

/**
 * What Impact starts at on the styles that offer it: those with one clear shape
 * to hold at the start, which is their holdAge in BlastStyles.ts.
 */
const IMPACT: Partial<Record<NewExplosionStyle, PerBomb<number>>> = {
  pixelsSlam: bigAndWarhead(120, 80),
  crystal: bigAndWarhead(120, 80),
  pixelsSplit: 0,
  boil: 0,
  shatter: 0,
  crust: 0,
  thunder: 0,
  claw: 0,
  mushroom: 0,
  skull: 0,
  circuit: 0,
  bloom: 0,
};

/** Puts Impact after a style's other settings, if the style offers it. */
function withImpact(style: EffectStyle): EffectStyle {
  const value = IMPACT[style.type as NewExplosionStyle];
  if (value === undefined) return style;
  const impact = own(
    "hold",
    "Impact hold (ms)",
    "How long the opening shape holds. 0 skips the hold. The total time stays the same.",
    value,
    0,
    200,
    10,
    COUNT,
  );
  return { ...style, settings: [...style.settings, impact] };
}

const NEW_STYLES: EffectStyle[] = [
  {
    type: "shockwaveRing",
    label: "Shockwave",
    about: "A layered ring with an echo ring that breaks apart.",
    settings: RING_SETTINGS,
  },
  {
    type: "sparklesStars",
    label: "Sparkles",
    about: "Streaks burst out, then open into big and small stars.",
    // The game has no room for the stars of a MIRV's hundreds of warheads.
    bombs: NOT_WARHEADS,
    settings: SPARKLES_SETTINGS,
  },
  {
    type: "pixelsSlam",
    label: "Pixels slam",
    about: "Big square blocks land all at once and throw out long spokes.",
    settings: PIXELS_SETTINGS,
  },
  {
    type: "pixelsSplit",
    label: "Pixels split",
    about: "Big square blocks crack into hot plates and fly apart in clusters.",
    settings: PIXELS_SETTINGS,
  },
  {
    type: "pixelsSurge",
    label: "Pixels surge",
    about:
      "Big square blocks burn out from the middle as a broken ring races out.",
    settings: PIXELS_SETTINGS,
  },
  newStyle(
    "boil",
    "Boil",
    "A rolling fireball that swells, opens and burns out.",
    FIRE_LIFE,
    3,
    [
      own(
        "lobes",
        "Lobes",
        "Number of bulges in the fireball.",
        8,
        4,
        10,
        1,
        BIG_COUNT,
      ),
      own(
        "overlap",
        "Overlap",
        "How much the bulges run into each other.",
        1,
        0.7,
        1.4,
        0.05,
        BIG_ONLY,
      ),
      own(
        "burnout",
        "Burnout",
        "How quickly the fire burns away.",
        1.69,
        1,
        2.5,
        0.05,
      ),
    ],
  ),
  newStyle(
    "whorl",
    "Whorl",
    "One ribbon that spirals outwards, then burns away from the middle.",
    FIRE_LIFE,
    3,
    [
      own(
        "curl",
        "Curl",
        "How tightly the ribbon winds.",
        2.18,
        ...WHORL_LIMITS.curl,
        0.05,
      ),
      own(
        "armThickness",
        "Ribbon width",
        "How wide the ribbon is.",
        0.32,
        ...WHORL_LIMITS.width,
        0.01,
        BIG_ONLY,
      ),
    ],
  ),
  newStyle(
    "shatter",
    "Shatter",
    "A bright pane that cracks into uneven pieces, which slide apart.",
    FIRE_LIFE,
    3,
    [
      own(
        "plateWidth",
        "Plate width",
        "How closely the pieces fit. Higher closes the gaps.",
        0.39,
        ...SHATTER_LIMITS.width,
        0.01,
        BIG_ONLY,
      ),
      own(
        "depth",
        "Bevel depth",
        "How deep the cut edges of the pieces look.",
        bigAndWarhead(0.46, 0.6),
        ...SHATTER_LIMITS.depth,
        0.01,
      ),
    ],
  ),
  newStyle(
    "spill",
    "Spill",
    "A ragged splash. Atom and hydrogen bombs also throw droplets.",
    FIRE_LIFE,
    3,
    [
      own(
        "peaks",
        "Peaks",
        "How many points the splash has.",
        7,
        4,
        MAX_SPILL_PEAKS,
        1,
        BIG_COUNT,
      ),
      own(
        "droplets",
        "Drop size",
        "How big the flying droplets are. Their number stays the same.",
        0.093,
        0,
        0.16,
        0.005,
        BIG_ONLY,
      ),
      own(
        "hollowing",
        "Hollowing",
        "How soon a hole opens in the middle. Higher opens it sooner.",
        bigAndWarhead(1.04, 0.7),
        0.6,
        { atom: 1.6, hydro: 1.6, mirvWarhead: 1.3 },
        0.05,
      ),
    ],
  ),
  newStyle(
    "crust",
    "Crust",
    "A molten ball that cools, cracks and falls apart.",
    FIRE_LIFE,
    3,
    [
      own(
        "plateCount",
        "Crack density",
        "How finely the crust is divided. Higher makes more and smaller plates, as far as the pixel size allows.",
        3.45,
        2,
        6,
        0.05,
        BIG_ONLY,
      ),
      own(
        "seams",
        "Seams",
        "How wide the glowing cracks are.",
        0.123,
        0.05,
        0.25,
        0.005,
        BIG_ONLY,
      ),
      own(
        "opening",
        "Opening",
        "How far the plates drift apart.",
        0.75,
        0.4,
        1.2,
        0.05,
      ),
    ],
  ),
  newStyle(
    "thunder",
    "Thunder",
    "A crackling ring of lightning that bursts outwards.",
    FIRE_LIFE,
    3,
    [
      own(
        "bend",
        "Bend",
        "How jagged the lightning is.",
        0.4,
        ...THUNDER_LIMITS.bend,
        0.01,
      ),
      own(
        "boltThickness",
        "Thickness",
        "How thick the lightning is.",
        0.114,
        ...THUNDER_LIMITS.thickness,
        0.005,
      ),
    ],
  ),
  newStyle(
    "claw",
    "Claw",
    "Slashes bursting from one point, best for MIRVs.",
    FIRE_LIFE,
    3,
    [
      own("cuts", "Cuts", "How many cuts there are.", 3, 1, 5, 2, COUNT),
      own(
        "spacing",
        "Spacing",
        "How far apart the cuts are. With a single cut, a low number makes it narrower.",
        0.32,
        0.2,
        0.45,
        0.01,
      ),
      own(
        "cutThickness",
        "Thickness",
        "How thick the cuts are.",
        0.134,
        { atom: 0.06, hydro: 0.06, mirvWarhead: 0.08 },
        0.2,
        0.005,
      ),
    ],
  ),
  newStyle(
    "mushroom",
    "Mushroom",
    "A column of fire lifts a billowing cap above a spreading dust cloud.",
    [1040, 1470, 440],
    1,
    [
      own("capWidth", "Cap width", "How wide the cap is.", 1, 0.7, 1.2, 0.05),
      own(
        "stemWidth",
        "Stem width",
        "How wide the column of fire is.",
        1,
        0.6,
        1.6,
        0.05,
      ),
      own(
        "puffs",
        "Puffs",
        "How many billows make up the cap. A hydrogen bomb has 4 more.",
        7,
        4,
        11,
        1,
        BIG_COUNT,
      ),
    ],
  ),
  newStyle(
    "implode",
    "Implode",
    "Streaks plunge into a dark point that snaps open in a sideways flash.",
    [860, 1120, 380],
    1,
    [
      own(
        "streaks",
        "Streaks",
        "How many streaks plunge inwards. A hydrogen bomb has twice as many.",
        14,
        8,
        24,
        1,
        BIG_COUNT,
      ),
      own(
        "coreRadius",
        "Core radius",
        "How big the dark point is.",
        0.34,
        0.2,
        0.5,
        0.01,
      ),
      own(
        "flareHeight",
        "Flare height",
        "How tall the sideways flash is.",
        1,
        0.6,
        1.5,
        0.05,
      ),
    ],
  ),
  newStyle(
    "skull",
    "Skull",
    "A fireball hollows into a screaming face. Its eyes ignite and the flames carry it away.",
    [1040, 1390, 460],
    1,
    [
      own(
        "flameHeight",
        "Flame height",
        "How tall the flames are.",
        1,
        0.5,
        1.5,
        0.05,
      ),
      own(
        "eyeFire",
        "Eye fire",
        "How fiercely the eyes burn.",
        1,
        0.5,
        1.6,
        0.05,
        BIG_ONLY,
      ),
      own(
        "emberSize",
        "Ember size",
        "How big the embers are.",
        1,
        0.5,
        2,
        0.05,
        BIG_ONLY,
      ),
    ],
  ),
  newStyle(
    "circuit",
    "Circuit",
    "A chip sends pulses along stepped tracks that light up square terminals.",
    [900, 1230, 390],
    1,
    [
      own(
        "tracks",
        "Tracks per side",
        "How many tracks leave each side of the chip. A hydrogen bomb has 2 more on each.",
        3,
        2,
        5,
        1,
        BIG_COUNT,
      ),
      own(
        "trackWidth",
        "Track width",
        "How wide each track is. With more tracks there is less room for wide ones.",
        1.5,
        1,
        3,
        0.5,
      ),
      own(
        "terminalSize",
        "Terminal size",
        "How big the squares at the ends are. With more tracks there is less room for big ones.",
        1,
        0.6,
        1.6,
        0.05,
      ),
    ],
  ),
  newStyle(
    "crystal",
    "Crystal",
    "A fan of quartz prisms shoots up in steps and splits at the tips.",
    [930, 1280, 400],
    1,
    [
      own(
        "prisms",
        "Prisms",
        "How many crystals are in the fan. A hydrogen bomb has 4 more.",
        5,
        3,
        9,
        1,
        BIG_COUNT,
      ),
      own(
        "prismWidth",
        "Prism width",
        "How wide each crystal is.",
        1,
        0.6,
        1.5,
        0.05,
      ),
      own(
        "fanSpread",
        "Fan spread",
        "How far the crystals fan out.",
        1,
        0.6,
        1.4,
        0.05,
      ),
    ],
  ),
  newStyle(
    "bloom",
    "Bloom",
    "Overlapping petals unfold around a bright centre and drift away in layers.",
    [1060, 1450, 450],
    1,
    [
      own(
        "petals",
        "Petals",
        "How many petals the outer layer has.",
        8,
        // The other layers have fewer, but at least 5: see bloom() in
        // pictures.frag.glsl.
        7,
        MAX_BLOOM_PETALS,
        1,
        COUNT,
      ),
      own(
        "petalWidth",
        "Petal width",
        "How wide each petal is.",
        1,
        0.7,
        1.4,
        0.05,
      ),
      own(
        "centreSize",
        "Centre size",
        "How big the bright centre is.",
        0.22,
        0.1,
        0.35,
        0.01,
      ),
    ],
  ),
  newStyle(
    "glitch",
    "Glitch",
    "Strips of a bright blast slide out of alignment and vanish in horizontal cuts.",
    [790, 1080, 360],
    1,
    [
      own(
        "slices",
        "Slices",
        "How many strips the blast is cut into. A hydrogen bomb has twice as many.",
        12,
        6,
        24,
        1,
        BIG_COUNT,
      ),
      own(
        "sideShift",
        "Side shift",
        "How far the strips slide sideways.",
        0.32,
        0,
        0.6,
        0.01,
      ),
      own(
        "echoWidth",
        "Echo width",
        "How wide the coloured echo is.",
        1,
        0.5,
        2,
        0.05,
      ),
    ],
  ),
  newStyle(
    "fireworksPeony",
    "Fireworks peony",
    "A round shell splits into glittering embers as smaller blooms open around it.",
    [1400, 1780, 520],
    1,
    [
      own(
        "bursts",
        "Bursts",
        "How many fireworks go off. A hydrogen bomb has 3 more.",
        5,
        2,
        9,
        1,
        BIG_COUNT,
      ),
      own(
        "rays",
        "Rays",
        "How many sparks fly from each shell.",
        36,
        20,
        56,
        2,
        BIG_COUNT,
      ),
      own(
        "trailLength",
        "Trail length",
        "How long the spark trails are.",
        1,
        0.5,
        1.5,
        0.05,
        BIG_ONLY,
      ),
    ],
  ),
  {
    ...newStyle(
      "fireworksWillow",
      "Fireworks willow",
      "A canopy of fire bends into long trails that rain down through smaller shells.",
      [1500, 1900, 540],
      1,
      [
        own(
          "branches",
          "Branches",
          "How many trails make up the canopy.",
          32,
          20,
          48,
          2,
          BIG_COUNT,
        ),
        own(
          "trailLength",
          "Trail length",
          "How long the trails are.",
          1,
          0.5,
          1.5,
          0.05,
          BIG_ONLY,
        ),
        own(
          "gravity",
          "Gravity",
          "How sharply the trails droop.",
          1,
          0.4,
          1.6,
          0.05,
        ),
      ],
    ),
    // A warhead's thin trails are lost on pale land, even drawn wider. Its small
    // drawing, tinyWillow(), is still there for a better one.
    bombs: NOT_WARHEADS,
  },
  newStyle(
    "fireworksFinale",
    "Fireworks finale",
    "A ring of sparks opens around a star, followed by a quick volley of coloured shells.",
    [1450, 1850, 520],
    1,
    [
      own(
        "shells",
        "Shells",
        "How many shells are in the volley. A hydrogen bomb has 3 more.",
        9,
        3,
        9,
        1,
        BIG_COUNT,
      ),
      own(
        "spread",
        "Spread",
        "How far apart the shells burst.",
        1,
        0.6,
        1.3,
        0.05,
        BIG_ONLY,
      ),
      own(
        "starSize",
        "Star size",
        "How big the star is.",
        0.73,
        0.4,
        1,
        0.01,
        BIG_ONLY,
      ),
    ],
  ),
];

// ---- The list ---------------------------------------------------------------

export const EFFECT_SETTINGS: Record<EffectType, EffectKind> = {
  transportShipTrail: paletteKind(trailStyles()),
  nukeTrail: paletteKind([
    ...trailStyles(),
    {
      type: "spiral",
      label: "Spiral",
      about: "Strands twist around the flight path.",
      settings: [radius, strands, rotationSpeed],
    },
  ]),
  nukeExplosion: {
    maxColors: 4,
    needsBomb: true,
    styles: [...RETIRED_STYLES, ...NEW_STYLES.map(withImpact)],
  },
  structures: spriteKind("building"),
  warship: spriteKind("warship"),
  train: spriteKind("train"),
  railroad: spriteKind("stretch of track"),
};

export function effectStyle(
  effectType: EffectType,
  type: string,
): EffectStyle | undefined {
  return EFFECT_SETTINGS[effectType].styles.find((s) => s.type === type);
}

/** Whether a style, or a setting, is for a bomb. */
export function offersBomb(
  { bombs }: Pick<EffectStyle | EffectSetting, "bombs">,
  bomb: NukeExplosionType,
): boolean {
  return !bombs || bombs.includes(bomb);
}

export function perBomb<T>(value: PerBomb<T>, bomb: NukeExplosionType): T {
  return typeof value === "object" && value !== null
    ? (value as Record<NukeExplosionType, T>)[bomb]
    : value;
}

/**
 * A setting's value as the game uses it: clamped to the bomb's range (and
 * rounded if it counts something), or the default when it isn't a number or
 * the bomb doesn't offer it.
 */
export function readSetting(
  setting: EffectSetting,
  value: unknown,
  bomb: NukeExplosionType,
): number {
  if (
    !offersBomb(setting, bomb) ||
    typeof value !== "number" ||
    Number.isNaN(value)
  ) {
    return perBomb(setting.default, bomb);
  }
  const clamped = Math.min(
    Math.max(value, perBomb(setting.min, bomb)),
    perBomb(setting.max, bomb),
  );
  return setting.integer ? Math.round(clamped) : clamped;
}

/**
 * Checks an effect's attributes against the list. On success, returns a copy
 * holding only what the style and bomb use: leftovers from another style or
 * bomb of the same effect type are dropped, and an optional setting left out
 * stays out. Any other unknown key is refused.
 *
 * `stored` is what an existing effect holds now. An effect may only have a
 * retired style if it is already stored with it. While its style and bomb stay
 * the same, a stored number outside its limits is kept until it is changed.
 */
export function checkEffectAttributes(
  effectType: EffectType,
  attributes: unknown,
  stored?: Record<string, unknown> | null,
):
  | { ok: true; attributes: Record<string, unknown> }
  | { ok: false; error: string } {
  const refuse = (error: string) => ({ ok: false as const, error });
  // Only text is quoted back: turning other input into text can throw.
  if (typeof effectType !== "string") return refuse("Unknown effect type");
  if (!Object.prototype.hasOwnProperty.call(EFFECT_SETTINGS, effectType)) {
    return refuse(`Unknown effect type "${effectType}"`);
  }
  const kind = EFFECT_SETTINGS[effectType];
  if (
    typeof attributes !== "object" ||
    attributes === null ||
    Array.isArray(attributes)
  ) {
    return refuse("Attributes must be an object");
  }
  const input = attributes as Record<string, unknown>;
  if (typeof input.type !== "string") return refuse("Unknown style");
  const style = effectStyle(effectType, input.type);
  if (!style) return refuse(`Unknown style "${input.type}"`);
  if (style.retired && stored?.type !== style.type) {
    return refuse(`${style.label} can't be used for a new effect`);
  }

  const colors = input.colors;
  if (colors === undefined || (Array.isArray(colors) && colors.length === 0)) {
    return refuse("Add at least one colour");
  }
  if (
    !Array.isArray(colors) ||
    // Spread, as every() skips the gaps in a list.
    ![...colors].every((c) => typeof c === "string" && c !== "")
  ) {
    return refuse("Colours must be a list of colours");
  }
  if (colors.length > kind.maxColors) {
    return refuse(`At most ${kind.maxColors} colours`);
  }
  const out: Record<string, unknown> = { type: style.type };

  const bomb = input.nukeType as NukeExplosionType;
  if (kind.needsBomb) {
    if (!BOMBS.includes(bomb)) {
      return refuse("Choose a bomb: atom, hydro or mirvWarhead");
    }
    if (!offersBomb(style, bomb)) {
      return refuse(`${style.label} is only for ${style.bombs!.join(" and ")}`);
    }
    out.nukeType = bomb;
  }
  out.colors = [...colors];

  // Every setting of this effect type: what may be left over in a form.
  const known = new Set(
    kind.styles.flatMap((s) => s.settings.map((setting) => setting.key)),
  );
  known.add("type").add("colors");
  if (kind.needsBomb) known.add("nukeType");
  const unknown = Object.keys(input).find((key) => !known.has(key));
  if (unknown !== undefined) return refuse(`Unknown setting "${unknown}"`);

  const old =
    stored?.type === style.type && (!kind.needsBomb || stored.nukeType === bomb)
      ? stored
      : undefined;
  for (const s of style.settings) {
    // Only explosions have settings limited to some bombs.
    if (!offersBomb(s, bomb)) continue;
    const value = input[s.key];
    if (value === undefined && s.optional) continue;
    const min = perBomb(s.min, bomb);
    const max = perBomb(s.max, bomb);
    const range = `${s.label} must be between ${min} and ${max}`;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return refuse(range);
    }
    if (old?.[s.key] !== value) {
      if (value < min || value > max) return refuse(range);
      if (s.integer && !Number.isInteger(value)) {
        return refuse(`${s.label} must be a whole number`);
      }
    }
    out[s.key] = value;
  }
  return { ok: true, attributes: out };
}
