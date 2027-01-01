/**
 * WebGL2 utility functions: shader compilation, texture creation, VAO helpers.
 */

/**
 * Thrown when the WebGL context died while we were building GPU resources —
 * a GPU-process crash, a driver reset, or the browser reclaiming a context
 * under memory pressure.
 *
 * This is NOT a shader bug, and it is easy to mistake for one: on a lost
 * context every query returns null rather than failing loudly, so
 * `getShaderParameter(COMPILE_STATUS)` / `getProgramParameter(LINK_STATUS)`
 * read as "failed" and `getShaderInfoLog` / `getProgramInfoLog` return null.
 * A naive check reports a compile/link error with an empty info log, which
 * sends everyone hunting for a GLSL problem that doesn't exist.
 *
 * `phase` is the step we were on when the loss surfaced; it says nothing
 * about which shader is at fault, only where the context gave out.
 */
export class GLContextLostError extends Error {
  constructor(readonly phase: "compile" | "link" | "texture") {
    const work = phase === "texture" ? "texture creation" : `shader ${phase}`;
    super(
      `WebGL context lost during ${work}. The GPU process crashed, ` +
        `reset, or ran out of memory — this is not a shader error.`,
    );
    this.name = "GLContextLostError";
  }
}

/**
 * Read the unmasked GPU renderer string, or "unknown" if the driver hides it.
 * A GPU model is not personal data, and it is the first thing needed to act on
 * a driver-specific shader failure.
 */
export function readRenderer(gl: WebGL2RenderingContext): string {
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "unknown";
}

/**
 * Format a compile/link failure. Distinguishes a real GLSL failure (info log,
 * plus the GL error code when the driver gives us no log) from a dead context.
 *
 * `name` identifies the program (the pass that built it) and the renderer
 * string identifies the GPU. Without both, a driver that fails with an empty
 * log leaves telemetry with nothing to say which of ~45 programs broke where.
 */
function glFailure(
  gl: WebGL2RenderingContext,
  phase: "compile" | "link",
  log: string | null,
  name: string,
): Error {
  if (gl.isContextLost()) return new GLContextLostError(phase);
  // Some drivers link-fail with no log at all. The error code is then the only
  // hint we get, so keep it in the message rather than reporting an empty one.
  // Read it before anything else issues GL calls.
  const detail = log
    ? `\n${log}`
    : ` (no info log, glGetError=${gl.getError()})`;
  const label = phase === "compile" ? "Shader compile" : "Program link";
  return new Error(
    `${label} error [${name}, GPU: ${readRenderer(gl)}]:${detail}`,
  );
}

/**
 * @param name Identifies the program in a compile/link error, e.g. the pass's
 *   class name (`"UnitPass"`), or `"Pass.field"` when a pass builds several.
 */
export function createProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
  name: string,
): WebGLProgram {
  return ProgramBuild.start(gl, vertSrc, fragSrc, name).finish();
}

/**
 * A program that is built without holding up the page. start() hands it to the
 * driver. Any question about it, and using it, makes the page wait until the driver
 * is done: look whether isDone() first.
 */
export class ProgramBuild {
  private constructor(
    private gl: WebGL2RenderingContext,
    private program: WebGLProgram,
    private shaders: readonly [WebGLShader, string][],
    private name: string,
  ) {}

  /** The parameters are those of createProgram. */
  static start(
    gl: WebGL2RenderingContext,
    vertSrc: string,
    fragSrc: string,
    name: string,
  ): ProgramBuild {
    if (gl.isContextLost()) throw new GLContextLostError("compile");
    const program = gl.createProgram()!;
    const compile = (
      type: number,
      source: string,
      label: string,
    ): [WebGLShader, string] => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return [shader, label];
    };
    const shaders = [
      compile(gl.VERTEX_SHADER, vertSrc, `${name} vertex`),
      compile(gl.FRAGMENT_SHADER, fragSrc, `${name} fragment`),
    ];
    gl.linkProgram(program);
    return new ProgramBuild(gl, program, shaders, name);
  }

  /** Whether finish() won't have to wait, or undefined if the browser can't tell. */
  isDone(): boolean | undefined {
    const gl = this.gl;
    const ext = gl.getExtension("KHR_parallel_shader_compile");
    if (!ext) return undefined;
    return gl.getProgramParameter(
      this.program,
      ext.COMPLETION_STATUS_KHR,
    ) as boolean;
  }

  /** The program. Throws what createProgram would when it failed. */
  finish(): WebGLProgram {
    const gl = this.gl;
    if (gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      for (const [shader] of this.shaders) gl.deleteShader(shader);
      return this.program;
    }
    const broken = this.shaders.find(
      ([shader]) => !gl.getShaderParameter(shader, gl.COMPILE_STATUS),
    );
    const error = broken
      ? glFailure(gl, "compile", gl.getShaderInfoLog(broken[0]), broken[1])
      : glFailure(gl, "link", gl.getProgramInfoLog(this.program), this.name);
    this.dispose();
    throw error;
  }

  /** Gives it up. */
  dispose(): void {
    for (const [shader] of this.shaders) this.gl.deleteShader(shader);
    this.gl.deleteProgram(this.program);
  }
}

