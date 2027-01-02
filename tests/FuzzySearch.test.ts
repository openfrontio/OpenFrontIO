import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "../src/client/FuzzySearch";

describe("fuzzyMatch", () => {
  it("matches empty pattern against any text", () => {
    expect(fuzzyMatch("", "Alice")).toBe(true);
    expect(fuzzyMatch("   ", "Bob")).toBe(true);
  });

  it("matches case-insensitive substrings", () => {
    expect(fuzzyMatch("lic", "Alice")).toBe(true);
    expect(fuzzyMatch("ALICE", "alice.1234")).toBe(true);
  });

  it("matches ordered subsequences", () => {
    expect(fuzzyMatch("ace", "Alice")).toBe(true);
    expect(fuzzyMatch("flp", "Flipflop")).toBe(true);
  });

  it("rejects out-of-order or missing characters", () => {
    expect(fuzzyMatch("eca", "Alice")).toBe(false);
    expect(fuzzyMatch("xyz", "Alice")).toBe(false);
  });
});
