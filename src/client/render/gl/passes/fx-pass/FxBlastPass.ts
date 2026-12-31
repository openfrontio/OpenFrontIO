/**
 * FxBlastPass — the new nuke explosion styles, as chunky pixel art.
 *
 * Every blast is one square whose whole picture is worked out in the fragment
 * shader. The styles are split between a few programs (BlastGroup), each drawing
 * all its blasts in one call.
 *
 * A program takes up to 0.3 s to build. prepare() asks for what a style needs, and
 * tick() then takes it a step further each frame, without waiting for the driver.
 * Until all of it is ready the style's blasts play the normal explosion.
 *
 * The art is made of blocks. Where those are at least two pixels wide on screen,
 * drawSheet() first draws the blasts on a small sheet, one texel to a block, and
 * draw() looks them up in it. Otherwise draw() works out every pixel itself.
 * The picture is the same either way.
 *
 * Sparkles is the exception: its art is worked out on the processor, and draw()
 * always looks it up. See SparklesStamp.ts.
 *
 * push() says whether it took the blast. When it returns false, FxPass plays
 * the normal explosion. It also decides once and for all how much there is to see
 * of a blast: less in a crowd or far out, and a still picture for reduced motion.
 */

import { assetUrl } from "@openfront/shared/AssetUrls";
import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  effectStyle,
  isNewExplosionStyle,
  isPixelsStyle,
  MAX_BLOOM_PETALS,
  MAX_SPILL_PEAKS,
  type NewExplosionStyle,
  offersBomb,
  type PixelsStyle,
  SHATTER_LIMITS,
  THUNDER_LIMITS,
  WHORL_LIMITS,
} from "@openfront/shared/EffectSettings";
import {
  cycleInks,
  explosionInks,
  type Rgb,
} from "@openfront/shared/ExplosionInks";
import type { NukeExplosionRenderParams } from "../../../types";
import { DynamicInstanceBuffer } from "../../DynamicBuffer";
import type { RenderSettings } from "../../RenderSettings";
import {
  GLContextLostError,
  ProgramBuild,
  shaderSrc,
} from "../../utils/GlUtils";
import {
  biggestBlock,
  biggestPixel,
  MAX_HOLD,
  MIN_BLOCK,
  RING_STEPS,
  ringSpread,
  smoothstep,
} from "./BlastLimits";
import {
  blastCut,
  blastHole,
  blastReach,
  cutsCorners,
  isHollow,
} from "./BlastReach";
import { type Area, BlastSheet, SHEET_SIZE } from "./BlastSheet";
import { blastStep } from "./BlastSteps";
import {
  BLAST_STYLES,
  type BlastGroup,
  BURST_KIND,
  STAYS_FULL,
} from "./BlastStyles";
import { calculateExplosionDurationMs } from "./FxShockwavePass";
import { FX_NUKE, NORMAL_FX } from "./FxThemes";
import { type SparklesStamp, SparklesStamps } from "./SparklesStamp";

import baseFragSrc from "../../shaders/fx/blast/base.frag.glsl?raw";
import blastVertSrc from "../../shaders/fx/blast/blast.vert.glsl?raw";
import commonSrc from "../../shaders/fx/blast/common.glsl?raw";
import fireworksFragSrc from "../../shaders/fx/blast/fireworks.frag.glsl?raw";
import picturesFragSrc from "../../shaders/fx/blast/pictures.frag.glsl?raw";
import shapesFragSrc from "../../shaders/fx/blast/shapes.frag.glsl?raw";
import skullFragSrc from "../../shaders/fx/blast/skull.frag.glsl?raw";

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** `value`, or `fallback` when it is left out or isn't a real number. */
const orElse = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? value : fallback;

/** Each group's fragment shader, without common.glsl. */
export const BLAST_SOURCES: Readonly<Record<BlastGroup, string>> = {
  base: baseFragSrc,
  shapes: shapesFragSrc,
  pictures: picturesFragSrc,
  skull: skullFragSrc,
  fireworks: fireworksFragSrc,
};

// ---------------------------------------------------------------------------
// The recoloured burst: the first row of the normal atlas, never a seasonal one
// ---------------------------------------------------------------------------

const BURST = NORMAL_FX.sprites[FX_NUKE];
const BURST_ROW = NORMAL_FX.meta.rows[FX_NUKE];
const BURST_MS = BURST.frameCount * BURST.frameDurationMs;
/** Tiles. The normal burst is this big for every bomb. */
const BURST_RADIUS = BURST_ROW.worldWidth / 2;
const BURST_DEFINES = {
  BURST_FRAMES: BURST.frameCount,
  BURST_SIZE: BURST.frameWidth,
  BURST_TOP: BURST_ROW.yOffset,
};
const NO_KNOBS = [0, 0, 0] as const;
/** The burst's third frame of nine, a round ball of fire, for a still picture. */
const BURST_STILL_AGE = 0.28;

// ---------------------------------------------------------------------------
// Simpler blasts
// ---------------------------------------------------------------------------

/** With this many blasts already active, a new one is drawn with less detail. */
const CROWD = 12;
/** And with this many, Shockwave and Sparkles go without their burst. */
const LARGE_CROWD = 60;
/**
 * How many of Shockwave's rings may cross each other in full. Each crosses all the
 * others, so with ten most of the screen would flicker. A further one that would meet
 * them is calmer: it has no echo, stops at the bomb's damage radius and stands still
 * there until it breaks up. And one that lands on top of as many, with their middles
 * inside its damage radius, only has its burst. A ring counts until it is over, and
 * for a second at least. All this is decided as the bomb lands: no blast changes
 * halfway.
 */
const FULL_RINGS = 2;
const RING_COUNTS_MS = 1000;
/** A blast whose damage radius is fewer pixels on screen also gets less detail. */
const MIN_DETAIL_PIXELS = 24;

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

/**
 * How long the solid part of Pixels lasts, unless the item is over sooner.
 * Impact usually makes it a little shorter: its jump skips more than its hold
 * adds.
 */
