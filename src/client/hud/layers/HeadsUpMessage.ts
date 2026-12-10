import {
  GameMode,
  GameType,
  PlayerType,
  RankedType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { matchRules } from "@openfront/engine-api/game/MatchRules";
import { THRONE_BUILD_TICKS } from "@openfront/engine-lib/game/KingOfTheHill";
import { LitElement, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { Controller } from "../../Controller";
import { translateText } from "../../Utils";
import { GameView } from "../../view";

const COLLUSION_WARNING_CLOSED_KEY = "hasClosedCollusionWarning";
const OPENFRONT_MESSAGE_CLASSES =
  "inline-flex items-center justify-center min-h-8 lg:min-h-10 w-fit max-w-[90vw] hud-panel rounded-md lg:rounded-lg text-white text-md lg:text-xl px-3 lg:px-4 py-1 text-center break-words";

type ThroneAlert = {
  id: number;
  end: number;
  key: "own" | "teammate" | "enemy" | "spectator";
};
type KothGameNotice = "pregame" | "pause" | "immunity" | "overtime" | "spawn";
type KothNoticeKey = number | "toast" | KothGameNotice;

@customElement("heads-up-message")
export class HeadsUpMessage extends LitElement implements Controller {
  public game: GameView;

  @state()
  private isVisible = false;

  @state()
  private hasClosedCollusionWarning =
    localStorage.getItem(COLLUSION_WARNING_CLOSED_KEY) !== null;

  @state()
  private isPaused = false;

  @state()
  private isImmunityActive = false;

  @state()
  private isOvertimeNotice = false;

  // How long the overtime announcement banner stays up after the start minute.
  private static readonly OVERTIME_NOTICE_SECONDS = 5;

  @state()
  private toastMessage: string | import("lit").TemplateResult | null = null;
  @state()
  private toastColor: "green" | "red" = "green";
  private toastAtThroneSpawn = false;
  private healthOffsetObserver?: MutationObserver;
  private toastTimeout: number | null = null;
  private toastPointerId: number | null = null;
  private toastDragStart = { x: 0, y: 0 };
  @state()
  private toastDragOffset = { x: 0, y: 0 };

  private kothThroneAlerts: ThroneAlert[] = [];
  private readonly kothNoticeOrder = new Set<KothNoticeKey>();

  private static readonly TOAST_DISMISS_DISTANCE = 80;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      "show-message",
      this.handleShowMessage as EventListener,
    );
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.healthOffsetObserver?.disconnect();
    window.removeEventListener(
      "show-message",
      this.handleShowMessage as EventListener,
    );
    if (this.toastTimeout !== null) {
      clearTimeout(this.toastTimeout);
    }
  }

  private dismissToast = () => {
    if (this.toastTimeout !== null) {
      clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.toastPointerId = null;
    this.toastDragOffset = { x: 0, y: 0 };
    this.toastMessage = null;
    this.toastAtThroneSpawn = false;
    this.kothNoticeOrder.delete("toast");
  };

  private handleShowMessage = (event: CustomEvent) => {
    const { message, duration, color, placement } = event.detail ?? {};
    if (
      typeof message === "string" ||
      (message && typeof message.values === "object")
    ) {
      if (this.game?.config().isKingOfTheHill()) {
        if (message !== this.toastMessage) this.kothNoticeOrder.delete("toast");
        if (message) this.kothNoticeOrder.add("toast");
      }
      this.toastMessage = message;
      this.toastColor = color === "red" ? "red" : "green";
      this.toastAtThroneSpawn = placement === "throne-spawn";
      this.toastPointerId = null;
      this.toastDragOffset = { x: 0, y: 0 };
      this.requestUpdate();
      if (this.toastTimeout !== null) {
        clearTimeout(this.toastTimeout);
      }
      this.toastTimeout = window.setTimeout(
        this.dismissToast,
        typeof duration === "number" ? (duration ?? 2000) : 2000,
      );
    }
  };

  private onToastPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || this.toastPointerId !== null) return;
    this.toastPointerId = event.pointerId;
    this.toastDragStart = { x: event.clientX, y: event.clientY };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  private onToastPointerMove = (event: PointerEvent) => {
    if (event.pointerId !== this.toastPointerId) return;
    this.toastDragOffset = {
      x: event.clientX - this.toastDragStart.x,
      y: event.clientY - this.toastDragStart.y,
    };
  };

  private onToastPointerUp = (event: PointerEvent) => {
    if (event.pointerId !== this.toastPointerId) return;
    const distance = Math.hypot(
      event.clientX - this.toastDragStart.x,
      event.clientY - this.toastDragStart.y,
    );
    if (distance >= HeadsUpMessage.TOAST_DISMISS_DISTANCE) {
      this.dismissToast();
      return;
    }
    this.toastPointerId = null;
    this.toastDragOffset = { x: 0, y: 0 };
  };

  private onToastPointerCancel = (event: PointerEvent) => {
    if (event.pointerId !== this.toastPointerId) return;
    this.toastPointerId = null;
    this.toastDragOffset = { x: 0, y: 0 };
  };

  init() {
    this.healthOffsetObserver?.disconnect();
    this.style.removeProperty("--game-health-offset");
    this.kothNoticeOrder.clear();
    if (this.game.config().isKingOfTheHill()) {
      this.watchPlayerInfoHealthOffset();
      if (this.toastMessage) this.kothNoticeOrder.add("toast");
      this.tick();
      return;
    }
    this.isVisible = true;
    this.requestUpdate();
  }

  private watchPlayerInfoHealthOffset() {
    const playerInfo = document.querySelector<HTMLElement>(
      "player-info-overlay",
    );
    if (!playerInfo) return;

    // The connection and performance indicators offset the top HUD panels.
    // Keep that clearance while giving the hover panel a fixed height budget.
    const sync = () => {
      this.style.setProperty(
        "--game-health-offset",
        playerInfo.style.getPropertyValue("--game-health-offset"),
      );
    };
    this.healthOffsetObserver = new MutationObserver(sync);
    this.healthOffsetObserver.observe(playerInfo, {
      attributeFilter: ["style"],
    });
    sync();
  }

  tick() {
    const updates = this.game.updatesSinceLastTick();
    const pauseUpdates = updates?.[GameUpdateType.GamePaused];
    if (pauseUpdates && pauseUpdates.length > 0) {
      this.isPaused = pauseUpdates[pauseUpdates.length - 1].paused;
    }

    const spawning = this.game.inSpawnPhase();
    const showImmunityHudDuration = 10 * 10;
    const spawnEnd = this.game.config().numSpawnPhaseTurns();
    const ticksSinceSpawnEnd = this.game.ticks() - spawnEnd;

    this.isImmunityActive =
      this.game.config().hasExtendedSpawnImmunity() &&
      !spawning &&
      this.game.isSpawnImmunityActive() &&
      ticksSinceSpawnEnd < showImmunityHudDuration;

    // Announce overtime in this banner (not the toast, which is a brief
    // notification slot). Window-based rather than a fired-once flag, so a
    // late joiner or replay seek doesn't get a stale announcement long after
    // the start minute.
    const overtime = this.game.config().overtimeConfig();
    const overtimeStart = overtime.startMinutes * 60;
    const elapsed = this.game.elapsedGameSeconds();
    this.isOvertimeNotice =
      overtime.enabled &&
      !spawning &&
      elapsed >= overtimeStart &&
      elapsed < overtimeStart + HeadsUpMessage.OVERTIME_NOTICE_SECONDS;

    // The onboarding tutorial's own card says where to spawn.
    this.isVisible =
      (spawning && this.game.config().gameConfig().tutorial !== true) ||
      this.isPaused ||
      this.isImmunityActive ||
      this.isOvertimeNotice;
    if (this.game.config().isKingOfTheHill()) {
      this.updateKothNotices(spawning);
    }
    this.requestUpdate();
  }

  private getMessage(): string {
    if (this.isPaused) {
      if (this.game.config().gameConfig().gameType === GameType.Singleplayer) {
        return translateText("heads_up_message.singleplayer_game_paused");
      } else {
        return translateText("heads_up_message.multiplayer_game_paused");
      }
    }
    if (this.isImmunityActive) {
      return translateText("heads_up_message.pvp_immunity_active", {
        seconds: Math.round(this.game.config().spawnImmunityDuration() / 10),
      });
    }
    if (this.isOvertimeNotice) {
      return translateText("overtime.started");
    }
    if (
      this.game.config().isReplay() ||
      this.game.config().isIntentionalSpectator()
    ) {
      return this.game.config().isRandomSpawn()
        ? translateText("heads_up_message.random_spawn_spectator")
        : translateText("heads_up_message.choose_spawn_spectator");
    }
    return this.game.config().isRandomSpawn()
      ? translateText("heads_up_message.random_spawn")
      : translateText("heads_up_message.choose_spawn");
  }

  private onCloseCollusionWarning = (): void => {
    localStorage.setItem(COLLUSION_WARNING_CLOSED_KEY, "true");
    this.hasClosedCollusionWarning = true;
    this.requestUpdate();
  };

  private getKothGameNotice(
    spawning: boolean,
    ended: boolean,
  ): KothGameNotice | null {
    if (spawning && !ended) return "pregame";
    if (this.isPaused) return "pause";
    if (this.isImmunityActive) return "immunity";
    if (this.isOvertimeNotice) return "overtime";
    return this.isVisible ? "spawn" : null;
  }

  private updateKothNotices(spawning: boolean) {
    const ended = this.game.gameOver();
    if (this.toastAtThroneSpawn && (!spawning || ended)) this.dismissToast();
    this.kothThroneAlerts = spawning || ended ? [] : this.closestThroneAlerts();
    const active = new Set<KothNoticeKey>(
      this.kothThroneAlerts.map(({ id }) => id),
    );
    if (this.toastMessage) active.add("toast");
    const gameNotice = this.getKothGameNotice(spawning, ended);
    if (gameNotice !== null) active.add(gameNotice);

    // Keep each visible card in its arrival position as the countdowns tick.
    for (const key of this.kothNoticeOrder) {
      if (!active.has(key)) this.kothNoticeOrder.delete(key);
    }
    for (const key of active) this.kothNoticeOrder.add(key);
  }

  private closestThroneAlerts(): ThroneAlert[] {
    const config = this.game.config();
    const player =
      config.isIntentionalSpectator() || config.isReplay()
        ? null
        : this.game.myPlayer();
    const isTeamGame = config.gameConfig().gameMode === GameMode.Team;
    const closest = new Map<"friendly" | "enemy" | "spectator", ThroneAlert>();
    for (const throne of this.game.units(UnitType.Throne)) {
      const start = throne.state.constructionStartTick;
      if (!throne.isActive() || !throne.isUnderConstruction() || start === null)
        continue;
      const owner = throne.owner();
      if (owner.type() === PlayerType.Bot) continue;
      const key =
        player === null
          ? "spectator"
          : owner.smallID() === player.smallID()
            ? "own"
            : isTeamGame && player.isOnSameTeam(owner)
              ? "teammate"
              : "enemy";
      const side = key === "own" || key === "teammate" ? "friendly" : key;
      const candidate: ThroneAlert = {
        id: throne.id(),
        end: start + THRONE_BUILD_TICKS,
        key,
      };
      const current = closest.get(side);
      if (
        !current ||
        candidate.end < current.end ||
        (candidate.end === current.end && candidate.id < current.id)
      )
        closest.set(side, candidate);
    }
    return [...closest.values()].sort((a, b) => a.end - b.end || a.id - b.id);
  }

  private renderThroneAlert({ id, end, key }: ThroneAlert) {
    const timer = translateText("king_of_the_hill.seconds", {
      seconds: Math.max(0, Math.ceil((end - this.game.ticks()) / 10)),
    });
    const spectator = key === "spectator";
    const enemy = key === "enemy";
    const background = spectator
      ? "var(--color-gray-800)"
      : `color-mix(in srgb, var(--color-gray-800), var(${enemy ? "--color-red-500" : "--color-green-500"}) 25%)`;
    const timerKey = spectator
      ? "king_of_the_hill.spectator_throne_countdown"
      : enemy
        ? "king_of_the_hill.enemy_throne_win_timer"
        : "king_of_the_hill.throne_win_timer";
    return html`<div
      data-throne-alert=${key}
      data-throne-id=${id}
      class="w-fit min-w-0 max-w-full rounded-md border px-3 py-2 text-center font-sans text-sm wrap-anywhere leading-snug text-white lg:rounded-lg lg:text-base ${
        spectator
          ? "border-white/20"
          : enemy
            ? "border-red-500/30"
            : "border-green-500/30"
      }"
      style="background: ${background};"
    >
      <strong>${translateText(`king_of_the_hill.${key}_throne`)}</strong>
      <span class="font-normal tabular-nums">
        ${translateText(timerKey, { timer })}
      </span>
    </div>`;
  }

  private renderKothHud() {
    // Leave room for the player card and both timer bars, even before hover.
    return html`<div
      data-heads-up-stack
      class="pointer-events-none fixed left-1/2 z-[1002] flex w-[90vw] -translate-x-1/2 flex-col items-center"
      style="top: calc(var(--koth-player-info-bottom) + var(--koth-hud-gap) + var(--game-health-offset, 0px)); gap: var(--koth-hud-gap);"
    >
      ${repeat(
        this.kothNoticeOrder,
        (key) => key,
        (key) => {
          if (key === "toast") {
            return this.toastAtThroneSpawn ? null : this.renderKothToast();
          }
          if (typeof key === "string") {
            return this.renderKothOpenFrontMessages(key === "pregame");
          }
          const alert = this.kothThroneAlerts.find(({ id }) => id === key);
          return alert ? this.renderThroneAlert(alert) : null;
        },
      )}
    </div>`;
  }

  private renderKothToast(atThroneSpawn = false, reserveSpace = false) {
    const spacer = atThroneSpawn && !this.toastAtThroneSpawn;
    return html`<div
      ?data-game-toast=${!spacer}
      ?data-koth-spawn-warning-slot=${reserveSpace}
      ?inert=${spacer}
      data-game-input-pass-through
      class="pointer-events-auto max-w-full touch-none select-none cursor-grab active:cursor-grabbing ${spacer ? "invisible" : ""}"
      @pointerdown=${this.onToastPointerDown}
      @pointermove=${this.onToastPointerMove}
      @pointerup=${this.onToastPointerUp}
      @pointercancel=${this.onToastPointerCancel}
      @contextmenu=${(e: MouseEvent) => e.preventDefault()}
    >
      <div
        data-game-toast-content
        ?data-koth-spawn-warning=${atThroneSpawn}
        class="rounded-md border px-3 py-2 text-center font-sans text-sm font-medium tabular-nums wrap-anywhere leading-snug text-white lg:text-base ${atThroneSpawn ? "hud-panel" : ""}"
        style="${atThroneSpawn ? "" : "background: #1e293b; backdrop-filter: none;"} border-color: ${this.toastColor === "red" ? "rgba(239,68,68,0.5)" : "rgba(34,197,94,0.5)"};
          transform: translate3d(${this.toastDragOffset.x}px, ${Math.max(0, this.toastDragOffset.y)}px, 0);
          transition: ${this.toastPointerId === null ? "transform 180ms ease-out" : "none"};"
      >
        ${spacer ? translateText("king_of_the_hill.spawn_blocked") : this.toastMessage}
      </div>
    </div>`;
  }

  private renderKothOpenFrontMessages(showInstructions: boolean) {
    if (showInstructions) {
      const collusion = this.renderCollusionWarning(true);
      const reserveSpace =
        collusion !== null && !this.game.config().isRandomSpawn();
      return html`${this.renderGameInstruction(true)}
      ${this.toastAtThroneSpawn || reserveSpace ? this.renderKothToast(true, reserveSpace) : null}
      ${collusion}`;
    }
    if (!this.isVisible) return null;

    return html`<div
      data-openfront-messages
      class="${OPENFRONT_MESSAGE_CLASSES} flex-col gap-1"
      style="word-wrap: break-word; hyphens: auto;"
    >
      ${
        this.isVisible
          ? html`<div data-game-instruction class="max-w-full">
              ${this.getMessage()}
            </div>`
          : null
      }
    </div>`;
  }

  private renderGameInstruction(inThroneSpawn = false) {
    if (!this.isVisible && !inThroneSpawn) return null;
    return html`<div
      ?data-game-instruction=${!inThroneSpawn}
      ?data-openfront-messages=${inThroneSpawn}
      class="${inThroneSpawn ? "flex-col gap-1" : "fixed top-[15%] left-1/2 -translate-x-1/2 z-[799]"} ${OPENFRONT_MESSAGE_CLASSES}"
      style="word-wrap: break-word; hyphens: auto;"
      @contextmenu=${(e: MouseEvent) => e.preventDefault()}
    >
      ${
        inThroneSpawn
          ? html`<div data-koth-description class="max-w-full">
                ${translateText("king_of_the_hill.instructions")}
              </div>
              ${
                this.isVisible
                  ? html`<div data-game-instruction class="max-w-full">
                      ${this.getMessage()}
                    </div>`
                  : null
              }`
          : this.getMessage()
      }
    </div>`;
  }

  private renderCollusionWarning(inKothGroup = false) {
    const showCollusion =
      this.game?.inSpawnPhase() &&
      !this.game.config().isReplay() &&
      !this.game.config().isIntentionalSpectator() &&
      matchRules(this.game.config().gameConfig()) !== RankedType.OneVOne &&
      this.game.config().gameConfig().gameMode === GameMode.FFA &&
      this.game.config().gameConfig().gameType === GameType.Public &&
      !this.hasClosedCollusionWarning;
    if (!showCollusion) return null;

    return html`<div
      data-collusion-warning
      class="${inKothGroup ? "mt-[clamp(0.5rem,calc(10dvh-2.5rem),3.25rem)]" : "fixed top-[25%] left-1/2 -translate-x-1/2 z-[799]"} inline-flex flex-col items-center justify-center min-h-8 lg:min-h-10 w-fit max-w-[90vw] bg-amber-500/70 rounded-md lg:rounded-lg backdrop-blur-xs text-white text-md lg:text-xl px-3 lg:px-4 py-3 text-center break-words"
      style="word-wrap: break-word; hyphens: auto; pointer-events: auto;"
      @contextmenu=${(e: MouseEvent) => e.preventDefault()}
    >
      <div>${translateText("heads_up_message.ffa_collusion")}</div>
      <button
        class="mt-2 px-3 py-1 rounded bg-black/20 hover:bg-black/30 text-sm"
        @click=${this.onCloseCollusionWarning}
      >
        ${translateText("heads_up_message.dont_show_again")}
      </button>
    </div>`;
  }

  render() {
    if (this.game?.config().isKingOfTheHill()) return this.renderKothHud();
    return html`
      <div style="pointer-events: none;">
        ${
          this.toastMessage
            ? html`
                <div
                  data-game-toast
                  data-game-input-pass-through
                  class="fixed top-6 left-1/2 -translate-x-1/2 z-[1002]
                       max-w-[90vw] pointer-events-auto touch-none select-none
                       cursor-grab active:cursor-grabbing"
                  @pointerdown=${this.onToastPointerDown}
                  @pointermove=${this.onToastPointerMove}
                  @pointerup=${this.onToastPointerUp}
                  @pointercancel=${this.onToastPointerCancel}
                  @contextmenu=${(e: MouseEvent) => e.preventDefault()}
                >
                  <div
                    data-game-toast-content
                    class="px-6 py-4 rounded-xl"
                    style="min-width: 200px; text-align: center;
                  transform: translate3d(${this.toastDragOffset.x}px, ${
                      this.toastDragOffset.y
                    }px, 0);
                  transition: ${
                      this.toastPointerId === null
                        ? "transform 180ms cubic-bezier(0.4, 0, 0.2, 1)"
                        : "none"
                    };
                  background: ${
                      this.toastColor === "red"
                        ? "rgba(239,68,68,0.1)"
                        : "rgba(34,197,94,0.1)"
                    };
                  border: 1px solid ${
                      this.toastColor === "red"
                        ? "rgba(239,68,68,0.5)"
                        : "rgba(34,197,94,0.5)"
                    };
                  color: white;
                  box-shadow: 0 0 30px 0 ${
                      this.toastColor === "red"
                        ? "rgba(239,68,68,0.3)"
                        : "rgba(34,197,94,0.3)"
                    };
                  backdrop-filter: blur(12px);"
                  >
                    ${
                      typeof this.toastMessage === "string"
                        ? html`<span class="font-medium"
                            >${this.toastMessage}</span
                          >`
                        : this.toastMessage
                    }
                  </div>
                </div>
              `
            : null
        }
        ${this.renderGameInstruction()} ${this.renderCollusionWarning()}
      </div>
    `;
  }
}
