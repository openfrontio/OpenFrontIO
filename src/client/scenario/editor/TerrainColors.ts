/**
 * The colours the map draws terrain in, for the terrain tool's controls: the
 * player's own, if their graphics settings change them.
 */

import { applyGraphicsOverrides, createRenderSettings } from "../../render/gl";
import {
  encodeTerrainTile,
  hexToRgb,
  type TerrainColorOverrides,
} from "../../render/gl/utils/ColorUtils";
import { UserSettings } from "../../UserSettings";
import { IMPASSABLE, land, MAX_ELEVATION, WATER } from "../ScenarioDocument";

export interface TerrainColors {
  water: string;
  impassable: string;
  /** By elevation, 0 to MAX_ELEVATION. */
  land: string[];
}

export function terrainColors(): TerrainColors {
  const settings = createRenderSettings();
  applyGraphicsOverrides(settings, new UserSettings().graphicsOverrides());
  const t = settings.terrain;
  const colors: TerrainColorOverrides = {
    backgroundColor: hexToRgb(t.backgroundColor) ?? undefined,
    oceanColor: hexToRgb(t.oceanColor) ?? undefined,
    sandColor: hexToRgb(t.sandColor) ?? undefined,
    plainsColor: hexToRgb(t.plainsColor) ?? undefined,
    highlandColor: hexToRgb(t.highlandColor) ?? undefined,
    mountainColor: hexToRgb(t.mountainColor) ?? undefined,
  };
  const css = (byte: number) => {
    const rgba = new Uint8Array(4);
    encodeTerrainTile(byte, rgba, 0, colors);
    return `rgb(${rgba[0]} ${rgba[1]} ${rgba[2]})`;
  };
  return {
    water: css(WATER),
    impassable: css(IMPASSABLE),
    land: Array.from({ length: MAX_ELEVATION + 1 }, (_, e) => css(land(e))),
  };
}

/** Where highland and mountain start, as the map colours elevations. */
export const HIGHLAND = 10;
export const MOUNTAIN = 20;

/** The elevations' colours as a slider's track, lowest first. */
export function elevationTrack(colors: TerrainColors): string {
  const n = colors.land.length;
  const stops = colors.land.map(
    (c, i) => `${c} ${(i / n) * 100}% ${((i + 1) / n) * 100}%`,
  );
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}
