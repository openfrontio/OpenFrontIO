import fxAtlasMeta from "resources/atlases/fx-atlas-meta.json";

/**
 * What FxSpritePass draws with: an atlas and the tables that go with it.
 * Every theme has the same rows in the same order, so an effect's type index
 * means the same event whichever theme is loaded.
 */
export interface FxTheme {
  /** Path under resources/. */
  atlasPath: string;
  meta: typeof fxAtlasMeta;
  /** Indexed by FX type. */
  sprites: readonly FxTypeConfig[];
  /** Sprites scattered around a nuke's landing point. */
  debris: readonly { type: number; radiusFactor: number; density: number }[];
  /** Debris plays its animation once, instead of lasting debrisLifetimeMs. */
  debrisPlaysOnce: boolean;
  /** Tiles to raise the conquest sprite by, to clear the gold text below it. */
  conquestRaise: number;
  /** Effects that spawn at random land tiles, one per interval. */
  ambient?: { types: readonly number[]; intervalMs: number };
}

// ---------------------------------------------------------------------------
// FX type indices (atlas row)
// ---------------------------------------------------------------------------

export const FX_NUKE = 0;
export const FX_SAM_EXPLOSION = 1;
export const FX_BUILDING_EXPLOSION = 2;
export const FX_UNIT_EXPLOSION = 3;
export const FX_MINI_EXPLOSION = 4;
export const FX_SINKING_SHIP = 5;
export const FX_MINI_FIRE = 6;
export const FX_MINI_SMOKE = 7;
export const FX_MINI_BIG_SMOKE = 8;
export const FX_MINI_SMOKE_FIRE = 9;
export const FX_DUST = 10;
export const FX_CONQUEST = 11;
export const FX_TYPE_COUNT = 12;

// ---------------------------------------------------------------------------
// FX sprite config (matches AnimatedSpriteLoader)
// ---------------------------------------------------------------------------

export interface FxTypeConfig {
  frameWidth: number;
  frameCount: number;
  frameDurationMs: number;
  looping: boolean;
}

const sprites: FxTypeConfig[] = [
  /* 0 Nuke          */ {
    frameWidth: 60,
    frameCount: 9,
    frameDurationMs: 70,
    looping: false,
  },
  /* 1 SAMExplosion   */ {
    frameWidth: 48,
    frameCount: 9,
    frameDurationMs: 70,
    looping: false,
  },
  /* 2 BuildingExpl   */ {
    frameWidth: 17,
    frameCount: 10,
    frameDurationMs: 70,
    looping: false,
  },
  /* 3 UnitExplosion  */ {
    frameWidth: 19,
    frameCount: 4,
    frameDurationMs: 70,
    looping: false,
  },
  /* 4 MiniExplosion  */ {
    frameWidth: 13,
    frameCount: 4,
    frameDurationMs: 70,
    looping: false,
  },
  /* 5 SinkingShip    */ {
    frameWidth: 16,
    frameCount: 14,
    frameDurationMs: 90,
    looping: false,
  },
  /* 6 MiniFire       */ {
    frameWidth: 7,
    frameCount: 6,
    frameDurationMs: 100,
    looping: true,
  },
  /* 7 MiniSmoke      */ {
    frameWidth: 11,
    frameCount: 4,
    frameDurationMs: 120,
    looping: true,
  },
  /* 8 MiniBigSmoke   */ {
    frameWidth: 24,
    frameCount: 5,
    frameDurationMs: 120,
    looping: true,
  },
  /* 9 MiniSmokeFire  */ {
    frameWidth: 24,
    frameCount: 5,
    frameDurationMs: 120,
    looping: true,
  },
  /* 10 Dust          */ {
    frameWidth: 9,
    frameCount: 3,
    frameDurationMs: 100,
    looping: false,
  },
  /* 11 Conquest      */ {
    frameWidth: 21,
    frameCount: 10,
    frameDurationMs: 90,
    looping: false,
  },
];

export const NORMAL_FX: FxTheme = {
  atlasPath: "atlases/fx-atlas.png",
  meta: fxAtlasMeta,
  sprites,
  debris: [
    { type: FX_MINI_FIRE, radiusFactor: 1.0, density: 1 / 25 },
    { type: FX_MINI_SMOKE, radiusFactor: 1.0, density: 1 / 28 },
    { type: FX_MINI_BIG_SMOKE, radiusFactor: 0.9, density: 1 / 70 },
    { type: FX_MINI_SMOKE_FIRE, radiusFactor: 0.9, density: 1 / 70 },
  ],
  debrisPlaysOnce: false,
  conquestRaise: 0,
};
