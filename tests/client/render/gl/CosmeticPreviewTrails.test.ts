/**
 * The lines of the boat wakes in the previews of the shop and the
 * inventory, with the passes that really send and draw them. What they send goes to a
 * picture of another size and without blending, and the screen has to be as it was.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CosmeticPreviewConfig } from "../../../../src/client/render/preview/CosmeticPreviewRenderer";
import { fakeTrailGl } from "./NukeTrailFixtures";

const made = vi.hoisted(() => ({
  gl: undefined as unknown,
  /** A pass that does nothing. */
  idle: (answers: Record<string, unknown> = {}) =>
    class {
      constructor() {
        return new Proxy(this, {
          get: (_target, method) => () => answers[String(method)],
        });
      }
    },
}));

vi.mock("@openfront/shared/EffectSettings", async (original) => ({
  ...(await original<object>()),
  BOAT_WAKES_LIVE: true,
}));
vi.mock("../../../../src/client/render/preview/loadPreviewMap", () => ({
  loadPreviewMap: () => undefined,
}));
vi.mock("../../../../src/client/render/gl/initGL", () => ({
  initGL: () => ({ gl: made.gl }),
}));
vi.mock(
  "../../../../src/client/render/gl/passes/fx-pass",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    FxPass: made.idle({ isGettingReady: false }),
  }),
);
vi.mock("../../../../src/client/render/gl/passes/BorderComputePass", () => ({
  BorderComputePass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/BorderStampPass", () => ({
  BorderStampPass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/RailroadPass", () => ({
  RailroadPass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/SpiralRibbonPass", () => ({
  SpiralRibbonPass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/StructurePass", () => ({
  StructurePass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/TerrainPass", () => ({
  TerrainPass: made.idle(),
}));
vi.mock("../../../../src/client/render/gl/passes/UnitPass", () => ({
  UnitPass: made.idle({ tickProgress: 0.25 }),
}));
vi.mock(
  "../../../../src/client/render/preview/passes/PreviewTerritoryPass",
  () => ({ PREVIEW_OWNER_ID: 1, PreviewTerritoryPass: made.idle() }),
);

const { CosmeticPreviewRenderer } =
  await import("../../../../src/client/render/preview/CosmeticPreviewRenderer");
const { buildPreviewMap, PREVIEW_MAP_H, PREVIEW_MAP_W } =
  await import("../../../../src/client/render/preview/PreviewMap");

const START = 50_000;
const COLORS = ["#401b30", "#a73527", "#f97c34"];
let ms = 0;
beforeEach(() => {
  ms = 0;
  vi.spyOn(performance, "now").mockImplementation(() => START + ms);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("on the screen of a preview", () => {
  it.each([
    ["WARSHIP_BOAT_TRAIL", "wakeLine"],
    ["WARSHIP_BOAT_TRAIL", "gradient"],
  ])("everything of a %s %s is as large as it and blended", (mode, type) => {
    const { gl, state } = fakeTrailGl();
    made.gl = gl;
    const canvas = { clientWidth: 400, clientHeight: 300 } as HTMLCanvasElement;
    const preview = new CosmeticPreviewRenderer(
      canvas,
      buildPreviewMap(new Uint8Array(PREVIEW_MAP_W * PREVIEW_MAP_H)),
    );
    preview.setCosmetic({
      mode,
      cosmeticUnitType: mode === "WARSHIP_BOAT_TRAIL" ? "Transport" : undefined,
      effectAttributes: {
        type,
        colors: COLORS,
        colorSize: 2,
        movementSpeed: 3,
      },
    } as unknown as CosmeticPreviewConfig);
    let sent = 0;
    let shown = 0;
    for (let frame = 0; frame < 60; frame++) {
      ms += 50;
      state.draws.length = 0;
      preview.render(START + ms);
      for (const draw of state.draws) {
        if (draw.target !== null) {
          sent++;
          continue;
        }
        shown++;
        const screen = [0, 0, canvas.width, canvas.height];
        expect(draw.viewport, `frame ${frame}`).toEqual(screen);
        expect(draw.isBlending, `frame ${frame}`).toBe(true);
      }
    }
    expect(shown).toBeGreaterThan(30);
    // The new ones send how far along its path each tile is, and today's don't.
    if (/^(trail|wake)/.test(type)) expect(sent).toBeGreaterThan(20);
  });
});
