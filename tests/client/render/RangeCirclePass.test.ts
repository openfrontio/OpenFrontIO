import { afterEach, describe, expect, it, vi } from "vitest";
import { RangeCirclePass } from "../../../src/client/render/gl/passes/RangeCirclePass";
import { createRenderSettings } from "../../../src/client/render/gl/RenderSettings";
import type {
  GhostPreviewData,
  RangeWarning,
} from "../../../src/client/render/types";

function createMockGl() {
  const uniform3f = vi.fn();
  const uColor = { uniform: "uColor" } as unknown as WebGLUniformLocation;
  const uniforms: Record<string, WebGLUniformLocation> = {
    uCamera: { uniform: "uCamera" } as unknown as WebGLUniformLocation,
    uCenter: { uniform: "uCenter" } as unknown as WebGLUniformLocation,
    uRadius: { uniform: "uRadius" } as unknown as WebGLUniformLocation,
    uColor,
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
    useProgram: vi.fn(),
    uniformMatrix3fv: vi.fn(),
    uniform2f: vi.fn(),
    uniform1f: vi.fn(),
    uniform3f,
    drawArrays: vi.fn(),
  };

  return {
    gl: mock as unknown as WebGL2RenderingContext,
    uColor,
    uniform3f,
  };
}

function makePreview(
  rangeWarning: RangeWarning,
  rangeRadius = 25,
): GhostPreviewData {
  return {
    ghostType: "Atom Bomb",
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
    rangeRadius,
    rangeWarning,
  };
}

function lastColorCall(
  uniform3f: ReturnType<typeof vi.fn>,
  uColor: WebGLUniformLocation,
): [number, number, number] {
  const colorCalls = uniform3f.mock.calls.filter(([loc]) => loc === uColor);
  const last = colorCalls[colorCalls.length - 1];
  expect(last).toBeDefined();
  return [last[1] as number, last[2] as number, last[3] as number];
}

