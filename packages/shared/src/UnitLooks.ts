// The detailed looks of warships, trains, tracks and bombs: names, words, number of
// colours and settings. EffectSettings.ts puts them in the list of every setting.
//
// Imports from EffectSettings must stay type-only: it imports this file.
import type { EffectSetting, EffectStyle } from "./EffectSettings";

/**
 * Whether players see the detailed looks. While off, their units and tracks are the
 * game's normal ones.
 */
export const DETAILED_UNITS_LIVE = false;

// Each list is in the order an editor should show it.
export const SHIP_LOOKS = [
  "hullBand",
  "hullPlain",
  "hullMark",
  "hullRim",
  "sonar",
  "furnace",
  "keel",
  "mosaic",
  "shipRam",
  "shipSpeedboat",
  "shipIcebreaker",
  "shipTrawler",
  "shipHovercraft",
  "shipPaddle",
  "shipFerry",
  "shipSail",
  "shipSubmarine",
  "shipRadar",
  "shipCarrier",
  "shipWhale",
] as const;
export type ShipLook = (typeof SHIP_LOOKS)[number];

export const TRAIN_LOOKS = [
  "trainTwoTone",
  "trainSolid",
  "trainMark",
  "trainPlain",
  "trainShine",
  "trainCircuit",
  "trainFacets",
  "trainWaves",
  "trainFreight",
  "trainLogs",
  "trainPlough",
  "trainTank",
  "trainCoal",
  "trainTram",
  "trainSteam",
  "trainFurnace",
  "trainBullet",
  "trainLantern",
  "trainMine",
  "trainDragon",
] as const;
export type TrainLook = (typeof TRAIN_LOOKS)[number];

export const TRACK_LOOKS = [
  "trackPlain",
  "trackTwoTone",
  "trackTies",
  "trackStriped",
  "trackPolished",
  "trackContacts",
  "trackStuds",
  "trackWaves",
  "trackSignals",
  "trackTimber",
  "trackFrost",
  "trackClamps",
  "trackSleepers",
  "trackInset",
  "trackLights",
  "trackEmbers",
  "trackStripe",
  "trackLamps",
  "trackOre",
  "trackScales",
] as const;
export type TrackLook = (typeof TRACK_LOOKS)[number];

export const BOMB_LOOKS = [
  "rockBomb",
  "rocketBomb",
  "skullBomb",
  "satelliteBomb",
  "seedBomb",
] as const;
export type BombLook = (typeof BOMB_LOOKS)[number];

export type UnitLook = ShipLook | TrainLook | TrackLook | BombLook;

const EFFECT_LOOKS: readonly string[] = [
  ...SHIP_LOOKS,
  ...TRAIN_LOOKS,
  ...TRACK_LOOKS,
];

/**
 * Whether a warship, train or railroad effect's style is a detailed look. Not for
 * bombs: a bomb's look is the `bombStyle` of an explosion, not its style.
 */
export function isUnitLook(
  type: string,
): type is ShipLook | TrainLook | TrackLook {
  return EFFECT_LOOKS.includes(type);
}

/** The settings of a look with more than one frame. One with a single frame has none. */
const MOVES: readonly EffectSetting[] = [
  {
    key: "cycleSeconds",
    label: "Loop time",
    help: "How many seconds the movement takes before it repeats.",
    min: 1.5,
    max: 6,
    step: 0.5,
    default: 2,
  },
];

type Row = readonly [
  label: string,
  about: string,
  colors: number,
  settings?: readonly EffectSetting[],
];

function styles<T extends UnitLook>(
  looks: readonly T[],
  rows: Record<T, Row>,
): readonly EffectStyle[] {
  return looks.map((type) => {
    const [label, about, colors, settings = []] = rows[type];
    return { type, label, about, colors, settings };
  });
}

