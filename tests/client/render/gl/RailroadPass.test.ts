import { describe, expect, it, vi } from "vitest";
import { RailroadPass } from "../../../../src/client/render/gl/passes/RailroadPass";
import type { GhostPreviewData } from "../../../../src/client/render/types";

function makePass() {
  const computePathOrientations = vi.fn((path: number[]) =>
    path.map((ref) => ({ ref, type: 0 })),
  );
  const pass = Object.create(RailroadPass.prototype) as RailroadPass;
  Object.assign(pass, {
    mapW: 100,
    mapH: 100,
    ghostTiles: new Map<number, number>(),
    ghostRailData: new Uint8Array(100 * 100),
    dirtyMinX: Infinity,
    dirtyMinY: Infinity,
    dirtyMaxX: -Infinity,
    dirtyMaxY: -Infinity,
    ghostOwnerID: 0,
    lastGhostRailPaths: null,
    lastOverlappingRailroads: null,
    computePathOrientations,
  });
  return { pass, computePathOrientations };
}

function preview(
  ghostRailPaths: number[][],
  overlappingRailroads: number[],
): GhostPreviewData {
  return {
    ghostType: "Factory",
    tileX: 10,
    tileY: 10,
    radiusTileX: 10,
    radiusTileY: 10,
    canBuild: true,
    canUpgrade: false,
    cost: 0,
    showCost: false,
    canAfford: true,
    ghostRailPaths,
    overlappingRailroads,
    ownerID: 1,
    upgradeTargetTile: null,
    rangeRadius: 0,
    rangeWarning: "none",
  };
}

describe("RailroadPass ghost preview caching", () => {
  it("skips orientation and diff work when the rail arrays are unchanged", () => {
    const { pass, computePathOrientations } = makePass();
    const paths = [[1, 2, 3]];
    const overlaps = [9];

    pass.updateGhostPreview(preview(paths, overlaps));
    expect(computePathOrientations).toHaveBeenCalledTimes(1);

    // The cursor loop creates a new outer object each frame but preserves the
    // worker result arrays while moving only the structure's screen position.
    pass.updateGhostPreview({
      ...preview(paths, overlaps),
      tileX: 10.25,
      tileY: 10.5,
    });
    expect(computePathOrientations).toHaveBeenCalledTimes(1);

    pass.updateGhostPreview(preview([[1, 2, 3]], overlaps));
    expect(computePathOrientations).toHaveBeenCalledTimes(2);
  });
});

function makeMockGl() {
  const createTexture = vi.fn(() => ({}) as WebGLTexture);
  const gl = new Proxy(
    {
      createTexture,
      createShader: () => ({}),
      createProgram: () => ({}),
      createBuffer: () => ({}),
      createVertexArray: () => ({}),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getUniformLocation: () => ({}),
      getAttribLocation: () => 0,
    },
    {
      get(target, prop) {
        if (prop in target) {
          return target[prop as keyof typeof target];
        }
        return () => {};
      },
    },
  ) as unknown as WebGL2RenderingContext;
  return { gl, createTexture };
}

describe("RailroadPass constructor", () => {
  it("handles Uint8Array terrain without a global WebGLTexture", () => {
    vi.stubGlobal("WebGLTexture", undefined);
    try {
      const { gl, createTexture } = makeMockGl();
      const dummyTex = {} as WebGLTexture;
      const pass = new RailroadPass(
        gl,
        4,
        4,
        dummyTex,
        dummyTex,
        dummyTex,
        new Uint8Array(16),
        {} as never,
      );
      expect(pass).toBeInstanceOf(RailroadPass);
      expect(createTexture).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reuses a shared terrain texture without a global WebGLTexture", () => {
    vi.stubGlobal("WebGLTexture", undefined);
    try {
      const { gl, createTexture } = makeMockGl();
      const dummyTex = {} as WebGLTexture;
      const sharedTerrainTex = {} as WebGLTexture;
      const pass = new RailroadPass(
        gl,
        4,
        4,
        dummyTex,
        dummyTex,
        dummyTex,
        sharedTerrainTex,
        {} as never,
      );
      expect(pass).toBeInstanceOf(RailroadPass);
      expect(createTexture).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
