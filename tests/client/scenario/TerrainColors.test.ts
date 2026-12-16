import { describe, expect, it } from "vitest";
import {
  elevationTrack,
  HIGHLAND,
  MOUNTAIN,
  terrainColors,
} from "../../../src/client/scenario/editor/TerrainColors";
import { MAX_ELEVATION } from "../../../src/client/scenario/ScenarioDocument";

describe("terrainColors", () => {
  it("has a colour for each elevation, changing hue at highland and mountain", () => {
    const { land } = terrainColors();
    expect(land).toHaveLength(MAX_ELEVATION + 1);
    const red = (c: string) => Number(/\d+/.exec(c)![0]);
    // Plains keep their red; highland and mountain step up from it.
    expect(red(land[HIGHLAND - 1])).toBe(red(land[0]));
    expect(red(land[HIGHLAND])).toBeGreaterThan(red(land[HIGHLAND - 1]));
    expect(red(land[MOUNTAIN])).toBeGreaterThan(red(land[MOUNTAIN - 1]));
  });

  it("covers the whole track", () => {
    const track = elevationTrack(terrainColors());
    expect(track).toContain(" 0% ");
    expect(track).toContain("100%)");
  });
});
