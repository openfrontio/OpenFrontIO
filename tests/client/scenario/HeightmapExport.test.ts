// @vitest-environment node
/**
 * Heightmap export (docs/ScenarioEditor.md, "Terrain"): the PNG's pixels
 * import back to the same terrain.
 */

import { heightmapImage } from "../../../src/client/scenario/HeightmapExport";
import { heightmapDocument } from "../../../src/client/scenario/HeightmapImport";
import {
  IMPASSABLE,
  land,
  MAX_ELEVATION,
  newScenarioDocument,
  WATER,
} from "../../../src/client/scenario/ScenarioDocument";

describe("heightmapImage", () => {
  test("imports back to the same terrain", () => {
    const doc = newScenarioDocument("Round trip", 100, 104);
    // Every authored value, in a pattern that isn't aligned to the rows.
    const values = [WATER, IMPASSABLE];
    for (let e = 0; e <= MAX_ELEVATION; e++) values.push(land(e));
    doc.terrain.forEach((_, t) => {
      doc.terrain[t] = values[(t * 7 + Math.floor(t / 13)) % values.length];
    });

    const rgba = heightmapImage(doc);
    const back = heightmapDocument(
      "Round trip",
      doc.width,
      doc.height,
      new Uint8Array(rgba.buffer),
    );

    expect(back.terrain).toEqual(doc.terrain);
  });

  test("water is transparent, impassable black, land grey by elevation", () => {
    const doc = newScenarioDocument("Pixels", 100, 100);
    doc.terrain[1] = IMPASSABLE;
    doc.terrain[2] = land(0);
    doc.terrain[3] = land(MAX_ELEVATION);

    const px = (t: number) => [
      ...heightmapImage(doc).subarray(t * 4, t * 4 + 4),
    ];
    expect(px(0)).toEqual([0, 0, 0, 0]);
    expect(px(1)).toEqual([0, 0, 0, 255]);
    expect(px(2)).toEqual([140, 140, 140, 255]);
    expect(px(3)).toEqual([200, 200, 200, 255]);
  });
});
