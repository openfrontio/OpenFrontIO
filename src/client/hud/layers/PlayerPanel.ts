import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  AllPlayers,
  GameType,
  PlayerActions,
  PlayerProfile,
  PlayerType,
  Relation,
} from "@openfront/engine-api/game/GameTypes";
import { Emoji, flattenedEmojiTable } from "@openfront/engine-api/Schemas";
import { renderNumber, renderTroops } from "@openfront/engine-lib/Format";
import { canKickRole, type UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import { EventBus } from "@openfront/shared/EventBus";
import {
  type LevelBadge,
  packLevelBadge,
} from "@openfront/shared/LevelBadgeWire";
import type { PlayerCard } from "@openfront/shared/PlayerCardSchemas";
import { html, LitElement } from "lit";
import { customElement, state } from "lit/decorators.js";
import Countries from "resources/countries.json" with { type: "json" };
import { fetchLobbyListed, getUserMe } from "../../Api";
import { CardCatalogueRequest } from "../../components/card/CardCatalogueRequest";
import {
  buildPlayerCardView,
  type PlayerCardView,
} from "../../components/card/PlayerCardModel";
import "../../components/card/PlayerCard";
import type { OfIconName } from "../../components/OfIcon";
import "../../components/EquippedCosmeticsRow";
import "../../components/LevelBadge";
import { staffTagTemplate } from "../../components/StaffTag";
import { actionButton } from "../../components/ui/ActionButton";
import { Controller } from "../../Controller";
import "../../components/ui/Divider";
import { fetchCosmetics, getCachedCosmetics } from "../../Cosmetics";
import {
  CloseViewEvent,
  ContextMenuEvent,
  MouseUpEvent,
  ShowBuildMenuEvent,
  ShowChatMenuEvent,
  ShowEmojiMenuEvent,
  ShowPlayerPanelEvent,
  SwapRocketDirectionEvent,
} from "../../InputHandler";
import { KickRefusedEvent } from "../../LobbyEvents";
import { lobbyLevelBadge } from "../../LobbyRosterLevels";
import { TransformHandler } from "../../TransformHandler";
import {
  PlayerReportedEvent,
  SendAllianceRequestIntentEvent,
  SendBreakAllianceIntentEvent,
  SendEmbargoAllIntentEvent,
  SendEmbargoIntentEvent,
  SendEmojiIntentEvent,
  SendTargetPlayerIntentEvent,
} from "../../Transport";
import { UIState } from "../../UIState";
import { UserSettings } from "../../UserSettings";
import { renderDuration, showToast, translateText } from "../../Utils";
import { GameView, PlayerView } from "../../view";
import { ticksToSeconds } from "../GameTicks";
import { HUD_ICON_BUTTON } from "../HudModal";
import { ChatModal, ShowPlayerChatEvent } from "./ChatModal";
import { EmojiTable, ShowPlayerEmojiMenuEvent } from "./EmojiTable";
import "./PlayerModerationModal";
import "./PlayerReportModal";
import "./SendResourceModal";
import { visiblePlayerCard } from "./VisiblePlayerCard";

export function emptyPlayerActions(): PlayerActions {
  return {
    canAttack: false,
    buildableUnits: [],
    canSendEmojiAllPlayers: false,
  };
}

// The viewer's own badge from their /users/@me progress. Shown even when they
// hide their level from others, as their profile does.
export function ownLevelBadgeFrom(
  me: UserMeResponse | false,
): LevelBadge | undefined {
  const progress = me === false ? undefined : me.player.progress;
  if (progress === undefined) return undefined;
  const { level, prestige, legend } = progress;
  const badge = { level, prestige, legend };
  return packLevelBadge(badge) === undefined ? undefined : badge;
}

@customElement("player-panel")
export class PlayerPanel extends LitElement implements Controller {
  public g: GameView;
  public eventBus: EventBus;
  public transformHandler: TransformHandler;
  public emojiTable: EmojiTable;
  public uiState: UIState;

  private actions: PlayerActions | null = null;
  private tile: TileRef | null = null;
  private pendingOpenRequest: object | null = null;
  private _profileForPlayerId: number | null = null;
  private kickedPlayerIDs = new Set<string>();
  private userSettings = new UserSettings();

  @state() private sendTarget: PlayerView | null = null;
  @state() private sendMode: "troops" | "gold" | "none" = "none";
  @state() public isVisible: boolean = false;
  @state() private allianceExpiryText: string | null = null;
  @state() private allianceExpirySeconds: number | null = null;
  @state() private otherProfile: PlayerProfile | null = null;
  @state() private suppressNextHide: boolean = false;
  @state() private moderationTarget: PlayerView | null = null;
  @state() private reportTarget: PlayerView | null = null;
  // clientIDs this client has reported this game (confirmed sent by
  // Transport); the button locks after one.
  private reportedClientIDs = new Set<string>();
  @state() private playerRole: string | null = null;
  // Whether this game is a publicly listed lobby. Kept out of
  // GameStartInfo (never touches records), so it's fetched from the worker.
  @state() private gameListed = false;
  // Fallback for the viewer's own badge when this tab never saw the lobby
  // roster (a refresh or late join goes straight into the game).
  private ownLevelBadge: LevelBadge | undefined;

  setRole(role: string | null): void {
    this.playerRole = role;
  }

  private get isStaff(): boolean {
    return canKickRole(this.playerRole);
  }

  private ctModal: ChatModal;

  createRenderRoot() {
    return this;
  }

  initEventBus(eventBus: EventBus) {
    this.eventBus = eventBus;
    eventBus.on(CloseViewEvent, () => {
      this.pendingOpenRequest = null;
      if (this.isVisible) {
        this.hide();
      }
    });
    const cancelPendingOpen = () => {
      this.pendingOpenRequest = null;
    };
    eventBus.on(ContextMenuEvent, cancelPendingOpen);
    eventBus.on(MouseUpEvent, cancelPendingOpen);
    eventBus.on(ShowBuildMenuEvent, cancelPendingOpen);
    eventBus.on(ShowEmojiMenuEvent, cancelPendingOpen);
    eventBus.on(ShowChatMenuEvent, cancelPendingOpen);
    eventBus.on(ShowPlayerChatEvent, cancelPendingOpen);
    eventBus.on(ShowPlayerEmojiMenuEvent, cancelPendingOpen);
    eventBus.on(ShowPlayerPanelEvent, (e) => {
      this.toggleAt(e.x, e.y);
    });
    eventBus.on(SwapRocketDirectionEvent, (event) => {
      this.uiState.rocketDirectionUp = event.rocketDirectionUp;
      this.requestUpdate();
    });
    eventBus.on(PlayerReportedEvent, (event) => {
      this.reportedClientIDs.add(event.reported);
      this.requestUpdate();
      showToast(translateText("player_panel.report_sent"), "green");
    });
    eventBus.on(KickRefusedEvent, (event) => {
      // The panel marked them kicked when the request was sent.
      const target = this.g.playerByClientID(event.target);
      if (target) this.kickedPlayerIDs.delete(String(target.id()));
      showToast(translateText("player_panel.kick_refused"), "red");
      this.requestUpdate();
    });
  }
  init() {
    this.eventBus.on(MouseUpEvent, () => {
      if (this.suppressNextHide) {
        this.suppressNextHide = false;
        return;
      }
      this.hide();
    });

    this.ctModal = document.querySelector("chat-modal") as ChatModal;
    if (!this.ctModal) {
      console.warn("ChatModal element not found in DOM");
    }

    // Only private games can be listed.
    if (this.g.config().gameConfig().gameType === GameType.Private) {
      void fetchLobbyListed(this.g.gameID()).then((listed) => {
        this.gameListed = listed;
      });
    }

    // Memoised: normally answered from the profile loaded at sign-in.
    void getUserMe().then((me) => {
      this.ownLevelBadge = ownLevelBadgeFrom(me);
    });
  }

  private toggleAt(x: number | null, y: number | null) {
    if (this.isVisible || this.pendingOpenRequest !== null) {
      this.hide();
      return;
    }
    if (this.g.inSpawnPhase() || x === null || y === null) return;
    const cell = this.transformHandler.screenToWorldCoordinates(x, y);
    if (!this.g.isValidCoord(cell.x, cell.y)) return;
    const tile = this.g.ref(cell.x, cell.y);
    const owner = this.g.owner(tile);
    if (!owner.isPlayer()) return;

    if (this.g.isSpectator()) {
      this.eventBus.emit(new CloseViewEvent());
      this.show(emptyPlayerActions(), tile);
      return;
    }

    const myPlayer = this.g.myPlayer();
    if (myPlayer === null) return;
    const target = owner as PlayerView;
    const request = {};
    this.pendingOpenRequest = request;
    myPlayer
      .actions(tile)
      .then((actions) => {
        if (this.pendingOpenRequest !== request) return;
        this.pendingOpenRequest = null;
        if (this.g.owner(tile) !== target) return;
        this.eventBus.emit(new CloseViewEvent());
        this.show(actions, tile);
      })
      .catch((error) => {
        if (this.pendingOpenRequest === request) {
          this.pendingOpenRequest = null;
        }
        console.warn("Failed to load player panel actions:", error);
      });
  }

  async tick() {
    if (this.isVisible && this.tile) {
      const owner = this.g.owner(this.tile);
      if (owner && owner.isPlayer()) {
        const pv = owner as PlayerView;
        const id = pv.id();
        // fetch only if we don't have it or the player changed
        if (this._profileForPlayerId !== Number(id)) {
          this.otherProfile = await pv.profile();
          this._profileForPlayerId = Number(id);
        }
      }

      // Refresh actions & alliance expiry
      const myPlayer = this.g.myPlayer();
      if (myPlayer !== null && myPlayer.isAlive()) {
        try {
          this.actions = await myPlayer.actions(this.tile, null);
        } catch (error) {
          console.warn("Failed to refresh player panel actions:", error);
        }
        if (this.actions?.interaction?.allianceInfo?.expiresAt !== undefined) {
          const expiresAt = this.actions.interaction.allianceInfo.expiresAt;
          const remainingTicks = expiresAt - this.g.ticks();
          const remainingSeconds = Math.max(
            0,
            Math.floor(ticksToSeconds(remainingTicks)),
          );

          if (remainingTicks > 0) {
            this.allianceExpirySeconds = remainingSeconds;
            this.allianceExpiryText = renderDuration(remainingSeconds);
          } else {
            this.allianceExpirySeconds = null;
            this.allianceExpiryText = null;
          }
        } else {
          this.allianceExpirySeconds = null;
          this.allianceExpiryText = null;
        }
      } else {
        // The last countdown read while alive would stay up, frozen.
        this.allianceExpirySeconds = null;
        this.allianceExpiryText = null;
      }
      // Keep repainting while the panel is visible so live values (e.g. the
      // alliance countdowns) keep updating even after the local player dies.
      this.requestUpdate();
    }
  }

  public show(actions: PlayerActions, tile: TileRef) {
    this.pendingOpenRequest = null;
    this.suppressNextHide = false;
    this.actions = actions;
    this.tile = tile;
    this.sendMode = "none";
    this.sendTarget = null;
    this.moderationTarget = null;
    this.reportTarget = null;
    this.isVisible = true;
    this.requestUpdate();
  }

  public openSendGoldModal(
    actions: PlayerActions,
    tile: TileRef,
    target: PlayerView,
    suppressNextHide = true,
  ) {
    this.pendingOpenRequest = null;
    this.suppressNextHide = suppressNextHide;
    this.actions = actions;
    this.tile = tile;
    this.sendTarget = target;
    this.sendMode = "gold";
    this.moderationTarget = null;
    this.reportTarget = null;
    this.isVisible = true;
    this.requestUpdate();
  }

  public hide() {
    this.pendingOpenRequest = null;
    this.suppressNextHide = false;
    this.isVisible = false;
    this.sendMode = "none";
    this.sendTarget = null;
    this.moderationTarget = null;
    this.reportTarget = null;
    this.requestUpdate();
  }

  private handleClose(e: Event) {
    e.stopPropagation();
    this.hide();
  }

  private handleAllianceClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.eventBus.emit(new SendAllianceRequestIntentEvent(myPlayer, other));
    this.hide();
  }

  private handleBreakAllianceClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.eventBus.emit(new SendBreakAllianceIntentEvent(myPlayer, other));
    this.hide();
  }

  private openSendTroops(target: PlayerView) {
    this.suppressNextHide = true;
    this.sendTarget = target;
    this.sendMode = "troops";
  }

  private openSendGold(target: PlayerView) {
    this.suppressNextHide = true;
    this.sendTarget = target;
    this.sendMode = "gold";
  }

  private handleDonateTroopClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.openSendTroops(other);
  }

  private handleDonateGoldClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.openSendGold(other);
  }

  private closeSend = () => {
    this.sendTarget = null;
    this.sendMode = "none";
  };

  private confirmSend = (
    e: CustomEvent<{ amount: number; closePanel?: boolean }>,
  ) => {
    this.closeSend();
    if (e.detail?.closePanel) this.hide();
  };

  private handleEmbargoClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.eventBus.emit(new SendEmbargoIntentEvent(other, "start"));
    this.hide();
  }

  private handleStopEmbargoClick(
    e: Event,
    myPlayer: PlayerView,
    other: PlayerView,
  ) {
    e.stopPropagation();
    this.eventBus.emit(new SendEmbargoIntentEvent(other, "stop"));
    this.hide();
  }

  private onStopTradingEnemiesClick(e: Event) {
    e.stopPropagation();
    this.eventBus.emit(new SendEmbargoAllIntentEvent("start"));
  }

  private onStartTradingEnemiesClick(e: Event) {
    e.stopPropagation();
    this.eventBus.emit(new SendEmbargoAllIntentEvent("stop"));
  }

  private handleEmojiClick(e: Event, myPlayer: PlayerView, other: PlayerView) {
    e.stopPropagation();
    this.emojiTable.showTable((emoji: string) => {
      if (myPlayer === other) {
        this.eventBus.emit(
          new SendEmojiIntentEvent(
            AllPlayers,
            flattenedEmojiTable.indexOf(emoji as Emoji),
          ),
        );
      } else {
        this.eventBus.emit(
          new SendEmojiIntentEvent(
            other,
            flattenedEmojiTable.indexOf(emoji as Emoji),
          ),
        );
      }
      this.emojiTable.hideTable();
      this.hide();
    });
  }

  private handleChat(e: Event, sender: PlayerView, other: PlayerView) {
    e.stopPropagation();

    if (!this.ctModal) {
      console.warn("ChatModal element not found in DOM");
      return;
    }

    this.ctModal.open(sender, other);
    this.hide();
  }

  private handleTargetClick(e: Event, other: PlayerView) {
    e.stopPropagation();
    this.eventBus.emit(new SendTargetPlayerIntentEvent(other.id()));
    this.hide();
  }

  private openModeration(e: MouseEvent, other: PlayerView) {
    e.stopPropagation();
    this.suppressNextHide = true;
    this.moderationTarget = other;
  }

  private closeModeration = () => {
    this.moderationTarget = null;
  };

  private handleModerationKicked = (e: CustomEvent<{ playerId?: string }>) => {
    const playerId = e.detail?.playerId;
    if (playerId) this.kickedPlayerIDs.add(String(playerId));
    this.closeModeration();
    this.hide();
  };

  private openReport(e: MouseEvent, other: PlayerView) {
    e.stopPropagation();
    this.suppressNextHide = true;
    this.reportTarget = other;
  }

  private closeReport = () => {
    this.reportTarget = null;
  };

  // Anyone may report another human of a multiplayer game. Singleplayer
  // records are client-authored and the API ignores their reports; once the
  // game is decided the record has been archived and the server refuses.
  private canReport(my: PlayerView, other: PlayerView): boolean {
    return (
      this.g.config().gameConfig().gameType !== GameType.Singleplayer &&
      !this.g.config().isReplay() &&
      !this.g.gameOver() &&
      other !== my &&
      other.type() === PlayerType.Human &&
      !!other.clientID()
    );
  }

  private handleToggleRocketDirection(e: Event) {
    e.stopPropagation();
    const next = !this.uiState.rocketDirectionUp;
    this.eventBus.emit(new SwapRocketDirectionEvent(next));
  }

  private identityChipProps(type: PlayerType): {
    labelKey: string;
    classes: string;
    icon?: OfIconName;
  } {
    switch (type) {
      case PlayerType.Nation:
        return {
          labelKey: "player_type.nation",
          classes: "border-indigo-400/25 bg-indigo-500/10 text-indigo-200",
          icon: "nation",
        };
      case PlayerType.Bot:
        return {
          labelKey: "player_type.bot",
          classes: "border-purple-400/25 bg-purple-500/10 text-purple-200",
          icon: "tribe",
        };
      case PlayerType.Human:
      default:
        return {
          labelKey: "player_type.player",
          classes: "border-zinc-400/20 bg-zinc-500/5 text-zinc-300",
        };
    }
  }

  private getRelationClass(relation: Relation): string {
    const base =
      "inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-0.5 " +
      "shadow-[inset_0_0_8px_rgba(255,255,255,0.04)]";

    switch (relation) {
      case Relation.Hostile:
        return `${base} border-red-400/30 bg-red-500/10 text-red-200`;
      case Relation.Distrustful:
        return `${base} border-red-300/40 bg-red-300/10 text-red-300`;
      case Relation.Friendly:
        return `${base} border-emerald-400/30 bg-emerald-500/10 text-emerald-200`;
      case Relation.Neutral:
      default:
        return `${base} border-zinc-400/30 bg-zinc-500/10 text-zinc-200`;
    }
  }

  private getRelationName(relation: Relation): string {
    switch (relation) {
      case Relation.Hostile:
        return translateText("relation.hostile");
      case Relation.Distrustful:
        return translateText("relation.distrustful");
      case Relation.Friendly:
        return translateText("relation.friendly");
      case Relation.Neutral:
      default:
        return translateText("relation.neutral");
    }
  }

  private getExpiryColorClass(seconds: number | null): string {
    if (seconds === null) return "text-white"; // Default color

    if (seconds <= 30) return "text-red-400"; // Last 30 seconds: Red
    if (seconds <= 60) return "text-yellow-400"; // Last 60 seconds: Yellow
    return "text-emerald-400"; // More than 60 seconds: Green
  }

  private getTraitorRemainingSeconds(player: PlayerView): number | null {
    const ticksLeft = player.getTraitorRemainingTicks();
    if (!player.isTraitor() || ticksLeft <= 0) return null;
    return Math.ceil(ticksToSeconds(ticksLeft));
  }

  private renderTraitorBadge(other: PlayerView) {
    if (!other.isTraitor()) return html``;

    const secs = this.getTraitorRemainingSeconds(other);
    const label = secs !== null ? renderDuration(secs) : null;
    const dotCls =
      secs !== null
        ? `mx-1 size-1 rounded-full bg-red-400/70 ${secs <= 10 ? "animate-pulse" : ""}`
        : "";

    return html`
      <div class="mt-1" role="status" aria-live="polite" aria-atomic="true">
        <span
          class="inline-flex items-center gap-2 rounded-sm border border-red-400/30
            bg-red-500/10 px-2.5 py-0.5 text-sm font-semibold text-red-200
            shadow-[inset_0_0_8px_rgba(239,68,68,0.12)]"
          title=${translateText("player_panel.traitor")}
        >
          <of-icon name="traitor" size="12"></of-icon>
          <span class="tracking-tight"
            >${translateText("player_panel.traitor")}</span
          >
          ${
            label
              ? html`<span class=${dotCls}></span>
                  <span
                    class="tabular-nums font-bold text-red-100 whitespace-nowrap text-sm"
                  >
                    ${label}
                  </span>`
              : ""
          }
        </span>
      </div>
    `;
  }

  private renderModeration(
    // Null for someone watching without ever having had a player.
    my: PlayerView | null,
    other: PlayerView,
    isStaff: boolean,
  ) {
    const canReport = my !== null && this.canReport(my, other);
    // The host of a publicly listed game cannot kick (server-enforced), so
    // don't offer the panel; staff keep it for moderation.
    const canModerate =
      !this.g.config().isReplay() &&
      ((my?.isLobbyCreator() ?? false) || isStaff) &&
      (!this.gameListed || isStaff);
    if (!canReport && !canModerate) return html``;
    const reported = this.reportedClientIDs.has(other.clientID() ?? "");
    const reportTitle = reported
      ? translateText("player_panel.reported")
      : translateText("player_panel.report");
    const moderationTitle = translateText("player_panel.moderation");

    return html`
      <ui-divider color="bg-white/10"></ui-divider>
      <div class="grid auto-cols-fr grid-flow-col gap-1">
        ${
          canReport
            ? actionButton({
                onClick: (e: MouseEvent) => this.openReport(e, other),
                icon: "report",
                title: reportTitle,
                label: reportTitle,
                type: "red",
                disabled: reported,
              })
            : ""
        }
        ${
          canModerate
            ? actionButton({
                onClick: (e: MouseEvent) => this.openModeration(e, other),
                icon: "shield",
                title: moderationTitle,
                label: moderationTitle,
                type: "red",
              })
            : ""
        }
      </div>
    `;
  }

  private renderRelationPillIfNation(other: PlayerView, my: PlayerView) {
    if (other.type() !== PlayerType.Nation) return html``;
    if (other.isTraitor()) return html``;
    if (my?.isAlliedWith && my.isAlliedWith(other)) return html``;
    if (!this.otherProfile || !my) return html``;

    const relation =
      this.otherProfile.relations?.[my.smallID()] ?? Relation.Neutral;
    const cls = this.getRelationClass(relation);
    const name = this.getRelationName(relation);

    return html`
      <div class="mt-1">
        <span class="text-sm font-semibold ${cls}">${name}</span>
      </div>
    `;
  }

  // The level badge from the lobby roster, for human players only; the
  // viewer's own falls back to their /users/@me. Hidden for anyone but the
  // viewer's own player while anonymous names are on: their name is
  // anonymized then (PlayerView.displayName), and the badge belongs to the
  // real one.
  private levelBadgeFor(other: PlayerView): LevelBadge | undefined {
    if (other.type() !== PlayerType.Human) return undefined;
    const clientID = other.clientID();
    const isSelf = clientID !== null && clientID === this.g.myClientID();
    if (!isSelf && this.userSettings.anonymousNames()) return undefined;
    return (
      lobbyLevelBadge(this.g.gameID(), clientID) ??
      (isSelf ? this.ownLevelBadge : undefined)
    );
  }

  // The card this viewer may see for `other`, resolved through the catalogue,
  // or null: no card, bots and nations, withheld by the server (anonymised)
  // or by the viewer's anonymous names, or the catalogue isn't loaded yet
  // (fetched, then shown on the next render).
  // The name as shown: a staff member's tag in its role colour, in place of
  // the clan tag; otherwise displayName().
  private renderPanelName(other: PlayerView) {
    const staff = other.staffRole();
    if (staff === null) return other.displayName();
    return html`${staffTagTemplate(staff, true, "")} ${other.name()}`;
  }

  private cardViewFor(other: PlayerView): PlayerCardView | null {
    const visible = visiblePlayerCard(
      this.g,
      other,
      this.userSettings.anonymousNames(),
    );
    if (visible === undefined) return null;
    const cosmetics = getCachedCosmetics();
    if (cosmetics === null) {
      this.cardCatalogueRequest.request();
      return null;
    }
    const input = {
      username: other.name(),
      clanTag: other.clanTag(),
      staff: other.staffRole() ?? undefined,
      badge: this.levelBadgeFor(other) ?? null,
      card: visible.card,
    };
    // The panel re-renders every tick and asks twice per render: hand back the
    // same view while nothing it is built from changed, so <player-card>,
    // its background and the cosmetics row don't re-render with it.
    const key = JSON.stringify([
      input.username,
      input.clanTag,
      input.staff,
      input.badge,
    ]);
    const cached = this.cardViews.get(visible.clientID);
    if (
      cached !== undefined &&
      cached.card === visible.card &&
      cached.cosmetics === cosmetics &&
      cached.key === key
    ) {
      return cached.view;
    }
    const view = buildPlayerCardView(input, cosmetics);
    this.cardViews.set(visible.clientID, {
      card: visible.card,
      cosmetics,
      key,
      view,
    });
    return view;
  }

  // Each player's last card view and what it was built from.
  private readonly cardViews = new Map<
    string,
    {
      card: PlayerCard;
      cosmetics: Cosmetics;
      key: string;
      view: PlayerCardView;
    }
  >();
  // A failed fetch is tried again by a later render.
  private readonly cardCatalogueRequest = new CardCatalogueRequest(
    () => fetchCosmetics(),
    () => this.requestUpdate(),
  );

  // The cosmetics the player has equipped, plus their card's paid items.
  private renderCosmeticsRow(other: PlayerView) {
    // Another player's look can be saved for the end screen; not your own.
    const clientID = other.clientID();
    const theirs = clientID !== null && clientID !== this.g.myClientID();
    return html`<equipped-cosmetics-row
      .cosmetics=${other.cosmetics}
      .card=${this.cardViewFor(other)}
      .lookGameID=${theirs ? this.g.gameID() : null}
      .lookClientID=${theirs ? clientID : null}
    ></equipped-cosmetics-row>`;
  }

  private renderIdentityRow(other: PlayerView, my: PlayerView) {
    // A card owner's compact card replaces the flag, badge and name, still
    // (never animated) beside the running game, with the close button at the
    // end of its row. Card owners are human, so there is no player-type chip.
    const cardView = this.cardViewFor(other);
    if (cardView !== null) {
      return html`
        <div class="flex items-center gap-2.5">
          <player-card
            class="block min-w-0 flex-1"
            .view=${cardView}
            size="panel"
          ></player-card>
          ${this.renderCloseButton()}
        </div>
        ${this.renderTraitorBadge(other)}
        ${this.renderRelationPillIfNation(other, my)}
      `;
    }
    const flagPath = other.cosmetics.flag;
    const flagCode = flagPath?.match(/\/flags\/(.+)\.svg$/)?.[1];
    const country =
      typeof flagCode === "string"
        ? Countries.find((c) => c.code === flagCode)
        : undefined;

    const chip =
      other.type() === PlayerType.Human
        ? null
        : this.identityChipProps(other.type());
    const levelBadge = this.levelBadgeFor(other);

    return html`
      <div class="flex items-center gap-2.5 flex-wrap">
        ${
          flagPath
            ? html`<img
                src=${assetUrl(flagPath)}
                alt=${country?.name ?? translateText("cosmetics.type_flag")}
                title=${country?.name ?? translateText("cosmetics.type_flag")}
                class="h-10 w-10 rounded-full object-cover"
                @error=${(e: Event) => {
                  (e.target as HTMLImageElement).style.display = "none";
                }}
              />`
            : ""
        }

        <div class="flex-1 min-w-0 flex items-center gap-2">
          ${
            levelBadge
              ? html`<level-badge
                  class="shrink-0"
                  .level=${levelBadge.level}
                  .prestige=${levelBadge.prestige}
                  ?legend=${levelBadge.legend}
                  size="28"
                ></level-badge>`
              : ""
          }
          <h2
            class="min-w-0 text-lg font-bold truncate"
            title=${other.displayName()}
          >
            ${this.renderPanelName(other)}
          </h2>
        </div>
        ${
          chip
            ? html`<span
                class=${`inline-flex h-6 items-center gap-1 rounded-sm border px-2 text-xs font-semibold ${chip.classes}`}
                role="status"
                aria-label=${translateText(chip.labelKey)}
                title=${translateText(chip.labelKey)}
              >
                ${
                  chip.icon
                    ? html`<of-icon name=${chip.icon} size="12"></of-icon>`
                    : ""
                }
                <span class="tracking-tight"
                  >${translateText(chip.labelKey)}</span
                >
              </span>`
            : html``
        }
        ${this.renderCloseButton()}
      </div>
      ${this.renderTraitorBadge(other)}
      ${this.renderRelationPillIfNation(other, my)}
    `;
  }

  // The panel's only close control: both identity rows (card or not) show it.
  private renderCloseButton() {
    return html`<button
      @click=${this.handleClose}
      class=${HUD_ICON_BUTTON}
      aria-label=${translateText("common.close") || "Close"}
      title=${translateText("common.close") || "Close"}
    >
      <of-icon name="close" size="16"></of-icon>
    </button>`;
  }

  private renderResources(other: PlayerView) {
    return html`
      <div class="grid grid-cols-2 gap-2">
        <div class="flex h-9 items-center gap-2 rounded-lg bg-white/6 px-3">
          <of-icon name="gold" size="16"></of-icon>
          <span translate="no" class="tabular-nums font-semibold">
            ${renderNumber(other.gold() || 0)}
          </span>
          <span class="min-w-0 truncate text-white/70">
            ${translateText("player_panel.gold")}</span
          >
        </div>

        <div class="flex h-9 items-center gap-2 rounded-lg bg-white/6 px-3">
          <of-icon name="troops" size="16" class="text-aquarius"></of-icon>
          <span translate="no" class="tabular-nums font-semibold">
            ${renderTroops(other.troops() || 0)}
          </span>
          <span class="min-w-0 truncate text-white/70">
            ${translateText("player_panel.troops")}</span
          >
        </div>
      </div>
    `;
  }

  private renderRocketDirectionToggle() {
    return html`
      <ui-divider color="bg-white/10"></ui-divider>
      <button
        class="flex w-full items-center justify-between rounded-lg bg-white/6 px-3 py-2 text-start text-white hover:bg-white/10 active:scale-[0.995] transition"
        @click=${(e: Event) => this.handleToggleRocketDirection(e)}
      >
        <div class="flex flex-col">
          <span class="text-sm font-semibold tracking-tight">
            ${translateText("player_panel.flip_rocket_trajectory")}
          </span>
          <span class="text-xs text-zinc-300" translate="no">
            ${
              this.uiState.rocketDirectionUp
                ? translateText("player_panel.arc_up")
                : translateText("player_panel.arc_down")
            }
          </span>
        </div>
        <of-icon name="swap" size="16" class="text-white/70"></of-icon>
      </button>
    `;
  }

  private renderStats(other: PlayerView, my: PlayerView) {
    return html`
      <!-- Betrayals -->
      <div class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        <div
          class="flex items-center gap-2 text-[15px] font-medium text-zinc-100 leading-snug"
        >
          <span class="grid size-5 place-items-center">
            <of-icon name="traitor" size="16" class="text-white/70"></of-icon>
          </span>
          <span>${translateText("player_panel.betrayals")}</span>
        </div>
        <div class="text-end text-[14px] font-bold tabular-nums">
          ${other.betrayals()}
        </div>
      </div>

      <!-- Trading / Embargo -->
      <div class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        <div
          class="flex items-center gap-2 text-[15px] font-medium text-zinc-100 leading-snug"
        >
          <span class="grid size-5 place-items-center">
            <of-icon name="trade" size="16" class="text-white/70"></of-icon>
          </span>
          <span>${translateText("player_panel.trading")}</span>
        </div>
        <div
          class="flex items-center justify-end gap-2 text-[14px] font-semibold"
        >
          ${
            other.hasEmbargoAgainst(my)
              ? html`<span class="text-amber-400"
                  >${translateText("player_panel.stopped")}</span
                >`
              : html`<span class="text-blue-400"
                  >${translateText("player_panel.active")}</span
                >`
          }
        </div>
      </div>
    `;
  }

  private renderAlliances(other: PlayerView) {
    const allies = other.allies();

    // Map ally PlayerID → expiry tick so each ally shows its own remaining time.
    const expiryByAlly = new Map<string, number>();
    for (const alliance of other.alliances()) {
      expiryByAlly.set(alliance.other, alliance.expiresAt);
    }
    const remainingTicksFor = (ally: PlayerView): number | null => {
      const expiresAt = expiryByAlly.get(ally.id());
      if (expiresAt === undefined) return null;
      return Math.max(0, expiresAt - this.g.ticks());
    };
    const remainingSecondsFor = (ally: PlayerView): number | null => {
      const remainingTicks = remainingTicksFor(ally);
      if (remainingTicks === null) return null;
      return Math.floor(ticksToSeconds(remainingTicks));
    };

    // Soonest-expiring alliances first; ties (and no-expiry allies) by name.
    const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });
    const alliesSorted = [...allies].sort((a, b) => {
      const remainingA = remainingTicksFor(a) ?? Infinity;
      const remainingB = remainingTicksFor(b) ?? Infinity;
      if (remainingA !== remainingB) return remainingA - remainingB;
      return nameCollator.compare(a.displayName(), b.displayName());
    });

    return html`
      <div class="select-none">
        <div class="flex items-center justify-between mb-2">
          <div
            id="alliances-title"
            class="text-[15px] font-medium text-zinc-200"
          >
            ${translateText("player_panel.alliances")}
          </div>
          <span
            aria-labelledby="alliances-title"
            class="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-sm
                 text-[12px] text-zinc-100 bg-white/10 border border-white/20"
          >
            ${allies.length}
          </span>
        </div>

        <div class="rounded-lg bg-white/6 w-full min-w-0">
          <ul
            class="max-h-48 overflow-y-auto p-1
                 flex flex-wrap gap-1.5
                 scrollbar-thin scrollbar-thumb-zinc-600 hover:scrollbar-thumb-zinc-500 scrollbar-track-zinc-800"
            role="list"
            aria-labelledby="alliances-title"
            translate="no"
          >
            ${
              alliesSorted.length === 0
                ? html`<li class="text-zinc-400 text-[14px] px-1">
                    ${translateText("common.none")}
                  </li>`
                : alliesSorted.map((p) => {
                    const remainingSeconds = remainingSecondsFor(p);
                    return html`<li
                      class="max-w-full inline-flex h-7 items-center gap-1.5
                           rounded-sm border border-white/10 bg-white/6
                           px-2 text-[14px] text-zinc-100
                           hover:bg-white/10 active:scale-[0.99] transition"
                      title=${p.displayName()}
                    >
                      <span class="truncate">${p.displayName()}</span>
                      ${
                        remainingSeconds !== null
                          ? html`<span
                              class="text-[11px] font-semibold leading-none tabular-nums ${this.getExpiryColorClass(
                                remainingSeconds,
                              )}"
                              >${renderDuration(remainingSeconds)}</span
                            >`
                          : ""
                      }
                    </li>`;
                  })
            }
          </ul>
        </div>
      </div>
    `;
  }

  private renderAllianceExpiry() {
    if (this.allianceExpiryText === null) return html``;
    return html`
      <div class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-base">
        <div class="font-semibold text-zinc-300">
          ${translateText("player_panel.alliance_time_remaining")}
        </div>
        <div class="text-right font-semibold">
          <span
            class="inline-flex items-center text-[14px] font-bold ${this.getExpiryColorClass(
              this.allianceExpirySeconds,
            )}"
            >${this.allianceExpiryText}</span
          >
        </div>
      </div>
    `;
  }

  private renderActions(my: PlayerView, other: PlayerView) {
    const myPlayer = this.g.myPlayer();
    const canDonateGold = this.actions?.interaction?.canDonateGold;
    const canDonateTroops = this.actions?.interaction?.canDonateTroops;
    const canSendAllianceRequest =
      this.actions?.interaction?.canSendAllianceRequest;
    const canSendEmoji =
      other === myPlayer
        ? this.actions?.canSendEmojiAllPlayers
        : this.actions?.interaction?.canSendEmoji;
    const canBreakAlliance = this.actions?.interaction?.canBreakAlliance;
    const canTarget = this.actions?.interaction?.canTarget;
    const canEmbargo = this.actions?.interaction?.canEmbargo;

    return html`
      <div class="flex flex-col gap-2.5">
        <div class="grid auto-cols-fr grid-flow-col gap-1">
          ${actionButton({
            onClick: (e: MouseEvent) => this.handleChat(e, my, other),
            icon: "chat",
            title: translateText("player_panel.chat"),
            label: translateText("player_panel.chat"),
          })}
          ${
            canSendEmoji
              ? actionButton({
                  onClick: (e: MouseEvent) =>
                    this.handleEmojiClick(e, my, other),
                  icon: "emoji",
                  title: translateText("player_panel.emotes"),
                  label: translateText("player_panel.emotes"),
                  type: "normal",
                })
              : ""
          }
          ${
            canTarget
              ? actionButton({
                  onClick: (e: MouseEvent) => this.handleTargetClick(e, other),
                  icon: "target",
                  title: translateText("player_panel.target"),
                  label: translateText("player_panel.target"),
                  type: "normal",
                })
              : ""
          }
          ${
            canDonateTroops
              ? actionButton({
                  onClick: (e: MouseEvent) =>
                    this.handleDonateTroopClick(e, my, other),
                  icon: "donate-troops",
                  title: translateText("player_panel.send_troops"),
                  label: translateText("player_panel.troops"),
                  type: "normal",
                })
              : ""
          }
          ${
            canDonateGold
              ? actionButton({
                  onClick: (e: MouseEvent) =>
                    this.handleDonateGoldClick(e, my, other),
                  icon: "donate-gold",
                  title: translateText("player_panel.send_gold"),
                  label: translateText("player_panel.gold"),
                  type: "normal",
                })
              : ""
          }
        </div>
        <ui-divider color="bg-white/10"></ui-divider>
        ${
          other === my
            ? html``
            : html`
                <div class="grid auto-cols-fr grid-flow-col gap-1">
                  ${
                    canEmbargo
                      ? actionButton({
                          onClick: (e: MouseEvent) =>
                            this.handleEmbargoClick(e, my, other),
                          icon: "embargo",
                          title: translateText("player_panel.stop_trade"),
                          label: translateText("player_panel.stop_trade"),
                          type: "yellow",
                        })
                      : actionButton({
                          onClick: (e: MouseEvent) =>
                            this.handleStopEmbargoClick(e, my, other),
                          icon: "trade",
                          title: translateText("player_panel.start_trade"),
                          label: translateText("player_panel.start_trade"),
                          type: "green",
                        })
                  }
                  ${
                    canBreakAlliance
                      ? actionButton({
                          onClick: (e: MouseEvent) =>
                            this.handleBreakAllianceClick(e, my, other),
                          icon: "break-alliance",
                          title: translateText("player_panel.break_alliance"),
                          label: translateText("player_panel.break_alliance"),
                          type: "red",
                        })
                      : ""
                  }
                  ${
                    canSendAllianceRequest
                      ? actionButton({
                          onClick: (e: MouseEvent) =>
                            this.handleAllianceClick(e, my, other),
                          icon: "alliance",
                          title: translateText("player_panel.send_alliance"),
                          label: translateText("player_panel.send_alliance"),
                          type: "indigo",
                        })
                      : ""
                  }
                </div>
              `
        }
        ${
          other === my
            ? html`<div class="grid auto-cols-fr grid-flow-col gap-1">
                ${actionButton({
                  onClick: (e: MouseEvent) => this.onStopTradingEnemiesClick(e),
                  icon: !this.actions?.canEmbargoAll ? "hourglass" : "embargo",
                  title: !this.actions?.canEmbargoAll
                    ? translateText("player_panel.cooldown", {
                        action: translateText(
                          "player_panel.stop_trade_enemies",
                        ),
                      })
                    : translateText("player_panel.stop_trade_enemies"),
                  label: translateText("player_panel.stop_trade_enemies"),
                  type: "yellow",
                  disabled: !this.actions?.canEmbargoAll,
                })}
                ${actionButton({
                  onClick: (e: MouseEvent) =>
                    this.onStartTradingEnemiesClick(e),
                  icon: !this.actions?.canEmbargoAll ? "hourglass" : "trade",
                  title: !this.actions?.canEmbargoAll
                    ? translateText("player_panel.cooldown", {
                        action: translateText(
                          "player_panel.start_trade_enemies",
                        ),
                      })
                    : translateText("player_panel.start_trade_enemies"),
                  label: translateText("player_panel.start_trade_enemies"),
                  type: "green",
                  disabled: !this.actions?.canEmbargoAll,
                })}
              </div>`
            : ""
        }
        ${this.renderModeration(my, other, this.isStaff)}
      </div>
    `;
  }

  render() {
    if (!this.isVisible) return html``;

    const my = this.g.myPlayer();
    const isSpectator = this.g.isSpectator();
    if (!my && !isSpectator) return html``;
    if (!this.tile) return html``;

    const owner = this.g.owner(this.tile);
    if (!owner || !owner.isPlayer()) {
      this.hide();
      console.warn("Tile is not owned by a player");
      return html``;
    }
    const other = owner as PlayerView;
    // Spectators (replay viewers, dead, or pre-spawn) have no live player; use other as a read-only stand-in
    const viewer = my ?? other;
    const myGoldNum = viewer.gold();
    const myTroopsNum = Number(viewer.troops());

    return html`
      <div
        class="fixed inset-0 z-10001 flex items-center justify-center overflow-auto
               bg-black/15 backdrop-brightness-110 pointer-events-auto"
        @contextmenu=${(e: MouseEvent) => e.preventDefault()}
        @wheel=${(e: MouseEvent) => e.stopPropagation()}
        @click=${() => this.hide()}
      >
        <div
          role="dialog"
          aria-label=${other.displayName()}
          class=${`hud-modal relative w-[min(344px,calc(100vw/var(--hud-zoom,1)-24px))] text-white motion-reduce:animate-none ${
            // The rise stays in the list beside the glow: were it swapped
            // for it, the panel would rise again when the traitor mark ends.
            other.isTraitor()
              ? "animate-[var(--animate-hud-rise),var(--animate-traitor-glow)] outline-2 outline-red-500/40"
              : "animate-hud-rise"
          }`}
          @click=${(e: MouseEvent) => e.stopPropagation()}
        >
          <div
            class="overflow-auto [-webkit-overflow-scrolling:touch] resize-y max-h-[calc(100dvh/var(--hud-zoom,1)-120px-env(safe-area-inset-bottom))] rounded-[inherit]"
          >
            <div class="flex flex-col gap-2 p-3 text-sm">
              <!-- Identity (flag, name, type, traitor, relation) -->
              <div class="mb-1">${this.renderIdentityRow(other, viewer)}</div>

              <!-- Cosmetics the player has equipped (and Get the look) -->
              ${this.renderCosmeticsRow(other)}
              ${
                this.sendTarget && !isSpectator
                  ? html`
                      <send-resource-modal
                        .open=${this.sendMode !== "none"}
                        .mode=${this.sendMode}
                        .total=${
                          this.sendMode === "troops" ? myTroopsNum : myGoldNum
                        }
                        .uiState=${this.uiState}
                        .myPlayer=${viewer}
                        .target=${this.sendTarget}
                        .gameView=${this.g}
                        .eventBus=${this.eventBus}
                        .format=${
                          this.sendMode === "troops"
                            ? renderTroops
                            : renderNumber
                        }
                        @confirm=${this.confirmSend}
                        @close=${this.closeSend}
                      ></send-resource-modal>
                    `
                  : ""
              }
              ${
                this.moderationTarget
                  ? html`
                      <player-moderation-modal
                        .open=${true}
                        .myPlayer=${my}
                        .target=${this.moderationTarget}
                        .eventBus=${this.eventBus}
                        .isStaff=${this.isStaff}
                        .alreadyKicked=${this.kickedPlayerIDs.has(
                          String(this.moderationTarget.id()),
                        )}
                        @close=${this.closeModeration}
                        @kicked=${this.handleModerationKicked}
                      ></player-moderation-modal>
                    `
                  : ""
              }
              ${
                this.reportTarget
                  ? html`
                      <player-report-modal
                        .open=${true}
                        .target=${this.reportTarget}
                        .eventBus=${this.eventBus}
                        @close=${this.closeReport}
                      ></player-report-modal>
                    `
                  : ""
              }

              <ui-divider color="bg-white/10"></ui-divider>

              <!-- Resources -->
              ${this.renderResources(other)}

              <!-- Rocket direction toggle -->
              ${
                other === viewer && !isSpectator
                  ? this.renderRocketDirectionToggle()
                  : ""
              }

              <ui-divider color="bg-white/10"></ui-divider>

              <!-- Stats: betrayals / trading -->
              ${this.renderStats(other, viewer)}

              <ui-divider color="bg-white/10"></ui-divider>

              <!-- Alliances list -->
              ${this.renderAlliances(other)}

              <!-- Alliance time remaining -->
              ${this.renderAllianceExpiry()}
              ${
                !isSpectator
                  ? html`
                      <ui-divider color="bg-white/10"></ui-divider>
                      <!-- Actions -->
                      ${this.renderActions(viewer, other)}
                    `
                  : // Dead (or not yet spawned) players still get to report
                    // and, as host or staff, moderate; staff also while only
                    // watching.
                    this.renderModeration(my, other, this.isStaff)
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }
}
