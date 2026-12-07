/**
 * RangeCirclePass — draws a translucent circle showing the effective
 * range of a structure during build-mode ghost preview. White by default,
 * yellow when nuking here would break an alliance without marking you a
 * traitor, flashing red when it would mark you a traitor.
 *
 * Single quad with circle SDF in the fragment shader.
 * Active only when a ghost preview with rangeRadius > 0 is set.
 */

import type { GhostPreviewData, RangeWarning } from "../../types";
import type { RenderSettings } from "../RenderSettings";
import { createProgram } from "../utils/GlUtils";

import fragSrc from "../shaders/range-circle/range-circle.frag.glsl?raw";
import vertSrc from "../shaders/range-circle/range-circle.vert.glsl?raw";

const TRAITOR_PULSE_FLOOR = 0.55;

export class RangeCirclePass {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;

  private uCamera: WebGLUniformLocation;
  private uCenter: WebGLUniformLocation;
  private uRadius: WebGLUniformLocation;
  private uColor: WebGLUniformLocation;

  private centerX = 0;
  private centerY = 0;
  private radius = 0;
  private warning: RangeWarning = "none";
  private warningSince = 0;
  private settings: RenderSettings;

  constructor(gl: WebGL2RenderingContext, settings: RenderSettings) {
    this.gl = gl;
    this.settings = settings;
    this.program = createProgram(gl, vertSrc, fragSrc, "RangeCirclePass");

    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uCenter = gl.getUniformLocation(this.program, "uCenter")!;
    this.uRadius = gl.getUniformLocation(this.program, "uRadius")!;
    this.uColor = gl.getUniformLocation(this.program, "uColor")!;

    // Unit quad [0,1]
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
    gl.bindVertexArray(null);
  }

  updateGhostPreview(data: GhostPreviewData | null): void {
    const prevWarning = this.warning;
    const nextWarning: RangeWarning =
      data && data.rangeRadius > 0 ? data.rangeWarning : "none";
    if (data && data.rangeRadius > 0) {
      this.centerX = data.radiusTileX;
      this.centerY = data.radiusTileY;
      this.radius = data.rangeRadius;
    } else {
      this.radius = 0;
    }
    this.warning = nextWarning;
    if (prevWarning !== "traitor" && nextWarning === "traitor") {
      this.warningSince = performance.now();
    }
  }

  draw(cameraMatrix: Float32Array): void {
    if (this.radius <= 0) return;

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.bindVertexArray(this.vao);

    gl.uniform2f(this.uCenter, this.centerX, this.centerY);
    gl.uniform1f(this.uRadius, this.radius);
    const s = this.settings.rangeCircle;
    if (this.warning === "breaksAlliance") {
      gl.uniform3f(
        this.uColor,
        s.allianceColorR,
        s.allianceColorG,
        s.allianceColorB,
      );
    } else if (this.warning === "traitor") {
      // Phase-locked pulse starting at full traitor color, bounded to a 55% floor
      // so the warning never fades all the way to white.
      const elapsedSec = Math.max(
        0,
        (performance.now() - this.warningSince) / 1000,
      );
      const t = 0.5 + 0.5 * Math.cos(elapsedSec * s.flashHz * 2 * Math.PI);
      const mix = TRAITOR_PULSE_FLOOR + (1 - TRAITOR_PULSE_FLOOR) * t;
      gl.uniform3f(
        this.uColor,
        1.0 + (s.traitorColorR - 1.0) * mix,
        1.0 + (s.traitorColorG - 1.0) * mix,
        1.0 + (s.traitorColorB - 1.0) * mix,
      );
    } else {
      gl.uniform3f(this.uColor, 1.0, 1.0, 1.0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}
