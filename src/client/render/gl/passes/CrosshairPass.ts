/**
 * CrosshairPass — renders a red crosshair at the cursor position during
 * warship or MIRV placement (ghost preview).
 *
 * Screen-space quad with a crosshair SDF in the fragment shader.
 * Darker red when placement is invalid.
 *
 * When a MIRV, atom bomb or hydrogen bomb would mark the player a traitor
 * (rangeWarning "traitor"), a traitor-shield badge is drawn beside the cursor.
 * Bombs get only the badge, since their range circle stands in for the crosshair.
 * The renderer draws the badge separately (drawBetrayalBadge), as the last overlay.
 */

import type { GhostPreviewData } from "../../types";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_WARSHIP,
} from "../../types";
import type { RenderSettings } from "../RenderSettings";
import { createProgram } from "../utils/GlUtils";

import fragSrc from "../shaders/crosshair/crosshair.frag.glsl?raw";
import vertSrc from "../shaders/crosshair/crosshair.vert.glsl?raw";

import { assetUrl } from "@openfront/shared/AssetUrls";

const statusAtlasUrl = assetUrl("atlases/status-atlas.png");

/** Half-size of the crosshair quad in screen pixels. */
const CROSSHAIR_PX = 20;
const QUAD_VERTS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]);

export class CrosshairPass {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;

  private uCamera: WebGLUniformLocation;
  private uCenter: WebGLUniformLocation;
  private uScreenOffset: WebGLUniformLocation;
  private uHalfSize: WebGLUniformLocation;
  private uViewport: WebGLUniformLocation;
  private uColor: WebGLUniformLocation;
  private uIsDiagonal: WebGLUniformLocation;
  private uAlpha: WebGLUniformLocation;
  private uStatusAtlas: WebGLUniformLocation;
  private uHasAtlas: WebGLUniformLocation;
  private uBadgeOutlinePx: WebGLUniformLocation;
  private uBadgeOutlineAlpha: WebGLUniformLocation;
  private settings: RenderSettings;

  private statusAtlasTex: WebGLTexture | null = null;
  private disposed = false;

  // Bombs show only the betrayal badge; their range circle replaces the crosshair.
  private showCrosshair = false;
  private centerX = 0;
  private centerY = 0;
  private canBuild = false;
  private showBetrayalBadge = false;

  private blockedXTile: {
    x: number;
    y: number;
    startTime: number;
    duration: number;
  } | null = null;

