import { describe, expect, it } from "vitest";
import {
  newNation,
  newScenarioDocument,
  type ScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";
import { lacksPlayableNation } from "../../../src/client/scenario/ScenarioExport";

/** A document with one nation, playable or not. */
function withNation(playable: boolean): ScenarioDocument {
  const doc = newScenarioDocument("Export", 100, 100);
  doc.nations.push({ ...newNation(doc, (n) => `N${n}`), playable });
  return doc;
}

describe("lacksPlayableNation", () => {
  it("blocks a scenario with no playable nation", () => {
    expect(lacksPlayableNation(withNation(false), ["scenario"])).toBe(true);
    expect(
      lacksPlayableNation(newScenarioDocument("Empty", 100, 100), ["scenario"]),
    ).toBe(true);
  });

  it("allows a scenario with a playable nation", () => {
    expect(lacksPlayableNation(withNation(true), ["scenario"])).toBe(false);
  });

  it("allows a map alone, which has no nations to play", () => {
    expect(lacksPlayableNation(withNation(false), ["map"])).toBe(false);
  });

  it("blocks a scenario that is also a map with no playable nation", () => {
    expect(lacksPlayableNation(withNation(false), ["scenario", "map"])).toBe(
      true,
    );
    expect(lacksPlayableNation(withNation(true), ["scenario", "map"])).toBe(
      false,
    );
  });
});
