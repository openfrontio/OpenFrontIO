import { describe, expect, it, vi } from "vitest";
import {
  draftPixels,
  loadDraftThumbnails,
  saveDraftThumbnail,
} from "../../../src/client/scenario/DraftThumbnails";
import {
  IMPASSABLE,
  land,
  newScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";

describe("a draft's picture", () => {
  it("shrinks the map to fit, keeping its shape", () => {
    const { width, height, rgba } = draftPixels(
      newScenarioDocument("Wide", 2000, 1000),
    );
    expect([width, height]).toEqual([400, 200]);
    expect(rgba).toHaveLength(400 * 200 * 4);
  });

  it("doesn't enlarge a small map", () => {
    const { width, height } = draftPixels(
      newScenarioDocument("Small", 100, 200),
    );
    expect([width, height]).toEqual([100, 200]);
  });

  it("draws land, water and impassable terrain where they are", () => {
    const doc = newScenarioDocument("Map", 100, 100);
    doc.terrain[10 * 100 + 5] = land(0);
    doc.terrain[10 * 100 + 6] = IMPASSABLE;
    const { rgba } = draftPixels(doc);
    const pixel = (x: number, y: number) =>
      [...rgba.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4)].join();
    expect(pixel(5, 10)).toBe("190,220,138,255");
    expect(pixel(6, 10)).toBe("0,0,0,0");
    expect(pixel(7, 10)).toBe("71,133,181,255");
  });

  it("does without where the browser can't keep or draw them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // jsdom has neither IndexedDB nor a canvas.
    await saveDraftThumbnail("AAAAAAAA", newScenarioDocument("M", 100, 100));
    expect(await loadDraftThumbnails(["AAAAAAAA"])).toEqual(new Map());
    warn.mockRestore();
  });
});
