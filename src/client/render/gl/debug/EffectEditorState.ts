/**
 * Effect-editor state and its conversion into catalog-shaped cosmetic
 * attributes. Pure (no DOM / lil-gui) so it can be unit-tested; the folder
 * built in EffectEditor.ts binds lil-gui controllers to these objects.
 */

import {
  EFFECT_TYPES,
  type EffectAttributesFor,
  EffectSchema,
  type EffectType,
  NUKE_EXPLOSION_TYPES,
  NukeExplosionAttributesSchema,
  type NukeExplosionType,
  StructuresEffectAttributesSchema,
  TRAIL_EFFECT_TYPES,
  TrailEffectAttributesSchema,
  TransportShipTrailAttributesSchema,
} from "@openfront/shared/CosmeticSchemas";
import {
  EFFECT_SETTINGS,
  type EffectSetting,
  type EffectStyle,
  effectStyle,
  offersBomb,
  perBomb,
} from "@openfront/shared/EffectSettings";

/**
 * Max colors the renderer can carry for a slot: 4 for nuke explosions (extras
 * are dropped by attributesToExplosionParams), 8 palette rows for the rest.
 */
export function maxColorsFor(effectType: EffectType): number {
  return EFFECT_SETTINGS[effectType].maxColors;
}

/**
 * Whether the catalogue takes a style yet. The settings list also has styles that the game
 * can't draw yet, and the catalogue drops an item with one of those.
 */
function isInCatalogue(effectType: EffectType, style: EffectStyle): boolean {
  const nukeType = style.bombs?.[0] ?? "atom";
  const settings = Object.fromEntries(
    style.settings.map((s) => [s.key, perBomb(s.default, nukeType)]),
  );
  const attributes = { type: style.type, nukeType, colors: [], ...settings };
  return EffectSchema.safeParse({
    ...{ name: "style", effectType, attributes },
    ...{ product: null, rarity: "common" },
  }).success;
}

/**
 * Attribute `type` options per effect slot, from the settings list. `spiral`
 * is only listed for nuke trails: the vortex renders as ribbon geometry that
 * the renderer builds for nukes only (see SpiralTrails); ship trails would
 * just fall back to their territory color. The retired explosions are offered
 * too, to compare the new ones with.
 */
export const EFFECT_EDITOR_TYPES = Object.fromEntries(
  EFFECT_TYPES.map((effectType) => [
    effectType,
    EFFECT_SETTINGS[effectType].styles
      .filter((style) => isInCatalogue(effectType, style))
      .map((style) => style.type),
  ]),
) as unknown as Record<EffectType, readonly string[]>;

/** One style's slider values. */
export type StyleValues = Record<string, number>;

/**
 * One slot's editable state. Colors are "#rrggbb" strings like the catalog.
 * Settings are kept per style (and per bomb), since one `size` or `speed`
 * can't suit them all; lil-gui binds to the objects in `values`.
 */
export interface EffectSlotState {
  enabled: boolean;
  type: string;
  nukeType: NukeExplosionType;
  colorCount: number;
  colors: string[];
  values: Record<string, StyleValues>;
}

export function defaultSlotState(effectType: EffectType): EffectSlotState {
  return {
    enabled: false,
    type: EFFECT_EDITOR_TYPES[effectType][0],
    nukeType: NUKE_EXPLOSION_TYPES[0],
    colorCount: 2,
    colors: [
      "#ff4dd2",
      "#4dd2ff",
      "#ffffff",
      "#ffb84d",
      "#b84dff",
      "#4dff88",
      "#ff4d4d",
      "#ffff4d",
    ],
    values: {},
  };
}

/** The settings a style offers for a bomb (which only explosions look at). */
export function settingsFor(
  effectType: EffectType,
  type: string,
  nukeType: NukeExplosionType,
): readonly EffectSetting[] {
  const settings = effectStyle(effectType, type)?.settings ?? [];
  return settings.filter((s) => offersBomb(s, nukeType));
}

/** The values of the slot's current style and bomb, defaults on first use. */
export function styleValues(
  effectType: EffectType,
  s: EffectSlotState,
): StyleValues {
  const key =
    effectType === "nukeExplosion" ? `${s.type}/${s.nukeType}` : s.type;
  let values = s.values[key];
  if (values === undefined) {
    values = {};
    for (const setting of settingsFor(effectType, s.type, s.nukeType)) {
      values[setting.key] = perBomb(setting.default, s.nukeType);
    }
    s.values[key] = values;
  }
  return values;
}

/** Whether the slot is a trail (its attributes allow `spiral`). */
function isTrailEffectType(effectType: EffectType): boolean {
  return (TRAIL_EFFECT_TYPES as readonly string[]).includes(effectType);
}

/**
 * The catalog attributes described by a slot's state, validated through the
 * cosmetic schema so what the editor applies is exactly what the catalog
 * would accept. Returns null when the state doesn't validate (e.g. a
 * non-positive size) or the type isn't valid for the slot or bomb.
 */
export function slotAttributes(
  effectType: EffectType,
  s: EffectSlotState,
): EffectAttributesFor<EffectType> | null {
  const colors = s.colors.slice(
    0,
    Math.min(Math.max(Math.round(s.colorCount), 0), maxColorsFor(effectType)),
  );
  const style = effectStyle(effectType, s.type);
  if (!style || !offersBomb(style, s.nukeType)) return null;
  const values = styleValues(effectType, s);
  const candidate: Record<string, unknown> = { type: s.type, colors };
  if (effectType === "nukeExplosion") candidate.nukeType = s.nukeType;
  for (const { key } of settingsFor(effectType, s.type, s.nukeType)) {
    candidate[key] = values[key];
  }
  const schema =
    effectType === "nukeExplosion"
      ? NukeExplosionAttributesSchema
      : effectType === "transportShipTrail"
        ? TransportShipTrailAttributesSchema
        : isTrailEffectType(effectType)
          ? TrailEffectAttributesSchema
          : StructuresEffectAttributesSchema;
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) return null;
  return parsed.data as EffectAttributesFor<EffectType>;
}

/** A catalog-entry fragment for the slot, ready to paste into cosmetics. */
export function catalogSnippet(
  effectType: EffectType,
  s: EffectSlotState,
): string | null {
  const attributes = slotAttributes(effectType, s);
  if (!attributes) return null;
  return JSON.stringify({ effectType, attributes }, null, 2);
}
