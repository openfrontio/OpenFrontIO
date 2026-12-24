import newYearFxMeta from "resources/atlases/fx-atlas-newyear-meta.json";
import { UT_ATOM_BOMB, UT_HYDROGEN_BOMB } from "../types";
import {
  FX_CONQUEST,
  FX_MINI_BIG_SMOKE,
  FX_MINI_FIRE,
  FX_MINI_SMOKE,
  FX_NUKE,
  FX_SAM_EXPLOSION,
  type FxTheme,
  type FxTypeConfig,
  NORMAL_FX,
} from "./passes/fx-pass/FxThemes";
import type { SeasonalArt } from "./SeasonalArt";

const once = (
  frameWidth: number,
  frameCount: number,
  frameDurationMs: number,
): FxTypeConfig => ({
  frameWidth,
  frameCount,
  frameDurationMs,
  looping: false,
});

// Three of the normal debris rows hold the small fireworks instead.
const FIREWORK_RED = FX_MINI_FIRE;
const FIREWORK_CYAN = FX_MINI_SMOKE;
const FIREWORK_YELLOW = FX_MINI_BIG_SMOKE;

const sprites = [...NORMAL_FX.sprites];
sprites[FX_NUKE] = once(60, 15, 90); // firework display
sprites[FX_SAM_EXPLOSION] = once(48, 9, 70); // confetti
sprites[FIREWORK_RED] = once(30, 9, 100);
sprites[FIREWORK_CYAN] = once(30, 13, 100);
sprites[FIREWORK_YELLOW] = once(30, 15, 100);
sprites[FX_CONQUEST] = once(28, 8, 90); // champagne glasses

const NEW_YEAR_FX: FxTheme = {
  atlasPath: "atlases/fx-atlas-newyear.png",
  meta: newYearFxMeta,
  sprites,
  debris: [
    { type: FIREWORK_RED, radiusFactor: 1.0, density: 1 / 28 },
    { type: FIREWORK_CYAN, radiusFactor: 0.9, density: 1 / 70 },
    { type: FIREWORK_YELLOW, radiusFactor: 0.9, density: 1 / 70 },
  ],
  debrisPlaysOnce: true,
  conquestRaise: 5, // the glasses are taller than the swords
  ambient: {
    types: [FIREWORK_RED, FIREWORK_CYAN, FIREWORK_YELLOW],
    intervalMs: 5000,
  },
};

/** The MIRV is a glitter ball, which hangs upright. */
const ROCKETS: ReadonlySet<string> = new Set([UT_ATOM_BOMB, UT_HYDROGEN_BOMB]);

/** The New Year look. Atlases are built by scripts/buildNewYearAtlases.py. */
export function newYearArt(isLand: (ref: number) => boolean): SeasonalArt {
  return {
    fx: NEW_YEAR_FX,
    unitAtlasPath: "atlases/unit-atlas-newyear.png",
    pointedUnits: ROCKETS,
    isLand,
  };
}
