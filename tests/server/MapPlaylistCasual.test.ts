import { RankedType } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, it } from "vitest";
import { MapPlaylist } from "../../src/server/MapPlaylist";

describe("MapPlaylist casual configs", () => {
  it("a casual 1v1 is the ranked 1v1 with no ranked type", () => {
    const config = new MapPlaylist().get1v1Config({ ranked: false });
    expect(config.rankedType).toBeUndefined();
    expect(config.matchmade).toBe(true);
    expect(config.maxPlayers).toBe(2);
    expect(new MapPlaylist().get1v1Config().rankedType).toBe(
      RankedType.OneVOne,
    );
  });

  it("a casual 2v2 is the ranked 2v2 with no ranked type", () => {
    const config = new MapPlaylist().get2v2Config({ ranked: false });
    expect(config.rankedType).toBeUndefined();
    expect(config.matchmade).toBe(true);
    expect(config.maxPlayers).toBe(4);
    expect(config.playerTeams).toBe(2);
    expect(new MapPlaylist().get2v2Config().rankedType).toBe(
      RankedType.TwoVTwo,
    );
  });
});
