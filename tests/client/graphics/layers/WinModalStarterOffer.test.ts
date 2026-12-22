import { GameType } from "@openfront/engine-api/game/GameTypes";
import { afterEach, describe, expect, test, vi } from "vitest";
import { WinModal } from "../../../../src/client/hud/layers/WinModal";

// The win screen's starter pack offer (OPE-1091) is scheduled only while the
// screen shows a single-player win, read from the current result (isWin), not
// from "won at some point" (wonGame), which stays set after a win if the
// player plays on and dies.

type Scheduler = {
  starterOfferTimer: ReturnType<typeof setTimeout> | null;
  game: unknown;
  isWin: boolean;
  wonGame: boolean;
  isVisible: boolean;
};

function screen(over: Partial<Scheduler> & { gameType: GameType }): Scheduler {
  const { gameType, ...rest } = over;
  return {
    starterOfferTimer: null,
    game: { config: () => ({ gameConfig: () => ({ gameType }) }) },
    isWin: false,
    wonGame: false,
    isVisible: true,
    ...rest,
  };
}

const schedule = (s: Scheduler) =>
  (
    WinModal.prototype as unknown as {
      scheduleStarterOffer(this: Scheduler): void;
    }
  ).scheduleStarterOffer.call(s);

afterEach(() => {
  vi.useRealTimers();
});

describe("WinModal starter offer scheduling", () => {
  test("a single-player win schedules it", () => {
    vi.useFakeTimers();
    const s = screen({
      gameType: GameType.Singleplayer,
      isWin: true,
      wonGame: true,
    });
    schedule(s);
    expect(s.starterOfferTimer).not.toBeNull();
  });

  test("the defeat screen after a win doesn't", () => {
    const s = screen({
      gameType: GameType.Singleplayer,
      isWin: false,
      wonGame: true,
    });
    schedule(s);
    expect(s.starterOfferTimer).toBeNull();
  });

  test("a win in a public game doesn't", () => {
    const s = screen({ gameType: GameType.Public, isWin: true, wonGame: true });
    schedule(s);
    expect(s.starterOfferTimer).toBeNull();
  });
});
