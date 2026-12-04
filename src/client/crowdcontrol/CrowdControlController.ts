import {
  CrowdControlGameEffect,
  CrowdControlGameEffects,
  CrowdControlTimedEffect,
} from "@openfront/engine-api/Schemas";
import { EventBus } from "@openfront/shared/EventBus";
import { TransformHandler } from "../TransformHandler";
import {
  PauseGameIntentEvent,
  SendCrowdControlIntentEvent,
} from "../Transport";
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
  MYSTERY_BOX,
  Neighbourhood,
  neighbourhood,
} from "./CrowdControlEffects";
import {
  CrowdControlEffectRequest,
  CrowdControlOutcome,
  CrowdControlService,
} from "./CrowdControlService";

const TICK_MS = 250;
const NEIGHBOURHOOD_MS = 1_000;
const SHAKE_PX = 6;
// How long a pause this client sent counts before the view shows it, in case
// the server never takes it.
const PAUSE_SENT_MS = 5_000;

const FILTERS: Partial<Record<TimedEffect, string>> = {
  grayscale: "grayscale(1)",
  blur: "blur(4px)",
  invert_colors: "invert(1)",
};

type TimedEffect = CrowdControlScreenEffect | CrowdControlTimedEffect;

// Timed gameplay effects run their course in the engine; they're tracked here
// only to report them to Crowd Control and to refuse a second one meanwhile.
// They count down in game time, as the engine does, so game speed and a
// lagging worker can't end them early here and let a second one stack.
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
  private lastGameTick = 0;
  private paused = false;
  // Read off the main thread, so apply can stay synchronous and two requests
  // arriving together can't both pass the same check.
  private near: Neighbourhood | null = null;
  private nearReadAt = -Infinity;
  private nearPending = false;
  // The server pauses as soon as a pause intent reaches it and drops every
  // other intent until it resumes, before the view shows the pause. So a
  // pause this client sent counts from the moment it's sent, and stops for
  // effects cancelled meanwhile wait for the resume.
  private pauseSent: boolean | null = null;
  private pauseSentAt = 0;
  private pendingStops = new Set<CrowdControlTimedEffect>();
  private onPauseSent = (e: PauseGameIntentEvent) => {
    this.pauseSent = e.paused;
    this.pauseSentAt = performance.now();
  };

  constructor(
    private service: CrowdControlService,
    private gameView: GameView,
    private eventBus: EventBus,
    private transformHandler: TransformHandler,
    private canvas: HTMLElement,
    private acceptsIntents: () => boolean,
  ) {}

  start(): void {
    const config = this.gameView.config();
    if (config.isReplay() || config.isIntentionalSpectator()) return;
    this.service.setEffectHandler({
      apply: (r) => this.apply(r),
      cancel: (id) => this.end(id, false),
    });
    this.lastTickAt = performance.now();
    this.lastGameTick = this.gameView.ticks();
    this.eventBus.on(PauseGameIntentEvent, this.onPauseSent);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.service.enterGame();
    this.reportAvailability();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.eventBus.off(PauseGameIntentEvent, this.onPauseSent);
    for (const id of [...this.active.keys()]) this.end(id, true);
    this.service.setEffectHandler(null);
    this.service.leaveGame();
  }

  private apply(request: CrowdControlEffectRequest): CrowdControlOutcome {
    const id = request.effectID;
    const gameplay = isGameEffect(id) || id === MYSTERY_BOX;
    if (!isScreenEffect(id) && !gameplay) {
      return { status: "failPermanent", message: "Unknown effect" };
    }
    const me = this.gameView.myPlayer();
    if (me === null || !me.hasSpawned() || !me.isAlive()) {
      return { status: "failTemporary", message: "Player is not in play" };
    }
    if (this.isPaused()) {
      return { status: "failTemporary", message: "Game is paused" };
    }

    let outcome: CrowdControlOutcome;
    let name = translateText(`crowd_control.effect.${id}`);
    if (isScreenEffect(id)) {
      outcome = this.applyScreenEffect(request, id);
      if (outcome.status !== "success" && outcome.status !== "timed") {
        return outcome;
      }
    } else {
      if (this.gameView.config().gameConfig().crowdControl !== true) {
        return {
          status: "failTemporary",
          message: "Gameplay effects are off in this game",
        };
      }
      if (this.gameView.inSpawnPhase()) {
        return { status: "failTemporary", message: "Game has not started" };
      }
      if (!this.acceptsIntents()) {
        return {
          status: "failTemporary",
          message: "Not connected to the game",
        };
      }
      let effect: CrowdControlGameEffect;
      if (isGameEffect(id)) {
        if (isTimedGameEffect(id) && this.isRunning(id)) {
          return { status: "failTemporary", message: "Already running" };
        }
        if (!gameEffectApplies(id, me, this.gameView, this.near)) {
          return { status: "failTemporary", message: "Nothing to affect" };
        }
        effect = id;
      } else {
        const options = CrowdControlGameEffects.filter(
          (e) =>
            !(isTimedGameEffect(e) && this.isRunning(e)) &&
            gameEffectApplies(e, me, this.gameView, this.near),
        );
        if (options.length === 0) {
          return { status: "failTemporary", message: "Nothing to affect" };
        }
        effect = options[Math.floor(Math.random() * options.length)];
        name = translateText("crowd_control.mystery_box_result", {
          effect: translateText(`crowd_control.effect.${effect}`),
        });
      }
      outcome = this.sendGameEffect(
        request.requestID,
        effect,
        effect === id ? request.durationSec : null,
      );
    }

    showToast(
      translateText("crowd_control.toast", {
        name: request.requester ?? translateText("crowd_control.a_viewer"),
        effect: name,
      }),
      "green",
    );
    return outcome;
  }

  private sendGameEffect(
    requestID: string,
    effect: CrowdControlGameEffect,
    durationSec: number | null,
  ): CrowdControlOutcome {
    if (!isTimedGameEffect(effect)) {
      this.eventBus.emit(new SendCrowdControlIntentEvent(effect));
      return { status: "success" };
    }
    const sec = clampDurationSec(
      durationSec ?? CrowdControlTimedGameEffects[effect].durationSec,
    );
    this.eventBus.emit(new SendCrowdControlIntentEvent(effect, sec));
    return this.track(requestID, effect, sec * 1000);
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

  private isPaused(): boolean {
    return (
      this.gameView.isPaused() ||
      (this.pauseSent === true &&
        performance.now() - this.pauseSentAt < PAUSE_SENT_MS)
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
    const gameTick = this.gameView.ticks();
    const gameElapsed =
      (gameTick - this.lastGameTick) * this.gameView.config().msPerTick();
    this.lastGameTick = gameTick;

    this.reportAvailability();
    this.readNeighbourhood(now);
    const paused = this.gameView.isPaused();
    if (paused !== this.paused) {
      this.paused = paused;
      this.pauseSent = null;
      for (const a of this.active.values()) {
        this.service.reportTimed(
          a.requestID,
          paused ? "timedPause" : "timedResume",
          a.remainingMs,
        );
      }
    }
    if (paused) return;
    if (!this.isPaused()) {
      for (const effect of this.pendingStops) {
        this.eventBus.emit(
          new SendCrowdControlIntentEvent(effect, undefined, true),
        );
      }
      this.pendingStops.clear();
    }

    for (const a of [...this.active.values()]) {
      a.remainingMs -= isTimedGameEffect(a.effect) ? gameElapsed : elapsed;
      if (a.remainingMs <= 0) this.end(a.requestID, true);
    }
  }

  private readNeighbourhood(now: number): void {
    const me = this.gameView.myPlayer();
    if (
      this.nearPending ||
      now - this.nearReadAt < NEIGHBOURHOOD_MS ||
      me === null ||
      !me.isAlive() ||
      this.gameView.config().gameConfig().crowdControl !== true
    ) {
      return;
    }
    this.nearPending = true;
    this.nearReadAt = now;
    me.borderTiles()
      .then(({ borderTiles }) => {
        this.near = neighbourhood(this.gameView, me, borderTiles);
      })
      .catch((e) => console.warn("Crowd Control border read failed", e))
      .finally(() => {
        this.nearPending = false;
      });
  }

  private reportAvailability(): void {
    const me = this.gameView.myPlayer();
    const screen =
      me !== null && me.hasSpawned() && me.isAlive() && !this.isPaused();
    this.service.setAvailable("screen", screen);
    this.service.setAvailable(
      "gameplay",
      screen &&
        this.gameView.config().gameConfig().crowdControl === true &&
        !this.gameView.inSpawnPhase(),
    );
  }

  // report is false when the streamer cancelled the effect, so Crowd Control
  // already knows it ended but the engine doesn't.
  private end(requestID: string, report: boolean): void {
    const active = this.active.get(requestID);
    if (active === undefined) return;
    this.active.delete(requestID);
    if (report) {
      this.service.reportTimed(requestID, "timedEnd");
    } else if (isTimedGameEffect(active.effect)) {
      if (this.isPaused()) {
        this.pendingStops.add(active.effect);
      } else {
        this.eventBus.emit(
          new SendCrowdControlIntentEvent(active.effect, undefined, true),
        );
      }
    }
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
