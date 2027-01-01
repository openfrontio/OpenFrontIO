import { base64url } from "jose";
import { z } from "zod/v4";
import { CardBackgroundAnimationSchema } from "./CardBackgroundAnimation";
import { TrackerStatSchema } from "./CardTrackers";
import {
  BOAT_WAKES_LIVE,
  isNewExplosionStyle,
  isWakeStyle,
  NEW_EXPLOSION_STYLES,
  REDRAWN_EXPLOSIONS_LIVE,
  WAKE_STYLES,
} from "./EffectSettings";
import { decodePatternData } from "./PatternDecoder";
import { PlayerPattern } from "./WireSchemas";

export type Cosmetics = z.infer<typeof CosmeticsSchema>;
export type Pattern = z.infer<typeof PatternSchema>;
export type Flag = z.infer<typeof FlagSchema>;
export type Crown = z.infer<typeof CrownSchema>;
export type Skin = z.infer<typeof SkinSchema>;
export type Pack = z.infer<typeof PackSchema>;
// A real-money currency pack that also carries cosmetics (the starter pack).
export type StarterPack = z.infer<typeof StarterPackSchema>;
// A cosmetic pack: a bundle of cosmetics sold for one hard-currency price
// (distinct from Pack, which is a currency bundle).
export type CosmeticPack = z.infer<typeof CosmeticPackSchema>;
export type CosmeticPackItem = z.infer<typeof CosmeticPackItemSchema>;
export type Subscription = z.infer<typeof SubscriptionSchema>;
// An effect cosmetic of any type — discriminated on effectType (today
// transportShipTrail + nukeTrail + nukeExplosion + structures + warship +
// train + railroad; gains a member per effectType).
export type Effect = z.infer<typeof EffectSchema>;
export type EffectType = z.infer<typeof EffectTypeSchema>;
/** The catalog attribute shape of effects of the given effectType. */
export type EffectAttributesFor<T extends EffectType> = Extract<
  Effect,
  { effectType: T }
>["attributes"];
// Attributes of a transportShipTrail or a nukeTrail with an old style.
export type TrailEffectAttributes = z.infer<typeof TrailEffectAttributesSchema>;
export type TransportShipTrailAttributes = z.infer<
  typeof TransportShipTrailAttributesSchema
>;
// Attributes of a nuke-explosion effect (a detonation FX, not a trail).
export type NukeExplosionAttributes = z.infer<
  typeof NukeExplosionAttributesSchema
>;
// Attributes of a structures effect (recolors structure icons, not a trail).
export type StructuresEffectAttributes = z.infer<
  typeof StructuresEffectAttributesSchema
>;
// Attributes of a warship effect (recolors warship sprites, not a trail).
export type WarshipEffectAttributes = z.infer<
  typeof WarshipEffectAttributesSchema
>;
// Attributes of a train effect (recolors train sprites, not a trail).
export type TrainEffectAttributes = z.infer<typeof TrainEffectAttributesSchema>;
// Attributes of a railroad effect (recolors railroad tracks, not a trail).
export type RailroadEffectAttributes = z.infer<
  typeof RailroadEffectAttributesSchema
>;
export type PatternName = z.infer<typeof CosmeticNameSchema>;
export type Product = z.infer<typeof ProductSchema>;
export type ColorPalette = z.infer<typeof ColorPaletteSchema>;
export type PatternData = z.infer<typeof PatternDataSchema>;

export const ProductSchema = z.object({
  productId: z.string(),
  priceId: z.string(),
  price: z.string(),
});

export const CosmeticNameSchema = z
  .string()
  .regex(/^[a-z0-9_]+$/)
  .max(32);

export const PatternDataSchema = z
  .string()
  .max(1403)
  .base64url()
  .refine(
    (val) => {
      try {
        decodePatternData(val, base64url.decode);
        return true;
      } catch (e) {
        if (e instanceof Error) {
          console.error(JSON.stringify(e.message, null, 2));
        } else {
          console.error(String(e));
        }
        return false;
      }
    },
    {
      message: "Invalid pattern",
    },
  );

export const ColorPaletteSchema = z.object({
  name: z.string(),
  primaryColor: z.string(),
  secondaryColor: z.string(),
});

// A store sale. While one covers an item, the item's priceHard/priceSoft are
// already the sale price (what the purchase endpoints charge); listPriceHard/
// listPriceSoft carry the price before it, and `promotion` names the sale.
export const PromotionSchema = z.object({
  id: z.string(),
  name: z.string(),
  percentOff: z.number(),
  // For a flash sale, when the current item's discount ends and the next
  // item's starts.
  endsAt: z.string(),
  // A flash sale discounts one item at a time, the same for every player,
  // a new one every slot. Absent on a store-wide or scoped sale.
  kind: z.literal("flash").optional(),
});
export type Promotion = z.infer<typeof PromotionSchema>;

