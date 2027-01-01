/**
 * BlastSheet — a small picture off screen on which FxBlastPass draws its
 * blasts, one texel to a block. A block can be hundreds of pixels on screen, so
 * this works each one out once, and the map only looks it up.
 *
 * A texel is one byte: the number of a color (0 for none, else 1 to 4), not the
 * color. Areas are given out again each frame. What was drawn in one stays until it is
 * wiped, so a blast that gets the same one needn't be drawn again.
 */

import { createTexture2D, ProgramBuild } from "../../utils/GlUtils";

import sheetFragSrc from "../../shaders/fx/blast/sheet.frag.glsl?raw";
import sheetVertSrc from "../../shaders/fx/blast/sheet.vert.glsl?raw";

/** Texels each way: room for 25 of the largest hydrogen bombs' fireworks. */
export const SHEET_SIZE = 1024;

/** A square on the sheet, from its first corner (texels). */
export interface Area {
  x: number;
  y: number;
  size: number;
}

export class BlastSheet {
  // The next free place: areas stand side by side, in rows as high as the
  // highest one in them.
  private x = 0;
  private y = 0;
  private rowHeight = 0;

  private constructor(
    private gl: WebGL2RenderingContext,
    private fbo: WebGLFramebuffer,
    private tex: WebGLTexture,
    /** Draws blasts on the map from the sheet. */
    readonly program: WebGLProgram,
    readonly uCamera: WebGLUniformLocation,
  ) {}

  /** Starts on the program that create() needs. */
  static build(gl: WebGL2RenderingContext): ProgramBuild {
    return ProgramBuild.start(
      gl,
      sheetVertSrc,
      sheetFragSrc,
      "FxBlastPass.sheet",
    );
  }

  /** Makes a sheet, or throws when this graphics chip can't. */
  static create(gl: WebGL2RenderingContext, program: WebGLProgram): BlastSheet {
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "sheet"), 0);

    gl.activeTexture(gl.TEXTURE0);
    const tex = createTexture2D(gl, {
      width: SHEET_SIZE,
      height: SHEET_SIZE,
      internalFormat: gl.R8,
      format: gl.RED,
      type: gl.UNSIGNED_BYTE,
      data: null,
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
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const uCamera = gl.getUniformLocation(program, "uCamera")!;
    const sheet = new BlastSheet(gl, fbo, tex, program, uCamera);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      sheet.dispose();
      throw new Error(`FxBlastPass: can't draw on a sheet (status ${status})`);
    }
    return sheet;
  }

  /** Frees every area. */
  empty(): void {
    this.x = this.y = this.rowHeight = 0;
  }

  /** A free square area `size` texels wide, if there is one. */
  place(size: number): Area | undefined {
    if (size > SHEET_SIZE) return undefined;
    const isNewRow = this.x + size > SHEET_SIZE;
    const x = isNewRow ? 0 : this.x;
    const y = isNewRow ? this.y + this.rowHeight : this.y;
    if (y + size > SHEET_SIZE) return undefined;
    this.rowHeight = isNewRow ? size : Math.max(this.rowHeight, size);
    this.x = x + size;
    this.y = y;
    return { x, y, size };
  }

  /**
   * Calls draw with the sheet as the target instead of the screen, after wiping these
   * areas, or all of it. Blending stays as it was.
   */
  drawOn(areas: readonly Area[] | undefined, draw: () => void): void {
    const gl = this.gl;
    const isBlending = gl.isEnabled(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, SHEET_SIZE, SHEET_SIZE);
    gl.clearColor(0, 0, 0, 0);
    if (areas) {
      gl.enable(gl.SCISSOR_TEST);
      for (const { x, y, size } of areas) {
        gl.scissor(x, y, size, size);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.disable(gl.SCISSOR_TEST);
    } else gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND); // the texels are numbers
    draw();
    if (isBlending) gl.enable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  /** Gets ready to draw on the map from it. */
  use(cameraMatrix: Float32Array): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteFramebuffer(this.fbo);
    gl.deleteTexture(this.tex);
    gl.deleteProgram(this.program);
  }
}
