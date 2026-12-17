import { describe, expect, it } from "vitest";
import { ReplayCamera } from "../../../src/client/replay/ReplayCamera";
import { fitBesidePanel } from "../../../src/client/scenario/editor/EditorSession";
import { PANEL_WIDTH } from "../../../src/client/scenario/editor/EditorTools";

/** Where the map's left and right edges are on screen. */
function edges(width: number, height: number) {
  const camera = new ReplayCamera(1000, 500);
  fitBesidePanel(camera, width, height);
  const x = (mapX: number) => (mapX - camera.x) * camera.zoom + width / 2;
  return { left: x(0), right: x(1000) };
}

describe("fitBesidePanel", () => {
  it("centres the map in the room the panel leaves", () => {
    const { left, right } = edges(1440, 900);
    const room = 1440 - PANEL_WIDTH;
    expect(left).toBeGreaterThan(0);
    expect(right).toBeLessThan(room);
    expect((left + right) / 2).toBeCloseTo(room / 2);
  });

  it("uses the whole of a narrow screen", () => {
    const { left, right } = edges(400, 800);
    expect((left + right) / 2).toBeCloseTo(200);
  });
});
