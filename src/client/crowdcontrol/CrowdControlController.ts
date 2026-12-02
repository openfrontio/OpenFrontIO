import { CrowdControlTimedEffect } from "@openfront/engine-api/Schemas";
import { EventBus } from "@openfront/shared/EventBus";
import { TransformHandler } from "../TransformHandler";
import { SendCrowdControlIntentEvent } from "../Transport";
import { showToast, translateText } from "../Utils";
import { GameView } from "../view";
import {
  clampDurationSec,
  CrowdControlScreenEffect,
  CrowdControlScreenEffects,
  CrowdControlTimedGameEffects,
  gameEffectApplies,
  isGameEffect,
  isScreenEffect,
  isTimedGameEffect,
} from "./CrowdControlEffects";
import {
  CrowdControlEffectRequest,
  CrowdControlOutcome,
  CrowdControlService,
} from "./CrowdControlService";

const TICK_MS = 250;
const SHAKE_PX = 6;

const FILTERS: Partial<Record<TimedEffect, string>> = {
  grayscale: "grayscale(1)",
  blur: "blur(4px)",
  invert_colors: "invert(1)",
};

type TimedEffect = CrowdControlScreenEffect | CrowdControlTimedEffect;

// Timed gameplay effects run their course in the engine; they're tracked here
// only to report them to Crowd Control and to refuse a second one meanwhile.
interface ActiveEffect {
  requestID: string;
  effect: TimedEffect;
  remainingMs: number;
}

export class CrowdControlController {
  private active = new Map<string, ActiveEffect>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private shakeFrame: number | null = null;
  private lastTickAt = 0;
  private paused = false;

  constructor(
    private service: CrowdControlService,
    private gameView: GameView,
    private eventBus: EventBus,
    private transformHandler: TransformHandler,
    private canvas: HTMLElement,
  ) {}

  start(): void {
    const config = this.gameView.config();
    if (config.isReplay() || config.isIntentionalSpectator()) return;
    this.service.setEffectHandler({
      apply: (r) => this.apply(r),
      cancel: (id) => this.end(id, false),
    });
    this.lastTickAt = performance.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.service.enterGame();
    this.reportAvailability();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    for (const id of [...this.active.keys()]) this.end(id, true);
    this.service.setEffectHandler(null);
    this.service.leaveGame();
  }

  private apply(request: CrowdControlEffectRequest): CrowdControlOutcome {
    const id = request.effectID;
    if (!isScreenEffect(id) && !isGameEffect(id)) {
      return { status: "failPermanent", message: "Unknown effect" };
    }
    const config = this.gameView.config();
    const me = this.gameView.myPlayer();
    if (me === null || !me.hasSpawned() || !me.isAlive()) {
      return { status: "failTemporary", message: "Player is not in play" };
    }
    if (this.gameView.isPaused()) {
      return { status: "failTemporary", message: "Game is paused" };
    }

    let outcome: CrowdControlOutcome;
    if (isGameEffect(id)) {
      if (config.gameConfig().crowdControl !== true) {
        return {
          status: "failTemporary",
          message: "Gameplay effects are off in this game",
        };
      }
      if (this.gameView.inSpawnPhase()) {
        return { status: "failTemporary", message: "Game has not started" };
      }
      if (!gameEffectApplies(id, me)) {
        return { status: "failTemporary", message: "Nothing to affect" };
      }
      if (isTimedGameEffect(id)) {
        if (this.isRunning(id)) {
          return { status: "failTemporary", message: "Already running" };
        }
        const sec = clampDurationSec(
          request.durationSec ?? CrowdControlTimedGameEffects[id].durationSec,
        );
        this.eventBus.emit(new SendCrowdControlIntentEvent(id, sec));
        outcome = this.track(request.requestID, id, sec * 1000);
      } else {
        this.eventBus.emit(new SendCrowdControlIntentEvent(id));
        outcome = { status: "success" };
      }
    } else {
      outcome = this.applyScreenEffect(request, id);
      if (outcome.status !== "success" && outcome.status !== "timed") {
        return outcome;
      }
    }

    showToast(
      translateText("crowd_control.toast", {
        name: request.requester ?? translateText("crowd_control.a_viewer"),
        effect: translateText(`crowd_control.effect.${id}`),
      }),
      "green",
    );
    return outcome;
  }

  private applyScreenEffect(
    request: CrowdControlEffectRequest,
    effect: CrowdControlScreenEffect,
  ): CrowdControlOutcome {
    const defaultSec = CrowdControlScreenEffects[effect].durationSec;
    if (defaultSec === null) {
      if (effect === "zoom_out") this.transformHandler.centerAll();
      return { status: "success" };
    }
    if (this.isRunning(effect)) {
      return { status: "failTemporary", message: "Already running" };
    }
    return this.track(
      request.requestID,
      effect,
      (request.durationSec ?? defaultSec) * 1000,
    );
  }

  private isRunning(effect: TimedEffect): boolean {
    for (const a of this.active.values()) {
      if (a.effect === effect) return true;
    }
    return false;
  }

  private track(
    requestID: string,
    effect: TimedEffect,
    durationMs: number,
  ): CrowdControlOutcome {
    this.active.set(requestID, { requestID, effect, remainingMs: durationMs });
    this.render();
    return { status: "timed", durationMs };
  }

  private tick(): void {
    const now = performance.now();
    const elapsed = now - this.lastTickAt;
    this.lastTickAt = now;

    this.reportAvailability();
    const paused = this.gameView.isPaused();
    if (paused !== this.paused) {
      this.paused = paused;
      for (const a of this.active.values()) {
        this.service.reportTimed(
          a.requestID,
          paused ? "timedPause" : "timedResume",
          a.remainingMs,
        );
      }
    }
    if (paused) return;

    for (const a of [...this.active.values()]) {
      a.remainingMs -= elapsed;
      if (a.remainingMs <= 0) this.end(a.requestID, true);
    }
  }

  private reportAvailability(): void {
    const me = this.gameView.myPlayer();
    const screen =
      me !== null &&
      me.hasSpawned() &&
      me.isAlive() &&
      !this.gameView.isPaused();
    this.service.setAvailable("screen", screen);
    this.service.setAvailable(
      "gameplay",
      screen &&
        this.gameView.config().gameConfig().crowdControl === true &&
        !this.gameView.inSpawnPhase(),
    );
  }

  // report is false when Crowd Control already knows the effect ended.
  private end(requestID: string, report: boolean): void {
    if (!this.active.delete(requestID)) return;
    if (report) this.service.reportTimed(requestID, "timedEnd");
    this.render();
  }

  private render(): void {
    const effects = new Set([...this.active.values()].map((a) => a.effect));
    this.canvas.style.filter = [...effects]
      .map((e) => FILTERS[e])
      .filter((f) => f !== undefined)
      .join(" ");

    if (effects.has("screen_shake") && this.shakeFrame === null) {
      const shake = () => {
        const dx = (Math.random() * 2 - 1) * SHAKE_PX;
        const dy = (Math.random() * 2 - 1) * SHAKE_PX;
        this.canvas.style.translate = `${dx}px ${dy}px`;
        this.shakeFrame = requestAnimationFrame(shake);
      };
      shake();
    } else if (!effects.has("screen_shake") && this.shakeFrame !== null) {
      cancelAnimationFrame(this.shakeFrame);
      this.shakeFrame = null;
      this.canvas.style.translate = "";
    }
  }
}
