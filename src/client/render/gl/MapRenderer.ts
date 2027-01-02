/**
 * MapRenderer — public facade for the WebGL map renderer.
 *
 * Wraps GPURenderer as a private implementation detail and survives WebGL
 * context loss: when the context is lost the renderer is disposed, and on
 * restore a fresh GPURenderer is created and `onContextRestored` fires so
 * the owner can re-upload all simulation state.
 *
 * This is a pure data sink. Input handling lives in InputHandler/EventBus;
 * camera state is pushed in each frame via setCameraState. Consumers only
 * touch MapRenderer — they never import GPURenderer or Camera.
 */

import type { MapLayer } from "@openfront/engine-api/game/MapFiles";
import type { Config } from "@openfront/engine-lib/configuration/Config";
import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import type { NewExplosionStyle } from "@openfront/shared/EffectSettings";
import { all, type Cleanup, on } from "../../Lifecycle";
import type { SpiralRibbon } from "../frame/SpiralTrails";
import type { TrailPath } from "../frame/TrailPaths";
import type { TrailSteps } from "../frame/TrailSteps";
import type {
  AttackRingInput,
  BonusEvent,
  ConquestFx,
  DeadUnitFx,
  GhostPreviewData,
  NameEntry,
  NukeTelegraphData,
  NukeTrajectoryData,
  PlayerNameStatic,
  PlayerState,
  PlayerStatic,
  PlayerStatusData,
  RendererConfig,
  TerrainRect,
  UnitState,
} from "../types";
import type { SpawnCenter } from "./passes/SpawnOverlayPass";
import type { AttackTroopLabel } from "./passes/WorldTextPass";
import { type GpuInfo, GPURenderer } from "./Renderer";
import type { RenderSettings } from "./RenderSettings";
import type { SeasonalArt } from "./SeasonalArt";

/** A context loss and what came of it, for telemetry. */
export type GLContextEvent =
  | {
      kind: "lost";
      /** Losses on this canvas so far, this one included. */
      lossCount: number;
      /** How long the lost renderer had been running. */
      rendererAgeMs: number;
      /** Estimated GPU memory the renderer held when the context went. */
      gpuBytes: number;
      gpuPeakBytes: number;
    }
  | { kind: "restored"; lossCount: number; restoreMs: number }
  | {
      kind: "restore_failed";
      lossCount: number;
      restoreMs: number;
      error: unknown;
    };

export class MapRenderer {
  private renderer: GPURenderer | null = null;
  private resizeObs: ResizeObserver | null = null;
  private readonly stopListening: Cleanup;
  // Stored layer data for context-restore re-creation.
  private storedLayers: MapLayer[] = [];
  private storedLayerImages: Map<string, ImageBitmap> = new Map();
  // Layer state that survives context loss (GPU textures do not).
  private layerVisibility = new Map<string, boolean>();
  private layerAlpha = new Map<string, number>();
  private layerDestroyedMasks = new Map<string, Uint8Array>();

  /**
   * Called after a lost WebGL context is restored and the renderer has been
   * recreated. The owner must re-upload all simulation state (textures and
   * geometry are gone).
   */
  onContextRestored: (() => void) | null = null;

  /** Called on every context loss, restore and failed restore. */
  onContextEvent: ((event: GLContextEvent) => void) | null = null;

