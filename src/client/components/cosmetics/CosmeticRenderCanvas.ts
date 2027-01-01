import {
  Effect,
  isNukeExplosionEffect,
  NukeExplosionAttributes,
  Pattern,
  Skin,
} from "@openfront/shared/CosmeticSchemas";
import { decodePatternData } from "@openfront/shared/PatternDecoder";
import { base64url } from "jose";
import { html, LitElement, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { PreviewBlasts } from "../../cosmetic-preview/api";
import type { ResolvedCosmetic } from "../../Cosmetics";
import {
  CosmeticPreviewConfig,
  CosmeticPreviewRenderer,
  type PreviewTeams,
  PreviewZoomLevel,
} from "../../render/preview/CosmeticPreviewRenderer";
import { loadPreviewMap } from "../../render/preview/loadPreviewMap";
import {
  UT_ATOM_BOMB,
  UT_CITY,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_TRANSPORT,
  UT_WARSHIP,
} from "../../render/types/UnitType";
import { translateText } from "../../Translate";
import { attributesToExplosionParams } from "../../WebGLFrameBuilder";

/** How much closer than other skins a small pattern is seen. */
const SMALL_SKIN_ZOOM = 2.2;

/**
 * CosmeticRenderCanvas — Lit component hosting the live WebGL2 preview viewport.
 *
 * Capabilities:
 * - Manages WebGL context lifecycle and continuous rendering loop.
 * - Smooth pointer drag panning (with button click filtering) and scroll wheel zoom.
 * - Keyboard WASD/Arrow navigation; zoom is driven by the host modal via zoomIn()/zoomOut().
 * - Interactive single / 5-nuke salvo mode toggle for atom bomb explosions, unless
 *   the host chooses with setBlasts().
 */
@customElement("cosmetic-render-canvas")
export class CosmeticRenderCanvas extends LitElement {
  @property({ attribute: false })
  resolved!: ResolvedCosmetic;

  @property({ attribute: false })
  customColors: string[] | null = null;

  /** Drawn instead of a pattern's catalog data: its team-game form. */
  @property({ attribute: false })
  patternData: string | null = null;

  @property({ attribute: false })
  salvoEnabled = false;

  // Set only by the cosmetic-preview package, which shows one cosmetic after
  // another on the same canvas: a change to the same scene then updates what
  // is playing and keeps the camera. The store opens a fresh canvas per
  // preview and leaves this off.
  @property({ attribute: false })
  reuseScene = false;

  // Also the package's: see CosmeticPreviewRenderer. Read once, when the
  // renderer is made.
  @property({ attribute: false })
  redrawnExplosions = false;
  @property({ attribute: false })
  newBoatWakes = false;

  // Also the package's: called when it can't draw, with the reason. The store has
  // enough with the message shown in the picture's place.
  @property({ attribute: false })
  onError: ((message: string) => void) | null = null;

  // What the playback controls asked for, for a renderer not made yet.
  private speed = 1;
  private zoomLevel: PreviewZoomLevel = "normal";
  /** Whether setZoom has been called: its host lets the person choose. */
  private hasDistances = false;
  /** The shown skin's own distance: small patterns are seen closer. */
  private skinZoom = 1.0;

  /** What setBlasts asked for. Until then, the salvo toggle decides. */
  @state()
  private blasts: PreviewBlasts | null = null;

  /** The teams of a team game, or null for free-for-all. */
  private teams: PreviewTeams | null = null;

  /** The canvas that this one plays in step with, whether or not it draws yet. */
  private partner: CosmeticRenderCanvas | null = null;

  @state()
  private hasError = false;

  private renderer: CosmeticPreviewRenderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private rafId: number | null = null;

  private autoZoomStartTime: number | null = null;
  private isAutoZooming = false;
  private targetZoom = 1.0;

  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;

  createRenderRoot() {
    return this;
  }

  async firstUpdated() {
    this.canvas = this.querySelector<HTMLCanvasElement>("canvas");
    if (!this.canvas) return;

    try {
      const map = await loadPreviewMap();
      if (!this.isConnected) return;
      this.renderer = new CosmeticPreviewRenderer(this.canvas, map, {
        redrawnExplosions: this.redrawnExplosions,
        newBoatWakes: this.newBoatWakes,
      });
      this.renderer.setSpeed(this.speed);
      if (this.hasDistances) this.renderer.fitSubjects();
      this.renderer.setZoomLevel(this.zoomLevel);
      if (this.blasts !== null) this.renderer.setBlasts(this.blasts);
      if (this.teams !== null) this.renderer.setTeams(this.teams);
      this.applyCosmetic();
      this.linkRenderers();
      this.startLoop();
    } catch (e) {
      console.warn("Failed to init cosmetic preview renderer:", e);
      this.hasError = true;
      this.onError?.(e instanceof Error ? e.message : String(e));
    }
  }

  updated(changedProps: PropertyValues) {
    super.updated(changedProps);
    if (changedProps.has("resolved") && this.renderer) {
      this.applyCosmetic();
    } else if (
      (changedProps.has("customColors") || changedProps.has("patternData")) &&
      this.renderer &&
      this.resolved
    ) {
      // Anything not overridden goes back to the catalog's, without
      // re-framing the camera. Only skins/patterns get custom colors, so
      // this never clears an effect.
      const catalog = this.buildPreviewConfig(this.resolved);
      this.renderer.setPreviewColors(
        this.customColors?.length
          ? this.customColors
          : (catalog.effectColors ?? []),
        this.patternData ?? catalog.patternData,
      );
    }
    if (changedProps.has("salvoEnabled") && this.renderer) {
      this.renderer.setSalvoMode(this.salvoEnabled);
    }
  }

  disconnectedCallback() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.playWith(null);
    this.renderer?.dispose();
    this.renderer = null;
    super.disconnectedCallback();
  }

  private startLoop(): void {
    const loop = (now: number) => {
      if (this.isAutoZooming && this.autoZoomStartTime && this.renderer) {
        const elapsed = (now - this.autoZoomStartTime) / 1000;
        const progress = Math.min(1.0, elapsed / 2.5);
        const ease =
          progress < 0.5
            ? 4 * progress * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 3) / 2;
        this.renderer.zoomTo(1.0 + ease * (this.targetZoom - 1.0));
        if (progress >= 1.0) {
          this.isAutoZooming = false;
        }
      }

      this.renderer?.render(now);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private applyCosmetic(): void {
    if (!this.renderer || !this.resolved) return;
    const config = this.buildPreviewConfig(this.resolved);
    if (this.customColors && this.customColors.length > 0) {
      config.effectColors = this.customColors;
    }
    if (this.patternData !== null) config.patternData = this.patternData;
    config.salvoMode = this.blasts === null && this.salvoEnabled;
    if (this.reuseScene) {
      if (this.renderer.updateCosmetic(config) !== "reframe") return;
    } else {
      this.renderer.setCosmetic(config);
    }

    this.skinZoom =
      config.mode === "SKIN" && this.checkIsSmallSkin(this.resolved)
        ? SMALL_SKIN_ZOOM
        : 1.0;
    this.isAutoZooming = false;
    if (config.mode !== "SKIN") return;
    if (
      this.zoomLevel === "normal" &&
      this.skinZoom !== 1.0 &&
      !this.hasDistances
    ) {
      // Eases in from the plain distance.
      this.renderer.setZoomLevel("normal");
      this.targetZoom = this.skinZoom;
      this.autoZoomStartTime = performance.now();
      this.isAutoZooming = true;
    } else {
      this.renderer.setZoomLevel(this.zoomLevel, this.skinZoom);
    }
  }

  private checkIsSmallSkin(resolved: ResolvedCosmetic): boolean {
    if (resolved.type === "pattern") {
      const pattern = resolved.cosmetic as Pattern;
      if (pattern?.pattern) {
        try {
          const { width, height, scale } = decodePatternData(
            pattern.pattern,
            base64url.decode,
          );
          const scaledW = width << scale;
          const scaledH = height << scale;
          return scaledW <= 64 && scaledH <= 64;
        } catch {
          return true;
        }
      }
      return true;
    }
    // Big PNG skins show full island
    return false;
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if ((event.target as HTMLElement).closest("button, input, label")) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    this.isDragging = true;
    this.dragStartX = event.clientX;
    this.dragStartY = event.clientY;
    this.isAutoZooming = false;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.isDragging || !this.renderer) return;
    const dx = event.clientX - this.dragStartX;
    const dy = event.clientY - this.dragStartY;
    const zoom = this.renderer.zoom;
    this.renderer.pan(-dx / zoom, -dy / zoom);
    this.dragStartX = event.clientX;
    this.dragStartY = event.clientY;
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;
    const target = event.currentTarget as HTMLElement;
    if (target?.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
  };

  private handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.isAutoZooming = false;
    if (!this.renderer || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;
    const factor = event.deltaY < 0 ? 1.15 : 0.87;
    this.renderer.zoomAtScreen(factor, screenX, screenY);
  };

  zoomIn(): void {
    this.isAutoZooming = false;
    this.renderer?.zoomBy(1.25);
  }

  zoomOut(): void {
    this.isAutoZooming = false;
    this.renderer?.zoomBy(0.8);
  }

  replay(): void {
    this.renderer?.replay();
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.renderer?.setSpeed(speed);
  }

  setZoom(level: PreviewZoomLevel): void {
    this.zoomLevel = level;
    this.isAutoZooming = false;
    this.hasDistances = true;
    this.renderer?.fitSubjects();
    this.renderer?.setZoomLevel(level, this.skinZoom);
  }

  setBlasts(blasts: PreviewBlasts): void {
    this.blasts = blasts;
    this.renderer?.setBlasts(blasts);
  }

  setTeams(teams: PreviewTeams | null): void {
    this.teams = teams;
    this.renderer?.setTeams(teams);
  }

  /** Play in step with another canvas, instead of the one before. Null ends it. */
  playWith(other: CosmeticRenderCanvas | null): void {
    for (const canvas of [this, other]) {
      if (!canvas?.partner) continue;
      canvas.renderer?.playWith(null);
      canvas.partner.partner = null;
      canvas.partner = null;
    }
    if (!other) return;
    this.partner = other;
    other.partner = this;
    this.linkRenderers();
  }

  /** Once both can draw: until then, each plays on its own. */
  private linkRenderers(): void {
    const other = this.partner?.renderer;
    if (other) this.renderer?.playWith(other);
  }

  private handleToggleSalvo = (e: MouseEvent): void => {
    e.stopPropagation();
    e.preventDefault();
    this.salvoEnabled = !this.salvoEnabled;
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.renderer) return;
    const zoom = this.renderer.zoom;
    const step = 40 / zoom;
    if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
      this.isAutoZooming = false;
      this.renderer.pan(0, -step);
      e.preventDefault();
    } else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") {
      this.isAutoZooming = false;
      this.renderer.pan(0, step);
      e.preventDefault();
    } else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") {
      this.isAutoZooming = false;
      this.renderer.pan(-step, 0);
      e.preventDefault();
    } else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") {
      this.isAutoZooming = false;
      this.renderer.pan(step, 0);
      e.preventDefault();
    }
  };

  private buildPreviewConfig(
    resolved: ResolvedCosmetic,
  ): CosmeticPreviewConfig {
    if (resolved.type === "skin") {
      const skin = resolved.cosmetic as Skin;
      return { mode: "SKIN", skinUrl: skin?.url };
    }
    if (resolved.type === "pattern") {
      const pattern = resolved.cosmetic as Pattern;
      const colors = resolved.colorPalette
        ? [
            resolved.colorPalette.primaryColor,
            resolved.colorPalette.secondaryColor,
          ]
        : undefined; // the renderer has colours for it, by the mode
      return {
        mode: "SKIN",
        patternData: pattern?.pattern,
        effectColors: colors,
      };
    }
    if (resolved.type === "effect") {
      return this.buildEffectConfig(resolved.cosmetic as Effect, resolved.key);
    }
    return { mode: "NUKE_MISSILE_TRAIL" };
  }

  private buildEffectConfig(
    effect: Effect | null,
    key: string,
  ): CosmeticPreviewConfig {
    if (!effect) return { mode: "NUKE_MISSILE_TRAIL" };

    const isMirv = Boolean(
      key.toLowerCase().includes("mirv") ||
      (effect.name && effect.name.toLowerCase().includes("mirv")),
    );

    // Palette-rendered effects hand their catalog attributes straight to the
    // renderer, which packs them exactly as the game does.
    if (effect.effectType === "nukeTrail") {
      return {
        mode: isMirv ? "MIRV_CLUSTER" : "NUKE_MISSILE_TRAIL",
        effectAttributes: effect.attributes,
      };
    }
    if (effect.effectType === "transportShipTrail") {
      return {
        mode: "WARSHIP_BOAT_TRAIL",
        cosmeticUnitType: UT_TRANSPORT,
        effectAttributes: effect.attributes,
      };
    }
    if (effect.effectType === "warship") {
      return {
        mode: "WARSHIP_BOAT_TRAIL",
        cosmeticUnitType: UT_WARSHIP,
        effectAttributes: effect.attributes,
      };
    }
    if (effect.effectType === "train" || effect.effectType === "railroad") {
      // Same rail scene; the mode picks which effect-palette block lights up.
      return {
        mode: effect.effectType === "train" ? "TRAIN" : "RAILROAD",
        effectAttributes: effect.attributes,
      };
    }
    if (effect.effectType === "structures") {
      return {
        mode: "BUILDING",
        cosmeticUnitType: UT_CITY,
        structureLevel: 2,
        effectAttributes: effect.attributes,
      };
    }
    if (isNukeExplosionEffect(effect)) {
      const attrs = effect.attributes as NukeExplosionAttributes;
      const nukeType = attrs.nukeType;
      const explosionParams = attributesToExplosionParams(attrs);

      return {
        mode:
          nukeType === "mirvWarhead" || isMirv
            ? "MIRV_CLUSTER"
            : "NUKE_EXPLOSION",
        cosmeticUnitType:
          nukeType === "hydro"
            ? UT_HYDROGEN_BOMB
            : nukeType === "mirvWarhead"
              ? UT_MIRV
              : UT_ATOM_BOMB,
        explosionParams,
      };
    }
    return { mode: "NUKE_MISSILE_TRAIL" };
  }

  private isAtomBombExplosion(): boolean {
    if (!this.resolved || this.resolved.type !== "effect") return false;
    const effect = this.resolved.cosmetic as Effect;
    if (!effect || !isNukeExplosionEffect(effect)) return false;
    const attrs = effect.attributes as NukeExplosionAttributes;
    return attrs.nukeType === "atom";
  }

  render() {
    if (this.hasError) {
      return html`<div
        class="relative flex h-full min-h-[340px] w-full items-center justify-center rounded-xl bg-zinc-950 p-6 text-center text-sm font-semibold text-white/70 border border-white/10"
      >
        ${translateText("store.preview_error")}
      </div>`;
    }

    return html`<div
      data-cosmetic-render-host
      class="relative flex h-full w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-950 border border-white/10 select-none cursor-grab active:cursor-grabbing focus:outline-hidden"
      tabindex="0"
      @pointerdown=${this.handlePointerDown}
      @pointermove=${this.handlePointerMove}
      @pointerup=${this.handlePointerUp}
      @pointercancel=${this.handlePointerUp}
      @wheel=${this.handleWheel}
      @keydown=${this.handleKeyDown}
    >
      <canvas class="block h-full w-full pointer-events-none"></canvas>

      <!-- Salvo Mode Toggle for Atom Bomb -->
      ${
        this.blasts === null && this.isAtomBombExplosion()
          ? html`
              <div
                class="absolute top-3 left-3 z-20 select-none pointer-events-auto"
              >
                <button
                  type="button"
                  aria-label=${translateText("store.preview_salvo_toggle")}
                  title=${translateText("store.preview_salvo_toggle")}
                  @click=${this.handleToggleSalvo}
                  class="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-900/90 backdrop-blur-md border border-white/20 text-xs font-bold text-white hover:bg-zinc-800 transition active:scale-95 shadow-lg cursor-pointer"
                >
                  <span
                    class="inline-block w-2 h-2 rounded-full ${
                      this.salvoEnabled
                        ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.8)] animate-pulse"
                        : "bg-zinc-500"
                    }"
                  ></span>
                  <span
                    >${translateText("store.preview_salvo_count", {
                      count: this.salvoEnabled ? 5 : 1,
                    })}</span
                  >
                </button>
              </div>
            `
          : nothing
      }
    </div>`;
  }
}
