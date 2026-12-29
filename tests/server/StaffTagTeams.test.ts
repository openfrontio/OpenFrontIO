import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import { ServerStartGameMessage } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../../src/server/Client";
import {
  cid,
  makeClient,
  makeGame,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

function startMessage(c: Client): ServerStartGameMessage {
  const msg = mockWsOf(c)
    .sent()
    .find((m): m is ServerStartGameMessage => m.type === "start");
  if (!msg) throw new Error(`No start message sent to ${c.clientID}`);
  return msg;
}

// The staff tag is display only: a Mod in a clan stays on their clan's team.
describe("staff tag and teams", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("keeps a staff member on their clan's team, with the real clan tag", () => {
    const game = makeGame({
      config: {
        gameType: GameType.Private,
        gameMode: GameMode.Team,
        playerTeams: 2,
        nations: "disabled",
      },
    });
    const mod = makeClient({
      clientID: cid("stm"),
      clanTag: "ABC",
      cosmetics: { staff: "mod" },
    });
    const mate = makeClient({ clientID: cid("sta"), clanTag: "ABC" });
    const others = [
      makeClient({ clientID: cid("sx1"), clanTag: "XYZ" }),
      makeClient({ clientID: cid("sx2"), clanTag: "XYZ" }),
    ];
    for (const c of [mod, mate, ...others]) game.joinClient(c);
    startGame(game);

    const players = startMessage(others[0]).gameStartInfo.players;
    const of = (c: Client) => players.find((p) => p.clientID === c.clientID)!;
    expect(of(mod).teamIndex).toBeDefined();
    expect(of(mod).teamIndex).toBe(of(mate).teamIndex);
    expect(of(mod).teamIndex).not.toBe(of(others[0]).teamIndex);
    expect(of(mod).clanTag).toBe("ABC");
    expect(of(mod).cosmetics?.staff).toBe("mod");
  });
});
