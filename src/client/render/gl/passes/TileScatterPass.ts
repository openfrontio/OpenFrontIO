/**
 * TileScatterPass — GPU-side scatter writes into a R16UI tile texture, or one
 * with two channels (RG16UI).
 *
 * Replaces per-frame texSubImage2D bbox uploads with a single small attribute
 * buffer upload + one POINTS draw call into an FBO bound to tileTex. Constant
 * cost in the number of dirty tiles regardless of their spatial distribution —
 * unlike row-range uploads, which scale with the bounding box of dirty rows.
 *
 * Per-patch CPU cost is ~12 bytes (3 floats: x, y, state), or 16 with two
 * channels. Per draw call cost
 * is fixed regardless of patch count.
 */

import { createProgram } from "../utils/GlUtils";

import fragSrc from "../shaders/map-overlay/tile-scatter.frag.glsl?raw";
import vertSrc from "../shaders/map-overlay/tile-scatter.vert.glsl?raw";

const INITIAL_CAPACITY = 4096;

export class TileScatterPass {
  private gl: WebGL2RenderingContext;
  private mapW: number;
  private mapH: number;
  private target: WebGLTexture;

  private readonly program: WebGLProgram;
  private readonly ownsProgram: boolean;
  private uMapSize: WebGLUniformLocation;

  private fbo: WebGLFramebuffer;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;

  private readonly floatsPerPatch: number;
  /** CPU-side patch buffer: [x, y, state, x, y, state, …]. */
  private patchData: Float32Array;
  private patchCount = 0;
  private patchCapacity = INITIAL_CAPACITY;
  /** GPU buffer byte capacity — grown via bufferData when exceeded. */
  private gpuCapacityBytes = 0;

  /**
   * With `shared` it uses the program of that pass, which has to outlive it. So a second
   * one can be made in the middle of a match: nothing waits for the driver or throws.
   */
  constructor(
    gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    tileTex: WebGLTexture,
    channels: 1 | 2 = 1,
    shared?: TileScatterPass,
  ) {
    this.gl = gl;
    this.mapW = mapW;
    this.mapH = mapH;
    this.target = tileTex;
    this.floatsPerPatch = 2 + channels;

    this.ownsProgram = shared === undefined;
    this.program =
      shared?.program ?? createProgram(gl, vertSrc, fragSrc, "TileScatterPass");
    this.uMapSize =
      shared?.uMapSize ?? gl.getUniformLocation(this.program, "uMapSize")!;

    // The texture is attached for each draw, see attach().
    this.fbo = gl.createFramebuffer()!;

    this.vbo = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const stride = this.floatsPerPatch * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, channels, gl.FLOAT, false, stride, 8);
    gl.bindVertexArray(null);

    this.patchData = new Float32Array(INITIAL_CAPACITY * this.floatsPerPatch);
  }

  /** Queue one tile patch. `second` is for the second channel, if there is one. */
  push(x: number, y: number, state: number, second = 0): void {
    if (this.patchCount >= this.patchCapacity) this.grow();
    const p = this.patchCount * this.floatsPerPatch;
    this.patchData[p] = x;
    this.patchData[p + 1] = y;
    this.patchData[p + 2] = state;
    if (this.floatsPerPatch > 3) this.patchData[p + 3] = second;
    this.patchCount++;
  }

  get count(): number {
    return this.patchCount;
  }

  /** Drop any pending patches without writing (used on seek / full upload). */
  clear(): void {
    this.patchCount = 0;
  }

  /**
   * Write to another texture from now on, of the same width, and copy the first `rows` of
   * the one until now into it. Patches that wait go to the new one.
   */
  moveTo(tex: WebGLTexture, height: number, rows: number): void {
    const gl = this.gl;
    this.attach(this.target);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.mapW, rows);
    this.detach();
    this.target = tex;
    this.mapH = height;
  }

  /** Set the whole texture to 0. Patches that wait come after it. */
  wipe(): void {
    const gl = this.gl;
    this.attach(this.target);
    gl.clearBufferuiv(gl.COLOR, 0, [0, 0, 0, 0]);
    this.detach();
  }

  /** Upload patches and run the scatter draw. Resets the queue. */
  flush(): void {
    if (this.patchCount === 0) return;
    const gl = this.gl;

    const floats = this.patchCount * this.floatsPerPatch;
    const byteCount = floats * 4;
    const view = this.patchData.subarray(0, floats);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    if (byteCount > this.gpuCapacityBytes) {
      gl.bufferData(gl.ARRAY_BUFFER, view, gl.STREAM_DRAW);
      this.gpuCapacityBytes = byteCount;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, view);
    }

    this.attach(this.target);
    gl.viewport(0, 0, this.mapW, this.mapH);
    gl.disable(gl.BLEND);

    gl.useProgram(this.program);
    gl.uniform2f(this.uMapSize, this.mapW, this.mapH);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.POINTS, 0, this.patchCount);

    this.detach();
    this.patchCount = 0;
  }

  /**
   * Attach the texture for one draw only. On ANGLE's Metal backend (Macs),
   * a full texSubImage2D into a texture the GPU is still using (a replay
   * seek during playback) can give it new storage, and an FBO that kept it
   * attached goes on drawing into the old one: every later write is lost.
   */
  private attach(tex: WebGLTexture | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    );
  }

  private detach(): void {
    this.attach(null);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  dispose(): void {
    const gl = this.gl;
    if (this.ownsProgram) gl.deleteProgram(this.program);
    gl.deleteFramebuffer(this.fbo);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
  }

  private grow(): void {
    const newCapacity = this.patchCapacity * 2;
    const newBuf = new Float32Array(newCapacity * this.floatsPerPatch);
    newBuf.set(this.patchData);
    this.patchData = newBuf;
    this.patchCapacity = newCapacity;
  }
}