// Store rarities, plus "oneofone" for a bespoke 1 of 1 card item. Loose: an
// unknown rarity still parses (it renders as common).
export const RaritySchema = z
  .enum(["common", "uncommon", "rare", "epic", "legendary", "oneofone"])
  .or(z.string());

// Where an earned cosmetic comes from (a season's free track, a quest, an Elo
// tier…), shown in place of a price. `label` is the API's display text.
export const UnlockSourceSchema = z.object({
  kind: z.string(),
  label: z.string(),
});
export type UnlockSource = z.infer<typeof UnlockSourceSchema>;

// An item's place in the store catalog (cosmetics.json v8). Every field is
// optional: absent on an older API, and on a permanent item. Mirrors the
// API's ItemAvailabilityJsonSchema (lib/storeCatalog/CatalogJson.ts). Every
// field is lenient: a value this client can't read (a `null`, a number)
// drops that field alone, never the item or the whole catalog.
export const ItemAvailabilitySchema = z.object({
  // Absent means permanent. Loose like RaritySchema: a kind this client
  // doesn't know still parses (and is treated as permanent).
  availability: z
    .enum(["rotation", "season", "limited"])
    .or(z.string())
    .optional()
    .catch(undefined),
  // A swap item's: only while it's an announced leaver, then the next swap.
  // A season or limited item's: the end of its window. Judged against
  // serverNow(): at or past it the item can't be bought.
  availableUntil: z.string().optional().catch(undefined),
  // A retired swap item, live (announced leaving) or not. Any other value
  // (a later API's `false`, say) reads as absent rather than failing the
  // whole catalog.
  retired: z.literal(true).optional().catch(undefined),
  // An old item that joined the swap: shown as "Classic". Read like retired.
  classic: z.literal(true).optional().catch(undefined),
  // Limited items only; season items read them on the `season` block.
  leavingSoonFrom: z.string().optional().catch(undefined),
  lastChanceFrom: z.string().optional().catch(undefined),
});
export type ItemAvailability = z.infer<typeof ItemAvailabilitySchema>;

// The weekly swap (cosmetics.json v8 `catalog`). Keys are store analytics
// keys ("flag:<name>", "effect:<responseKey>:<name>", "cosmeticPack:<name>").
export const CatalogBlockSchema = z.object({
  // The live week's swap day, YYYY-MM-DD.
  weekKey: z.string(),
  startsAt: z.string(),
  nextSwapAt: z.string(),
  leavingAnnouncedAt: z.string(),
  // Empty until leavingAnnouncedAt. A `why` this client doesn't know (a
  // later API's) parses, so the block survives; the store skips the entry.
  leaving: z.array(
    z.object({
      key: z.string(),
      why: z.enum(["rotating", "retired"]).or(z.string()),
    }),
  ),
  arrived: z.array(
    z.object({
      key: z.string(),
      why: z.enum(["new", "back", "classic"]).or(z.string()),
    }),
  ),
});
export type CatalogBlock = z.infer<typeof CatalogBlockSchema>;

// The store season running now (cosmetics.json v8 `season`).
export const SeasonBlockSchema = z.object({
  slug: z.string(),
  name: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  leavingSoonFrom: z.string(),
  lastChanceFrom: z.string(),
  // The season's items on sale: all of them leave when it ends.
  leavingSoon: z.array(z.string()),
});
export type SeasonBlock = z.infer<typeof SeasonBlockSchema>;

// The calendar season's display row (cosmetics.json `seasonal`): Halloween,
// Christmas or Valentine's Day, present only while one runs. Display only:
// nothing about what sells changes with it. Keys are store keys, like the
// swap's. A season this client doesn't know fails the enum and drops the
// block alone (no row), never the catalog.
export const SeasonalBlockSchema = z.object({
  season: z.enum(["halloween", "christmas", "valentines"]),
  // The first instant after the season (exclusive end, ISO). An unreadable
  // one fails the block, which is then dropped alone.
  until: z
    .string()
    .refine((value) => Number.isFinite(Date.parse(value)), "unreadable date"),
  keys: z.array(z.string()),
});
export type SeasonalBlock = z.infer<typeof SeasonalBlockSchema>;
export type SeasonalSeason = SeasonalBlock["season"];

