/**
 * CosmeticPreviewRenderer — lightweight WebGL2 renderer for in-game store cosmetic previewing.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import {
  effectStyle,
  isKnobStyle,
  isPixelsStyle,
  isWakeStyle,
  perBomb,
} from "@openfront/shared/EffectSettings";
import type { PreviewBlasts } from "../../cosmetic-preview/api";
import { prefersReducedMotion } from "../../utilities/ReducedMotion";
import { teamPattern } from "../../view/TeamPattern";
import type { SpiralParams } from "../frame/SpiralTrails";
import { TRAIL_STEP_BIT } from "../frame/TrailManager";
import { FIRST_BOAT_SLOT } from "../frame/TrailPaths";
import { TrailSteps } from "../frame/TrailSteps";
import { Camera } from "../gl/Camera";
import { initGL } from "../gl/initGL";
import { BorderComputePass } from "../gl/passes/BorderComputePass";
import { BorderStampPass } from "../gl/passes/BorderStampPass";
import { calculateExplosionDurationMs, FxPass } from "../gl/passes/fx-pass";
import { FX_NUKE, NORMAL_FX } from "../gl/passes/fx-pass/FxThemes";
import { RailroadPass } from "../gl/passes/RailroadPass";
import { SpiralRibbonPass } from "../gl/passes/SpiralRibbonPass";
import { StructurePass } from "../gl/passes/StructurePass";
import { TerrainPass } from "../gl/passes/TerrainPass";
import { TrailPass } from "../gl/passes/TrailPass";
import { UnitPass } from "../gl/passes/UnitPass";
import { isMovingWake } from "../gl/passes/wake/WakePatterns";
import { applyGraphicsOverrides } from "../gl/RenderOverrides";
import { createRenderSettings, RenderSettings } from "../gl/RenderSettings";
import {
  EFFECT_PALETTE_BLOCKS,
  getPaletteSize,
  hexToRgb,
  MAX_TRAIL_COLORS,
  RAILROAD_EFFECT_BLOCK,
  STRUCTURES_EFFECT_BLOCK,
  TRAIN_EFFECT_BLOCK,
  WARSHIP_EFFECT_BLOCK,
} from "../gl/utils/ColorUtils";
import { renderDpr } from "../gl/utils/Dpr";
import {
  EFFECT_ENTRY_FLOATS,
  packEffectEntry,
  type PaletteEffectAttributes,
  parseEffectColors,
} from "../gl/utils/EffectPalette";
import { createTexture2D } from "../gl/utils/GlUtils";
import type {
  NukeExplosionRenderParams,
  RendererConfig,
  UnitState,
} from "../types/Renderer";
import {
  NUKE_MAGNITUDES,
  UNIT_TYPE_TO_NUKE_TYPE,
  UT_ATOM_BOMB,
  UT_CITY,
  UT_DEFENSE_POST,
  UT_FACTORY,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_MIRV_WARHEAD,
  UT_MISSILE_SILO,
  UT_PORT,
  UT_SAM_LAUNCHER,
  UT_SAM_MISSILE,
  UT_SHELL,
  UT_TRADE_SHIP,
  UT_TRANSPORT,
  UT_WARSHIP,
} from "../types/UnitType";
import {
  buildLookTileState,
  LOOK_BOUNDS,
  LOOK_ENEMY_OWNER_ID,
  LookAnimationTicker,
  type LookBounds,
  type LookConfig,
  type LookNamePlacement,
  placeLookName,
} from "./LookScene";
import {
  PREVIEW_OWNER_ID,
  PreviewTerritoryPass,
} from "./passes/PreviewTerritoryPass";
import {
  CosmeticPreviewMode,
  crowdTargets,
  landingBomb,
  MIRV_WARHEAD_TARGETS,
  NUKE_IMPACT,
  PreviewAnimationSnapshot,
  PreviewAnimationTicker,
} from "./PreviewAnimationTicker";
import { PreviewBoatWakes } from "./PreviewBoatWakes";
import {
  getPreviewRailLoop,
  PREVIEW_MAP_H,
  PREVIEW_MAP_W,
  PREVIEW_RAIL_STATIONS,
  PREVIEW_SCENE,
  type PreviewMapData,
} from "./PreviewMap";
import { previewUpdateKind, type PreviewUpdateKind } from "./previewUpdateKind";
import { followsSubject, frameScene, isFittedMode } from "./SceneFraming";

export interface CosmeticPreviewConfig {
  mode: CosmeticPreviewMode;
  cosmeticUnitType?: string;
  structureLevel?: number;
  skinUrl?: string;
  patternData?: string;
  /**
   * Skin/pattern palette: [fill, border] (a single team color tints a PNG skin). None
   * for a pattern without colours of its own.
   */
  effectColors?: readonly string[];
  /** Catalog attributes of a palette-rendered effect, packed exactly as in-game. */
  effectAttributes?: PaletteEffectAttributes;
  explosionParams?: NukeExplosionRenderParams;
  salvoMode?: boolean;
}

/** Red, green and blue, 0 to 1. */
type Rgb01 = readonly [number, number, number];

export interface TeamColors {
  fill: Rgb01;
  border: Rgb01;
}

/** Two players on different teams, side by side. */
export interface PreviewTeams {
  owner: TeamColors;
  neighbour: TeamColors;
}

/**
 * How near setZoomLevel brings the camera, as a share of the scene's own zoom.
 * For an explosion (1.35 device pixels to a tile) "far" is 0.675, a whole region,
 * where a match draws an atom bomb's blast simpler. "close" fits a single blast or
 * a salvo to the canvas instead: see closeZoom().
 */
export const PREVIEW_ZOOM = { close: 4, normal: 1, far: 0.5 } as const;
export type PreviewZoomLevel = keyof typeof PREVIEW_ZOOM;

/** How much of the canvas's shorter side the damage area takes up close. */
const CLOSE_SHARE = 0.45;
/** The most of it that a blast may take up close. */
const MAX_CLOSE_SHARE = 0.9;

/**
 * How far out rails are still drawn in full in a view that is fitted to the picture:
 * in a small one, the zoom at which a match hides them.
 */
const FITTED_RAIL_MIN_ZOOM = 1;

/** The effect palette's block for the trails of boats. */
const BOAT_TRAIL_BLOCK = 0;

/** Simulated tick length — units advance and flicker once per tick, as in a match. */
const PREVIEW_TICK_MS = 100;

/** The store's colours for a pattern without any of its own. */
const PLAIN_PATTERN_COLORS = ["#3b82f6", "#1d4ed8"] as const;

const DEFAULT_FILL: readonly [number, number, number] = [0.2, 0.6, 0.95];
const DEFAULT_BORDER: readonly [number, number, number] = [0.1, 0.35, 0.7];
/** The look scene's neighbour: a muted red, like a rival in a match. */
const ENEMY_FILL: readonly [number, number, number] = [0.86, 0.42, 0.42];
const ENEMY_BORDER: readonly [number, number, number] = [0.55, 0.22, 0.22];
/** In-game local rail color over a non-bright territory (theme focusedBorderColor). */
const LOCAL_RAIL_COLOR: readonly [number, number, number] = [0.9, 0.9, 0.9];

/**
 * The column where the neighbour's land begins in a team game. It runs through the
 * blast that the close view looks at, and beside the buildings and the rails, which
 * all stand on their owner's land. At sea there is only the coast to see it on.
 */
const TEAM_BORDER_X: Readonly<Record<CosmeticPreviewMode, number>> = {
  SKIN: PREVIEW_SCENE.land.x + 70,
  BUILDING: PREVIEW_SCENE.coast.x + 70,
  WARSHIP_BOAT_TRAIL: PREVIEW_SCENE.bay.x,
  NUKE_MISSILE_TRAIL: NUKE_IMPACT.x,
  NUKE_EXPLOSION: NUKE_IMPACT.x,
  MIRV_CLUSTER: MIRV_WARHEAD_TARGETS[0].x,
  TRAIN: PREVIEW_RAIL_STATIONS.factory.x + 8,
  RAILROAD: PREVIEW_RAIL_STATIONS.factory.x + 8,
};

