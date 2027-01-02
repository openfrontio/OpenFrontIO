/**
 * WakePass: the moving wakes behind transport boats, below the ships.
 *
 * Each boat with one gives the half-tile cells round the last 21 tiles of its route
 * (TrailPaths, WakeCells.ts). What is in them comes from a small picture, one for all
 * players whose wakes look the same, which WakePatterns.ts draws 12 times a second at
 * most. The cells of all boats are in one buffer and are drawn with one call.
 *
 * With many wakes in view, or far out, each is only a line that fades.
 *
 * Nothing is built until a player in the match has such a wake. If the graphics card
 * refuses the shader, they get a flat line instead, as while the wakes are off.
 *
 * The two wakes that are a line, wakeLine and wakeFade, are never drawn here.
 */

import { WAKE_STYLES } from "@openfront/shared/EffectSettings";
import { SAMPLE_FLOATS } from "../../frame/SpiralTrails";
import type { TrailPath } from "../../frame/TrailPaths";
import type { RenderSettings } from "../RenderSettings";
import { getPaletteSize } from "../utils/ColorUtils";
import { FIRST_WAKE_STYLE_ID } from "../utils/EffectPalette";
import { GLContextLostError, ProgramBuild, shaderSrc } from "../utils/GlUtils";
import { WakeCells } from "./wake/WakeCells";
import {
  COLOR_BITS,
  drawWake,
  framesOfPicture,
  isMovingWake,
  NEAR_ZOOM,
  SOFT_BIT,
  WAKE_COLUMNS,
  WAKE_FRAMES_PER_SECOND,
  WAKE_ROWS,
  type WakeLook,
  wakeDrift,
  wakeReach,
  hasWave,
  wakeWave,
  type WakeWave,
} from "./wake/WakePatterns";

import wakeFragSrc from "../shaders/map-overlay/wake.frag.glsl?raw";
import wakeVertSrc from "../shaders/map-overlay/wake.vert.glsl?raw";

/** More wakes in view than this are lines, until there are fewer than CALM. */
const CROWD = 24;
const CALM = 18;
/** With fewer screen pixels in a tile, they are lines as well. */
const LINE_ZOOM = 1.5;

/** aPlace and aOwner in wake.vert.glsl. */
const PLACE_FLOATS = 5;
/** Between two ticks, the wakes go on in this many steps, whatever the screen's rate. */
const STEPS_PER_TICK = 4;
/** How many ticks one can take to come. After that the boats stand still, as in a pause. */
const MOST_LATE = 5;

/** The styleId of a flat line in the first colour. packEffectEntry() has the others. */
const FLAT_STYLE_ID = 2;

/** The cells of the pictures, in tiles. */
const CELL_SIZE = 0.5;
/** Half the width of a line, in tiles. */
const LINE_REACH = 0.5;
/** A cell in a slanting wake can be this far from the middle of the picture's. */
const CELL_ROOM = 0.36;

interface Route {
  path: TrailPath<unknown>;
  look: WakeLook;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  readonly cells: WakeCells;
  /** The size of the cells that it has for this tick, or 0 for none. */
  cellSize: number;
  /** Whether those are for a line. */
  hasLine: boolean;
}

interface Picture {
  /** The frame it shows, or -1 for none yet. */
  frame: number;
  /** How many frames it is for. */
  readonly frames: number;
  /** How fast it goes back from the boat in that time, in tiles a second. */
  readonly drift: number;
  cells: Uint8Array;
  /** The picture after it, for what comes out from under the boat. Null if it stays put. */
  next: Uint8Array | null;
  /** The colours that don't go by the picture, if it has those. */
  readonly wave: WakeWave | null;
}

/** What it draws with. */
interface Parts {
  program: WebGLProgram;
  uCamera: WebGLUniformLocation | null;
  uTickPart: WebGLUniformLocation | null;
  uCellSize: WebGLUniformLocation | null;
  vao: WebGLVertexArrayObject;
  /** PLACE_FLOATS for each cell, new every tick. */
  places: WebGLBuffer;
  /** A byte for each cell, new for every step and frame. */
  colors: WebGLBuffer;
}

export class WakePass {
  private build: ProgramBuild | null = null;
  private parts: Parts | null = null;
  /** Whether the graphics card refused the shader: every wake is a flat line then. */
  hasFailed = false;