const PIXELS_SOLID_MS: Readonly<Record<NukeExplosionType, number>> = {
  atom: 950,
  hydro: 1300,
  mirvWarhead: 750,
};
/** How many directions blocks fly out in. */
const MIN_DIRECTIONS = 5;
const MAX_DIRECTIONS = 40;
/** The most for a simpler one, and for a warhead in a crowd, where they flicker. */
const PLAIN_DIRECTIONS = 10;
const CROWDED_WARHEAD_DIRECTIONS = 5;

/** Groups that draw warheads this many art pixels from the middle to the edge. */
const OWN_WARHEADS: ReadonlySet<BlastGroup> = new Set(["skull", "fireworks"]);
const WARHEAD_PIXELS = 18;

// Items that leave a setting out get what the old explosions give them.
const DEFAULT_THICKNESS = 4;
const DEFAULT_DENSITY = 50;

/**
 * The age Impact jumps to after its hold, so that it bursts at once, and how many
 * milliseconds of holding that takes. A shorter hold jumps less far.
 */
const RELEASE_AGE = { big: 0.25, warhead: 0.2 };
const FULL_HOLD_MS = { big: 120, warhead: 80 };
/** How far through its solid part a Pixels is after the jump, or still, at most. */
const MAX_SOLID_SKIP = 0.4;

// ---------------------------------------------------------------------------
// Instance data layout (35 floats, locations 1 to 10):
//   1: x, y, radius, age          5: ink 0 (rgb)
//   2: seed, lite, pixelSize, fade   6: ink 1
//   3: knob a, b, c, solidRadius  7: ink 2
//   4: solidPace (Shockwave: its spread), kind, big, plain   8: ink 3
//   9: its area in the sheet: middle x, y, half its width, block (tiles)
//   10: how much of its radius it reaches by now, 0 to 1: blastReach(),
//       where the corners of that square are cut off: blastCut(), and how wide the hole
//       in it is: blastHole()
// ---------------------------------------------------------------------------

const BLAST_FLOATS = 35;
const AGE_AT = 3;
const SOLID_PACE_AT = 12;
const INKS_AT = 16;
const AREA_AT = 28;
const REACH_AT = 32;
const CUT_AT = 33;
const HOLE_AT = 34;
/** Floats at each location, from location 1. */
const BLAST_ATTRIBS = [4, 4, 4, 4, 3, 3, 3, 3, 4, 3];

/**
 * Blocks less than this many pixels wide on screen are drawn directly. A blast's
 * picture on the sheet lasts for some frames, so it can pay even with more blocks than
 * pixels. The small drawing made for warheads is quick to work out, and a MIRV's don't
 * stay in their place for long: for them the sheet doesn't win yet at the usual zoom
 * (1.8). Big bombs that use that drawing when simpler, Boil and Crust, go by the same.
 */
const MIN_SHEET_BLOCK = 0.7;
const MIN_SMALL_SHEET_BLOCK = 2;
/**
 * And all of them are, when together they cover less of the screen than this (pixels).
 * Drawing on the sheet at all takes as long as drawing a few small blasts directly.
 */
const MIN_SHEET_PIXELS = 300 ** 2;
/** The fireworks' pixels count for more, as they take the longest to work out. */
const FIREWORKS_WEIGHT = 1.6;
/**
 * Those of a crowd of Pixels count for less: they are quick to work out, and hardly a
 * frame goes by without one that takes a step, so the sheet is drawn on all the time.
 */
const PIXELS_CROWD = 5;
const PIXELS_CROWD_WEIGHT = 0.5;
/**
 * Two of the fireworks have far more to draw in a hydrogen bomb. Willow goes on the
 * sheet as soon as its blocks are wide enough, from a zoom of 0.7, and Finale from 0.8.
 */
const BIG_FIREWORKS_WEIGHTS: ReadonlyMap<number, number> = new Map([
  [BLAST_STYLES.fireworksWillow.kind, 4.7],
  [BLAST_STYLES.fireworksFinale.kind, 3.52],
]);

/**
 * How long a program gets before the page asks how it went, in a browser that can't
 * say whether it is done. Many build it in the background all the same.
 */
const BLIND_WAIT_MS = 1000;
/**
 * How long a finished program is left alone before its first draw. Drivers go on
 * working on it, and a draw waits for that: measured, up to 0.14 s without a rest and
 * mostly 5 to 35 ms after one.
 */
const REST_MS = 400;
const NO_CAMERA = new Float32Array(9);

/** Half a side of the hole, which is an octagon with equal sides 3 from its middle. */
const SIDE = 3 * (Math.SQRT2 - 1);
/**
 * The square, then the octagon, then that with a hole: its corners clockwise, each with
 * the hole's beside it. A 2 stands for where a corner is cut off, a 3 for the hole.
 */
const SHAPE_VERTS = new Float32Array([
  ...[-1, -1, 1, -1, -1, 1, 1, 1],
  ...[-2, -1, 2, -1, -1, -2, 1, -2, -1, 2, 1, 2, -2, 1, 2, 1],
  ...[2, 1, SIDE, 3, 1, 2, 3, SIDE],
  ...[1, -2, 3, -SIDE, 2, -1, SIDE, -3],
  ...[-2, -1, -SIDE, -3, -1, -2, -3, -SIDE],
  ...[-1, 2, -3, SIDE, -2, 1, -SIDE, 3],
  ...[2, 1, SIDE, 3],
]);
/** The first corner of each and how many. */
const SQUARE = [0, 4] as const;
const OCTAGON = [4, 8] as const;
const HOLLOW = [12, 18] as const;
const shapeOf = ({ kind, solidPace }: ActiveBlast) =>
  isHollow(kind, solidPace) ? HOLLOW : cutsCorners(kind) ? OCTAGON : SQUARE;

