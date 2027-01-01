/**
 * What the blast pass tests share: a WebGL context that records what is built,
 * uploaded and drawn, and an atlas image that loads when told to.
 */

import type { NukeExplosionType } from "@openfront/shared/CosmeticSchemas";
import {
  isNewExplosionStyle,
  type NewExplosionStyle,
} from "@openfront/shared/EffectSettings";
import { vi } from "vitest";
import type { FxBlastPass } from "../../../../src/client/render/gl/passes/fx-pass/FxBlastPass";
import type { NukeExplosionRenderParams } from "../../../../src/client/render/types";

/** Stands in for the shapes group's shader. */
export const STAND_IN_SHAPES = "void main() { paint(0); } // shapes";

/** Floats per blast. */
export const BLAST_FLOATS = 35;

export const BOIL: Extract<NukeExplosionRenderParams, { knobs: unknown }> = {
  type: "boil",
  colors: [
    [1, 1, 0],
    [1, 0.5, 0],
    [0.5, 0, 0],
    [0.25, 0, 0],
  ],
  maxRadius: 30,
  speed: 60, // 60 tiles wide: one second
  transitionSpeed: 0,
  knobs: [8, 1.5, 1.25],
  pixelSize: 2,
};

export const SHOCKWAVE: Extract<
  NukeExplosionRenderParams,
  { type: "shockwaveRing" }
> = {
  type: "shockwaveRing",
  colors: BOIL.colors,
  maxRadius: 105,
  speed: 140,
  thickness: 4,
  transitionSpeed: 0,
};

export const SPARKLES: Extract<
  NukeExplosionRenderParams,
  { type: "sparklesStars" }
> = {
  type: "sparklesStars",
  colors: BOIL.colors,
  maxRadius: 105,
  speed: 140,
  transitionSpeed: 0,
  density: 72,
  starArm: 5,
};

/** The other styles with settings like Shockwave's. */
export const PIXELS = {
  ...SHOCKWAVE,
  type: "pixelsSlam",
  density: 300,
} satisfies NukeExplosionRenderParams;
export const PIXELS_SPLIT = {
  ...PIXELS,
  type: "pixelsSplit",
} satisfies NukeExplosionRenderParams;
export const PIXELS_SURGE = {
  ...PIXELS,
  type: "pixelsSurge",
} satisfies NukeExplosionRenderParams;

/** The styles that were on sale before, which keep their old drawing. */
export const OLD_STYLES = [
  { ...SHOCKWAVE, type: "shockwave" },
  { ...SHOCKWAVE, type: "sparkles", density: 300 },
  { ...PIXELS, type: "embers" },
] satisfies NukeExplosionRenderParams[];

/** One instance as the shader receives it. */
export function readBlast(floats: Float32Array, index = 0) {
  const f = floats.subarray(index * BLAST_FLOATS, (index + 1) * BLAST_FLOATS);
  return {
    x: f[0],
    y: f[1],
    radius: f[2],
    age: f[3],
    seed: f[4],
    lite: f[5],
    pixelSize: f[6],
    fade: f[7],
    knobs: [...f.subarray(8, 11)],
    solidRadius: f[11],
    solidPace: f[12],
    kind: f[13],
    big: f[14],
    plain: f[15],
    inks: [16, 19, 22, 25].map((at) => [...f.subarray(at, at + 3)]),
    /** Middle x, y and half its width in the sheet, and a block's size. */
    area: [...f.subarray(28, 32)],
    /** How much of its radius its square takes up now. */
    reach: f[32],
    /** Where the corners of that square are cut off, or 1 if they aren't. */
    cut: f[33],
    /** How much of that square's width the hole in it takes up. */
    hole: f[34],
  };
}

/** A draw call and the state it was made in. */
export interface Draw {
  /** The fragment shader. */
  shader: string;
  /** The framebuffer, or null for the screen. */
  target: object | null;
  viewport: number[];
  blend: boolean;
  /** The first instance and how many. */
  first: number;
  count: number;
  /** The first corner of the shape and how many it has. */
  corners: number[];
  /** The program's uniforms that are single numbers, by name. */
  uniforms: Record<string, number>;
  /** The program's camera, if it was ever given one. */
  camera: number[] | undefined;
  /** What is bound to the texture units. */
  textures: (object | null)[];
}

const NO_ERROR = 0;
const SCISSOR_TEST = 2;
const COMPLETION_STATUS_KHR = 0x91b1;

export interface AttribPointer {
  location: number;
  size: number;
  stride: number;
  offset: number;
}

