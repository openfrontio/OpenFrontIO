import { describe, expect, it } from "vitest";
import { publishChecks } from "../../../src/client/scenario/PublishChecks";
import {
  land,
  newScenarioDocument,
  type ScenarioDocument,
} from "../../../src/client/scenario/ScenarioDocument";

/** A document with nothing to say about it, as a scenario, a map or both. */
function ready(): ScenarioDocument {
  const doc = newScenarioDocument("Ready", 100, 100);
  doc.meta.description = "A test";
  doc.terrain.fill(land(0));
  doc.nations = [
    {
      id: "NATION01",
      name: "One",
      flag: null,
      troops: 0,
      gold: 0,
      playable: true,
      team: null,
    },
  ];
  doc.owners[5] = 1;
  doc.mapNations = [{ id: "NATION01", name: "One", flag: null, spawn: 5 }];
  return doc;
}
const types = (...args: Parameters<typeof publishChecks>) =>
  publishChecks(...args).map((c) => c.type);

describe("publishChecks", () => {
  it("has nothing to say about one that's ready", () => {
    expect(publishChecks(ready(), ["scenario"])).toEqual([]);
    expect(publishChecks(ready(), ["map"])).toEqual([]);
    expect(publishChecks(ready(), ["scenario", "map"])).toEqual([]);
  });

  it("blocks a scenario nobody can play, and not a map", () => {
    const doc = ready();
    doc.nations[0].playable = false;
    expect(publishChecks(doc, ["scenario"])).toEqual([
      { type: "no_playable", blocks: true },
    ]);
    expect(publishChecks(doc, ["map"])).toEqual([]);
  });

  it("blocks a map with a nation that has no spawn, and not a scenario", () => {
    const doc = ready();
    doc.mapNations[0].spawn = null;
    expect(publishChecks(doc, ["map"])).toEqual([
      { type: "no_spawn", blocks: true, nations: ["NATION01"] },
    ]);
    expect(publishChecks(doc, ["scenario"])).toEqual([]);
  });

  it("blocks a map with no land or a name no map can have", () => {
    const doc = ready();
    doc.terrain.fill(0);
    doc.owners.fill(0);
    doc.mapNations = [];
    doc.meta.name = "No/slashes";
    expect(types(doc, ["map"])).toEqual(["map_name", "map_no_land"]);
  });

  it("blocks both at once when their nations differ", () => {
    const doc = ready();
    doc.mapNations[0].name = "Other";
    expect(types(doc, ["scenario", "map"])).toEqual(["nations_differ"]);
    expect(types(doc, ["scenario"])).toEqual([]);
  });

  it("only warns about nations with no land and a missing description", () => {
    const doc = ready();
    doc.owners.fill(0);
    doc.meta.description = "  ";
    expect(publishChecks(doc, ["scenario"])).toEqual([
      { type: "no_land", blocks: false, nations: ["NATION01"] },
      { type: "no_description", blocks: false },
    ]);
  });
});
