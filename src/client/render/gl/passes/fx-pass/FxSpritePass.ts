/**
 * FxSpritePass — instanced textured quads sampling an animated sprite atlas.
 *
 * Manages: sprite FX state (explosions, dust, conquest, debris).
 * Atlas layout: 12 horizontal sprite strips stacked vertically.
 * Pre-built by generate-sprite-atlases.mjs. The atlas and its frame tables
 * come from an FxTheme (FxThemes.ts), which seasonal art can replace.
 */

import type { Config } from "@openfront/engine-lib/configuration/Config";
import type { ConquestFx, DeadUnitFx, RendererConfig } from "../../../types";
import {
  STRUCTURE_TYPES,
  UT_SHELL,
  UT_TRAIN,
  UT_WARSHIP,
} from "../../../types";
import { DynamicInstanceBuffer } from "../../DynamicBuffer";
import type { RenderSettings } from "../../RenderSettings";
import type { SeasonalArt } from "../../SeasonalArt";
import { createProgram, shaderSrc } from "../../utils/GlUtils";
import { nukeExplosionRadius } from "./FxSettings";
import {
  FX_BUILDING_EXPLOSION,
  FX_CONQUEST,
  FX_DUST,
  FX_MINI_EXPLOSION,
  FX_NUKE,
  FX_SAM_EXPLOSION,
  FX_SINKING_SHIP,
  FX_TYPE_COUNT,
  FX_UNIT_EXPLOSION,
  type FxTheme,
  NORMAL_FX,
} from "./FxThemes";

import { assetUrl } from "@openfront/shared/AssetUrls";

import spriteFragSrc from "../../shaders/fx/sprite.frag.glsl?raw";
import spriteVertSrc from "../../shaders/fx/sprite.vert.glsl?raw";

/** Deterministic float in [0,1) from an integer seed (mulberry32). */
function seededRandom(seed: number): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Active FX state
// ---------------------------------------------------------------------------

interface ActiveFx {
  x: number;
  y: number;
  fxType: number;
  startMs: number;
  lifetimeMs: number;
  fadeIn: number; // fraction 0–1 (start of full alpha)
  fadeOut: number; // fraction 0–1 (start of fade out)
}

// ---------------------------------------------------------------------------
// Instance data layout
// ---------------------------------------------------------------------------

const SPRITE_FLOATS = 4; // x, y, fxType, [frameIdx u8, alpha u8, pad, pad]
const SPRITE_BYTES = 16;

// ---------------------------------------------------------------------------
// FxSpritePass
// ---------------------------------------------------------------------------

export class FxSpritePass {
  private gl: WebGL2RenderingContext;
  private mapW: number;
  private mapH: number;
  private settings: RenderSettings;

  private program: WebGLProgram;
  private uCamera: WebGLUniformLocation;
  private uFxUV: WebGLUniformLocation;
  private uFxWorld: WebGLUniformLocation;
  private vao: WebGLVertexArrayObject;
  private instanceBuf: DynamicInstanceBuffer;
  private spriteCount = 0;
  private atlasTex: WebGLTexture;
  private atlasReady = false;

  private theme: FxTheme;
  /** When the theme's next random map effect is due. */
  private nextAmbientMs: number | null = null;

  private activeFx: ActiveFx[] = [];
  private timeFn: () => number = () => performance.now();

