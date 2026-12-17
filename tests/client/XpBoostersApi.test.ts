import type { XpBooster } from "@openfront/shared/ApiSchemas";
import { describe, expect, it } from "vitest";
import {
  activeBooster,
  activeXpBooster,
  boosterKind,
  boosterKinds,
} from "../../src/client/XpBoostersApi";

function booster(over: Partial<XpBooster>): XpBooster {
  return {
    id: "1",
    kind: "xp",
    multiplierPermille: 2000,
    chargesTotal: 3,
    chargesLeft: 3,
    state: "unused",
    source: "steam_dlc",
    grantedAt: 1,
    activatedAt: null,
    ...over,
  };
}

describe("boosterKind", () => {
  it("knows XP and Caps boosters, and nothing else", () => {
    expect(boosterKind(booster({ kind: "xp" }))).toBe("xp");
    expect(boosterKind(booster({ kind: "caps" }))).toBe("caps");
    expect(boosterKind(booster({ kind: "gold" }))).toBeNull();
  });
});

describe("activeBooster", () => {
  const list = [
    booster({ id: "c", kind: "caps", state: "active" }),
    booster({ id: "x", kind: "xp", state: "queued" }),
  ];

  it("finds the active booster of the kind asked for", () => {
    expect(activeBooster(list, "caps")?.id).toBe("c");
    expect(activeBooster(list, "xp")).toBeNull();
  });

  it("never takes a Caps booster for the XP one", () => {
    expect(activeXpBooster(list)).toBeNull();
  });
});

describe("boosterKinds", () => {
  it("lists the kinds held, XP first, skipping ones it doesn't know", () => {
    expect(
      boosterKinds([
        booster({ kind: "caps" }),
        booster({ kind: "gold" }),
        booster({ kind: "xp" }),
      ]),
    ).toEqual(["xp", "caps"]);
    expect(boosterKinds(undefined)).toEqual([]);
  });
});