/** The map's land, shared out between two players on either side of `borderX`. */
function teamTiles(map: PreviewMapData, borderX: number): Uint16Array {
  return map.tileState.map((owner, ref) => {
    const x = ref % map.mapW;
    const y = Math.floor(ref / map.mapW);
    // Uneven by up to 3 tiles, like land taken tile by tile.
    const bend = 2 * Math.sin(y * 0.21) + Math.sin(y * 0.057 + 1);
    return owner !== 0 && x > borderX + bend ? LOOK_ENEMY_OWNER_ID : owner;
  });
}

const ALL_STRUCTURE_TYPES = [
  UT_CITY,
  UT_PORT,
  UT_FACTORY,
  UT_DEFENSE_POST,
  UT_SAM_LAUNCHER,
  UT_MISSILE_SILO,
];

const ALL_MOBILE_UNIT_TYPES = [
  UT_TRANSPORT,
  UT_TRADE_SHIP,
  UT_WARSHIP,
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_SAM_MISSILE,
  UT_SHELL,
  UT_MIRV_WARHEAD,
];

/** How long an explosion is on screen, in ms, apart from the debris it leaves. */
function blastMs(params: NukeExplosionRenderParams): number {
  const ms = calculateExplosionDurationMs(params, 1500);
  if (isKnobStyle(params.type) || isPixelsStyle(params.type)) return ms;
  // The others have the normal burst in the middle, which always takes as long.
  const burst = NORMAL_FX.sprites[FX_NUKE];
  return Math.max(ms, burst.frameCount * burst.frameDurationMs);
}

const isPlainPattern = (config: CosmeticPreviewConfig): boolean =>
  config.patternData !== undefined && !config.effectColors?.length;

export class CosmeticPreviewRenderer {
  private gl: WebGL2RenderingContext;
  private settings: RenderSettings;
  /** The game's own (see FITTED_RAIL_MIN_ZOOM). */
  private readonly railMinZoom: number;
  public camera: Camera;

  private paletteTex: WebGLTexture;
  private paletteData = new Float32Array(getPaletteSize() * 2 * 4);
  private effectTex: WebGLTexture;
  private trailTex: WebGLTexture;
  private liveTrailData = new Uint16Array(PREVIEW_MAP_W * PREVIEW_MAP_H);
  /** How far along its path each tile of a line is, as TrailManager has it in a match. */
  private liveTrailSteps: TrailSteps | null = null;
  /** Whether the boats have a wake, and so a line that changes on the way back. */
  private hasWakeLine = false;
  private lastActiveTrailIndices: number[] = [];
  private effectBuffer = new Float32Array(
    getPaletteSize() * MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS * 4,
  );
  private effectEntryScratch = new Float32Array(EFFECT_ENTRY_FLOATS);

  private terrainPass: TerrainPass;
  private territoryPass: PreviewTerritoryPass;
  private railroadPass: RailroadPass;
  private unitPass: UnitPass;
  /** Null without a moving boat wake. */
  private boatWakes: PreviewBoatWakes | null = null;
  private structurePass: StructurePass;
  private trailPass: TrailPass;
  private spiralPass: SpiralRibbonPass;
  private fxPass: FxPass;

  private ticker: PreviewAnimationTicker | LookAnimationTicker;
  /**
   * The scene's own time, in ms, which everything that moves goes by. setSpeed
   * slows it, and it stands still while the explosion gets ready.
   */
  private clockMs = 0;
  /** What the moving colours count from, on that clock: see countFrom. */
  private colorsFromMs = 0;
  private speed = 1;
  /** When the scene was last drawn, or started. */
  private lastRenderMs = 0;
  /** The preview that this one plays in step with (see playWith). */
  private partner: CosmeticPreviewRenderer | null = null;
  /** For that one: whether this one could be seen in the last frame. */
  private wasShown = false;
  private zoomLevel: PreviewZoomLevel = "normal";
  /** The shown skin's own distance (see setZoomLevel). */
  private skinZoom = 1.0;
  /** Whether the person has wheeled or dragged since the camera was framed. */
  private isViewChosen = false;
  /** Whether the host has a control for the distance: see fitSubjects. */
  private hasDistances = false;
  /** What a camera that goes along last looked at, or null before it does. */
  private followed: { x: number; y: number } | null = null;
  /** What setBlasts asked for, if anything: see blastsOf. */
  private blasts: PreviewBlasts | null = null;
  /** Set in a team game (see setTeams). */
  private teams: PreviewTeams | null = null;
  /** Where the border between them runs now (TEAM_BORDER_X), or null without one. */
  private teamBorderX: number | null = null;
  /** Set while the renderer shows the whole-look scene (see setLook). */
  private look: LookConfig | null = null;
  /** Buildings and train left out of the look scene here (map tiles). */
  private hiddenBox: LookBounds | null = null;
  private lookTiles: Uint16Array | null = null;
  // Borders, as in a match: only the whole-look scene and a team game have more than
  // one owner.
  private borderPass: BorderComputePass;
  private borderStampPass: BorderStampPass;
  private noDefenseTex: WebGLTexture;
  private noAffiliationTex: WebGLTexture;
  /** Frames left to recompute borders after the look scene's tiles change. */
  private borderFramesDirty = 0;
  private currentMode: CosmeticPreviewMode = "SKIN";
  private currentConfig?: CosmeticPreviewConfig;
  private explosionParams?: NukeExplosionRenderParams;
  private isDisposed = false;
  private initialized = false;
  private frameTick = 0;
  private lastUnitTick = -1;

