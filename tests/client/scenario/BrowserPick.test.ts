import { describe, expect, it } from "vitest";
import { browserPickFrom } from "../../../src/client/scenario/BrowserPick";

const entry = { id: "a", name: "A", description: "", version: 1 };

describe("browserPickFrom", () => {
  it("reads a pick from open() args", () => {
    expect(browserPickFrom({ pick: { kind: "map", entry } })).toEqual({
      kind: "map",
      entry,
    });
  });

  it.each([
    ["no args", undefined],
    ["no pick", {}],
    // What the URL hash would carry: never an object.
    ["a string", { pick: "map" }],
    ["an unknown kind", { pick: { kind: "mod", entry } }],
    [
      "an entry missing its version",
      { pick: { kind: "scenario", entry: { ...entry, version: "1" } } },
    ],
  ])("is null for %s", (_, args) => {
    expect(
      browserPickFrom(args as Record<string, unknown> | undefined),
    ).toBeNull();
  });
});
