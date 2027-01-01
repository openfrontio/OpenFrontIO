import { afterEach, describe, expect, it, vi } from "vitest";
import { CrosshairPass } from "../../../src/client/render/gl/passes/CrosshairPass";
import { createRenderSettings } from "../../../src/client/render/gl/RenderSettings";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV,
  UT_WARSHIP,
  type GhostPreviewData,
  type RangeWarning,
} from "../../../src/client/render/types";

function createMockGl() {
  const uniform1f = vi.fn();
  const uniform1i = vi.fn();
  const uniform2f = vi.fn();
  const uniform3f = vi.fn();
  const drawArrays = vi.fn();
  const uniforms: Record<string, WebGLUniformLocation> = {
    uCamera: { uniform: "uCamera" } as unknown as WebGLUniformLocation,
    uCenter: { uniform: "uCenter" } as unknown as WebGLUniformLocation,
    uScreenOffset: {
      uniform: "uScreenOffset",
    } as unknown as WebGLUniformLocation,
    uHalfSize: { uniform: "uHalfSize" } as unknown as WebGLUniformLocation,
    uViewport: { uniform: "uViewport" } as unknown as WebGLUniformLocation,
    uColor: { uniform: "uColor" } as unknown as WebGLUniformLocation,
    uIsDiagonal: { uniform: "uIsDiagonal" } as unknown as WebGLUniformLocation,
    uAlpha: { uniform: "uAlpha" } as unknown as WebGLUniformLocation,
    uStatusAtlas: {
      uniform: "uStatusAtlas",
    } as unknown as WebGLUniformLocation,
    uHasAtlas: { uniform: "uHasAtlas" } as unknown as WebGLUniformLocation,
    uBadgeOutlinePx: {
      uniform: "uBadgeOutlinePx",
    } as unknown as WebGLUniformLocation,
    uBadgeOutlineAlpha: {
      uniform: "uBadgeOutlineAlpha",
    } as unknown as WebGLUniformLocation,
  };

  const mock = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,
    isContextLost: () => false,
    createShader: vi.fn(() => ({}) as WebGLShader),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({}) as WebGLProgram),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    getUniformLocation: vi.fn(
      (_program: WebGLProgram, name: string) => uniforms[name] ?? null,
    ),
    createVertexArray: vi.fn(() => ({}) as WebGLVertexArrayObject),
    bindVertexArray: vi.fn(),
    deleteVertexArray: vi.fn(),
    createBuffer: vi.fn(() => ({}) as WebGLBuffer),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    createTexture: vi.fn(() => ({}) as WebGLTexture),
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    generateMipmap: vi.fn(),
    deleteTexture: vi.fn(),
    useProgram: vi.fn(),
    uniformMatrix3fv: vi.fn(),
    uniform1f,
    uniform1i,
    uniform2f,
    uniform3f,
    drawArrays,
  };

  return {
    gl: mock as unknown as WebGL2RenderingContext,
    uniforms,
    uniform1f,
    uniform2f,
    drawArrays,
    activeTexture: mock.activeTexture,
    uniformMatrix3fv: mock.uniformMatrix3fv,
  };
}

function makePreview(
  ghostType: string,
  rangeWarning: RangeWarning,
): GhostPreviewData {
  return {
    ghostType,
    tileX: 10,
    tileY: 20,
    radiusTileX: 10,
    radiusTileY: 20,
    canBuild: true,
    canUpgrade: false,
    cost: 0,
    showCost: false,
    canAfford: true,
    ghostRailPaths: [],
    overlappingRailroads: [],
    ownerID: 1,
    upgradeTargetTile: null,
    rangeRadius: 0,
    rangeWarning,
  };
}

function stubAtlasImage() {
  let onLoadHandler: (() => void) | undefined;
  class FakeImage {
    crossOrigin = "";
    src = "";
    set onload(fn: (() => void) | undefined) {
      onLoadHandler = fn;
    }
  }
  vi.stubGlobal("Image", FakeImage);
  return {
    triggerLoad: () => onLoadHandler?.(),
  };
}

