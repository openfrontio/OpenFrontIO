import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/Translate", async () => {
  const en = (await import("../../resources/lang/en.json")).default as any;
  return {
    translateText: (key: string) =>
      key.split(".").reduce((o: any, k) => o?.[k], en) ?? key,
  };
});

import { UserSettings } from "../../src/client/UserSettings";
import { visibleCosmetics } from "../../src/client/view/CosmeticVisibility";
import { makeGameView, makePlayerView } from "../util/viewStubs";

function setSetting(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  (
    UserSettings as unknown as { cache: Map<string, string | null> }
  ).cache.clear();
}

// A Mod in clan ABC, as another player sees them.
function bob() {
  return makePlayerView({
    game: makeGameView({ myClientID: "client-me" }),
    data: {
      clientID: "client-bob",
      name: "bob",
      displayName: "[ABC] bob",
      clanTag: "ABC",
    },
    cosmetics: { staff: "mod" },
  });
}

describe("PlayerView staff tag", () => {
  beforeEach(() => {
    localStorage.clear();
    setSetting("settings.anonymousNames", null);
  });

  it("shows the staff tag in place of the clan tag, keeping the real clan", () => {
    const p = bob();
    expect(p.staffRole()).toBe("mod");
    expect(p.displayName()).toBe("[MOD] bob");
    expect(p.clanTag()).toBe("ABC");
    expect(p.name()).toBe("bob");
  });

  it("leaves a player who isn't staff as they were", () => {
    const p = makePlayerView({
      data: { name: "amy", displayName: "[ABC] amy", clanTag: "ABC" },
    });
    expect(p.staffRole()).toBeNull();
    expect(p.displayName()).toBe("[ABC] amy");
  });

  it("shows nothing staff-related while anonymous names are on", () => {
    setSetting("settings.anonymousNames", "true");
    const p = bob();
    expect(p.staffRole()).toBeNull();
    expect(p.displayName()).not.toContain("MOD");
    expect(p.displayName()).not.toContain("bob");
  });

  it("keeps the staff tag when cosmetics are hidden, like the check", () => {
    for (const showFrom of ["none", "self", "teammates"] as const) {
      expect(
        visibleCosmetics(
          { staff: "mod", verified: true },
          { showFrom },
          "other",
        ),
      ).toEqual({ staff: "mod", verified: true });
    }
    expect(
      visibleCosmetics(
        { staff: "admin", flag: "x" },
        { flags: false },
        "other",
      ),
    ).toEqual({ staff: "admin" });
  });
});
