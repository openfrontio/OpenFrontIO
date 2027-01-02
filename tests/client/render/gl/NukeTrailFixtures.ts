/** A WebGL context for the tests of the nuke trails that records what they draw. */

export interface TrailDraw {
  target: object | null;
  program: object | null;
  /** The textures it can read, by their unit. */
  units: readonly unknown[];
  /** How many vertices, or how many things when it draws the same one many times. */
  count: number;
  /** Where on the target it draws: x, y, width and height. */
  viewport: readonly number[];
  isBlending: boolean;
  /** What was last put in a vertex buffer. */
  data: Float32Array | Uint8Array | Int32Array;
}

/** What bufferSubData put over the start of a buffer. */
const over = (old: TrailDraw["data"], from: TrailDraw["data"]) => {
  if (from.length >= old.length) return from.slice();
  const data = old.slice();
  data.set(from);
  return data;
};

export function fakeTrailGl() {
  /** The rows of the table for the lines, by slot. */
  const heads = new Map<number, Float32Array>();
  const state = {
    /** The row of the table for a path's line, as it is now. */
    rowOf: (slot: number): Float32Array => heads.get(slot)!,
    draws: [] as TrailDraw[],
    /** The floats of each texSubImage2D call. */
    rows: [] as Float32Array[],
    /** What each of those calls changed: the texture, its first row and how many. */
    uploads: [] as { texture: unknown; first: number; rows: number }[],
    /** Textures made, by their size. */
    textures: [] as string[],
    /** Everything that was made and not deleted. */
    live: new Set<object>(),
    programs: 0,
    /** How often a picture of whole numbers was set to 0. */
    wipes: 0,
    lost: false,
    isDone: true,
    compiles: true,
    isComplete: true,
  };
  let target: object | null = null;
  let program: object | null = null;
  let unit = 0;
  const units: unknown[] = [];
  let data: TrailDraw["data"] = new Float32Array(0);
  let viewport: readonly number[] = [0, 0, 800, 600];
  let isBlending = true;
  const draw = (count: number) => {
    const where = { target, program, units: [...units], viewport, isBlending };
    state.draws.push({ ...where, count, data });
  };
  const methods: Record<string, (...args: never[]) => unknown> = {
    createProgram: () => {
      state.programs++;
      const made = {};
      state.live.add(made);
      return made;
    },
    getProgramParameter: (_program: object, what: string) =>
      what === "COMPLETION_STATUS_KHR"
        ? state.isDone || state.lost
        : state.compiles && !state.lost,
    getShaderParameter: () => state.compiles && !state.lost,
    getShaderInfoLog: () => (state.lost ? null : "bad shader"),
    getExtension: () => ({ COMPLETION_STATUS_KHR: "COMPLETION_STATUS_KHR" }),
    getUniformLocation: (_program: object, name: string) => ({ name }),
    isContextLost: () => state.lost,
    isEnabled: (what: string) => what !== "BLEND" || isBlending,
    enable: (what: string) => {
      if (what === "BLEND") isBlending = true;
    },
    disable: (what: string) => {
      if (what === "BLEND") isBlending = false;
    },
    viewport: (...box: number[]) => {
      viewport = box;
    },
    checkFramebufferStatus: () =>
      state.isComplete ? "FRAMEBUFFER_COMPLETE" : "?",
    bindFramebuffer: (_: string, framebuffer: object | null) => {
      target = framebuffer;
    },
    texImage2D: (...args: unknown[]) => {
      state.textures.push(`${args[3]}x${args[4]}`);
    },
    activeTexture: (name: string) => {
      unit = Number(name.slice("TEXTURE".length));
    },
    bindTexture: (_: string, texture: unknown) => {
      units[unit] = texture;
    },
    useProgram: (used: object | null) => {
      program = used;
    },
    texSubImage2D: (...args: unknown[]) => {
      const [, , , first, texels, rows] = args as number[];
      state.uploads.push({ texture: units[unit], first, rows });
      const data = (args[8] as Float32Array).slice();
      state.rows.push(data);
      if (texels !== 9) return;
      for (let i = 0; i < rows; i++) {
        heads.set(first + i, data.subarray(i * 36, (i + 1) * 36));
      }
    },
    bufferData: (_: string, from: TrailDraw["data"]) => {
      data = from.slice();
    },
    bufferSubData: (_: string, _at: number, from: TrailDraw["data"]) => {
      data = over(data, from);
    },
    getParameter: () => 8192,
    getError: () => "NO_ERROR",
    clearBufferuiv: () => {
      state.wipes++;
    },
    drawArrays: (_mode: string, _first: number, count: number) => draw(count),
    drawArraysInstanced: (
      _mode: string,
      _first: number,
      _vertices: number,
      count: number,
    ) => draw(count),
  };
  const gl = new Proxy(
    {},
    {
      get: (_, name: string) => {
        if (name === "drawingBufferWidth") return 800;
        if (name === "drawingBufferHeight") return 600;
        if (name === name.toUpperCase()) return name; // a constant
        if (methods[name]) return methods[name];
        if (name.startsWith("create")) {
          return () => {
            if (state.lost) return null;
            const made = {};
            state.live.add(made);
            return made;
          };
        }
        if (name.startsWith("delete")) {
          return (made: object) => state.live.delete(made);
        }
        return () => undefined;
      },
    },
  ) as unknown as WebGL2RenderingContext;
  return { gl, state };
}