const CosmeticSchema = ItemAvailabilitySchema.extend({
  name: CosmeticNameSchema,
  affiliateCode: z.string().nullable().optional(),
  product: ProductSchema.nullable(),
  priceSoft: z.number().optional(),
  priceHard: z.number().optional(),
  listPriceSoft: z.number().optional(),
  listPriceHard: z.number().optional(),
  promotion: PromotionSchema.optional(),
  // Present only while the item is new to the store (added in the last 14
  // days): when it stops being new. Compare with the clock (isNew), since
  // the catalog is cached.
  newUntil: z.string().optional(),
  artist: z.string().optional(),
  // Whether the artist declared they used generative AI making this. Present only when they
  // actually answered: the catalogue omits the field for everything nobody was asked about, so
  // absent means "unknown", never "no". Shown beside the artist credit in <cosmetic-info>.
  aiDisclosed: z.boolean().optional(),
  rarity: RaritySchema,
  // Granted to Steam owners rather than sold.
  steamExclusive: z.boolean().optional(),
});

export const PatternSchema = CosmeticSchema.extend({
  pattern: PatternDataSchema,
  colorPalettes: z
    .object({
      name: z.string(),
      isArchived: z.boolean(),
      steamExclusive: z.boolean().optional(),
    })
    .array()
    .optional(),
});

export const FlagSchema = CosmeticSchema.extend({
  url: z.string(),
});

// The player card itself: owning one puts a card on the end screens.
export const PlayerCardItemSchema = CosmeticSchema.extend({
  description: z.string().optional(),
});

// One stat a card can show; the cosmetic's name is the stat.
export const CardTrackerSchema = CosmeticSchema.extend({
  stat: TrackerStatSchema,
});

export const CardBackgroundSchema = CosmeticSchema.extend({
  // The 2800×400 base image.
  url: z.string(),
  // How it animates; a static background has none. Lenient: an animation
  // that fails validation is dropped, so that background shows still and
  // the rest of the catalogue is unaffected.
  animation: CardBackgroundAnimationSchema.optional().catch(undefined),
  unlockSource: UnlockSourceSchema.optional(),
});

export const CardTitleSchema = CosmeticSchema.extend({
  text: z.string(),
  accent: z.string().optional(),
  unlockSource: UnlockSourceSchema.optional(),
});

export const TauntSchema = CosmeticSchema.extend({
  tauntKind: z.enum(["icon", "card"]),
  // Which built-in animation plays (the presets ship with the taunt UI).
  preset: z.string(),
  url: z.string().optional(),
  unlockSource: UnlockSourceSchema.optional(),
});

export type PlayerCardItem = z.infer<typeof PlayerCardItemSchema>;
export type CardTracker = z.infer<typeof CardTrackerSchema>;
export type CardBackground = z.infer<typeof CardBackgroundSchema>;
export type CardTitle = z.infer<typeof CardTitleSchema>;
export type Taunt = z.infer<typeof TauntSchema>;

// Whether the player owns the card. The one check the game server and the
// client both use. Any background is the card (no catalogue sells the card
// on its own); a playerCard flare still counts.
export function ownsPlayerCard(flares: readonly string[]): boolean {
  return flares.some(
    (f) => f.startsWith("playerCard:") || f.startsWith("cardBackground:"),
  );
}

// The background a card shows: the saved one while it's owned and `known`
// (in the catalogue), else undefined. A background is the card, so undefined
// means the player has no card equipped and none is shown, whatever title and
// trackers are saved. A player who never saved a card gets a first background
// from the API, not here. The game server, the Account page and the Inventory
// all go through this so they agree; `known` is required because skipping the
// catalogue check is how they drifted apart.
export function effectiveCardBackground(
  saved: string | null | undefined,
  flares: readonly string[],
  known: (name: string) => boolean,
): string | undefined {
  if (
    saved !== null &&
    saved !== undefined &&
    known(saved) &&
    flares.includes(`cardBackground:${saved}`)
  ) {
    return saved;
  }
  return undefined;
}

// The one tracker rule: the API names every tracker by its stat, the shop
// grants it as cardTracker:<name>, and the saved loadout and the game key it
// on the stat. A catalogue entry where name and stat differ could be bought
// but never shown, so nothing offers, sells or keeps it.
export function cardTrackerNamedByStat(t: {
  name: string;
  stat: string;
}): boolean {
  return t.name === t.stat;
}

export const CrownSchema = CosmeticSchema.extend({
  url: z.string(),
});

export const SkinSchema = CosmeticSchema.extend({
  url: z.string(),
});

// "effects" is a cosmetic category alongside skins/flags. The catalog is nested
// effects[effectType][effectName], and each effect also carries an effectType
// field matching its outer key (so an Effect can stand alone / discriminate).
// effectTypes are listed explicitly in CosmeticsSchema so each type's attributes
// stay precisely typed; an effectType the client doesn't list is dropped at parse
// (the UI only handles EFFECT_TYPES), so a new server-side effectType never fails
// the whole cosmetics parse.
export const EFFECT_TYPES = [
  "transportShipTrail",
  "nukeTrail",
  "nukeExplosion",
  "structures",
  "warship",
  "train",
  "railroad",
] as const;
export const EffectTypeSchema = z.enum(EFFECT_TYPES);

