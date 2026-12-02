import { GameMode } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { OvertimeBar } from "../../src/client/hud/layers/OvertimeBar";
import { SpawnBarVisibleEvent } from "../../src/client/hud/layers/SpawnTimer";
import { SendWinnerEvent } from "../../src/client/Transport";
import type { GameView, PlayerView } from "../../src/client/view";

// Keys pass through with their params appended, so assertions can check both
// which string is shown and what it was filled with.
vi.mock("../../src/client/Utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/client/Utils")>()),
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}|${Object.values(params).join(",")}` : key,
}));

function player(name: string, tiles: number): PlayerView {
  return {
    id: () => name,
    displayName: () => name,
    numTilesOwned: () => tiles,
    isAlive: () => true,
    team: () => null,
  } as unknown as PlayerView;
}

function createBar({
  elapsedSeconds = 31 * 60,
  myPlayer = null as PlayerView | null,
  players = [player("Alice", 425), player("Bob", 300)],
} = {}) {
  const state = { elapsedSeconds };
  const game = {
    myPlayer: () => myPlayer,
    config: () => ({
      overtimeConfig: () => ({
        enabled: true,
        startMinutes: 30,
        dropPercentPerMinute: 1,
      }),
      percentageTilesOwnedToWin: () => 70,
      gameConfig: () => ({ gameMode: GameMode.FFA }),
    }),
    elapsedGameSeconds: () => state.elapsedSeconds,
    numLandTiles: () => 1000,
    numTilesWithFallout: () => 0,
    playerViews: () => players,
  } as unknown as GameView;

  const bar = new OvertimeBar();
  bar.game = game;
  bar.eventBus = new EventBus();
  document.body.appendChild(bar);
  const dispose = bar.init();
  return { bar, state, dispose };
}

describe("OvertimeBar", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.body.className = "";
  });

  it("shows the readout and reserves its room at the top in overtime", async () => {
    const { bar } = createBar();
    await bar.updateComplete;

    expect(bar.style.display).toBe("");
    expect(bar.textContent).toContain("overtime.to_win|70");
    expect(bar.textContent).toContain("overtime.first_place|Alice,42");
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(true);
  });

  it("colors the fill red when an opponent leads", async () => {
    const { bar } = createBar({ myPlayer: player("Bob", 300) });
    await bar.updateComplete;

    expect(bar.querySelector(".bg-red-500\\/50")).not.toBeNull();
    expect(bar.querySelector(".bg-green-500\\/50")).toBeNull();
  });

  it("stays hidden and reserves no room before the start minute", async () => {
    const { bar, state } = createBar({ elapsedSeconds: 60 });
    await bar.updateComplete;

    expect(bar.style.display).toBe("none");
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(false);

    state.elapsedSeconds = 31 * 60;
    bar.tick();
    await bar.updateComplete;
    expect(bar.style.display).toBe("");
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(true);
  });

  it("moves under the spawn bar as soon as it shows", async () => {
    const { bar } = createBar();
    await bar.updateComplete;
    bar.eventBus.emit(new SpawnBarVisibleEvent(true));
    await bar.updateComplete;

    expect(bar.style.top).toBe("7px");
  });

  it("goes away once there's a winner, and when the game is disposed", async () => {
    const { bar } = createBar();
    await bar.updateComplete;
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(true);

    bar.eventBus.emit(new SendWinnerEvent(null as never, {}));
    await bar.updateComplete;
    expect(bar.style.display).toBe("none");
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(false);

    const again = createBar();
    await again.bar.updateComplete;
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(true);
    again.dispose();
    await again.bar.updateComplete;
    expect(document.body.classList.contains("overtime-bar-shown")).toBe(false);
  });

  it("takes its listeners off the shared bus when the game ends", () => {
    const { bar, dispose } = createBar();
    // The client reuses one bus across games; init/dispose cycles must not
    // pile up listeners on it.
    bar.init();
    const listeners = (
      bar.eventBus as unknown as {
        listeners: Map<unknown, unknown[]>;
      }
    ).listeners;
    for (const event of [SendWinnerEvent, SpawnBarVisibleEvent]) {
      expect(listeners.get(event)).toHaveLength(1);
    }
    dispose(); // stale disposer from the first init: a no-op
    expect(listeners.get(SpawnBarVisibleEvent)).toHaveLength(1);
    bar.dispose();
    for (const event of [SendWinnerEvent, SpawnBarVisibleEvent]) {
      expect(listeners.get(event)).toHaveLength(0);
    }
  });
});
