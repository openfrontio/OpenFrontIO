import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  PlayerProfile,
  PlayerType,
  Relation,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { AllianceView } from "@openfront/engine-api/game/GameUpdates";
import { UnitLike } from "@openfront/engine-api/game/ReadViews";
import { renderNumber, renderTroops } from "@openfront/engine-lib/Format";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  EventBus,
  type EventConstructor,
  type GameEvent,
} from "@openfront/shared/EventBus";
import { html, LitElement, TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { CardCatalogueRequest } from "../../components/card/CardCatalogueRequest";
import {
  loadedCardBackgroundUrl,
  stillBackdropLayers,
} from "../../components/card/StillCardBackdrop";
import { Controller } from "../../Controller";
import { fetchCosmetics, getCachedCosmetics } from "../../Cosmetics";
import {
  ContextMenuEvent,
  DoBoatAttackEvent,
  DoBreakAllianceEvent,
  DoRequestAllianceEvent,
  DoTargetPlayerEvent,
  MouseMoveEvent,
  TouchEvent,
} from "../../InputHandler";
import { Platform } from "../../Platform";
import { themeProvider } from "../../theme/ThemeProvider";
import { TransformHandler } from "../../TransformHandler";
import { UserSettings } from "../../UserSettings";
import {
  formatKeyForDisplay,
  getTranslatedPlayerTeamLabel,
  renderDuration,
  translateText,
} from "../../Utils";
import { GameView, PlayerView, UnitView } from "../../view";
import { BarGlide } from "../BarGlide";
import {
  EMOJI_ICON_KIND,
  getFirstPlacePlayer,
  getPlayerIcons,
  IMAGE_ICON_KIND,
} from "../PlayerIcons";
import { ShowPlayerChatEvent } from "./ChatModal";
import { ShowPlayerEmojiMenuEvent } from "./EmojiTable";
import { ImmunityBarVisibleEvent } from "./ImmunityTimer";
import "./RelationSmiley";
import { CloseRadialMenuEvent } from "./RadialMenu";
import { SpawnBarVisibleEvent } from "./SpawnTimer";
import { visiblePlayerCard } from "./VisiblePlayerCard";
const soldierIconAquarius = assetUrl("images/SoldierIconAquarius.svg");
const allianceIcon = assetUrl("images/AllianceIcon.svg");
const traitorIcon = assetUrl("images/TraitorIcon.svg");
const warshipIcon = assetUrl("images/BattleshipIconWhite.svg");
const emojiIcon = assetUrl("images/EmojiIconWhite.svg");
const chatIcon = assetUrl("images/ChatIconWhite.svg");
const requestAllianceIcon = assetUrl("images/AllianceIconWhite.svg");
const breakAllianceIcon = assetUrl("images/TraitorIconWhite.svg");
const targetIcon = assetUrl("images/TargetIconWhite.svg");
const boatIcon = assetUrl("images/BoatIconWhite.svg");
const cityIcon = assetUrl("images/CityIconWhite.svg");
const factoryIcon = assetUrl("images/FactoryIconWhite.svg");
const goldCoinIcon = assetUrl("images/GoldCoinIcon.svg");
const missileSiloIcon = assetUrl("images/MissileSiloIconWhite.svg");
const portIcon = assetUrl("images/PortIcon.svg");
const samLauncherIcon = assetUrl("images/SamLauncherIconWhite.svg");
const soldierIcon = assetUrl("images/SoldierIcon.svg");

function euclideanDistWorld(
  coord: { x: number; y: number },
  tileRef: TileRef,
  game: GameView,
): number {
  const x = game.x(tileRef);
  const y = game.y(tileRef);
  const dx = coord.x - x;
  const dy = coord.y - y;
  return Math.sqrt(dx * dx + dy * dy);
}

function distSortUnitWorld(coord: { x: number; y: number }, game: GameView) {
  return (a: UnitLike, b: UnitLike) => {
    const distA = euclideanDistWorld(coord, a.tile(), game);
    const distB = euclideanDistWorld(coord, b.tile(), game);
    return distA - distB;
  };
}

@customElement("player-info-overlay")
export class PlayerInfoOverlay extends LitElement implements Controller {
  @property({ type: Object })
  public game!: GameView;

  @property({ type: Object })
  public eventBus!: EventBus;

  @property({ type: Object })
  public transform!: TransformHandler;

  @state()
  private player: PlayerView | null = null;
  /** The tile the panel was shown for; the action buttons act on it. */
  private tile: TileRef | null = null;
  /** What I can do to the hovered player, for its action buttons. */
  @state() private playerActions: {
    player: PlayerView;
    requestAlliance: boolean;
    breakAlliance: boolean;
    target: boolean;
    boat: boolean;
  } | null = null;
  private playerActionsFor: PlayerView | null = null;
  private playerActionsFetchedAt = 0;
  /** Bumped per fetch and per action I take; older answers are dropped. */
  private playerActionsVersion = 0;

  @state()
  private playerProfile: PlayerProfile | null = null;

  @state()
  private unit: UnitView | null = null;

  @state()
  private _isInfoVisible: boolean = false;

  @state()
  private spawnBarVisible = false;
  @state()
  private immunityBarVisible = false;

  private _isActive = false;
  private readonly troopGlide = new BarGlide();
  // The player the troop bar was last drawn for.
  private troopBarPlayer: PlayerView | null = null;

  private userSettings = new UserSettings();

  // The shortcut buttons (chat and emoji on the left, player actions on the
  // right, and the panel width they need) only show on wide screens with a
  // mouse: narrower, the wider panel covers other HUD like the leaderboard,
  // and touch devices have no keyboard shortcut to show.
  // Not in a replay: there is nothing to do to a recorded player, and the
  // replay viewer's myPlayer() is a ReplayPlayerView, which has no actions().
  private showShortcutButtons(): boolean {
    return (
      window.innerWidth >= 1200 &&
      !Platform.isTouch &&
      !this.game.config().isReplay()
    );
  }

  private get barOffset(): number {
    return (this.spawnBarVisible ? 7 : 0) + (this.immunityBarVisible ? 7 : 0);
  }

  private lastMouseUpdate = 0;
  private initGeneration = 0;
  private eventUnsubscribers: Array<() => void> = [];

  private onBus<T extends GameEvent>(
    eventType: EventConstructor<T>,
    handler: (event: T) => void,
  ): void {
    const bus = this.eventBus;
    bus?.on(eventType, handler);
    this.eventUnsubscribers.push(() => bus?.off?.(eventType, handler));
  }

  private unsubscribeBus(): void {
    for (const unsub of this.eventUnsubscribers) {
      unsub();
    }
    this.eventUnsubscribers = [];
  }

  init(): () => void {
    this.unsubscribeBus();
    const gen = ++this.initGeneration;
    this.onBus(MouseMoveEvent, (e: MouseMoveEvent) => this.onMouseEvent(e));
    this.onBus(ContextMenuEvent, (e: ContextMenuEvent) =>
      this.maybeShow(e.x, e.y),
    );
    this.onBus(TouchEvent, (e: TouchEvent) => this.maybeShow(e.x, e.y));
    this.onBus(CloseRadialMenuEvent, () => this.hide());
    this.onBus(SpawnBarVisibleEvent, (e) => {
      this.spawnBarVisible = e.visible;
    });
    this.onBus(ImmunityBarVisibleEvent, (e) => {
      this.immunityBarVisible = e.visible;
    });
    this.onBus(DoRequestAllianceEvent, (e) =>
      this.markActionTaken(e.tile, "requestAlliance"),
    );
    this.onBus(DoBreakAllianceEvent, (e) =>
      this.markActionTaken(e.tile, "breakAlliance"),
    );
    this.onBus(DoTargetPlayerEvent, (e) =>
      this.markActionTaken(e.tile, "target"),
    );
    this._isActive = true;
    return () => {
      if (gen === this.initGeneration) {
        this.dispose();
      }
    };
  }

  dispose(): void {
    this.initGeneration++;
    this.unsubscribeBus();
    this.playerActionsVersion++;
    this.playerActionsFor = null;
    this.pointerOnPanel = false;
    this.spawnBarVisible = false;
    this.immunityBarVisible = false;
    this.player = null;
    this.tile = null;
    this.playerActions = null;
    this.playerProfile = null;
    this.unit = null;
    this._isInfoVisible = false;
    this._isActive = false;
    this.requestUpdate();
  }

  // Once I act on the shown player (button or keybind), drop that button
  // right away: the game only sees the intent a turn later, so asking now
  // would still offer it. The next refresh, a second later, shows the real
  // state. A keybind (no tile) acts under the cursor, which is the shown
  // player unless the pointer is on the panel.
  private markActionTaken(
    tile: TileRef | undefined,
    action: "requestAlliance" | "breakAlliance" | "target",
  ) {
    const actions = this.playerActions;
    if (!actions || actions.player !== this.player) return;
    const onShownPlayer =
      tile === undefined
        ? this._isInfoVisible && !this.pointerOnPanel
        : tile === this.tile;
    if (!onShownPlayer) return;
    this.playerActionsVersion++;
    this.playerActionsFetchedAt = Date.now();
    this.playerActions = { ...actions, [action]: false };
  }

  // While the pointer is on the panel (moving to its emoji button), keep the
  // target: mouse moves still arrive from the window, and the tile under the
  // panel would otherwise retarget or hide it.
  private pointerOnPanel = false;
  private onPanelEnter = () => (this.pointerOnPanel = true);
  private onPanelLeave = () => (this.pointerOnPanel = false);

  private onMouseEvent(event: MouseMoveEvent) {
    if (this.pointerOnPanel) {
      return;
    }
    const now = Date.now();
    if (now - this.lastMouseUpdate < 100) {
      return;
    }
    this.lastMouseUpdate = now;
    this.maybeShow(event.x, event.y);
  }

  public hide() {
    this.pointerOnPanel = false;
    this.setVisible(false);
    this.unit = null;
    this.player = null;
  }

  public maybeShow(x: number, y: number) {
    this.hide();
    const worldCoord = this.transform.screenToWorldCoordinates(x, y);
    if (!this.game.isValidCoord(worldCoord.x, worldCoord.y)) {
      return;
    }

    const tile = this.game.ref(worldCoord.x, worldCoord.y);
    if (!tile) return;

    const owner = this.game.owner(tile);

    if (owner && owner.isPlayer()) {
      this.player = owner as PlayerView;
      this.tile = tile;
      const targetPlayer = this.player;
      void targetPlayer.profile().then((p) => {
        if (!this._isActive || this.player !== targetPlayer) return;
        this.playerProfile = p;
      });
      this.refreshPlayerActions(this.player, tile);
      this.setVisible(true);
    } else if (!this.game.isLand(tile)) {
      const units = this.game
        .units(UnitType.Warship, UnitType.TradeShip, UnitType.TransportShip)
        .filter((u) => euclideanDistWorld(worldCoord, u.tile(), this.game) < 50)
        .sort(distSortUnitWorld(worldCoord, this.game));

      if (units.length > 0) {
        this.unit = units[0];
        this.setVisible(true);
      }
    }
  }

  // Asks what I can do to the hovered player when it changes, and at most
  // once a second while it stays (alliances and boat reach change in play).
  private refreshPlayerActions(player: PlayerView, tile: TileRef) {
    const myPlayer = this.game.myPlayer();
    if (!myPlayer || player === myPlayer || !this.showShortcutButtons()) {
      return;
    }
    // No buttons while players spawn (the game would drop the actions), or
    // once the shown tile has changed hands (the answer would be about its
    // new owner).
    if (this.game.inSpawnPhase() || this.game.owner(tile) !== player) {
      this.playerActionsVersion++;
      this.playerActionsFor = null;
      this.playerActions = null;
      return;
    }
    const now = Date.now();
    if (
      this.playerActionsFor === player &&
      now - this.playerActionsFetchedAt < 1000
    ) {
      return;
    }
    this.playerActionsFor = player;
    this.playerActionsFetchedAt = now;
    const version = ++this.playerActionsVersion;
    myPlayer
      .actions(tile, [UnitType.TransportShip])
      .then((actions) => {
        if (version !== this.playerActionsVersion) return;
        const can = actions.interaction;
        this.playerActions = {
          player,
          requestAlliance: can?.canSendAllianceRequest ?? false,
          breakAlliance: can?.canBreakAlliance ?? false,
          target: can?.canTarget ?? false,
          boat: actions.buildableUnits.some(
            (u) => u.type === UnitType.TransportShip && u.canBuild !== false,
          ),
        };
      })
      .catch((error) => {
        console.warn("Failed to check player actions:", error);
      });
  }

  tick() {
    // Keep the action buttons current while the mouse rests on a player.
    if (this._isInfoVisible && this.player && this.tile !== null) {
      this.refreshPlayerActions(this.player, this.tile);
    }
    this.requestUpdate();
  }

  setVisible(visible: boolean) {
    this._isInfoVisible = visible;
    this.requestUpdate();
  }

  private getPlayerNameColor(isFriendly: boolean): string {
    if (isFriendly) return "text-green-500";
    return "text-white";
  }

  private getRelationSmiley(
    player: PlayerView,
    myPlayer: PlayerView | null | undefined,
  ): TemplateResult | string {
    if (!myPlayer || myPlayer === player || player.type() !== PlayerType.Nation)
      return "";
    const relation =
      this.playerProfile?.relations[myPlayer.smallID()] ?? Relation.Neutral;
    if (relation === Relation.Neutral) return "";
    return html`<relation-smiley .relation=${relation}></relation-smiley>`;
  }

  private getRelationName(relation: Relation): string {
    switch (relation) {
      case Relation.Hostile:
        return translateText("relation.hostile");
      case Relation.Distrustful:
        return translateText("relation.distrustful");
      case Relation.Neutral:
        return translateText("relation.neutral");
      case Relation.Friendly:
        return translateText("relation.friendly");
      default:
        return translateText("relation.default");
    }
  }

  private displayUnitCount(player: PlayerView, type: UnitType, icon: string) {
    return !this.game.config().isUnitDisabled(type)
      ? html`<div
          class="flex items-center justify-center gap-0.5 lg:gap-1 p-0.5 lg:p-1 border rounded-md border-gray-500 text-[10px] lg:text-xs w-9 lg:w-12 h-6 lg:h-7"
          translate="no"
        >
          <img
            src=${icon}
            class="w-3 h-3 lg:w-4 lg:h-4 object-contain shrink-0"
          />
          <span>${player.totalUnitLevels(type)}</span>
        </div>`
      : "";
  }

  private allianceExpirationText(alliance: AllianceView) {
    const { expiresAt } = alliance;
    const remainingTicks = expiresAt - this.game.ticks();
    let remainingSeconds = 0;
    if (remainingTicks > 0) {
      remainingSeconds = Math.max(0, Math.floor(remainingTicks / 10)); // 10 ticks per second
    }
    return renderDuration(remainingSeconds);
  }

  private renderPlayerNameIcons(icons: ReturnType<typeof getPlayerIcons>) {
    if (icons.length === 0) {
      return html``;
    }

    return html`<span class="flex items-center gap-1 shrink-0">
      ${icons.map((icon) =>
        icon.kind === EMOJI_ICON_KIND && icon.text
          ? html`<span class="h-4 w-4 font-mono text-sm shrink-0" translate="no"
              >${icon.text}</span
            >`
          : icon.kind === IMAGE_ICON_KIND && icon.src
            ? html`<img src=${icon.src} alt="" class="w-4 h-4 shrink-0" />`
            : html``,
      )}
    </span>`;
  }

  /**
   * Returns a CSS font-size value for the player name that scales down when
   * icon pressure + name length would overflow the available row width.
   * Uses calc(var(--text-lg) * scale) so the result always respects the
   * CSS variable; min is var(--text-lg)/2, max is var(--text-lg).
   */
  private getNameFontSize(params: {
    nameLength: number;
    iconCount: number;
    hasFlag: boolean;
    hasBetrayal: boolean;
    hasAlliance: boolean;
    typeAndTeamLen: number;
  }): { fontSize: string; isAllianceWrapped: boolean } {
    const {
      nameLength,
      iconCount,
      hasFlag,
      hasBetrayal,
      hasAlliance,
      typeAndTeamLen,
    } = params;

    // Approximate char-widths each element occupies at --text-lg.
    const DESKTOP_PRESSURE = {
      perIcon: 2.0,
      icon: 0.5,
      flag: 3.5,
      betrayal: 4.2,
      alliance: 6.7,
      allianceWrapped: 3.9,
    } as const;

    const MOBILE_PRESSURE = {
      perIcon: 2.2,
      icon: 0.5,
      flag: 4.2,
      betrayal: 4.6,
      alliance: 8.6,
      allianceWrapped: 4.8,
    } as const;

    const width = window.innerWidth;
    const isDesktop = width >= 1024;

    const PRESSURE = isDesktop ? DESKTOP_PRESSURE : MOBILE_PRESSURE;

    // Convert text-xs (12px) mono chars to name font mono chars:
    // Desktop (text-lg = 18px): ratio is 12/18 = 0.666 + gap(8px/10.8px = 0.74)
    // Mobile (text-sm = 14px): ratio is 12/14 = 0.857 + gap(4px/8.4px = 0.47)
    const typeAndTeamPressure = isDesktop
      ? typeAndTeamLen * (12 / 18) + 8 / 10.8
      : typeAndTeamLen * (12 / 14) + 4 / 8.4;

    const basePressure =
      typeAndTeamPressure +
      iconCount * PRESSURE.perIcon +
      (iconCount ? PRESSURE.icon : 0) +
      (hasFlag ? PRESSURE.flag : 0) +
      (hasBetrayal ? PRESSURE.betrayal : 0);

    let capacity: number;

    if (width < 640) {
      // Below 640px, overlay 100% viewport width.
      // space grows dynamically with width
      capacity = 28.1 + (Math.max(360, width) - 360) * 0.119;
    } else if (width < 768) {
      // 640px - 767px: sm:w-[500px], troop col w-28
      // space = 376px / 8.4px = 44.8 chars.
      capacity = 44.8;
    } else if (width < 1024) {
      // 768px - 1023px: sm:w-[500px],  troop col md:w-36
      // space = 344px / 8.4px = 41.0 chars.
      capacity = 41.0;
    } else {
      // >= 1024px: sm:w-[500px], font-size text-lg (18px, 10.8px/char).
      // space = 336px / 10.8px = 31.1 chars. The shortcut buttons, when
      // shown, bring their own panel width (34px left, 64px right), so they
      // don't change this.
      capacity = 31.1;
    }

    let isAllianceWrapped = false;
    let alliancePressure = hasAlliance ? PRESSURE.alliance : 0;
    let scale = (capacity - (basePressure + alliancePressure)) / nameLength;

    // If alliance active and font scale < 0.85
    // word-wrap alliance (icon & duration) to reduce width.
    if (hasAlliance && scale < 0.85) {
      isAllianceWrapped = true;
      alliancePressure = PRESSURE.allianceWrapped;
      scale = (capacity - (basePressure + alliancePressure)) / nameLength;
    }

    const textSize = isDesktop ? "lg" : "sm";
    const fontSize = `clamp(var(--text-${textSize}) * .65, var(--text-${textSize}) * ${scale.toFixed(3)}, var(--text-${textSize}))`;

    return { fontSize, isAllianceWrapped };
  }

  private renderShortcutButton(
    icon: string,
    title: string,
    keybind: string | undefined,
    onClick: () => void,
  ) {
    const key = keybind ? formatKeyForDisplay(keybind) : "";
    // Icon only, with the key as a corner badge, to keep the panel narrow.
    return html`<button
      class="relative flex items-center justify-center size-6.5 border rounded-md border-gray-500 hover:bg-white/10 cursor-pointer"
      title=${title}
      @click=${(e: MouseEvent) => {
        e.stopPropagation();
        onClick();
        this.hide();
      }}
    >
      <img src=${icon} alt="" class="size-5 object-contain" />
      ${
        key
          ? html`<span
              class="pointer-events-none absolute -bottom-1 -right-1 px-0.5 rounded-sm bg-gray-800 text-[9px] leading-tight font-mono text-gray-300"
              translate="no"
              >${key}</span
            >`
          : ""
      }
    </button>`;
  }

  private renderPlayerInfo(player: PlayerView) {
    const myPlayer = this.game.myPlayer();
    const isFriendly = myPlayer?.isFriendly(player);
    const isAllied = myPlayer?.isAlliedWith(player);
    const traitorTicks = player.getTraitorRemainingTicks();
    let allianceHtml: TemplateResult | null = null;
    let betrayalHtml: TemplateResult | null = null;
    const firstPlace = getFirstPlacePlayer(this.game);
    const playerIcons = getPlayerIcons({ game: this.game, player, firstPlace });
    const maxTroops = this.game.config().maxTroops(player);
    const attackingTroops = player
      .outgoingAttacks()
      .map((a) => a.troops)
      .reduce((a, b) => a + b, 0);
    const totalTroops = player.troops();

    let playerType = "";
    switch (player.type()) {
      case PlayerType.Bot:
        playerType = translateText("player_type.bot");
        break;
      case PlayerType.Nation:
        playerType = translateText("player_type.nation");
        break;
      case PlayerType.Human:
        playerType = translateText("player_type.player");
        break;
    }
    const clanTag = this.game.teamClanTag(player.team());
    const playerTeam = getTranslatedPlayerTeamLabel(player.team(), clanTag);

    const typeLen = playerType.length;
    const hasTeam = playerTeam !== "" && player.type() !== PlayerType.Bot;
    const teamStr = clanTag ?? playerTeam;
    const teamLen = hasTeam ? teamStr.length + 2 : 0; // +2 for brackets

    // The column width is determined by the longest string in the flex-col
    const typeAndTeamLen = Math.max(typeLen, teamLen);

    const { fontSize, isAllianceWrapped } = this.getNameFontSize({
      nameLength: player.displayName().length,
      iconCount: playerIcons.length,
      hasFlag: !!player.cosmetics.flag,
      hasBetrayal: traitorTicks > 0,
      hasAlliance: isAllied ?? false,
      typeAndTeamLen,
    });

    if (isAllied) {
      const alliance = myPlayer
        ?.alliances()
        .find((alliance) => alliance.other === player.id());
      if (alliance !== undefined) {
        allianceHtml = isAllianceWrapped
          ? html`<div
              class="${
                traitorTicks === 0 ? "ml-auto" : ""
              } flex flex-col items-center gap-0 text-xs font-bold leading-none shrink-0"
            >
              <img
                src=${allianceIcon}
                width="14"
                height="14"
                class="shrink-0"
              />
              <span class="text-[10px] leading-tight"
                >${this.allianceExpirationText(alliance)}</span
              >
            </div>`
          : html`<div
              class="${
                traitorTicks === 0 ? "ml-auto" : ""
              } flex items-center mr-0 gap-1 text-xs font-bold leading-tight shrink-0"
            >
              <img
                src=${allianceIcon}
                width="18"
                height="18"
                class="shrink-0"
              />
              <span>${this.allianceExpirationText(alliance)}</span>
            </div>`;
      }
    }

    if (traitorTicks > 0) {
      betrayalHtml = html`<span class="flex ml-auto items-center shrink-0 "
        ><img src=${traitorIcon} alt="" class="w-4 h-4 shrink-0" />
        <span
          class="text-sm text-red-900 
          drop-shadow-[-.2px_-.2px_.8px_rgba(0,0,0,.7),.2px_.2px_.8px_rgba(0,0,0,.7)]"
        >
          ${renderDuration(Math.floor(traitorTicks / 10))} </span
        ><span></span
      ></span>`;
    }

    const keybinds = this.userSettings.keybinds(Platform.isMac);
    const backdrop = this.cardBackdropFor(player);

    return html`
      <div
        class="flex items-start gap-1 lg:gap-2 lg:flex-wrap p-1 lg:p-1.5${
          backdrop === undefined
            ? ""
            : " sm:[background-image:var(--card-backdrop)] bg-cover bg-center"
        }"
        style=${ifDefined(
          backdrop === undefined ? undefined : `--card-backdrop: ${backdrop}`,
        )}
      >
        ${
          myPlayer && this.showShortcutButtons()
            ? html`<div class="flex flex-col gap-1 self-center shrink-0">
                ${
                  player !== myPlayer
                    ? this.renderShortcutButton(
                        chatIcon,
                        translateText("player_panel.chat"),
                        keybinds.quickChat,
                        () =>
                          this.eventBus.emit(new ShowPlayerChatEvent(player)),
                      )
                    : ""
                }
                ${this.renderShortcutButton(
                  emojiIcon,
                  translateText("player_panel.emotes"),
                  keybinds.emojiMenu,
                  () =>
                    this.eventBus.emit(new ShowPlayerEmojiMenuEvent(player)),
                )}
              </div>`
            : ""
        }
        <!-- From lg the top row can squeeze the card (a big HUD size, a wide
             leaderboard), so it wraps rather than cut: below 460px here (the
             troops and the six unit counts side by side) the counts drop to
             a line of their own, then the name goes below the troops, then
             the side buttons wrap. -->
        <div
          class="flex flex-1 items-start self-stretch gap-1 lg:gap-2 lg:flex-wrap lg:@container lg:min-w-[min(9rem,100%)]"
        >
          <!-- Left: Gold & Troop bar -->
          <div class="flex flex-col gap-1 shrink-0 w-28 md:w-36 max-w-full">
            <div class="flex items-center gap-1">
              <div
                class="flex items-center justify-center px-1 py-0.5 border rounded-md border-yellow-400 font-bold text-yellow-400 text-sm lg:gap-1"
                translate="no"
              >
                <img src=${goldCoinIcon} width="13" height="13" />
                <span class="px-0.5">${renderNumber(player.gold())}</span>
              </div>
              <div
                class="flex flex-1 flex-col items-center justify-center text-xs font-bold ${
                  attackingTroops > 0 ? "text-aquarius" : "text-white/40"
                } drop-shadow-[0_1px_1px_rgba(0,0,0,0.8)]"
                translate="no"
              >
                <span class="flex items-center gap-px leading-none text-xs"
                  ><img
                    class="w-2.5 h-2.5 inline-block ${
                      attackingTroops > 0
                        ? ""
                        : "brightness-0 invert opacity-40"
                    }"
                    src=${attackingTroops > 0 ? soldierIconAquarius : soldierIcon}
                    alt=""
                    aria-hidden="true"
                  />↑</span
                >
                <span class="tabular-nums leading-none text-sm mt-0.5"
                  >${renderTroops(attackingTroops)}</span
                >
              </div>
            </div>
            <div translate="no">
              ${this.renderTroopBar(player, totalTroops, attackingTroops, maxTroops)}
            </div>
          </div>
          <!-- Right: Player identity + Units below -->
          <div
            class="flex flex-col flex-1 justify-between self-stretch lg:@max-[460px]:contents"
          >
            <div
              class="flex items-center gap-1 lg:gap-2 lg:@max-[460px]:flex-1 lg:@max-[460px]:flex-wrap lg:@max-[460px]:self-center lg:@max-[460px]:min-w-24 font-bold text-sm lg:text-lg ${this.getPlayerNameColor(
                isFriendly ?? false,
              )}"
            >
              ${
                player.cosmetics.flag
                  ? html`<img
                      class="h-6 object-contain shrink-0"
                      src=${assetUrl(player.cosmetics.flag!)}
                    />`
                  : html``
              }
              <div class="shrink min-w-0">
                <span
                  class="font-mono inline-block leading-[1.2] wrap-anywhere"
                  style="font-size: ${fontSize}"
                  >${player.displayName()}</span
                >
              </div>
              ${this.getRelationSmiley(player, myPlayer)}
              ${
                playerTeam !== "" && player.type() !== PlayerType.Bot
                  ? html`<div
                      class="flex flex-col items-center leading-tight shrink-0"
                    >
                      <span
                        class="text-gray-400 text-xs font-mono font-normal whitespace-nowrap"
                        >${playerType}</span
                      >
                      <span
                        class="text-xs font-mono font-normal text-gray-400 whitespace-nowrap"
                        >[<span
                          style="color: ${themeProvider
                            .current()
                            .teamColor(player.team()!)
                            .toHex()}"
                          >${clanTag ?? playerTeam}</span
                        >]</span
                      >
                    </div>`
                  : html`<span
                      class="text-gray-400 text-xs font-mono font-normal shrink-0 whitespace-nowrap"
                      >${playerType}</span
                    >`
              }
              ${this.renderPlayerNameIcons(playerIcons)} ${betrayalHtml ?? ""}
              ${allianceHtml ?? ""}
            </div>
            <!-- The six counts take 308px in a row; short of that, two rows
                 of three. -->
            <div
              class="flex gap-0.5 lg:gap-1 items-center mt-0.5 lg:@max-[460px]:basis-full lg:@max-[460px]:flex-wrap lg:@max-[308px]:max-w-38"
            >
              ${this.displayUnitCount(player, UnitType.City, cityIcon)}
              ${this.displayUnitCount(player, UnitType.Factory, factoryIcon)}
              ${this.displayUnitCount(player, UnitType.Port, portIcon)}
              ${this.displayUnitCount(
                player,
                UnitType.MissileSilo,
                missileSiloIcon,
              )}
              ${this.displayUnitCount(
                player,
                UnitType.SAMLauncher,
                samLauncherIcon,
              )}
              ${this.displayUnitCount(player, UnitType.Warship, warshipIcon)}
            </div>
          </div>
        </div>
        ${
          myPlayer && this.showShortcutButtons()
            ? this.renderActionButtons(player, myPlayer, keybinds)
            : ""
        }
      </div>
    `;
  }

  // A card owner's background as CSS layers (shade over the art) for the info
  // row, or undefined. Shown only from 640px (the sm: class above), where the
  // overlay is a fixed-width panel and the row crops the centre band of the
  // 2800×400 art; a phone's full-width strip shows today's plain panel. Still
  // only: no effect layers here, beside a running game.
  private cardBackdropFor(player: PlayerView): string | undefined {
    const visible = visiblePlayerCard(
      this.game,
      player,
      this.userSettings.anonymousNames(),
    );
    if (visible?.card.background === undefined) return undefined;
    const cosmetics = getCachedCosmetics();
    if (cosmetics === null) {
      // Not loaded yet: shown from the next render once it is.
      this.requestCosmetics();
      return undefined;
    }
    // Only once the image has loaded; a broken one leaves today's row.
    const url = loadedCardBackgroundUrl(
      visible.card.background,
      cosmetics,
      this.onArtLoaded,
    );
    return url === null ? undefined : stillBackdropLayers(url);
  }

  private readonly onArtLoaded = () => this.requestUpdate();
  // A failed fetch is tried again by a later render.
  private readonly catalogueRequest = new CardCatalogueRequest(
    () => fetchCosmetics(),
    () => this.requestUpdate(),
  );
  private requestCosmetics(): void {
    this.catalogueRequest.request();
  }

  // Right side: what I can do to the player, each with its keybind. Request
  // and break alliance share a slot, as only one applies at a time. The
  // column keeps its width when empty, so the panel doesn't shift.
  private renderActionButtons(
    player: PlayerView,
    myPlayer: PlayerView,
    keybinds: Record<string, string>,
  ) {
    const can =
      player !== myPlayer && this.playerActions?.player === player
        ? this.playerActions
        : null;
    const tile = this.tile ?? undefined;
    const buttons: TemplateResult[] = [];
    if (can?.requestAlliance) {
      buttons.push(
        this.renderShortcutButton(
          requestAllianceIcon,
          translateText("player_panel.send_alliance"),
          keybinds.requestAlliance,
          () =>
            this.eventBus.emit(new DoRequestAllianceEvent(tile, player.id())),
        ),
      );
    } else if (can?.breakAlliance) {
      buttons.push(
        this.renderShortcutButton(
          breakAllianceIcon,
          translateText("player_panel.break_alliance"),
          keybinds.breakAlliance,
          () => this.eventBus.emit(new DoBreakAllianceEvent(tile, player.id())),
        ),
      );
    }
    if (can?.target) {
      buttons.push(
        this.renderShortcutButton(
          targetIcon,
          translateText("player_panel.target"),
          keybinds.targetPlayer,
          () => this.eventBus.emit(new DoTargetPlayerEvent(tile, player.id())),
        ),
      );
    }
    if (can?.boat) {
      buttons.push(
        this.renderShortcutButton(
          boatIcon,
          translateText("user_setting.boat_attack"),
          keybinds.boatAttack,
          () => this.eventBus.emit(new DoBoatAttackEvent(tile)),
        ),
      );
    }
    return html`<div
      class="grid grid-rows-2 grid-flow-col auto-cols-max justify-end gap-1 self-center shrink-0 w-14 ms-auto"
    >
      ${buttons}
    </div>`;
  }

  // A troop fill ended its glide: once both have, the bar takes what changed
  // meanwhile.
  private onTroopGlideEnd = (event: TransitionEvent) => {
    if (!(event.target as Element).hasAttribute("data-troop-fill")) return;
    if (this.troopGlide.check(this.troopFills(), { ended: true })) {
      this.requestUpdate();
    }
  };

  private troopFills() {
    return this.querySelectorAll("[data-troop-fill]");
  }

  // The card hid, or shows another player's bar drawn anew: a glide that
  // can't run any more ends here.
  updated() {
    if (this.troopGlide.check(this.troopFills())) this.requestUpdate();
  }

  private renderTroopBar(
    player: PlayerView,
    totalTroops: number,
    attackingTroops: number,
    maxTroops: number,
  ) {
    const base = Math.max(maxTroops, 1);
    const greenPercentRaw = (totalTroops / base) * 100;
    const orangePercentRaw = (attackingTroops / base) * 100;

    const greenPercent = Math.max(0, Math.min(100, greenPercentRaw));
    const orangePercent = Math.max(
      0,
      Math.min(100 - greenPercent, orangePercentRaw),
    );
    // Another player's bar starts at their troops: gliding there from the
    // last one, it would lag behind the card's numbers.
    if (player !== this.troopBarPlayer) {
      this.troopGlide.forget();
      this.troopBarPlayer = player;
    }
    const {
      lengths: [green, out],
      glide,
    } = this.troopGlide.next([greenPercent, orangePercent]);
    const fill = `absolute inset-y-0 left-0 w-full origin-left ${
      glide ? "transition-transform duration-200 ease-out" : ""
    }`;

    return html`
      <div
        class="w-full h-5 lg:h-6 border border-gray-600 rounded-md bg-gray-900/60 overflow-hidden relative"
      >
        <div
          class="relative h-full"
          ?data-gliding=${glide}
          @transitionend=${this.onTroopGlideEnd}
          @transitioncancel=${this.onTroopGlideEnd}
        >
          <div
            data-troop-fill
            class="${fill} bg-sky-700"
            style="transform: scaleX(${green / 100});"
          ></div>
          <div
            data-troop-fill
            class="${fill} bg-malibu-blue"
            style="transform: translateX(${green}%) scaleX(${out / 100});"
          ></div>
        </div>
        <div
          class="absolute inset-0 flex items-center justify-between px-1.5 text-sm font-bold leading-none pointer-events-none"
          translate="no"
        >
          <span class="text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.8)]"
            >${renderTroops(totalTroops)}</span
          >
          <span class="text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.8)]"
            >${renderTroops(maxTroops)}</span
          >
        </div>
        <img
          src=${soldierIcon}
          alt=""
          aria-hidden="true"
          width="14"
          height="14"
          class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 brightness-0 invert drop-shadow-[0_1px_1px_rgba(0,0,0,0.8)] pointer-events-none"
        />
      </div>
    `;
  }

  private renderUnitInfo(unit: UnitView) {
    const isAlly =
      (unit.owner() === this.game.myPlayer() ||
        this.game.myPlayer()?.isFriendly(unit.owner())) ??
      false;

    return html`
      <div class="p-2">
        <div class="font-bold mb-1 ${isAlly ? "text-green-500" : "text-white"}">
          ${unit.owner().displayName()}
        </div>
        <div class="mt-1">
          <div class="text-sm opacity-80">${unit.type()}</div>
          ${
            unit.hasHealth()
              ? html` <div class="text-sm">Health: ${unit.health()}</div> `
              : ""
          }
          ${
            unit.type() === UnitType.TransportShip
              ? html`
                  <div class="text-sm">
                    Troops: ${renderTroops(unit.troops())}
                  </div>
                `
              : ""
          }
        </div>
      </div>
    `;
  }

  render() {
    // The onboarding tutorial keeps the screen to its own guide.
    if (!this._isActive || this.game.config().gameConfig().tutorial === true) {
      this.troopGlide.forget();
      return html``;
    }

    const containerClasses = this._isInfoVisible
      ? "opacity-100 visible pointer-events-auto"
      : "opacity-0 invisible pointer-events-none";

    // A unit's card (owner, type, troops; data-card="unit") is only as wide
    // as its text, up to the player card's width. Below sm it isn't a
    // full-width bar, so its free corner is rounded.
    const size = this.showShortcutButtons()
      ? "sm:w-[598px] data-[card=unit]:sm:max-w-[598px]"
      : "sm:w-[500px] data-[card=unit]:sm:max-w-[500px]";

    // From lg it sits in the top HUD row (index.html), which shifts or narrows
    // it to clear the open leaderboard.
    return html`
      <div
        class="max-lg:fixed max-lg:top-0 max-lg:left-0 max-lg:right-0 sm:max-lg:left-1/2 sm:max-lg:right-auto sm:max-lg:-translate-x-1/2 max-lg:z-[1001]"
        style="margin-top: calc(${this.barOffset}px / var(--hud-zoom, 1) + var(--game-health-offset, 0px));"
        @click=${() => this.hide()}
        @contextmenu=${(e: MouseEvent) => e.preventDefault()}
      >
        <div
          class="hud-panel min-[1200px]:rounded-lg sm:rounded-b-lg text-white text-lg lg:text-base w-full ${size} data-[card=unit]:w-fit data-[card=unit]:sm:w-fit data-[card=unit]:max-w-full data-[card=unit]:max-sm:rounded-ee-lg lg:max-w-full overflow-hidden ${containerClasses}"
          data-card=${this.unit ? "unit" : "player"}
          @mouseenter=${this.onPanelEnter}
          @mouseleave=${this.onPanelLeave}
        >
          ${this.player ? this.renderPlayerInfo(this.player) : ""}
          ${this.unit ? this.renderUnitInfo(this.unit) : ""}
        </div>
      </div>
    `;
  }

  createRenderRoot() {
    return this; // Disable shadow DOM to allow Tailwind styles
  }
}