// The subset of effect types that render as trails through the shared trail
// palette (their attributes are TrailEffectAttributes, plus each type's newer
// styles; block order matches trail.frag.glsl — transportShipTrail=0,
// nukeTrail=1). nukeExplosion is an effect type but NOT a trail: it's a
// detonation FX with its own attributes and renders through the FX shockwave
// pass, so it's excluded here.
export const TRAIL_EFFECT_TYPES = ["transportShipTrail", "nukeTrail"] as const;
export type TrailEffectType = (typeof TRAIL_EFFECT_TYPES)[number];

// The first trail styles, discriminated on `type`. Shared by every trail
// effectType (transport-ship trails, nuke trails, …) — the attributes are the
// same; only the unit whose trail they color differs. Players own items with
// them, so what they accept must not change.
//  - "gradient": the colors form a spatial gradient banded along the trail.
//    `colorSize` = band width in tiles (larger = bigger bands); `movementSpeed`
//    = how fast the bands scroll, in tiles/sec (0 = static).
//  - "transition": the whole trail is one color at a time, cross-fading through
//    the color list over time. `frequency` = color changes per second.
//  - "spiral": a 3D vortex of helix strands around the unit's path, projected
//    onto the map — strands emerge from the unit, flare to full width, and
//    spin with depth shading (facing segments bright, receding ones dark).
//    `radius` = helix amplitude in tiles; `strands` = number of strands (the
//    renderer rounds and clamps to [1, 8]); `rotationSpeed` = how fast the vortex spins, in
//    radians per second; the palette wraps once around the vortex
//    circumference. radius must be positive (the geometry degenerates
//    otherwise), so a non-positive value drops the entry like the enums. The
//    vortex geometry is only rendered for nuke trails (as ribbons above the
//    stamped trail); a spiral ship trail renders as a flat line in the first
//    color.
// solid = a single-color list; rainbow = the spectrum as a gradient. Colors are
// unvalidated strings here; the renderer drops any it can't parse (and an empty
// list falls back to the player's territory color).
const TRAIL_SHAPES = [
  z.object({
    type: z.literal("gradient"),
    colors: z.array(z.string()),
    colorSize: z.number(),
    movementSpeed: z.number(),
  }),
  z.object({
    type: z.literal("transition"),
    colors: z.array(z.string()),
    frequency: z.number(),
  }),
  z.object({
    type: z.literal("spiral"),
    colors: z.array(z.string()),
    radius: z.number().positive(),
    strands: z.number().positive(),
    rotationSpeed: z.number(),
  }),
] as const;
export const TrailEffectAttributesSchema = z.discriminatedUnion(
  "type",
  TRAIL_SHAPES,
);

/**
 * The first trail styles and newer ones, which keep their settings as written. A
 * bad or missing setting is clamped or replaced by its default when read, so it
 * never drops the item. A style this client doesn't know does.
 */
function trailSchemaWith<const T extends readonly [string, ...string[]]>(
  styles: T,
) {
  return z.discriminatedUnion("type", [
    ...TRAIL_SHAPES,
    z.looseObject({ type: z.enum(styles), colors: z.array(z.string()) }),
  ]);
}

export const TransportShipTrailAttributesSchema = trailSchemaWith(WAKE_STYLES);

// The bomb a nuke-explosion effect applies to. The store/selection UI groups
// nukeExplosion effects into one tab per type. Enum, so an effect for a bomb
// this client doesn't know is dropped by lenientRecord (not rendered wrong).
export const NUKE_EXPLOSION_TYPES = ["atom", "hydro", "mirvWarhead"] as const;
export type NukeExplosionType = (typeof NUKE_EXPLOSION_TYPES)[number];

// A nuke-explosion effect — a detonation FX, not a trail. `type` picks the
// visual (an expanding "shockwave" ring, a firework burst of twinkling
// "sparkles", or "embers", a top-down pixel ember splash sharing the sparkles
// fields) and `nukeType` the bomb; a value this client can't render is
// dropped by lenientRecord instead of rendering wrong. Shared knobs:
// `colors` is the palette; size (final effect width in tiles), speed (tiles/s
// the width grows), thickness (ring band thickness — or average sparkle/ember
// size, glints vary ±50% around it — in tiles), and transitionSpeed (palette
// colors/s) drive the animation. Sparkles and embers also take density —
// roughly how many sparkles/embers the burst contains. size, thickness, and
// density must be positive — a non-positive value hits undefined shader
// behavior, so the entry is dropped like the enums; the renderer clamps speed
// and density.
//
// Those three are retired (see EffectSettings): players own them, so what they
// accept must not change. The newer styles share one member: it asks only that
// the required keys are there, and keeps the style's own settings as written. A
// bad value is clamped or replaced by its default when read, never dropped.
const RequiredValueSchema = z.custom<unknown>((v) => v !== undefined);

