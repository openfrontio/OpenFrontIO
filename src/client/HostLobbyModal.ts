import {
  CustomGameMap,
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  HumansVsNations,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import {
  ClientID,
  type GameConfig,
  GameConfigPatch,
  isValidGameID,
  MAX_BOTS,
  TeamCountConfig,
} from "@openfront/engine-api/Schemas";
import { DoomsdayClockSpeed } from "@openfront/engine-lib/game/DoomsdayClock";
import {
  isKingOfTheHillMap,
  KING_OF_THE_HILL_MAPS,
  rollKingOfTheHillMap,
} from "@openfront/engine-lib/game/KingOfTheHill";
import { nationCountForGame } from "@openfront/engine-lib/game/NationCount";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { EventBus } from "@openfront/shared/EventBus";
import {
  ClientInfo,
  LOBBY_QUEUE_CUTOFF_MS,
  LobbyInfoEvent,
} from "@openfront/shared/WireSchemas";
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ClientEnv } from "src/client/ClientEnv";
import {
  calculateServerTimeOffset,
  getSecondsUntilServerTimestamp,
  renderDuration,
  showToast,
  translateText,
} from "../client/Utils";
import { createLobby, getUserMe, queueLobby, setLobbyListed } from "./Api";
import "./components/baseComponents/Modal";
import { BaseModal } from "./components/BaseModal";
import "./components/ConfirmDialog";
import { CopyButton } from "./components/CopyButton";
import "./components/GameConfigSettings";
import type { GameConfigSettings } from "./components/GameConfigSettings";
import "./components/InputCard";
import "./components/InsufficientCurrencyDialog";
import "./components/JingleJamTracker";
// The type import below is erased at runtime; keep this to register the dialog.
// oxlint-disable-next-line import/no-duplicates -- Required custom-element registration.
import "./components/ListLobbyDialog";
import { ListLobbyOptions } from "./components/ListLobbyDialog";
import "./components/LobbyPlayerView";
import "./components/LobbyPresetControls";
import "./components/PlutoniumIcon";
import "./components/ToggleInputCard";
import { inviteFriendsButton } from "./components/ui/InviteFriendsButton";
import { modalHeader } from "./components/ui/ModalHeader";
import { fetchCosmetics, InsufficientCurrency } from "./Cosmetics";
import { gamePortal } from "./GamePortal";
import { whenModalLoaded } from "./LazyModals";
import {
  SendSetLobbyMapEvent,
  SendSetLobbyScenarioEvent,
  SendSpectateEvent,
} from "./LobbyEvents";
import {
  deleteLobbyPreset,
  LobbyPreset,
  LobbyPresetConfig,
  saveLobbyPreset,
} from "./LobbyPresets";
import { JoinLobbyEvent } from "./Main";
import { type BrowserPick, browserPickFrom } from "./scenario/BrowserPick";
import "./scenario/CustomMapList";
import type { CustomMapPick } from "./scenario/CustomMapList";
import {
  type LobbyScenarioRef,
  rememberLobbyMap,
  rememberLobbyScenario,
} from "./scenario/LobbyScenario";
import "./scenario/LobbyScenarioCard";
import {
  type CustomMapEntry,
  type DownloadedScenario,
  downloadPlayableMap,
  downloadPlayableScenario,
  scenarioPickerAllowed,
  scenarioPlayErrorKey,
} from "./scenario/ScenarioPicker";
import "./scenario/ScenarioPickerPanel";
import { terrainMapFileLoader } from "./TerrainMapFileLoader";
import { UserSettings } from "./UserSettings";
import {
  getBotsForCompactMap,
  getNationsForCompactMap,
  getRandomMapType,
  getUpdatedDisabledUnits,
  nationsConfigToSlider,
  parseBoundedFloatFromInput,
  parseBoundedIntegerFromInput,
  preventDisallowedKeys,
  sliderToNationsConfig,
  toOptionalNumber,
} from "./utilities/GameConfigHelpers";

// How long a picked scenario shows before lobby info has it. Lobby info
// comes back within a second or so; past this the server refused it.
const PENDING_SCENARIO_MS = 10_000;

@customElement("host-lobby-modal")
export class HostLobbyModal extends BaseModal {
  @state() private selectedMap: GameMapType = GameMapType.World;
  @state() private selectedDifficulty: Difficulty = Difficulty.Easy;
  @state() private nations: number = 0;
  @state() private throneNations: GameConfig["nations"] = "default";
  @state() private defaultNationCount: number = 0;
  @state() private gameMode: GameMode = GameMode.FFA;
  @state() private teamCount: TeamCountConfig = 2;

  constructor() {
    super();
    this.id = "page-host-lobby";
  }

  @state() private lobbyPresets: LobbyPreset[] = [];
  @state() private selectedPresetName: string = "";

  connectedCallback(): void {
    super.connectedCallback();
    this.lobbyPresets = this.userSettings.getLobbyPresets();
  }
  @state() private bots: number = 400;
  @state() private spawnImmunity: boolean = false;
  @state() private spawnImmunityDurationMinutes: number | undefined = undefined;
  @state() private infiniteGold: boolean = false;
  @state() private donateGold: boolean = false;
  @state() private infiniteTroops: boolean = false;
  @state() private donateTroops: boolean = false;
  @state() private maxTimer: boolean = false;
  @state() private maxTimerValue: number | undefined = undefined;
  @state() private winThreshold: boolean = false;
  @state() private winThresholdValue: number | undefined = undefined;
  @state() private playerLimit: boolean = false;
  @state() private playerLimitValue: number | undefined = undefined;
  @state() private startDelayValue: number | undefined = 3;
  @state() private instantBuild: boolean = false;
  @state() private randomSpawn: boolean = false;
  @state() private compactMap: boolean = false;
  @state() private goldMultiplier: boolean = false;
  @state() private goldMultiplierValue: number | undefined = undefined;
  @state() private startingGold: boolean = false;
  @state() private startingGoldValue: number | undefined = undefined;
  @state() private customAlliances: boolean = false;
  @state() private customAllianceMinutes: number | undefined = undefined;
  @state() private doomsdayClock: boolean = false;
  @state() private doomsdayClockSpeed: DoomsdayClockSpeed = "normal";
  @state() private overtime: boolean = false;
  @state() private overtimeStartMinutes: number | undefined = undefined;
  @state() private anonymizeNames: boolean = false;
  @state() private disableClanTags: boolean = false;
  @state() private nameReveals: string[] = [];
  @state() private whitelistEnabled: boolean = false;
  @state() private allowedPublicIds: string = "";
  @state() private kingOfTheHill = false;
  private get kothDisabledReason(): string | undefined {
    if (this.kingOfTheHill) return undefined;
    if (this.waterNukes)
      return translateText("king_of_the_hill.water_nukes_blocked");
    if (this.gameMode === GameMode.Team && this.teamCount === HumansVsNations)
      return translateText("king_of_the_hill.humans_vs_nations_blocked");
    return undefined;
  }

  private kothLoadedFor: string | null = null;
  @state() private waterNukes: boolean = false;
  @state() private lobbyId = "";
  @state() private lobbyUrlSuffix = "";
  @state() private clients: ClientInfo[] = [];
  @state() private myFriends: ClientID[] = [];
  @state() private useRandomMap: boolean = false;
  @state() private disabledUnits: UnitType[] = [];
  @state() private hostCheatsEnabled: boolean = false;
  @state() private crowdControl: boolean = false;
  @state() private hostCheatInfiniteGold: boolean = false;
  @state() private hostCheatInfiniteTroops: boolean = false;
  @state() private hostCheatGoldMultiplier: boolean = false;
  @state() private hostCheatGoldMultiplierValue: number | undefined = undefined;
  @state() private hostCheatStartingGold: boolean = false;
  @state() private hostCheatStartingGoldValue: number | undefined = undefined;
  @state() private lobbyCreatorClientID: string = "";
  @state() private lobbyStartAt: number | null = null;
  @state() private serverTimeOffset: number = 0;
  // Whether this user may actually make the lobby public (the API's
  // canCreatePublicLobbies entitlement, or anyone in dev). The toggle itself
  // is always shown.
  @state() private canListPublicly: boolean = false;
  @state() private publiclyListed: boolean = false;
  @state() private showSubscriptionRequired: boolean = false;
  @state() private showListLobbyDialog: boolean = false;
  // Server timestamp when the listed lobby auto-starts (from lobby info).
  @state() private autoStartAt: number | null = null;
  // The host paid to put the listed lobby in the public Special queue.
  @state() private queued: boolean = false;
  // Queue price from cosmetics.json; the Queue button hides without it.
  @state() private queuePriceHard: number | null = null;
  @state() private queueRequestInFlight: boolean = false;
  @state() private showQueueConfirm: boolean = false;
  @state() private insufficientInfo: InsufficientCurrency | null = null;
  private hardBalance = 0;
  // Whether the host may start the lobby from a scenario (the scenario
  // editor entitlement, which the server checks too).
  @state() private scenarioAllowed = false;
  // The scenario the lobby starts from, as lobby info has it. While set it
  // decides the map, the nations and the game's settings.
  @state() private scenario: LobbyScenarioRef | null = null;
  // The scenario the host just picked, shown until lobby info has it, so the
  // picker doesn't vanish while the server takes it. The server refuses one
  // without a reply, so it is dropped after a while if lobby info never does.
  @state() private pendingScenario: LobbyScenarioRef | null = null;
  private pendingScenarioTimer: number | null = null;
  // The players the shown scenario seats, one per nation: the cap the
  // server gives the lobby while it's set, listed or not.
  private scenarioSeats: number | undefined = undefined;
  // The custom map the lobby plays on (gameConfig.customMap), as lobby info
  // has it, and the one the host just picked, shown until lobby info has it
  // (as pendingScenario). Only the map changes: the other settings stay the
  // host's.
  @state() private customMap: LobbyScenarioRef | null = null;
  @state() private pendingCustomMap: LobbyScenarioRef | null = null;
  private pendingCustomMapTimer: number | null = null;
  // The map picked in the map picker's Custom tab, and how its download is
  // going. The count is bumped on every map choice, custom or not
  // (clearCustomMap), so the work of a choice that was replaced is dropped.
  @state() private customMapPick: CustomMapPick | null = null;
  private customMapPicks = 0;
  // A scenario or map picked in the scenario browser, put on the lobby once
  // the server has made it (its first lobby info).
  private browserPick: BrowserPick | null = null;
  // The lobby's mode as the server has it: a host returning to a lobby
  // (?host) doesn't load it into the mode setting.
  @state() private lobbyGameMode: GameMode | undefined = undefined;

  @property({ attribute: false }) eventBus: EventBus | null = null;
  // Timers for debouncing slider changes
  private botsUpdateTimer: number | null = null;
  private nationsUpdateTimer: number | null = null;
  private mapLoader = terrainMapFileLoader;
  private userSettings = new UserSettings();

  private leaveLobbyOnClose = true;
  @state() private clanOverflowBlocked = false;
  @state() private currentClientID: string = "";
  private pendingPlayAttempt = false;

  private get isSpectating(): boolean {
    const myID = this.currentClientID || this.lobbyCreatorClientID;
    return this.clients.find((c) => c.clientID === myID)?.spectator === true;
  }

  private setSpectating(spectator: boolean) {
    this.pendingPlayAttempt = !spectator;
    this.eventBus?.emit(new SendSpectateEvent(spectator));
  }