interface ActiveBlast {
  x: number;
  y: number;
  startMs: number;
  durationMs: number;
  /** The age it stays at while it fades away, for reduced motion. */
  stillAge?: number;
  /** How long Impact holds it, at what age, and the age it jumps to then. */
  holdMs: number;
  holdAge: number;
  releaseAge: number;
  /** Half the square's width, in tiles. */
  radius: number;
  /** How far Shockwave's ring sets out for, in tiles. It stops at the square's edge. */
  ringRadius: number;
  seed: number;
  lite: number; // 1 = the small drawing made for warheads
  plain: number; // 1 = without loose detail
  pixelSize: number;
  knobs: readonly [number, number, number];
  /** A burst whose ring was left out: it counts as a blast by itself. */
  isAlone?: boolean;
  /** The picture of its stars, for Sparkles. */
  stamp?: SparklesStamp;
  solidRadius: number;
  /** How fast its solid part plays. For Crystal its releaseAge: it opens from there. */
  solidPace: number;
  /** Tiles in a block of its art, or 0 if it never goes through the sheet. */
  block: number;
  /** Whether this frame's picture of it is in the sheet. */
  isOnSheet: boolean;
  /** Its last picture there. */
  drawn?: { area: Area; step: number; sheetFrame: number };
  /** Whether it fades in and out. */
  isFading: boolean;
  kind: number;
  big: number; // 1 = hydrogen bomb
  inks: readonly Rgb[];
  transitionSpeed: number;
}

/** What a style can need besides the burst's picture. */
type PartName = BlastGroup | "sheet" | "stamps";

/** One of those on its way. */
interface Part {
  name: PartName;
  /** Its program, from when it is started until it is done. */
  build?: ProgramBuild;
  /** When its last step was. */
  sinceMs: number;
  /** Whether there is only the first draw to go. */
  isBuilt: boolean;
}

/** The styles that come with the recoloured burst. They don't use the sheet. */
const hasBurst = (type: NewExplosionStyle) =>
  type === "shockwaveRing" || type === "sparklesStars";

const isFor = (type: NewExplosionStyle, bomb: NukeExplosionType) =>
  offersBomb(effectStyle("nukeExplosion", type)!, bomb);

/** A group's program and the instances it is drawing. */
interface Group {
  name: BlastGroup;
  /** Whether its program has been drawn with. */
  isReady: boolean;
  program: WebGLProgram;
  uCamera: WebGLUniformLocation;
  uSheet: WebGLUniformLocation;
  vao: WebGLVertexArrayObject;
  quadVbo: WebGLBuffer;
  instanceBuf: DynamicInstanceBuffer;
  /** One entry per instance. */
  active: ActiveBlast[];
  /** Instances in instanceBuf: up to two for a Shockwave or Sparkles. */
  count: number;
  /** The instance the attributes start at. */
  first: number;
  /** Whether this frame's instances are on the graphics card. */
  isUploaded: boolean;
}

/** A blast to draw on the sheet, and where. */
interface Outdated {
  group: Group;
  index: number;
  area: Area;
}

export class FxBlastPass {
  private readonly groups: Group[] = [];
  /** Groups whose program wouldn't build. They aren't tried again. */
  private readonly failed = new Set<BlastGroup>();

  /** What is being got ready, in the order it was asked for. */
  private readonly parts: Part[] = [];

  /** Undefined until a style needs it, or null if it couldn't be made. */
  private sheet: BlastSheet | null | undefined;
  /** Counts the frames in which the sheet was given out. */
  private sheetFrame = 0;
  /** The same, for Sparkles. */
  private stamps: SparklesStamps | null | undefined;

  private burstTex: WebGLTexture | null = null;
  /** The rings of Shockwave that a new one near them has to count. */
  private rings: { x: number; y: number; reach: number; untilMs: number }[] =
    [];
  private burst: "unasked" | "loading" | "settled" = "unasked";
  private isDisposed = false;

  private timeFn: () => number = () => performance.now();
  /** The last frame's, in pixels to a tile. */
  private zoom = Infinity;

  constructor(
    private gl: WebGL2RenderingContext,
    private settings: RenderSettings,
    private reducedMotion: () => boolean,
    /** Whether a blast far out gets less detail. Not in a preview of the item. */
    private simplifiesFarOut = true,
    private sources = BLAST_SOURCES,
  ) {}

  // -------------------------------------------------------------------------
  // Building
  // -------------------------------------------------------------------------

  /**
   * Asks for what a style needs, for the frames to come. Does nothing for a bomb the
   * style isn't for.
   */
  prepare(type: NewExplosionStyle, bomb: NukeExplosionType): void {
    if (!this.settings.fx.redrawnExplosions || !isFor(type, bomb)) return;
    for (const name of this.partsOf(type)) this.want(name);
    if (hasBurst(type) && this.burst === "unasked") void this.loadBurst();
  }

  /**
   * Whether a style isn't ready but will be. False when it can't be drawn, so that
   * nobody waits for that.
   */
  isPending(type: NewExplosionStyle, bomb: NukeExplosionType): boolean {
    if (!this.settings.fx.redrawnExplosions || !isFor(type, bomb)) return false;
    if (this.failed.has(BLAST_STYLES[type].group)) return false;
    const names = this.partsOf(type);
    return (
      this.parts.some((part) => names.includes(part.name)) ||
      (hasBurst(type) && this.burst === "loading")
    );
  }

  private partsOf(type: NewExplosionStyle): PartName[] {
    const { group } = BLAST_STYLES[type];
    if (type === "sparklesStars") return [group, "stamps"];
    return hasBurst(type) ? [group] : [group, "sheet"];
  }

  private want(name: PartName): void {
    const isThere =
      name === "sheet"
        ? this.sheet !== undefined
        : name === "stamps"
          ? this.stamps !== undefined
          : this.failed.has(name) || this.groups.some((g) => g.name === name);
    if (isThere || this.parts.some((part) => part.name === name)) return;
    this.parts.push({ name, sinceMs: 0, isBuilt: false });
  }