  private paths: readonly TrailPath<unknown>[] = [];
  /** The effect palette, as in effectTex. */
  private effects: Float32Array | null = null;
  /** The moving wakes in it, by owner. Those that look the same are one object. */
  private readonly looks = new Map<number, WakeLook>();
  private areLooksStale = false;

  /** The paths that have a moving wake. */
  private readonly routes: Route[] = [];
  private areRoutesStale = false;
  /** Those in view when it was last drawn. */
  private readonly shown: Route[] = [];
  private isCrowded = false;
  private showsLinesNow = false;
  /** Where each boat was at the last update, which tells whether any has moved since. */
  private readonly lastPlaces: number[] = [];
  private tickAt = 0;
  /**
   * The moment of that tick for the colours that move along a wake, in milliseconds. They
   * wait for a late tick as the boats do, or they would go back on the map until it comes.
   */
  private wavesAt: number | null = null;

  private readonly pictures = new Map<WakeLook, Picture>();

  private places = new Float32Array();
  private colors = new Uint8Array();
  private cellCount = 0;
  /** What the places and colours are of. */
  private cellSize = 0;
  private hasLines = false;
  private step = 0;
  /** Whether the map is so near that the pictures are the calmer ones. */
  private isNear = false;

  // Counted from here, so that the number stays small in a long match.
  private startTime = performance.now();
  /** What it animates by: a preview passes its scene's own clock. */
  private timeFn: () => number = () => performance.now();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly mapW: number,
    private readonly mapH: number,
    /** R8UI, a byte for each tile: bit 7 = land. */
    private readonly terrainTex: WebGLTexture,
    private readonly effectTex: WebGLTexture,
    private readonly settings: RenderSettings,
    private readonly msPerTick = 100,
    private readonly reducedMotion: () => boolean = () => false,
  ) {}

  /**
   * The effect palette whenever it changes, after it went into effectTex. Without one
   * there are no wakes.
   */
  setEffects(effects: Float32Array): void {
    this.effects = effects;
    this.areLooksStale = true;
    this.areRoutesStale = true;
    if (this.hasFailed) this.showLinesInstead();
  }

  /** The boats' paths each tick, as a live ref. */
  update(paths: readonly TrailPath<unknown>[]): void {
    const haveMoved = this.notePlaces(paths);
    // A paused replay sends the same tick again and again.
    if (paths === this.paths && !haveMoved) return;
    this.paths = paths;
    const now = this.timeFn();
    this.wavesAt =
      this.wavesAt === null
        ? now - this.startTime
        : this.wavesAt + this.msPerTick + this.waited(now);
    this.tickAt = now;
    this.areRoutesStale = true;
  }

  /** Keeps where the boats are. Returns whether that is another place than before. */
  private notePlaces(paths: readonly TrailPath<unknown>[]): boolean {
    const { lastPlaces } = this;
    let hasChanged = lastPlaces.length !== paths.length * 3;
    lastPlaces.length = paths.length * 3;
    paths.forEach(({ serial, headDist, speed }, i) => {
      const at = i * 3;
      hasChanged ||=
        lastPlaces[at] !== serial ||
        lastPlaces[at + 1] !== headDist ||
        lastPlaces[at + 2] !== speed;
      lastPlaces[at] = serial;
      lastPlaces[at + 1] = headDist;
      lastPlaces[at + 2] = speed;
    });
    return hasChanged;
  }

  /** Whether there were wakes when it was last drawn, and they were only lines. */
  get showsLines(): boolean {
    return this.showsLinesNow;
  }

  /** Whether it can draw them now. Until then the boats only have their line. */
  get isReady(): boolean {
    return (
      this.settings.mapOverlay.boatWakes &&
      !this.hasFailed &&
      this.parts !== null
    );
  }

  /** Whether the boats have only their line for now: the driver works on the shader. */
  get isGettingReady(): boolean {
    return this.build !== null;
  }

  /** Blending must be on. `zoom` is in screen pixels a tile. */
  draw(camera: Float32Array, zoom: number): void {
    this.showsLinesNow = false;
    if (!this.settings.mapOverlay.boatWakes || this.hasFailed) return;
    if (this.areLooksStale) this.readLooks();
    const parts = this.looks.size > 0 ? this.prepare() : null;
    if (parts === null) return;

    let isStale = this.areRoutesStale;
    if (isStale) this.readRoutes();
    // Far out, a line is as wide as a pixel at least. A thinner one would have gaps.
    const lineSize = Math.max(CELL_SIZE, 2 ** Math.ceil(Math.log2(1 / zoom)));
    if (this.findShown(camera, lineSize)) isStale = true;
    const count = this.shown.length;
    this.isCrowded = count >= (this.isCrowded ? CALM : CROWD + 1);
    if (count === 0) return;

    const hasLines = this.isCrowded || zoom < LINE_ZOOM;
    this.showsLinesNow = hasLines;
    const cellSize = hasLines ? lineSize : CELL_SIZE;
    if (hasLines !== this.hasLines || cellSize !== this.cellSize) {
      this.hasLines = hasLines;
      this.cellSize = cellSize;
      isStale = true;
    }
    if (isStale) this.fillPlaces(parts);
    if (this.cellCount === 0) return;

    const passed = (this.timeFn() - this.tickAt) / this.msPerTick;
    const tickPart = Math.min(1, Math.max(0, passed));
    const step = Math.round(tickPart * STEPS_PER_TICK);
    const hasNewPictures = !hasLines && this.drawPictures(zoom >= NEAR_ZOOM);
    if (isStale || hasNewPictures || (!hasLines && step !== this.step)) {
      this.step = step;
      this.fillColors(parts);
    }

    const { gl } = this;
    gl.useProgram(parts.program);
    gl.uniformMatrix3fv(parts.uCamera, false, camera);
    gl.uniform1f(parts.uTickPart, tickPart);
    gl.uniform1f(parts.uCellSize, cellSize);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.terrainTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.effectTex);
    gl.bindVertexArray(parts.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.cellCount);
  }

  /** What it draws with, or null while that is being built, and if that fails. */
  private prepare(): Parts | null {
    if (this.parts !== null) return this.parts;
    try {
      this.build ??= ProgramBuild.start(
        this.gl,
        wakeVertSrc,
        shaderSrc(wakeFragSrc, { COLOR_BITS, SOFT_BIT }),
        "WakePass",
      );
      if (this.build.isDone() === false) return null;
      this.parts = this.createParts(this.build.finish());
    } catch (error) {
      this.hasFailed = true;
      // A lost context says nothing about the shader, and brings a new renderer.
      if (!(error instanceof GLContextLostError)) {
        console.warn("Boat wakes are flat lines:", error);
        this.showLinesInstead();
      }
    }
    this.build = null;
    return this.parts;
  }

  private createParts(program: WebGLProgram): Parts {
    const { gl } = this;
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniform1i(uniform("uTerrain"), 0);
    gl.uniform1i(uniform("uEffect"), 1);
    gl.uniform2i(uniform("uMapSize"), this.mapW, this.mapH);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const places = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, places);
    const stride = PLACE_FLOATS * 4;
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 16);
    const colors = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, colors);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, 1, 0);
    for (let location = 0; location < 3; location++) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    return {
      program,
      uCamera: uniform("uCamera"),
      uTickPart: uniform("uTickPart"),
      uCellSize: uniform("uCellSize"),
      vao,
      places,
      colors,
    };
  }

  /** Makes every moving wake a flat line for the boats' trails, in effectTex only. */
  private showLinesInstead(): void {
    const { gl, effects } = this;
    if (effects === null) return;
    const size = getPaletteSize();
    // The row that has the styles.
    const row = effects.slice(size * 4, size * 8);
    for (let owner = 0; owner < size; owner++) {
      if (isMovingStyle(row[owner * 4 + 3])) row[owner * 4 + 3] = FLAT_STYLE_ID;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.effectTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 1, size, 1, gl.RGBA, gl.FLOAT, row);
  }

  /** The players' moving wakes. packEffectEntry() has the layout. */
  private readLooks(): void {
    this.areLooksStale = false;
    this.looks.clear();
    this.pictures.clear();
    const seen = new Map<string, WakeLook>();
    const { effects } = this;
    if (effects === null) return;
    const size = getPaletteSize();
    for (let owner = 0; owner < size; owner++) {
      const alpha = (row: number) => effects[(row * size + owner) * 4 + 3];
      const colorCount = alpha(0);
      if (colorCount < 1 || !isMovingStyle(alpha(1))) continue;
      const style = WAKE_STYLES[alpha(1) - FIRST_WAKE_STYLE_ID];
      const settings = [alpha(2), alpha(3), alpha(4)];
      const key = [style, colorCount, ...settings].join();
      const look = seen.get(key) ?? { style, colorCount, settings };
      seen.set(key, look);
      this.looks.set(owner, look);
    }
  }

  private readRoutes(): void {
    this.areRoutesStale = false;
    let count = 0;
    for (const path of this.paths) {
      const look = this.looks.get(path.ownerID);
      if (path.sampleCount < 2 || look === undefined) continue;
      const room = wakeReach(look) + CELL_ROOM;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < path.sampleCount; i++) {
        const x = path.samples[i * SAMPLE_FLOATS];
        const y = path.samples[i * SAMPLE_FLOATS + 1];
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      const route = this.routeAt(count++, path, look);
      route.path = path;
      route.look = look;
      route.minX = minX - room;
      route.minY = minY - room;
      route.maxX = maxX + room;
      route.maxY = maxY + room;
      route.cellSize = 0;
    }
    // Each keeps some 50 KB, so not those of boats that are gone.
    this.routes.length = count;
  }

  /**
   * The route in a place of the list, which becomes that of a path. Its cells keep something
   * from tick to tick, so it is the same one as long as the boat is there.
   */
  private routeAt(at: number, path: TrailPath<unknown>, look: WakeLook): Route {
    const { routes } = this;
    let from = at;
    while (from < routes.length && routes[from].path.serial !== path.serial)
      from++;
    const route = routes[from] ?? {
      ...{ path, look, minX: 0, minY: 0, maxX: 0, maxY: 0 },
      cells: new WakeCells(),
      cellSize: 0,
      hasLine: false,
    };
    // The one that was there waits for its own path, or goes with those that have none.
    if (from !== at) routes[from] = routes[at];
    routes[at] = route;
    return route;
  }

  /**
   * Lists the wakes in view, as far as a line of cells of `lineSize` goes too. Returns
   * whether they are others than before.
   */
  private findShown(camera: Float32Array, lineSize: number): boolean {
    const { routes, shown } = this;
    let hasChanged = false;
    let count = 0;
    for (let i = 0; i < routes.length; i++) {
      if (!isInView(routes[i], camera, lineSize)) continue;
      if (shown[count] !== routes[i]) {
        shown[count] = routes[i];
        hasChanged = true;
      }
      count++;
    }
    if (shown.length > count) {
      shown.length = count;
      hasChanged = true;
    }
    return hasChanged;
  }

  /** Where the cells of all wakes in view are, one wake after the other. */
  private fillPlaces({ places: buffer }: Parts): void {
    const { shown, cellSize, hasLines } = this;
    let total = 0;
    for (const route of shown) {
      const { cells, path, look } = route;
      if (route.cellSize !== cellSize || route.hasLine !== hasLines) {
        if (hasLines) {
          // On the grid of the tiles, so that it is as wide as the boat's line.
          const reach = Math.max(LINE_REACH, cellSize / 2);
          cells.lay(path, reach, cellSize, cellSize / 2);
        } else {
          const reach = wakeReach(look) + CELL_ROOM;
          cells.lay(path, reach, cellSize, 0, hasWave(look));
        }
        route.cellSize = cellSize;
        route.hasLine = hasLines;
      }
      total += cells.count;
    }
    this.cellCount = total;
    if (this.colors.length < total) {
      const room = Math.ceil(total * 1.5);
      this.places = new Float32Array(room * PLACE_FLOATS);
      this.colors = new Uint8Array(room);
    }
    const { gl, places } = this;
    let to = 0;
    for (const { cells, path } of shown) {
      const { places: from, count } = cells;
      const { speed, ownerID } = path;
      for (let i = 0; i < count; i++) {
        places[to] = from[i * 3];
        places[to + 1] = from[i * 3 + 1];
        places[to + 2] = from[i * 3 + 2];
        places[to + 3] = speed;
        places[to + 4] = ownerID;
        to += PLACE_FLOATS;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, places.subarray(0, to), gl.DYNAMIC_DRAW);
  }

  /**
   * Gets the picture ready of everyone with a wake in view. Returns whether any has
   * changed.
   */
  private drawPictures(isNear: boolean): boolean {
    const passed = (this.timeFn() - this.startTime) / 1000;
    const frame = this.reducedMotion()
      ? 0
      : Math.floor(passed * WAKE_FRAMES_PER_SECOND + 1e-6);
    if (isNear !== this.isNear) this.pictures.clear();
    this.isNear = isNear;
    let hasChanged = false;
    for (const { look } of this.shown) {
      let picture = this.pictures.get(look);
      if (picture === undefined) {
        const empty = () => new Uint8Array(WAKE_COLUMNS * WAKE_ROWS);
        const drift = wakeDrift(look, isNear);
        picture = {
          frame: -1,
          frames: framesOfPicture(look, isNear),
          drift,
          cells: empty(),
          next: drift > 0 ? empty() : null,
          wave: wakeWave(look),
        };
        this.pictures.set(look, picture);
      }
      const shown = frame - (frame % picture.frames);
      if (picture.frame === shown) continue;
      const { frame: last, frames, cells, next } = picture;
      const isNext = last >= 0 && shown === last + frames;
      picture.frame = shown;
      hasChanged = true;
      if (next === null) {
        drawWake(look, shown, cells, isNear);
        continue;
      }
      picture.cells = next;
      picture.next = cells;
      if (!isNext) drawWake(look, shown, next, isNear);
      drawWake(look, shown + frames, cells, isNear);
    }
    return hasChanged;
  }

  /**
   * How many seconds the moment that the boats are shown at is after that of a picture. It
   * goes by their steps, or the shapes would still go back and forth on the map.
   */
  private sincePicture({ frame, frames }: Picture): number {
    if (this.reducedMotion()) return 0;
    const shownAt = this.tickAt + (this.step / STEPS_PER_TICK) * this.msPerTick;
    const since =
      (shownAt - this.startTime) / 1000 - frame / WAKE_FRAMES_PER_SECOND;
    // Further apart, a tick is late or the game is paused: the boats wait.
    return Math.abs(since) < (frames + 0.5) / WAKE_FRAMES_PER_SECOND
      ? since
      : 0;
  }

  /** For how long the game seems to be paused at `now`: then the colours go on. */
  private waited(now: number): number {
    return Math.max(0, now - this.tickAt - MOST_LATE * this.msPerTick);
  }

  /** The moment that the colours that move along a wake are shown at, in seconds. */
  private waveSeconds(): number {
    if (this.reducedMotion()) return 0;
    const shown = (this.step / STEPS_PER_TICK) * this.msPerTick;
    return ((this.wavesAt ?? 0) + shown + this.waited(this.timeFn())) / 1000;
  }

  /** What is in the cells: 0 for nothing, or the number of a colour and one more. */
  private fillColors({ colors: buffer }: Parts): void {
    const { gl, colors, pictures } = this;
    const seconds = this.waveSeconds();
    let from = 0;
    for (const { cells, look } of this.shown) {
      if (this.hasLines) {
        colors.fill(look.colorCount, from, from + cells.count);
      } else {
        const picture = pictures.get(look)!;
        const { drift, frames, wave } = picture;
        const tickPart = this.step / STEPS_PER_TICK;
        const drifts = {
          drifted: drift * this.sincePicture(picture),
          next: picture.next,
          toNext: (drift * frames) / WAKE_FRAMES_PER_SECOND,
        };
        const gone = wave === null ? 0 : wave.perSecond * seconds;
        cells.paint(picture.cells, tickPart, colors, from, drifts, wave, gone);
      }
      from += cells.count;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors.subarray(0, from), gl.DYNAMIC_DRAW);
  }

  /** `startTime` is what the wakes move from: two passes with the same match. */
  setTimeFn(fn: () => number, startTime = this.startTime): void {
    this.startTime = startTime;
    this.timeFn = fn;
  }

  dispose(): void {
    const { gl, parts } = this;
    this.build?.dispose();
    this.build = null;
    if (parts === null) return;
    gl.deleteProgram(parts.program);
    gl.deleteVertexArray(parts.vao);
    gl.deleteBuffer(parts.places);
    gl.deleteBuffer(parts.colors);
    this.parts = null;
  }
}

/** Whether a styleId is that of a wake that is drawn here. */
function isMovingStyle(styleId: number): boolean {
  const style = WAKE_STYLES[styleId - FIRST_WAKE_STYLE_ID];
  return style !== undefined && isMovingWake(style);
}

/** Whether any of a wake can be on the screen, with `room` tiles more on each side. */
function isInView(route: Route, camera: Float32Array, room: number): boolean {
  // Where its box starts and ends, with the screen from -1 to 1. The map isn't turned.
  const x1 = camera[0] * (route.minX - room) + camera[6];
  const x2 = camera[0] * (route.maxX + room) + camera[6];
  const y1 = camera[4] * (route.minY - room) + camera[7];
  const y2 = camera[4] * (route.maxY + room) + camera[7];
  return (
    Math.min(x1, x2) < 1 &&
    Math.max(x1, x2) > -1 &&
    Math.min(y1, y2) < 1 &&
    Math.max(y1, y2) > -1
  );
}
