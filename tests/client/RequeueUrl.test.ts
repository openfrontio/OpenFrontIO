import { GameMode, RankedType } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, it, vi } from "vitest";
import {
  consumeRequeueUrl,
  requeueModeForGame,
  requeueModeFromParam,
} from "../../src/client/RequeueUrl";

const loc = (search: string, hash = "") => ({ search, pathname: "/", hash });

describe("requeueModeFromParam", () => {
  it.each([
    ["", "1v1"],
    ["2v2", "2v2"],
    ["casual1v1", "casual1v1"],
    ["casual2v2", "casual2v2"],
    ["bogus", "1v1"],
  ] as const)("maps %j to %s", (param, mode) => {
    expect(requeueModeFromParam(param)).toBe(mode);
  });

  it.each(["ffa", "clanwars"])("does not requeue the retired %s", (param) => {
    expect(requeueModeFromParam(param)).toBeNull();
  });
});

describe("consumeRequeueUrl", () => {
  it("leaves a URL without the param alone", () => {
    const replace = vi.fn();
    expect(consumeRequeueUrl(loc("?foo=1"), replace)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each(["ffa", "clanwars"])(
    "?requeue=%s opens no matchmaking, not 1v1, and still strips the param",
    (mode) => {
      const replace = vi.fn();
      expect(
        consumeRequeueUrl(loc(`?requeue=${mode}&foo=1`, "#x"), replace),
      ).toBeNull();
      expect(replace).toHaveBeenCalledWith("/?foo=1#x");
    },
  );

  it("keeps a bare ?requeue as 1v1", () => {
    const replace = vi.fn();
    expect(consumeRequeueUrl(loc("?requeue"), replace)).toBe("1v1");
    expect(replace).toHaveBeenCalledWith("/");
  });
});

describe("requeueModeForGame", () => {
  it.each([
    [RankedType.OneVOne, "1v1"],
    [RankedType.TwoVTwo, "2v2"],
  ] as const)("requeues %s as %s", (rankedType, mode) => {
    expect(requeueModeForGame({ rankedType, gameMode: GameMode.FFA })).toBe(
      mode,
    );
  });

  it.each([
    [GameMode.FFA, "casual1v1"],
    [GameMode.Team, "casual2v2"],
  ] as const)("requeues a casual %s match as %s", (gameMode, mode) => {
    expect(requeueModeForGame({ matchmade: true, gameMode })).toBe(mode);
  });

  it("offers no requeue for ranked FFA, Clan Wars or an unranked game", () => {
    expect(
      requeueModeForGame({
        rankedType: RankedType.FreeForAll,
        gameMode: GameMode.FFA,
      }),
    ).toBeNull();
    expect(
      requeueModeForGame({
        rankedType: RankedType.ClanWars,
        matchmade: true,
        gameMode: GameMode.Team,
      }),
    ).toBeNull();
    expect(requeueModeForGame({ gameMode: GameMode.FFA })).toBeNull();
    expect(requeueModeForGame({ gameMode: GameMode.Team })).toBeNull();
  });
});