export interface TextureOpts {
  width: number;
  height: number;
  internalFormat: number;
  format: number;
  type: number;
  data: ArrayBufferView | null;
  filter?: number;
  wrap?: number;
}

export function createTexture2D(
  gl: WebGL2RenderingContext,
  opts: TextureOpts,
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    opts.filter ?? gl.NEAREST,
  );
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MAG_FILTER,
    opts.filter ?? gl.NEAREST,
  );
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_WRAP_S,
    opts.wrap ?? gl.CLAMP_TO_EDGE,
  );
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_WRAP_T,
    opts.wrap ?? gl.CLAMP_TO_EDGE,
  );
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    opts.internalFormat,
    opts.width,
    opts.height,
    0,
    opts.format,
    opts.type,
    opts.data,
  );
  return tex;
}

/**
 * Create a VAO with a quad covering [0,0]→[mapWidth, mapHeight] in world coords.
 * Two triangles, positions only. Attribute location 0.
 */
/**
 * Create a VAO with a [0,1]² fullscreen quad. Two triangles, positions only.
 * Attribute location 0. Used for post-process passes (blur, composite, etc.).
 */
export function createFullscreenQuad(
  gl: WebGL2RenderingContext,
): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const buf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.bindVertexArray(null);
  return vao;
}

/**
 * Inject `#define` constants into a GLSL shader source string.
 * Inserts definitions immediately after the `#version` line.
 *
 * Usage:
 *   shaderSrc(blurFrag, { PALETTE_SIZE: 4096 })
 *   // → "#version 300 es\n#define PALETTE_SIZE 4096\n..."
 */
export function shaderSrc(
  source: string,
  defines: Record<string, number>,
): string {
  const defs = Object.entries(defines)
    .map(([k, v]) => `#define ${k} ${v}`)
    .join("\n");
  return source.replace("#version 300 es", `#version 300 es\n${defs}`);
}

export interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

/**
 * Bind a render target FBO, set viewport, clear, run draw callback, then
 * restore the default framebuffer. Returns the target texture for chaining.
 */
export function toTarget(
  gl: WebGL2RenderingContext,
  target: RenderTarget,
  draw: () => void,
): WebGLTexture {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.viewport(0, 0, target.w, target.h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  draw();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return target.tex;
}

/**
 * Bind the screen (default framebuffer), set viewport, run draw callback.
 */
export function toScreen(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  draw: () => void,
): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  draw();
}

/**
 * Create an RGBA8 render target (texture + FBO), LINEAR-filtered and clamped.
 * For offscreen passes that ping-pong (blur, bloom).
 */
export function createRenderTarget(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
): RenderTarget {
  const tex = createTexture2D(gl, {
    width: w,
    height: h,
    internalFormat: gl.RGBA8,
    format: gl.RGBA,
    type: gl.UNSIGNED_BYTE,
    data: null,
    filter: gl.LINEAR,
  });
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h };
}

export function createMapQuad(
  gl: WebGL2RenderingContext,
  mapWidth: number,
  mapHeight: number,
): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);

  const positions = new Float32Array([
    0,
    0,
    mapWidth,
    0,
    0,
    mapHeight,
    0,
    mapHeight,
    mapWidth,
    0,
    mapWidth,
    mapHeight,
  ]);

  const buf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.bindVertexArray(null);
  return vao;
}