  constructor(gl: WebGL2RenderingContext, settings: RenderSettings) {
    this.gl = gl;
    this.settings = settings;
    this.program = createProgram(gl, vertSrc, fragSrc, "CrosshairPass");

    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uCenter = gl.getUniformLocation(this.program, "uCenter")!;
    this.uScreenOffset = gl.getUniformLocation(this.program, "uScreenOffset")!;
    this.uHalfSize = gl.getUniformLocation(this.program, "uHalfSize")!;
    this.uViewport = gl.getUniformLocation(this.program, "uViewport")!;
    this.uColor = gl.getUniformLocation(this.program, "uColor")!;
    this.uIsDiagonal = gl.getUniformLocation(this.program, "uIsDiagonal")!;
    this.uAlpha = gl.getUniformLocation(this.program, "uAlpha")!;
    this.uStatusAtlas = gl.getUniformLocation(this.program, "uStatusAtlas")!;
    this.uHasAtlas = gl.getUniformLocation(this.program, "uHasAtlas")!;
    this.uBadgeOutlinePx = gl.getUniformLocation(
      this.program,
      "uBadgeOutlinePx",
    )!;
    this.uBadgeOutlineAlpha = gl.getUniformLocation(
      this.program,
      "uBadgeOutlineAlpha",
    )!;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!this.gl || this.disposed) return;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.statusAtlasTex = tex;
    };
    img.src = statusAtlasUrl;

    // Unit quad [0,1]
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTS, gl.STATIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  updateGhostPreview(data: GhostPreviewData | null): void {
    const type = data?.ghostType;
    this.showCrosshair = type === UT_WARSHIP || type === UT_MIRV;
    this.showBetrayalBadge =
      data !== null &&
      data.rangeWarning === "traitor" &&
      (type === UT_MIRV || type === UT_ATOM_BOMB || type === UT_HYDROGEN_BOMB);
    if (data && (this.showCrosshair || this.showBetrayalBadge)) {
      this.centerX = data.tileX;
      this.centerY = data.tileY;
      this.canBuild = data.canBuild || data.canUpgrade;
    }
  }

  /**
   * Draws the betrayal badge. Called by the renderer as the very last overlay,
   * after structures, names and world text, so nothing on the map can cover it.
   */
  drawBetrayalBadge(cameraMatrix: Float32Array): void {
    if (!this.showBetrayalBadge || !this.statusAtlasTex) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform2f(this.uCenter, this.centerX, this.centerY);
    gl.uniform2f(this.uViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.statusAtlasTex);
    gl.uniform1i(this.uStatusAtlas, 1);
    gl.uniform1f(this.uHasAtlas, 1.0);
    // Read every frame so debug-panel edits apply live. The offset grows with
    // the badge so the gaps between the cursor and its nearest edges stay fixed.
    const b = this.settings.betrayalBadge;
    gl.uniform2f(
      this.uScreenOffset,
      b.gapXPx + b.halfSizePx,
      b.gapYPx + b.halfSizePx,
    );
    gl.uniform1f(this.uHalfSize, b.halfSizePx);
    gl.uniform1f(this.uIsDiagonal, 2.0);
    gl.uniform1f(this.uAlpha, b.alpha);
    gl.uniform1f(this.uBadgeOutlinePx, b.outlineTexels);
    gl.uniform1f(this.uBadgeOutlineAlpha, b.outlineAlpha);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    // Texture uploads elsewhere bind to whichever unit is active and assume
    // TEXTURE0 (see RailroadPass.draw, Renderer.updatePalette), so restore it.
    gl.activeTexture(gl.TEXTURE0);
  }

  triggerBlockedFlash(tileX: number, tileY: number): void {
    this.blockedXTile = {
      x: tileX,
      y: tileY,
      startTime: Date.now(),
      duration: 600,
    };
  }

  draw(cameraMatrix: Float32Array): void {
    const gl = this.gl;
    const now = Date.now();

    if (this.blockedXTile) {
      const elapsed = now - this.blockedXTile.startTime;
      if (elapsed < this.blockedXTile.duration) {
        const fraction = elapsed / this.blockedXTile.duration;
        const progress = 1 - (1 - fraction) * (1 - fraction);
        const animY = this.blockedXTile.y - progress * 2;
        const animAlpha = Math.max(0.0, 1.0 - progress * progress);

        gl.useProgram(this.program);
        if (this.statusAtlasTex) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, this.statusAtlasTex);
          gl.uniform1i(this.uStatusAtlas, 1);
          gl.uniform1f(this.uHasAtlas, 1.0);
        } else {
          gl.uniform1f(this.uHasAtlas, 0.0);
        }
        gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
        gl.uniform2f(this.uCenter, this.blockedXTile.x, animY);
        gl.uniform2f(this.uScreenOffset, 0.0, 0.0);
        gl.uniform1f(this.uHalfSize, CROSSHAIR_PX * 2.2);
        gl.uniform2f(
          this.uViewport,
          gl.drawingBufferWidth,
          gl.drawingBufferHeight,
        );
        gl.uniform3f(this.uColor, 1.0, 0.05, 0.05); // bright red blocked X
        gl.uniform1f(this.uIsDiagonal, 1.0);
        gl.uniform1f(this.uAlpha, animAlpha);
        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.activeTexture(gl.TEXTURE0);
      } else {
        this.blockedXTile = null;
      }
    }

    if (!this.showCrosshair) return;

    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform2f(this.uCenter, this.centerX, this.centerY);
    gl.uniform2f(this.uScreenOffset, 0.0, 0.0);
    gl.uniform1f(this.uHalfSize, CROSSHAIR_PX);
    gl.uniform2f(this.uViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(this.uIsDiagonal, 0.0);
    gl.uniform1f(this.uAlpha, 1.0);
    if (this.canBuild) {
      gl.uniform3f(this.uColor, 0.9, 0.15, 0.15); // red crosshair
    } else {
      gl.uniform3f(this.uColor, 0.4, 0.1, 0.1); // dark red = can't build
    }
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    if (this.statusAtlasTex) {
      gl.deleteTexture(this.statusAtlasTex);
      this.statusAtlasTex = null;
    }
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}