export function fakeBlastGl() {
  const sources = new Map<object, string>();
  /** The shaders of each program. */
  const shaders = new Map<object, object[]>();
  /** The programs the driver is still working on. */
  const unfinished = new Set<object>();
  /** Something that a real browser would hold up the page for. */
  const waitFor = (what: string, of: object) => {
    if (unfinished.delete(of)) state.waits.push(what);
  };
  /** The same for a question the driver only answers once all of them are done. */
  const waitForAll = (what: string) => {
    if (unfinished.size > 0) state.waits.push(what);
    unfinished.clear();
  };
  const uniforms = new Map<object, Record<string, number>>();
  const cameras = new Map<object, number[]>();
  /** The first instance each vertex array starts at. */
  const firsts = new Map<object | null, number>();
  let program: object = {};
  let vao: object | null = null;
  /** The texture bound to each unit. */
  const textures = new Map<number, object | null>();
  let unit = 0;
  /** What each framebuffer draws on. */
  const attached = new Map<object | null, object>();
  const state = {
    /** Every call made, by name. */
    calls: [] as string[],
    /** Objects created and not deleted yet. */
    live: new Set<object>(),
    /** The context died: every query fails. */
    lost: false,
    /** Which shaders won't compile, by a piece of their source. */
    broken: undefined as string | undefined,
    /** Whether the browser can say that a program is done. */
    hasParallel: true,
    /** Whether the driver takes its time: finish() ends that. */
    isSlow: false,
    /** What was asked of, or done with, a program the driver wasn't done with. */
    waits: [] as string[],
    /** With a piece of a shader's source, only for the programs with that one. */
    finish: (piece = "") => {
      for (const one of unfinished)
        if (sources.get(one)!.includes(piece)) unfinished.delete(one);
    },
    /** The floats of each bufferSubData call, in order. */
    uploads: [] as Float32Array[],
    /** Each texSubImage2D call: where, and a copy of the bytes. */
    pictures: [] as {
      x: number;
      y: number;
      width: number;
      height: number;
      data: Uint8Array;
    }[],
    /** There is no memory for another texture. */
    isFull: false,
    /** What getError() has yet to report. */
    errors: [] as number[],
    /** The instance count of each draw call, in order. */
    draws: [] as number[],
    /** The same draw calls with all there is to know about them. */
    details: [] as Draw[],
    /** What is bound and switched on now. */
    target: null as object | null,
    viewport: [0, 0, 800, 600],
    blend: true,
    /** The part that can be drawn on, if not all of it. */
    scissor: undefined as number[] | undefined,
    /** What was wiped: x, y, width and height, or all of it. */
    wiped: [] as (number[] | "all")[],
    /** Whether a framebuffer turns out usable. */
    isComplete: true,
    /** The canvas. */
    size: [800, 600],
    pointers: [] as AttribPointer[],
    divisors: new Map<number, number>(),
  };

  const compiles = (shader: object) =>
    !state.lost &&
    (state.broken === undefined ||
      !sources.get(shader)!.includes(state.broken));
  const create = () => {
    const made = {};
    state.live.add(made);
    return made;
  };
  const free = (made: object) => {
    state.live.delete(made);
  };
  const methods: Record<string, (...args: never[]) => unknown> = {
    createShader: create,
    createProgram: create,
    createBuffer: create,
    createVertexArray: create,
    createTexture: create,
    createFramebuffer: create,
    deleteFramebuffer: free,
    checkFramebufferStatus: () => {
      waitForAll("checkFramebufferStatus");
      return state.isComplete ? 1 : 2;
    },
    bindFramebuffer: (_target: number, framebuffer: object | null) => {
      state.target = framebuffer;
    },
    activeTexture: (chosen: number) => {
      unit = chosen;
    },
    bindTexture: (_target: number, bound: object | null) => {
      textures.set(unit, bound);
    },
    texSubImage2D: (
      _target: number,
      _level: number,
      x: number,
      y: number,
      width: number,
      height: number,
      _format: number,
      _type: number,
      data: Uint8Array,
    ) => {
      state.pictures.push({
        ...{ x, y, width, height },
        data: data.slice(0, width * height),
      });
    },
    texImage2D: () => {
      if (state.isFull) state.errors.push(1);
    },
    getError: () => {
      waitForAll("getError");
      return state.errors.shift() ?? NO_ERROR;
    },
    framebufferTexture2D: (
      _target: number,
      _attachment: number,
      _kind: number,
      to: object,
    ) => {
      attached.set(state.target, to);
    },
    viewport: (...box: number[]) => {
      state.viewport = box;
    },
    // Blending and the scissor are all that the blast pass switches.
    enable: (what: number) => {
      if (what === SCISSOR_TEST) state.scissor ??= [];
      else state.blend = true;
    },
    disable: (what: number) => {
      if (what === SCISSOR_TEST) state.scissor = undefined;
      else state.blend = false;
    },
    scissor: (...box: number[]) => {
      state.scissor = box;
    },
    clear: () => {
      state.wiped.push(state.scissor ?? "all");
    },
    isEnabled: () => state.blend,
    // The fragment shader comes last.
    attachShader: (to: object, shader: object) => {
      sources.set(to, sources.get(shader)!);
      shaders.set(to, [...(shaders.get(to) ?? []), shader]);
    },
    linkProgram: (linked: object) => {
      if (state.isSlow) unfinished.add(linked);
    },
    useProgram: (used: object) => {
      waitFor("useProgram", used);
      program = used;
    },
    bindVertexArray: (bound: object | null) => {
      vao = bound;
    },
    uniform1f: (at: { program: object; name: string }, value: number) => {
      if (at.program !== program) throw new Error("another program's uniform");
      uniforms.set(program, { ...uniforms.get(program), [at.name]: value });
    },
    uniformMatrix3fv: (
      at: { program: object },
      _transpose: boolean,
      matrix: Float32Array,
    ) => {
      cameras.set(at.program, [...matrix]);
    },
    deleteShader: free,
    deleteProgram: free,
    deleteBuffer: free,
    deleteVertexArray: free,
    deleteTexture: free,
    shaderSource: (shader: object, source: string) => {
      sources.set(shader, source);
    },
    getShaderParameter: (shader: object) => compiles(shader),
    getProgramParameter: (of: object, asked: number) => {
      if (asked === COMPLETION_STATUS_KHR)
        return state.lost || !unfinished.has(of);
      waitFor("getProgramParameter", of);
      return shaders.get(of)!.every(compiles);
    },
    isContextLost: () => state.lost,
    getShaderInfoLog: () => (state.lost ? null : "bad shader"),
    getExtension: (name: string) =>
      name === "KHR_parallel_shader_compile" && state.hasParallel
        ? { COMPLETION_STATUS_KHR }
        : null,
    getUniformLocation: (of: object, name: string) => {
      waitFor("getUniformLocation", of);
      return { program: of, name };
    },
    vertexAttribPointer: (
      location: number,
      size: number,
      _type: number,
      _normalized: boolean,
      stride: number,
      offset: number,
    ) => {
      state.pointers.push({ location, size, stride, offset });
      if (location === 1) firsts.set(vao, offset / stride);
    },
    vertexAttribDivisor: (location: number, divisor: number) => {
      state.divisors.set(location, divisor);
    },
    bufferSubData: (
      _target: number,
      _offset: number,
      data: Float32Array,
      start: number,
      length: number,
    ) => {
      state.uploads.push(data.slice(start, start + length));
    },
    drawArraysInstanced: (
      _mode: number,
      firstCorner: number,
      corners: number,
      instances: number,
    ) => {
      const shader = sources.get(program)!;
      const drawnOn = attached.get(state.target);
      // WebGL then draws nothing, and only getError() tells.
      if (
        shader.includes("sampler2D") &&
        drawnOn !== undefined &&
        [...textures.values()].includes(drawnOn)
      )
        throw new Error("reads the texture it draws on");
      state.draws.push(instances);
      state.details.push({
        shader,
        target: state.target,
        viewport: state.viewport,
        blend: state.blend,
        first: firsts.get(vao)!,
        count: instances,
        corners: [firstCorner, corners],
        uniforms: uniforms.get(program) ?? {},
        camera: cameras.get(program),
        textures: [...textures.values()],
      });
    },
  };

  const gl = new Proxy({} as Record<string, unknown>, {
    get(replaced, name) {
      const key = String(name);
      if (key in replaced) return replaced[key];
      if (key === "drawingBufferWidth") return state.size[0];
      if (key === "drawingBufferHeight") return state.size[1];
      if (key === "NO_ERROR") return NO_ERROR;
      if (key === "SCISSOR_TEST") return SCISSOR_TEST;
      if (/^TEXTURE\d$/.test(key)) return Number(key.slice(7));
      if (/^[A-Z0-9_]+$/.test(key)) return 1;
      return (...args: never[]) => {
        state.calls.push(key);
        return methods[key]?.(...args);
      };
    },
  }) as unknown as WebGL2RenderingContext;

  return { gl, state };
}