export const SHIP_LOOK_STYLES = styles(SHIP_LOOKS, {
  hullBand: [
    "Two-tone hull",
    "The rim and a diamond in the middle share a colour.",
    2,
  ],
  hullPlain: ["Plain hull", "The whole ship is one colour.", 1],
  hullMark: ["Centre mark", "A filled diamond sits in the middle.", 2],
  hullRim: ["Contrast rim", "A rim stands out around a plain hull.", 2],
  sonar: ["Ring sweep", "A light sweeps around the rim.", 4, MOVES],
  furnace: ["Rising heat", "Flames rise through the hull.", 4, MOVES],
  keel: [
    "Two-way split",
    "Light splits from the middle into two opposite halves.",
    4,
    MOVES,
  ],
  mosaic: [
    "Shifting facets",
    "Cut plates shift inside a rim made of segments.",
    4,
    MOVES,
  ],
  shipRam: [
    "Ram ship",
    "A raised bow, a ram under the water and a short gun.",
    6,
  ],
  shipSpeedboat: ["Speedboat", "Two engines and a swept-back cockpit.", 6],
  shipIcebreaker: ["Icebreaker", "A tall, wedge-shaped bow.", 6],
  shipTrawler: ["Fishing trawler", "A net hangs from the boom at the back.", 6],
  shipHovercraft: ["Hovercraft", "A big fan above an inflated skirt.", 6],
  shipPaddle: ["Paddle boat", "A wheel at the side and an awning behind.", 6],
  shipFerry: ["Steam ferry", "Two chimneys smoke above lit rooms.", 8, MOVES],
  shipSail: [
    "Sailing ship",
    "The sails swell and the flag flutters.",
    8,
    MOVES,
  ],
  shipSubmarine: [
    "Submarine",
    "The periscope rises and the searchlight sweeps.",
    8,
    MOVES,
  ],
  shipRadar: [
    "Radar ship",
    "The dish turns and a row of lights sweeps.",
    8,
    MOVES,
  ],
  shipCarrier: ["Aircraft carrier", "A jet rolls along the deck.", 8, MOVES],
  shipWhale: [
    "Whale ship",
    "A whale with a cabin on its back beats its tail and spouts.",
    8,
    MOVES,
  ],
});

export const TRAIN_LOOK_STYLES = styles(TRAIN_LOOKS, {
  trainTwoTone: [
    "Two-tone cars",
    "Empty cars have a middle in the other colour.",
    2,
  ],
  trainSolid: ["Solid cars", "Cars change colour when they are loaded.", 2],
  trainMark: [
    "Marked cars",
    "The engine and loaded cars have a middle in the other colour.",
    2,
  ],
  trainPlain: ["Plain cars", "One colour, with a mark on loaded cars.", 2],
  trainShine: ["Metal shine", "A reflection crosses each roof.", 3, MOVES],
  trainCircuit: ["Circuit", "Lights pass from car to car.", 3, MOVES],
  trainFacets: [
    "Facets",
    "Triangles of light appear on opposite sides.",
    2,
    MOVES,
  ],
  trainWaves: ["Waves", "A wave rolls over the roofs.", 2, MOVES],
  trainFreight: [
    "Freight diesel",
    "Exhaust rises from an engine with its cab to one side.",
    5,
    MOVES,
  ],
  trainLogs: ["Log train", "A smoking steam engine pulls logs.", 6, MOVES],
  trainPlough: [
    "Snowplough",
    "Snow sprays up from the engine's sloped blade.",
    6,
    MOVES,
  ],
  trainTank: ["Tank cars", "A smoking engine pulls round tanks.", 6, MOVES],
  trainCoal: [
    "Coal wagons",
    "A low, smoking engine pulls wagons of coal.",
    6,
    MOVES,
  ],
  trainTram: ["Tram", "The windows light up in turn.", 6, MOVES],
  trainSteam: [
    "Passenger steam train",
    "An engine with a working piston pulls lit coaches.",
    8,
    MOVES,
  ],
  trainFurnace: [
    "Furnace train",
    "Flames burn above a pot of molten metal.",
    8,
    MOVES,
  ],
  trainBullet: [
    "Bullet train",
    "Reflections race over a long nose and smooth pods.",
    7,
    MOVES,
  ],
  trainLantern: [
    "Lantern train",
    "A lantern sways at the front of the engine.",
    8,
    MOVES,
  ],
  trainMine: [
    "Mine train",
    "A drill turns in front of wagons of glittering ore.",
    8,
    MOVES,
  ],
  trainDragon: ["Dragon train", "A dragon opens its jaw and blinks.", 8, MOVES],
});