  constructor(
    gl: WebGL2RenderingContext,
    header: RendererConfig,
    settings: RenderSettings,
    private config: Config,
    private seasonal?: SeasonalArt,
  ) {
    this.gl = gl;
    this.mapW = header.mapWidth;
    this.mapH = header.mapHeight;
    this.theme = seasonal?.fx ?? NORMAL_FX;
    this.settings = settings;

    this.program = createProgram(
      gl,
      shaderSrc(spriteVertSrc, { FX_TYPE_COUNT }),
      spriteFragSrc,
      "FxSpritePass",
    );
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uFxUV = gl.getUniformLocation(this.program, "uFxUV")!;
    this.uFxWorld = gl.getUniformLocation(this.program, "uFxWorld")!;
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uAtlas"), 0);

    // Placeholder atlas (1x1 transparent)
    this.atlasTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Instance buffer
    const glBuf = gl.createBuffer()!;
    this.instanceBuf = new DynamicInstanceBuffer(gl, glBuf, 256, SPRITE_FLOATS);

    // VAO
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    const quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, glBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, SPRITE_BYTES, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.UNSIGNED_BYTE, false, SPRITE_BYTES, 12);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);

    void this.loadAtlas();
  }

  // -------------------------------------------------------------------------
  // Atlas loading
  // -------------------------------------------------------------------------

  private isDisposed = false;

  private async loadAtlas(): Promise<void> {
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = assetUrl(this.theme.atlasPath);
      await img.decode();
      if (this.isDisposed) return;
      const gl = this.gl;

      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      const meta = this.theme.meta;
      const uvData = new Float32Array(FX_TYPE_COUNT * 4);
      const worldData = new Float32Array(FX_TYPE_COUNT * 4);

      for (let i = 0; i < FX_TYPE_COUNT; i++) {
        const row = meta.rows[i];
        uvData[i * 4 + 0] = row.yOffset / meta.height;
        uvData[i * 4 + 1] = row.height / meta.height;
        uvData[i * 4 + 2] = row.worldWidth / meta.width;
        uvData[i * 4 + 3] = 0;
        worldData[i * 4 + 0] = row.worldWidth;
        worldData[i * 4 + 1] = row.worldHeight;
        worldData[i * 4 + 2] = 0;
        worldData[i * 4 + 3] = 0;
      }

      gl.useProgram(this.program);
      gl.uniform4fv(this.uFxUV, uvData);
      gl.uniform4fv(this.uFxWorld, worldData);

      this.atlasReady = true;
    } catch (e) {
      console.warn("Failed to load fx atlas:", e);
      if (this.isDisposed || this.theme === NORMAL_FX) return;
      // The frame tables only fit their own atlas, so swap both, and drop
      // effects timed for the seasonal one (none has been drawn yet).
      this.theme = NORMAL_FX;
      this.clear();
      await this.loadAtlas();
    }
  }

  // -------------------------------------------------------------------------
  // Spawning
  // -------------------------------------------------------------------------

  applyRailroadDust(tileRefs: number[]): void {
    const now = this.timeFn();
    for (const ref of tileRefs) {
      if (Math.random() > 0.33) continue;
      const x = ref % this.mapW;
      const y = (ref - x) / this.mapW;
      this.pushFx(x, y, FX_DUST, now);
    }
  }

  applyConquestEvents(events: ConquestFx[]): void {
    const now = this.timeFn();
    const fx = this.settings.fx;
    for (const evt of events) {
      const startMs = now - (evt.tickAge ?? 0) * this.config.msPerTick();
      if (now - startMs >= fx.conquestLifetimeMs) continue;
      this.activeFx.push({
        x: evt.x,
        y: evt.y - this.theme.conquestRaise,
        fxType: FX_CONQUEST,
        startMs,
        lifetimeMs: fx.conquestLifetimeMs,
        fadeIn: fx.conquestFadeIn,
        fadeOut: fx.conquestFadeOut,
      });
    }
  }

  /**
   * Spawn sprite FX for a dead unit. Returns the nuke radius if a nuke
   * exploded (so the orchestrator can also spawn a shockwave), or null.
   */
  spawnFxForUnit(unit: DeadUnitFx, now: number): void {
    const typeName = unit.unitType;
    const x = unit.pos % this.mapW;
    const y = (unit.pos - x) / this.mapW;

    const nukeRadius = nukeExplosionRadius(this.settings.fx, typeName);
    if (nukeRadius !== undefined) {
      if (unit.reachedTarget) {
        this.spawnNukeSprites(x, y, nukeRadius, now, unit.pos);
      } else {
        this.pushFx(x, y, FX_SAM_EXPLOSION, now);
      }
      return;
    }

    if (typeName === UT_WARSHIP) {
      this.pushFx(x, y, FX_UNIT_EXPLOSION, now);
      this.pushFx(x, y, FX_SINKING_SHIP, now);
      return;
    }

    if (typeName === UT_SHELL && unit.reachedTarget) {
      this.pushFx(x, y, FX_MINI_EXPLOSION, now);
      return;
    }

    if (typeName === UT_TRAIN && !unit.reachedTarget) {
      this.pushFx(x, y, FX_MINI_EXPLOSION, now);
      return;
    }

    if (STRUCTURE_TYPES.has(typeName)) {
      this.pushFx(x, y, FX_BUILDING_EXPLOSION, now);
    }
  }

  private spawnNukeSprites(
    x: number,
    y: number,
    radius: number,
    now: number,
    pos: number,
  ): void {
    this.pushFx(x, y, FX_NUKE, now);

    let debrisIdx = 0;
    const densityScale = this.settings.fx.debrisDensity;
    for (const { type, radiusFactor, density } of this.theme.debris) {
      const count = Math.max(0, Math.floor(radius * density * densityScale));
      const r = radius * radiusFactor;
      for (let i = 0; i < count; i++) {
        const seed = pos * 997 + debrisIdx++;
        const angle = seededRandom(seed) * Math.PI * 2;
        const dist = seededRandom(seed + 0x10000) * (r / 2);
        const dx = Math.floor(Math.cos(angle) * dist);
        const dy = Math.floor(Math.sin(angle) * dist);
        this.pushDebris(x + dx, y + dy, type, now);
      }
    }
  }

  pushFx(x: number, y: number, fxType: number, now: number): void {
    const cfg = this.theme.sprites[fxType];
    this.activeFx.push({
      x,
      y,
      fxType,
      startMs: now,
      lifetimeMs: cfg.frameDurationMs * cfg.frameCount,
      fadeIn: 0,
      fadeOut: 1,
    });
  }

  private pushDebris(x: number, y: number, fxType: number, now: number): void {
    const fx = this.settings.fx;
    const cfg = this.theme.sprites[fxType];
    this.activeFx.push({
      x,
      y,
      fxType,
      startMs: now,
      lifetimeMs: this.theme.debrisPlaysOnce
        ? cfg.frameDurationMs * cfg.frameCount
        : fx.debrisLifetimeMs,
      fadeIn: fx.debrisFadeIn,
      fadeOut: fx.debrisFadeOut,
    });
  }

  /** Spawn the theme's random map effect when one is due. */
  private spawnAmbient(now: number): void {
    const ambient = this.theme.ambient;
    if (!ambient || !this.seasonal) return;
    const due = this.nextAmbientMs !== null && now >= this.nextAmbientMs;
    if (this.nextAmbientMs !== null && !due) return;
    // Counted from now, so time spent in a hidden tab isn't made up for.
    this.nextAmbientMs = now + ambient.intervalMs;
    if (!due) return;
    // A few tries, so a map that is mostly water just gets fewer of them.
    for (let i = 0; i < 10; i++) {
      const x = Math.floor(Math.random() * this.mapW);
      const y = Math.floor(Math.random() * this.mapH);
      if (!this.seasonal.isLand(y * this.mapW + x)) continue;
      const pick = Math.floor(Math.random() * ambient.types.length);
      this.pushDebris(x, y, ambient.types[pick], now);
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Tick
  // -------------------------------------------------------------------------

  tick(): void {
    const now = this.timeFn();
    this.spawnAmbient(now);
    if (this.activeFx.length === 0) return;

    for (let i = this.activeFx.length - 1; i >= 0; i--) {
      if (now - this.activeFx[i].startMs >= this.activeFx[i].lifetimeMs) {
        this.activeFx[i] = this.activeFx[this.activeFx.length - 1];
        this.activeFx.pop();
      }
    }

    this.rebuildInstances(now);
  }

  private rebuildInstances(now: number): void {
    const count = this.activeFx.length;
    this.instanceBuf.ensureCapacity(count);

    for (let i = 0; i < count; i++) {
      const fx = this.activeFx[i];
      const cfg = this.theme.sprites[fx.fxType];
      const elapsed = now - fx.startMs;

      let frameIdx: number;
      if (cfg.looping) {
        const cycle = cfg.frameDurationMs * cfg.frameCount;
        frameIdx = Math.floor((elapsed % cycle) / cfg.frameDurationMs);
      } else {
        frameIdx = Math.min(
          Math.floor(elapsed / cfg.frameDurationMs),
          cfg.frameCount - 1,
        );
      }

      let alpha = 255;
      if (fx.fadeIn > 0 || fx.fadeOut < 1) {
        const t = elapsed / fx.lifetimeMs;
        if (t < fx.fadeIn) {
          alpha = Math.floor((t / fx.fadeIn) * 255);
        } else if (t > fx.fadeOut) {
          alpha = Math.floor(((1 - t) / (1 - fx.fadeOut)) * 255);
        }
      }

      const off = i * SPRITE_FLOATS;
      this.instanceBuf.float32[off + 0] = fx.x;
      this.instanceBuf.float32[off + 1] = fx.y;
      this.instanceBuf.float32[off + 2] = fx.fxType;
      const byteOff = i * SPRITE_BYTES;
      this.instanceBuf.uint8[byteOff + 12] = frameIdx;
      this.instanceBuf.uint8[byteOff + 13] = alpha;
    }

    this.spriteCount = count;
  }

  // -------------------------------------------------------------------------
  // Draw
  // -------------------------------------------------------------------------

  draw(cameraMatrix: Float32Array): void {
    if (this.spriteCount === 0 || !this.atlasReady) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf.buffer);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      this.instanceBuf.float32,
      0,
      this.spriteCount * SPRITE_FLOATS,
    );
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.spriteCount);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  setTimeFn(fn: () => number): void {
    this.timeFn = fn;
  }

  clear(): void {
    this.activeFx.length = 0;
    this.spriteCount = 0;
  }

  dispose(): void {
    this.isDisposed = true;
    const gl = this.gl;
    gl.deleteProgram(this.program);
    this.instanceBuf.dispose();
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.atlasTex);
  }
}
