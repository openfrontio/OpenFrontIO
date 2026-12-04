import { TileRef } from "@openfront/engine-api/game/GameMap";
import { GameMode, GameType, Gold } from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { ClientID } from "@openfront/engine-api/Schemas";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { renderNumber, renderTroops } from "@openfront/engine-lib/Format";
import {
  EventBus,
  type EventConstructor,
  type GameEvent,
} from "@openfront/shared/EventBus";
import { LitElement, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { Controller } from "../../Controller";
import {
  AttackRatioEvent,
  MouseMoveEvent,
  isForwardedClick,
} from "../../InputHandler";
import { UIState } from "../../UIState";
import { USER_SETTINGS_CHANGED_EVENT, UserSettings } from "../../UserSettings";
import { getGamesPlayed, translateText } from "../../Utils";
import { GameView } from "../../view";
import { PlayerView } from "../../view/PlayerView";
import "../../components/OfIcon";
import { TICKS_PER_SECOND, ticksToSeconds } from "../GameTicks";
import { OnboardingLowTroopsEvent } from "../Onboarding";
import { TutorialHighlight, TutorialHighlightEvent } from "../Tutorial";
import "./TroopTooltip";
// Safari before 17 has no popovers; the gold gain pop falls back to sitting
// inside the gold box there.
const supportsPopover = "showPopover" in HTMLElement.prototype;

// Look. Sizes, colours, radii and spacing of each part live here, so a
// change of look is one edit. The templates below only hold structure.
// In portrait on phones the panel runs to the bottom of the screen, so it's
// padded clear of the rounded corners there.
const PANEL =
  "relative w-full px-2 py-1 text-sm side-bar:px-5 side-bar:pb-[9px] lg:p-2";
// Below lg one row: gold, troop bar, ratio label, slider. In portrait the
// label and slider give way to the ratio button. From lg two rows, the rate
// chip over the ratio label in the first column. That column's 6.5rem is
// RATE's width: keep the two equal.
const GRID =
  "grid grid-cols-[auto_minmax(0,8fr)_auto_minmax(0,5fr)] items-center gap-x-2 side-bar:grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[6.5rem_minmax(0,1fr)_auto] lg:gap-y-1";
const CHIP = "flex h-6 items-center rounded-sm font-bold tabular-nums";
const BAR_TEXT_SHADOW = "drop-shadow-[0_1px_1px_rgba(0,0,0,0.8)]";
// The well is darker than the panel on purpose: it keeps the white numbers
// readable over a bright map when the HUD is see-through.
const TRACK = "rounded-sm border bg-black/40";
const TRACK_BORDER = {
  calm: "border-transparent",
  alert: "border-red-500",
} as const;
const TROOP_FILL = "bg-malibu-blue";
const TROOPS_OUT = "bg-sky-300";
// Below lg the count at the start and the max at the end, with the rate in
// the middle. From lg "count / max", centred on the slash.
const TROOPS_LINE = "gap-1 px-1.5";
const TROOPS = `text-xs font-bold text-white lg:text-base ${BAR_TEXT_SHADOW}`;
// A fixed width from lg, so the icon after the max does not move with it.
const MAX_TROOPS = "lg:w-14";
// In the middle of the bar below lg; from lg a chip in the grid's empty
// first column.
const RATE = `text-[11px] transition-colors duration-700 ${BAR_TEXT_SHADOW} lg:absolute lg:inset-y-0 lg:end-full lg:me-2 lg:w-[6.5rem] lg:justify-center lg:text-[13px] lg:drop-shadow-none`;
const RATE_TREND = {
  up: "text-green-400 lg:bg-green-400/12",
  down: "text-orange-400 lg:bg-orange-400/14",
} as const;
// As wide as its widest amount (999.9M), so the bar does not move as gold
// comes in.
const GOLD =
  "gap-1 bg-cyber-yellow/8 px-1.5 text-xs text-cyber-yellow min-w-18.5 lg:min-w-[5.5rem] lg:gap-1.5 lg:px-2 lg:text-sm";
// Just above the panel's edge, from the chip's start edge. On landscape phones
// the unit bar is the row above the panel, so the pops go beside the chip,
// toward the map. The pops share one grid cell.
const GOLD_POPS =
  "bottom-full start-1 mb-2 lg:start-1.5 lg:mb-3 justify-items-start sm:max-lg:landscape:top-0.5 sm:max-lg:landscape:bottom-auto sm:max-lg:landscape:start-auto sm:max-lg:landscape:end-full sm:max-lg:landscape:mb-0 sm:max-lg:landscape:me-4 sm:max-lg:landscape:justify-items-end";
// The top-layer box the pops are drawn in, laid over the chip.
const GOLD_POP_LAYER =
  "fixed inset-auto m-0 p-0 border-0 bg-transparent overflow-visible pointer-events-none";
// It grows from the side it is pinned to, and each newer pop lifts it a row
// (rank 0 is the newest, 3 the one a fourth gain pushed out). The rim keeps
// it readable on any terrain.
const GOLD_POP =
  "group col-start-1 row-start-1 origin-left sm:max-lg:landscape:origin-right whitespace-nowrap text-[15px] leading-4.5 font-extrabold tabular-nums text-green-400 text-shadow-hud-rim animate-gold-pop motion-reduce:animate-gold-pop-fade transition-transform duration-220 ease-out motion-reduce:transition-none data-[rank=1]:-translate-y-4.5 data-[rank=2]:-translate-y-9 data-[rank=3]:-translate-y-13.5";
// Older pops fade a little and a pushed-out one fades fast. Below lg only the
// newest shows: there one pop already covers the row above the chip. A merge
// bumps the amount.
const GOLD_POP_AMOUNT =
  "inline-block origin-[inherit] transition-opacity duration-220 group-data-[rank=1]:opacity-78 group-data-[rank=2]:opacity-56 group-data-[rank=3]:opacity-0 group-data-[rank=3]:duration-150 max-lg:group-data-[rank=1]:opacity-0 max-lg:group-data-[rank=2]:opacity-0 data-bump:animate-gold-pop-bump motion-reduce:data-bump:animate-none";
// The percentage over the troops it sends below lg, both on one line from lg.
const RATIO =
  "gap-1 whitespace-nowrap font-bold tabular-nums text-white lg:ps-2";
const RATIO_PERCENT = "text-xs leading-3.5 lg:text-[13px] lg:hud-caps";
const RATIO_TROOPS =
  "text-[11px] leading-3.5 text-white/70 lg:text-xs lg:hud-caps";
// The track is inset by half the thumb (1rem, hud-range), so its fill and
// marks end under the thumb's centre.
const SLIDER = "h-7 lg:h-5";
const SLIDER_TRACK = "inset-x-2 h-1 rounded-full bg-white/15";
const SLIDER_FILL = "rounded-full bg-aquarius";
const SLIDER_MARK = "h-2 w-0.5 rounded-full bg-white/30";
// Portrait only. The button shows the ratio and opens the slider in a popup
// above the panel: dragged along the bottom edge, it swiped through iOS's home
// indicator to another app. The button looks like a unit tile, open like the
// picked one; the popup is read and acted on over the map, so it is opaque.
const RATIO_BUTTON =
  "w-[4.25rem] justify-center gap-1 rounded-sm border p-1 font-bold tabular-nums text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius";
const RATIO_BUTTON_STATE = {
  closed: "border-white/15 pointer-fine:hover:bg-white/10 active:bg-white/15",
  open: "border-aquarius bg-malibu-blue/25",
} as const;
// Below sm the panel is full width and the popup would run under the unit
// column at the right edge: it stops 8px before the 30px column.
const RATIO_POPUP =
  "bottom-full inset-x-2 mb-2 gap-2 p-3 hud-modal rounded-lg max-sm:side-bar:end-9.5";
// Above the grid, not in it. The sentence wraps: some languages run long.
const HINT =
  "mb-1 flex items-start gap-1.5 rounded-sm px-1.5 py-1 text-xs font-medium";
const HINT_TONE = {
  warning: "bg-orange-400/10 text-orange-300",
  info: "bg-blue-400/10 text-blue-300",
} as const;

// Gains this close together (a conquest and its bonus, several in one tick)
// add up in one pop.
const GOLD_POP_MERGE_MS = 90;
// A pop stops taking gains after a second: one that joined later would go
// out with it almost at once.
const GOLD_POP_OPEN_MS = 1000;
const GOLD_POP_MAX = 3;

type GoldPop = { id: number; amount: bigint; merges: number; at: number };

@customElement("control-panel")
export class ControlPanel extends LitElement implements Controller {
  public game: GameView;
  public clientID: ClientID;
  public eventBus: EventBus;
  public uiState: UIState;

  @state()
  private attackRatio: number = 0.2;

  @state()
  private _maxTroops: number;

  @state()
  private troopRate: number;

  @state()
  private _troops: number;

  @state()
  private _isVisible = false;

  @state()
  private _notification: { type: "warning" | "info"; message: string } | null =
    null;

  @state()
  private _gold: Gold;

  @state()
  private _attackingTroops: number = 0;

  /** The gold gains on screen, oldest first. */
  @state()
  private _goldPops: GoldPop[] = [];
  /** The pop a fourth gain pushed out, fading until its animation ends. */
  @state()
  private _goldPopOut: GoldPop | null = null;
  private _goldPopSeq = 0;
  private _lastGoldGainAt = -Infinity;

  @state()
  private _tutorialHighlight: TutorialHighlight | null = null;
  /**
   * The attack ratio slider's popup is open. In portrait on phones the slider
   * sits behind a button, since dragging it along the bottom edge swiped
   * through iOS's home indicator to another app.
   */
  @state()
  private _ratioPopupOpen = false;
  /** The onboarding tutorial's low-troops warning is up: flash the bar. */
  @state()
  private _lowTroopsAlert = false;

  /** The trend the rate chip shows, and the ticks in a row against it. */
  private _rateTrendUp = true;
  private _rateTrendStreak = 0;

  private _lastTroopIncreaseRate: number | undefined;

  @state()
  private _tipVisible = false;
  @state()
  private _tipX = 0;
  @state()
  private _tipY = 0;
  private _tipTimer?: number;

  private _mouseX = 0;
  private _mouseY = 0;

  // Border detection cache
  private _nearbyPlayerIDs: Set<number> = new Set();
  private _borderRefreshCounter: number = 0;
  private _borderTilesPromise: Promise<void> | null = null;
  private _borderGeneration = 0;
  // Track last attack tick per target player (for 15-second threshold)
  private _lastAttackTickByTarget: Map<number, number> = new Map();
  private static readonly BORDER_REFRESH_INTERVAL = 10; // recompute every 1s
  private static readonly ATTACK_THRESHOLD_TICKS = 15 * TICKS_PER_SECOND;
  // The rate wobbles from tick to tick as troops leave and land changes hands;
  // three ticks (0.3 s) tell a real turn from a wobble.
  private static readonly RATE_TREND_TICKS = 3;

  private eventUnsubscribers: Array<() => void> = [];
  private initGeneration = 0;

  private onBus<T extends GameEvent>(
    eventType: EventConstructor<T>,
    handler: (event: T) => void,
  ): void {
    const bus = this.eventBus;
    if (!bus) return;
    bus.on(eventType, handler);
    this.eventUnsubscribers.push(() => bus.off?.(eventType, handler));
  }

  private unsubscribeBus(): void {
    for (const unsub of this.eventUnsubscribers) {
      unsub();
    }
    this.eventUnsubscribers = [];
  }

  connectedCallback() {
    super.connectedCallback();
    // The attack ratio is cached below for the lifetime of the game, but the
    // settings modal is now reachable mid-match, so follow the stored value
    // when it changes there. (This panel's own slider is session-only: it
    // never writes UserSettings, so there is no loop.)
    globalThis.addEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:settings.attackRatio`,
      this.onAttackRatioSettingChanged,
    );
    document.addEventListener("pointerdown", this.closeRatioPopupOutside, {
      capture: true,
    });
  }

  init(): () => void {
    this.unsubscribeBus();
    const gen = ++this.initGeneration;
    this.attackRatio = new UserSettings().attackRatio();
    this.uiState.attackRatio = this.attackRatio;
    this.onBus(TutorialHighlightEvent, (e) => {
      this._tutorialHighlight = e.target;
    });
    this.onBus(OnboardingLowTroopsEvent, (e) => {
      this._lowTroopsAlert = e.low;
    });
    this.onBus(MouseMoveEvent, (e) => {
      this._mouseX = e.x;
      this._mouseY = e.y;

      if (this._tipVisible) {
        this._tipX = this._mouseX;
        this._tipY = this._mouseY;
      }
    });
    this.onBus(AttackRatioEvent, (event) => {
      let newAttackRatio = this.attackRatio + event.attackRatio / 100;

      if (newAttackRatio < 0.01) {
        newAttackRatio = 0.01;
      }

      if (newAttackRatio > 1) {
        newAttackRatio = 1;
      }

      if (newAttackRatio === 0.11 && this.attackRatio === 0.01) {
        // If we're changing the ratio from 1%, then set it to 10% instead of 11% to keep a consistency
        newAttackRatio = 0.1;
      }

      this.attackRatio = newAttackRatio;
      this.onAttackRatioChange(this.attackRatio);
      this.showTroopTooltip();
    });
    return () => {
      if (gen === this.initGeneration) {
        this.dispose();
      }
    };
  }

  tick() {
    if (!this._isVisible && !this.game.inSpawnPhase()) {
      this.setVisibile(true);
    }

    const player = this.game.myPlayer();
    if (player === null || !player.isAlive()) {
      this.setVisibile(false);
      return;
    }

    this.updateTroopIncrease();

    const config = this.game.config();
    this._maxTroops = config.maxTroops(player);
    this._gold = player.gold();
    this._troops = player.troops();
    this._attackingTroops = player
      .outgoingAttacks()
      .map((a) => a.troops)
      .reduce((a, b) => a + b, 0);
    this.troopRate = config.troopIncreaseRate(player) * TICKS_PER_SECOND;

    const helpEnabled = new UserSettings().helpMessages();

    // Don't target veteran players
    if (helpEnabled && getGamesPlayed() < 20) {
      // Track outgoing attacks for 15-second threshold
      this.trackOutgoingAttacks(player);

      // Refresh border detection cache periodically
      this.refreshNearbyPlayers(player);

      // Compute notification
      this._notification = this.computeNotification(player, config);
    }

    const updates = this.game.updatesSinceLastTick();
    if (updates) {
      const myID = player.id();
      const bonusEvents = updates[GameUpdateType.BonusEvent];
      if (bonusEvents) {
        for (const ev of bonusEvents) {
          if (ev.player === myID && ev.gold > 0) {
            this.addGoldGain(BigInt(ev.gold));
          }
        }
      }
      const conquestEvents = updates[GameUpdateType.ConquestEvent];
      if (conquestEvents) {
        for (const ev of conquestEvents) {
          if (ev.conquerorId === myID && ev.gold > 0n) {
            this.addGoldGain(ev.gold);
          }
        }
      }
      const donateEvents = updates[GameUpdateType.DonateEvent];
      if (donateEvents) {
        for (const ev of donateEvents) {
          if (
            ev.donationType === "gold" &&
            ev.recipientId === myID &&
            ev.amount > 0n
          ) {
            this.addGoldGain(ev.amount);
          }
        }
      }
    }

    this.requestUpdate();
  }

  private addGoldGain(amount: bigint) {
    const now = performance.now();
    const newest = this._goldPops[this._goldPops.length - 1];
    if (
      newest &&
      now - this._lastGoldGainAt < GOLD_POP_MERGE_MS &&
      now - newest.at < GOLD_POP_OPEN_MS
    ) {
      // The merged pop keeps its animation; its amount bumps.
      this._goldPops = [
        ...this._goldPops.slice(0, -1),
        {
          ...newest,
          amount: newest.amount + amount,
          merges: newest.merges + 1,
        },
      ];
    } else {
      const pops = [
        ...this._goldPops,
        { id: ++this._goldPopSeq, amount, merges: 0, at: now },
      ];
      // The oldest fades out instead of vanishing. One still fading from the
      // last push goes at once.
      if (pops.length > GOLD_POP_MAX) this._goldPopOut = pops.shift()!;
      this._goldPops = pops;
    }
    this._lastGoldGainAt = now;
  }

  // A pop's animation is its whole life (two seconds): it goes when the
  // animation ends, so no timer has to match it.
  private endGoldPop(e: Event, id: number) {
    // The amount's bump ends too, and bubbles up here.
    if (e.target !== e.currentTarget) return;
    if (this._goldPopOut?.id === id) this._goldPopOut = null;
    else this._goldPops = this._goldPops.filter((p) => p.id !== id);
  }

  private clearGoldGain() {
    this._goldPops = [];
    this._goldPopOut = null;
  }

  // A popover, so it's drawn in the top layer: the events display and the
  // tutorial panel sit above this panel (so the portrait unit bar doesn't
  // cover them) and would otherwise hide the pops. `updated` lays it over the
  // gold chip, so the pops' offsets work from the chip as they would inside it.
  private renderGoldPops() {
    const live = this._goldPops;
    const out = this._goldPopOut;
    if (live.length === 0 && out === null) return nothing;
    const pops = html`<span
      data-gold-pops
      class="pointer-events-none absolute grid ${GOLD_POPS}"
    >
      ${repeat(
        out ? [out, ...live] : live,
        (p) => p.id,
        (p) =>
          html`<span
            data-gold-pop
            data-rank=${
              p === out ? GOLD_POP_MAX : live.length - 1 - live.indexOf(p)
            }
            class=${GOLD_POP}
            aria-hidden="true"
            @animationend=${(e: Event) => this.endGoldPop(e, p.id)}
            @animationcancel=${(e: Event) => this.endGoldPop(e, p.id)}
            >${
              // A merge draws the amount again, so its bump plays again.
              keyed(
                p.merges,
                html`<span ?data-bump=${p.merges > 0} class=${GOLD_POP_AMOUNT}
                  >+${renderNumber(p.amount)}</span
                >`,
              )
            }</span
          >`,
      )}
    </span>`;
    return supportsPopover
      ? html`<div popover="manual" data-gold-pop-layer class=${GOLD_POP_LAYER}>
          ${pops}
        </div>`
      : pops;
  }

  updated() {
    const layer = this.querySelector<HTMLElement>("[data-gold-pop-layer]");
    if (layer === null) return;
    const chip = layer.parentElement!;
    const box = chip.getBoundingClientRect();
    // Not laid out: the panel is hidden.
    if (box.width === 0) return;
    // The chip's padding box, where the pops' absolute offsets start. Set on
    // every update while they show, so they follow the chip if it moves.
    // The box is on screen; the layer's offsets are in the HUD's zoomed
    // pixels, like the chip's client sizes. The chip's zoom: the layer's
    // reads 1 until it first opens.
    const zoom = chip.currentCSSZoom ?? 1;
    layer.style.left = `${box.left / zoom + chip.clientLeft}px`;
    layer.style.top = `${box.top / zoom + chip.clientTop}px`;
    layer.style.width = `${chip.clientWidth}px`;
    layer.style.height = `${chip.clientHeight}px`;
    if (!layer.matches(":popover-open")) layer.showPopover();
  }

  private trackOutgoingAttacks(player: PlayerView) {
    const currentTick = this.game.ticks();
    for (const attack of player.outgoingAttacks()) {
      if (attack.targetID !== 0 && !attack.retreating) {
        this._lastAttackTickByTarget.set(attack.targetID, currentTick);
      }
    }
    // Clean up old entries
    for (const [playerID, tick] of this._lastAttackTickByTarget.entries()) {
      if (currentTick - tick > ControlPanel.ATTACK_THRESHOLD_TICKS * 2) {
        this._lastAttackTickByTarget.delete(playerID);
      }
    }
  }

  private refreshNearbyPlayers(player: PlayerView) {
    this._borderRefreshCounter++;
    if (
      this._borderRefreshCounter < ControlPanel.BORDER_REFRESH_INTERVAL ||
      this._borderTilesPromise !== null
    ) {
      return;
    }
    this._borderRefreshCounter = 0;
    const gen = this._borderGeneration;
    this._borderTilesPromise = player
      .borderTiles()
      .then((bt) => {
        if (gen !== this._borderGeneration) return;
        this._borderTilesPromise = null;
        const myID = player.smallID();
        const nearby = new Set<number>();
        for (const tile of bt.borderTiles) {
          for (const neighbor of this.game.neighbors(tile as TileRef)) {
            const ownerID = this.game.ownerID(neighbor);
            if (ownerID !== 0 && ownerID !== myID) {
              nearby.add(ownerID);
            }
          }
        }
        this._nearbyPlayerIDs = nearby;
      })
      .catch(() => {
        if (gen === this._borderGeneration) {
          this._borderTilesPromise = null;
        }
      });
  }

  private computeNotification(
    player: PlayerView,
    config: Config,
  ): { type: "warning" | "info"; message: string } | null {
    const currentTick = this.game.ticks();

    // Army limit warning
    const { gameMode, gameType } = config.gameConfig();
    const isPublicTeamGame =
      gameMode === GameMode.Team && gameType === GameType.Public;
    const canDonateTroops = config.donateTroops();
    if (isPublicTeamGame && canDonateTroops) {
      const ratio = this._troops / Math.max(this._maxTroops, 1);
      if (ratio >= config.armyLimitWarningThreshold()) {
        return {
          type: "warning",
          message: "control_panel.army_limit_warning",
        };
      }
    }

    // Low troops (Less than 1k) warning
    if (this._troops < 10000 && this._troops > 0) {
      return { type: "warning", message: "control_panel.low_troops_warning" };
    }

    // Info messages: check nearby players for traitors, AFK allies, AFK teammates
    for (const nearbyID of this._nearbyPlayerIDs) {
      let other;
      try {
        other = this.game.playerBySmallID(nearbyID);
      } catch {
        continue;
      }
      if (!other.isPlayer() || !other.isAlive()) continue;

      const lastAttackTick = this._lastAttackTickByTarget.get(nearbyID) ?? -1;
      const secondsSinceAttack = ticksToSeconds(currentTick - lastAttackTick);
      const hasNotAttackedRecently =
        lastAttackTick < 0 || secondsSinceAttack > 15;

      if (!hasNotAttackedRecently) continue;

      if (other.isTraitor() && player.isAlliedWith(other)) {
        return { type: "info", message: "control_panel.traitor_neighbor_info" };
      }
      if (other.isDisconnected() && player.isAlliedWith(other)) {
        return {
          type: "info",
          message: "control_panel.allied_afk_neighbor_info",
        };
      }
      if (other.isDisconnected() && player.isOnSameTeam(other)) {
        return {
          type: "info",
          message: "control_panel.teammate_afk_neighbor_info",
        };
      }
    }

    return null;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    globalThis.removeEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:settings.attackRatio`,
      this.onAttackRatioSettingChanged,
    );
    document.removeEventListener("pointerdown", this.closeRatioPopupOutside, {
      capture: true,
    });
    this.clearGoldGain();
  }

  private updateTroopIncrease() {
    const player = this.game?.myPlayer();
    if (player === null) return;
    const troopIncreaseRate = this.game.config().troopIncreaseRate(player);
    const last = this._lastTroopIncreaseRate;
    this._lastTroopIncreaseRate = troopIncreaseRate;
    // The first tick has nothing to compare with: it keeps the colour shown.
    if (last === undefined) return;

    // Follow a turn only once it has held, so the colour does not flicker. A
    // rate that holds still counts as rising, as it always has. A rate below
    // zero never does: the troops are going down, even as it climbs back.
    const up = troopIncreaseRate >= 0 && troopIncreaseRate >= last;
    if (up === this._rateTrendUp) {
      this._rateTrendStreak = 0;
    } else if (++this._rateTrendStreak >= ControlPanel.RATE_TREND_TICKS) {
      this._rateTrendUp = up;
      this._rateTrendStreak = 0;
    }
  }

  onAttackRatioChange(newRatio: number) {
    // The element outlives any one game; uiState only exists once init() ran.
    // Before that (the hidden slider on the lobby page) this.attackRatio holds
    // the value, and init() reloads it from UserSettings anyway.
    if (this.uiState === undefined) return;
    this.uiState.attackRatio = newRatio;
  }

  private onAttackRatioSettingChanged = () => {
    if (this.uiState === undefined) return;
    this.attackRatio = new UserSettings().attackRatio();
    this.onAttackRatioChange(this.attackRatio);
    this.requestUpdate();
  };

  /** A press anywhere but the popup or its button closes the popup. */
  private closeRatioPopupOutside = (e: Event) => {
    if (!this._ratioPopupOpen) return;
    const target = e.target as Element | null;
    if (target?.closest?.("[data-ratio-popup], [data-ratio-popup-button]"))
      return;
    this._ratioPopupOpen = false;
  };

  setVisibile(visible: boolean) {
    this._isVisible = visible;
    // A dead player's panel hides while a pop may still be up, and a hidden
    // pop's animation stops without ending.
    if (!visible) this.clearGoldGain();
    this.requestUpdate();
  }

  setVisible(visible: boolean) {
    this.setVisibile(visible);
  }

  dispose(): void {
    this.initGeneration++;
    this.unsubscribeBus();
    this.clearGoldGain();
    this._nearbyPlayerIDs.clear();
    this._lastAttackTickByTarget.clear();
    this._notification = null;
    this._tutorialHighlight = null;
    this._lowTroopsAlert = false;
    this._ratioPopupOpen = false;
    this._borderRefreshCounter = 0;
    this._borderGeneration++;
    this._borderTilesPromise = null;
    this.setVisible(false);
  }

  private handleRatioSliderInput(e: Event) {
    const input = e.target as HTMLInputElement;
    const value = Number(input.value);
    this.attackRatio = value / 100;
    this.onAttackRatioChange(this.attackRatio);
  }

  private handleRatioSliderPointerUp(e: Event) {
    (e.target as HTMLInputElement).blur();
  }

  /**
   * The browser only moves a range input on a real pointer press. A tap that
   * the radial menu forwarded down from its overlay never reaches the slider
   * as a press, so move it from the tap position here.
   */
  private handleRatioSliderClick(e: MouseEvent) {
    if (!isForwardedClick(e)) return;
    const input = e.currentTarget as HTMLInputElement | null;
    if (!input) return;
    // The thumb's centre only travels the track, which stops half a thumb
    // short of each end of the input, so the tap is read over the track (the
    // one beside this input: the popup has its own).
    const track = input.parentElement?.querySelector("[data-ratio-track]");
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width === 0) return;
    const min = Number(input.min);
    const max = Number(input.max);
    const position = Math.min(
      Math.max((e.clientX - rect.left) / rect.width, 0),
      1,
    );
    const value = Math.round(min + position * (max - min));
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  private calculateTroopBar(): { greenPercent: number; orangePercent: number } {
    const base = Math.max(this._maxTroops, 1);
    const greenPercentRaw = (this._troops / base) * 100;
    const orangePercentRaw = (this._attackingTroops / base) * 100;

    const greenPercent = Math.max(0, Math.min(100, greenPercentRaw));
    const orangePercent = Math.max(
      0,
      Math.min(100 - greenPercent, orangePercentRaw),
    );

    return { greenPercent, orangePercent };
  }

  private renderTroopBar() {
    // Troops above a shrunken cap drain away: the rate is then below zero.
    const sign = this.troopRate < 0 ? "−" : "+";
    const rate = `${sign}${renderTroops(Math.abs(this.troopRate))}/s`;
    const { greenPercent, orangePercent } = this.calculateTroopBar();
    const trend = this._rateTrendUp ? "up" : "down";
    return html`
      <div
        data-troop-bar
        ?data-alert=${this._lowTroopsAlert}
        ?data-attacking=${this._attackingTroops > 0}
        class="relative h-6 min-w-0 lg:col-start-2 lg:row-start-1 ${this.tutorialHighlightClass(
          "troops",
        )}"
      >
        <div
          class="absolute inset-0 overflow-hidden ${TRACK} ${
            this._lowTroopsAlert ? TRACK_BORDER.alert : TRACK_BORDER.calm
          }"
        >
          <div
            class="absolute inset-y-0 left-0 w-full origin-left transition-transform duration-200 ease-out ${TROOP_FILL}"
            style="transform: scaleX(${greenPercent / 100});"
          ></div>
          <div
            class="absolute inset-y-0 left-0 w-full origin-left transition-transform duration-200 ease-out ${TROOPS_OUT}"
            style="transform: translateX(${greenPercent}%) scaleX(${
              orangePercent / 100
            });"
          ></div>
          ${
            this._lowTroopsAlert
              ? html`<div
                  class="troop-bar-alert absolute inset-0 bg-red-600"
                ></div>`
              : nothing
          }
        </div>
        <div
          class="relative flex h-6 items-center overflow-hidden lg:overflow-visible ${TROOPS_LINE}"
          translate="no"
        >
          <span
            data-troops
            class="flex flex-1 justify-start lg:justify-end ${TROOPS}"
          >
            <span class="hud-caps">${renderTroops(this._troops)}</span>
          </span>
          <span
            data-troop-rate
            data-rate-trend=${trend}
            class="shrink-0 ${CHIP} ${RATE} ${RATE_TREND[trend]} ${this.tutorialHighlightClass(
              "troop_rate",
            )}"
          >
            <span class="lg:hud-caps">${rate}</span>
          </span>
          <span class="hud-caps max-lg:hidden ${TROOPS}">/</span>
          <span
            class="flex flex-1 items-center justify-end gap-1 lg:justify-start ${TROOPS}"
          >
            <span data-max-troops class="hud-caps ${MAX_TROOPS}"
              >${renderTroops(this._maxTroops)}</span
            >
            <of-icon name="troops" size="14" class="max-lg:hidden"></of-icon>
          </span>
        </div>
      </div>
    `;
  }

  private tutorialHighlightClass(target: TutorialHighlight): string {
    return this._tutorialHighlight === target ? "tutorial-highlight" : "";
  }

  private renderNotification() {
    if (!this._notification) return html``;
    const { type, message } = this._notification;
    return html`
      <div data-hint=${type} class="${HINT} ${HINT_TONE[type]}">
        <of-icon name=${type} size="14" class="mt-px shrink-0"></of-icon>
        <span>${translateText(message)}</span>
      </div>
    `;
  }

  private attackRatioLabel(): string {
    const percent = (this.attackRatio * 100).toFixed(0);
    const troops = renderTroops(
      (this.game?.myPlayer()?.troops() ?? 0) * this.attackRatio,
    );
    // Keep a translation only if it shows the percent (a missing one comes
    // back as its key). Look for a marker in the percent's place: the number
    // itself can also turn up in the troop count.
    const marker = "\u0000";
    const showsPercent = translateText("control_panel.attack_ratio", {
      percent: marker,
      troops,
    }).includes(marker);
    return showsPercent
      ? translateText("control_panel.attack_ratio", { percent, troops })
      : `${percent}%\n${troops}`;
  }

  private renderGold() {
    return html`
      <span
        data-gold
        class="relative shrink-0 lg:col-start-3 lg:row-start-1 ${CHIP} ${GOLD} ${this.tutorialHighlightClass(
          "gold",
        )}"
        translate="no"
      >
        ${this.renderGoldPops()}
        <of-icon name="gold" size="14"></of-icon>
        <span class="ms-auto hud-caps">${renderNumber(this._gold)}</span>
      </span>
    `;
  }

  private renderRatioLabel() {
    return html`
      <span
        data-attack-ratio-label
        class="flex items-center side-bar:hidden lg:col-start-1 lg:row-start-2 ${RATIO}"
        translate="no"
      >
        ${this.renderRatioText()}
      </span>
    `;
  }

  private renderRatioText() {
    // A translation without a line break lands whole on the first line.
    const [percent, ...troops] = this.attackRatioLabel().split("\n");
    return html`
      <of-icon name="sword" size="12"></of-icon>
      <span
        class="flex flex-col items-end lg:flex-row lg:items-center lg:gap-1"
      >
        <span class=${RATIO_PERCENT}>${percent}</span>
        ${
          troops.length > 0
            ? html`<span class=${RATIO_TROOPS}>${troops.join(" ")}</span>`
            : nothing
        }
      </span>
    `;
  }

  private renderRatioSlider() {
    return html`
      <div
        class="relative min-w-0 side-bar:hidden lg:col-span-2 lg:col-start-2 lg:row-start-2 ${SLIDER} ${this.tutorialHighlightClass(
          "attack_ratio",
        )}"
        translate="no"
      >
        ${this.renderRatioRange()}
      </div>
    `;
  }

  /** The track, its fill and marks, and the input that draws the thumb. */
  private renderRatioRange() {
    const percent = Math.round(this.attackRatio * 100);
    return html`
      <div
        data-ratio-track
        class="pointer-events-none absolute top-1/2 -translate-y-1/2 ${SLIDER_TRACK}"
        style="--ratio: ${(percent - 1) / 99}"
        aria-hidden="true"
      >
        <div class="h-full w-[calc(var(--ratio)*100%)] ${SLIDER_FILL}"></div>
        <!-- 25, 50, 75 and 100 on the slider's 1 to 100 scale. -->
        ${[
          "start-[24.24%]",
          "start-[49.49%]",
          "start-[74.75%]",
          "start-full",
        ].map(
          (at) =>
            html`<i
              class="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 ${at} ${SLIDER_MARK}"
            ></i>`,
        )}
      </div>
      <input
        type="range"
        min="1"
        max="100"
        .value=${String(percent)}
        aria-label=${translateText("user_setting.attack_ratio_label")}
        aria-valuetext="${percent}%"
        @input=${(e: Event) => this.handleRatioSliderInput(e)}
        @pointerup=${(e: Event) => this.handleRatioSliderPointerUp(e)}
        @click=${(e: MouseEvent) => this.handleRatioSliderClick(e)}
        data-radial-click-through
        class="hud-range absolute inset-0 h-full w-full cursor-pointer rounded-sm"
      />
    `;
  }

  private renderRatioButton() {
    return html`
      <button
        type="button"
        data-ratio-popup-button
        aria-expanded=${this._ratioPopupOpen ? "true" : "false"}
        aria-label=${translateText("control_panel.attack_ratio_button", {
          percent: (this.attackRatio * 100).toFixed(0),
        })}
        class="hidden items-center side-bar:flex ${RATIO_BUTTON} ${
          RATIO_BUTTON_STATE[this._ratioPopupOpen ? "open" : "closed"]
        } ${this.tutorialHighlightClass("attack_ratio")}"
        translate="no"
        @click=${() => (this._ratioPopupOpen = !this._ratioPopupOpen)}
      >
        ${this.renderRatioText()}
      </button>
    `;
  }

  private renderRatioPopup() {
    if (!this._ratioPopupOpen) return nothing;
    return html`
      <div
        data-ratio-popup
        class="absolute hidden items-center side-bar:flex ${RATIO_POPUP}"
        translate="no"
      >
        <of-icon name="sword" size="14"></of-icon>
        <!-- Percent centred over the troop count, in a fixed width so the
             slider doesn't move as the numbers grow. -->
        <span
          class="flex w-14 shrink-0 flex-col items-center font-bold tabular-nums text-white"
        >
          <span class=${RATIO_PERCENT}
            >${(this.attackRatio * 100).toFixed(0)}%</span
          >
          <span class=${RATIO_TROOPS}
            >${renderTroops(
              (this.game?.myPlayer()?.troops() ?? 0) * this.attackRatio,
            )}</span
          >
        </span>
        <div class="relative min-w-0 flex-1 ${SLIDER}">
          ${this.renderRatioRange()}
        </div>
      </div>
    `;
  }

  private showTroopTooltip() {
    this._tipX = this._mouseX;
    this._tipY = this._mouseY;
    this._tipVisible = true;
    window.clearTimeout(this._tipTimer);
    this._tipTimer = window.setTimeout(() => (this._tipVisible = false), 800);
  }

  private renderTroopTooltip() {
    return html`
      <troop-tooltip
        .troops=${(this.game?.myPlayer()?.troops() ?? 0) * this.attackRatio}
        .percentage=${Math.round(this.attackRatio * 100)}
        .x=${this._tipX}
        .y=${this._tipY}
        .visible=${this._isVisible && this._tipVisible}
      ></troop-tooltip>
    `;
  }

  render() {
    return html`
      <div
        data-control-panel
        class="pointer-events-auto ${this._isVisible ? PANEL : "hidden"}"
        @contextmenu=${(e: MouseEvent) => e.preventDefault()}
      >
        ${this.renderNotification()}
        <div class=${GRID}>
          ${this.renderGold()} ${this.renderTroopBar()}
          ${this.renderRatioLabel()} ${this.renderRatioButton()}
          ${this.renderRatioSlider()}
        </div>
        ${this.renderRatioPopup()} ${this.renderTroopTooltip()}
      </div>
    `;
  }

  createRenderRoot() {
    return this; // Disable shadow DOM to allow Tailwind styles
  }
}