  private lossCount = 0;
  private lostAt = 0;
  private rendererStartedAt = 0;
  // Kept past a loss, when there is no renderer to ask.
  private lastGpu: GpuInfo | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private header: RendererConfig,
    // Called (not stored) whenever terrain bytes are needed — initial bake
    // and every context restore. Regenerating on demand avoids retaining a
    // map-sized buffer for the rare restore path.
    private terrainSource: () => Uint8Array,
    private paletteData: Float32Array,
    private config: Config,
    // Resolved render settings (defaults + overrides). Held so the same object
    // is re-used when a GPURenderer is recreated after a context restore,
    // preserving any user overrides that were applied to it.
    private settings: RenderSettings,
    private raf?: typeof requestAnimationFrame,
    private caf?: typeof cancelAnimationFrame,
    // Limited-time sprites, if any. Held like the settings, so a context
    // restore keeps the look the game started with.
    private seasonal?: SeasonalArt,
    // Whether the player asked for less motion: their explosions are then still.
    private reducedMotion?: () => boolean,
  ) {
    this.initRenderer();

    this.resizeObs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) this.renderer?.resize(width, height);
      }
    });
    this.resizeObs.observe(canvas);

    this.stopListening = all(
      on(canvas, "webglcontextlost", this.handleContextLost),
      on(canvas, "webglcontextrestored", this.handleContextRestored),
    );
  }

  private initRenderer = () => {
    // The lost context's objects went with it; count the new renderer's from
    // zero. Same context object, so the same tracker.
    this.lastGpu?.memory.reset();
    this.renderer = new GPURenderer(
      this.canvas,
      this.header,
      this.terrainSource,
      this.paletteData,
      this.config,
      this.settings,
      this.raf,
      this.caf,
      this.seasonal,
      this.reducedMotion,
    );

    this.lastGpu = this.renderer.gpu;
    this.rendererStartedAt = performance.now();

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width > 0) this.renderer.resize(rect.width, rect.height);
  };

  private handleContextLost = (e: Event) => {
    // preventDefault is what asks the browser to restore the context. Disposal
    // must then leave the context alone: calling loseContext() re-loses it
    // *manually*, which switches Chromium to manual recovery, so
    // webglcontextrestored never arrives and the map stays blank for the rest
    // of the session under a HUD that carries on updating.
    e.preventDefault();
    console.warn("[Renderer] WebGL context lost — awaiting restore");
    this.lossCount++;
    this.lostAt = performance.now();
    this.emitContextEvent({
      kind: "lost",
      lossCount: this.lossCount,
      rendererAgeMs: Math.round(this.lostAt - this.rendererStartedAt),
      gpuBytes: this.lastGpu?.memory.bytes ?? 0,
      gpuPeakBytes: this.lastGpu?.memory.peakBytes ?? 0,
    });
    if (this.renderer) {
      this.renderer.dispose({ releaseContext: false });
      this.renderer = null;
    }
  };

  private handleContextRestored = () => {
    console.warn("[Renderer] WebGL context restored");
    try {
      this.initRenderer();
    } catch (err) {
      // Chromium turns hardware acceleration off after repeated GPU-process
      // crashes, so the re-acquired context can come back software-only and
      // initGL rejects it. Nothing left to do but leave the map blank —
      // without this the throw escapes the event handler unlogged.
      this.renderer = null;
      console.error("[Renderer] context restore failed", err);
      this.emitContextEvent({
        kind: "restore_failed",
        lossCount: this.lossCount,
        restoreMs: Math.round(performance.now() - this.lostAt),
        error: err,
      });
      return;
    }
    // A map layer whose program fails to build must not stop the owner's
    // re-upload, and either failure makes this restore a failed one.
    let failure: unknown = null;
    try {
      this.restoreMapLayers();
    } catch (err) {
      failure = err;
      console.error("[Renderer] map layer restore failed", err);
    }
    try {
      this.onContextRestored?.();
    } catch (err) {
      failure ??= err;
      console.error("[Renderer] state re-upload after restore failed", err);
    }
    const restoreMs = Math.round(performance.now() - this.lostAt);
    this.emitContextEvent(
      failure === null
        ? { kind: "restored", lossCount: this.lossCount, restoreMs }
        : {
            kind: "restore_failed",
            lossCount: this.lossCount,
            restoreMs,
            error: failure,
          },
    );
  };

  private restoreMapLayers(): void {
    if (this.storedLayers.length === 0 || this.storedLayerImages.size === 0) {
      return;
    }
    this.renderer?.setMapLayers(this.storedLayers, this.storedLayerImages);
    for (const [id, vis] of this.layerVisibility) {
      this.renderer?.setLayerVisible(id, vis);
    }
    for (const [id, alpha] of this.layerAlpha) {
      this.renderer?.setLayerAlpha(id, alpha);
    }
    for (const [id, mask] of this.layerDestroyedMasks) {
      this.renderer?.setLayerDestroyedMask(id, mask);
    }
  }

  /**
   * Set when the context is hardware-accelerated but its MAX_TEXTURE_SIZE is
   * below what the game needs (fingerprinting protection, #4357). The game
   * runs, but the map may render with black areas — the owner should warn.
   */
  get glLimited(): { renderer: string; maxTextureSize: number } | null {
    return this.renderer?.glLimited ?? null;
  }

  /** The GPU in use, or the last one when the context is lost. */
  get gpu(): GpuInfo | null {
    return this.renderer?.gpu ?? this.lastGpu;
  }

  get contextLossCount(): number {
    return this.lossCount;
  }

  private emitContextEvent(event: GLContextEvent): void {
    try {
      this.onContextEvent?.(event);
    } catch (err) {
      // A telemetry listener must not stop the restore path.
      console.error("[Renderer] context event listener failed", err);
    }
  }

  // ---- Camera ----

  setCameraState(x: number, y: number, z: number): void {
    this.renderer?.setCameraState(x, y, z);
  }

  // ---- Data upload ----

  uploadLiveDelta(
    tileState: Uint16Array,
    changedTiles: readonly number[],
  ): void {
    this.renderer?.uploadLiveDelta(tileState, changedTiles);
  }
  /** Drain all territory drip buckets immediately (used for offline exports and snapshot draws). */
  flushTileDrip(): void {
    this.renderer?.flushTileDrip();
  }

  /** Forward live trail delta (dirty rows or changed tiles) to the GPU renderer. */
  uploadLiveTrailDelta(
    trailState: Uint16Array,
    dirtyRowMin: number,
    dirtyRowMax: number,
    changedTiles?: readonly number[],
    trailSteps?: TrailSteps | null,
  ): void {
    this.renderer?.uploadLiveTrailDelta(
      trailState,
      dirtyRowMin,
      dirtyRowMax,
      changedTiles,
      trailSteps,
    );
  }
  /** Upload full tile + trail state without resetting bloom (for live play). */
  uploadTileAndTrailState(
    tileState: Uint16Array,
    trailState: Uint16Array,
    trailSteps?: TrailSteps | null,
  ): void {
    this.renderer?.uploadTileAndTrailState(tileState, trailState, trailSteps);
  }
  updateSpiralRibbons(ribbons: readonly SpiralRibbon[]): void {
    this.renderer?.updateSpiralRibbons(ribbons);
  }
  updateWakePaths(paths: readonly TrailPath<unknown>[]): void {
    this.renderer?.updateWakePaths(paths);
  }
  updatePalette(paletteData: Float32Array): void {
    this.renderer?.updatePalette(paletteData);
  }
  updateEffectPalette(effectData: Float32Array): void {
    this.renderer?.updateEffectPalette(effectData);
  }
  addPlayers(
    players: PlayerStatic[],
    paletteData: Float32Array,
    patternMeta: Float32Array,
    patternData: Uint8Array,
  ): void {
    this.renderer?.addPlayers(players, paletteData, patternMeta, patternData);
  }
  updatePlayerCosmetics(
    players: PlayerStatic[],
    paletteData: Float32Array,
    patternMeta: Float32Array,
    patternData: Uint8Array,
  ): void {
    this.renderer?.updatePlayerCosmetics(
      players,
      paletteData,
      patternMeta,
      patternData,
    );
  }
  setPlayerSkin(smallID: number, url: string | null): void {
    this.renderer?.setPlayerSkin(smallID, url);
  }
  initSkinAtlas(urls: readonly string[]): void {
    this.renderer?.initSkinAtlas(urls);
  }
  setPlayerSpawn(smallID: number, x: number, y: number): void {
    this.renderer?.setPlayerSpawn(smallID, x, y);
  }
  uploadRailroadState(data: Uint8Array): void {
    this.renderer?.uploadRailroadState(data);
  }
  updateUnits(units: Map<number, UnitState>, gameTick: number): void {
    this.renderer?.updateUnits(units, gameTick);
  }
  updateNames(
    names: Map<string, NameEntry>,
    players: Map<number, PlayerState>,
    snap: boolean,
    statusData?: Map<number, PlayerStatusData>,
  ): void {
    this.renderer?.updateNames(names, players, snap, statusData);
  }
  refreshNames(displayNames: Map<string, PlayerNameStatic>): void {
    this.renderer?.refreshNames(displayNames);
  }
  updateRelations(data: Uint8Array, size: number): void {
    this.renderer?.updateRelations(data, size);
  }
  updateStructures(units: Map<number, UnitState>): void {
    this.renderer?.updateStructures(units);
  }
  /** Gets a player's explosion ready before its first blast, without waiting. */
  prepareExplosion(type: NewExplosionStyle, bomb: NukeExplosionType): void {
    this.renderer?.prepareExplosion(type, bomb);
  }
  applyDeadUnits(deadUnits: DeadUnitFx[]): void {
    this.renderer?.applyDeadUnits(deadUnits);
  }
  /** Play a seasonal ambient effect at a tile (no-op in the normal look). */
  spawnAmbientFx(tileRef: number): void {
    this.renderer?.spawnAmbientFx(tileRef);
  }
  applyConquestEvents(events: ConquestFx[]): void {
    this.renderer?.applyConquestEvents(events);
  }
  setAttackTroopLabels(labels: AttackTroopLabel[]): void {
    this.renderer?.setAttackTroopLabels(labels);
  }
  applyBonusEvents(events: BonusEvent[]): void {
    this.renderer?.applyBonusEvents(events);
  }
  triggerBlockedFlash(tileX: number, tileY: number): void {
    this.renderer?.triggerBlockedFlash(tileX, tileY);
  }
  applyRailroadDust(tileRefs: number[]): void {
    this.renderer?.applyRailroadDust(tileRefs);
  }
  /**
   * Refresh terrain texels whose underlying terrain byte changed (water
   * nukes). Each rect's bytes are stored row-major, concatenated in `bytes`
   * in rect order.
   */
  applyTerrainRects(rects: readonly TerrainRect[], bytes: Uint8Array): void {
    this.renderer?.applyTerrainRects(rects, bytes);
  }

  /** Rebuild the terrain texture from current settings (e.g. ocean color). */
  rebuildTerrain(): void {
    this.renderer?.rebuildTerrain();
  }
  updateAttackRings(rings: AttackRingInput[]): void {
    this.renderer?.updateAttackRings(rings);
  }

  /** Update ghost structure preview (build-mode visualization). null = clear. */
  updateGhostPreview(data: GhostPreviewData | null): void {
    this.renderer?.updateGhostPreview(data);
  }

  // ---- Nuke UI ----

  /** Update nuke trajectory preview arc. null = hide. */
  updateNukeTrajectory(data: NukeTrajectoryData | null): void {
    this.renderer?.updateNukeTrajectory(data);
  }

  /** Update in-flight nuke target telegraph circles. */
  updateNukeTelegraphs(data: NukeTelegraphData[]): void {
    this.renderer?.updateNukeTelegraphs(data);
  }

  /** Update spawn phase overlay (tile highlights + breathing rings). */
  updateSpawnOverlay(inSpawnPhase: boolean, centers: SpawnCenter[]): void {
    this.renderer?.updateSpawnOverlay(inSpawnPhase, centers);
  }

  /** Set the small-player glow set (1 byte per owner smallID), or null = off. */
  updateSmallPlayerGlow(set: Uint8Array | null): void {
    this.renderer?.updateSmallPlayerGlow(set);
  }

  // ---- Map layers ----

  /** Set up map-layer passes from the loaded layer data. */
  setMapLayers(layers: MapLayer[], images: Map<string, ImageBitmap>): void {
    this.storedLayers = layers;
    this.storedLayerImages = images;
    this.renderer?.setMapLayers(layers, images);
    // The images can arrive after nukes have hit (a replay seeks ahead
    // while they load), and the new layer passes start undamaged.
    for (const [id, mask] of this.layerDestroyedMasks) {
      this.renderer?.setLayerDestroyedMask(id, mask);
    }
  }

  /** Toggle visibility of a single map layer. */
  setLayerVisible(layerId: string, visible: boolean): void {
    this.layerVisibility.set(layerId, visible);
    this.renderer?.setLayerVisible(layerId, visible);
  }

  /** Set the alpha multiplier for a single map layer (0–1). */
  setLayerAlpha(layerId: string, alpha: number): void {
    this.layerAlpha.set(layerId, alpha);
    this.renderer?.setLayerAlpha(layerId, alpha);
  }

  /** Batch-mark tiles as destroyed for a nukeable layer. */
  markLayerTilesDestroyed(layerId: string, tileIndices: number[]): void {
    // Accumulate into the CPU-side mask for context-restore.
    let mask = this.layerDestroyedMasks.get(layerId);
    if (!mask) {
      mask = new Uint8Array(this.header.mapWidth * this.header.mapHeight);
      this.layerDestroyedMasks.set(layerId, mask);
    }
    for (const t of tileIndices) {
      if (t >= 0 && t < mask.length) mask[t] = 1;
    }
    this.renderer?.markLayerTilesDestroyed(layerId, tileIndices);
  }

  /** Bulk-update the destroyed mask for a nukeable layer. */
  setLayerDestroyedMask(layerId: string, mask: Uint8Array): void {
    // Copied into the mask kept for context restore, which a replay's
    // seeks reuse rather than allocating a map-sized array each time.
    const kept = this.layerDestroyedMasks.get(layerId);
    if (kept?.length === mask.length) kept.set(mask);
    else this.layerDestroyedMasks.set(layerId, new Uint8Array(mask));
    this.renderer?.setLayerDestroyedMask(layerId, mask);
  }

  // ---- Selection box ----

  /** Set multiple selected units (multi-select). Pass [] to clear. */
  setSelectedUnits(unitIds: readonly number[]): void {
    this.renderer?.setSelectedUnits(unitIds);
  }

  /** Flash converging-chevron animation at a warship move target. */
  showMoveIndicator(tileX: number, tileY: number, ownerID: number): void {
    this.renderer?.showMoveIndicator(tileX, tileY, ownerID);
  }

  // ---- SAM radius ----

  setSAMAllianceClusters(clusters: Map<number, number>): void {
    this.renderer?.setSAMAllianceClusters(clusters);
  }

  // ---- Other ----

  setLocalPlayerID(id: number): void {
    this.renderer?.setLocalPlayerID(id);
  }
  /** Rail color for the local player (0–1 RGB). */
  setLocalRailColor(r: number, g: number, b: number): void {
    this.renderer?.setLocalRailColor(r, g, b);
  }
  setAltView(active: boolean): void {
    this.renderer?.setAltView(active);
  }
  setGridView(active: boolean): void {
    this.renderer?.setGridView(active);
  }
  setHighlightOwner(ownerID: number): void {
    this.renderer?.setHighlightOwner(ownerID);
  }
  setMouseWorldPos(x: number, y: number): void {
    this.renderer?.setMouseWorldPos(x, y);
  }
  setHighlightStructureTypes(unitTypes: string[] | null): void {
    this.renderer?.setHighlightStructureTypes(unitTypes);
  }
  getSettings(): RenderSettings {
    return this.renderer?.getSettings() ?? ({} as RenderSettings);
  }

  // ---- Lifecycle ----

  dispose(): void {
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.onContextRestored = null;
    this.onContextEvent = null;
    this.renderer?.dispose();
    this.stopListening();
  }
}