export const TRACK_LOOK_STYLES = styles(TRACK_LOOKS, {
  trackPlain: ["Plain rails", "The whole track is one colour.", 1],
  trackTwoTone: ["Two-tone rails", "Each rail has its own colour.", 2],
  trackTies: ["Contrast ties", "The ties stand out from the rails.", 2],
  trackStriped: ["Striped rails", "Narrow stripes cross the rails.", 2],
  trackPolished: ["Polished ties", "Shiny ties sit between the rails.", 2],
  trackContacts: ["Contacts", "Small contacts line the rails.", 2],
  trackStuds: ["Glass studs", "Studs sit between the rails.", 2],
  trackWaves: ["Wave ties", "The ties are shaped like waves.", 2],
  trackSignals: ["Signal lights", "Small signals stand along the rails.", 4],
  trackTimber: ["Timber ties", "Thick wooden ties hold the rails.", 2],
  trackFrost: ["Frosted joints", "Frost covers the joints.", 3],
  trackClamps: ["Pipe clamps", "Clamps hold the rails down.", 3],
  trackSleepers: ["Wide sleepers", "Wide sleepers lie under the rails.", 2],
  trackInset: ["Inset rails", "The rails are set into the ground.", 3],
  trackLights: ["Passing lights", "Lights run along the track.", 6, MOVES],
  trackEmbers: ["Hot coals", "Coals glow between the rails.", 5, MOVES],
  trackStripe: ["Running stripe", "A stripe runs along the track.", 5, MOVES],
  trackLamps: ["Hanging lamps", "Lamps hang along the track.", 6, MOVES],
  trackOre: ["Ore glints", "Pieces of ore glint between the rails.", 5, MOVES],
  trackScales: ["Moving scales", "Scales ripple along the track.", 5, MOVES],
});

/**
 * A drawing for the bomb of an atom or hydrogen explosion, which are two different
 * pictures. The item names it in `bombStyle`, with its colours in `bombColors`.
 */
export interface BombDrawing {
  type: BombLook;
  label: string;
  about: string;
  /** Exactly how many colours each bomb takes. */
  colors: { atom: number; hydro: number };
}

export const BOMB_DRAWINGS: readonly BombDrawing[] = [
  {
    type: "rockBomb",
    label: "Flaming rock",
    about: "A burning rock. The hydrogen bomb is a planet with a ring.",
    colors: { atom: 7, hydro: 6 },
  },
  {
    type: "rocketBomb",
    label: "Rocket",
    about: "A striped rocket. The hydrogen bomb is a bundle of three.",
    colors: { atom: 6, hydro: 6 },
  },
  {
    type: "skullBomb",
    label: "Skull",
    about: "A skull with a moving jaw. The hydrogen bomb's has horns.",
    colors: { atom: 5, hydro: 4 },
  },
  {
    type: "satelliteBomb",
    label: "Satellite",
    about: "A tilted dish. The hydrogen bomb has solar panels.",
    colors: { atom: 6, hydro: 6 },
  },
  {
    type: "seedBomb",
    label: "Seed pod",
    about: "A split husk of seeds. The hydrogen bomb is an opening flower.",
    colors: { atom: 5, hydro: 7 },
  },
];

/**
 * Which of a track's colours, from 0, its thin line takes when zoomed out: the one
 * that covers most of its picture. In a tie, the first.
 */
export const TRACK_LINE_INK: Readonly<Record<TrackLook, number>> = {
  trackPlain: 0,
  trackTwoTone: 0,
  trackTies: 0,
  trackStriped: 1,
  trackPolished: 0,
  trackContacts: 0,
  trackStuds: 0,
  trackWaves: 0,
  trackSignals: 1,
  trackTimber: 0,
  trackFrost: 1,
  trackClamps: 1,
  trackSleepers: 0,
  trackInset: 0,
  trackLights: 0,
  trackEmbers: 1,
  trackStripe: 0,
  trackLamps: 0,
  trackOre: 2,
  trackScales: 0,
};
