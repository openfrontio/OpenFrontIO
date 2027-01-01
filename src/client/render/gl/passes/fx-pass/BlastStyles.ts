import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  FINE_STYLES,
  type KnobStyle,
  NEW_EXPLOSION_STYLES,
  type NewExplosionStyle,
  type PerBomb,
} from "@openfront/shared/EffectSettings";

/** The shader programs the styles are split between, each built when needed. */
export type BlastGroup = "base" | "shapes" | "pictures" | "skull" | "fireworks";

export interface BlastStyle {
  /** The shader's number for the style. */
  kind: number;
  group: BlastGroup;
  /**
   * The moment (0 to 1) shown when the player asked for reduced motion: when it is
   * whole and easy to make out. Well inside a pose. Pixels can be shown sooner.
   */
  stillAge: number;
  /**
   * Whether a simpler atom or hydrogen bomb uses the small drawing made for
   * warheads. Only where that still looks like the style at their size: the others
   * leave out loose detail instead.
   */
  usesSmall?: boolean;
  /**
   * A style with a pixel size has at least this many art pixels from its
   * middle to its edge.
   */
  minArtPixels: PerBomb<number>;
  /**
   * The age (0 to 1) of its first full bright shape, which Impact holds. Only on
   * the styles that offer Impact. Well inside a pose, unless it is the first one.
   */
  holdAge?: number;
}

/** The normal burst in the item's colours, drawn by the base group. */
export const BURST_KIND = 21;

/** The fewest art pixels: for most styles, and for those in FINE_STYLES. */
const USUAL = 10;
const FINE = {
  fine: 15,
  crowded: { atom: 15, hydro: 25, mirvWarhead: 15 },
};
/** For a single line, which breaks up with fewer, and a pane with narrow cracks. */
const LINE = 18;

/** A style as listed below: without its fewest art pixels, unless it has its own. */
type Listed = Omit<BlastStyle, "minArtPixels"> & Partial<BlastStyle>;

const style = (
  kind: number,
  group: BlastGroup,
  stillAge: number,
  minArtPixels?: PerBomb<number>,
): Listed => ({
  kind,
  group,
  stillAge,
  minArtPixels,
});

/** The same style, whose small drawing also does for a simpler big bomb. */
const small = (of: Listed): Listed => ({ ...of, usesSmall: true });

/** The same style, with a shape for Impact to hold. */
const held = (holdAge: number, of: Listed): Listed => ({
  ...of,
  holdAge,
});
// The second of Boil's 12 poses: a bright ball with a dark rim.
const BALL = 0.125;
// The third: in the second, these are still little more than what they start from.
const OPENING = 0.21;

/**
 * The bombs that are drawn in full even in a crowd or far out, on purpose. Each is one
 * clean shape with nothing loose to leave out, and cheap already. Whorl, Thunder and
 * Shatter have no more on a hydrogen bomb than on an atom bomb; the others leave out what
 * they add there.
 */
export const STAYS_FULL: Partial<
  Record<NewExplosionStyle, readonly NukeExplosionType[]>
> = {
  whorl: ["atom", "hydro"],
  thunder: ["atom", "hydro"],
  shatter: ["atom", "hydro"],
  claw: ["atom"],
  circuit: ["atom"],
  crystal: ["atom"],
  bloom: ["atom"],
  glitch: ["atom"],
};

const LISTED: Record<NewExplosionStyle, Listed> = {
  shockwaveRing: style(30, "base", 0.55),
  sparklesStars: style(31, "base", 0.55),
  pixelsSlam: held(0, style(33, "base", 0.35)),
  pixelsSplit: held(0, style(34, "base", 0.35)),
  pixelsSurge: style(35, "base", 0.35),
  boil: small(held(BALL, style(0, "shapes", 0.54))),
  crust: small(held(OPENING, style(1, "shapes", 0.54))),
  whorl: style(2, "shapes", 0.38, LINE),
  shatter: held(OPENING, style(3, "shapes", 0.38, LINE)),
  thunder: held(OPENING, style(4, "shapes", 0.54, LINE)),
  spill: style(6, "shapes", 0.38),
  claw: held(OPENING, style(7, "shapes", 0.54)),
  mushroom: held(0, style(40, "pictures", 0.42)),
  implode: style(41, "pictures", 0.15),
  circuit: held(0, style(43, "pictures", 0.38)),
  crystal: held(0, style(44, "pictures", 0.45)),
  bloom: held(0, style(45, "pictures", 0.38)),
  glitch: style(47, "pictures", 0.38),
  skull: held(0, style(48, "skull", 0.42)),
  fireworksPeony: style(51, "fireworks", 0.36),
  fireworksWillow: style(52, "fireworks", 0.45),
  fireworksFinale: style(53, "fireworks", 0.36),
};

function fewestArtPixels(type: NewExplosionStyle): PerBomb<number> {
  const fine = FINE_STYLES[type as KnobStyle];
  return LISTED[type].minArtPixels ?? (fine ? FINE[fine] : USUAL);
}

export const BLAST_STYLES = Object.fromEntries(
  NEW_EXPLOSION_STYLES.map((type) => [
    type,
    { ...LISTED[type], minArtPixels: fewestArtPixels(type) },
  ]),
) as Record<NewExplosionStyle, BlastStyle>;