  private unitMap = new Map<number, UnitState>();
  private structureMap = new Map<number, UnitState>();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly map: PreviewMapData,
    /**
     * For the cosmetic-preview package: the new explosion styles, which the game
     * may not show yet, drawn simpler far out as in a match, and the boat wakes,
     * which it may not show yet either.
     */
    options: {
      redrawnExplosions?: boolean;
      newBoatWakes?: boolean;
    } = {},
  ) {
    const glRes = initGL(canvas, {
      alpha: false,
      premultipliedAlpha: false,
    });
    if (!glRes.gl) {
      throw new Error(`WebGL2 unavailable: ${glRes.status}`);
    }
    this.gl = glRes.gl;
    this.settings = createRenderSettings();
    applyGraphicsOverrides(this.settings, {});
    this.railMinZoom = this.settings.railroad.railMinZoom;
    if (options.redrawnExplosions) this.settings.fx.redrawnExplosions = true;
    if (options.newBoatWakes) this.settings.mapOverlay.boatWakes = true;
    this.camera = new Camera(PREVIEW_MAP_W, PREVIEW_MAP_H);

    this.paletteTex = this.createPaletteTexture();
    this.effectTex = this.createEffectTexture();
    this.trailTex = this.createTrailTexture();

    this.terrainPass = new TerrainPass(
      this.gl,
      () => map.terrainBytes,
      map.terrainBytes,
      map.mapW,
      map.mapH,
    );

    this.territoryPass = new PreviewTerritoryPass(
      this.gl,
      map.mapW,
      map.mapH,
      this.paletteTex,
      this.settings,
      map.tileState,
      PREVIEW_SCENE.land,
    );
    this.railroadPass = this.createRailroadPass(map.terrainBytes);

    this.borderPass = new BorderComputePass(
      this.gl,
      map.mapW,
      map.mapH,
      this.territoryPass.tileTexture,
      this.settings,
    );
    this.borderStampPass = new BorderStampPass(
      this.gl,
      map.mapW,
      map.mapH,
      this.territoryPass.tileTexture,
      this.paletteTex,
      this.borderPass.getBorderTex(),
      this.settings,
    );
    // No defense posts in the preview: a 1×1 zero texture, so no border tile
    // gets the defended checkerboard.
    this.noDefenseTex = createTexture2D(this.gl, {
      width: 1,
      height: 1,
      internalFormat: this.gl.R8,
      format: this.gl.RED,
      type: this.gl.UNSIGNED_BYTE,
      data: new Uint8Array(1),
    });
    this.borderStampPass.setDefenseCoverageTex(this.noDefenseTex);
    // No affiliation colours either, but the border shader samples unit 3 as
    // a float texture: without one bound there, the territory pass's integer
    // pattern texture is left on it and WebGL skips the border draw.
    this.noAffiliationTex = createTexture2D(this.gl, {
      width: 1,
      height: 1,
      internalFormat: this.gl.RGBA8,
      format: this.gl.RGBA,
      type: this.gl.UNSIGNED_BYTE,
      data: new Uint8Array(4),
    });
    this.borderStampPass.setAffiliationTex(this.noAffiliationTex);

    const rendererHeader: RendererConfig = {
      mapWidth: PREVIEW_MAP_W,
      mapHeight: PREVIEW_MAP_H,
      unitTypes: ALL_MOBILE_UNIT_TYPES,
      players: [],
    } as unknown as RendererConfig;

    const mockConfig = {
      msPerTick: () => PREVIEW_TICK_MS,
      nukeMagnitudes: (unitType) => NUKE_MAGNITUDES[unitType],
    } as Config;

    this.unitPass = new UnitPass(
      this.gl,
      rendererHeader,
      this.paletteTex,
      this.effectTex,
      this.settings,
      mockConfig,
    );
    this.unitPass.setLocalPlayer(1);

    const structureHeader: RendererConfig = {
      mapWidth: PREVIEW_MAP_W,
      mapHeight: PREVIEW_MAP_H,
      unitTypes: ALL_STRUCTURE_TYPES,
      players: [],
    } as unknown as RendererConfig;

    this.structurePass = new StructurePass(
      this.gl,
      structureHeader,
      this.paletteTex,
      this.effectTex,
      this.settings,
    );
    this.structurePass.setLocalPlayer(1);

    this.trailPass = new TrailPass(
      this.gl,
      PREVIEW_MAP_W,
      PREVIEW_MAP_H,
      this.trailTex,
      this.paletteTex,
      this.effectTex,
      this.settings,
      prefersReducedMotion,
    );
    this.trailPass.setLiveRef(this.liveTrailData);

    this.spiralPass = new SpiralRibbonPass(this.gl, this.settings);
    this.fxPass = new FxPass(
      this.gl,
      rendererHeader,
      this.settings,
      mockConfig,
      undefined,
      undefined,
      // In the store a player sees their own item in full, however small the
      // preview.
      options.redrawnExplosions === true,
    );

    this.clockMs = performance.now();
    this.fxPass.setTimeFn(this.clock);
    this.countFrom(this.clockMs);
    this.ticker = new PreviewAnimationTicker({ mode: "SKIN" }, this.clockMs);

    this.applyCameraPreset("SKIN");
  }

  private readonly clock = () => this.clockMs;

  /** The passes that draw moving colours, each with a time of its own for them. */
  private colorPasses() {
    return [
      this.unitPass,
      this.structurePass,
      this.trailPass,
      this.spiralPass,
      this.railroadPass,
      ...(this.boatWakes ? [this.boatWakes] : []),
    ];
  }

  /**
   * Have the moving colours count from this time. Left alone, each pass counts from
   * when it was made, so two previews of one item would never show the same colours.
   */
  private countFrom(ms: number): void {
    this.colorsFromMs = ms;
    for (const pass of this.colorPasses()) pass.setTimeFn(this.clock, ms);
  }

  private toRgb01(
    colors?: readonly string[],
  ): readonly (readonly [number, number, number])[] {
    return (colors ?? []).map((hex) => {
      const rgb = hexToRgb(hex) ?? [255, 255, 255];
      return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255] as const;
    });
  }

  setCosmetic(config: CosmeticPreviewConfig): void {
    this.applyConfig(config, true);
  }

  /**
   * Show the whole-look scene: the player's territory (with their skin or
   * pattern), buildings, train and rails, ships and a nuke, all wearing their
   * equipped cosmetics at once. Calling it again with a changed look restarts
   * the animation and keeps the camera.
   */
  setLook(look: LookConfig): void {
    if (this.isDisposed) return;
    const previous = this.look;
    const first = previous === null;
    // A new bomb, trail shape or blast length restarts the scene (the nuke's
    // cycle is timed to its blast); colours change in place, so the ships,
    // train and nuke carry on where they were.
    const restart =
      first ||
      previous.nukeUnitType !== look.nukeUnitType ||
      calculateExplosionDurationMs(previous.explosionParams, 1500) !==
        calculateExplosionDurationMs(look.explosionParams, 1500) ||
      JSON.stringify(previous.spiralParams ?? null) !==
        JSON.stringify(look.spiralParams ?? null);
    this.look = look;
    this.currentConfig = undefined;
    this.currentMode = "SKIN";
    this.explosionParams = look.explosionParams;
    if (restart) {
      this.fxPass.clear();
      this.lastUnitTick = -1;
    }

    if (first) {
      this.lookTiles ??= buildLookTileState(this.map.terrainBytes);
      this.territoryPass.setTileState(this.lookTiles);
      // The owner texture uploads on the territory pass's next draws;
      // recompute the borders over the first few frames so they follow it.
      this.borderFramesDirty = 3;
    }
    this.territoryPass.setDecoration(look.skinUrl, look.patternData);
    const rgb = this.toRgb01(look.territoryColors);
    this.territoryPass.setTeamMode(
      look.skinUrl !== undefined && rgb.length > 0,
    );
    this.updatePalette(rgb[0], rgb[1]);
    this.writeEffectBlocks(look.effects);
    this.structurePass.setHighlightOwner(0);

    if (first) this.applyCameraPreset("SKIN");
    if (restart)
      this.startScene((startMs) => new LookAnimationTicker(look, startMs));
  }

  /**
   * Apply a config to what is already on screen where possible (see
   * previewUpdateKind): colour and timing changes carry on playing and keep
   * the camera. Returns how it was applied. Only hosts that reuse one
   * renderer call this (the cosmetic-preview package); the store builds a
   * fresh renderer per preview and uses setCosmetic.
   */
  updateCosmetic(config: CosmeticPreviewConfig): PreviewUpdateKind {
    if (this.isDisposed) return "reframe";
    const before = this.currentConfig ?? null;
    // A boat that lands has another way to go, and another view of it.
    const kind =
      this.crosses(before) === this.crosses(config)
        ? previewUpdateKind(before, config)
        : "reframe";
    if (kind === "inPlace" && this.ticker instanceof PreviewAnimationTicker) {
      this.currentConfig = config;
      this.applyAppearance(config);
      this.ticker.setSpiralParams(this.spiralParams(config));
      return kind;
    }
    if (config.mode !== "SKIN") {
      // Effects play over plain territory: clear any skin or pattern the
      // previous cosmetic left on this reused renderer.
      this.territoryPass.setDecoration(undefined, undefined);
      this.territoryPass.setTeamMode(false);
    }
    this.applyConfig(config, kind === "reframe");
    return kind;
  }

  /**
   * Apply a config; `resetCamera` re-frames the scene for its mode. Close up,
   * another style can need another view, unless the person has chosen one.
   */
  private applyConfig(
    config: CosmeticPreviewConfig,
    resetCamera: boolean,
  ): void {
    if (this.isDisposed) return;
    if (this.look !== null) {
      // Back from the whole-look scene: the whole continent is the player's.
      this.look = null;
      this.territoryPass.setTileState(this.map.tileState);
      this.teamBorderX = null;
      resetCamera = true;
    }
    this.currentConfig = config;
    this.currentMode = config.mode;
    this.explosionParams = config.explosionParams;
    this.applyAppearance(config);

    if (resetCamera || (this.isCloseUp() && !this.isViewChosen))
      this.applyCameraPreset(config.mode);

    this.playScene();
  }

  /**
   * Play in step with another preview, or on its own again for null. Both get the
   * same clock, which stands still while either gets ready, the longer of the two
   * loops, and the same place in their moving colours. Works both ways, and restarts
   * both.
   */
  playWith(other: CosmeticPreviewRenderer | null): void {
    if (this.isDisposed || other === this) return;
    const before = this.partner;
    if (before) {
      this.partner = before.partner = null;
      before.playScene();
    }
    other?.playWith(null);
    if (other) {
      this.partner = other;
      other.partner = this;
    }
    if (before || other) this.playScene();
  }

  /** This preview, and the one that it plays in step with. */
  private inStep(): CosmeticPreviewRenderer[] {
    return this.partner ? [this, this.partner] : [this];
  }

  /** Whether anybody can see it: a hidden canvas or a lost context draws nothing. */
  private isShown(): boolean {
    return (
      this.canvas.clientWidth > 0 &&
      this.canvas.clientHeight > 0 &&
      !this.gl.isContextLost()
    );
  }

  /** Play the animation from its start, and that of a preview in step with it. */
  private playScene(): void {
    const all = this.inStep();
    // Neither clock goes back, and equal ones stay equal: both move on together.
    const clockMs = Math.max(...all.map((p) => p.clockMs));
    const startMs = performance.now();
    for (const preview of all) preview.beginScene(clockMs, startMs);
    if (!this.partner) return;

    // The same colours at the same time too: those on the item, and a bomb's flicker.
    const colorsFromMs = Math.max(...all.map((p) => p.colorsFromMs));
    const frameTick = Math.max(...all.map((p) => p.frameTick));
    for (const preview of all) {
      preview.countFrom(colorsFromMs);
      preview.frameTick = frameTick;
    }

    for (const preview of all) preview.wasShown = preview.isShown();
    this.shareLoop(all);
  }

  /** The longer loop for both. One that can't be seen has no say in it. */
  private shareLoop(all: CosmeticPreviewRenderer[]): void {
    const loops = all.map((p) => (p.wasShown ? p.loopSec() : 0));
    for (const { ticker, clockMs } of all)
      if (ticker instanceof PreviewAnimationTicker)
        ticker.setLoopSec(Math.max(...loops), clockMs);
  }

  private loopSec(): number {
    return this.ticker instanceof PreviewAnimationTicker
      ? this.ticker.ownLoopSec
      : 0;
  }

  private beginScene(clockMs: number, startMs: number): void {
    const config = this.currentConfig;
    if (!config) return;
    this.clockMs = clockMs;
    this.fxPass.clear();
    this.lastUnitTick = -1;

    const explosionDurationSec = config.explosionParams
      ? blastMs(config.explosionParams) / 1000
      : undefined;

    const blasts = this.blastsOf(config);
    this.startScene(
      (sceneMs) =>
        new PreviewAnimationTicker(
          {
            mode: config.mode,
            cosmeticUnitType: config.cosmeticUnitType,
            structureLevel: config.structureLevel,
            explosionDurationSec,
            salvoMode: blasts === "salvo",
            crowd: blasts === "crowd",
            startsAtImpact: this.isCloseUp(),
            spiralParams: this.spiralParams(config),
            patrolAt: this.isFitted() ? PREVIEW_SCENE.bay : undefined,
            crosses: this.crosses(config),
          },
          sceneMs,
        ),
      startMs,
    );
  }

  private startScene(
    ticker: (sceneMs: number) => PreviewAnimationTicker | LookAnimationTicker,
    startMs = performance.now(),
  ) {
    this.ticker = ticker(this.clockMs);
    this.boatWakes?.reset();
    this.lastRenderMs = startMs;
  }

  /**
   * Moves the scene's clock on to the frame at `now`, and returns it. It stands
   * still while the explosion gets ready, as a preview has to show that one and
   * never the normal one.
   *
   * Of two in step, the first to draw a frame moves both clocks on, so that they stay
   * the same: no time is left to pass when the second comes to it.
   */
  private sceneTime(now: number): number {
    const all = this.inStep();
    if (this.partner) this.lookWhoIsShown(all);
    const passed = Math.max(0, now - this.lastRenderMs);
    // Every one is asked, as that is also what gets it ready.
    const isWaiting = all.map((p) => p.isGettingReady()).includes(true);
    for (const preview of all) {
      preview.lastRenderMs = Math.max(preview.lastRenderMs, now);
      if (!isWaiting) preview.clockMs += passed * preview.speed;
    }
    return this.clockMs;
  }

  /**
   * Of two in step, one that can be seen again starts both afresh. One that can't be
   * any more leaves the other to carry on, in its own loop.
   */
  private lookWhoIsShown(all: CosmeticPreviewRenderer[]): void {
    let hasAppeared = false;
    let hasGone = false;
    for (const preview of all) {
      const isShown = preview.isShown();
      if (isShown && !preview.wasShown) hasAppeared = true;
      if (!isShown && preview.wasShown) hasGone = true;
      preview.wasShown = isShown;
    }
    if (hasAppeared) this.playScene();
    else if (hasGone) this.shareLoop(all);
  }

  private isGettingReady(): boolean {
    // It gets ready in its own frames: one that draws none would never be done.
    if (this.partner && !this.wasShown) return false;
    return this.fxPass.isGettingReady(
      this.blastUnitType(),
      this.explosionParams,
    );
  }

  /** Restart the scene now. A paused or waiting one plays once it can. */
  replay(): void {
    if (this.isDisposed || !this.currentConfig) return;
    this.playScene();
  }

  /** 1 is normal, 0.25 slow, 0 paused. */
  setSpeed(speed: number): void {
    this.speed = speed;
  }

  /**
   * Look from closer or farther, at this scene and at the ones after it. An
   * explosion close up starts just before it lands, so going there and back
   * restarts it.
   * `skinZoom` is the shown skin's own distance, which "normal" means for it.
   */
  setZoomLevel(level: PreviewZoomLevel, skinZoom = 1.0): void {
    if (this.isDisposed) return;
    const wasCloseUp = this.isCloseUp();
    this.zoomLevel = level;
    this.skinZoom = skinZoom;
    this.applyCameraPreset(this.currentMode);
    if (this.currentConfig && this.isCloseUp() !== wasCloseUp) this.playScene();
  }

  /**
   * From now on, fit ships, trains, rails and buildings to the picture at each
   * distance, and follow what moves close up. For a host that has the person choose
   * one: the others keep the fixed views they were made for.
   */
  fitSubjects(): void {
    if (this.isDisposed || this.hasDistances) return;
    this.reframeAfter(() => (this.hasDistances = true));
  }

  /**
   * Whether this scene is fitted to the picture. A team game always is, and so is a
   * boat on its way to land.
   */
  private isFitted(): boolean {
    return (
      this.look === null &&
      (this.hasDistances ||
        this.teams !== null ||
        this.crosses(this.currentConfig)) &&
      isFittedMode(this.currentMode)
    );
  }

  /** Whether a scene is a boat with one of the wakes, which turns once and lands. */
  private crosses(config?: CosmeticPreviewConfig | null): boolean {
    return (
      this.settings.mapOverlay.boatWakes &&
      config?.effectAttributes !== undefined &&
      this.effectBlock(config) === BOAT_TRAIL_BLOCK &&
      isWakeStyle(config.effectAttributes.type)
    );
  }

  /** Start the scene again where a change also moves it: a fitted one has its own. */
  private reframeAfter(change: () => void): void {
    const before = this.isFitted();
    change();
    if (this.isFitted() === before) return;
    this.applyCameraPreset(this.currentMode);
    if (this.currentConfig) this.playScene();
  }

  /**
   * Show one blast of the previewed bomb, five in a row or 30 in one second, now
   * and for the explosions after it. Other cosmetics ignore it.
   */
  setBlasts(blasts: PreviewBlasts): void {
    if (this.isDisposed) return;
    const config = this.currentConfig;
    const before = config && this.blastsOf(config);
    this.blasts = blasts;
    if (!config) return;
    const now = this.blastsOf(config);
    if (now === before) return;
    // Only a crowd has a view of its own.
    if (now === "crowd" || before === "crowd")
      this.applyCameraPreset(this.currentMode);
    this.playScene();
  }

  /**
   * Show this scene, and the ones after it, as in a team game: the cosmetic's owner
   * and a neighbour, each in their team's colours. Null is free-for-all. The scene
   * carries on playing, unless it has to move to where both have land.
   */
  setTeams(teams: PreviewTeams | null): void {
    if (this.isDisposed) return;
    this.reframeAfter(() => (this.teams = teams));
    if (this.currentConfig) this.applyAppearance(this.currentConfig);
  }

  /** Give the neighbour their land in a team game, and take it back after one. */
  private shareLand(mode: CosmeticPreviewMode): void {
    const borderX = this.teams ? TEAM_BORDER_X[mode] : null;
    if (borderX === this.teamBorderX) return;
    this.teamBorderX = borderX;
    this.territoryPass.setTileState(
      borderX === null ? this.map.tileState : teamTiles(this.map, borderX),
    );
    this.borderFramesDirty = 3; // as in setLook
  }

  /** What a config's scene shows. */
  private blastsOf(config: CosmeticPreviewConfig): PreviewBlasts {
    const own = config.salvoMode ? "salvo" : "single";
    if (!config.explosionParams) return own;
    const asked = this.blasts ?? own;
    // A MIRV is many blasts already: it has no salvo.
    return asked === "salvo" && config.mode === "MIRV_CLUSTER"
      ? "single"
      : asked;
  }

  /** Whether the scene is an explosion seen close up, which is all about the blast. */
  private isCloseUp(): boolean {
    return (
      this.zoomLevel === "close" &&
      this.currentConfig?.explosionParams !== undefined &&
      this.blastsOf(this.currentConfig) !== "crowd"
    );
  }

  private isCrowd(): boolean {
    return (
      this.currentConfig !== undefined &&
      this.blastsOf(this.currentConfig) === "crowd"
    );
  }

  /** What explodes in the scene. */
  private blastUnitType(): string {
    if (this.look !== null) {
      const { nukeUnitType } = this.look;
      if (nukeUnitType === UT_MIRV) return UT_MIRV_WARHEAD;
      return nukeUnitType === UT_HYDROGEN_BOMB
        ? UT_HYDROGEN_BOMB
        : UT_ATOM_BOMB;
    }
    return landingBomb(this.currentMode, this.currentConfig?.cosmeticUnitType);
  }

  /** Colours, decoration and highlight: everything about a config but the animation. */
  private applyAppearance(config: CosmeticPreviewConfig): void {
    this.updateEffectTexture(config);
    this.shareLand(config.mode);

    const { teams } = this;
    if (config.mode === "SKIN") {
      const isPngSkin = config.skinUrl !== undefined;
      const { patternData, colors } = teams
        ? this.teamForm(config)
        : {
            patternData: config.patternData,
            colors: isPlainPattern(config)
              ? PLAIN_PATTERN_COLORS
              : config.effectColors,
          };
      const rgbColors = this.toRgb01(colors);
      this.territoryPass.setDecoration(config.skinUrl, patternData);
      // A team color on a PNG skin tints it like a team game; a pattern's
      // palette becomes the player's fill + border colors.
      this.territoryPass.setTeamMode(
        isPngSkin && (teams !== null || rgbColors.length > 0),
      );
      if (teams)
        this.updatePalette(
          teams.owner.fill,
          rgbColors[1] ?? teams.owner.border,
        );
      else this.updatePalette(rgbColors[0], rgbColors[1]);
    } else {
      this.updatePalette(teams?.owner.fill, teams?.owner.border);
    }
    this.structurePass.setHighlightOwner(config.mode === "BUILDING" ? 1 : 0);
  }

  /**
   * A pattern as a team game draws it (see teamPattern). One without colours of its own
   * stays as it is, in two shades of the team's.
   */
  private teamForm(config: CosmeticPreviewConfig): {
    patternData?: string;
    colors?: readonly string[];
  } {
    const { patternData, effectColors: colors } = config;
    if (patternData === undefined || colors?.length !== 2)
      return { patternData };
    const drawn = teamPattern({
      name: "preview",
      patternData,
      colorPalette: {
        name: "preview",
        primaryColor: colors[0],
        secondaryColor: colors[1],
      },
    });
    const palette = drawn.colorPalette!;
    return {
      patternData: drawn.patternData,
      colors: [palette.primaryColor, palette.secondaryColor],
    };
  }

  get zoom(): number {
    return this.camera.zoom;
  }

  pan(deltaWorldX: number, deltaWorldY: number): void {
    this.isViewChosen = true;
    this.camera.panBy(deltaWorldX, deltaWorldY);
  }

  resetCamera(): void {
    this.applyCameraPreset(this.currentMode);
  }

  /**
   * Swap in user-picked colors (skin palette, or an effect's color list), and
   * optionally other pattern data; keeps the camera.
   */
  setPreviewColors(colors: readonly string[], patternData?: string): void {
    if (!this.currentConfig) return;
    const attrs = this.currentConfig.effectAttributes;
    this.applyConfig(
      attrs
        ? {
            ...this.currentConfig,
            effectAttributes: { ...attrs, colors: [...colors] },
          }
        : {
            ...this.currentConfig,
            effectColors: colors,
            patternData: patternData ?? this.currentConfig.patternData,
          },
      false,
    );
  }

  /** Spiral nuke trails render as ribbon geometry, like SpiralTrails in-game. */
  private spiralParams(config: CosmeticPreviewConfig): SpiralParams | null {
    const attrs = config.effectAttributes;
    if (
      (config.mode !== "NUKE_MISSILE_TRAIL" &&
        config.mode !== "MIRV_CLUSTER") ||
      attrs?.type !== "spiral"
    ) {
      return null;
    }
    const colors = parseEffectColors(attrs.colors);
    if (colors.length === 0) return null;
    return {
      radius: attrs.radius,
      strands: attrs.strands,
      rotationSpeed: attrs.rotationSpeed,
      colors,
    };
  }

  setSalvoMode(enabled: boolean): void {
    if (!this.currentConfig) return;
    this.applyConfig({ ...this.currentConfig, salvoMode: enabled }, false);
  }

  zoomBy(factor: number): void {
    this.isViewChosen = true;
    this.camera.zoomTo(this.camera.zoom * factor);
  }

  zoomTo(level: number): void {
    this.camera.zoomTo(level);
  }

  zoomAtScreen(factor: number, screenX: number, screenY: number): void {
    this.isViewChosen = true;
    this.camera.zoomAtScreen(factor, screenX, screenY);
  }

  render(now: number): void {
    if (this.isDisposed) return;
    const gl = this.gl;

    const dpr = renderDpr();
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    const displayW = Math.round(cssW * dpr);
    const displayH = Math.round(cssH * dpr);

    if (this.canvas.width !== displayW || this.canvas.height !== displayH) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
      this.camera.resize(cssW, cssH);
      // These are fitted to the canvas, so a new size needs a new fit.
      const isFit =
        (this.isCrowd() || this.isCloseUp() || this.isFitted()) &&
        !this.isViewChosen;
      if (this.look !== null || isFit) this.applyCameraPreset(this.currentMode);
      if (!this.initialized) {
        this.initialized = true;
        this.applyCameraPreset(this.currentMode);
      }
    }

    if (this.canvas.clientWidth <= 0 || this.canvas.clientHeight <= 0) return;

    const sceneMs = this.sceneTime(now);
    const snapshot = this.withoutHidden(this.ticker.sample(sceneMs));
    this.follow(sceneMs);
    const camMat = this.camera.getMatrix();

    if (snapshot.isNewCycle) {
      this.fxPass.clear();
    }

    if (snapshot.detonationEvents.length > 0) {
      this.fxPass.applyDeadUnits(
        snapshot.detonationEvents.map((evt) => ({
          unitType: evt.unitType,
          pos: Math.floor(evt.y) * PREVIEW_MAP_W + Math.floor(evt.x),
          ownerSmallID: 1,
          reachedTarget: true,
          explosion: this.explosionParams,
          tickAge: 0,
        })),
      );
    }
    this.fxPass.tick();
    this.fxPass.drawOffscreen(camMat, this.camera.zoom);
    const hasTrails = this.sendTrails(snapshot);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    // In-game ocean clear color
    gl.clearColor(0.08, 0.12, 0.18, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.terrainPass.draw(camMat);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    if (this.drawsTerritory(this.currentMode)) {
      this.territoryPass.draw(camMat);
    }
    if (this.look !== null || this.teamBorderX !== null)
      this.drawBorders(camMat);
    if (
      this.look !== null ||
      this.currentMode === "TRAIN" ||
      this.currentMode === "RAILROAD"
    ) {
      this.railroadPass.draw(camMat, this.camera.zoom);
    }

    this.renderTrails(snapshot, camMat, hasTrails);
    this.renderUnits(snapshot, camMat, sceneMs);

    this.fxPass.draw(camMat, this.camera.zoom);
  }

  private getTrailSteps(): TrailSteps {
    return (this.liveTrailSteps ??= new TrailSteps());
  }

  /**
   * Hand TrailPass the rows of the trails that changed. Without distances it gets the
   * whole map: two pictures of that in every frame would be a lot for a phone.
   */
  private uploadTrails(first: number, last: number): void {
    const { trailPass, liveTrailData, liveTrailSteps } = this;
    if (liveTrailSteps)
      trailPass.applyLiveDelta(
        liveTrailData,
        first,
        last,
        undefined,
        liveTrailSteps,
      );
    else trailPass.setLiveRef(liveTrailData, liveTrailSteps);
    liveTrailSteps?.clearChanged();
  }

  /**
   * Sends the lines of boats and missiles to the WebGL trail pass. Returns whether there
   * can be any to draw. Call it before the screen is set up: what is sent tile by tile is
   * drawn in a picture of another size, without blending.
   *
   * Optimizes CPU throughput by clearing only previously modified indices
   * rather than re-zeroing the entire 512x512 buffer on every frame. A boat with a wake
   * comes from its launch point (PREVIEW_CROSSING), and its points are the tiles from
   * there in order.
   */
  private sendTrails(snapshot: PreviewAnimationSnapshot): boolean {
    const steps = this.liveTrailSteps;
    let first = Infinity;
    let last = -1;
    const change = (idx: number, value: number, slot: number, step: number) => {
      this.liveTrailData[idx] = slot > 0 ? value | TRAIL_STEP_BIT : value;
      steps?.set(idx, slot, step);
      const row = Math.floor(idx / PREVIEW_MAP_W);
      first = Math.min(first, row);
      last = Math.max(last, row);
    };
    for (const idx of this.lastActiveTrailIndices) {
      change(idx, 0, 0, 0);
    }
    this.lastActiveTrailIndices.length = 0;

    let boatTiles = 0;
    let boatAt = 0;
    const hasTrails = snapshot.trailPoints.length > 0 || this.hasWakeLine;
    if (hasTrails) {
      for (const pt of snapshot.trailPoints) {
        const idx = Math.floor(pt.y) * PREVIEW_MAP_W + Math.floor(pt.x);
        if (idx >= 0 && idx < this.liveTrailData.length) {
          const ownerBits = 1 & 0x0fff;
          const flagBits = pt.isNuke ? 1 << 12 : 0;
          if (this.hasWakeLine && !pt.isNuke) {
            change(idx, ownerBits, FIRST_BOAT_SLOT, boatTiles++);
            boatAt = idx;
          } else change(idx, ownerBits | flagBits, 0, 0);
          this.lastActiveTrailIndices.push(idx);
        }
      }
      if (boatTiles > 0) {
        // The last of them is the one it is on.
        this.trailPass.setBoatPaths([
          { slot: FIRST_BOAT_SLOT, headDist: boatTiles - 1, end: boatAt },
        ]);
      }
    }
    this.uploadTrails(first, last);
    this.trailPass.flushTexture();
    return hasTrails;
  }

  /** Draws those lines, the effects of the trails and the wakes. */
  private renderTrails(
    snapshot: PreviewAnimationSnapshot,
    camMat: Float32Array,
    hasTrails: boolean,
  ): void {
    if (hasTrails) {
      this.trailPass.setHasWakes(this.boatWakes?.isReady ?? false);
      this.trailPass.draw(camMat);
    }
    if (snapshot.spiralRibbons.length > 0) {
      this.spiralPass.updateRibbons(snapshot.spiralRibbons);
      this.spiralPass.draw(camMat);
    }
    const tick = Math.floor(this.clockMs / PREVIEW_TICK_MS);
    this.boatWakes?.draw(snapshot.units, tick, camMat, this.camera.zoom);
  }

  /** Get what an item with a boat wake is drawn with, and drop it otherwise. */
  private setBoatWake(attrs: PaletteEffectAttributes | undefined): void {
    const style =
      this.settings.mapOverlay.boatWakes &&
      attrs !== undefined &&
      isWakeStyle(attrs.type) &&
      parseEffectColors(attrs.colors).length > 0
        ? attrs.type
        : null;
    this.hasWakeLine = style !== null;
    if (this.hasWakeLine) this.getTrailSteps();
    // WakePass only has those that move. The others are their line.
    if (style === null || !isMovingWake(style)) {
      this.boatWakes?.dispose();
      this.boatWakes = null;
      return;
    }
    if (this.boatWakes === null) {
      this.boatWakes = new PreviewBoatWakes(
        this.gl,
        this.map,
        this.effectTex,
        this.settings,
        PREVIEW_OWNER_ID,
        PREVIEW_TICK_MS,
        prefersReducedMotion,
      );
      this.boatWakes.setTimeFn(this.clock, this.colorsFromMs);
    }
    this.boatWakes.setEffects(this.effectBuffer);
  }

  private renderUnits(
    snapshot: PreviewAnimationSnapshot,
    camMat: Float32Array,
    now: number,
  ): void {
    const structures = snapshot.structures ?? [];
    if (structures.length > 0) {
      this.structureMap.clear();
      for (const u of structures) {
        this.structureMap.set(u.id, u);
      }
      this.structurePass.updateStructures(this.structureMap);
      this.structurePass.draw(camMat, this.camera.zoom);
    }

    this.unitMap.clear();
    for (const u of snapshot.units) {
      this.unitMap.set(u.id, u);
    }
    const tick = Math.floor(now / PREVIEW_TICK_MS);
    if (tick !== this.lastUnitTick) {
      // Units advance once per simulated tick, as in a match: UnitPass lerps
      // missiles lastPos→pos between ticks, and the flicker hash re-rolls per
      // tick instead of every frame.
      this.lastUnitTick = tick;
      this.frameTick++;
      this.unitPass.setFrameTick(this.frameTick);
      this.unitPass.updateUnits(this.unitMap, tick);
    }
    if (snapshot.units.length > 0) {
      this.unitPass.drawGround(camMat);
      this.unitPass.drawMissiles(camMat);
    }
  }

  /**
   * Keep the ship or train of a close view where it is in the picture, and with it
   * whatever place and distance the person has chosen. Units move once per tick, so
   * the camera does too.
   */
  private follow(sceneMs: number): void {
    if (!this.isFitted() || !followsSubject(this.currentMode, this.zoomLevel))
      return;
    const isMoving =
      Math.floor(sceneMs / PREVIEW_TICK_MS) !== this.lastUnitTick;
    const { followed: from, ticker } = this;
    if ((from && !isMoving) || !(ticker instanceof PreviewAnimationTicker))
      return;
    const to = ticker.followPoint(sceneMs);
    if (!to) return;
    if (from) this.camera.panBy(to.x - from.x, to.y - from.y);
    else this.camera.panTo(to.x, to.y);
    this.followed = to;
  }

  /** Where a name goes on the look scene, as the game would place it. */
  placeLookName(owner: number, name: string): LookNamePlacement | null {
    if (this.lookTiles === null) return null;
    return placeLookName(this.lookTiles, this.map.terrainBytes, owner, name);
  }

  /** Who owns a tile of the look scene (0 outside it or for no-one). */
  lookOwnerAt(x: number, y: number): number {
    if (this.lookTiles === null || x < 0 || y < 0) return 0;
    if (x >= this.map.mapW || y >= this.map.mapH) return 0;
    return this.lookTiles[Math.floor(y) * this.map.mapW + Math.floor(x)];
  }

  /**
   * Light up what a part of the look scene controls, as hovering does in a
   * match: the territory (and its border) for the skin, the buildings for
   * structures, the neighbour for the nuke. Null clears it.
   */
  highlightLookPart(part: string | null): void {
    const territory =
      part === "skin" || part === "flag" || part === "crown"
        ? PREVIEW_OWNER_ID
        : part === "atom" || part === "nukeTrail"
          ? LOOK_ENEMY_OWNER_ID
          : 0;
    this.territoryPass.setHighlightOwner(territory);
    this.borderPass.setHighlightOwner(territory);
    this.borderStampPass.setHighlightOwner(territory);
    this.borderFramesDirty = Math.max(this.borderFramesDirty, 1);
    this.structurePass.setHighlightOwner(
      part === "structures" ? PREVIEW_OWNER_ID : 0,
    );
  }

  /** The camera centre and zoom that fit the given map tiles on the canvas. */
  fitBounds(b: LookBounds): { x: number; y: number; zoom: number } {
    // Zoom is device pixels per tile.
    const zoom = Math.min(
      this.canvas.width / (b.maxX - b.minX),
      this.canvas.height / (b.maxY - b.minY),
    );
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, zoom };
  }

  /**
   * Leave out the look scene's buildings and train inside `b` (map tiles),
   * or none for null: while the flag or crown is changed, nothing sits on
   * the name plate.
   */
  hideBuildingsIn(b: LookBounds | null): void {
    this.hiddenBox = b;
  }

  private withoutHidden(
    snap: PreviewAnimationSnapshot,
  ): PreviewAnimationSnapshot {
    const b = this.hiddenBox;
    if (b === null || this.look === null) return snap;
    const inside = (pos: number) => {
      const x = pos % PREVIEW_MAP_W;
      const y = Math.floor(pos / PREVIEW_MAP_W);
      return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
    };
    return {
      ...snap,
      structures: (snap.structures ?? []).filter((u) => !inside(u.pos)),
      // Ids below 2000 are the buildings and the train (LookAnimationTicker).
      units: snap.units.filter((u) => u.id >= 2000 || !inside(u.pos)),
    };
  }

  /** Border lines around each territory, after the fill, where there are two owners. */
  private drawBorders(camMat: Float32Array): void {
    const gl = this.gl;
    if (this.borderFramesDirty > 0) {
      this.borderFramesDirty--;
      this.borderPass.markGlobalDirty();
    }
    // Renders into its own framebuffer at map size: put the screen back after.
    this.borderPass.draw();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.borderStampPass.draw(camMat);
  }

  /**
   * Owned-territory fill is part of the scene for skins and rail previews, and in a
   * team game of every scene.
   */
  private drawsTerritory(mode: CosmeticPreviewMode): boolean {
    return (
      this.teamBorderX !== null ||
      mode === "SKIN" ||
      mode === "TRAIN" ||
      mode === "RAILROAD"
    );
  }

  private createRailroadPass(terrainBytes: Uint8Array): RailroadPass {
    const pass = new RailroadPass(
      this.gl,
      PREVIEW_MAP_W,
      PREVIEW_MAP_H,
      this.territoryPass.tileTexture,
      this.paletteTex,
      this.effectTex,
      terrainBytes,
      this.settings,
    );
    pass.setLocalPlayer(PREVIEW_OWNER_ID);
    pass.setLocalRailColor(...LOCAL_RAIL_COLOR);
    pass.uploadRailroadState(getPreviewRailLoop().railroadState);
    return pass;
  }

  private applyCameraPreset(mode: CosmeticPreviewMode): void {
    this.isViewChosen = false;
    this.followed = null;
    this.settings.railroad.railMinZoom = this.isFitted()
      ? FITTED_RAIL_MIN_ZOOM
      : this.railMinZoom;
    if (this.look !== null) {
      const c = this.fitBounds(LOOK_BOUNDS);
      this.camera.setCameraState(c.x, c.y, c.zoom);
      return;
    }
    const fitted = this.isFitted() ? this.fittedView(mode) : null;
    if (fitted) {
      this.camera.setCameraState(fitted.x, fitted.y, fitted.zoom);
      return;
    }
    let center: { x: number; y: number };
    let zoom: number;
    switch (mode) {
      case "WARSHIP_BOAT_TRAIL":
        center = PREVIEW_SCENE.ocean;
        zoom = 4.4;
        break;
      case "BUILDING":
        center = PREVIEW_SCENE.coast;
        zoom = 2.4;
        break;
      case "TRAIN":
      case "RAILROAD":
        // Above railDetailZoom so the rails draw as sprites, like up close in-game.
        center = PREVIEW_SCENE.land;
        zoom = 6.5;
        break;
      case "NUKE_MISSILE_TRAIL":
      case "NUKE_EXPLOSION":
      case "MIRV_CLUSTER":
        center = PREVIEW_SCENE.land;
        zoom = 1.35;
        break;
      case "SKIN":
      default:
        center = PREVIEW_SCENE.land;
        zoom = this.skinZoom;
        break;
    }
    if (this.isCloseUp()) {
      center = mode === "MIRV_CLUSTER" ? MIRV_WARHEAD_TARGETS[0] : NUKE_IMPACT;
      this.camera.setCameraState(center.x, center.y, this.closeZoom(zoom));
      return;
    }
    if (this.isCrowd()) {
      center = PREVIEW_SCENE.land;
      // Far enough out for all of them. A hidden canvas has no size to fit:
      // render() fits it once it shows.
      if (this.canvas.clientWidth > 0 && this.canvas.clientHeight > 0)
        zoom = Math.min(zoom, this.fitBounds(this.crowdBounds()).zoom);
    }
    this.camera.setCameraState(
      center.x,
      center.y,
      zoom * PREVIEW_ZOOM[this.zoomLevel],
    );
  }

  private fittedView(mode: CosmeticPreviewMode) {
    const { clientWidth, clientHeight, width, height } = this.canvas;
    const dpr = renderDpr();
    // A hidden canvas has no size: as before for now, and render() fits a new one.
    return frameScene(
      mode,
      this.currentConfig?.cosmeticUnitType,
      this.zoomLevel,
      clientWidth > 0 ? clientWidth * dpr : width,
      clientHeight > 0 ? clientHeight * dpr : height,
      this.crosses(this.currentConfig),
    );
  }

  /**
   * The zoom for a blast close up. Its damage area takes up CLOSE_SHARE, or more
   * where the normal zoom is nearer than that. A style that starts out wider than
   * the area still fits. The diameter it has now makes no difference.
   */
  private closeZoom(normal: number): number {
    const unitType = this.blastUnitType();
    const side = Math.min(this.canvas.width, this.canvas.height);
    const fit = (tiles: number, share: number) => (share * side) / tiles;
    const area = 2 * NUKE_MAGNITUDES[unitType].outer;
    const zoom = Math.max(
      fit(area, CLOSE_SHARE),
      Math.min(normal, fit(area, MAX_CLOSE_SHARE)),
    );
    const style = effectStyle(
      "nukeExplosion",
      this.explosionParams?.type ?? "",
    );
    const size = style?.settings.find((s) => s.key === "size");
    if (!size) return zoom;
    const start = perBomb(size.default, UNIT_TYPE_TO_NUKE_TYPE[unitType]);
    return Math.min(zoom, fit(start, MAX_CLOSE_SHARE));
  }

  /** The map tiles a crowd's blasts cover. */
  private crowdBounds(): LookBounds {
    const bomb = this.blastUnitType();
    const radius = NUKE_MAGNITUDES[bomb].outer;
    const targets = crowdTargets(bomb);
    const xs = targets.map((t) => t.x);
    const ys = targets.map((t) => t.y);
    return {
      minX: Math.min(...xs) - radius,
      maxX: Math.max(...xs) + radius,
      minY: Math.min(...ys) - radius,
      maxY: Math.max(...ys) + radius,
    };
  }

  private createPaletteTexture(): WebGLTexture {
    this.writePaletteEntry(DEFAULT_FILL, DEFAULT_BORDER);
    // Only the whole-look scene and a team game have tiles of this owner.
    this.writePaletteEntry(ENEMY_FILL, ENEMY_BORDER, LOOK_ENEMY_OWNER_ID);
    return createTexture2D(this.gl, {
      width: getPaletteSize(),
      height: 2,
      internalFormat: this.gl.RGBA32F,
      format: this.gl.RGBA,
      type: this.gl.FLOAT,
      data: this.paletteData,
      filter: this.gl.NEAREST,
    });
  }

  /** Same layout as WebGLFrameBuilder.writePaletteEntry: row 0 = fill, row 1 = border. */
  private writePaletteEntry(
    fill: readonly [number, number, number],
    border: readonly [number, number, number],
    owner = PREVIEW_OWNER_ID,
  ): void {
    const data = this.paletteData;
    const fillOff = owner * 4;
    data[fillOff] = fill[0];
    data[fillOff + 1] = fill[1];
    data[fillOff + 2] = fill[2];
    data[fillOff + 3] = 150 / 255;
    const borderOff = getPaletteSize() * 4 + owner * 4;
    data[borderOff] = border[0];
    data[borderOff + 1] = border[1];
    data[borderOff + 2] = border[2];
    data[borderOff + 3] = 1.0;
  }

  /** Recolor the preview player (undefined = default colors) and re-upload the palette. */
  private updatePalette(
    fill?: readonly [number, number, number],
    border?: readonly [number, number, number],
  ): void {
    const f = fill ?? DEFAULT_FILL;
    const b =
      border ?? (fill ? [f[0] * 0.6, f[1] * 0.6, f[2] * 0.6] : DEFAULT_BORDER);
    this.writePaletteEntry(f, b);
    const { fill: enemyFill, border: enemyBorder } = this.teams?.neighbour ?? {
      fill: ENEMY_FILL,
      border: ENEMY_BORDER,
    };
    this.writePaletteEntry(enemyFill, enemyBorder, LOOK_ENEMY_OWNER_ID);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      getPaletteSize(),
      2,
      gl.RGBA,
      gl.FLOAT,
      this.paletteData,
    );
  }

  private createEffectTexture(): WebGLTexture {
    const width = getPaletteSize();
    const height = MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS;
    const data = new Float32Array(width * height * 4);

    return createTexture2D(this.gl, {
      width,
      height,
      internalFormat: this.gl.RGBA32F,
      format: this.gl.RGBA,
      type: this.gl.FLOAT,
      data,
      filter: this.gl.NEAREST,
    });
  }

  /**
   * Effect-palette block the previewed effect lights up, or null when the
   * scene shows no palette effect. Mirrors the in-game consumers: transport
   * wakes (0) and warship hulls (WARSHIP) are separate slots, nuke and MIRV
   * warhead trails both carry the nuke bit (1).
   */
  private effectBlock(config: CosmeticPreviewConfig): number | null {
    switch (config.mode) {
      case "WARSHIP_BOAT_TRAIL":
        if (config.cosmeticUnitType === UT_TRANSPORT) return BOAT_TRAIL_BLOCK;
        if (config.cosmeticUnitType === UT_WARSHIP) return WARSHIP_EFFECT_BLOCK;
        return null;
      case "NUKE_MISSILE_TRAIL":
      case "MIRV_CLUSTER":
        return 1;
      case "BUILDING":
        return STRUCTURES_EFFECT_BLOCK;
      case "TRAIN":
        return TRAIN_EFFECT_BLOCK;
      case "RAILROAD":
        return RAILROAD_EFFECT_BLOCK;
      default:
        return null;
    }
  }

  private updateEffectTexture(config: CosmeticPreviewConfig): void {
    const blocks = new Map<number, PaletteEffectAttributes>();
    const block = this.effectBlock(config);
    if (block !== null && config.effectAttributes) {
      blocks.set(block, config.effectAttributes);
    }
    this.writeEffectBlocks(blocks);
  }

  /** Light up each given effect-palette block for the preview player, and only those. */
  private writeEffectBlocks(
    blocks: ReadonlyMap<number, PaletteEffectAttributes>,
  ): void {
    const width = getPaletteSize();
    const height = MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS;
    const data = this.effectBuffer;
    data.fill(0);

    const entry = this.effectEntryScratch;
    for (const [block, attrs] of blocks) {
      // As in a match, see writePlayerEffects.
      packEffectEntry(attrs, entry, this.settings.mapOverlay.boatWakes);
      const rowBase = block * MAX_TRAIL_COLORS;
      for (let r = 0; r < MAX_TRAIL_COLORS; r++) {
        const off = ((rowBase + r) * width + PREVIEW_OWNER_ID) * 4;
        data.set(entry.subarray(r * 4, r * 4 + 4), off);
      }
    }

    this.gl.bindTexture(this.gl.TEXTURE_2D, this.effectTex);
    this.gl.texSubImage2D(
      this.gl.TEXTURE_2D,
      0,
      0,
      0,
      width,
      height,
      this.gl.RGBA,
      this.gl.FLOAT,
      data,
    );
    this.setBoatWake(blocks.get(BOAT_TRAIL_BLOCK));
  }

  private createTrailTexture(): WebGLTexture {
    return createTexture2D(this.gl, {
      width: PREVIEW_MAP_W,
      height: PREVIEW_MAP_H,
      internalFormat: this.gl.R16UI,
      format: this.gl.RED_INTEGER,
      type: this.gl.UNSIGNED_SHORT,
      data: null,
      filter: this.gl.NEAREST,
    });
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;

    const gl = this.gl;
    gl.deleteTexture(this.paletteTex);
    gl.deleteTexture(this.effectTex);
    gl.deleteTexture(this.trailTex);

    this.terrainPass.dispose();
    this.territoryPass.dispose();
    this.railroadPass.dispose();
    this.borderPass.dispose();
    this.borderStampPass.dispose();
    gl.deleteTexture(this.noDefenseTex);
    gl.deleteTexture(this.noAffiliationTex);
    this.unitPass.dispose();
    this.boatWakes?.dispose();
    this.structurePass.dispose();
    this.trailPass.dispose();
    this.spiralPass.dispose();
    this.fxPass.dispose();

    // Deleting GL resources isn't enough — the context itself counts against
    // the browser's WebGL context limit until it's GC'd. Explicitly drop it so
    // repeatedly opening the preview modal doesn't overflow.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