  /** The group that draws a style, or undefined while it can't be drawn. */
  private readyGroup(type: NewExplosionStyle): Group | undefined {
    const { group: name } = BLAST_STYLES[type];
    const group = this.groups.find((g) => g.name === name);
    if (!group?.isReady) return undefined;
    // Without a sheet every blast is drawn directly, so a failed one is no harm.
    const isReady = hasBurst(type)
      ? this.burstTex !== null
      : this.sheet !== undefined &&
        !this.parts.some((part) => part.name === "sheet");
    return isReady ? group : undefined;
  }

  /**
   * Takes one part a step further. One a frame, as a step can take a while: up to a
   * whole build in a browser that can't say when a program is done.
   */
  private buildParts(): void {
    const at = this.parts.findIndex((part) => this.canGoOn(part));
    if (at < 0) return;
    let isDone = true;
    try {
      isDone = this.goOn(this.parts[at]);
    } catch (e) {
      // Nothing else draws either, and it says nothing about the part: whoever asks
      // again gets it. An error here would stop the map for good.
      if (!(e instanceof GLContextLostError)) throw e;
    }
    if (isDone) this.parts.splice(at, 1);
    this.dropLoneSheet();
  }

  /**
   * Lets go of a sheet still on its way when no group is left to draw on it, as after
   * a shader that wouldn't build. The next style asks for another.
   */
  private dropLoneSheet(): void {
    const at = this.parts.findIndex((part) => part.name === "sheet");
    const isGroupPart = ({ name }: Part) =>
      name !== "sheet" && name !== "stamps";
    if (at < 0 || this.groups.length > 0 || this.parts.some(isGroupPart))
      return;
    this.parts[at].build?.dispose();
    this.parts.splice(at, 1);
    this.sheet?.dispose();
    this.sheet = undefined;
  }

  private canGoOn({ name, build, sinceMs, isBuilt }: Part): boolean {
    const waited = performance.now() - sinceMs;
    if (isBuilt)
      // The sheet's program draws a group's instances.
      return waited >= REST_MS && (name !== "sheet" || this.groups.length > 0);
    // Asking whether there was memory for it waits for every program being built.
    if (name === "stamps") return !this.parts.some((part) => part.build);
    return !build || (build.isDone() ?? waited >= BLIND_WAIT_MS);
  }

  /** The next step of a part. Returns whether it was the last. */
  private goOn(part: Part): boolean {
    const { name, build } = part;
    if (part.isBuilt) {
      this.tryOut(name);
      return true;
    }
    if (name === "stamps") {
      this.buildStamps();
      return true;
    }
    if (!build) {
      part.build =
        name === "sheet" ? BlastSheet.build(this.gl) : this.start(name);
      part.sinceMs = performance.now();
      return false;
    }
    if (name === "sheet") this.buildSheet(build);
    else this.buildGroup(name, build);
    part.build = undefined;
    part.sinceMs = performance.now();
    part.isBuilt =
      name === "sheet" ? this.sheet !== null : !this.failed.has(name);
    return !part.isBuilt;
  }

  /**
   * Draws a blast nobody can see, as without a camera it has no size. A program's
   * first draw takes longer than the rest.
   */
  private tryOut(name: PartName): void {
    const group = this.groups.find((g) => g.name === name) ?? this.groups[0];
    if (name === "sheet") this.sheet!.use(NO_CAMERA);
    else {
      this.use(group, 0);
      this.gl.uniformMatrix3fv(group.uCamera, false, NO_CAMERA);
      group.isReady = true;
    }
    this.drawShapes(group, SQUARE, 0, 1);
  }

  private buildSheet(build: ProgramBuild): void {
    try {
      this.sheet = BlastSheet.create(this.gl, build.finish());
    } catch (e) {
      if (e instanceof GLContextLostError) throw e;
      console.error(e);
      this.sheet = null;
    }
  }

  /** Without stamps push() takes no Sparkles. */
  private buildStamps(): void {
    try {
      this.stamps = SparklesStamps.create(this.gl);
    } catch (e) {
      if (e instanceof GLContextLostError) throw e;
      console.error(e);
      this.stamps = null;
    }
  }

  private start(name: BlastGroup): ProgramBuild {
    return ProgramBuild.start(
      this.gl,
      blastVertSrc,
      shaderSrc(`${commonSrc}\n${this.sources[name]}`, BURST_DEFINES),
      `FxBlastPass.${name}`,
    );
  }