// Mirrors GPURenderer: the crosshair draws mid-frame and the badge draws last.
function drawFrame(pass: CrosshairPass, camera: Float32Array): void {
  pass.draw(camera);
  pass.drawBetrayalBadge(camera);
}

describe("CrosshairPass betrayal badge (MIRV, atom and hydrogen bombs)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws top-right betrayal shield badge for MIRV when rangeWarning is traitor", () => {
    const atlas = stubAtlasImage();
    const { gl, uniforms, uniform1f, uniform2f, drawArrays } = createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview(UT_MIRV, "traitor"));

    // Before status atlas finishes loading, only the + crosshair is drawn.
    drawFrame(pass, camera);
    expect(drawArrays).toHaveBeenCalledTimes(1);

    // Once the atlas loads, the frame has both the + crosshair and the top-right shield badge.
    atlas.triggerLoad();
    drawArrays.mockClear();
    uniform1f.mockClear();
    uniform2f.mockClear();
    drawFrame(pass, camera);

    expect(drawArrays).toHaveBeenCalledTimes(2);
    expect(uniform2f).toHaveBeenCalledWith(uniforms.uScreenOffset, 0, 0);
    expect(uniform2f).toHaveBeenCalledWith(uniforms.uScreenOffset, 21, 25);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uHalfSize, 14);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uIsDiagonal, 2.0);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uAlpha, 0.8);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uHasAtlas, 1.0);
  });

  it("does not draw betrayal badge for MIRV when rangeWarning is none or for Warship", () => {
    const atlas = stubAtlasImage();
    const { gl, drawArrays } = createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());
    atlas.triggerLoad();
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview(UT_MIRV, "none"));
    drawFrame(pass, camera);
    expect(drawArrays).toHaveBeenCalledTimes(1);

    drawArrays.mockClear();
    pass.updateGhostPreview(makePreview(UT_WARSHIP, "traitor"));
    drawFrame(pass, camera);
    expect(drawArrays).toHaveBeenCalledTimes(1);

    drawArrays.mockClear();
    pass.updateGhostPreview(null);
    drawFrame(pass, camera);
    expect(drawArrays).not.toHaveBeenCalled();
  });

  it.each([UT_ATOM_BOMB, UT_HYDROGEN_BOMB])(
    "draws only the betrayal badge (no crosshair) for %s when rangeWarning is traitor",
    (ghostType) => {
      const atlas = stubAtlasImage();
      const { gl, uniforms, uniform1f, uniform2f, drawArrays } = createMockGl();
      const pass = new CrosshairPass(gl, createRenderSettings());
      atlas.triggerLoad();
      const camera = new Float32Array(9);

      pass.updateGhostPreview(makePreview(ghostType, "traitor"));
      drawFrame(pass, camera);

      expect(drawArrays).toHaveBeenCalledTimes(1);
      expect(uniform2f).toHaveBeenCalledWith(uniforms.uCenter, 10, 20);
      expect(uniform2f).toHaveBeenCalledWith(uniforms.uScreenOffset, 21, 25);
      expect(uniform1f).toHaveBeenCalledWith(uniforms.uIsDiagonal, 2.0);
      expect(uniform1f).not.toHaveBeenCalledWith(uniforms.uIsDiagonal, 0.0);
    },
  );

  it.each([UT_ATOM_BOMB, UT_HYDROGEN_BOMB])(
    "draws nothing for %s when rangeWarning is not traitor",
    (ghostType) => {
      const atlas = stubAtlasImage();
      const { gl, drawArrays } = createMockGl();
      const pass = new CrosshairPass(gl, createRenderSettings());
      atlas.triggerLoad();
      const camera = new Float32Array(9);

      pass.updateGhostPreview(makePreview(ghostType, "none"));
      drawFrame(pass, camera);
      pass.updateGhostPreview(makePreview(ghostType, "breaksAlliance"));
      drawFrame(pass, camera);

      expect(drawArrays).not.toHaveBeenCalled();
    },
  );

  it("draws nothing for a traitor bomb before the status atlas loads", () => {
    stubAtlasImage();
    const { gl, drawArrays } = createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());

    pass.updateGhostPreview(makePreview(UT_ATOM_BOMB, "traitor"));
    drawFrame(pass, new Float32Array(9));

    expect(drawArrays).not.toHaveBeenCalled();
  });

  it("draw() leaves the badge to drawBetrayalBadge, so it can be layered above structures", () => {
    const atlas = stubAtlasImage();
    const { gl, uniforms, uniform1f, drawArrays } = createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());
    atlas.triggerLoad();
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview(UT_MIRV, "traitor"));
    pass.draw(camera);
    expect(drawArrays).toHaveBeenCalledTimes(1);
    expect(uniform1f).not.toHaveBeenCalledWith(uniforms.uIsDiagonal, 2.0);

    drawArrays.mockClear();
    pass.updateGhostPreview(makePreview(UT_HYDROGEN_BOMB, "traitor"));
    pass.draw(camera);
    expect(drawArrays).not.toHaveBeenCalled();
    pass.drawBetrayalBadge(camera);
    expect(drawArrays).toHaveBeenCalledTimes(1);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uAlpha, 0.8);
  });

  it("drawBetrayalBadge sets its own camera and viewport and restores TEXTURE0", () => {
    const atlas = stubAtlasImage();
    const { gl, uniforms, uniform2f, activeTexture, uniformMatrix3fv } =
      createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());
    atlas.triggerLoad();
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview(UT_ATOM_BOMB, "traitor"));
    activeTexture.mockClear();
    pass.drawBetrayalBadge(camera);

    expect(uniformMatrix3fv).toHaveBeenCalledWith(
      uniforms.uCamera,
      false,
      camera,
    );
    expect(uniform2f).toHaveBeenCalledWith(uniforms.uViewport, 1280, 720);
    expect(activeTexture).toHaveBeenCalledWith(gl.TEXTURE1);
    expect(activeTexture).toHaveBeenLastCalledWith(gl.TEXTURE0);
  });

  it("blocked flash restores TEXTURE0 after binding the status atlas", () => {
    const atlas = stubAtlasImage();
    const { gl, activeTexture } = createMockGl();
    const pass = new CrosshairPass(gl, createRenderSettings());
    atlas.triggerLoad();

    pass.triggerBlockedFlash(3, 2);
    activeTexture.mockClear();
    pass.draw(new Float32Array(9));

    expect(activeTexture).toHaveBeenCalledWith(gl.TEXTURE1);
    expect(activeTexture).toHaveBeenLastCalledWith(gl.TEXTURE0);
  });

  it("reads badge size, gaps, opacity and outline from render settings", () => {
    const atlas = stubAtlasImage();
    const { gl, uniforms, uniform1f, uniform2f } = createMockGl();
    const settings = createRenderSettings();
    const pass = new CrosshairPass(gl, settings);
    atlas.triggerLoad();
    const camera = new Float32Array(9);
    pass.updateGhostPreview(makePreview(UT_HYDROGEN_BOMB, "traitor"));

    Object.assign(settings.betrayalBadge, {
      halfSizePx: 20,
      gapXPx: 4,
      gapYPx: 6,
      alpha: 0.5,
      outlineTexels: 5,
      outlineAlpha: 0.9,
    });
    pass.drawBetrayalBadge(camera);

    expect(uniform2f).toHaveBeenCalledWith(uniforms.uScreenOffset, 24, 26);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uHalfSize, 20);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uAlpha, 0.5);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uBadgeOutlinePx, 5);
    expect(uniform1f).toHaveBeenCalledWith(uniforms.uBadgeOutlineAlpha, 0.9);
  });
});