export const NukeExplosionAttributesSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("shockwave"),
    nukeType: z.enum(NUKE_EXPLOSION_TYPES),
    colors: z.array(z.string()),
    size: z.number().positive(),
    speed: z.number(),
    thickness: z.number().positive(),
    transitionSpeed: z.number(),
  }),
  z.object({
    type: z.literal("sparkles"),
    nukeType: z.enum(NUKE_EXPLOSION_TYPES),
    colors: z.array(z.string()),
    size: z.number().positive(),
    speed: z.number(),
    thickness: z.number().positive(),
    transitionSpeed: z.number(),
    density: z.number().positive(),
  }),
  z.object({
    type: z.literal("embers"),
    nukeType: z.enum(NUKE_EXPLOSION_TYPES),
    colors: z.array(z.string()),
    size: z.number().positive(),
    speed: z.number(),
    thickness: z.number().positive(),
    transitionSpeed: z.number(),
    density: z.number().positive(),
  }),
  z.looseObject({
    type: z.enum(NEW_EXPLOSION_STYLES),
    nukeType: z.enum(NUKE_EXPLOSION_TYPES),
    colors: z.array(z.string()),
    size: RequiredValueSchema,
    speed: RequiredValueSchema,
    transitionSpeed: RequiredValueSchema,
  }),
]);

const TransportShipTrailEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("transportShipTrail"),
  attributes: TransportShipTrailAttributesSchema,
  url: z.string().optional(),
});

const NukeTrailEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("nukeTrail"),
  attributes: TrailEffectAttributesSchema,
  url: z.string().optional(),
});

const NukeExplosionEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("nukeExplosion"),
  attributes: NukeExplosionAttributesSchema,
  url: z.string().optional(),
});

// Structures-effect attributes, discriminated on `type`. Structurally the
// same shapes as the trail attributes today, but structures are not trails —
// separate schema, and the spatial semantics differ:
//  - "gradient": the palette spans each structure icon's diagonal once (a
//    visible gradient across the shape), sliding one full cycle every
//    colorSize · count / movementSpeed seconds (the trail-equivalent pace).
//  - "transition": the whole icon is one color at a time, cross-fading through
//    the list. `frequency` = color changes per second.
// Colors are unvalidated strings; the renderer drops any it can't parse (and
// an empty list leaves the structure on its normal player color).
export const StructuresEffectAttributesSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("gradient"),
    colors: z.array(z.string()),
    colorSize: z.number(),
    movementSpeed: z.number(),
  }),
  z.object({
    type: z.literal("transition"),
    colors: z.array(z.string()),
    frequency: z.number(),
  }),
]);

// Recolors the owner's structures (city, port, factory, defense post, SAM,
// silo) with gradient / transition styles. Shown while the owner's territory
// is hovered; structures otherwise keep their normal player colors.
const StructuresEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("structures"),
  attributes: StructuresEffectAttributesSchema,
  url: z.string().optional(),
});

// Warship-effect attributes: the same gradient/transition shapes and
// icon-space semantics as the structures effect (the palette spans the sprite
// once for "gradient"; "transition" cross-fades the whole sprite), so the
// schema is shared rather than re-declared.
export const WarshipEffectAttributesSchema = StructuresEffectAttributesSchema;

// Recolors the owner's warships with gradient / transition styles. Unlike the
// hover-gated structures effect, warships are few and mobile, so the effect
// renders whenever the warship does; combat signals (the attacking-red
// override, the retreat blink) take priority over the cosmetic.
const WarshipEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("warship"),
  attributes: WarshipEffectAttributesSchema,
  url: z.string().optional(),
});

// Train-effect attributes: the same gradient/transition shapes as the trail
// effects, with trail (world-space) semantics — a train is a line of tiny
// sprites, so "gradient" bands the map like a trail (colorSize = band width in
// tiles, movementSpeed = tiles/sec) and runs along the whole train;
// "transition" cross-fades every car.
export const TrainEffectAttributesSchema = StructuresEffectAttributesSchema;

// Recolors the owner's trains (engine and carriages) with gradient /
// transition styles. Always visible, like the warship effect. Train sprites
// are tiny and the engine is drawn entirely in the border band, so the effect
// recolors both bands (border band darkened) rather than just the fill.
const TrainEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("train"),
  attributes: TrainEffectAttributesSchema,
  url: z.string().optional(),
});

// Railroad-effect attributes: the same gradient/transition shapes as the
// trail effects, with trail (world-space) semantics — rails are static map
// geometry, so "gradient" bands the map like a trail (colorSize = band width
// in tiles, movementSpeed = tiles/sec) and "transition" cross-fades the
// whole track.
export const RailroadEffectAttributesSchema = StructuresEffectAttributesSchema;