  private buildGroup(name: BlastGroup, build: ProgramBuild): void {
    const gl = this.gl;
    let program: WebGLProgram;
    try {
      program = build.finish();
    } catch (e) {
      if (e instanceof GLContextLostError) throw e;
      console.error(e);
      this.failed.add(name);
      return;
    }
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "atlas"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "stamps"), 1);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, SHAPE_VERTS, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Binds its buffer, which the pointers below then refer to.
    const instanceBuf = new DynamicInstanceBuffer(
      gl,
      gl.createBuffer()!,
      64,
      BLAST_FLOATS,
    );
    pointAttribs(gl, 0);
    BLAST_ATTRIBS.forEach((_, i) => {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribDivisor(i + 1, 1);
    });
    gl.bindVertexArray(null);

    this.groups.push({
      name,
      isReady: false,
      program,
      uCamera: gl.getUniformLocation(program, "uCamera")!,
      uSheet: gl.getUniformLocation(program, "uSheet")!,
      vao,
      quadVbo,
      instanceBuf,
      active: [],
      count: 0,
      first: 0,
      isUploaded: false,
    });
  }

  private async loadBurst(): Promise<void> {
    this.burst = "loading";
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = assetUrl(NORMAL_FX.atlasPath);
      await img.decode();
      if (this.isDisposed) return;
      const gl = this.gl;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.burstTex = tex;
    } catch (e) {
      console.warn("Failed to load the burst picture:", e);
    }
    this.burst = "settled";
  }

  // -------------------------------------------------------------------------
  // Spawning
  // -------------------------------------------------------------------------

  /**
   * Starts a player's explosion, or returns false if the normal one should
   * play. damageRadius is the bomb's outer damage radius in tiles: the solid
   * part never reaches past it.
   */
  push(
    x: number,
    y: number,
    bomb: NukeExplosionType,
    damageRadius: number,
    startMs: number,
    params: NukeExplosionRenderParams,
  ): boolean {
    if (!this.settings.fx.redrawnExplosions) return false;
    if (!isNewExplosionStyle(params)) return false;
    if (!isFor(params.type, bomb)) return false;
    // For the next one, in case nobody announced it.
    this.prepare(params.type, bomb);
    const group = this.readyGroup(params.type);
    if (group === undefined) return false;

    const active = this.countActive();
    const isWarhead = bomb === "mirvWarhead";
    const isFarOut =
      this.simplifiesFarOut && damageRadius * this.zoom < MIN_DETAIL_PIXELS;
    const isPlain =
      !isWarhead &&
      !STAYS_FULL[params.type]?.includes(bomb) &&
      (active >= CROWD || isFarOut);

    const isStill = this.reducedMotion();

    const durationMs = calculateExplosionDurationMs(params, BURST_MS);
    const solidRadius = Math.min(params.maxRadius, damageRadius);
    const ring =
      params.type === "shockwaveRing" &&
      !isWarhead && // their rings are small
      !isStill
        ? this.addRing(
            x,
            y,
            startMs + durationMs,
            params.maxRadius,
            damageRadius,
          )
        : undefined;
    const isOnlyBurst = ring === "none";
    const showsBurst = active < LARGE_CROWD || isOnlyBurst;
    const { kind, stillAge, usesSmall } = BLAST_STYLES[params.type];
    const solidPace = isPixelsStyle(params.type)
      ? Math.max(durationMs / PIXELS_SOLID_MS[bomb], 1)
      : 1;
    let burst: ActiveBlast | undefined;
    const blast: ActiveBlast = {
      x,
      y,
      startMs,
      durationMs,
      ...impactOf(params, bomb, durationMs, solidPace),
      stillAge: !isStill
        ? undefined
        : isPixelsStyle(params.type)
          ? Math.min(stillAge, MAX_SOLID_SKIP / solidPace)
          : stillAge,
      radius: params.maxRadius,
      ringRadius: params.maxRadius,
      seed: 1 + ((x * 31 + y * 17) % 97),
      lite: isWarhead || (isPlain && usesSmall) ? 1 : 0,
      plain: isPlain ? 1 : 0,
      pixelSize: 1,
      knobs: NO_KNOBS,
      solidRadius,
      solidPace,
      block: 0,
      isOnSheet: false,
      isFading: group.name === "shapes",
      kind,
      big: bomb === "hydro" ? 1 : 0,
      inks: explosionInks(params.colors),
      transitionSpeed: params.transitionSpeed,
    };
    if ("knobs" in params) {
      blast.radius = solidRadius;
      blast.pixelSize = Math.min(
        params.pixelSize,
        biggestPixel(params.type, bomb, solidRadius),
      );
      if (isWarhead && OWN_WARHEADS.has(group.name))
        blast.pixelSize = solidRadius / WARHEAD_PIXELS;
      blast.block = blast.pixelSize;
      blast.knobs = safeKnobs(
        params.type,
        params.knobs,
        bomb,
        bomb === "hydro" && !isPlain,
      );
      if (params.type === "crystal") blast.solidPace = blast.releaseAge;
    } else if (
      params.type !== "shockwaveRing" &&
      params.type !== "sparklesStars"
    ) {
      const most = isPlain
        ? PLAIN_DIRECTIONS
        : isWarhead && active >= CROWD
          ? CROWDED_WARHEAD_DIRECTIONS
          : MAX_DIRECTIONS;
      blast.knobs = pixelsKnobs(params, solidRadius, most);
      blast.block = blast.knobs[0];
    } else {
      const isStars = params.type === "sparklesStars";
      const stamp = isStars
        ? this.stamps?.add({
            seed: blast.seed,
            amount: params.density,
            arm: params.starArm,
            radius: blast.radius,
            isPlain,
          })
        : undefined;
      if (isStars && !stamp) return false;
      const burstRadius = Math.min(BURST_RADIUS, damageRadius);
      if (showsBurst)
        burst = {
          ...blast,
          durationMs: isStill ? durationMs : BURST_MS,
          stillAge: isStill ? BURST_STILL_AGE : undefined,
          radius: burstRadius,
          solidRadius: burstRadius,
          kind: BURST_KIND,
          isAlone: isOnlyBurst,
        };
      blast.stamp = stamp;
      blast.knobs = stamp
        ? [stamp.x, stamp.y, 0]
        : [
            orElse(params.thickness, DEFAULT_THICKNESS),
            showsBurst ? 0 : 1, // or it would wait for the burst
            0,
          ];
    }
    if (ring === "calm") {
      blast.radius = solidRadius;
      blast.plain = 1;
      blast.knobs = [blast.knobs[0], blast.knobs[1], 1];
    }
    // Shockwave's burst is under its ring. Sparkles' is on top: over the ball, the
    // first streaks could be misread as another shape.
    if (burst && params.type !== "sparklesStars") group.active.push(burst);
    if (!isOnlyBurst) group.active.push(blast);
    if (burst && params.type === "sparklesStars") group.active.push(burst);
    return true;
  }

  /** Which ring a Shockwave gets beside those already there. See FULL_RINGS. */
  private addRing(
    x: number,
    y: number,
    endMs: number,
    fullReach: number,
    damageRadius: number,
  ): "full" | "calm" | "none" {
    const now = this.timeFn();
    this.rings = this.rings.filter((ring) => now < ring.untilMs);
    let under = 0;
    let crossing = 0;
    for (const ring of this.rings) {
      const distance = Math.hypot(ring.x - x, ring.y - y);
      if (distance >= ring.reach + fullReach) continue; // they never meet
      crossing++;
      if (distance < damageRadius) under++;
    }
    if (under >= FULL_RINGS) return "none";
    const isCalm = crossing >= FULL_RINGS;
    this.rings.push({
      x,
      y,
      reach: isCalm ? Math.min(fullReach, damageRadius) : fullReach,
      untilMs: Math.max(endMs, now + RING_COUNTS_MS),
    });
    return isCalm ? "calm" : "full";
  }

  /** How many blasts are still going. A blast and its burst are one. */
  private countActive(): number {
    const now = this.timeFn();
    let count = 0;
    for (const { active } of this.groups)
      for (const { kind, isAlone, startMs, durationMs } of active)
        if ((kind !== BURST_KIND || isAlone) && now - startMs < durationMs)
          count++;
    return count;
  }

  // -------------------------------------------------------------------------
  // Per-frame
  // -------------------------------------------------------------------------

  tick(): void {
    this.buildParts();
    const now = this.timeFn();
    for (const group of this.groups) {
      const active = group.active;
      // Closes the gaps in place: swapping the last blast into one, as the
      // other passes do, would change which of two overlapping blasts is on
      // top.
      let count = 0;
      for (let i = 0; i < active.length; i++) {
        const blast = active[i];
        if (now - blast.startMs < blast.durationMs) active[count++] = blast;
        else if (blast.stamp) this.stamps?.remove(blast.stamp);
      }
      active.length = count;
      group.count = count;
      group.isUploaded = false;
      group.instanceBuf.ensureCapacity(count);
      const data = group.instanceBuf.float32;
      for (let i = 0; i < count; i++) {
        active[i].isOnSheet = false;
        writeBlast(data, i * BLAST_FLOATS, active[i], now);
      }
    }
  }

  /**
   * Uploads Sparkles' new stamps, and draws what it can of this frame's other
   * blasts on the sheet, for draw() to use. Call it between tick() and the
   * frame's own drawing: changing the target halfway through a frame is slow on
   * phones. It leaves the screen as the target. Without it, draw() leaves
   * Sparkles as they were, and draws the others the same, only slower. The zoom
   * also decides how much detail the next blasts get.
   *
   * A picture that is still right stays, as most of them are in most frames.
   */
  drawSheet(cameraMatrix: Float32Array, zoom: number): void {
    this.zoom = zoom;
    this.updateStamps(cameraMatrix);
    const sheet = this.sheet;
    if (!sheet) return;
    this.sheetFrame++;
    if (this.sheetPixels(cameraMatrix, zoom) < MIN_SHEET_PIXELS) return;
    sheet.empty();
    const old: Outdated[] = [];
    const used: Group[] = [];
    let placed = 0;
    for (const group of this.groups) {
      const count = this.placeOnSheet(sheet, group, cameraMatrix, zoom, old);
      if (count > 0) used.push(group);
      placed += count;
    }
    if (old.length === 0) return;
    for (const group of used) this.upload(group);
    // Many are quicker drawn again all at once, with those that were still right.
    if (old.length * 2 > placed)
      sheet.drawOn(undefined, () => {
        for (const group of used) {
          this.use(group, SHEET_SIZE);
          this.drawInstances(group, 0, group.count);
        }
      });
    else
      sheet.drawOn(
        old.map(({ area }) => area),
        () => {
          for (const { group, index } of old) {
            this.use(group, SHEET_SIZE);
            this.drawInstances(group, index, 1);
          }
        },
      );
  }

  private updateStamps(cameraMatrix: Float32Array): void {
    if (!this.stamps) return;
    for (const group of this.groups) {
      const data = group.instanceBuf.float32;
      for (let i = 0; i < group.count; i++) {
        const blast = group.active[i];
        if (blast.stamp && isInView(blast, cameraMatrix))
          this.stamps.update(blast.stamp, data[i * BLAST_FLOATS + AGE_AT]);
      }
    }
  }

  /** How much of the screen the blasts that could be on the sheet cover together. */
  private sheetPixels(m: Float32Array, zoom: number): number {
    let pixels = 0;
    let ofPixels = 0;
    let crowd = 0;
    for (const { name, active, count, instanceBuf } of this.groups) {
      for (let i = 0; i < count; i++) {
        const blast = active[i];
        if (!suitsSheet(blast, zoom) || !isInView(blast, m)) continue;
        const reach = instanceBuf.float32[i * BLAST_FLOATS + REACH_AT];
        const covered = (2 * reach * blast.radius * zoom) ** 2;
        if (cutsCorners(blast.kind)) {
          ofPixels += covered;
          crowd++;
          continue;
        }
        const usual = name === "fireworks" ? FIREWORKS_WEIGHT : 1;
        const own =
          blast.big > 0.5 ? BIG_FIREWORKS_WEIGHTS.get(blast.kind) : undefined;
        pixels += (own ?? usual) * covered;
      }
    }
    return pixels + ofPixels * (crowd < PIXELS_CROWD ? 1 : PIXELS_CROWD_WEIGHT);
  }

  /**
   * Finds areas for a group's blasts and writes them into its instance data. Adds those
   * whose picture isn't there, or not the right one, to `old`. Returns how many got an
   * area.
   */
  private placeOnSheet(
    sheet: BlastSheet,
    group: Group,
    m: Float32Array,
    zoom: number,
    old: Outdated[],
  ): number {
    const data = group.instanceBuf.float32;
    let placed = 0;
    for (let i = 0; i < group.count; i++) {
      const blast = group.active[i];
      if (!suitsSheet(blast, zoom)) continue;
      if (!isInView(blast, m)) {
        // It shows nothing either way: no need to change programs for it.
        blast.isOnSheet = i > 0 && group.active[i - 1].isOnSheet;
        continue;
      }
      // One more than fit, for a pixel right on the square's edge.
      const from = i * BLAST_FLOATS;
      const reach = data[from + REACH_AT] * blast.radius;
      const half = Math.floor(reach / blast.block) + 1;
      const area = sheet.place(2 * half);
      if (area === undefined) continue;
      const at = from + AREA_AT;
      data[at] = area.x + half;
      data[at + 1] = area.y + half;
      data[at + 2] = half;
      data[at + 3] = blast.block;
      blast.isOnSheet = true;
      placed++;

      const step = blastStep({
        kind: blast.kind,
        age: data[from + AGE_AT],
        lite: blast.lite,
        big: blast.big,
        solidPace: data[from + SOLID_PACE_AT],
      });
      const last = blast.drawn;
      // Another blast can have been drawn there in a frame without this one.
      const isRight =
        last?.sheetFrame === this.sheetFrame - 1 &&
        last.step === step &&
        last.area.x === area.x &&
        last.area.y === area.y &&
        last.area.size === area.size;
      blast.drawn = { area, step, sheetFrame: this.sheetFrame };
      if (!isRight) old.push({ group, index: i, area });
    }
    return placed;
  }

  draw(cameraMatrix: Float32Array): void {
    const gl = this.gl;
    for (const group of this.groups) {
      if (group.count === 0) continue;
      this.upload(group);
      // In order, or another blast would be on top where two overlap.
      let first = 0;
      while (first < group.count) {
        const { isOnSheet } = group.active[first];
        let end = first + 1;
        while (end < group.count && group.active[end].isOnSheet === isOnSheet)
          end++;
        if (isOnSheet) this.sheet!.use(cameraMatrix);
        else {
          this.use(group, 0);
          gl.uniformMatrix3fv(group.uCamera, false, cameraMatrix);
        }
        this.drawInstances(group, first, end - first);
        first = end;
      }
    }
  }

  /** Switches to a group's program. sheetSize is 0 to draw on the map. */
  private use(group: Group, sheetSize: number): void {
    const gl = this.gl;
    gl.useProgram(group.program);
    gl.uniform1f(group.uSheet, sheetSize);
    if (group.name === "base") {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.stamps?.texture ?? null);
      // Needed on the sheet too, though no burst is drawn there: with the sheet
      // itself still bound here, WebGL would draw nothing.
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.burstTex);
    }
  }

  private upload(group: Group): void {
    if (group.isUploaded) return;
    group.isUploaded = true;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, group.instanceBuf.buffer);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      group.instanceBuf.float32,
      0,
      group.count * BLAST_FLOATS,
    );
  }

  private drawInstances(group: Group, first: number, count: number): void {
    const { active } = group;
    const end = first + count;
    while (first < end) {
      const shape = shapeOf(active[first]);
      let next = first + 1;
      while (next < end && shapeOf(active[next]) === shape) next++;
      this.drawShapes(group, shape, first, next - first);
      first = next;
    }
  }

  private drawShapes(
    group: Group,
    [corner, corners]: readonly [number, number],
    first: number,
    count: number,
  ): void {
    const gl = this.gl;
    gl.bindVertexArray(group.vao);
    if (group.first !== first) {
      gl.bindBuffer(gl.ARRAY_BUFFER, group.instanceBuf.buffer);
      pointAttribs(gl, first);
      group.first = first;
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, corner, corners, count);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  setTimeFn(fn: () => number): void {
    this.timeFn = fn;
  }

  clear(): void {
    for (const group of this.groups) {
      group.active.length = 0;
      group.count = 0;
    }
    this.rings.length = 0;
    this.stamps?.clear();
  }

  dispose(): void {
    this.isDisposed = true;
    const gl = this.gl;
    for (const group of this.groups) {
      gl.deleteProgram(group.program);
      group.instanceBuf.dispose();
      gl.deleteVertexArray(group.vao);
      gl.deleteBuffer(group.quadVbo);
    }
    this.groups.length = 0;
    for (const { build } of this.parts) build?.dispose();
    this.parts.length = 0;
    this.sheet?.dispose();
    this.sheet = null;
    this.stamps?.dispose();
    this.stamps = null;
    if (this.burstTex !== null) gl.deleteTexture(this.burstTex);
    this.burstTex = null;
  }
}