/**
 * Gets a style ready, as a match does while it loads. The burst's picture comes with
 * PendingImage.finish().
 */
export function getReady(
  pass: FxBlastPass,
  type: NewExplosionStyle,
  bomb: NukeExplosionType,
): void {
  pass.prepare(type, bomb);
  if (!pass.isPending(type, bomb)) return;
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  for (let frame = 0; frame < FRAMES_TO_PREPARE; frame++) {
    now += 17;
    pass.tick();
  }
  clock.mockRestore();
}

/** Starts a blast as push() does, once its style is ready. */
export function pushReady(
  pass: FxBlastPass,
  ...blast: Parameters<FxBlastPass["push"]>
): boolean {
  const [, , bomb, , , params] = blast;
  if (isNewExplosionStyle(params)) getReady(pass, params.type, bomb);
  return pass.push(...blast);
}
/** More than enough to get any style ready when the driver is quick. */
export const FRAMES_TO_PREPARE = 60;

/** Replaces Image; each picture waits until finish() says how it went. */
export class PendingImage {
  static waiting: { src: string; finish: (ok: boolean) => void }[] = [];
  crossOrigin = "";
  src = "";
  decode(): Promise<void> {
    return new Promise((resolve, reject) => {
      PendingImage.waiting.push({
        src: this.src,
        finish: (ok) => (ok ? resolve() : reject(new Error("image failed"))),
      });
    });
  }
  static async finish(ok = true): Promise<void> {
    for (const image of PendingImage.waiting.splice(0)) image.finish(ok);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
