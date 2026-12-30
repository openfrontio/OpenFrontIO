import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import { CloseReason } from "@openfront/shared/CloseCodes";
import { describe, expect, it, vi } from "vitest";
import type { AnalyticsEvent } from "../../../src/client/tracking/Analytics";
import {
  lobbyKind,
  PlayTracking,
} from "../../../src/client/tracking/PlayTracking";

const GAME_ID = "AbCd1234";

function config(fields: Partial<GameConfig> = {}): GameConfig {
  return {
    gameType: GameType.Public,
    gameMode: GameMode.FFA,
    ...fields,
  } as GameConfig;
}

function setup(opts: { skip?: boolean } = {}) {
  const track = vi.fn<(e: AnalyticsEvent) => void>();
  const flush = vi.fn();
  let now = 1_000_000;
  let lost = false;
  const play = new PlayTracking(GAME_ID, () => lost, {
    events: { track, flush },
    now: () => now,
    skip: opts.skip,
  });
  return {
    play,
    flush,
    tracked: () => track.mock.calls.map((c) => c[0]),
    wait: (seconds: number) => (now += seconds * 1000),
    disconnect: () => (lost = true),
  };
}

describe("lobbyKind", () => {
  it("reads the kind from the config, as player_games does", () => {
    expect(lobbyKind(config())).toBe("public");
    expect(lobbyKind(config({ gameType: GameType.Private }))).toBe("private");
    expect(lobbyKind(config({ gameType: GameType.Singleplayer }))).toBe(
      "singleplayer",
    );
    expect(lobbyKind(config({ rankedType: "1v1" as never }))).toBe("ranked");
    expect(lobbyKind(config({ matchmade: true }))).toBe("casual");
  });
});

describe("PlayTracking", () => {
  it("tracks a lobby that starts and a game that finishes, once each", () => {
    const t = setup();
    t.play.joined(config({ gameMode: GameMode.Team }), false);
    t.play.joined(config(), false);
    t.wait(42);
    t.play.started();
    t.play.started();
    t.wait(600);
    t.play.finished();
    // The end screen left open, then closed.
    t.wait(30);
    t.play.left();
    window.dispatchEvent(new Event("pagehide"));
    expect(t.tracked()).toEqual([
      { event: "lobby_join", kind: "public", mode: "team" },
      { event: "lobby_exit", seconds: 42, outcome: "started" },
      {
        event: "game_leave",
        seconds: 600,
        outcome: "finished",
        game_id: GAME_ID,
      },
    ]);
  });

  it("sends nothing for a join the server never admitted", () => {
    const t = setup();
    t.play.joined(undefined, false);
    t.play.joined(config(), true);
    t.play.refused("full-lobby");
    t.play.failed();
    t.play.left();
    window.dispatchEvent(new Event("pagehide"));
    expect(t.tracked()).toEqual([]);
  });

  it("ends the lobby for a player who is a spectator when the game starts", () => {
    const t = setup();
    t.play.joined(config(), false);
    t.wait(30);
    t.play.spectating();
    t.play.started();
    t.play.finished();
    t.play.left();
    window.dispatchEvent(new Event("pagehide"));
    expect(t.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 30, outcome: "spectating" },
    ]);
    expect(t.flush).not.toHaveBeenCalled();
  });

  it("sends nothing for a replay", () => {
    const t = setup({ skip: true });
    t.play.joined(config(), false);
    t.play.started();
    t.play.left();
    expect(t.tracked()).toEqual([]);
  });

  it.each([
    ["kick_reason.duplicate_session", "kicked"],
    ["kick_reason.match_cancelled", "kicked"],
    [CloseReason.HostClosedLobby, "kicked"],
    [CloseReason.HostEndedMatch, "kicked"],
    ["version_mismatch", "error"],
    ["something else", "error"],
  ])("counts a lobby that got %s as %s", (error, outcome) => {
    const t = setup();
    t.play.joined(config(), false);
    t.wait(5);
    t.play.refused(error);
    t.play.left();
    expect(t.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 5, outcome },
    ]);
  });

  it("counts a game that failed to start as an error once the player leaves", () => {
    const t = setup();
    t.play.joined(config(), false);
    t.play.failed();
    expect(t.tracked()).toHaveLength(1);
    t.wait(8);
    t.play.left();
    expect(t.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 8, outcome: "error" },
    ]);
  });

  it("still tracks a game whose start failed and then recovered", () => {
    const t = setup();
    t.play.joined(config(), false);
    t.play.failed();
    t.play.started();
    t.play.left();
    expect(t.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 0, outcome: "started" },
      { event: "game_leave", seconds: 0, outcome: "quit", game_id: GAME_ID },
    ]);
  });

  it("counts leaving the lobby as left, or error once disconnected", () => {
    const left = setup();
    left.play.joined(config(), false);
    left.wait(3);
    left.play.left();
    expect(left.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 3, outcome: "left" },
    ]);

    const lost = setup();
    lost.play.joined(config(), false);
    lost.disconnect();
    lost.play.left();
    expect(lost.tracked().slice(1)).toEqual([
      { event: "lobby_exit", seconds: 0, outcome: "error" },
    ]);
  });

  it("counts leaving a running game as quit, or disconnected once the connection is gone", () => {
    const quit = setup();
    quit.play.joined(config(), false);
    quit.play.started();
    quit.wait(90);
    quit.play.left();
    quit.play.finished();
    expect(quit.tracked().slice(2)).toEqual([
      { event: "game_leave", seconds: 90, outcome: "quit", game_id: GAME_ID },
    ]);

    const lost = setup();
    lost.play.joined(config(), false);
    lost.play.started();
    lost.disconnect();
    lost.play.left();
    expect(lost.tracked().slice(2)).toEqual([
      {
        event: "game_leave",
        seconds: 0,
        outcome: "disconnected",
        game_id: GAME_ID,
      },
    ]);
  });

  it("counts closing the page as leaving, and flushes", () => {
    const t = setup();
    t.play.joined(config({ gameType: GameType.Singleplayer }), false);
    t.play.started();
    t.wait(12);
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    expect(t.tracked().slice(2)).toEqual([
      { event: "game_leave", seconds: 12, outcome: "quit", game_id: GAME_ID },
    ]);
    expect(t.flush).toHaveBeenCalledTimes(1);
  });

  it("doesn't count hiding the tab as leaving", () => {
    const t = setup();
    t.play.joined(config(), false);
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    delete (document as { visibilityState?: unknown }).visibilityState;
    expect(t.tracked()).toHaveLength(1);
    t.play.left();
    expect(t.tracked()).toHaveLength(2);
  });

  it("never throws into the game", () => {
    const track = vi.fn(() => {
      throw new Error("boom");
    });
    const play = new PlayTracking(
      GAME_ID,
      () => {
        throw new Error("boom");
      },
      { events: { track, flush: track } },
    );
    expect(() => {
      play.joined(config(), false);
      play.refused("x");
      play.failed();
      play.started();
      play.finished();
      play.left();
      window.dispatchEvent(new Event("pagehide"));
    }).not.toThrow();
  });
});
