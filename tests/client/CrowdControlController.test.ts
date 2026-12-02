import { EventBus } from "@openfront/shared/EventBus";
import { CrowdControlController } from "../../src/client/crowdcontrol/CrowdControlController";
import {
  CrowdControlEffectHandler,
  CrowdControlService,
} from "../../src/client/crowdcontrol/CrowdControlService";
import { TransformHandler } from "../../src/client/TransformHandler";
import { SendCrowdControlIntentEvent } from "../../src/client/Transport";
import { GameView } from "../../src/client/view";

function harness(opts: { crowdControl?: boolean } = {}) {
  let paused = false;
  const gameView = {
    config: () => ({
      isReplay: () => false,
      isIntentionalSpectator: () => false,
      gameConfig: () => ({ crowdControl: opts.crowdControl }),
    }),
    myPlayer: () => ({ hasSpawned: () => true, isAlive: () => true }),
    isPaused: () => paused,
    inSpawnPhase: () => false,
  } as unknown as GameView;

  let handler: CrowdControlEffectHandler | null = null;
  const reports: [string, string, number | undefined][] = [];
  const games: (boolean | "left")[] = [];
  const service = {
    enterGame: (gameplay: boolean) => games.push(gameplay),
    leaveGame: () => games.push("left"),
    setEffectHandler: (h: CrowdControlEffectHandler | null) => (handler = h),
    reportTimed: (id: string, status: string, ms?: number) =>
      reports.push([id, status, ms]),
  } as unknown as CrowdControlService;

  const eventBus = new EventBus();
  const intents: string[] = [];
  eventBus.on(SendCrowdControlIntentEvent, (e) => intents.push(e.effect));
  const transform = { centerAll: vi.fn() } as unknown as TransformHandler;
  const canvas = document.createElement("canvas");

  const controller = new CrowdControlController(
    service,
    gameView,
    eventBus,
    transform,
    canvas,
  );
  controller.start();
  const apply = (effectID: string, durationSec: number | null = null) =>
    handler!.apply({
      requestID: effectID,
      effectID,
      durationSec,
      requester: null,
    });
  return {
    controller,
    apply,
    canvas,
    reports,
    games,
    intents,
    transform,
    setPaused: (p: boolean) => (paused = p),
    handler: () => handler,
  };
}

describe("CrowdControlController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("sends gameplay effects as intents only in opted-in games", () => {
    const off = harness();
    expect(off.apply("plague").status).toBe("failTemporary");
    expect(off.intents).toEqual([]);
    off.controller.stop();

    const on = harness({ crowdControl: true });
    expect(on.apply("plague")).toEqual({ status: "success" });
    expect(on.intents).toEqual(["plague"]);
    on.controller.stop();
  });

  test("holds a Crowd Control session for the length of the game", () => {
    const off = harness();
    off.controller.stop();
    expect(off.games).toEqual([false, "left"]);

    const on = harness({ crowdControl: true });
    on.apply("blur", 20);
    on.controller.stop();
    expect(on.games).toEqual([true, "left"]);
    // Running effects are ended before the session closes.
    expect(on.reports).toEqual([["blur", "timedEnd", undefined]]);
  });

  test("refuses effects it does not know", () => {
    const h = harness();
    expect(h.apply("explode").status).toBe("failPermanent");
    h.controller.stop();
  });

  test("runs a timed screen effect for the requested time", () => {
    const h = harness();
    expect(h.apply("grayscale", 2)).toEqual({
      status: "timed",
      durationMs: 2_000,
    });
    expect(h.canvas.style.filter).toBe("grayscale(1)");
    expect(h.apply("grayscale").status).toBe("failTemporary");

    vi.advanceTimersByTime(2_250);
    expect(h.canvas.style.filter).toBe("");
    expect(h.reports).toEqual([["grayscale", "timedEnd", undefined]]);
    h.controller.stop();
  });

  test("holds timed effects while the game is paused", () => {
    const h = harness();
    h.apply("blur", 2);
    vi.advanceTimersByTime(1_000);
    h.setPaused(true);
    vi.advanceTimersByTime(5_000);
    expect(h.reports.map((r) => r[1])).toEqual(["timedPause"]);
    expect(h.canvas.style.filter).toBe("blur(4px)");
    expect(h.apply("grayscale").status).toBe("failTemporary");

    h.setPaused(false);
    vi.advanceTimersByTime(1_500);
    expect(h.reports.map((r) => r[1])).toEqual([
      "timedPause",
      "timedResume",
      "timedEnd",
    ]);
    h.controller.stop();
  });

  test("a streamer cancel ends the effect without reporting back", () => {
    const h = harness();
    h.apply("invert_colors", 20);
    h.handler()!.cancel("invert_colors");
    expect(h.canvas.style.filter).toBe("");
    expect(h.reports).toEqual([]);
    h.controller.stop();
  });

  test("stopping the game ends running effects", () => {
    const h = harness();
    h.apply("blur", 20);
    h.controller.stop();
    expect(h.reports).toEqual([["blur", "timedEnd", undefined]]);
    expect(h.handler()).toBeNull();
    expect(h.canvas.style.filter).toBe("");
  });

  test("zoom_out recentres the camera at once", () => {
    const h = harness();
    expect(h.apply("zoom_out")).toEqual({ status: "success" });
    expect(h.transform.centerAll).toHaveBeenCalled();
    h.controller.stop();
  });
});
