import { describe, expect, it } from "vitest";
import { ReplayCamera } from "../../../src/client/replay/ReplayCamera";
import {
  EDITOR_MIN_ZOOM,
  fitBesidePanel,
} from "../../../src/client/scenario/editor/EditorSession";
import { PANEL_WIDTH } from "../../../src/client/scenario/editor/EditorTools";

/** Where the map's left and right edges are on screen. */
function edges(width: number, height: number, mapWidth = 1000) {
  const camera = new ReplayCamera(mapWidth, mapWidth / 2, EDITOR_MIN_ZOOM);
  fitBesidePanel(camera, width, height);
  const x = (mapX: number) => (mapX - camera.x) * camera.zoom + width / 2;
  return { left: x(0), right: x(mapWidth) };
}

describe("fitBesidePanel", () => {
  it("centres the map in the room the panel leaves", () => {
    const { left, right } = edges(1440, 900);
    const room = 1440 - PANEL_WIDTH;
    expect(left).toBeGreaterThan(0);
    expect(right).toBeLessThan(room);
    expect((left + right) / 2).toBeCloseTo(room / 2);
  });

  it("shows the whole of the widest map beside the panel in a narrow window", () => {
    const { left, right } = edges(640, 800, 5000);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(640 - PANEL_WIDTH);
  });

  it("uses the whole of a narrow screen", () => {
    const { left, right } = edges(400, 800);
    expect((left + right) / 2).toBeCloseTo(200);
  });
});