/** Points the instance attributes at one instance in the bound buffer. */
function pointAttribs(gl: WebGL2RenderingContext, instance: number): void {
  const stride = BLAST_FLOATS * 4;
  let offset = instance * stride;
  BLAST_ATTRIBS.forEach((size, i) => {
    gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, stride, offset);
    offset += size * 4;
  });
}

/** Whether a blast's blocks are wide enough on screen to go through the sheet. */
function suitsSheet({ block, lite }: ActiveBlast, zoom: number): boolean {
  const least = lite ? MIN_SMALL_SHEET_BLOCK : MIN_SHEET_BLOCK;
  return block > 0 && block * zoom >= least;
}

/** Whether any of a blast's square can be on screen. m is the camera's matrix. */
function isInView(blast: ActiveBlast, m: Float32Array): boolean {
  const x = m[0] * (blast.x + 0.5) + m[6];
  const y = m[4] * (blast.y + 0.5) + m[7];
  const edge = 1.01; // a little past the edge of the screen
  return (
    Math.abs(x) - Math.abs(m[0]) * blast.radius < edge &&
    Math.abs(y) - Math.abs(m[4]) * blast.radius < edge
  );
}

/**
 * A style's knobs, made safe: an item can be stored with values the settings don't
 * offer. Implode never has twelve streaks (see withoutTwelve): isDoubled says that the
 * shader draws two for each. For the others, see MAX_BLOOM_PETALS and the limits of
 * Whorl, Shatter and Thunder.
 */
