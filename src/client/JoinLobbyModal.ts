import {
  CustomGameMap,
  GameMode,
  GameType,
  maps,
} from "@openfront/engine-api/game/GameTypes";
import {
  ClientID,
  GAME_ID_REGEX,
  GameConfig,
} from "@openfront/engine-api/Schemas";
import {
  canKickRole,
  type UserMeResponse,
  type XpBooster,
} from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import { EventBus } from "@openfront/shared/EventBus";
import { boostWouldMoveLobby } from "@openfront/shared/LobbyBoost";
import {
  ClientInfo,
  GameInfo,
  GameRecordSchema,
  LobbyInfoEvent,
  PublicGameInfo,
  PublicGames,
  ScheduledPublicGameType,
  ScheduledPublicGameTypeSchema,
} from "@openfront/shared/WireSchemas";
import { html, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { ClientEnv } from "src/client/ClientEnv";
import {
  calculateServerTimeOffset,
  getGameModeLabel,
  getMapName,
  getSecondsUntilServerTimestamp,
  getServerNow,
  renderDuration,
  showToast,
  translateText,
} from "../client/Utils";
import { boostLobby, getApiBase, getUserMe } from "./Api";
import { userAuth } from "./Auth";
import { BaseModal } from "./components/BaseModal";
import { GameStartAlertController } from "./components/GameStartAlertController";
import { hasMapDetails, renderMapDetails } from "./components/map/MapDetails";
import "./scenario/MakeYourOwnCta";
import "./components/ConfirmDialog";
import "./components/InsufficientCurrencyDialog";
import "./components/JingleJamTracker";
import "./components/PlutoniumIcon";
import { inviteFriendsButton } from "./components/ui/InviteFriendsButton";
import "./components/FeedbackPollSpot";
import { DEFAULT_TITLE_CLASS, modalHeader } from "./components/ui/ModalHeader";
import { fetchCosmetics, InsufficientCurrency } from "./Cosmetics";
import {
  EXPERIMENTS_CHANGED,
  recordExposure,
  uiAssignment,
} from "./Experiments";
import { gamePortal } from "./GamePortal";
import { showInGameConfirm } from "./InGameModal";
import { all, on, whileConnected } from "./Lifecycle";
import { SendSpectateEvent } from "./LobbyEvents";
import { PublicLobbySocket } from "./LobbySocket";
import { JoinLobbyEvent } from "./Main";
import { openReplayViewer } from "./replay/ReplayEntry";
import {
  followClientID,
  followParam,
  followingUrl,
} from "./replay/ReplayFollow";
import { momentParam } from "./replay/ReplayMoment";
import { loadLobbyMap, type LobbyScenarioRef } from "./scenario/LobbyScenario";
import { currentCtaVariant } from "./scenario/MakeYourOwnEnv";
import {
  publishedScenarioAuthor,
  publishedScenarioName,
  scenarioThumbnailUrl,
} from "./scenario/ScenarioName";
import { ensureServerList, redirectToGameVersion } from "./ServerList";
import "./scenario/LobbyScenarioCard";
import { terrainMapFileLoader } from "./TerrainMapFileLoader";
import "./components/CopyButton";
import { lastUserMeResponse } from "./UserMeBroadcast";
import { UserSettings } from "./UserSettings";
import "./components/LobbyPlayerView";
import "./components/LobbyStoreRow";
import { nationsConfigToSlider } from "./utilities/GameConfigHelpers";
import {
  disabledUnitsBox,
  hostCheatsBox,
  LOBBY_SETTING_TAG,
  lobbySettingTagText,
  notableLobbySettings,
} from "./utilities/LobbySettingsSummary";
import { normaliseMapKey } from "./Utils";
import { findVersionedShell } from "./VersionedReplay";
import {
  activeBooster,
  BOOSTER_KINDS,
  boosterMultiplierText,
} from "./XpBoostersApi";

/** The ui test that puts store items in the join lobby modal. */
const LOBBY_STORE_TEST = "lobby_store";

@customElement("join-lobby-modal")
export class JoinLobbyModal extends BaseModal {
  @query("#lobbyIdInput") private lobbyIdInput!: HTMLInputElement;

  @property({ attribute: false }) eventBus: EventBus | null = null;

  @state() private players: ClientInfo[] = [];
  @state() private playerCount: number = 0;
  // Player count carried over from the lobby card the player clicked, shown
  // until the server's roster arrives. Null when opened without a card (URL
  // join, private lobby), where the count comes from the roster alone.
  @state() private previewPlayerCount: number | null = null;
  @state() private gameConfig: GameConfig | null = null;
  @state() private currentLobbyId: string = "";
  @state() private currentClientID: string = "";
  // The map's nation count. Null until the map manifest loads: the config panel
  // now renders while still connecting, and a numeric 0 would make any numeric
  // `nations` setting look non-default and show a false "Nations" tag.
  @state() private nationCount: number | null = null;
  @state() private myFriends: ClientID[] = [];
  @state() private clanOverflowBlocked: boolean = false;
  // The scenario the lobby starts from, if the host picked one.
  @state() private scenario: LobbyScenarioRef | null = null;
  @state() private lobbyStartAt: number | null = null;
  @state() private serverTimeOffset: number = 0;
  @state() private isConnecting: boolean = true;
  @state() private lobbyCreatorClientID: string | null = null;
  // Staff get the lobby's kick buttons without being its host.
  @state() private isStaff = false;
  // Subscriber-hosted private lobbies listed in the public browser, shown on
  // the pre-join form.
  @state() private hostedLobbies: PublicGameInfo[] = [];
  @state() private hostedLobbiesLoaded = false;
  // Boosting: a player pays plutonium to move the scheduled public lobby
  // they joined to the front of its queue. `scheduledQueue` is that queue
  // (null for any other kind of lobby), and `boosted` is null until the
  // lobby has said either way.
  @state() private scheduledQueue: ScheduledPublicGameType | null = null;
  @state() private boosted: boolean | null = null;
  // The player's boosters in force, from /users/@me, XP first (empty with
  // none, or while boosters are off): a pill each, "2x XP · 2 matches left"
  // and "2x Caps · 3 wins left".
  @state() private activeBoosters: XpBooster[] = [];
  @state() private userMe: UserMeResponse | false = false;
  private ctaSettings = new UserSettings();
  // Every public queue, to tell whether a boost would move this lobby up.
  @state() private publicQueues: PublicGames["games"] = {};
  // Boost price from cosmetics.json; the Boost button hides without it.
  @state() private boostPriceHard: number | null = null;
  @state() private boostRequestInFlight = false;
  // This player's boost charge failed without a clear answer. The server
  // holds the lobby for their retry, so the button stays wherever the lobby
  // now is in its queue.
  @state() private boostRetryHeld = false;
  @state() private showBoostConfirm = false;
  @state() private insufficientInfo: InsufficientCurrency | null = null;
  /** The lobby_store ui test's treatment: the store row under the roster. */
  @state() private showStoreRow = false;
  // The lobby the store row's arm was decided for, once per lobby shown.
  private storeArmDecidedFor = "";
  // A portal sign-in is replacing the account: its arm is unknown until its
  // groups publish, so the store row's arm waits for them.
  private storeArmAwaitsAccount = false;
  private hardBalance = 0;
  // Clock offset for the hosted list's countdowns, kept apart from
  // serverTimeOffset (the joined lobby's).
  private hostedServerTimeOffset = 0;
  private readonly gameStartAlert = new GameStartAlertController(
    this,
    () => this.currentLobbyId !== "",
  );

  private leaveLobbyOnClose = true;
  private countdownTimerId: number | null = null;
  private handledJoinTimeout = false;
  private pendingPlayAttempt: boolean = false;

  private readonly hostedLobbySocket = new PublicLobbySocket((lobbies) => {
    this.hostedServerTimeOffset = calculateServerTimeOffset(lobbies.serverTime);
    // Re-assigned on every broadcast (~2/s), which also keeps the row
    // countdowns ticking.
    this.hostedLobbies = lobbies.games?.hosted ?? [];
    this.publicQueues = lobbies.games ?? {};
    this.hostedLobbiesLoaded = true;
  });

  private isPrivateLobby(): boolean {
    return this.gameConfig?.gameType === GameType.Private;
  }

  // Read off the server's own view of us, so a switch it refused (lobby full,
  // game already started) shows the real state instead of what was asked for.
  private get isSpectating(): boolean {
    return (
      this.players.find((p) => p.clientID === this.currentClientID)
        ?.spectator === true
    );
  }

  private readonly kickPlayer = async (
    clientID: string,
    displayName?: string,
  ) => {
    const client = this.players.find((p) => p.clientID === clientID);
    if (client === undefined) return;
    const confirmed = await showInGameConfirm(
      translateText("player_panel.kick_confirm", {
        name: displayName ?? client.username,
      }),
    );
    if (!confirmed) return;
    this.dispatchEvent(
      new CustomEvent("kick-player", {
        detail: { target: clientID },
        bubbles: true,
        composed: true,
      }),
    );
  };

  private setSpectating(spectator: boolean) {
    this.pendingPlayAttempt = !spectator;
    this.eventBus?.emit(new SendSpectateEvent(spectator));
  }

  private readonly handleLobbyInfo = (event: LobbyInfoEvent) => {
    const lobby = event.lobby;
    const wasOverflowBlocked = this.clanOverflowBlocked;
    this.currentClientID = event.myClientID;
    this.myFriends = event.myFriends ?? [];
    this.clanOverflowBlocked = event.clanOverflowBlocked;
    // Only stop showing spinner when we have player info
    if (this.isConnecting && lobby.clients) {
      this.isConnecting = false;
    }
    this.updateFromLobby({
      ...lobby,
      startsAt: lobby.startsAt ?? undefined,
    });
    if (this.isSpectating && this.clanOverflowBlocked) {
      if (!wasOverflowBlocked || this.pendingPlayAttempt) {
        this.showMessage(translateText("private_lobby.clan_team_full"), "red");
      }
    } else if (
      wasOverflowBlocked &&
      !this.clanOverflowBlocked &&
      !this.isSpectating
    ) {
      this.showMessage(
        translateText("private_lobby.clan_team_promoted"),
        "green",
      );
    }
    this.pendingPlayAttempt = false;
  };

  protected renderHeaderSlot() {
    if (!this.currentLobbyId) {
      return modalHeader({
        title: translateText("private_lobby.title"),
        onBack: () => this.closeAndLeave(),
        ariaLabel: translateText("common.close"),
      });
    }
    // Both affordances answer "get my friends into this lobby", so they sit
    // together. The Steam invite works for public and private lobbies alike,
    // because the shell keeps a shadow lobby for any joined game.
    // Except public FFA: bringing friends into an every-man-for-himself
    // public match encourages teaming, so both stay off there. Public team
    // lobbies and private lobbies keep them. A config that has not arrived
    // yet counts as "off" too — the URL-join and accepted-invite paths render
    // this header before the first lobby_info, and that window must not show
    // a button the config may be about to forbid.
    const isPublicFfa =
      this.gameConfig?.gameType === GameType.Public &&
      this.gameConfig.gameMode !== GameMode.Team;
    const canShare = this.gameConfig !== null && !isPublicFfa;
    const copy = canShare
      ? html`<copy-button .lobbyId=${this.currentLobbyId}></copy-button>`
      : undefined;
    const invite = canShare ? inviteFriendsButton() : undefined;
    return modalHeader({
      // titleContent (not title) so boost and the bell can sit at the right edge of the
      // title row via ml-auto, next to the copy/invite cluster. On a phone the
      // title and that cluster don't fit side by side, so the cluster wraps
      // under the title rather than pushing the bell off the screen, and
      // wraps within itself when it's wider than the row.
      titleContent: html`<div
        class="flex flex-1 min-w-0 flex-wrap items-center gap-x-4 gap-y-2"
      >
        <span class="${DEFAULT_TITLE_CLASS}"
          >${translateText("public_lobby.title")}</span
        >
        <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
          ${this.renderQueuePosition()}${this.renderBoost()}${this.renderXpBooster()}${this.gameStartAlert.renderBell()}
        </div>
      </div>`,
      onBack: () => this.closeAndLeave(),
      ariaLabel: translateText("common.close"),
      rightContent: invite
        ? html`<div class="flex items-center gap-2">${copy}${invite}</div>`
        : copy,
    });
  }

  // Play/Spectate switch. Hidden once the game is running: the player list is
  // frozen at start, so the server would refuse to seat anyone new and the
  // control would do nothing.
  private renderSpectateToggle() {
    // Any joined lobby can be spectated — a host-started private lobby has no
    // scheduled start (lobbyStartAt null), and gating on it hid the toggle in
    // exactly the lobbies it exists for. The server still refuses seating after
    // start, so no client-side start check is needed here.
    if (this.isConnecting) return html``;
    const spectating = this.isSpectating;
    const playBlocked = this.clanOverflowBlocked;
    const cls = (on: boolean) =>
      `px-3 py-1 rounded-lg text-xs font-bold uppercase tracking-widest transition ${
        on
          ? "bg-white text-black"
          : "text-white/60 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-white/60"
      }`;
    return html`
      <div class="flex items-center gap-1 rounded-xl bg-white/5 p-1">
        <button
          class=${cls(!spectating)}
          ?disabled=${!spectating || playBlocked}
          title=${
            playBlocked
              ? translateText("private_lobby.clan_team_full")
              : nothing
          }
          @click=${() => this.setSpectating(false)}
        >
          ${translateText("private_lobby.play")}
        </button>
        <button
          class=${cls(spectating && !playBlocked)}
          ?disabled=${spectating && !playBlocked}
          @click=${() => this.setSpectating(true)}
        >
          ${translateText("private_lobby.spectate")}
        </button>
      </div>
    `;
  }

  // Where a scheduled public lobby stands in its queue, 1 being the one that
  // starts next. Null when it isn't in a queue (or isn't listed yet).
  private queuePosition(): number | null {
    if (this.scheduledQueue === null || this.isConnecting) return null;
    const index = (this.publicQueues[this.scheduledQueue] ?? []).findIndex(
      (l) => l.gameID === this.currentLobbyId,
    );
    return index < 0 ? null : index + 1;
  }

  private renderQueuePosition() {
    const position = this.queuePosition();
    if (position === null) return nothing;
    return html`<span
      class="text-[10px] font-bold uppercase tracking-widest text-white/60 shrink-0 tabular-nums"
      >${translateText("public_lobby.queue_position", { position })}</span
    >`;
  }

  // Scheduled public lobbies still waiting in the queue: pay plutonium to
  // move the lobby right behind the one that's counting down. One boost per
  // lobby; the server refuses the rest (and re-checks all of this).
  // Public lobbies only: a booster's charge is used only by public games.
  private renderXpBooster() {
    if (this.activeBoosters.length === 0 || this.scheduledQueue === null) {
      return nothing;
    }
    if (this.isConnecting) return nothing;
    return this.activeBoosters.map((b) => {
      const caps = b.kind === "caps";
      return html`<span
        data-lobby-xp-booster=${b.kind}
        class="px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full shrink-0 border ${
          caps
            ? "bg-amber-400/15 text-amber-300 border-amber-400/40"
            : "bg-malibu-blue/15 text-aquarius border-malibu-blue/40"
        }"
        title=${translateText(
          caps ? "xp_booster.lobby_tooltip_caps" : "xp_booster.lobby_tooltip",
        )}
        >${translateText(
          caps ? "xp_booster.lobby_badge_caps" : "xp_booster.lobby_badge",
          {
            multiplier: boosterMultiplierText(b.multiplierPermille),
            left: b.chargesLeft,
          },
        )}</span
      >`;
    });
  }

  // One callback for every scenario name asked for: a render while one is
  // fetched adds no second copy to its waiting list.
  private onScenarioLoaded = () => this.requestUpdate();

  private onUserMe = (event: Event) => {
    this.applyUserMe((event as CustomEvent<UserMeResponse | false>).detail);
  };

  private applyUserMe(me: UserMeResponse | false) {
    this.userMe = me;
    const boosters = me === false ? undefined : me.player.xpBoosters;
    this.activeBoosters = BOOSTER_KINDS.flatMap(
      (kind) => activeBooster(boosters, kind) ?? [],
    );
  }

  private renderBoost() {
    if (this.scheduledQueue === null || this.isConnecting) return nothing;
    if (this.boosted) {
      return html`<span
        class="px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full bg-green-500/15 text-green-400 border border-green-500/30 shrink-0"
        title=${translateText("public_lobby.boosted_tooltip")}
        >${translateText("public_lobby.boosted")}</span
      >`;
    }
    if (
      this.boosted === null ||
      this.boostPriceHard === null ||
      (!this.boostRetryHeld &&
        (this.lobbyStartAt !== null ||
          !boostWouldMoveLobby(
            this.publicQueues[this.scheduledQueue] ?? [],
            this.currentLobbyId,
            // A custom lobby in a scheduled queue is one its host paid to queue.
            (l) => l.boosted === true || l.custom === true,
          )))
    ) {
      return nothing;
    }
    return html`<button
      class="flex items-center gap-1.5 px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full bg-green-500/15 text-green-400 border border-green-500/30 hover:bg-green-500/25 transition-all shrink-0 disabled:opacity-50"
      title=${translateText("public_lobby.boost_tooltip")}
      ?disabled=${this.boostRequestInFlight}
      @click=${() => (this.showBoostConfirm = true)}
    >
      ${translateText("public_lobby.boost")}
      <plutonium-icon .size=${12}></plutonium-icon>
      <span class="tabular-nums">${this.boostPriceHard}</span>
    </button>`;
  }

  private async handleBoost() {
    const price = this.boostPriceHard;
    const lobbyId = this.currentLobbyId;
    if (this.boostRequestInFlight || price === null || !lobbyId) return;
    this.boostRequestInFlight = true;
    const result = await boostLobby(lobbyId);
    // On success the button stays disabled until the lobby's next update
    // reports the boost and replaces it.
    if (result.ok || this.currentLobbyId !== lobbyId) return;
    this.boostRequestInFlight = false;
    if (result.status === 402) {
      this.insufficientInfo = {
        currency: translateText("cosmetics.hard"),
        shortfall: Math.max(1, price - this.hardBalance),
        item: translateText("public_lobby.boost_item"),
        canTopUp: true,
      };
      return;
    }
    this.boostRetryHeld = result.status !== 409 && result.status !== 403;
    showToast(
      translateText(
        result.status === 409
          ? "public_lobby.boost_unavailable"
          : "public_lobby.boost_failed",
      ),
      "red",
      3000,
    );
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this.decideStoreArm();
  }

  /**
   * The lobby_store ui test (infra docs/ui-experiments.md), decided once the
   * lobby is on screen: the treatment shows the store row, control doesn't,
   * and every arm posts its exposure. No arm (signed out, Steam, a game
   * portal, not in the test, groups not loaded yet) is control with no
   * exposure.
   */
  private decideStoreArm(): void {
    if (!this.isModalOpen || !this.currentLobbyId || this.isConnecting) return;
    if (this.storeArmAwaitsAccount) return;
    if (this.storeArmDecidedFor === this.currentLobbyId) return;
    this.storeArmDecidedFor = this.currentLobbyId;
    // Never on a game portal (CrazyGames, Poki, Viverse): no row and no
    // exposure, so portal players stay out of the test whatever its audience.
    const arm = gamePortal.isOnGamePortal()
      ? null
      : uiAssignment(LOBBY_STORE_TEST);
    this.showStoreRow = arm !== null && arm.variant !== "control";
    if (arm !== null) void recordExposure(LOBBY_STORE_TEST, "ui");
  }

  protected renderBody() {
    // Pre-join state: show lobby ID input form
    if (!this.currentLobbyId) {
      return this.renderJoinForm();
    }

    // Post-join state: show lobby info (identical for public & private)
    const secondsRemaining =
      this.lobbyStartAt !== null
        ? getSecondsUntilServerTimestamp(
            this.lobbyStartAt,
            this.serverTimeOffset,
          )
        : null;
    const statusLabel =
      secondsRemaining === null
        ? this.isPrivateLobby()
          ? translateText("private_lobby.joined_waiting")
          : translateText("public_lobby.waiting_for_players")
        : secondsRemaining > 0
          ? translateText("public_lobby.starting_in", {
              time: renderDuration(secondsRemaining),
            })
          : translateText("public_lobby.started");
    const maxPlayers = this.gameConfig?.maxPlayers ?? 0;
    // Seats, not connections: spectators are in the roster but hold none.
    // Until the roster arrives, show the count from the lobby card instead of 0.
    const playerCount =
      this.isConnecting && this.previewPlayerCount !== null
        ? this.previewPlayerCount
        : (this.players?.filter((p) => !p.spectator).length ?? 0);
    const hostClientID = this.isPrivateLobby()
      ? (this.lobbyCreatorClientID ?? "")
      : "";
    return html`
      <div class="flex flex-col h-full">
        <div class="flex-1 custom-scrollbar p-6 space-y-4 mr-1">
          <jj-tracker></jj-tracker>
          ${
            // The config (map, modifiers) is known from the lobby card, so it
            // shows right away. Only the player list waits on the server.
            this.gameConfig ? this.renderGameConfig() : html``
          }
          ${
            this.isConnecting
              ? html`
                  <div
                    class="${
                      this.gameConfig ? "min-h-[96px]" : "min-h-[240px]"
                    } flex flex-col items-center justify-center gap-4"
                  >
                    <div
                      class="w-12 h-12 border-4 border-white/20 border-t-white rounded-full animate-spin"
                    ></div>
                    <p class="text-center text-white/80 text-sm">
                      ${translateText("public_lobby.connecting")}
                    </p>
                  </div>
                `
              : html`
                  <feedback-poll-spot
                    place="lobby"
                    class="block empty:hidden"
                  ></feedback-poll-spot>
                  ${this.showStoreRow ? html`<lobby-store-row></lobby-store-row>` : nothing}
                  ${
                    this.players.length > 0
                      ? html`
                          <lobby-player-view
                            class="mt-6"
                            .gameMode=${this.gameConfig?.gameMode ?? GameMode.FFA}
                            .clients=${this.players}
                            .lobbyCreatorClientID=${hostClientID}
                            .currentClientID=${this.currentClientID}
                            .onKickPlayer=${
                              this.isStaff ? this.kickPlayer : undefined
                            }
                            .myFriends=${this.myFriends}
                            .anonymizeNames=${
                              this.gameConfig?.anonymizeNames ?? false
                            }
                            .teamCount=${this.gameConfig?.playerTeams ?? 2}
                            .isPublicGame=${
                              this.gameConfig?.gameType === GameType.Public
                            }
                            .nationCount=${
                              this.scenario === null
                                ? nationsConfigToSlider(
                                    this.gameConfig?.nations ?? "default",
                                    this.nationCount ?? 0,
                                  )
                                : 0
                            }
                          ></lobby-player-view>
                        `
                      : ""
                  }
                `
          }
        </div>

        ${html`
          <div
            class="p-6 lg:p-6 border-t border-white/10 bg-black/60 backdrop-blur-md shrink-0 sticky bottom-0 z-10"
          >
            <div
              class="w-full px-4 py-3 rounded-xl border border-white/10 bg-white/5 flex items-center justify-between gap-3"
            >
              <div class="flex flex-col">
                <span
                  class="text-[10px] font-bold uppercase tracking-widest text-white/40"
                  >${translateText("public_lobby.status")}</span
                >
                <span class="text-sm font-bold text-white">${statusLabel}</span>
              </div>
              ${this.renderSpectateToggle()}
              ${
                maxPlayers > 0
                  ? html`
                      <div
                        class="flex items-center gap-2 text-white/80 text-xs font-bold uppercase tracking-widest"
                      >
                        <span>${playerCount}/${maxPlayers}</span>
                        <svg
                          class="w-4 h-4 text-white"
                          fill="currentColor"
                          viewBox="0 0 20 20"
                        >
                          <path
                            d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.972 0 004 15v3H1v-3a3 3 0 013.75-2.906z"
                          ></path>
                        </svg>
                      </div>
                    `
                  : html``
              }
            </div>
          </div>
        `}
        ${
          this.showBoostConfirm && this.boostPriceHard !== null
            ? html`<confirm-dialog
                .heading=${translateText("public_lobby.boost_confirm_title")}
                .message=${translateText("public_lobby.boost_confirm_body", {
                  price: this.boostPriceHard,
                })}
                variant="warning"
                .confirmText=${translateText("public_lobby.boost_confirm")}
                @cancel=${() => (this.showBoostConfirm = false)}
                @confirm=${() => {
                  this.showBoostConfirm = false;
                  void this.handleBoost();
                }}
              ></confirm-dialog>`
            : ""
        }
        <insufficient-currency-dialog
          .info=${this.insufficientInfo}
          @close=${() => (this.insufficientInfo = null)}
        ></insufficient-currency-dialog>
      </div>
    `;
  }

  private renderJoinForm() {
    return html`
      <div class="custom-scrollbar p-6 space-y-4 mr-1">
        <form @submit=${this.joinLobbyFromInput}>
          <div class="flex flex-col gap-3">
            <div class="flex gap-2">
              <input
                type="text"
                id="lobbyIdInput"
                placeholder=${translateText("private_lobby.enter_id")}
                @keyup=${this.handleChange}
                class="flex-1 px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all font-mono text-sm tracking-wider"
              />
              <o-button
                variant="ghost"
                size="md"
                iconPosition="only"
                .title=${translateText("common.paste")}
                .icon=${html`<svg
                  stroke="currentColor"
                  fill="currentColor"
                  stroke-width="0"
                  viewBox="0 0 32 32"
                  height="18px"
                  width="18px"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M 15 3 C 13.742188 3 12.847656 3.890625 12.40625 5 L 5 5 L 5 28 L 13 28 L 13 30 L 27 30 L 27 14 L 25 14 L 25 5 L 17.59375 5 C 17.152344 3.890625 16.257813 3 15 3 Z M 15 5 C 15.554688 5 16 5.445313 16 6 L 16 7 L 19 7 L 19 9 L 11 9 L 11 7 L 14 7 L 14 6 C 14 5.445313 14.445313 5 15 5 Z M 7 7 L 9 7 L 9 11 L 21 11 L 21 7 L 23 7 L 23 14 L 13 14 L 13 26 L 7 26 Z M 15 16 L 25 16 L 25 28 L 15 28 Z"
                  ></path>
                </svg>`}
                @click=${this.pasteFromClipboard}
              ></o-button>
            </div>
            <div class="flex gap-2">
              <div class="flex-[2]">
                <o-button
                  title=${translateText("private_lobby.join_lobby")}
                  width="block"
                  submit
                ></o-button>
              </div>
              <div class="flex-1">
                <o-button
                  variant="ghost"
                  title=${translateText("private_lobby.spectate")}
                  width="block"
                  @click=${this.spectateLobbyFromInput}
                ></o-button>
              </div>
            </div>
          </div>
        </form>
        ${this.renderHostedLobbies()}
      </div>
    `;
  }

  private renderHostedLobbies() {
    let content: TemplateResult;
    if (!this.hostedLobbiesLoaded) {
      content = html`<div class="flex justify-center py-3">
        <div
          class="w-6 h-6 border-2 border-white/20 border-t-white rounded-full animate-spin"
        ></div>
      </div>`;
    } else if (this.hostedLobbies.length === 0) {
      content = html`<p class="text-sm text-white/50">
        ${translateText("private_lobby.no_open_lobbies")}
      </p>`;
    } else {
      content = html`<div class="flex flex-col gap-2">
        ${this.hostedLobbies.map((lobby) => this.renderHostedLobbyRow(lobby))}
      </div>`;
    }
    return html`
      <div class="pt-2">
        <div
          class="text-[10px] font-bold uppercase tracking-widest text-white/40 mb-2"
        >
          ${translateText("private_lobby.open_lobbies")}
        </div>
        ${content}
      </div>
    `;
  }

  private renderHostedLobbyRow(lobby: PublicGameInfo) {
    const c = lobby.gameConfig;
    // A scenario lobby plays on the scenario's map, so it shows the scenario
    // rather than the Custom map. Its snapshot has its own settings, so the
    // lobby's don't apply and get no chips. A custom-map lobby shows its map.
    const scenario = lobby.scenario;
    const customMap = c?.customMap;
    const mapName = scenario
      ? (publishedScenarioName(scenario.id, this.onScenarioLoaded) ??
        translateText("scenario_picker.lobby_label"))
      : customMap
        ? (publishedScenarioName(customMap.id, this.onScenarioLoaded) ??
          translateText("custom_maps.lobby_label"))
        : c
          ? (getMapName(c.gameMap) ?? c.gameMap)
          : "";
    const thumbnailUrl = scenario
      ? scenarioThumbnailUrl(scenario.id, scenario.version)
      : customMap
        ? scenarioThumbnailUrl(customMap.id, customMap.version)
        : c
          ? assetUrl(
              `maps/${encodeURIComponent(normaliseMapKey(c.gameMap))}/thumbnail.webp`,
            )
          : "";
    // Nation count for this map isn't loaded pre-join, so the numeric-nations
    // default comparison is skipped in the row chips.
    const settings = c && !scenario ? notableLobbySettings(c, null) : [];
    const disabledUnitCount = scenario ? 0 : (c?.disabledUnits?.length ?? 0);
    // A featured lobby names itself; the map drops to the subtitle so nothing
    // is lost. Interpolated by lit as TEXT, never markup — emoji render because
    // they are ordinary codepoints, and the accent comes from a closed set so a
    // label can never restyle the rest of the list.
    const featuredLabel = lobby.featured ? lobby.label : undefined;
    const accentClass =
      featuredLabel === undefined
        ? "text-white"
        : {
            gold: "text-amber-300",
            blue: "text-sky-300",
            green: "text-emerald-300",
            red: "text-rose-300",
          }[lobby.accent ?? "gold"];
    const subtitle = c ? getGameModeLabel(c) : "";
    // The map name only moves down here when a label has taken the title line.
    const subtitleLine = featuredLabel
      ? [mapName, subtitle].filter(Boolean).join(" · ")
      : subtitle;
    // The host's Start countdown once armed, otherwise the listing deadline.
    const startAt = lobby.startsAt ?? lobby.autoStartAt;
    const secondsToStart =
      startAt === undefined
        ? undefined
        : getSecondsUntilServerTimestamp(startAt, this.hostedServerTimeOffset);
    return html`
      <button
        type="button"
        @click=${() => this.joinHostedLobby(lobby)}
        class="w-full px-3 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 active:bg-white/15 transition-all flex items-center gap-3 text-left"
      >
        <img
          src=${thumbnailUrl}
          alt=${mapName}
          class="w-12 h-12 rounded-lg object-cover border border-white/10 shrink-0"
          @error=${(e: Event) => {
            (e.target as HTMLImageElement).style.display = "none";
          }}
        />
        <div class="flex flex-col flex-1 min-w-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-sm font-bold truncate ${accentClass}"
              >${featuredLabel ?? mapName}</span
            >
            ${
              lobby.custom
                ? html`<span
                    class="px-1.5 py-0.5 bg-orange-500 text-white text-[10px] rounded font-bold uppercase tracking-wider shrink-0"
                    >${translateText("public_lobby.custom")}</span
                  >`
                : ""
            }
          </div>
          <span class="text-xs text-white/60">${subtitleLine}</span>
          ${
            settings.length > 0 || disabledUnitCount > 0
              ? html`<div class="flex flex-wrap gap-1 mt-1">
                  ${settings.map((s) => {
                    return html`<span
                      class="px-1.5 py-0.5 bg-white/10 text-white/70 text-[10px] rounded font-bold"
                      >${lobbySettingTagText(s)}</span
                    >`;
                  })}
                  ${
                    disabledUnitCount > 0
                      ? html`<span
                          class="px-1.5 py-0.5 bg-red-500/20 text-red-200 text-[10px] rounded font-bold border border-red-500/30"
                          >${translateText("private_lobby.disabled_units")}:
                          ${disabledUnitCount}</span
                        >`
                      : ""
                  }
                </div>`
              : ""
          }
        </div>
        <div class="flex flex-col items-end gap-1 shrink-0">
          <div class="flex items-center gap-1 text-white/80 text-xs font-bold">
            ${lobby.numClients}${c?.maxPlayers ? `/${c.maxPlayers}` : ""}
            <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
              <path
                d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.972 0 004 15v3H1v-3a3 3 0 013.75-2.906z"
              ></path>
            </svg>
          </div>
          ${
            secondsToStart === undefined
              ? ""
              : html`<span
                  class="text-amber-300 text-xs font-bold tabular-nums"
                  title=${translateText("host_modal.auto_start_timer")}
                  >${
                    secondsToStart > 0
                      ? renderDuration(secondsToStart)
                      : translateText("public_lobby.starting_game")
                  }</span
                >`
          }
        </div>
      </button>
    `;
  }

  private async joinHostedLobby(lobby: PublicGameInfo) {
    const lobbyId = lobby.gameID;
    this.startTrackingLobby(lobbyId, lobby);
    try {
      const gameExists = await this.checkActiveLobby(lobbyId);
      if (!gameExists) {
        // The lobby vanished between the broadcast and the click.
        this.resetTrackingState();
        this.showMessage(translateText("private_lobby.not_found"), "red");
      }
    } catch (error) {
      console.error("Error joining hosted lobby:", error);
      this.resetTrackingState();
      this.showMessage(translateText("private_lobby.error"), "red");
    }
  }

  protected onOpen(args?: Record<string, unknown>): void {
    // Re-armed here (not in onClose's reset) so that once
    // disarmLeaveOnClose() runs, no close cascade can re-arm it and
    // disconnect the player mid game-start.
    this.leaveLobbyOnClose = true;
    this.hostedLobbiesLoaded = false;
    void this.hostedLobbySocket.start();
    void userAuth().then((auth) => {
      this.isStaff = auth !== false && canKickRole(auth.claims.role);
    });
    void getUserMe().then((userMe) => {
      this.hardBalance =
        userMe === false ? 0 : (userMe.player.currency?.hard ?? 0);
    });
    void fetchCosmetics().then((cosmetics) => {
      this.boostPriceHard = cosmetics?.mapBoost?.priceHard ?? null;
    });
    const lobbyId = typeof args?.lobbyId === "string" ? args.lobbyId : "";
    const lobbyInfo = args?.lobbyInfo as GameInfo | PublicGameInfo | undefined;
    if (lobbyId) {
      this.startTrackingLobby(lobbyId, lobbyInfo);
      // If opened with lobbyId but no lobbyInfo (URL join case), auto-join the lobby
      if (!lobbyInfo) {
        void this.handleUrlJoin(lobbyId, args?.spectate === true);
      }
    }
  }

  private async handleUrlJoin(
    lobbyId: string,
    spectator = false,
  ): Promise<void> {
    try {
      const gameExists = await this.checkActiveLobby(lobbyId, spectator);
      if (gameExists) return;

      // A finished game has no lobby to spectate, so both link forms fall
      // through to the same archive: the play link and the spectate link
      // become the same replay once the game is over.
      // Active lobby not found, check if it's an archived game
      switch (await this.checkArchivedGame(lobbyId)) {
        case "success":
          return;
        case "redirected":
          // Navigating to the versioned replay shell; leave state as-is.
          return;
        case "not_found":
          this.resetTrackingState();
          this.showMessage(translateText("private_lobby.not_found"), "red");
          return;
        case "version_mismatch":
          this.resetTrackingState();
          this.showMessage(
            translateText("private_lobby.version_mismatch"),
            "red",
          );
          return;
        case "error":
          this.resetTrackingState();
          this.showMessage(translateText("private_lobby.error"), "red");
          return;
      }
    } catch (error) {
      console.warn("Error checking lobby from URL:", error);
      this.resetTrackingState();
      this.showMessage(translateText("private_lobby.error"), "red");
    }
  }

  private startTrackingLobby(
    lobbyId: string,
    lobbyInfo?: GameInfo | PublicGameInfo,
  ) {
    this.currentLobbyId = lobbyId;
    // clientID will be assigned by server via lobby_info message
    this.currentClientID = "";
    this.myFriends = [];
    this.clanOverflowBlocked = false;
    this.pendingPlayAttempt = false;
    this.gameConfig = null;
    this.players = [];
    this.previewPlayerCount = null;
    this.nationCount = null;
    this.scenario = null;
    this.lobbyStartAt = null;
    this.serverTimeOffset = 0;
    this.lobbyCreatorClientID = null;
    this.resetBoost();
    this.gameStartAlert.reset();
    this.isConnecting = true;
    this.handledJoinTimeout = false;
    this.startLobbyUpdates();
    if (lobbyInfo) {
      this.updateFromLobby(lobbyInfo);
      if ("numClients" in lobbyInfo) {
        this.previewPlayerCount = lobbyInfo.numClients;
      }
      // Only stop showing spinner when we have player info
      if ("clients" in lobbyInfo && lobbyInfo.clients) {
        this.isConnecting = false;
      }
    }
  }

  private resetTrackingState() {
    this.stopLobbyUpdates();
    this.currentLobbyId = "";
    this.currentClientID = "";
    this.myFriends = [];
    this.clanOverflowBlocked = false;
    this.pendingPlayAttempt = false;
    this.isConnecting = false;
  }

  private leaveLobby() {
    if (!this.currentLobbyId) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent("leave-lobby", {
        detail: { lobby: this.currentLobbyId },
        bubbles: true,
        composed: true,
      }),
    );
  }

  public confirmBeforeClose(): boolean | Promise<boolean> {
    if (!this.currentLobbyId) return true;
    return this.confirmClose(translateText("host_modal.leave_confirmation"));
  }

  protected onClose(): void {
    this.hostedLobbySocket.stop();
    this.hostedLobbies = [];
    this.hostedLobbiesLoaded = false;
    this.clearCountdownTimer();
    this.stopLobbyUpdates();

    if (this.leaveLobbyOnClose) {
      this.leaveLobby();
      this.updateHistory("/");
    }

    if (this.lobbyIdInput) this.lobbyIdInput.value = "";
    this.gameConfig = null;
    this.players = [];
    this.previewPlayerCount = null;
    this.currentLobbyId = "";
    this.currentClientID = "";
    this.nationCount = null;
    this.myFriends = [];
    this.clanOverflowBlocked = false;
    this.pendingPlayAttempt = false;
    this.scenario = null;
    this.lobbyStartAt = null;
    this.serverTimeOffset = 0;
    this.lobbyCreatorClientID = null;
    this.resetBoost();
    this.publicQueues = {};
    this.gameStartAlert.reset();
    this.isConnecting = true;
    this.storeArmDecidedFor = "";
    this.showStoreRow = false;
  }

  private resetBoost() {
    this.scheduledQueue = null;
    this.boosted = null;
    this.boostRequestInFlight = false;
    this.boostRetryHeld = false;
    this.showBoostConfirm = false;
    this.insufficientInfo = null;
  }

  // The arm is decided once per lobby per account: a portal sign-in (Auth's
  // reauthAfterPortalChange) drops the old account's row, and the new
  // account's arm is decided once its groups publish.
  private onSessionReauth = () => {
    this.storeArmDecidedFor = "";
    this.showStoreRow = false;
    this.storeArmAwaitsAccount = true;
  };

  private onExperimentsChanged = () => {
    if (!this.storeArmAwaitsAccount) return;
    this.storeArmAwaitsAccount = false;
    this.requestUpdate();
  };

  constructor() {
    super();
    whileConnected(this, () => {
      const stop = all(
        on(document, "session-reauth", this.onSessionReauth),
        on(document, EXPERIMENTS_CHANGED, this.onExperimentsChanged),
        on(document, "userMeResponse", this.onUserMe),
      );
      const last = lastUserMeResponse();
      if (last !== null) this.applyUserMe(last.response);
      return stop;
    });
  }

  disconnectedCallback() {
    this.hostedLobbySocket.stop();
    this.clearCountdownTimer();
    this.stopLobbyUpdates();
    super.disconnectedCallback();
  }

  public closeAndLeave() {
    this.leaveLobby();
    try {
      this.updateHistory("/");
    } catch (error) {
      console.warn("Failed to restore URL on leave:", error);
    }
    this.leaveLobbyOnClose = false;
    this.close();
  }

  // Closing this modal is part of the game-start transition, not the player
  // leaving. Kept separate from closeWithoutLeaving because closing ANY
  // page-modal navigates via showPage, which force-closes the currently
  // visible page — so all lobby modals must be disarmed before any of them
  // is closed.
  public disarmLeaveOnClose() {
    this.leaveLobbyOnClose = false;
  }

  public closeWithoutLeaving() {
    this.disarmLeaveOnClose();
    this.close();
  }

  private updateHistory(url: string): void {
    if (!gamePortal.isOnGamePortal()) {
      history.replaceState(null, "", url);
    }
  }

  // --- Game config rendering ---

  private renderGameConfig(): TemplateResult {
    if (!this.gameConfig) return html``;
    // A scenario's snapshot decides the map and the game's settings.
    if (this.scenario !== null) {
      return html`<lobby-scenario-card
        class="block mb-6"
        .scenario=${this.scenario}
      ></lobby-scenario-card>`;
    }

    const c = this.gameConfig;
    // A custom map is a published one: its name and thumbnail come from the
    // API.
    const customMap = c.customMap;
    const mapName = customMap
      ? (publishedScenarioName(customMap.id, this.onScenarioLoaded) ??
        translateText("custom_maps.lobby_label"))
      : getMapName(c.gameMap);
    const thumbnailUrl = customMap
      ? scenarioThumbnailUrl(customMap.id, customMap.version)
      : assetUrl(
          `maps/${encodeURIComponent(normaliseMapKey(c.gameMap))}/thumbnail.webp`,
        );
    const modeSubtitle = getGameModeLabel(c);

    const tags = notableLobbySettings(c, this.nationCount).map(
      (s) =>
        html`<span class="${LOBBY_SETTING_TAG}"
          >${lobbySettingTagText(s)}</span
        >`,
    );
    const mapInfo = maps.find((m) => m.type === c.gameMap);
    const showDetails = hasMapDetails(mapInfo);
    // The credit takes the column's last row; with it hidden (a portal, the
    // mobile apps) a custom map has no column. It waits for the map's details,
    // which bring the author, and there is none for a map the API no longer
    // has: no column left empty for it.
    const showCta =
      customMap !== undefined &&
      currentCtaVariant(this.userMe, this.ctaSettings) !== "hidden" &&
      publishedScenarioName(customMap.id, this.onScenarioLoaded) !== undefined;

    // object-contain, not object-cover: the preview is here to be studied
    // while waiting, so a wide or tall map must show whole rather than cropped
    // to the box. max-h keeps a tall map from pushing the player list away.
    // The frame stretches to the height of the settings beside it and centres
    // the map, so a long list of settings leaves no gap under the preview.
    // With no settings to show, the preview takes the whole row.
    return html`
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-3">
        <span class="text-lg font-bold text-white">${mapName}</span>
        <span class="text-sm text-white/60">${modeSubtitle}</span>
      </div>
      <div class="flex flex-col sm:flex-row gap-4 mb-6">
        <div
          data-test-map-preview
          class="flex items-center justify-center w-full ${
            tags.length > 0 || showDetails || showCta ? "sm:w-3/5" : ""
          } shrink-0 rounded-lg border border-white/10 bg-black/20 overflow-hidden"
        >
          <img
            src=${thumbnailUrl}
            alt=${mapName ?? c.gameMap}
            class="block w-full max-h-60 object-contain"
            @error=${(e: Event) => {
              const frame = (e.target as HTMLElement).parentElement;
              if (frame) frame.style.display = "none";
            }}
          />
        </div>
        ${
          tags.length > 0 || showDetails || showCta
            ? html`<div class="flex flex-col gap-3 min-w-0 flex-1">
                ${
                  tags.length > 0
                    ? html`<div
                        data-test-lobby-settings
                        class="flex flex-wrap content-start gap-1 uppercase"
                      >
                        ${tags}
                      </div>`
                    : html``
                }
                ${
                  showDetails
                    ? html`<div
                        data-test-map-details
                        class="flex flex-col gap-1 text-xs text-white/80"
                      >
                        ${renderMapDetails(mapInfo)}
                      </div>`
                    : html``
                }
                ${
                  customMap && showCta
                    ? html`<make-your-own-cta
                        class="mt-auto"
                        .placement=${"lobby_map"}
                        .kind=${"map"}
                        .scenarioId=${customMap.id}
                        .author=${publishedScenarioAuthor(customMap.id) ?? null}
                      ></make-your-own-cta>`
                    : html``
                }
              </div>`
            : html``
        }
      </div>
      ${disabledUnitsBox(c, "mt-4 mb-6")} ${hostCheatsBox(c, "mt-4 mb-6")}
    `;
  }

  // --- Lobby event handling ---

  private updateFromLobby(lobby: GameInfo | PublicGameInfo) {
    this.players = "clients" in lobby ? (lobby.clients ?? []) : [];
    if ("serverTime" in lobby && typeof lobby.serverTime === "number") {
      this.serverTimeOffset = calculateServerTimeOffset(lobby.serverTime);
    }
    this.lobbyStartAt = lobby.startsAt ?? null;
    this.syncCountdownTimer();
    this.scenario = ("scenario" in lobby ? lobby.scenario : undefined) ?? null;
    if (lobby.gameConfig) {
      const mapChanged =
        this.gameConfig?.gameMap !== lobby.gameConfig.gameMap ||
        this.gameConfig?.customMap?.hash !== lobby.gameConfig.customMap?.hash;
      this.gameConfig = lobby.gameConfig;
      if (mapChanged) {
        void this.loadNationCount();
      }
    }

    this.lobbyCreatorClientID =
      "lobbyCreatorClientID" in lobby
        ? (lobby.lobbyCreatorClientID ?? null)
        : null;

    const queue = ScheduledPublicGameTypeSchema.safeParse(lobby.publicGameType);
    this.scheduledQueue =
      queue.success && lobby.gameConfig?.gameType === GameType.Public
        ? queue.data
        : null;
    const boostedBy = "boostedBy" in lobby ? lobby.boostedBy : undefined;
    const boosted =
      boostedBy !== undefined || ("boosted" in lobby && lobby.boosted === true);
    // Announced only when it happens while we watch, not on joining a lobby
    // that was already boosted.
    const booster = this.players.find((p) => p.clientID === boostedBy);
    if (boosted && this.boosted === false && booster !== undefined) {
      showToast(
        translateText("public_lobby.boosted_by", { name: booster.username }),
        "green",
      );
    }
    this.boosted = boosted;
  }

  private startLobbyUpdates() {
    this.stopLobbyUpdates();
    if (!this.eventBus) {
      console.warn(
        "JoinLobbyModal: eventBus not set, cannot subscribe to lobby updates",
      );
      return;
    }
    this.eventBus.on(LobbyInfoEvent, this.handleLobbyInfo);
  }

  private stopLobbyUpdates() {
    this.eventBus?.off(LobbyInfoEvent, this.handleLobbyInfo);
  }

  // --- Countdown timer ---

  private syncCountdownTimer() {
    if (this.lobbyStartAt === null) {
      this.clearCountdownTimer();
      return;
    }
    if (this.countdownTimerId !== null) {
      return;
    }
    this.countdownTimerId = window.setInterval(() => {
      this.checkForJoinTimeout();
      this.requestUpdate();
    }, 1000);
  }

  private clearCountdownTimer() {
    if (this.countdownTimerId === null) {
      return;
    }
    clearInterval(this.countdownTimerId);
    this.countdownTimerId = null;
  }

  private checkForJoinTimeout() {
    if (
      this.handledJoinTimeout ||
      !this.isConnecting ||
      this.lobbyStartAt === null ||
      !this.isModalOpen
    ) {
      return;
    }
    if (getServerNow(this.serverTimeOffset) < this.lobbyStartAt) {
      return;
    }
    this.handledJoinTimeout = true;
    window.dispatchEvent(
      new CustomEvent("show-message", {
        detail: {
          message: translateText("public_lobby.join_timeout"),
          color: "red",
          duration: 3500,
        },
      }),
    );
    this.closeAndLeave();
  }

  // --- Nation count ---

  private async loadNationCount() {
    const customMap = this.gameConfig?.customMap;
    if (customMap !== undefined) {
      // The bundle the lobby downloads on lobby info (ClientGameRunner).
      try {
        const bundle = await loadLobbyMap(customMap);
        if (this.gameConfig?.customMap?.hash === customMap.hash) {
          this.nationCount = bundle.files.manifest.nations.length;
        }
      } catch {
        // The start reports why it failed; no nations to count meanwhile.
        if (this.gameConfig?.customMap?.hash === customMap.hash) {
          this.nationCount = 0;
        }
      }
      return;
    }
    // A scenario's Custom map has no manifest until its bundle loads.
    if (!this.gameConfig || this.gameConfig.gameMap === CustomGameMap) {
      this.nationCount = 0;
      return;
    }
    const currentMap = this.gameConfig.gameMap;
    try {
      const mapData = terrainMapFileLoader.getMapData(currentMap);
      const manifest = await mapData.manifest();
      if (this.gameConfig?.gameMap === currentMap) {
        this.nationCount = manifest.nations.length;
      }
    } catch (error) {
      console.warn("Failed to load nation count", error);
      if (this.gameConfig?.gameMap === currentMap) {
        this.nationCount = 0;
      }
    }
  }

  // --- Private lobby join flow (lobby ID input) ---

  private isValidLobbyId(value: string): boolean {
    return GAME_ID_REGEX.test(value);
  }

  private normalizeLobbyId(input: string): string | null {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const extracted = this.extractLobbyIdFromUrl(trimmed).trim();
    if (!this.isValidLobbyId(extracted)) return null;
    return extracted;
  }

  private sanitizeForLog(value: string): string {
    return value.replace(/[\r\n]/g, "");
  }

  private extractLobbyIdFromUrl(input: string): string {
    if (!input.startsWith("http")) {
      return input;
    }

    try {
      const url = new URL(input);
      // Portal invite links carry the id as a query param: gdgameId on Poki
      // (poki.com/en/g/openfront?gdgameId=…), gameId on CrazyGames. Checked
      // before the path, since CrazyGames' /game/openfront looks like an id.
      for (const param of ["gdgameId", "gameId"]) {
        const value = url.searchParams.get(param);
        if (value && GAME_ID_REGEX.test(value)) return value;
      }
      const match = url.pathname.match(/game\/([^/]+)/);
      const candidate = match?.[1];
      if (candidate && GAME_ID_REGEX.test(candidate)) return candidate;

      return input;
    } catch (error) {
      console.warn("Failed to parse lobby URL", error);
      return input;
    }
  }

  /** The query of the last game link put in the input, and its game. */
  private enteredLink: { lobbyId: string; search: string } | null = null;

  /**
   * The query of the link that `lobbyId` is being opened from: the one put in
   * the input, else the page's own when the page is that game's. Another
   * game's link says nothing about this one.
   */
  private linkSearch(lobbyId: string): string {
    if (this.enteredLink?.lobbyId === lobbyId) return this.enteredLink.search;
    // /game/<id>, /w<n>/game/<id>, or /<id> on a replay shell.
    return window.location.pathname.split("/").includes(lobbyId)
      ? window.location.search
      : "";
  }

  private setLobbyId(id: string) {
    const lobbyId = this.extractLobbyIdFromUrl(id);
    if (lobbyId !== id) {
      this.enteredLink = { lobbyId, search: new URL(id).search };
    }
    if (this.lobbyIdInput) {
      this.lobbyIdInput.value = lobbyId;
    }
  }

  private handleChange(e: Event) {
    const value = (e.target as HTMLInputElement).value.trim();
    this.setLobbyId(value);
  }

  private async pasteFromClipboard() {
    try {
      const clipText = await navigator.clipboard.readText();
      this.setLobbyId(clipText);
    } catch (err) {
      console.warn("Failed to read clipboard contents: ", err);
    }
  }

  private joinLobbyFromInput(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    return this.enterLobbyFromInput(false);
  }

  private spectateLobbyFromInput(): Promise<void> {
    return this.enterLobbyFromInput(true);
  }

  private async enterLobbyFromInput(spectator: boolean): Promise<void> {
    const lobbyId = this.normalizeLobbyId(this.lobbyIdInput.value);
    if (!lobbyId) {
      this.showMessage(translateText("private_lobby.not_found"), "red");
      return;
    }

    this.lobbyIdInput.value = lobbyId;
    console.log(`Joining lobby with ID: ${this.sanitizeForLog(lobbyId)}`);

    // Initialize tracking state before checking/joining
    this.startTrackingLobby(lobbyId);

    try {
      const gameExists = await this.checkActiveLobby(lobbyId, spectator);
      if (gameExists) return;

      switch (await this.checkArchivedGame(lobbyId)) {
        case "success":
          return;
        case "redirected":
          // Navigating to the versioned replay shell; leave state as-is.
          return;
        case "not_found":
          this.resetTrackingState();
          this.showMessage(translateText("private_lobby.not_found"), "red");
          return;
        case "version_mismatch":
          this.resetTrackingState();
          this.showMessage(
            translateText("private_lobby.version_mismatch"),
            "red",
          );
          return;
        case "error":
          this.resetTrackingState();
          this.showMessage(translateText("private_lobby.error"), "red");
          return;
      }
    } catch (error) {
      console.warn("Error checking lobby existence:", error);
      this.resetTrackingState();
      this.showMessage(translateText("private_lobby.error"), "red");
    }
  }

  private showMessage(message: string, color: "green" | "red" = "green") {
    window.dispatchEvent(
      new CustomEvent("show-message", {
        detail: { message, duration: 3000, color },
      }),
    );
  }

  private async checkActiveLobby(
    lobbyId: string,
    spectator = false,
  ): Promise<boolean> {
    // The id's letter names the game's server in the API's list
    // (multi-server v2); load it before resolving. No version check here:
    // the letter names the server whatever version it runs, and a mismatch
    // is answered at join time (version_mismatch), never by navigating a
    // page that may be mid-game.
    await ensureServerList();
    // The list also says which build the game's server runs. On the web,
    // open the game at THAT version's page rather than probing it with the
    // wrong bundle: true here means a navigation is under way, and the
    // caller should stop as it does for a game it joined. The desktop and
    // replay shells, and the loop-guarded cases, fall through -- the whole
    // rule lives in redirectToGameVersion.
    if (redirectToGameVersion(lobbyId, spectator)) return true;

    let response: Response;
    try {
      const url = `${ClientEnv.gameHttpBase(lobbyId)}/${ClientEnv.gameWorkerPath(lobbyId)}/api/game/${lobbyId}/exists`;
      response = await fetch(url, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
      });
    } catch {
      // Game server is unreachable, dead, or blocked by CORS: lobby is not active.
      return false;
    }

    if (!response.ok) {
      return false;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return false;
    }

    let gameInfo: { exists?: boolean };
    try {
      gameInfo = await response.json();
    } catch (error) {
      console.warn("Failed to parse active lobby response", error);
      return false;
    }

    if (gameInfo.exists) {
      // A spectator can enter a game that is already running, so the usual
      // "waiting for host to start" is wrong for them.
      this.showMessage(
        translateText(
          spectator
            ? "private_lobby.spectating"
            : "private_lobby.joined_waiting",
        ),
      );

      // Use the clientID that was already set by startTrackingLobby in open()
      this.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: {
            gameID: lobbyId,
            source: "private",
            spectator,
          } as JoinLobbyEvent,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );

      // Event tracking is already started by open() -> startTrackingLobby()
      // LobbyInfoEvents will update the UI as they arrive
      return true;
    }

    return false;
  }

  private async checkArchivedGame(
    lobbyId: string,
  ): Promise<
    "success" | "redirected" | "not_found" | "version_mismatch" | "error"
  > {
    const archiveResponse = await fetch(`${getApiBase()}/game/${lobbyId}`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
      },
    });

    if (archiveResponse.status === 404) {
      return "not_found";
    }
    if (archiveResponse.status !== 200) {
      return "error";
    }

    const archiveData = await archiveResponse.json();
    const parsed = GameRecordSchema.safeParse(archiveData);
    if (!parsed.success) {
      return "version_mismatch";
    }

    const gitCommit = ClientEnv.gitCommit();
    if (gitCommit !== "DEV" && parsed.data.gitCommit !== gitCommit) {
      const safeLobbyId = this.sanitizeForLog(lobbyId);
      console.warn(
        `Git commit hash mismatch for game ${safeLobbyId}`,
        archiveData.details,
      );
      if (await this.redirectToVersionedShell(lobbyId)) {
        return "redirected";
      }
      return "version_mismatch";
    }

    // If the modal closes as part of joining the replay, do not leave/reset URL
    this.leaveLobbyOnClose = false;

    // This build can replay it, so open the replay viewer if the player
    // turned it on (and it hasn't sent this game back to the classic replay).
    // A link may name a player to follow (`?player=<publicId>`): their
    // client id is read from the record as served, which names accounts. It
    // may name the moment to open at too (`&turn=`, `&tile=`).
    const search = this.linkSearch(lobbyId);
    const follow = followClientID(archiveData, followParam(search));
    const moment = momentParam(search);
    if (openReplayViewer(lobbyId, parsed.data, follow, moment)) {
      this.close();
      return "success";
    }

    this.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail: {
          gameID: lobbyId,
          gameRecord: parsed.data,
          source: "private",
        } as JoinLobbyEvent,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    return "success";
  }

  // The record was produced by a different build. replay.<domain>/<gameId>
  // serves the matching versioned shell (uploaded by update.sh on every
  // deploy); if it exists, navigate there and let that build replay the game
  // (#4934).
  private async redirectToVersionedShell(lobbyId: string): Promise<boolean> {
    const url = await findVersionedShell(
      ClientEnv.jwtAudience(),
      lobbyId,
      window.location.hostname,
    );
    if (url === null) {
      return false;
    }
    // Keep the player to follow and the moment: the shell's build opens the viewer.
    window.location.href = followingUrl(url, this.linkSearch(lobbyId));
    return true;
  }
}
