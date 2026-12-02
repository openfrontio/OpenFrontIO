import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import { overtimeReadout } from "../../components/OvertimePanel";
import { Controller } from "../../Controller";
import { SendWinnerEvent } from "../../Transport";
import { translateText } from "../../Utils";
import { GameView } from "../../view";
import { ImmunityBarVisibleEvent } from "./ImmunityTimer";
import { SpawnBarVisibleEvent } from "./SpawnTimer";

// Set on <body> while the strip shows. Below lg, styles.css turns it into
// --overtime-bar-offset, which the top HUD (leaderboard, timer, player card)
// adds to its top margin so the strip pushes it down instead of covering it.
const SHOWN_CLASS = "overtime-bar-shown";

/**
 * The Overtime readout below lg: a thin strip across the top of the screen,
 * under the spawn/immunity/team bars. The whole strip is the map's land: the
 * fill is first place's share, the orange line the share needed to win. On
 * phones, the panel under the timer (overtime-panel, lg and up) would cover
 * the open leaderboard, which runs under the timer there.
 */
@customElement("overtime-bar")
export class OvertimeBar extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;

  private isVisible = false;
  private hasWinner = false;
  private spawnBarVisible = false;
  private immunityBarVisible = false;
  private initGeneration = 0;
  private subscribedBus: EventBus | null = null;

  createRenderRoot() {
    this.style.position = "fixed";
    this.style.left = "0";
    this.style.width = "100%";
    this.style.height = "16px";
    this.style.zIndex = "1000";
    this.style.pointerEvents = "none";
    return this;
  }

  init() {
    const gen = ++this.initGeneration;
    this.unsubscribe();
    this.isVisible = true;
    this.hasWinner = false;
    this.spawnBarVisible = false;
    this.immunityBarVisible = false;
    this.subscribedBus = this.eventBus;
    this.eventBus.on(SendWinnerEvent, this.onWinner);
    this.eventBus.on(SpawnBarVisibleEvent, this.onSpawnBar);
    this.eventBus.on(ImmunityBarVisibleEvent, this.onImmunityBar);
    this.requestUpdate();
    return () => {
      if (gen === this.initGeneration) this.dispose();
    };
  }

  dispose() {
    this.initGeneration++;
    this.unsubscribe();
    this.isVisible = false;
    document.body.classList.remove(SHOWN_CLASS);
    this.requestUpdate();
  }

  // The bus outlives the game, so drop this game's listeners with it.
  private unsubscribe() {
    const bus = this.subscribedBus;
    if (bus === null) return;
    bus.off(SendWinnerEvent, this.onWinner);
    bus.off(SpawnBarVisibleEvent, this.onSpawnBar);
    bus.off(ImmunityBarVisibleEvent, this.onImmunityBar);
    this.subscribedBus = null;
  }

  // These re-render right away rather than on the next tick, so the strip
  // moves in step with the rest of the top HUD and goes away with the win.
  private onWinner = () => {
    this.hasWinner = true;
    this.requestUpdate();
  };

  private onSpawnBar = (e: SpawnBarVisibleEvent) => {
    this.spawnBarVisible = e.visible;
    this.requestUpdate();
  };

  private onImmunityBar = (e: ImmunityBarVisibleEvent) => {
    this.immunityBarVisible = e.visible;
    this.requestUpdate();
  };

  // Like the panel, the readout moves on once a second.
  getTickIntervalMs() {
    return 1000;
  }

  tick() {
    if (this.isVisible) this.requestUpdate();
  }

  render() {
    const r =
      this.isVisible && this.game && !this.hasWinner
        ? overtimeReadout(this.game)
        : null;
    document.body.classList.toggle(SHOWN_CLASS, r !== null);
    this.style.display = r !== null ? "" : "none";
    if (r === null) return html``;
    // Under the spawn and immunity bars, the same 7px each the rest of the
    // top HUD clears for them.
    this.style.top = `${(this.spawnBarVisible ? 7 : 0) + (this.immunityBarVisible ? 7 : 0)}px`;
    // Green when your own side is in front, or you have no side (spectators,
    // replays); red when another side is closest to winning.
    const fill = r.opponentLeads ? "bg-red-500/50" : "bg-green-500/50";

    return html`
      <div class="relative h-full w-full overflow-hidden bg-black/60">
        <div
          class="absolute inset-y-0 left-0 ${fill}"
          style="width:${Math.min(100, r.leaderPct)}%"
        ></div>
        <div
          class="absolute inset-y-0 w-0.5 bg-orange-400"
          style="left:${Math.min(100, r.requiredPct)}%"
        ></div>
        <div
          class="absolute inset-0 flex items-center justify-center gap-1.5 px-2 text-[10px] leading-none font-bold whitespace-nowrap text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.9)]"
        >
          <span class="shrink-0 tracking-wide text-orange-400 uppercase">
            ${translateText("overtime.title")}
          </span>
          <span class="shrink-0 text-orange-200">
            ${translateText("overtime.to_win", { pct: r.requiredPct })}
          </span>
          ${
            r.leader !== null
              ? html`<span class="min-w-0 truncate font-normal text-gray-200">
                  ${translateText("overtime.first_place", {
                    name: r.leader.name,
                    pct: r.leaderPctShown,
                  })}
                </span>`
              : ""
          }
        </div>
      </div>
    `;
  }
}