// Recolors railroad tracks on the owner's territory with gradient / transition
// styles (rails are colored by the tile owner, so the effect follows that).
// Like the structures effect, shown while the owner's territory is hovered
// and always for the local player.
const RailroadEffectSchema = CosmeticSchema.extend({
  effectType: z.literal("railroad"),
  attributes: RailroadEffectAttributesSchema,
  url: z.string().optional(),
});

// Any catalog effect, discriminated on effectType. Add a member per effectType.
export const EffectSchema = z.discriminatedUnion("effectType", [
  TransportShipTrailEffectSchema,
  NukeTrailEffectSchema,
  NukeExplosionEffectSchema,
  StructuresEffectSchema,
  WarshipEffectSchema,
  TrainEffectSchema,
  RailroadEffectSchema,
]);

/**
 * True for effects that render through the shared trail palette. Narrows the
 * Effect union so callers can treat `attributes` as trail attributes; a
 * nukeExplosion (or any future non-trail effect) returns false.
 */
export function isTrailEffect(
  effect: Effect,
): effect is Extract<Effect, { effectType: TrailEffectType }> {
  return (TRAIL_EFFECT_TYPES as readonly string[]).includes(effect.effectType);
}

/**
 * Whether effects with this style wait for a switch in EffectSettings.ts. The catalogue
 * may have them already, and the server knows them, but until the switch is on the game
 * can't draw them as designed. So nobody is shown, sold or given one: see
 * ListedCosmetics.ts. A kind with a switch of its own adds its new styles here. The
 * styles that were on sale before never wait.
 */
export function isWaitingStyle(effectType: EffectType, style: string): boolean {
  switch (effectType) {
    case "transportShipTrail":
      return !BOAT_WAKES_LIVE && isWakeStyle(style);
    case "nukeExplosion":
      return !REDRAWN_EXPLOSIONS_LIVE && isNewExplosionStyle({ type: style });
    default:
      return false;
  }
}

/** Narrows an Effect to a nuke-explosion effect (exposes its nukeType). */
export function isNukeExplosionEffect(
  effect: Effect,
): effect is Extract<Effect, { effectType: "nukeExplosion" }> {
  return effect.effectType === "nukeExplosion";
}

/**
 * A player selects one effect per "slot". A slot is the effectType itself for
 * per-type effects (transportShipTrail, nukeTrail, structures, warship, train,
 * railroad) and the nukeType for nuke explosions (atom, hydro, mirvWarhead) — so a player can
 * equip a distinct explosion per bomb. Returns the effectType a slot resolves
 * to for catalog lookup, or undefined for an unknown/stale slot (e.g. a bare
 * "nukeExplosion" key from before the per-nukeType split).
 */
export function effectTypeForSlot(slot: string): EffectType | undefined {
  if ((NUKE_EXPLOSION_TYPES as readonly string[]).includes(slot)) {
    return "nukeExplosion";
  }
  if (
    (EFFECT_TYPES as readonly string[]).includes(slot) &&
    slot !== "nukeExplosion"
  ) {
    return slot as EffectType;
  }
  return undefined;
}

/**
 * Whether `effect` may occupy selection `slot`: the slot's effectType matches,
 * and for a nuke-explosion slot the effect's nukeType matches the slot (so an
 * atom effect can only sit in the atom slot, etc.).
 */
export function effectMatchesSlot(effect: Effect, slot: string): boolean {
  if (effect.effectType !== effectTypeForSlot(slot)) return false;
  if (isNukeExplosionEffect(effect)) return effect.attributes.nukeType === slot;
  return true;
}

/**
 * Resolve a selection slot + effect name against the catalog: look up the
 * slot's effectType (effectTypeForSlot) and require the found effect to fit
 * the slot (effectMatchesSlot). Returns undefined for an unknown slot, a
 * missing effect, or a slot mismatch.
 */
export function findEffectForSlot(
  cosmetics: Cosmetics | null | undefined,
  slot: string,
  name: string,
): Effect | undefined {
  const effectType = effectTypeForSlot(slot);
  const effect = effectType
    ? findEffect(cosmetics, effectType, name)
    : undefined;
  return effect && effectMatchesSlot(effect, slot) ? effect : undefined;
}

// Slots put nukeType and effectType names in one flat string namespace
// (effectTypeForSlot disambiguates by list membership), so the two enums must
// stay disjoint — a nukeType named like an effectType would silently hijack
// that slot. This guard fails the build if they ever collide.
type _SlotCollision = Extract<NukeExplosionType, EffectType>;
const _SLOT_NAMESPACES_DISJOINT: _SlotCollision extends never ? true : false =
  true;