function safeKnobs(
  type: string,
  knobs: ActiveBlast["knobs"],
  bomb: NukeExplosionType,
  isDoubled: boolean,
): ActiveBlast["knobs"] {
  const [first, second, third] = knobs;
  const times = isDoubled ? 2 : 1;
  if (type === "implode")
    return [withoutTwelve(first * times) / times, second, third];
  if (type === "shatter") {
    const { width, depth } = SHATTER_LIMITS;
    return [clamp(first, ...width), clamp(second, ...depth), third];
  }
  if (type === "bloom")
    return [Math.min(first, MAX_BLOOM_PETALS[bomb]), second, third];
  if (type === "spill")
    return [Math.min(first, MAX_SPILL_PEAKS), second, third];
  if (type === "whorl") {
    const { curl, width } = WHORL_LIMITS;
    return [clamp(first, ...curl), clamp(second, ...width), third];
  }
  if (type === "thunder") {
    const { bend, thickness } = THUNDER_LIMITS;
    return [clamp(first, ...bend), clamp(second, ...thickness), third];
  }
  return knobs;
}

/** One ray fewer where there would be twelve: around a disc they look like a black sun. */
const withoutTwelve = (rays: number) => (rays === 12 ? 11 : rays);

/** Block size, dither and how many directions, for all three Pixels styles. */
function pixelsKnobs(
  params: Extract<NukeExplosionRenderParams, { type: PixelsStyle }>,
  solidRadius: number,
  maxDirections: number,
): readonly [number, number, number] {
  const block = Math.max(
    orElse(params.thickness, DEFAULT_THICKNESS),
    MIN_BLOCK,
  );
  // Whole, or there would be part of a direction left over at the side.
  let directions = Math.round(
    clamp(
      orElse(params.density, DEFAULT_DENSITY) / 10,
      MIN_DIRECTIONS,
      maxDirections,
    ),
  );
  // Split has a little over half as many clusters: twelve for 21. For 19 it has
  // eleven, and so it has for 20, unless the graphics card rounds up.
  if (params.type !== "pixelsSplit") directions = withoutTwelve(directions);
  else if (directions === 20 || directions === 21) directions = 19;
  return [
    Math.min(block, biggestBlock(solidRadius)),
    orElse(params.dither, 1),
    directions,
  ];
}

