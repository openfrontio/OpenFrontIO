import { ADMIN_BOT_CLIENT_ID, Intent } from "@openfront/engine-api/Schemas";
import { createGameWireContext } from "@openfront/shared/ZbinWire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cid,
  makeClient,
  makeGame,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

describe("GameServer while paused", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("holds crowd_control intents for the resume and drops the rest", () => {
    const game = makeGame({ config: { crowdControl: true } });
    const player = makeClient({ clientID: cid("streamer") });
    game.joinClient(player);
    startGame(game);

    const admin = {
      clientID: ADMIN_BOT_CLIENT_ID,
      isLobbyCreator: false,
      isAdmin: true,
      isAdminBot: true,
    };
    const asPlayer = {
      clientID: player.clientID,
      isLobbyCreator: false,
      isAdmin: false,
      isAdminBot: false,
    };
    const stop: Intent = {
      type: "crowd_control",
      effect: "famine",
      seed: 7,
      stop: true,
    };

    game.handleIntent({ type: "toggle_pause", paused: true }, admin);
    expect(game.handleIntent(stop, asPlayer).status).toBe(200);
    expect(game.handleIntent({ type: "spawn", tile: 1 }, asPlayer).status).toBe(
      200,
    );
    vi.advanceTimersByTime(1_000);
    game.handleIntent({ type: "toggle_pause", paused: false }, admin);

    const ctx = createGameWireContext([{ clientID: player.clientID }]);
    const turns = mockWsOf(player)
      .sent(ctx)
      .flatMap((m) => (m.type === "turn" ? [m.turn] : []));
    const resume = turns.find((t) =>
      t.intents.some((i) => i.type === "toggle_pause" && !i.paused),
    );
    expect(resume?.intents.map((i) => i.type)).toEqual([
      "crowd_control",
      "toggle_pause",
    ]);
    expect(
      turns.flatMap((t) => t.intents).filter((i) => i.type === "spawn"),
    ).toEqual([]);
  });
});