void _SLOT_NAMESPACES_DISJOINT;

/**
 * A record that drops entries failing `schema` instead of failing the whole
 * parse. Used for the effect catalog: a newer effect the server ships before
 * this client is updated to understand it is skipped rather than taking patterns,
 * flags, and skins down with it.
 */
function lenientRecord<T extends z.ZodType>(schema: T) {
  return z.record(z.string(), z.unknown()).transform((rec) => {
    const out: Record<string, z.infer<T>> = {};
    for (const [key, value] of Object.entries(rec)) {
      const parsed = schema.safeParse(value);
      if (parsed.success) out[key] = parsed.data;
    }
    return out;
  });
}

export const PackSchema = CosmeticSchema.extend({
  displayName: z.string(),
  currency: z.enum(["hard", "soft"]),
  amount: z.number().int().positive(),
  bonusAmount: z.number().int().nonnegative(),
  // The Google Play product this pack is sold as in the Android app. Only
  // hard-currency packs sold on Play carry one; the app lists no other pack.
  googleProductId: z.string().optional(),
});

// One member of a cosmetic pack: a reference to a cosmetic elsewhere in the
// same catalog by (type, name). patterns/flags/skins/crowns live in
// `<type>s[name]`; an effect is found by name across effects[*] (the item
// does not carry its effectType). A pattern item names the colour palette
// it grants ("pattern:<name>:<palette>", the same flare a single purchase
// grants); without one it is the legacy uncoloured variant. The referenced
// cosmetic may be absent (it was deleted after the listing was cached) or
// not sold on its own — the pack is rendered from its items, never gated on
// the item's own price.
export const CosmeticPackItemSchema = z.object({
  type: z.enum([
    "pattern",
    "flag",
    "skin",
    "crown",
    "effect",
    "playerCard",
    "cardTracker",
    "cardBackground",
    "cardTitle",
    "taunt",
  ]),
  name: CosmeticNameSchema,
  colorPalette: z.string().optional(),
});

// A bundle of cosmetics bought in one hard-currency transaction
// (POST /shop/purchase/pack). `name` is the slug sent to that endpoint. Only
// packs that are for sale are listed. The price is the pack's own, not the
// sum of its items; packs never have a soft-currency price.
export const CosmeticPackSchema = z.object({
  name: CosmeticNameSchema,
  displayName: z.string(),
  description: z.string(),
  priceHard: z.number(),
  // Present only while a sale covers the pack; priceHard is then the sale price.
  listPriceHard: z.number().optional(),
  promotion: PromotionSchema.optional(),
  // As on a cosmetic: present only while the pack is new.
  newUntil: z.string().optional(),
  rarity: RaritySchema,
  // As on a cosmetic; a pack is never `retired` or `classic` (packs stay
  // out of the swap).
  availability: ItemAvailabilitySchema.shape.availability,
  availableUntil: ItemAvailabilitySchema.shape.availableUntil,
  leavingSoonFrom: ItemAvailabilitySchema.shape.leavingSoonFrom,
  lastChanceFrom: ItemAvailabilitySchema.shape.lastChanceFrom,
  items: CosmeticPackItemSchema.array(),
});

// The starter pack: a currency pack that also grants cosmetics, sold once per
// player. `percentOff` is sent only when it is worth advertising (10 or more);
// anything else reads as absent instead of failing the pack.
export const StarterPackSchema = PackSchema.extend({
  items: CosmeticPackItemSchema.array().min(1),
  percentOff: z.number().int().min(10).max(99).optional().catch(undefined),
});

export const SubscriptionSchema = CosmeticSchema.extend({
  description: z.string(),
  priceMonthly: z.number(),
  dailySoftCurrency: z.number(),
  dailyHardCurrency: z.number(),
  // Plutonium paid at the start of every paid month. Named for when it was
  // paid once, on subscribing.
  hardCurrencySignupBonus: z.number(),
  // Ranked play limits are gone; still sent by the API until a later release.
  unlimitedRanked: z.boolean().optional(),
  // Whether this tier lets subscribers list custom lobbies publicly
  // (advertised on the store tile).
  canCreatePublicLobbies: z.boolean(),
  // Only Steam licence holders may buy this tier; the server enforces it.
  requiresSteamLicence: z.boolean().optional().default(false),
});