/** How long Impact holds a blast, at what age, and the age it jumps to then. */
function impactOf(
  params: Extract<NukeExplosionRenderParams, { type: NewExplosionStyle }>,
  bomb: NukeExplosionType,
  durationMs: number,
  solidPace: number,
): Pick<ActiveBlast, "holdMs" | "holdAge" | "releaseAge"> {
  const { holdAge } = BLAST_STYLES[params.type];
  if (holdAge === undefined) return { holdMs: 0, holdAge: 0, releaseAge: 0 };
  const hold = "hold" in params ? orElse(params.hold, 0) : 0;
  const longest = durationMs * MAX_HOLD;
  const holdMs = clamp(hold, 0, longest);
  const size = bomb === "mirvWarhead" ? "warhead" : "big";
  // The longest a short blast can hold counts as a full hold.
  const strength = Math.min(holdMs / Math.min(FULL_HOLD_MS[size], longest), 1);
  const release = Math.min(RELEASE_AGE[size], MAX_SOLID_SKIP / solidPace);
  const jump = Math.max(release - holdAge, 0) * strength;
  return { holdMs, holdAge, releaseAge: holdAge + jump };
}

/**
 * How far through its pictures a blast is, 0 to 1. Impact stops it at holdAge
 * for a while. It then jumps to releaseAge and plays from there to the end, which
 * comes on time.
 */
function ageAt(blast: ActiveBlast, elapsedMs: number): number {
  const { durationMs, holdMs, holdAge, releaseAge } = blast;
  const heldFor = elapsedMs - holdAge * durationMs;
  if (holdMs === 0 || heldFor <= 0) return elapsedMs / durationMs;
  if (heldFor <= holdMs) return holdAge;
  const leftMs = (1 - holdAge) * durationMs - holdMs;
  return releaseAge + ((1 - releaseAge) * (heldFor - holdMs)) / leftMs;
}

function writeBlast(
  data: Float32Array,
  at: number,
  blast: ActiveBlast,
  now: number,
): void {
  const elapsedMs = now - blast.startMs;
  const { stillAge } = blast;
  const isStill = stillAge !== undefined;
  const age = stillAge ?? ageAt(blast, elapsedMs);
  data[at] = blast.x;
  data[at + 1] = blast.y;
  data[at + 2] = blast.radius;
  data[at + AGE_AT] = age;
  data[at + 4] = blast.seed;
  data[at + 5] = blast.lite;
  data[at + 6] = blast.pixelSize;
  // A still picture stays clear for a while, and is gone at the usual time.
  data[at + 7] = isStill
    ? 1 - clamp(elapsedMs / blast.durationMs, 0, 1) ** 2
    : blast.isFading
      ? smoothstep(0, 0.055, age) * (1 - smoothstep(0.92, 1, age))
      : 1;
  data[at + 8] = blast.knobs[0];
  data[at + 9] = blast.knobs[1];
  data[at + 10] = blast.knobs[2];
  data[at + 11] = blast.solidRadius;
  // Counted from the age as the shader gets it, so that both are at the same step.
  data[at + SOLID_PACE_AT] =
    blast.kind === BLAST_STYLES.shockwaveRing.kind
      ? ringSpread(
          Math.floor(Math.fround(data[at + AGE_AT] * RING_STEPS)),
          blast.ringRadius,
          blast.solidRadius,
          blast.big === 1,
        )
      : blast.solidPace;
  data[at + 13] = blast.kind;
  data[at + 14] = blast.big;
  data[at + 15] = blast.plain;
  cycleInks(
    blast.inks,
    blast.transitionSpeed,
    isStill ? 0 : elapsedMs / 1000,
    data,
    at + INKS_AT,
  );
  data.fill(0, at + AREA_AT, at + REACH_AT);
  // From the numbers as the shader gets them, so that both are at the same step.
  const moving = {
    kind: blast.kind,
    age: data[at + AGE_AT],
    radius: blast.radius,
    solidRadius: blast.solidRadius,
    solidPace: data[at + SOLID_PACE_AT],
    knobs: blast.knobs,
    pixelSize: blast.pixelSize,
    lite: blast.lite,
    big: blast.big,
  };
  data[at + REACH_AT] = blastReach(moving);
  data[at + CUT_AT] = blastCut(moving, data[at + REACH_AT]);
  data[at + HOLE_AT] = blastHole(moving, data[at + REACH_AT]);
}