  private renderSpectateToggle() {
    if (!this.lobbyId) return html``;
    const spectating = this.isSpectating;
    const playBlocked = this.clanOverflowBlocked;
    const cls = (on: boolean) =>
      `px-3 py-1 rounded-lg text-xs font-bold uppercase tracking-widest transition ${
        on
          ? "bg-white text-black"
          : "text-white/60 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-white/60"
      }`;
    return html`
      <div class="flex items-center gap-1 rounded-xl bg-white/5 p-1 shrink-0">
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

  // Guards against overlapping listing requests: rapid Public/Private clicks
  // could otherwise be applied out of order by the server, leaving the UI
  // showing the opposite of the real listed state.
  private listingRequestInFlight = false;

  // The lobby whose player limit is settled: read from its first lobby info,
  // or edited by the host before that arrived. Either way later broadcasts
  // don't snap the field back.
  private playerLimitLoadedFor: string | null = null;

  // Same idea for the win threshold: until the lobby's own value has been
  // read from lobby info (or the host edited it), "off" may just mean "not
  // loaded yet", so an unrelated setting change must not clear it.
  private winThresholdLoadedFor: string | null = null;
  private disableClanTagsLoadedFor: string | null = null;
  private gameModeLoadedFor: string | null = null;

  private readonly handleLobbyInfo = (event: LobbyInfoEvent) => {
    const lobby = event.lobby;
    if (!this.lobbyId || lobby.gameID !== this.lobbyId) {
      return;
    }
    if (lobby.gameConfig && this.kothLoadedFor !== this.lobbyId) {
      this.kothLoadedFor = this.lobbyId;
      const { kingOfTheHill, gameMap, gameMapSize, randomSpawn, nations } =
        lobby.gameConfig;
      if (kingOfTheHill && isKingOfTheHillMap(gameMap)) {
        this.kingOfTheHill = true;
        this.selectedMap = gameMap;
        this.compactMap = gameMapSize === GameMapSize.Compact;
        this.randomSpawn = randomSpawn;
        this.throneNations = nations;
        this.updateThroneNationDefault();
      }
    }
    if (lobby.gameConfig && this.gameModeLoadedFor !== this.lobbyId) {
      this.gameModeLoadedFor = this.lobbyId;
      this.gameMode = lobby.gameConfig.gameMode;
      if (lobby.gameConfig.playerTeams !== undefined) {
        this.teamCount = lobby.gameConfig.playerTeams;
      }
    }
    // A host returning to an existing lobby (?host) starts with default
    // settings; without this, their next change of any setting would send
    // maxPlayers: null and clear the lobby's cap. Only a cap the server
    // already has is adopted, so a fresh lobby's first broadcast can't undo
    // a limit the host just switched on.
    if (this.playerLimitLoadedFor !== this.lobbyId) {
      this.playerLimitLoadedFor = this.lobbyId;
      const maxPlayers = lobby.gameConfig?.maxPlayers;
      if (maxPlayers !== undefined) {
        this.playerLimit = true;
        this.playerLimitValue = maxPlayers;
      }
    }
    if (this.winThresholdLoadedFor !== this.lobbyId) {
      this.winThresholdLoadedFor = this.lobbyId;
      const tenths = lobby.gameConfig?.winThresholdTenths;
      if (typeof tenths === "number") {
        this.winThreshold = true;
        this.winThresholdValue = tenths / 10;
      }
    }
    if (this.disableClanTagsLoadedFor !== this.lobbyId) {
      this.disableClanTagsLoadedFor = this.lobbyId;
      if (lobby.gameConfig?.disableClanTags === true) {
        this.disableClanTags = true;
      }
    }
    if ("serverTime" in lobby && typeof lobby.serverTime === "number") {
      this.serverTimeOffset = calculateServerTimeOffset(lobby.serverTime);
    }
    this.lobbyStartAt = lobby.startsAt ?? null;
    const scenario = lobby.scenario ?? null;
    if (this.scenario !== null && scenario === null && lobby.gameConfig) {
      // Clearing a scenario gives the lobby back its own cap. The one read
      // while it was set was the scenario's, so adopt the lobby's again.
      const maxPlayers = lobby.gameConfig.maxPlayers;
      this.playerLimit = maxPlayers !== undefined;
      this.playerLimitValue = maxPlayers;
    }
    this.scenario = scenario;
    if (scenario !== null) {
      this.setPendingScenario(null);
      this.scenarioSeats = lobby.gameConfig?.maxPlayers;
    }
    this.customMap = lobby.gameConfig?.customMap ?? null;
    if (this.customMap !== null) this.setPendingCustomMap(null);
    this.lobbyGameMode = lobby.gameConfig?.gameMode ?? this.lobbyGameMode;
    this.currentClientID = event.myClientID;
    this.lobbyCreatorClientID = lobby.lobbyCreatorClientID ?? "";
    if (lobby.clients) {
      this.clients = lobby.clients;
    }
    this.myFriends = event.myFriends ?? [];
    const wasOverflowBlocked = this.clanOverflowBlocked;
    this.clanOverflowBlocked = event.clanOverflowBlocked;
    if (this.isSpectating && this.clanOverflowBlocked) {
      if (!wasOverflowBlocked || this.pendingPlayAttempt) {
        showToast(translateText("private_lobby.clan_team_full"), "red", 3000);
      }
    } else if (
      wasOverflowBlocked &&
      !this.clanOverflowBlocked &&
      !this.isSpectating
    ) {
      showToast(
        translateText("private_lobby.clan_team_promoted"),
        "green",
        3000,
      );
    }
    this.pendingPlayAttempt = false;
    // The server can delist on its own (duplicate creator / cap overflow
    // resolved by the master); follow its state unless our own toggle
    // request is mid-flight.
    if (!this.listingRequestInFlight && lobby.listed !== undefined) {
      this.publiclyListed = lobby.listed;
    }
    this.autoStartAt = lobby.autoStartAt ?? null;
    this.queued = lobby.queued ?? false;
    if (this.browserPick !== null) {
      const pick = this.browserPick;
      this.browserPick = null;
      void this.applyBrowserPick(pick);
    }
  };

  private async applyBrowserPick(pick: BrowserPick): Promise<void> {
    if (pick.kind === "map") {
      await this.pickCustomMap(pick.entry);
      // The custom map list shows a failure beside the map, but it is on the
      // map picker's Custom tab, which may not be the one in view.
      const download = this.customMapPick?.download;
      if (
        this.customMapPick?.entry === pick.entry &&
        typeof download === "string" &&
        download !== "loading"
      ) {
        showToast(translateText(scenarioPlayErrorKey(download)), "red");
      }
      return;
    }
    const lobbyId = this.lobbyId;
    // Any map or scenario the host picks meanwhile bumps the count
    // (clearCustomMap), and wins. Not bumped here: that would also drop the
    // stock map's nation count still loading.
    const mapPick = this.customMapPicks;
    const download = await downloadPlayableScenario(pick.entry.id);
    if (!this.isModalOpen || lobbyId !== this.lobbyId) return;
    if (mapPick !== this.customMapPicks) return;
    // A scenario picked in the panel meanwhile, still downloading, wins too:
    // applying this one would reset the panel and drop it.
    if (this.querySelector("scenario-picker-panel")?.hasPick()) return;
    if (typeof download === "string") {
      showToast(translateText(scenarioPlayErrorKey(download)), "red");
      return;
    }
    this.applyScenario(download);
  }

  private getRandomString(): string {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    return Array.from(
      { length: 5 },
      () => chars[Math.floor(Math.random() * chars.length)],
    ).join("");
  }

  private async buildLobbyUrl(): Promise<string> {
    if (gamePortal.isOnGamePortal()) {
      const link = await gamePortal.createInviteLink(this.lobbyId);
      if (link !== null) {
        return link;
      }
    }
    // window.location.origin is deliberate here, NOT ClientEnv.shareOrigin():
    // this URL only ever reaches history.replaceState (updateLobbyHistory), and
    // replaceState to a different origin throws a SecurityError. The link the
    // host actually shares is built separately by copy-button, which does use
    // shareOrigin.
    return `${window.location.origin}${ClientEnv.gamePath(this.lobbyId)}?lobby&s=${encodeURIComponent(this.lobbyUrlSuffix)}`;
  }

  private async constructUrl(): Promise<string> {
    this.lobbyUrlSuffix = this.getRandomString();
    return await this.buildLobbyUrl();
  }

  private updateHistory(url: string): void {
    if (gamePortal.isOnGamePortal()) {
      return;
    }
    history.replaceState(null, "", url);
  }

  private updateLobbyHistory(lobbyUrl: string): void {
    if (gamePortal.isOnGamePortal()) {
      return;
    }
    const lobbyIdHidden = !this.userSettings.lobbyIdVisibility();
    history.replaceState(null, "", lobbyIdHidden ? "/streamer-mode" : lobbyUrl);
  }

  private startLobbyUpdates() {
    this.stopLobbyUpdates();
    if (!this.eventBus) {
      console.warn(
        "HostLobbyModal: eventBus not set, cannot subscribe to lobby updates",
      );
      return;
    }
    this.eventBus.on(LobbyInfoEvent, this.handleLobbyInfo);
  }

  private stopLobbyUpdates() {
    this.eventBus?.off(LobbyInfoEvent, this.handleLobbyInfo);
  }

  protected renderHeaderSlot() {
    return modalHeader({
      titleContent: html`
        <span
          class="text-white text-xl lg:text-2xl font-bold uppercase tracking-widest break-words hyphens-auto"
        >
          ${translateText("host_modal.title")}
        </span>
        ${this.renderVisibilityToggle()}
      `,
      onBack: () => {
        this.leaveLobbyOnClose = true;
        this.close();
      },
      ariaLabel: translateText("common.back"),
      // Copy and invite both answer "get my friends into this lobby", so they
      // sit together — the host is the player holding the code and deciding
      // who joins, and was the one surface the invite button originally missed.
      rightContent: (() => {
        const presets = html`<lobby-preset-controls
          .presets=${this.lobbyPresets}
          .selectedName=${this.selectedPresetName}
          ?disabled=${this.publiclyListed}
          @preset-select=${this.handlePresetSelect}
          @preset-load=${this.handlePresetLoad}
          @preset-save=${this.handlePresetSave}
          @preset-delete=${this.handlePresetDelete}
        ></lobby-preset-controls>`;
        const copy = html`<copy-button
          .lobbyId=${this.lobbyId}
          .lobbySuffix=${this.lobbyUrlSuffix}
          include-lobby-query
        ></copy-button>`;
        // Not until there is a lobby to invite anyone into. createLobby()
        // assigns lobbyId asynchronously and the modal renders before it
        // lands, so without this the button is live during that window with
        // no shadow lobby behind it — the invite would silently no-op. The
        // join modal gets this free from its own !currentLobbyId early return.
        const invite = this.lobbyId ? inviteFriendsButton() : undefined;
        return html`<div class="flex flex-wrap items-center gap-2">
          ${presets}${copy}${invite}
        </div>`;
      })(),
    });
  }

  // Private/Public segmented toggle in the header. Shown to everyone;
  // non-subscribers get a subscription-required dialog instead of a listing
  // request (the server re-checks the subscription regardless). Listing is
  // one-way (the server rejects unlisting), so the Private segment goes away
  // once the lobby is listed.
  private renderVisibilityToggle() {
    const segment = (labelKey: string, isPublic: boolean) => html`
      <button
        class="px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full transition-all ${
          this.publiclyListed === isPublic
            ? "bg-malibu-blue text-white"
            : "text-white/50 hover:text-white"
        }"
        @click=${() => this.handleVisibilitySelect(isPublic)}
      >
        ${translateText(labelKey)}
      </button>
    `;
    return html`
      <div
        class="flex items-center rounded-full border border-white/10 bg-white/5 p-0.5 shrink-0"
      >
        ${
          this.publiclyListed
            ? nothing
            : segment("host_modal.visibility_private", false)
        }
        ${segment("host_modal.visibility_public", true)}
      </div>
      ${this.renderAutoStartTimer()} ${this.renderQueueButton()}
    `;
  }

  // Listed lobbies only: pay plutonium to put the lobby in the public
  // Special queue, right behind the lobby that's counting down.
  private renderQueueButton() {
    if (!this.publiclyListed) return nothing;
    if (this.queued) {
      return html`<span
        class="px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full bg-green-500/15 text-green-400 border border-green-500/30 shrink-0"
        >${translateText("host_modal.queued")}</span
      >`;
    }
    // Gone once the lobby is starting or about to auto-start, so the host
    // can't pay for a spot it starts before reaching (the server refuses
    // too).
    if (
      this.queuePriceHard === null ||
      this.lobbyStartAt !== null ||
      (this.autoStartAt !== null &&
        getSecondsUntilServerTimestamp(
          this.autoStartAt,
          this.serverTimeOffset,
        ) *
          1000 <
          LOBBY_QUEUE_CUTOFF_MS)
    ) {
      return nothing;
    }
    return html`<button
      class="flex items-center gap-1.5 px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full bg-green-500/15 text-green-400 border border-green-500/30 hover:bg-green-500/25 transition-all shrink-0 disabled:opacity-50"
      title=${translateText("host_modal.queue_tooltip")}
      ?disabled=${this.queueRequestInFlight}
      @click=${() => (this.showQueueConfirm = true)}
    >
      ${translateText("host_modal.queue")}
      <plutonium-icon .size=${12}></plutonium-icon>
      <span class="tabular-nums">${this.queuePriceHard}</span>
    </button>`;
  }

  private async handleQueue() {
    const price = this.queuePriceHard;
    if (this.queueRequestInFlight || price === null || !this.lobbyId) return;
    this.queueRequestInFlight = true;
    const result = await queueLobby(this.lobbyId);
    this.queueRequestInFlight = false;
    if (result.ok) {
      this.queued = true;
      return;
    }
    if (result.error === "insufficient_balance") {
      this.insufficientInfo = {
        currency: translateText("cosmetics.hard"),
        shortfall: Math.max(1, price - this.hardBalance),
        item: translateText("host_modal.queue_item"),
        canTopUp: true,
      };
      return;
    }
    showToast(translateText("host_modal.queue_failed"), "red", 3000);
  }

  // Countdown until the listed lobby starts automatically (hosts can't sit
  // on a public listing). Hidden once the real start countdown is running —
  // the Start button shows that one.
  private renderAutoStartTimer() {
    if (
      !this.publiclyListed ||
      this.autoStartAt === null ||
      this.lobbyStartAt !== null
    ) {
      return nothing;
    }
    const seconds = getSecondsUntilServerTimestamp(
      this.autoStartAt,
      this.serverTimeOffset,
    );
    return html`<span
      class="text-amber-300 text-xs font-bold tabular-nums shrink-0"
      title=${translateText("host_modal.auto_start_timer")}
      >${renderDuration(seconds)}</span
    >`;
  }

  private handleVisibilitySelect(isPublic: boolean) {
    if (
      this.listingRequestInFlight ||
      isPublic === this.publiclyListed ||
      !this.lobbyId
    ) {
      return;
    }
    if (isPublic && !this.canListPublicly) {
      this.showSubscriptionRequired = true;
      return;
    }
    if (isPublic) {
      // Listing needs the host's start time and player cap first.
      this.showListLobbyDialog = true;
      return;
    }
    void this.handlePublicListingToggle(isPublic);
  }

  render() {
    // The picker renders its overlay under <body>, so it covers the whole screen.
    return html`${super.render()}
      <scenario-browser-picker
        @browser-pick=${this.handleBrowserPick}
      ></scenario-browser-picker>`;
  }

  protected renderBody() {
    const secondsRemaining =
      this.lobbyStartAt !== null
        ? getSecondsUntilServerTimestamp(
            this.lobbyStartAt,
            this.serverTimeOffset,
          )
        : null;
    const statusLabel =
      secondsRemaining === null
        ? this.queued
          ? translateText("host_modal.queued_waiting")
          : this.seatedPlayerCount() < 2
            ? translateText("host_modal.waiting")
            : translateText("game_settings.start")
        : // A queued lobby's countdown belongs to the public queue; the host
          // can't cancel it.
          translateText(
            this.queued ? "public_lobby.starting_in" : "host_modal.starting_in",
            { time: renderDuration(secondsRemaining) },
          );

    const inputCards = [
      html`<toggle-input-card
        .labelKey=${"game_settings.max_timer"}
        .checked=${this.maxTimer}
        .inputMin=${1}
        .inputMax=${120}
        .inputValue=${this.maxTimerValue}
        .inputAriaLabel=${translateText("game_settings.max_timer")}
        .inputPlaceholder=${translateText("game_settings.mins_placeholder")}
        .defaultInputValue=${30}
        .minValidOnEnable=${1}
        .onToggle=${this.handleMaxTimerToggle}
        .onInput=${this.handleMaxTimerValueChanges}
        .onKeyDown=${this.handleMaxTimerValueKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"host_modal.player_limit"}
        .checked=${this.playerLimit}
        .inputId=${"player-limit-value"}
        .inputMin=${2}
        .inputMax=${1000}
        .inputValue=${this.playerLimitValue}
        .inputAriaLabel=${translateText("host_modal.player_limit")}
        .inputPlaceholder=${translateText(
          "host_modal.player_limit_placeholder",
        )}
        .defaultInputValue=${50}
        .minValidOnEnable=${2}
        .onToggle=${this.handlePlayerLimitToggle}
        .onInput=${this.handlePlayerLimitValueChanges}
        .onKeyDown=${this.handlePlayerLimitValueKeyDown}
      ></toggle-input-card>`,
      html`<input-card
        .labelKey=${"host_modal.start_delay"}
        .inputId=${"start-delay-value"}
        .inputMin=${0}
        .inputMax=${600}
        .inputStep=${"1"}
        .inputValue=${this.startDelayValue}
        .inputAriaLabel=${translateText("host_modal.start_delay")}
        .inputPlaceholder=${"3"}
        .defaultInputValue=${3}
        .onChange=${this.handleStartDelayValueChanges}
        .onKeyDown=${this.handleStartDelayValueKeyDown}
      ></input-card>`,
      html`<toggle-input-card
        .labelKey=${"host_modal.player_immunity_duration"}
        .checked=${this.spawnImmunity}
        .inputMin=${0}
        .inputMax=${120}
        .inputStep=${1}
        .inputValue=${this.spawnImmunityDurationMinutes}
        .inputAriaLabel=${translateText("host_modal.player_immunity_duration")}
        .inputPlaceholder=${translateText("game_settings.mins_placeholder")}
        .defaultInputValue=${5}
        .minValidOnEnable=${0}
        .onToggle=${this.handleSpawnImmunityToggle}
        .onInput=${this.handleSpawnImmunityDurationInput}
        .onKeyDown=${this.handleSpawnImmunityDurationKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.custom_alliances"}
        .checked=${this.customAlliances}
        .inputMin=${0}
        .inputMax=${15}
        .inputStep=${1}
        .inputValue=${this.customAllianceMinutes}
        .inputAriaLabel=${translateText("game_settings.custom_alliances")}
        .inputPlaceholder=${translateText("game_settings.mins_placeholder")}
        .defaultInputValue=${0}
        .minValidOnEnable=${0}
        .zeroLabel=${`(${translateText("public_game_modifier.disable_alliances")})`}
        .onToggle=${this.handleCustomAlliancesToggle}
        .onInput=${this.handleCustomAllianceMinutesInput}
        .onKeyDown=${this.handleCustomAllianceMinutesKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.overtime"}
        .checked=${this.overtime}
        .inputMin=${1}
        .inputMax=${120}
        .inputStep=${1}
        .inputValue=${this.overtimeStartMinutes}
        .inputAriaLabel=${translateText("game_settings.overtime")}
        .inputPlaceholder=${translateText("game_settings.mins_placeholder")}
        .defaultInputValue=${30}
        .minValidOnEnable=${1}
        .onToggle=${this.handleOvertimeToggle}
        .onInput=${this.handleOvertimeMinutesInput}
        .onKeyDown=${this.handleOvertimeMinutesKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.win_threshold"}
        .checked=${this.winThreshold}
        .inputId=${"win-threshold-value"}
        .inputMin=${10}
        .inputMax=${99.9}
        .inputStep=${"0.1"}
        .inputValue=${this.winThresholdValue}
        .inputAriaLabel=${translateText("game_settings.win_threshold")}
        .inputPlaceholder=${"80"}
        .defaultInputValue=${80}
        .minValidOnEnable=${10}
        .onToggle=${this.handleWinThresholdToggle}
        .onChange=${this.handleWinThresholdValueChanges}
        .onKeyDown=${this.handleWinThresholdValueKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.gold_multiplier"}
        .checked=${this.goldMultiplier}
        .inputId=${"gold-multiplier-value"}
        .inputMin=${0.1}
        .inputMax=${1000}
        .inputStep=${"any"}
        .inputValue=${this.goldMultiplierValue}
        .inputAriaLabel=${translateText("game_settings.gold_multiplier")}
        .inputPlaceholder=${"2.0x"}
        .defaultInputValue=${2}
        .minValidOnEnable=${0.1}
        .onToggle=${this.handleGoldMultiplierToggle}
        .onChange=${this.handleGoldMultiplierValueChanges}
        .onKeyDown=${this.handleGoldMultiplierValueKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.starting_gold"}
        .checked=${this.startingGold}
        .inputId=${"starting-gold-value"}
        .inputMin=${0.1}
        .inputMax=${1000}
        .inputStep=${"any"}
        .inputValue=${this.startingGoldValue}
        .inputAriaLabel=${translateText("game_settings.starting_gold")}
        .inputPlaceholder=${"5"}
        .defaultInputValue=${5}
        .minValidOnEnable=${0.1}
        .onToggle=${this.handleStartingGoldToggle}
        .onChange=${this.handleStartingGoldValueChanges}
        .onKeyDown=${this.handleStartingGoldValueKeyDown}
      ></toggle-input-card>`,
      // A join whitelist and public listing are mutually exclusive (the
      // server rejects both combinations), so the control disappears while
      // the lobby is listed.
      ...(this.publiclyListed
        ? []
        : [
            html`<toggle-input-card
              .labelKey=${"host_modal.player_whitelist"}
              .checked=${this.whitelistEnabled}
              .inputType=${"text"}
              .inputId=${"allowed-public-ids"}
              .inputValue=${this.allowedPublicIds}
              .inputAriaLabel=${translateText("host_modal.player_whitelist")}
              .inputPlaceholder=${translateText(
                "host_modal.player_whitelist_placeholder",
              )}
              .onToggle=${this.handleWhitelistToggle}
              .onChange=${this.handleAllowedPublicIdsChange}
            ></toggle-input-card>`,
          ]),
    ];

    const hostCheatInputCards = [
      html`<toggle-input-card
        .labelKey=${"game_settings.gold_multiplier"}
        .checked=${this.hostCheatGoldMultiplier}
        .inputId=${"host-cheat-gold-multiplier-value"}
        .inputMin=${0.1}
        .inputMax=${1000}
        .inputStep=${"any"}
        .inputValue=${this.hostCheatGoldMultiplierValue}
        .inputAriaLabel=${translateText("game_settings.gold_multiplier")}
        .inputPlaceholder=${"2.0x"}
        .defaultInputValue=${2}
        .minValidOnEnable=${0.1}
        .onToggle=${this.handleHostCheatGoldMultiplierToggle}
        .onChange=${this.handleHostCheatGoldMultiplierValueChanges}
        .onKeyDown=${this.handleHostCheatGoldMultiplierValueKeyDown}
      ></toggle-input-card>`,
      html`<toggle-input-card
        .labelKey=${"game_settings.starting_gold"}
        .checked=${this.hostCheatStartingGold}
        .inputId=${"host-cheat-starting-gold-value"}
        .inputMin=${0.1}
        .inputMax=${1000}
        .inputStep=${"any"}
        .inputValue=${this.hostCheatStartingGoldValue}
        .inputAriaLabel=${translateText("game_settings.starting_gold")}
        .inputPlaceholder=${"5"}
        .defaultInputValue=${5}
        .minValidOnEnable=${0.1}
        .onToggle=${this.handleHostCheatStartingGoldToggle}
        .onChange=${this.handleHostCheatStartingGoldValueChanges}
        .onKeyDown=${this.handleHostCheatStartingGoldValueKeyDown}
      ></toggle-input-card>`,
    ];

    return html`
      <div class="flex flex-col h-full">
        <div
          class="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-6 mr-1 mx-auto w-full max-w-5xl"
        >
          <jj-tracker class="mb-6"></jj-tracker>
          ${
            this.publiclyListed
              ? html`<div
                  class="mb-6 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-300"
                >
                  ${translateText("host_modal.settings_locked_listed")}
                </div>`
              : nothing
          }
          ${this.renderScenario()} ${this.renderCustomMap()}
          <!-- Players joined a listed lobby for its advertised settings, so
               they are frozen (the server rejects changes too). A scenario's
               snapshot has its own, so the lobby's don't apply. -->
          <game-config-settings
            class="block"
            ?hidden=${this.shownScenario() !== null}
            .locked=${this.publiclyListed}
            .sectionGapClass=${"space-y-10"}
            .settings=${{
              map: {
                titleKey: this.kingOfTheHill
                  ? "king_of_the_hill.maps"
                  : undefined,
                allowedMaps: this.kingOfTheHill
                  ? KING_OF_THE_HILL_MAPS
                  : undefined,
                selected:
                  this.shownCustomMap() === null
                    ? this.selectedMap
                    : CustomGameMap,
                useRandom: this.useRandomMap,
                randomMapDivider: true,
                // Like the scenario, frozen once the lobby is listed.
                customTab:
                  this.scenarioAllowed &&
                  !this.publiclyListed &&
                  !this.kingOfTheHill
                    ? html`<custom-map-list
                        .selected=${this.customMapPick}
                        @custom-map-pick=${this.handleCustomMapPick}
                        @open-scenario-browser=${this.openBrowser}
                      ></custom-map-list>`
                    : undefined,
              },
              difficulty: {
                selected: this.selectedDifficulty,
                disabled: this.nations === 0,
              },
              gameMode: {
                selected: this.gameMode,
              },
              teamCount: {
                humansVsNationsDisabledReason: this.kingOfTheHill
                  ? translateText("king_of_the_hill.humans_vs_nations_blocked")
                  : undefined,
                selected: this.teamCount,
              },
              options: {
                bots: {
                  value: this.bots,
                  labelKey: "game_settings.bots",
                  disabledKey: "common.disabled",
                },
                nations: {
                  value: this.nations,
                  defaultValue:
                    this.kingOfTheHill && this.throneNations !== "default"
                      ? undefined
                      : this.defaultNationCount,
                  labelKey: "game_settings.nations",
                  disabledKey: "common.disabled",
                },
                toggles: [
                  {
                    labelKey: "game_settings.instant_build",
                    checked: this.instantBuild,
                  },
                  {
                    labelKey: "game_settings.random_spawn",
                    checked: this.randomSpawn,
                  },
                  {
                    labelKey: "host_modal.donate_gold",
                    checked: this.donateGold,
                  },
                  {
                    labelKey: "host_modal.donate_troops",
                    checked: this.donateTroops,
                  },
                  {
                    labelKey: "game_settings.infinite_gold",
                    checked: this.infiniteGold,
                  },
                  {
                    labelKey: "game_settings.infinite_troops",
                    checked: this.infiniteTroops,
                  },
                  {
                    labelKey: "game_settings.compact_map",
                    checked: this.compactMap,
                  },
                  {
                    labelKey: "host_modal.anonymous_players",
                    checked: this.anonymizeNames,
                  },
                  {
                    labelKey: "host_modal.disable_clan_tags",
                    checked: this.disableClanTags,
                    hidden:
                      (this.lobbyGameMode ?? this.gameMode) !== GameMode.Team,
                  },
                  {
                    labelKey: "game_settings.water_nukes",
                    checked: this.waterNukes,
                    disabledReason:
                      this.kingOfTheHill && !this.waterNukes
                        ? translateText("king_of_the_hill.water_nukes_blocked")
                        : undefined,
                  },
                  {
                    labelKey: "king_of_the_hill.name",
                    checked: this.kingOfTheHill,
                    disabledReason: this.kothDisabledReason,
                  },
                  {
                    labelKey: "game_settings.doomsday_clock",
                    checked: this.doomsdayClock,
                    doomsdayClockSpeed: this.doomsdayClockSpeed,
                  },
                  // Host cheats and public listing are mutually exclusive
                  // (the server rejects both combinations), so the controls
                  // disappear while the lobby is listed.
                  ...(this.publiclyListed
                    ? []
                    : [
                        {
                          labelKey: "host_modal.host_cheats",
                          checked: this.hostCheatsEnabled,
                        },
                        {
                          labelKey: "host_modal.crowd_control",
                          checked: this.crowdControl,
                        },
                      ]),
                ],
                inputCards,
              },
              hostCheats: {
                titleKey: "host_modal.host_cheats",
                visible: this.hostCheatsEnabled && !this.publiclyListed,
                toggles: [
                  {
                    labelKey: "game_settings.infinite_gold",
                    checked: this.hostCheatInfiniteGold,
                  },
                  {
                    labelKey: "game_settings.infinite_troops",
                    checked: this.hostCheatInfiniteTroops,
                  },
                ],
                inputCards: hostCheatInputCards,
              },
              unitTypes: {
                titleKey: "game_settings.disable_units",
                disabledUnits: this.disabledUnits,
              },
            }}
            @map-selected=${this.handleConfigMapSelected}
            @random-map-selected=${this.handleConfigRandomMapSelected}
            @difficulty-selected=${this.handleConfigDifficultySelected}
            @doomsday-clock-speed-selected=${
              this.handleConfigDoomsdayClockSpeedSelected
            }
            @game-mode-selected=${this.handleConfigGameModeSelected}
            @team-count-selected=${this.handleConfigTeamCountSelected}
            @bots-changed=${this.handleBotsChange}
            @nations-changed=${this.handleNationsChange}
            @option-toggle-changed=${this.handleConfigOptionToggleChanged}
            @host-cheat-toggle-changed=${
              this.handleConfigHostCheatToggleChanged
            }
            @unit-toggle-changed=${this.handleConfigUnitToggleChanged}
          ></game-config-settings>

          <lobby-player-view
            class="mt-10"
            .gameMode=${this.gameMode}
            .clients=${this.clients}
            .lobbyCreatorClientID=${this.lobbyCreatorClientID}
            .currentClientID=${this.lobbyCreatorClientID}
            .myFriends=${this.myFriends}
            .teamCount=${this.teamCount}
            .nationCount=${this.shownScenario() === null ? this.nations : 0}
            .onKickPlayer=${
              this.publiclyListed
                ? undefined
                : (clientID: string) => this.kickPlayer(clientID)
            }
            .onToggleNameReveal=${
              this.publiclyListed
                ? undefined
                : (clientID: string) => this.toggleNameReveal(clientID)
            }
            .nameReveals=${this.nameReveals}
            .anonymizeNames=${this.anonymizeNames}
          ></lobby-player-view>
        </div>

        <!-- Player List / footer -->
        <div
          class="p-6 pt-4 compact:py-3 border-t border-white/10 bg-black/20 shrink-0 flex items-center gap-3"
        >
          ${this.renderSpectateToggle()}
          <o-button
            class="flex-1"
            variant=${secondsRemaining !== null ? "warning" : "primary"}
            width="block"
            size="lg"
            .title=${statusLabel}
            .uppercase=${secondsRemaining === null}
            ?disable=${
              this.queued ||
              (this.lobbyStartAt === null && this.seatedPlayerCount() < 2)
            }
            @click=${this.toggleGameStartTimer}
          ></o-button>
        </div>

        ${
          this.showListLobbyDialog
            ? html`<list-lobby-dialog
                .currentPlayers=${this.seatedPlayerCount()}
                .suggestedMaxPlayers=${
                  this.playerLimit ? this.playerLimitValue : undefined
                }
                .playerTeams=${
                  this.gameMode === GameMode.Team ? this.teamCount : undefined
                }
                .scenarioPlayers=${
                  this.shownScenario() !== null ? this.scenarioSeats : undefined
                }
                @cancel=${() => (this.showListLobbyDialog = false)}
                @confirm=${(e: CustomEvent<ListLobbyOptions>) => {
                  this.showListLobbyDialog = false;
                  void this.handlePublicListingToggle(true, e.detail);
                }}
              ></list-lobby-dialog>`
            : ""
        }
        ${
          this.showQueueConfirm && this.queuePriceHard !== null
            ? html`<confirm-dialog
                .heading=${translateText("host_modal.queue_confirm_title")}
                .message=${translateText("host_modal.queue_confirm_body", {
                  price: this.queuePriceHard,
                })}
                variant="warning"
                .confirmText=${translateText("host_modal.queue_confirm")}
                @cancel=${() => (this.showQueueConfirm = false)}
                @confirm=${() => {
                  this.showQueueConfirm = false;
                  void this.handleQueue();
                }}
              ></confirm-dialog>`
            : ""
        }
        <insufficient-currency-dialog
          .info=${this.insufficientInfo}
          @close=${() => (this.insufficientInfo = null)}
        ></insufficient-currency-dialog>
        ${
          this.showSubscriptionRequired
            ? html`<confirm-dialog
                .heading=${translateText(
                  "host_modal.subscription_required_title",
                )}
                .message=${translateText("host_modal.subscription_required_body")}
                variant="warning"
                .showClose=${true}
                .buttons=${"confirmOnly"}
                .confirmText=${translateText("host_modal.view_subscriptions")}
                @cancel=${() => (this.showSubscriptionRequired = false)}
                @confirm=${() => {
                  this.showSubscriptionRequired = false;
                  window.location.href =
                    "/#modal=store&tab=subscriptions&from=host_lobby";
                }}
              ></confirm-dialog>`
            : ""
        }
      </div>
    `;
  }

  protected onOpen(args?: Record<string, unknown>): void {
    this.lobbyPresets = this.userSettings.getLobbyPresets();
    // Re-armed here (not in onClose's reset) so that once
    // closeWithoutLeaving() disarms it, no close cascade — e.g. another
    // modal's close() navigating via showPage, which force-closes this one —
    // can re-arm it and disconnect the host mid game-start.
    this.leaveLobbyOnClose = true;
    this.myFriends = [];
    this.clanOverflowBlocked = false;
    this.pendingPlayAttempt = false;
    this.currentClientID = "";
    this.browserPick = browserPickFrom(args);
    this.startLobbyUpdates();
    void getUserMe().then((userMe) => {
      // Dev skips the entitlement gate (matching the server) so the
      // listing flow is testable locally.
      this.canListPublicly =
        ClientEnv.env() === GameEnv.Dev ||
        (userMe !== false && userMe.player.canCreatePublicLobbies);
      this.hardBalance =
        userMe === false ? 0 : (userMe.player.currency?.hard ?? 0);
      this.scenarioAllowed = scenarioPickerAllowed(userMe);
    });
    void fetchCosmetics().then((cosmetics) => {
      this.queuePriceHard = cosmetics?.lobbyQueue?.priceHard ?? null;
    });

    // Attach mode: the server already minted this successor lobby with us as
    // creator (win-screen "New lobby" flow), so bind to the existing id instead
    // of creating another game.
    const existingLobbyId =
      typeof args?.existingLobbyId === "string" ? args.existingLobbyId : null;
    if (existingLobbyId !== null) {
      this.attachToExistingLobby(existingLobbyId).catch(() => {
        // Clear clipboard so the host doesn't accidentally share a dead link,
        // matching the createLobby() failure path below.
        void navigator.clipboard.writeText("").catch(() => {});
      });
      void this.loadNationCount();
      return;
    }

    // The server mints the game id, so we don't know it until createLobby
    // resolves. clientID is assigned by the server when we join the lobby.

    // Pass auth token for creator identification (server extracts persistentID from it)
    createLobby()
      .then(async ({ lobby, creatorToken }) => {
        this.lobbyId = lobby.gameID;
        if (!isValidGameID(this.lobbyId)) {
          throw new Error(`Invalid lobby ID format: ${this.lobbyId}`);
        }
        gamePortal.showInviteButton(this.lobbyId);

        // Now that we have the id, build and copy the share link. If lobby
        // creation fails, the catch below clears the clipboard.
        const url = await this.constructUrl();
        this.updateLobbyHistory(url);
        await this.updateComplete;
        void (this.querySelector("copy-button") as CopyButton)?.handleCopy();
        return creatorToken;
      })
      .then((creatorToken) => {
        this.dispatchEvent(
          new CustomEvent("join-lobby", {
            detail: {
              gameID: this.lobbyId,
              source: "host",
              creatorToken,
            } as JoinLobbyEvent,
            bubbles: true,
            composed: true,
            cancelable: true,
          }),
        );
      })
      .catch(() => {
        // Clear clipboard so the host doesn't accidentally share a dead link
        void navigator.clipboard.writeText("").catch(() => {});
      });
    // BaseModal.firstUpdated() owns modalEl.onClose so the o-modal close path
    // (backdrop / close button) runs confirmBeforeClose(). Don't override it
    // here — doing so would bypass the leave-lobby confirmation.
    void this.loadNationCount();
  }

  // Bind the host view to a lobby the server already created (the successor of a
  // finished game). Mirrors the createLobby() success path, minus the creation.
  private async attachToExistingLobby(lobbyId: string): Promise<void> {
    if (!isValidGameID(lobbyId)) {
      throw new Error(`Invalid lobby ID format: ${lobbyId}`);
    }
    this.lobbyId = lobbyId;
    gamePortal.showInviteButton(this.lobbyId);

    const url = await this.constructUrl();
    this.updateLobbyHistory(url);
    await this.updateComplete;
    void (this.querySelector("copy-button") as CopyButton)?.handleCopy();

    this.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail: {
          gameID: this.lobbyId,
          source: "host",
        } as JoinLobbyEvent,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  }

  private leaveLobby() {
    if (!this.lobbyId) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent("leave-lobby", {
        detail: { lobby: this.lobbyId },
        bubbles: true,
        composed: true,
      }),
    );
  }

  // Close as part of the lobby -> game transition (e.g. auto-start of a
  // listed lobby): the host is entering the game, not leaving the lobby, so
  // closing must not disconnect them (the server would tear the lobby down).
  // disarmLeaveOnClose is separate because closing ANY page-modal navigates
  // via showPage, which force-closes the currently visible page — so all
  // lobby modals must be disarmed before any of them is closed.
  public disarmLeaveOnClose() {
    this.leaveLobbyOnClose = false;
  }

  public closeWithoutLeaving() {
    this.disarmLeaveOnClose();
    this.close();
  }

  public confirmBeforeClose(): boolean | Promise<boolean> {
    return this.confirmClose(translateText("host_modal.leave_confirmation"));
  }

  protected onClose(): void {
    console.log("Closing host lobby modal");
    this.closeCount++;
    this.browserPick = null;
    this.stopLobbyUpdates();
    if (this.leaveLobbyOnClose) {
      this.leaveLobby();
      this.updateHistory("/"); // Reset URL to base
    }
    gamePortal.hideInviteButton();

    // Clean up timers and resources
    if (this.botsUpdateTimer !== null) {
      clearTimeout(this.botsUpdateTimer);
      this.botsUpdateTimer = null;
    }
    if (this.nationsUpdateTimer !== null) {
      clearTimeout(this.nationsUpdateTimer);
      this.nationsUpdateTimer = null;
    }

    // Reset all transient form state to ensure clean slate
    this.selectedPresetName = "";
    this.selectedMap = GameMapType.World;
    this.selectedDifficulty = Difficulty.Easy;
    this.nations = 0;
    this.throneNations = "default";
    this.defaultNationCount = 0;
    this.gameMode = GameMode.FFA;
    this.teamCount = 2;
    this.bots = 400;
    this.spawnImmunity = false;
    this.spawnImmunityDurationMinutes = undefined;
    this.infiniteGold = false;
    this.donateGold = false;
    this.infiniteTroops = false;
    this.donateTroops = false;
    this.maxTimer = false;
    this.maxTimerValue = undefined;
    this.winThreshold = false;
    this.winThresholdValue = undefined;
    this.winThresholdLoadedFor = null;
    this.playerLimit = false;
    this.playerLimitValue = undefined;
    this.playerLimitLoadedFor = null;
    this.startDelayValue = 3;
    this.instantBuild = false;
    this.randomSpawn = false;
    this.compactMap = false;
    this.useRandomMap = false;
    this.disabledUnits = [];
    this.lobbyId = "";
    this.clients = [];
    this.myFriends = [];
    this.clanOverflowBlocked = false;
    this.pendingPlayAttempt = false;
    this.currentClientID = "";
    this.lobbyCreatorClientID = "";
    this.goldMultiplier = false;
    this.goldMultiplierValue = undefined;
    this.startingGold = false;
    this.startingGoldValue = undefined;
    this.customAlliances = false;
    this.customAllianceMinutes = undefined;
    this.doomsdayClock = false;
    this.doomsdayClockSpeed = "normal";
    this.overtime = false;
    this.overtimeStartMinutes = undefined;
    this.anonymizeNames = false;
    this.disableClanTags = false;
    this.disableClanTagsLoadedFor = null;
    this.gameModeLoadedFor = null;
    this.nameReveals = [];
    this.whitelistEnabled = false;
    this.allowedPublicIds = "";
    this.kingOfTheHill = false;
    this.waterNukes = false;
    this.hostCheatsEnabled = false;
    this.crowdControl = false;
    this.hostCheatInfiniteGold = false;
    this.hostCheatInfiniteTroops = false;
    this.hostCheatGoldMultiplier = false;
    this.hostCheatGoldMultiplierValue = undefined;
    this.hostCheatStartingGold = false;
    this.hostCheatStartingGoldValue = undefined;
    this.publiclyListed = false;
    this.showSubscriptionRequired = false;
    this.showListLobbyDialog = false;
    this.queued = false;
    this.queueRequestInFlight = false;
    this.showQueueConfirm = false;
    this.insufficientInfo = null;
    this.autoStartAt = null;
    this.scenarioAllowed = false;
    this.scenario = null;
    this.setPendingScenario(null);
    this.clearCustomMap();
    this.lobbyGameMode = undefined;
    this.querySelector("scenario-picker-panel")?.reset();
    // Not upgraded until the browser's chunk loads, and then never opened.
    const picker = this.querySelector("scenario-browser-picker");
    if (picker?.isOpen?.()) picker.close();
  }

  private shownScenario(): LobbyScenarioRef | null {
    return this.scenario ?? this.pendingScenario;
  }

  private setPendingScenario(scenario: LobbyScenarioRef | null) {
    if (this.pendingScenarioTimer !== null) {
      clearTimeout(this.pendingScenarioTimer);
      this.pendingScenarioTimer = null;
    }
    this.pendingScenario = scenario;
    if (scenario === null) return;
    this.pendingScenarioTimer = window.setTimeout(() => {
      this.pendingScenarioTimer = null;
      this.pendingScenario = null;
    }, PENDING_SCENARIO_MS);
  }

  private shownCustomMap(): LobbyScenarioRef | null {
    return this.customMap ?? this.pendingCustomMap;
  }

  private setPendingCustomMap(customMap: LobbyScenarioRef | null) {
    if (this.pendingCustomMapTimer !== null) {
      clearTimeout(this.pendingCustomMapTimer);
      this.pendingCustomMapTimer = null;
    }
    this.pendingCustomMap = customMap;
    if (customMap === null) return;
    this.pendingCustomMapTimer = window.setTimeout(() => {
      this.pendingCustomMapTimer = null;
      this.pendingCustomMap = null;
    }, PENDING_SCENARIO_MS);
  }

  // Locally only: the server drops the custom map itself when the lobby
  // gets a stock map or a scenario.
  private clearCustomMap() {
    this.customMapPicks++;
    this.customMapPick = null;
    this.customMap = null;
    this.setPendingCustomMap(null);
  }

  // Bumped on close, so a Browse click still loading the browser's chunk
  // doesn't open it over a closed modal.
  private closeCount = 0;

  private openBrowser = (e: CustomEvent<"scenarios" | "maps">) => {
    const tab = e.detail;
    const request = this.closeCount;
    // The browser is its own chunk; the picker upgrades once it arrives,
    // unless the modal was closed meanwhile.
    whenModalLoaded("scenario-browser-modal", () => {
      if (request !== this.closeCount) return;
      this.querySelector("scenario-browser-picker")?.open({ tab });
    });
  };

  /**
   * A pick from the browser opened over the modal: a map downloads into the
   * custom map list, a scenario into the panel, each showing how it goes.
   */
  private handleBrowserPick = (e: CustomEvent<BrowserPick>) => {
    // The lobby got listed while the browser was open: its map and
    // scenario are frozen.
    if (!this.scenarioAllowed || this.publiclyListed) return;
    const pick = e.detail;
    if (pick.kind === "map") {
      // The custom map list shows the download and any failure, but only on
      // the map picker's Custom tab.
      this.querySelector<GameConfigSettings>(
        "game-config-settings",
      )?.showCustomMap();
      void this.pickCustomMap(pick.entry);
    } else {
      const panel = this.querySelector("scenario-picker-panel");
      // The panel gives way to the scenario's card once one is set, maybe
      // while the browser was open.
      if (panel !== null) panel.preselect(pick.entry);
      else void this.applyBrowserPick(pick);
    }
  };

  /**
   * Downloads and checks the picked map's latest version, then puts it on
   * the lobby: the server takes it from the host only (set_lobby_map).
   */
  private handleCustomMapPick = (e: Event) =>
    this.pickCustomMap((e as CustomEvent<CustomMapEntry>).detail);

  private async pickCustomMap(entry: CustomMapEntry): Promise<void> {
    const pick = ++this.customMapPicks;
    // A map or a scenario, not both: the map drops a scenario picked in the
    // panel, so one still downloading doesn't replace it when it lands. (The
    // server drops a set one when the map is set.)
    this.querySelector("scenario-picker-panel")?.reset();
    this.customMapPick = { entry, download: "loading" };
    const download = await downloadPlayableMap(entry.id);
    if (pick !== this.customMapPicks) return;
    this.customMapPick = { entry, download };
    if (typeof download === "string") return;
    rememberLobbyMap(download.customMap, download.bundle);
    this.setPendingCustomMap(download.customMap);
    this.useRandomMap = false;
    const nations = download.bundle.files.manifest.nations.length;
    this.eventBus?.emit(
      new SendSetLobbyMapEvent({ ...download.customMap, nationCount: nations }),
    );
    this.defaultNationCount = nations;
    this.nations = this.compactMap
      ? Math.max(0, Math.floor(nations * 0.25))
      : nations;
    void this.putGameConfig();
  }

  private renderCustomMap() {
    const customMap = this.shownCustomMap();
    if (customMap === null) return nothing;
    return html`<lobby-scenario-card
      class="block mb-10"
      map
      .scenario=${customMap}
      .onClear=${
        // Players joined a listed lobby for its map, so it stays (the server
        // refuses changes too).
        this.publiclyListed
          ? undefined
          : () => {
              this.clearCustomMap();
              this.eventBus?.emit(new SendSetLobbyMapEvent(null));
              void this.loadNationCount().then(() => this.putGameConfig());
            }
      }
    ></lobby-scenario-card>`;
  }

  private renderScenario() {
    const scenario = this.shownScenario();
    if (scenario !== null) {
      return html`<lobby-scenario-card
        class="block mb-10"
        .scenario=${scenario}
        .onClear=${
          // Players joined a listed lobby under its scenario, so it stays
          // (the server refuses changes too).
          this.publiclyListed
            ? undefined
            : () => {
                this.setPendingScenario(null);
                this.eventBus?.emit(new SendSetLobbyScenarioEvent(null));
              }
        }
      ></lobby-scenario-card>`;
    }
    // A listed lobby's scenario is frozen with its other settings.
    if (!this.scenarioAllowed || this.publiclyListed || this.kingOfTheHill)
      return nothing;
    return html`<scenario-picker-panel
      class="block mb-10"
      lobby
      @choose-scenario=${this.chooseScenario}
      @open-scenario-browser=${this.openBrowser}
    ></scenario-picker-panel>`;
  }

  // The server refuses a scenario without a word back (it only logs the
  // rejected intent), so what it would refuse is checked here first.
  private chooseScenario = (e: CustomEvent<DownloadedScenario>) =>
    this.applyScenario(e.detail);

  private applyScenario(download: DownloadedScenario): void {
    const { id, version, bundle, nations } = download;
    if (
      this.gameMode === GameMode.Team ||
      this.lobbyGameMode === GameMode.Team
    ) {
      showToast(translateText("scenario_picker.lobby_team_mode"), "red");
      return;
    }
    // The lobby seats one player per nation and needs two to start.
    if (nations.length < 2) {
      showToast(translateText("scenario_picker.lobby_too_few_nations"), "red");
      return;
    }
    const players = this.seatedPlayerCount();
    if (players > nations.length) {
      showToast(
        translateText("scenario_picker.lobby_too_many_players", {
          nations: nations.length,
          players,
        }),
        "red",
      );
      return;
    }
    const ref = { id, version, hash: bundle.header.hash };
    this.clearCustomMap();
    rememberLobbyScenario(ref, bundle);
    this.setPendingScenario(ref);
    this.scenarioSeats = nations.length;
    const { playerTeams } = bundle.header;
    this.eventBus?.emit(
      new SendSetLobbyScenarioEvent({
        ...ref,
        nations: nations.map((n) => n.id),
        // The server deals the seats evenly across a team scenario's teams.
        ...(playerTeams !== undefined
          ? { playerTeams, teams: nations.map((n) => n.team!) }
          : {}),
      }),
    );
    this.querySelector("scenario-picker-panel")?.reset();
  }

  private async handleSelectRandomMap() {
    this.clearCustomMap();
    const pick = this.customMapPicks;
    this.useRandomMap = true;
    this.selectedMap = this.kingOfTheHill
      ? rollKingOfTheHillMap(Math.random())
      : getRandomMapType();
    await this.loadNationCount();
    void this.putGameConfig(pick);
  }

  private handleConfigRandomMapSelected = () => {
    void this.handleSelectRandomMap();
  };

  private async handleMapSelection(value: GameMapType) {
    this.clearCustomMap();
    const pick = this.customMapPicks;
    this.selectedMap = value;
    this.useRandomMap = false;
    await this.loadNationCount();
    void this.putGameConfig(pick);
  }

  private handleConfigMapSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ map: GameMapType }>;
    void this.handleMapSelection(customEvent.detail.map);
  };

  private async handleDifficultySelection(value: Difficulty) {
    this.selectedDifficulty = value;
    void this.putGameConfig();
  }

  private handleConfigDifficultySelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ difficulty: Difficulty }>;
    void this.handleDifficultySelection(customEvent.detail.difficulty);
  };

  private handleConfigDoomsdayClockSpeedSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ speed: DoomsdayClockSpeed }>;
    this.doomsdayClockSpeed = customEvent.detail.speed;
    void this.putGameConfig();
  };

  private handleConfigGameModeSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ mode: GameMode }>;
    void this.handleGameModeSelection(customEvent.detail.mode);
  };

  private handleConfigTeamCountSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ count: TeamCountConfig }>;
    void this.handleTeamCountSelection(customEvent.detail.count);
  };

  private handleConfigOptionToggleChanged = (e: Event) => {
    const customEvent = e as CustomEvent<{
      labelKey: string;
      checked: boolean;
    }>;
    const { labelKey, checked } = customEvent.detail;

    switch (labelKey) {
      case "game_settings.instant_build":
        this.handleInstantBuildChange(checked);
        break;
      case "game_settings.random_spawn":
        this.handleRandomSpawnChange(checked);
        break;
      case "host_modal.donate_gold":
        this.handleDonateGoldChange(checked);
        break;
      case "host_modal.donate_troops":
        this.handleDonateTroopsChange(checked);
        break;
      case "game_settings.infinite_gold":
        this.handleInfiniteGoldChange(checked);
        break;
      case "game_settings.infinite_troops":
        this.handleInfiniteTroopsChange(checked);
        break;
      case "game_settings.compact_map":
        this.handleCompactMapChange(checked);
        break;
      case "host_modal.anonymous_players":
        this.anonymizeNames = checked;
        void this.putGameConfig();
        break;
      case "king_of_the_hill.name":
        if (checked && this.waterNukes) {
          showToast(
            translateText("king_of_the_hill.water_nukes_blocked"),
            "red",
          );
          return;
        }
        if (
          checked &&
          this.gameMode === GameMode.Team &&
          this.teamCount === HumansVsNations
        ) {
          showToast(
            translateText("king_of_the_hill.humans_vs_nations_blocked"),
            "red",
          );
          return;
        }
        this.kothLoadedFor = this.lobbyId;
        this.kingOfTheHill = checked;
        this.throneNations = "default";
        if (!checked) {
          void this.handleMapSelection(GameMapType.World);
          return;
        }
        if (
          this.shownCustomMap() !== null ||
          this.customMapPick !== null ||
          !isKingOfTheHillMap(this.selectedMap)
        ) {
          void this.handleMapSelection(KING_OF_THE_HILL_MAPS[0]);
          return;
        }
        void this.handleMapSelection(this.selectedMap);
        break;
      case "host_modal.disable_clan_tags":
        this.disableClanTags = checked;
        this.disableClanTagsLoadedFor = this.lobbyId || null;
        this.gameModeLoadedFor = this.lobbyId || null;
        void this.putGameConfig();
        break;
      case "game_settings.water_nukes":
        if (checked && this.kingOfTheHill) {
          showToast(
            translateText("king_of_the_hill.water_nukes_blocked"),
            "red",
          );
          return;
        }
        this.waterNukes = checked;
        void this.putGameConfig();
        break;
      case "game_settings.doomsday_clock":
        this.doomsdayClock = checked;
        void this.putGameConfig();
        break;
      case "host_modal.host_cheats":
        this.hostCheatsEnabled = checked;
        void this.putGameConfig();
        break;
      case "host_modal.crowd_control":
        this.crowdControl = checked;
        void this.putGameConfig();
        break;
      default:
        break;
    }
  };

  private handleConfigHostCheatToggleChanged = (e: Event) => {
    const customEvent = e as CustomEvent<{
      labelKey: string;
      checked: boolean;
    }>;
    const { labelKey, checked } = customEvent.detail;

    switch (labelKey) {
      case "game_settings.infinite_gold":
        this.hostCheatInfiniteGold = checked;
        void this.putGameConfig();
        break;
      case "game_settings.infinite_troops":
        this.hostCheatInfiniteTroops = checked;
        void this.putGameConfig();
        break;
      default:
        break;
    }
  };

  private handleConfigUnitToggleChanged = (e: Event) => {
    const customEvent = e as CustomEvent<{ unit: UnitType; checked: boolean }>;
    const { unit, checked } = customEvent.detail;
    this.disabledUnits = getUpdatedDisabledUnits(
      this.disabledUnits,
      unit,
      checked,
    );
    void this.putGameConfig();
  };

  // Modified to include debouncing
  private handleBotsChange = (e: Event) => {
    const customEvent = e as CustomEvent<{ value: number }>;
    const value = customEvent.detail.value;
    if (isNaN(value) || value < 0 || value > MAX_BOTS) {
      return;
    }

    // Update the display value immediately
    this.bots = value;

    // Clear any existing timer
    if (this.botsUpdateTimer !== null) {
      clearTimeout(this.botsUpdateTimer);
    }

    // Set a new timer to call putGameConfig after 300ms of inactivity
    this.botsUpdateTimer = window.setTimeout(() => {
      void this.putGameConfig();
      this.botsUpdateTimer = null;
    }, 300);
  };

  private handleInstantBuildChange = (val: boolean) => {
    this.instantBuild = val;
    void this.putGameConfig();
  };

  private handleMaxTimerToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.maxTimer = checked;
    this.maxTimerValue = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleWinThresholdToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.winThreshold = checked;
    this.winThresholdValue = toOptionalNumber(value);
    this.winThresholdLoadedFor = this.lobbyId;
    void this.putGameConfig();
  };

  private handleWinThresholdValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E"]);
  };

  private handleWinThresholdValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedFloatFromInput(input, { min: 10, max: 99.9 });
    this.winThresholdLoadedFor = this.lobbyId;

    if (value === undefined) {
      this.winThresholdValue = undefined;
      input.value = "";
    } else {
      // One decimal at most, matching the tenths the server stores.
      this.winThresholdValue = Math.round(value * 10) / 10;
    }
    void this.putGameConfig();
  };

  private handleOvertimeToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.overtime = checked;
    this.overtimeStartMinutes = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleOvertimeMinutesKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e"]);
  };

  private handleOvertimeMinutesInput = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, {
      min: 1,
      max: 120,
      stripPattern: /[e+-]/gi,
    });
    if (value === undefined) {
      return;
    }
    this.overtimeStartMinutes = value;
    void this.putGameConfig();
  };

  private handleSpawnImmunityToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.spawnImmunity = checked;
    this.spawnImmunityDurationMinutes = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleGoldMultiplierToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.goldMultiplier = checked;
    this.goldMultiplierValue = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleStartingGoldToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.startingGold = checked;
    this.startingGoldValue = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleSpawnImmunityDurationKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E"]);
  };

  private handleSpawnImmunityDurationInput = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, { min: 0, max: 120 });
    if (value === undefined) {
      return;
    }
    this.spawnImmunityDurationMinutes = value;
    void this.putGameConfig();
  };

  private handleCustomAlliancesToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.customAlliances = checked;
    this.customAllianceMinutes = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleCustomAllianceMinutesKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E"]);
  };

  private handleCustomAllianceMinutesInput = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, { min: 0, max: 15 });
    if (value === undefined) {
      return;
    }
    this.customAllianceMinutes = value;
    void this.putGameConfig();
  };

  private handleGoldMultiplierValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["+", "-", "e", "E"]);
  };

  private handleGoldMultiplierValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedFloatFromInput(input, { min: 0.1, max: 1000 });

    if (value === undefined) {
      this.goldMultiplierValue = undefined;
      input.value = "";
    } else {
      this.goldMultiplierValue = value;
    }
    void this.putGameConfig();
  };

  private handleStartingGoldValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E"]);
  };

  private handleStartingGoldValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedFloatFromInput(input, {
      min: 0.1,
      max: 1000,
    });

    if (value === undefined) {
      this.startingGoldValue = undefined;
      input.value = "";
    } else {
      this.startingGoldValue = value;
    }
    void this.putGameConfig();
  };

  private handleHostCheatGoldMultiplierToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.hostCheatGoldMultiplier = checked;
    this.hostCheatGoldMultiplierValue = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleHostCheatGoldMultiplierValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["+", "-", "e", "E"]);
  };

  private handleHostCheatGoldMultiplierValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedFloatFromInput(input, { min: 0.1, max: 1000 });

    if (value === undefined) {
      this.hostCheatGoldMultiplierValue = undefined;
      input.value = "";
    } else {
      this.hostCheatGoldMultiplierValue = value;
    }
    void this.putGameConfig();
  };

  private handleHostCheatStartingGoldToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.hostCheatStartingGold = checked;
    this.hostCheatStartingGoldValue = toOptionalNumber(value);
    void this.putGameConfig();
  };

  private handleHostCheatStartingGoldValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E"]);
  };

  private handleHostCheatStartingGoldValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedFloatFromInput(input, {
      min: 0.1,
      max: 1000,
    });

    if (value === undefined) {
      this.hostCheatStartingGoldValue = undefined;
      input.value = "";
    } else {
      this.hostCheatStartingGoldValue = value;
    }
    void this.putGameConfig();
  };

  private handleRandomSpawnChange = (val: boolean) => {
    this.randomSpawn = val;
    if (this.kingOfTheHill) this.updateThroneNationDefault();
    void this.putGameConfig();
  };

  private handleInfiniteGoldChange = (val: boolean) => {
    this.infiniteGold = val;
    void this.putGameConfig();
  };

  private handleDonateGoldChange = (val: boolean) => {
    this.donateGold = val;
    void this.putGameConfig();
  };

  private handleInfiniteTroopsChange = (val: boolean) => {
    this.infiniteTroops = val;
    void this.putGameConfig();
  };

  private handleCompactMapChange = (val: boolean) => {
    this.compactMap = val;
    this.bots = getBotsForCompactMap(this.bots, val);
    if (this.kingOfTheHill) {
      this.updateThroneNationDefault();
    } else {
      this.nations = getNationsForCompactMap(
        this.nations,
        this.defaultNationCount,
        val,
      );
    }
    void this.putGameConfig();
  };

  private handleDonateTroopsChange = (val: boolean) => {
    this.donateTroops = val;
    void this.putGameConfig();
  };

  private handleMaxTimerValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e"]);
  };

  private handleMaxTimerValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, {
      min: 1,
      max: 120,
      stripPattern: /[e+-]/gi,
    });

    if (value === undefined) {
      return;
    }
    this.maxTimerValue = value;
    void this.putGameConfig();
  };

  private handlePlayerLimitToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.playerLimit = checked;
    this.playerLimitValue = toOptionalNumber(value);
    this.markPlayerLimitSettled();
    void this.putGameConfig();
  };

  private handlePlayerLimitValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E", "."]);
  };

  private handlePlayerLimitValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, { min: 2, max: 1000 });
    if (value === undefined) {
      return;
    }
    this.playerLimitValue = value;
    this.markPlayerLimitSettled();
    void this.putGameConfig();
  };

  // The host's own edit is what the card should show from now on: a lobby
  // info still carrying the old cap must not replace it.
  private markPlayerLimitSettled() {
    this.playerLimitLoadedFor = this.lobbyId;
  }

  // Players holding a seat. Spectators take none, matching the server's
  // listing check.
  private seatedPlayerCount(): number {
    return this.clients.filter((c) => c.spectator !== true).length;
  }

  private handleStartDelayValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e", "E", "."]);
  };

  private handleStartDelayValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, {
      min: 0,
      max: 600,
    });

    if (value === undefined) {
      this.startDelayValue = undefined;
      input.value = "";
    } else {
      this.startDelayValue = value;
    }
    void this.putGameConfig();
  };

  private handleNationsChange = (e: Event) => {
    const customEvent = e as CustomEvent<{ value: number }>;
    const value = customEvent.detail.value;
    if (isNaN(value) || value < 0 || value > 400) {
      return;
    }
    this.nations = value;
    if (this.kingOfTheHill) {
      this.throneNations = sliderToNationsConfig(
        value,
        this.defaultNationCount,
      );
    }

    if (this.nationsUpdateTimer !== null) {
      clearTimeout(this.nationsUpdateTimer);
    }
    this.nationsUpdateTimer = window.setTimeout(() => {
      void this.putGameConfig();
      this.nationsUpdateTimer = null;
    }, 300);
  };

  private async handleGameModeSelection(value: GameMode) {
    if (
      this.kingOfTheHill &&
      value === GameMode.Team &&
      this.teamCount === HumansVsNations
    ) {
      showToast(
        translateText("king_of_the_hill.humans_vs_nations_blocked"),
        "red",
      );
      return;
    }
    this.gameMode = value;
    this.lobbyGameMode = value;
    this.gameModeLoadedFor = this.lobbyId || null;
    if (this.gameMode === GameMode.Team) {
      this.donateGold = true;
      this.donateTroops = true;
    } else {
      this.donateGold = false;
      this.donateTroops = false;
    }
    void this.putGameConfig();
  }

  private async handleTeamCountSelection(value: TeamCountConfig) {
    if (this.kingOfTheHill && value === HumansVsNations) {
      showToast(
        translateText("king_of_the_hill.humans_vs_nations_blocked"),
        "red",
      );
      return;
    }
    this.teamCount = value;
    void this.putGameConfig();
  }

  private handleWhitelistToggle = (checked: boolean) => {
    this.whitelistEnabled = checked;
    void this.putGameConfig();
  };

  // Server-authoritative: it re-verifies the subscription and enforces the
  // listing limits, so a failed request reverts the toggle.
  private async handlePublicListingToggle(
    checked: boolean,
    options?: ListLobbyOptions,
  ) {
    this.listingRequestInFlight = true;
    const wasListed = this.publiclyListed;
    this.publiclyListed = checked;
    const result = await setLobbyListed(this.lobbyId, checked, options);
    if (result.ok) {
      this.publiclyListed = result.listed;
      // Listing replaces the player limit with the dialog's cap (the server
      // applies it only on the unlisted -> listed transition); mirror it so
      // the card is right if the host later unlists.
      if (!wasListed && result.listed && options?.maxPlayers !== undefined) {
        this.playerLimit = true;
        this.playerLimitValue = options.maxPlayers;
      }
    } else {
      this.publiclyListed = !checked;
      this.showListingError(result.error);
    }
    this.listingRequestInFlight = false;
  }

  private showListingError(serverError?: string) {
    let key = "private_lobby.listing_failed";
    if (serverError === "subscription_required") {
      key = "private_lobby.listing_requires_subscription";
    } else if (serverError === "listing_limit_reached") {
      key = "private_lobby.listing_limit_reached";
    } else if (serverError === "listing_whitelist_enabled") {
      key = "private_lobby.listing_whitelist_enabled";
    } else if (serverError === "listing_host_cheats_enabled") {
      key = "private_lobby.listing_host_cheats_enabled";
    } else if (serverError === "listing_crowd_control_enabled") {
      key = "private_lobby.listing_crowd_control_enabled";
    } else if (serverError === "listing_full") {
      key = "private_lobby.listing_full";
    } else if (serverError === "listing_max_players_too_low") {
      key = "private_lobby.listing_max_players_too_low";
    } else if (serverError === "listing_max_players_too_high") {
      key = "private_lobby.listing_max_players_too_high";
    }
    showToast(translateText(key), "red", 3000);
  }

  private handleAllowedPublicIdsChange = (e: Event) => {
    this.allowedPublicIds = (e.target as HTMLInputElement).value;
    void this.putGameConfig();
  };

  // Comma/space/newline-separated publicIds, capped at the 200 the schema
  // allows so a large paste can't make the config update fail validation.
  // Undefined when empty (no allowlist).
  private parseAllowedPublicIds(): string[] | undefined {
    const ids = this.allowedPublicIds
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 200);
    return ids.length > 0 ? ids : undefined;
  }

  private exportPresetConfig(): LobbyPresetConfig {
    return {
      gameMap: this.selectedMap,
      useRandomMap: this.useRandomMap,
      compactMap: this.compactMap,
      difficulty: this.selectedDifficulty,
      gameMode: this.gameMode,
      teamCount: this.teamCount,
      bots: this.bots,
      nations: this.nationsSetting,
      infiniteGold: this.infiniteGold,
      donateGold: this.donateGold,
      infiniteTroops: this.infiniteTroops,
      donateTroops: this.donateTroops,
      instantBuild: this.instantBuild,
      randomSpawn: this.randomSpawn,
      maxTimer: this.maxTimer,
      maxTimerValue: this.maxTimerValue,
      disabledUnits: [...this.disabledUnits],
      goldMultiplier: this.goldMultiplier,
      goldMultiplierValue: this.goldMultiplierValue,
      startingGold: this.startingGold,
      startingGoldValue: this.startingGoldValue,
      customAlliances: this.customAlliances,
      customAllianceMinutes: this.customAllianceMinutes,
      kingOfTheHill: this.kingOfTheHill,
      waterNukes: this.waterNukes,
      doomsdayClock: this.doomsdayClock,
      doomsdayClockSpeed: this.doomsdayClockSpeed,
      overtime: this.overtime,
      overtimeStartMinutes: this.overtimeStartMinutes,
      spawnImmunity: this.spawnImmunity,
      spawnImmunityDurationMinutes: this.spawnImmunityDurationMinutes,
      playerLimit: this.playerLimit,
      playerLimitValue: this.playerLimitValue,
      startDelayValue: this.startDelayValue,
      anonymizeNames: this.anonymizeNames,
      disableClanTags: this.disableClanTags,
      whitelistEnabled: this.whitelistEnabled,
      allowedPublicIds: this.allowedPublicIds,
      hostCheatsEnabled: this.hostCheatsEnabled,
      hostCheatInfiniteGold: this.hostCheatInfiniteGold,
      hostCheatInfiniteTroops: this.hostCheatInfiniteTroops,
      hostCheatGoldMultiplier: this.hostCheatGoldMultiplier,
      hostCheatGoldMultiplierValue: this.hostCheatGoldMultiplierValue,
      hostCheatStartingGold: this.hostCheatStartingGold,
      hostCheatStartingGoldValue: this.hostCheatStartingGoldValue,
    };
  }

  private async importPresetConfig(config: LobbyPresetConfig) {
    this.clearCustomMap();
    const pick = this.customMapPicks;
    this.kothLoadedFor = this.lobbyId;
    this.useRandomMap = config.useRandomMap ?? false;
    this.kingOfTheHill = config.kingOfTheHill ?? false;
    this.throneNations =
      config.nations === 0 ? "disabled" : (config.nations ?? "default");
    this.selectedMap = config.gameMap;
    if (this.useRandomMap) {
      this.selectedMap = this.kingOfTheHill
        ? rollKingOfTheHillMap(Math.random())
        : getRandomMapType();
    } else if (this.kingOfTheHill && !isKingOfTheHillMap(this.selectedMap)) {
      this.selectedMap = KING_OF_THE_HILL_MAPS[0];
    }
    this.compactMap = config.compactMap ?? false;
    this.selectedDifficulty = config.difficulty;
    this.gameMode = config.gameMode;
    this.lobbyGameMode = config.gameMode;
    this.gameModeLoadedFor = this.lobbyId;
    this.teamCount = config.teamCount;
    this.bots = config.bots;
    const isTeam = config.gameMode === GameMode.Team;
    this.infiniteGold = config.infiniteGold ?? false;
    this.donateGold = config.donateGold ?? isTeam;
    this.infiniteTroops = config.infiniteTroops ?? false;
    this.donateTroops = config.donateTroops ?? isTeam;
    this.instantBuild = config.instantBuild ?? false;
    this.randomSpawn = config.randomSpawn ?? false;
    this.maxTimer = config.maxTimer ?? false;
    this.maxTimerValue = config.maxTimerValue;
    this.disabledUnits = config.disabledUnits ? [...config.disabledUnits] : [];
    this.goldMultiplier = config.goldMultiplier ?? false;
    this.goldMultiplierValue = config.goldMultiplierValue;
    this.startingGold = config.startingGold ?? false;
    this.startingGoldValue = config.startingGoldValue;
    this.customAlliances = config.customAlliances ?? false;
    this.customAllianceMinutes = config.customAllianceMinutes;
    this.waterNukes = config.waterNukes ?? false;
    this.doomsdayClock = config.doomsdayClock ?? false;
    this.doomsdayClockSpeed = config.doomsdayClockSpeed ?? "normal";
    this.overtime = config.overtime ?? false;
    this.overtimeStartMinutes = config.overtimeStartMinutes;

    if (config.spawnImmunity !== undefined) {
      this.spawnImmunity = config.spawnImmunity;
    }
    if (config.spawnImmunityDurationMinutes !== undefined) {
      this.spawnImmunityDurationMinutes = config.spawnImmunityDurationMinutes;
    }
    if (config.playerLimit !== undefined) {
      this.playerLimit = config.playerLimit;
      this.markPlayerLimitSettled();
    }
    if (config.playerLimitValue !== undefined) {
      this.playerLimitValue = config.playerLimitValue;
    }
    if (config.startDelayValue !== undefined) {
      this.startDelayValue = config.startDelayValue;
    }
    if (config.anonymizeNames !== undefined) {
      this.anonymizeNames = config.anonymizeNames;
    }
    if (config.disableClanTags !== undefined) {
      this.disableClanTags = config.disableClanTags;
      this.disableClanTagsLoadedFor = this.lobbyId || null;
    }
    if (config.whitelistEnabled !== undefined) {
      this.whitelistEnabled = config.whitelistEnabled;
    }
    if (config.allowedPublicIds !== undefined) {
      this.allowedPublicIds = config.allowedPublicIds;
    }
    if (config.hostCheatsEnabled !== undefined) {
      this.hostCheatsEnabled = config.hostCheatsEnabled;
    }
    if (config.hostCheatInfiniteGold !== undefined) {
      this.hostCheatInfiniteGold = config.hostCheatInfiniteGold;
    }
    if (config.hostCheatInfiniteTroops !== undefined) {
      this.hostCheatInfiniteTroops = config.hostCheatInfiniteTroops;
    }
    if (config.hostCheatGoldMultiplier !== undefined) {
      this.hostCheatGoldMultiplier = config.hostCheatGoldMultiplier;
    }
    if (config.hostCheatGoldMultiplierValue !== undefined) {
      this.hostCheatGoldMultiplierValue = config.hostCheatGoldMultiplierValue;
    }
    if (config.hostCheatStartingGold !== undefined) {
      this.hostCheatStartingGold = config.hostCheatStartingGold;
    }
    if (config.hostCheatStartingGoldValue !== undefined) {
      this.hostCheatStartingGoldValue = config.hostCheatStartingGoldValue;
    }

    await this.loadNationCount();
    if (!this.kingOfTheHill && config.nations !== undefined) {
      this.nations = nationsConfigToSlider(
        config.nations,
        this.defaultNationCount,
      );
    }
    // Re-assert preset mode in case a lobby_info frame arrived during loadNationCount().
    this.lobbyGameMode = config.gameMode;
    await this.putGameConfig(pick);
  }

  private handlePresetSelect = (e: CustomEvent<string>) => {
    this.selectedPresetName = e.detail;
  };

  private handlePresetLoad = async (e: CustomEvent<string>) => {
    if (this.publiclyListed) return;
    const name = e.detail;
    const preset = this.lobbyPresets.find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    if (!preset) return;
    await this.importPresetConfig(preset.config);
    this.selectedPresetName = preset.name;
    showToast(translateText("lobby_config.preset.loaded"), "green");
  };

  private handlePresetSave = (e: CustomEvent<string>) => {
    // As in the Solo modal: a preset names a stock map.
    if (this.shownCustomMap() !== null) {
      showToast(translateText("lobby_config.preset.no_custom_map"), "red");
      return;
    }
    const name = e.detail;
    const config = this.exportPresetConfig();
    const updated = saveLobbyPreset(name, config, this.userSettings);
    if (!updated) {
      showToast(translateText("lobby_config.preset.save_failed"), "red");
      return;
    }
    this.lobbyPresets = updated;
    const saved = updated.find(
      (p) => p.name.toLowerCase() === name.trim().toLowerCase(),
    );
    this.selectedPresetName = saved ? saved.name : name.trim();
    showToast(translateText("lobby_config.preset.saved"), "green");
  };

  private handlePresetDelete = (e: CustomEvent<string>) => {
    const name = e.detail;
    const updated = deleteLobbyPreset(name, this.userSettings);
    if (!updated) {
      showToast(translateText("lobby_config.preset.delete_failed"), "red");
      return;
    }
    this.lobbyPresets = updated;
    if (this.selectedPresetName.toLowerCase() === name.toLowerCase()) {
      this.selectedPresetName = "";
    }
    showToast(translateText("lobby_config.preset.deleted"), "green");
  };

  // `stockPick`: the host picked the stock map (or a preset with one) at
  // that customMapPicks count. It goes even if lobby info still has a custom
  // map, unless another map was chosen since. Otherwise a custom map on the
  // lobby keeps it, as a stock map would replace it.
  private async putGameConfig(stockPick?: number) {
    const spawnImmunityTicks = this.spawnImmunityDurationMinutes
      ? this.spawnImmunityDurationMinutes * 60 * 10
      : 0;
    const url = await this.constructUrl();
    this.updateLobbyHistory(url);
    this.dispatchEvent(
      new CustomEvent("update-game-config", {
        detail: {
          config: {
            kingOfTheHill: this.kingOfTheHill,
            gameMap:
              stockPick === this.customMapPicks ||
              this.shownCustomMap() === null
                ? this.selectedMap
                : undefined,
            gameMapSize: this.compactMap
              ? GameMapSize.Compact
              : GameMapSize.Normal,
            difficulty: this.selectedDifficulty,
            bots: this.bots,
            infiniteGold: this.infiniteGold,
            donateGold: this.donateGold,
            infiniteTroops: this.infiniteTroops,
            donateTroops: this.donateTroops,
            instantBuild: this.instantBuild,
            randomSpawn: this.randomSpawn,
            crowdControl: this.crowdControl,
            gameMode: this.gameMode,
            disabledUnits: this.disabledUnits,
            spawnImmunityDuration: this.spawnImmunity
              ? spawnImmunityTicks
              : null,
            playerTeams: this.teamCount,
            nations: this.nationsSetting,
            maxTimerValue: this.maxTimer === true ? this.maxTimerValue : null,
            winThresholdTenths:
              this.winThreshold === true && this.winThresholdValue !== undefined
                ? Math.round(this.winThresholdValue * 10)
                : // null clears it; until the lobby's own value has loaded,
                  // leave it alone.
                  this.winThresholdLoadedFor === this.lobbyId
                  ? null
                  : undefined,
            // null lifts the cap; the server keeps players already seated.
            // Until the lobby's own cap has been read from lobby info, "off"
            // may just mean "not loaded yet", so leave the cap alone.
            maxPlayers:
              this.playerLimit === true && this.playerLimitValue !== undefined
                ? this.playerLimitValue
                : this.playerLimitLoadedFor === this.lobbyId
                  ? null
                  : undefined,
            startDelay: this.startDelayValue,
            goldMultiplier:
              this.goldMultiplier === true ? this.goldMultiplierValue : null,
            startingGold:
              this.startingGold === true && this.startingGoldValue !== undefined
                ? Math.round(this.startingGoldValue * 1_000_000)
                : null,
            customAllianceDuration: this.customAlliances
              ? (this.customAllianceMinutes ?? 0)
              : null,
            // Send {enabled:false} (not undefined) when off: undefined is dropped
            // by JSON.stringify, so the server's "!== undefined" merge would keep a
            // previously-enabled config and the toggle could never turn off.
            doomsdayClock: this.doomsdayClock
              ? { enabled: true, speed: this.doomsdayClockSpeed }
              : { enabled: false },
            // Same {enabled:false} rule as doomsdayClock above: undefined is
            // dropped by JSON.stringify, so the toggle could never turn off.
            overtime: this.overtime
              ? {
                  enabled: true,
                  startMinutes: this.overtimeStartMinutes ?? 30,
                }
              : { enabled: false },
            anonymizeNames: this.anonymizeNames,
            disableClanTags:
              (this.lobbyGameMode ?? this.gameMode) === GameMode.Team
                ? this.disableClanTags
                : false,
            nameReveals: this.nameReveals,
            allowedPublicIds: this.whitelistEnabled
              ? (this.parseAllowedPublicIds() ?? [])
              : [],
            waterNukes: this.waterNukes ? true : null,
            hostCheats: this.hostCheatsEnabled
              ? {
                  infiniteGold: this.hostCheatInfiniteGold || undefined,
                  infiniteTroops: this.hostCheatInfiniteTroops || undefined,
                  goldMultiplier:
                    this.hostCheatGoldMultiplier === true
                      ? this.hostCheatGoldMultiplierValue
                      : null,
                  startingGold:
                    this.hostCheatStartingGold === true &&
                    this.hostCheatStartingGoldValue !== undefined
                      ? Math.round(this.hostCheatStartingGoldValue * 1_000_000)
                      : null,
                }
              : undefined,
          } satisfies GameConfigPatch,
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private toggleNameReveal(clientID: string) {
    this.nameReveals = this.nameReveals.includes(clientID)
      ? this.nameReveals.filter((c) => c !== clientID)
      : [...this.nameReveals, clientID];
    void this.putGameConfig();
  }

  private async toggleGameStartTimer() {
    await this.putGameConfig();
    console.log(
      `Starting private game with map: ${GameMapType[this.selectedMap as keyof typeof GameMapType]} ${this.useRandomMap ? " (Randomly selected)" : ""}`,
    );

    // If the modal closes as part of starting the game, do not leave the lobby
    this.leaveLobbyOnClose = false;

    this.dispatchEvent(
      new CustomEvent("toggle_game_start_timer", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private kickPlayer(clientID: string) {
    this.dispatchEvent(
      new CustomEvent("kick-player", {
        detail: { target: clientID },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private get nationsSetting(): GameConfig["nations"] {
    return this.kingOfTheHill
      ? this.throneNations
      : sliderToNationsConfig(this.nations, this.defaultNationCount);
  }

  private updateThroneNationDefault() {
    const map = maps.find(({ type }) => type === this.selectedMap);
    this.defaultNationCount = nationCountForGame(
      {
        nations: "default",
        kingOfTheHill: true,
        gameType: GameType.Private,
        gameMode: this.gameMode,
        gameMap: this.selectedMap,
        gameMapSize: this.compactMap ? GameMapSize.Compact : GameMapSize.Normal,
        randomSpawn: this.randomSpawn,
      },
      map?.defaultNationCount ?? 0,
      0,
    );
    this.nations = nationsConfigToSlider(
      this.throneNations,
      this.defaultNationCount,
    );
  }

  private async loadNationCount() {
    if (this.kingOfTheHill) {
      this.updateThroneNationDefault();
      return;
    }
    const currentMap = this.selectedMap;
    const pick = this.customMapPicks;
    try {
      const mapData = this.mapLoader.getMapData(currentMap);
      const manifest = await mapData.manifest();
      // Only update if no other map was chosen meanwhile. A custom map pick
      // leaves selectedMap alone and brings its own counts.
      if (
        !this.kingOfTheHill &&
        this.selectedMap === currentMap &&
        pick === this.customMapPicks
      ) {
        this.defaultNationCount = manifest.nations.length;
        this.nations = this.compactMap
          ? Math.max(0, Math.floor(manifest.nations.length * 0.25))
          : manifest.nations.length;
      }
    } catch (error) {
      console.warn("Failed to load nation count", error);
      // Leave existing values unchanged so the UI stays consistent
    }
  }
}