describe("RangeCirclePass", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts traitor pulse phase-locked at full traitorColor upon entry (elapsed = 0)", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("traitor"));
    pass.draw(camera);

    const [r, g, b] = lastColorCall(uniform3f, uColor);
    const s = settings.rangeCircle;
    expect(r).toBeCloseTo(s.traitorColorR, 6);
    expect(g).toBeCloseTo(s.traitorColorG, 6);
    expect(b).toBeCloseTo(s.traitorColorB, 6);
  });

  it("pulses down to the traitorPulseFloor non-white floor at half-cycle (elapsed = 0.5 / flashHz)", () => {
    let now = 5000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("traitor"));
    now += (0.5 / s.flashHz) * 1000;
    pass.draw(camera);

    const [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(
      1.0 + (s.traitorColorR - 1.0) * s.traitorPulseFloor,
      6,
    );
    expect(g).toBeCloseTo(
      1.0 + (s.traitorColorG - 1.0) * s.traitorPulseFloor,
      6,
    );
    expect(b).toBeCloseTo(
      1.0 + (s.traitorColorB - 1.0) * s.traitorPulseFloor,
      6,
    );
    expect(Math.min(r, g, b)).toBeLessThan(1.0);
  });

  it("does not reset warningSince across consecutive traitor updates", () => {
    let now = 2000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("traitor"));
    now += (0.25 / s.flashHz) * 1000;
    pass.updateGhostPreview(makePreview("traitor", 30));
    now += (0.25 / s.flashHz) * 1000;
    pass.draw(camera);

    // Total elapsed since initial entry is 0.5 / flashHz => floor (t = 0, mix = traitorPulseFloor).
    const [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(
      1.0 + (s.traitorColorR - 1.0) * s.traitorPulseFloor,
      6,
    );
    expect(g).toBeCloseTo(
      1.0 + (s.traitorColorG - 1.0) * s.traitorPulseFloor,
      6,
    );
    expect(b).toBeCloseTo(
      1.0 + (s.traitorColorB - 1.0) * s.traitorPulseFloor,
      6,
    );
  });

  it("re-anchors warningSince when leaving traitor (none / null / radius 0) and re-entering", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    // Enter traitor, advance to half-cycle, then clear via null preview.
    pass.updateGhostPreview(makePreview("traitor"));
    now += (0.5 / s.flashHz) * 1000;
    pass.updateGhostPreview(null);

    // Re-enter traitor: should start fresh at full traitorColor (t = 1).
    now += 123;
    pass.updateGhostPreview(makePreview("traitor"));
    uniform3f.mockClear();
    pass.draw(camera);
    let [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(s.traitorColorR, 6);
    expect(g).toBeCloseTo(s.traitorColorG, 6);
    expect(b).toBeCloseTo(s.traitorColorB, 6);

    // Leave via rangeRadius: 0 at an off-cycle time, then re-enter.
    now += (0.5 / s.flashHz) * 1000;
    pass.updateGhostPreview(makePreview("traitor", 0));
    now += 77;
    pass.updateGhostPreview(makePreview("traitor"));
    uniform3f.mockClear();
    pass.draw(camera);
    [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(s.traitorColorR, 6);
    expect(g).toBeCloseTo(s.traitorColorG, 6);
    expect(b).toBeCloseTo(s.traitorColorB, 6);

    // Leave via "none", then re-enter.
    now += (0.5 / s.flashHz) * 1000;
    pass.updateGhostPreview(makePreview("none"));
    now += 50;
    pass.updateGhostPreview(makePreview("traitor"));
    uniform3f.mockClear();
    pass.draw(camera);
    [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(s.traitorColorR, 6);
    expect(g).toBeCloseTo(s.traitorColorG, 6);
    expect(b).toBeCloseTo(s.traitorColorB, 6);
  });

  it("uses allianceColor for breaksAlliance and (1, 1, 1) for none", () => {
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("breaksAlliance"));
    pass.draw(camera);
    const [ar, ag, ab] = lastColorCall(uniform3f, uColor);
    expect(ar).toBeCloseTo(s.allianceColorR, 6);
    expect(ag).toBeCloseTo(s.allianceColorG, 6);
    expect(ab).toBeCloseTo(s.allianceColorB, 6);

    pass.updateGhostPreview(makePreview("none"));
    pass.draw(camera);
    const [nr, ng, nb] = lastColorCall(uniform3f, uColor);
    expect(nr).toBe(1.0);
    expect(ng).toBe(1.0);
    expect(nb).toBe(1.0);
  });

  it("clamps elapsedSec >= 0 when performance.now() moves backwards", () => {
    let now = 5000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("traitor"));
    // Step back by half a cycle: unclamped elapsed would hit the floor color,
    // whereas clamping elapsedSec >= 0 keeps the full traitorColor.
    now -= (0.5 / s.flashHz) * 1000;
    pass.draw(camera);

    const [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(s.traitorColorR, 6);
    expect(g).toBeCloseTo(s.traitorColorG, 6);
    expect(b).toBeCloseTo(s.traitorColorB, 6);
  });

  it("reads traitorPulseFloor from settings so it can be tuned live", () => {
    let now = 3000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { gl, uColor, uniform3f } = createMockGl();
    const settings = createRenderSettings();
    const s = settings.rangeCircle;
    s.traitorPulseFloor = 0.2;
    const pass = new RangeCirclePass(gl, settings);
    const camera = new Float32Array(9);

    pass.updateGhostPreview(makePreview("traitor"));
    now += (0.5 / s.flashHz) * 1000;
    pass.draw(camera);

    const [r, g, b] = lastColorCall(uniform3f, uColor);
    expect(r).toBeCloseTo(1.0 + (s.traitorColorR - 1.0) * 0.2, 6);
    expect(g).toBeCloseTo(1.0 + (s.traitorColorG - 1.0) * 0.2, 6);
    expect(b).toBeCloseTo(1.0 + (s.traitorColorB - 1.0) * 0.2, 6);
  });
});
