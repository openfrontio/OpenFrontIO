/**
 * EffectPalette — packs a catalog effect into one entry of the per-player
 * effect-palette texture (RGBA32F, PALETTE_SIZE × MAX_TRAIL_COLORS·blocks).
 *
 * Single source of truth for the layout the shaders read (trail.frag.glsl,
 * wake.frag.glsl, structure.frag.glsl, unit.frag.glsl, railroad.frag.glsl),
 * and WakePass: row r of an entry holds color r in RGB (zero past the color
 * list), and the alpha
 * channel of rows 0..4 carries [colorCount, styleId, scalar0, scalar1,
 * scalar2] with styleId 0 = gradient (colorSize, movementSpeed), 1 =
 * transition (frequency), 2 = spiral (rotationSpeed), and from 3 the boat
 * wakes in the order of WAKE_STYLES (up to three settings each, in the order
 * of EFFECT_SETTINGS; the alphas from WAKE_LINE_ROW on say which colors the line
 * behind a wake has). While the wakes are off, they are packed as 2 as well, which
 * draws their line flat in the first color. Used by the in-game WebGLFrameBuilder and
 * the store's cosmetic preview so both encode the same catalog attributes the same
 * way.
 */

import type {
  StructuresEffectAttributes,
  TrailEffectAttributes,
  TransportShipTrailAttributes,
} from "@openfront/shared/CosmeticSchemas";
import {
  BOAT_WAKES_LIVE,
  effectStyle,
  isWakeStyle,
  maxColorsOf,
  readSetting,
  WAKE_STYLES,
  type WakeStyle,
} from "@openfront/shared/EffectSettings";
import type { Rgb } from "@openfront/shared/ExplosionInks";
import { colord } from "colord";
import { clearest, luminance } from "./ClearColors";
import { encodeTerrainTile, MAX_TRAIL_COLORS } from "./ColorUtils";

/** Catalog attributes of every effect that renders through the effect palette. */
export type PaletteEffectAttributes =
  | TrailEffectAttributes
  | TransportShipTrailAttributes
  | StructuresEffectAttributes;

/** Floats in one packed entry: MAX_TRAIL_COLORS rows × RGBA. */
export const EFFECT_ENTRY_FLOATS = MAX_TRAIL_COLORS * 4;

/** The styleId of the first of WAKE_STYLES. The others follow it in order. */
export const FIRST_WAKE_STYLE_ID = 3;
/** From this row on, the alphas have the numbers of a wake's line colors, from 1. */
export const WAKE_LINE_ROW = 5;

/**
 * Catalog color strings → 0..1 RGB triples. Unparseable entries are dropped
 * (so a fully bad list degrades to "no effect") and the list is capped at
 * the palette's row count.
 */
export function parseEffectColors(
  colors: readonly string[],
): [number, number, number][] {
  return colors
    .map((s) => colord(s))
    .filter((c) => c.isValid())
    .slice(0, MAX_TRAIL_COLORS)
    .map((c) => {
      const { r, g, b } = c.toRgb();
      return [r / 255, g / 255, b / 255];
    });
}

/**
 * A wake's settings as the shaders use them: in the order of the list, in range,
 * and the default for one that is missing or no number.
 */
function wakeScalars(
  type: WakeStyle,
  attrs: Readonly<Record<string, unknown>>,
): number[] {
  // Only explosions have values per bomb.
  return effectStyle("transportShipTrail", type)!.settings.map((s) =>
    readSetting(s, attrs[s.key], "atom"),
  );
}

/** The luminance of the open sea, shallow and deep, and of the water at a shore. */
const WATER = [0x20, 0x2a, 0x40].map((terrainByte) => {
  const rgba = new Uint8Array(4);
  encodeTerrainTile(terrainByte, rgba, 0);
  return luminance([rgba[0] / 255, rgba[1] / 255, rgba[2] / 255]);
});

/**
 * Write the packed entry for `attrs` into `out` (EFFECT_ENTRY_FLOATS floats).
 * Without `wakes`, a boat wake is a flat line in its first color. With it, the alphas
 * after its settings say which colors the line behind it has: their numbers, from 1. The
 * first of them has 16 times the number of the clearest added.
 */
export function packEffectEntry(
  attrs: PaletteEffectAttributes,
  out: Float32Array,
  wakes: boolean = BOAT_WAKES_LIVE,
): void {
  let colors: readonly Rgb[] = parseEffectColors(attrs.colors);
  let styleId: number;
  let scalars: number[];
  if (attrs.type === "transition") {
    styleId = 1;
    scalars = [attrs.frequency];
  } else if (attrs.type === "spiral") {
    styleId = 2;
    scalars = [attrs.rotationSpeed];
  } else if (attrs.type === "gradient") {
    styleId = 0;
    scalars = [attrs.colorSize, attrs.movementSpeed];
  } else if (wakes && isWakeStyle(attrs.type)) {
    colors = colors.slice(0, maxColorsOf("transportShipTrail", attrs.type));
    styleId = FIRST_WAKE_STYLE_ID + WAKE_STYLES.indexOf(attrs.type);
    scalars = wakeScalars(attrs.type, attrs);
    while (scalars.length < WAKE_LINE_ROW - 2) scalars.push(0);
    const line = clearest(colors, WATER).map((i) => i + 1);
    for (const i of clearest(colors, WATER, 1)) line[0] += 16 * (i + 1);
    scalars.push(...line);
  } else {
    styleId = 2;
    scalars = [];
  }
  const alphas = [colors.length, styleId, ...scalars];
  for (let r = 0; r < MAX_TRAIL_COLORS; r++) {
    const off = r * 4;
    const c = colors[r];
    out[off] = c ? c[0] : 0;
    out[off + 1] = c ? c[1] : 0;
    out[off + 2] = c ? c[2] : 0;
    out[off + 3] = alphas[r] ?? 0;
  }
}
