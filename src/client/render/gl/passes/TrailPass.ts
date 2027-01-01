/**
 * TrailPass — boat + nuke trail lines.
 *
 * Uploads the tiles that changed and owns the trail fragment shader that draws
 * the colored breadcrumb behind moving units.
 * Trail state itself (R16UI: 0=none, bits 0-11=ownerID, bit 12=nuke trail,
 * bit 13=in TrailSteps) is referenced from the caller's array, not copied.
 *
 * The lines of the boat wakes need more: how far along its path each tile is
 * (TrailStepPages), and how far each boat is, which is kept here. Without a player
 * who has such a wake there is none of it, and the shader has nothing of this. Lines
 * and distances are both sent tile by tile, also those of a MIRV or of boats at both
 * ends of the map: the rows between them are the whole map.
 */

import { WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { FIRST_BOAT_SLOT, type TrailPath } from "../../frame/TrailPaths";
import type { TrailSteps } from "../../frame/TrailSteps";
import type { RenderSettings } from "../RenderSettings";
import { getPaletteSize, MAX_TRAIL_COLORS } from "../utils/ColorUtils";
import { FIRST_WAKE_STYLE_ID, WAKE_LINE_ROW } from "../utils/EffectPalette";
import {
  createMapQuad,
  createTexture2D,
  GLContextLostError,
  ProgramBuild,
  shaderSrc,
} from "../utils/GlUtils";
import { TILE_DEFINES } from "../utils/TileCodec";
import { TileScatterPass } from "./TileScatterPass";
import {
  MOST_WAITING,
  PAGE_TILES,
  PAGES_ACROSS,
  TrailStepPages,
} from "./TrailStepPages";

import overlayVertSrc from "../shaders/map-overlay/overlay.vert.glsl?raw";
import trailFragSrc from "../shaders/map-overlay/trail.frag.glsl?raw";

/** How long to leave the driver to it in a browser that can't say if it is done. */
const BLIND_WAIT_MS = 500;

/** One tile in the queue is as many bytes as this many in a picture of the whole map. */
const TILES_A_PATCH = 6;

/** The most boats at a time whose line has the colours of their wake. Others are flat. */
const MAX_BOAT_PATHS = 1024;

/** The shader, with or without the lines of the boat wakes. */
interface TrailProgram {
  program: WebGLProgram;
  uCamera: WebGLUniformLocation;
  uMapSize: WebGLUniformLocation;
  uTrailAlpha: WebGLUniformLocation;
  uTime: WebGLUniformLocation;
  uAltView: WebGLUniformLocation;
  uHasBoatHeads: WebGLUniformLocation;
  uHasWakes: WebGLUniformLocation;
  uLineTime: WebGLUniformLocation;
}

/** Of each boat with a wake: how far along its path it is, and the x and y of its tile. */
const BOAT_HEAD_FLOATS = 4;

/** Where the boats with a wake are, by their slot. */
interface BoatHeads {
  tex: WebGLTexture;
  data: Float32Array;
  /** How many from the first one have to be uploaded. */
  changed: number;
}

export class TrailPass {
  private gl: WebGL2RenderingContext;
  private settings: RenderSettings;
  private mapW: number;
  private mapH: number;

  private plain: TrailProgram;
  /** Undefined until it is needed, or null if it couldn't be built. */
  private withPaths: TrailProgram | null | undefined;
  private build: { program: ProgramBuild; sinceMs: number } | null = null;
  /** How far along its path each tile is. */
  private steps: TrailStepPages | null = null;
  private boatHeads: BoatHeads | null = null;
  private hasWakes = false;

  private vao: WebGLVertexArrayObject;
  private trailTex: WebGLTexture;
  private paletteTex: WebGLTexture;
  private effectTex: WebGLTexture;
  private affiliationTex: WebGLTexture | null = null;
  private altView = false;
  private scatter: TileScatterPass;
  // Anchor animation time at construction (like NukeTelegraphPass/SamRadiusPass)
  // so the value stays small and sin()/fract() don't quantize over long sessions.
  private startTime = performance.now();
  /** What it animates by: a preview passes its scene's own clock. */
  private timeFn: () => number = () => performance.now();

  private fullUploadPending = false;

  /**
   * Reference to the caller-owned trail state (R16UI: 0=none, owner in bits
   * 0-11, nuke bit 12). Every upload entry point provides it, so the pass
   * keeps no copy of its own; the caller's array must stay current until the
   * flush. Null until the first upload.
   */
  private liveTrailRef: Uint16Array | null = null;

  /** The rows that changed, for a caller that can't say which tiles did. */
  private dirtyRowMin = Infinity;
  private dirtyRowMax = -1;

  constructor(
    gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    trailTex: WebGLTexture,
    paletteTex: WebGLTexture,
    effectTex: WebGLTexture,
    settings: RenderSettings,
    private readonly reducedMotion: () => boolean = () => false,
  ) {
    this.gl = gl;
    this.settings = settings;
    this.mapW = mapW;
    this.mapH = mapH;
    this.trailTex = trailTex;
    this.paletteTex = paletteTex;
    this.effectTex = effectTex;
    this.scatter = new TileScatterPass(gl, mapW, mapH, trailTex);

    this.plain = this.finish(this.startBuild({}));
    this.vao = createMapQuad(gl, mapW, mapH);
  }

  private startBuild(defines: Record<string, number>): ProgramBuild {
    return ProgramBuild.start(
      this.gl,
      overlayVertSrc,
      shaderSrc(trailFragSrc, {
        PALETTE_SIZE: getPaletteSize(),
        MAX_TRAIL_COLORS,
        FIRST_WAKE_STYLE_ID,
        WAKE_LINE_ROW,
        WAKE_LINE_ID: wakeStyleId("wakeLine"),
        WAKE_FADE_ID: wakeStyleId("wakeFade"),
        ...TILE_DEFINES,
        ...defines,
      }),
      "TrailPass",
    );
  }

  private finish(build: ProgramBuild): TrailProgram {
    const gl = this.gl;
    const program = build.finish();
    gl.useProgram(program);
    const samplers = [
      "uTrailTex",
      "uPalette",
      "uAffiliation",
      "uEffect",
      "uTrailSteps",
      "uTrailPages",
      "uBoatHeads",
    ];
    samplers.forEach((name, unit) => {
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    });
    const u = (name: string) => gl.getUniformLocation(program, name)!;
    return {
      program,
      uCamera: u("uCamera"),
      uMapSize: u("uMapSize"),
      uTrailAlpha: u("uTrailAlpha"),
      uTime: u("uTime"),
      uAltView: u("uAltView"),
      uHasBoatHeads: u("uHasBoatHeads"),
      uHasWakes: u("uHasWakes"),
      uLineTime: u("uLineTime"),
    };
  }

  /** The paths of the boats with a wake, each tick. */
  setBoatPaths(
    paths: readonly Pick<TrailPath<unknown>, "slot" | "headDist" | "end">[],
  ): void {
    if (paths.length === 0) return;
    const heads = (this.boatHeads ??= this.makeBoatHeads());
    const { data } = heads;
    for (const { slot, headDist, end } of paths) {
      const boat = slot - FIRST_BOAT_SLOT;
      if (boat >= MAX_BOAT_PATHS) continue;
      const at = boat * BOAT_HEAD_FLOATS;
      const x = end % this.mapW;
      const y = (end - x) / this.mapW;
      if (data[at] === headDist && data[at + 1] === x && data[at + 2] === y)
        continue;
      data[at] = headDist;
      data[at + 1] = x;
      data[at + 2] = y;
      heads.changed = Math.max(heads.changed, boat + 1);
    }
  }

  private makeBoatHeads(): BoatHeads {
    const { gl } = this;
    const data = new Float32Array(MAX_BOAT_PATHS * BOAT_HEAD_FLOATS);
    gl.activeTexture(gl.TEXTURE0);
    const tex = createTexture2D(gl, {
      width: MAX_BOAT_PATHS,
      height: 1,
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      data,
    });
    return { tex, data, changed: 0 };
  }

  private flushBoatHeads(): void {
    const { gl, boatHeads } = this;
    if (boatHeads === null || boatHeads.changed === 0) return;
    const { tex, data, changed } = boatHeads;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      changed,
      1,
      gl.RGBA,
      gl.FLOAT,
      data.subarray(0, changed * BOAT_HEAD_FLOATS),
    );
    boatHeads.changed = 0;
  }

  /**
   * Whether WakePass draws the wakes that move now. Without them, the line behind them
   * goes on to the boat.
   */
  setHasWakes(hasWakes: boolean): void {
    this.hasWakes = hasWakes;
  }

  /**
   * Whether the lines of the new trails and wakes are plain ones for now, as the shader
   * that knows how far along its path a tile is isn't there yet.
   */
  get isGettingReady(): boolean {
    return this.build !== null;
  }

  /** The program to draw with now. Takes the building of one a step further. */
  private currentProgram(): TrailProgram {
    if (!this.steps) return this.plain;
    if (this.withPaths === undefined) {
      try {
        this.build ??= {
          program: this.startBuild({
            TRAIL_PATHS: 1,
            PAGE_TILES,
            PAGES_ACROSS,
            FIRST_BOAT_SLOT,
            MAX_BOAT_PATHS,
          }),
          sinceMs: performance.now(),
        };
        const { program, sinceMs } = this.build;
        const waited = performance.now() - sinceMs >= BLIND_WAIT_MS;
        if (!(program.isDone() ?? waited)) return this.plain;
        this.withPaths = this.finish(program);
      } catch (e) {
        // A lost context says nothing about the shader: the renderer is made again.
        if (!(e instanceof GLContextLostError)) {
          console.error(e);
          this.withPaths = null;
        }
      }
      this.build = null;
    }
    return this.withPaths ?? this.plain;
  }

  /** Toggle alternate view mode (hides boat trails). */
  setAltView(active: boolean): void {
    this.altView = active;
  }

  /** Set the dynamic affiliation texture (friendly/embargo status). */
  setAffiliationTex(tex: WebGLTexture): void {
    this.affiliationTex = tex;
  }

  // ---------------------------------------------------------------------------
  // Trail data upload
  // ---------------------------------------------------------------------------

  /**
   * Live-game path: reference the game's own trail array directly, and how far along
   * their paths its tiles are, if that is there.
   */
  setLiveRef(
    trailState: Uint16Array,
    trailSteps: TrailSteps | null = null,
  ): void {
    this.liveTrailRef = trailState;
    this.setSteps(trailSteps);
    this.steps?.refresh();
    this.uploadAll();
  }

  /**
   * Get ready for the lines of the boat wakes, or take another
   * match's distances. The renderer calls it as soon as a player has one of them, and
   * not in the frame in which a nuke starts.
   */
  setSteps(ref: TrailSteps | null): void {
    if (ref === null) return;
    if (this.steps) {
      this.steps.use(ref);
      return;
    }
    const { gl, mapW, mapH, scatter } = this;
    this.steps = new TrailStepPages(gl, mapW, mapH, ref, scatter);
  }

  /**
   * What changed in this tick: the tiles, wherever they are and however many, or for a
   * caller that can't say which, the rows that they are in.
   */
  applyLiveDelta(
    trailState: Uint16Array,
    dirtyRowMin: number,
    dirtyRowMax: number,
    changedTiles?: readonly number[],
    trailSteps: TrailSteps | null = null,
  ): void {
    this.liveTrailRef = trailState;
    this.setSteps(trailSteps);
    if (trailSteps) this.steps?.update();
    // That one takes the tiles as they are by then.
    if (this.fullUploadPending) return;

    if (changedTiles === undefined) {
      this.dirtyRowMin = Math.min(this.dirtyRowMin, dirtyRowMin);
      this.dirtyRowMax = Math.max(this.dirtyRowMax, dirtyRowMax);
      return;
    }
    const { mapW, mapH, scatter } = this;
    // While the page is hidden there are ticks, but no frames to send them in. On a small
    // map the whole of it is less to send, and on a large one the queue, which keeps its
    // size, would grow for the whole match.
    const most = Math.min(MOST_WAITING, (mapW * mapH) / TILES_A_PATCH);
    if (scatter.count + changedTiles.length > most) {
      this.uploadAll();
      return;
    }
    for (const ref of changedTiles) {
      const x = ref % mapW;
      scatter.push(x, (ref - x) / mapW, trailState[ref]);
    }
  }

  private uploadAll(): void {
    this.fullUploadPending = true;
    this.scatter.clear();
    this.dirtyRowMin = Infinity;
    this.dirtyRowMax = -1;
  }

  /**
   * Flush trail texture to GPU. Called once per render frame in uploadTextures. Leaves the
   * screen as the target, but with another viewport and without blending.
   */
  flushTexture(): void {
    this.steps?.flush();
    this.scatter.flush();
    const src = this.liveTrailRef;
    if (src === null) return;
    // The rows as they are now, so after tiles that had to wait.
    if (this.fullUploadPending) this.uploadRows(src, 0, this.mapH - 1);
    else if (this.dirtyRowMax >= 0)
      this.uploadRows(src, this.dirtyRowMin, this.dirtyRowMax);
    this.fullUploadPending = false;
    this.dirtyRowMin = Infinity;
    this.dirtyRowMax = -1;
  }

  private uploadRows(trails: Uint16Array, first: number, last: number): void {
    const { gl, mapW } = this;
    // The whole array as it is, or the rows' part of it.
    const isAll = first === 0 && last === this.mapH - 1;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.trailTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      first,
      mapW,
      last - first + 1,
      gl.RED_INTEGER,
      gl.UNSIGNED_SHORT,
      isAll ? trails : trails.subarray(first * mapW, (last + 1) * mapW),
    );
  }

  /**
   * Draw trail overlay. Blending must be enabled by caller, and what changed must have
   * been sent with flushTexture() before the screen was set up: that draws in pictures of
   * another size and turns blending off.
   */
  draw(cameraMatrix: Float32Array): void {
    this.flushTexture();
    this.flushBoatHeads();
    const gl = this.gl;
    const p = this.currentProgram();

    gl.useProgram(p.program);
    gl.uniformMatrix3fv(p.uCamera, false, cameraMatrix);
    gl.uniform2f(p.uMapSize, this.mapW, this.mapH);
    gl.uniform1f(p.uTrailAlpha, this.settings.mapOverlay.trailAlpha);
    gl.uniform1f(p.uTime, (this.timeFn() - this.startTime) / 1000);
    gl.uniform1i(p.uAltView, this.altView ? 1 : 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.trailTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    if (this.affiliationTex) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.affiliationTex);
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.effectTex);
    if (this.steps && p === this.withPaths) {
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.steps.texture);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.steps.tableTex);
      gl.activeTexture(gl.TEXTURE6);
      // One that isn't there has another in its place, which the shader doesn't read.
      gl.bindTexture(gl.TEXTURE_2D, this.boatHeads?.tex ?? this.effectTex);
      gl.uniform1i(p.uHasBoatHeads, this.boatHeads ? 1 : 0);
      gl.uniform1i(p.uHasWakes, this.hasWakes ? 1 : 0);
      const seconds = (this.timeFn() - this.startTime) / 1000;
      gl.uniform1f(p.uLineTime, this.reducedMotion() ? 0 : seconds);
    }

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** `startTime` is what moving colours count from: two passes with the same match. */
  setTimeFn(fn: () => number, startTime = this.startTime): void {
    this.startTime = startTime;
    this.timeFn = fn;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.plain.program);
    if (this.withPaths) gl.deleteProgram(this.withPaths.program);
    this.build?.program.dispose();
    gl.deleteVertexArray(this.vao);
    this.scatter.dispose();
    this.steps?.dispose();
    if (this.boatHeads) gl.deleteTexture(this.boatHeads.tex);
  }
}

const wakeStyleId = (style: (typeof WAKE_STYLES)[number]) =>
  FIRST_WAKE_STYLE_ID + WAKE_STYLES.indexOf(style);