// Schema for resources/cosmetics/cosmetics.json
export const CosmeticsSchema = z.object({
  colorPalettes: z.record(z.string(), ColorPaletteSchema).optional(),
  patterns: z.record(z.string(), PatternSchema),
  flags: z.record(z.string(), FlagSchema),
  crowns: z.record(z.string(), CrownSchema).optional(),
  skins: z.record(z.string(), SkinSchema).optional(),
  // Grouped by effectType. Each effect also carries its own effectType (matching
  // this outer key) so an Effect stands alone and EffectSchema can discriminate
  // on it. Add a key per new effectType. Forward-compat: a brand-new effectType
  // key is ignored (z.object strips keys it doesn't list), and lenientRecord
  // extends that to new entries under a known effectType (a dropped effect just
  // degrades to "no effect" — the trail keeps its territory color).
  effects: z
    .object({
      transportShipTrail: lenientRecord(
        TransportShipTrailEffectSchema,
      ).optional(),
      nukeTrail: lenientRecord(NukeTrailEffectSchema).optional(),
      nukeExplosion: lenientRecord(NukeExplosionEffectSchema).optional(),
      structures: lenientRecord(StructuresEffectSchema).optional(),
      warship: lenientRecord(WarshipEffectSchema).optional(),
      train: lenientRecord(TrainEffectSchema).optional(),
      railroad: lenientRecord(RailroadEffectSchema).optional(),
    })
    .optional(),
  // Player card cosmetics. Lenient like effects: one entry this client can't
  // read is dropped alone.
  playerCards: lenientRecord(PlayerCardItemSchema).optional(),
  cardTrackers: lenientRecord(CardTrackerSchema).optional(),
  cardBackgrounds: lenientRecord(CardBackgroundSchema).optional(),
  cardTitles: lenientRecord(CardTitleSchema).optional(),
  taunts: lenientRecord(TauntSchema).optional(),
  currencyPacks: z.record(z.string(), PackSchema).optional(),
  // Cosmetic packs keyed by slug. Lenient so a pack whose items use a type
  // this client doesn't know is dropped alone, not the whole catalog.
  packs: lenientRecord(CosmeticPackSchema).optional(),
  // Starter packs keyed by slug; an unreadable one is dropped alone.
  starterPacks: lenientRecord(StarterPackSchema).optional(),
  subscriptions: z.record(z.string(), SubscriptionSchema).optional(),
  // Tiers this rail does not list but a player may hold. Display only: a
  // player's own tier renders from here, and nothing here is ever for sale.
  unlistedSubscriptions: z.record(z.string(), SubscriptionSchema).optional(),
  // Custom tribe name pricing (store Tribes tab) — served here so the client
  // never hardcodes it. Optional: an older cosmetics.json parses, and the UI
  // hides boost purchasing when absent.
  tribeNames: z
    .object({
      priceHard: z.number(),
      boostPriceHard: z.number(),
      boostDurationDays: z.number(),
    })
    .optional(),
  // Price to put a listed lobby in the public queue (host modal's Queue
  // button). Optional like tribeNames; the button hides when absent.
  lobbyQueue: z.object({ priceHard: z.number() }).optional(),
  // Price to boost a scheduled public lobby to the front of its queue (join
  // modal's Boost button). The button hides when absent.
  mapBoost: z.object({ priceHard: z.number() }).optional(),
  // Every sale running when the catalog was served, for the store banner.
  // Optional: an older cosmetics.json has none.
  promotions: PromotionSchema.array().optional(),
  // The weekly swap: absent before the seed, while rotations are off, and on
  // an older API. A block this client can't read is dropped alone (as if
  // absent), never the whole catalog.
  catalog: CatalogBlockSchema.optional().catch(undefined),
  // The store season running now, if any. Dropped alone like `catalog`.
  season: SeasonBlockSchema.optional().catch(undefined),
  // The calendar season's Featured row, if one runs. Dropped alone like
  // `catalog`, an unknown season included.
  seasonal: SeasonalBlockSchema.optional().catch(undefined),
  // When this catalog next changes by itself (the next store day at the
  // latest). Absent on an older API; a value this client can't read is
  // dropped alone, like `catalog`.
  nextChangeAt: z.string().optional().catch(undefined),
});

/**
 * Resolve an effect in the nested catalog (effects[effectType][effectKey]). The
 * catalog object key is normally identical to the effect's `name`, but selection
 * and ownership flares are both name-based, so fall back to a `name`-field search
 * when the object key differs. Without this fallback a catalog whose key !== name
 * would make the effect silently unselectable (the selected name never resolves).
 */
export function findEffect(
  cosmetics: Cosmetics | null | undefined,
  effectType: string,
  name: string,
): Effect | undefined {
  // effects is keyed by the known effectTypes; index it by an arbitrary runtime
  // string (a selection/ref may name a type this client doesn't list).
  const byType = cosmetics?.effects as
    | Record<string, Record<string, Effect>>
    | undefined;
  const byName = byType?.[effectType];
  if (!byName) return undefined;
  return byName[name] ?? Object.values(byName).find((e) => e.name === name);
}

export const DefaultPattern = {
  name: "default",
  patternData: "AAAAAA",
  colorPalette: undefined,
} satisfies PlayerPattern;
