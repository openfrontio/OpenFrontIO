import { GameMode, RankedType } from "@openfront/engine-api/game/GameTypes";
import { matchRules } from "@openfront/engine-api/game/MatchRules";
import { describe, expect, it } from "vitest";

describe("matchRules", () => {
  it("is a ranked game's own type", () => {
    expect(
      matchRules({ rankedType: RankedType.ClanWars, gameMode: GameMode.Team }),
    ).toBe(RankedType.ClanWars);
  });

  it("gives a casual match the ranked type it copies", () => {
    expect(matchRules({ matchmade: true, gameMode: GameMode.FFA })).toBe(
      RankedType.OneVOne,
    );
    expect(matchRules({ matchmade: true, gameMode: GameMode.Team })).toBe(
      RankedType.TwoVTwo,
    );
  });

  it("is undefined for any other game", () => {
    expect(matchRules({ gameMode: GameMode.FFA })).toBeUndefined();
    expect(
      matchRules({ matchmade: false, gameMode: GameMode.Team }),
    ).toBeUndefined();
  });
});
