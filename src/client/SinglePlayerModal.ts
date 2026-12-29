import {
  CustomGameMap,
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  listedMaps,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import type { SnapshotHeader } from "@openfront/engine-api/game/SnapshotHeader";
import { MAX_BOTS, TeamCountConfig } from "@openfront/engine-api/Schemas";
import { DoomsdayClockSpeed } from "@openfront/engine-lib/game/DoomsdayClock";
import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  generateID,
  generateSingleplayerGameID,
} from "@openfront/shared/SharedUtil";
import { PlayerCosmetics } from "@openfront/shared/WireSchemas";
import { html, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { showToast, translateText } from "../client/Utils";
import { responseHasLinkedIdentity } from "./AccountIdentity";
import "./components/baseComponents/Button";
import "./components/baseComponents/Modal";
import { BaseModal } from "./components/BaseModal";
import "./components/GameConfigSettings";
import type { GameConfigSettings } from "./components/GameConfigSettings";
import "./components/LobbyPresetControls";
import { MEDAL_ORDER, medalIcon } from "./components/map/Medals";
import {
  type LoadSavedGameDetail,
  savedGameIdFrom,
} from "./components/SavedGamesPanel";
import "./components/ToggleInputCard";
import { modalHeader } from "./components/ui/ModalHeader";
import { getPlayerCosmetics, prewarmCosmetics } from "./Cosmetics";
import { crowdControl } from "./crowdcontrol/CrowdControlService";
import { gamePortal } from "./GamePortal";
import { GameStartingModal } from "./GameStartingModal";
import { showInGameAlert } from "./InGameModal";
import { whenModalLoaded } from "./LazyModals";
import { on, whileConnected } from "./Lifecycle";
import {
  deleteLobbyPreset,
  LobbyPreset,
  LobbyPresetConfig,
  saveLobbyPreset,
} from "./LobbyPresets";
import { JoinLobbyEvent } from "./Main";
import { fallbackPlayerName, ResolvedPlayerName } from "./PlayerName";
import { downloadSavedGame } from "./SavedGamesApi";
import { type BrowserPick, browserPickFrom } from "./scenario/BrowserPick";
import "./scenario/CustomMapList";
import type { CustomMapPick } from "./scenario/CustomMapList";
import {
  type ScenarioBundle,
  ScenarioBundleError,
  useScenarioMap,
} from "./scenario/ScenarioBundle";
import {
  type CustomMapEntry,
  downloadPlayableMap,
  scenarioPickerAllowed,
  scenarioPlayErrorKey,
} from "./scenario/ScenarioPicker";
import "./scenario/ScenarioPickerPanel";
import type { ScenarioSelection } from "./scenario/ScenarioPickerPanel";
import { lastUserMeResponse } from "./UserMeBroadcast";
import { UsernameInput } from "./UsernameInput";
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

import { terrainMapFileLoader } from "./TerrainMapFileLoader";
import { openSignIn } from "./tracking/LoginTracking";

/**
 * Ceiling on how long a Start Game click will wait for the player's name and
 * cosmetics before starting on defaults.
 *
 * A backstop for a wait that never settles, but not only that: the bounds
 * beneath it chain rather than sit in parallel — getPlayerCosmetics reaches
 * getUserMe, which awaits userAuth's 10s-bounded /auth/refresh before issuing
 * its own 10s-bounded /users/@me — so a genuinely slow leg can exceed this and
 * be pre-empted. That is accepted: the cost is one single-player game on
 * default cosmetics, against a Start button that would otherwise sit at
 * "Starting…" for however long the chain takes. prewarmCosmetics() spends
 * that time while the player is still choosing, which is what keeps the case
 * rare rather than routine.
 */
export const START_PREPARE_DEADLINE_MS = 15_000;

/**
 * Ceiling on the portal midgame ad, deliberately far above
 * START_PREPARE_DEADLINE_MS: an ad creative routinely runs 15-30s and it has
 * to gate the start, because dispatching behind one puts gameplay — spawn
 * selection included — under a still-visible overlay. This exists only for an
 * SDK that never calls adFinished or adError at all. Off a portal,
 * requestMidgameAd() resolves immediately and none of this is reached.
 */
export const MIDGAME_AD_DEADLINE_MS = 60_000;

/**
 * `work`, or `onDeadline()` if it has not settled within `ms`. The timer is
 * always cleared, so the fast path costs nothing.
 */
function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  onDeadline: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onDeadline()), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** A saved game that can't be started, with the message that says why. */
class SavedGameLoadError extends Error {
  constructor(readonly messageKey: string) {
    super(messageKey);
  }
}

/** What a start has to wait for before it can dispatch join-lobby. */
type StartPreparation = {
  resolvedName: ResolvedPlayerName;
  cosmetics: PlayerCosmetics;
};

const TUTORIAL_DISABLED_UNITS: UnitType[] = [
  UnitType.City,
  UnitType.DefensePost,
  UnitType.Factory,
  UnitType.SAMLauncher,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
];

const DEFAULT_OPTIONS = {
  selectedMap: GameMapType.World,
  selectedDifficulty: Difficulty.Easy,
  bots: 400,
  infiniteGold: false,
  infiniteTroops: false,
  compactMap: false,
  maxTimer: false,
  maxTimerValue: undefined as number | undefined,
  instantBuild: false,
  randomSpawn: false,
  crowdControl: false,
  useRandomMap: false,
  gameMode: GameMode.FFA,
  teamCount: 2 as TeamCountConfig,
  goldMultiplier: false,
  goldMultiplierValue: undefined as number | undefined,
  startingGold: false,
  startingGoldValue: undefined as number | undefined,
  disabledUnits: [] as UnitType[],
  customAlliances: false,
  customAllianceMinutes: undefined as number | undefined,
  waterNukes: false,
  blitzkrieg: false,
  doomsdayClock: false,
  doomsdayClockSpeed: "normal" as DoomsdayClockSpeed,
  overtime: false,
  overtimeStartMinutes: undefined as number | undefined,
} as const;

// A map earns achievements only if it has nations to conquer — the same rule
// MapDisplay uses to decide whether to draw medals. Maps without nations (e.g.
// Baikal Nuke Wars) must be excluded from the medal totals. The complete set is
// cached for the page session and concurrent callers share the in-flight
// promise so we never fetch the manifests twice. A load that hits any fetch
// error resolves to null (not a partial set) and clears the shared promise, so
// a transient failure retries on the next call rather than locking in an
// undercount for the whole session.
let eligibleMapsCache: Set<GameMapType> | null = null;
let eligibleMapsPromise: Promise<Set<GameMapType> | null> | null = null;

async function loadAchievementEligibleMaps(): Promise<Set<GameMapType> | null> {
  if (eligibleMapsCache) return eligibleMapsCache;
  eligibleMapsPromise ??= (async () => {
    const eligible = new Set<GameMapType>();
    let hadFailure = false;
    await Promise.all(
      listedMaps.map(async (m) => {
        try {
          const manifest = await terrainMapFileLoader
            .getMapData(m.type)
            .manifest();
          if (manifest.nations.length > 0) {
            eligible.add(m.type);
          }
        } catch {
          // A missing manifest would undercount the total; remember the failure
          // so we don't cache this incomplete set below.
          hadFailure = true;
        }
      }),
    );
    if (hadFailure) {
      eligibleMapsPromise = null; // allow a later call to retry
      return null;
    }
    eligibleMapsCache = eligible;
    return eligible;
  })();
  return eligibleMapsPromise;
}

@customElement("single-player-modal")
export class SinglePlayerModal extends BaseModal {
  protected routerName = "single-player";

  @state() private selectedMap: GameMapType = DEFAULT_OPTIONS.selectedMap;
  @state() private selectedDifficulty: Difficulty =
    DEFAULT_OPTIONS.selectedDifficulty;
  @state() private nations: number = 0;
  @state() private defaultNationCount: number = 0;
  @state() private bots: number = DEFAULT_OPTIONS.bots;
  @state() private infiniteGold: boolean = DEFAULT_OPTIONS.infiniteGold;
  @state() private infiniteTroops: boolean = DEFAULT_OPTIONS.infiniteTroops;
  @state() private compactMap: boolean = DEFAULT_OPTIONS.compactMap;
  @state() private maxTimer: boolean = DEFAULT_OPTIONS.maxTimer;
  @state() private maxTimerValue: number | undefined =
    DEFAULT_OPTIONS.maxTimerValue;
  @state() private instantBuild: boolean = DEFAULT_OPTIONS.instantBuild;
  @state() private randomSpawn: boolean = DEFAULT_OPTIONS.randomSpawn;
  @state() private crowdControl: boolean = DEFAULT_OPTIONS.crowdControl;
  @state() private crowdControlConnected = crowdControl().isConnected();
  private stopWatchingCrowdControl: (() => void) | null = null;
  @state() private useRandomMap: boolean = DEFAULT_OPTIONS.useRandomMap;
  @state() private gameMode: GameMode = DEFAULT_OPTIONS.gameMode;
  @state() private teamCount: TeamCountConfig = DEFAULT_OPTIONS.teamCount;
  @state() private showAchievements: boolean = false;
  @state() private mapWins: Map<GameMapType, Set<Difficulty>> = new Map();
  // Maps that support achievements (have nations). null until loaded — the
  // medal overview shows a placeholder total meanwhile.
  @state() private eligibleMaps: Set<GameMapType> | null = null;
  @state() private userMeResponse: UserMeResponse | false = false;
  @state() private goldMultiplier: boolean = DEFAULT_OPTIONS.goldMultiplier;
  @state() private goldMultiplierValue: number | undefined =
    DEFAULT_OPTIONS.goldMultiplierValue;
  @state() private startingGold: boolean = DEFAULT_OPTIONS.startingGold;
  @state() private startingGoldValue: number | undefined =
    DEFAULT_OPTIONS.startingGoldValue;

  @state() private disabledUnits: UnitType[] = [
    ...DEFAULT_OPTIONS.disabledUnits,
  ];
  @state() private customAlliances: boolean = DEFAULT_OPTIONS.customAlliances;
  @state() private customAllianceMinutes: number | undefined =
    DEFAULT_OPTIONS.customAllianceMinutes;
  @state() private waterNukes: boolean = DEFAULT_OPTIONS.waterNukes;
  @state() private blitzkrieg: boolean = DEFAULT_OPTIONS.blitzkrieg;
  @state() private doomsdayClock: boolean = DEFAULT_OPTIONS.doomsdayClock;
  @state() private doomsdayClockSpeed: DoomsdayClockSpeed =
    DEFAULT_OPTIONS.doomsdayClockSpeed;
  @state() private overtime: boolean = DEFAULT_OPTIONS.overtime;
  @state() private overtimeStartMinutes: number | undefined =
    DEFAULT_OPTIONS.overtimeStartMinutes;
  // Drives the Start Game button's busy state. Without it the click produces
  // nothing visible until every await in startGame() settles, which reads as
  // a hang rather than as loading whenever the network is slow or absent.
  @state() private starting: boolean = false;
  // A shared save opened from a `#modal=single-player&save=<id>` link.
  @state() private sharedSaveId: string | null = null;
  // The scenario open in the picker: Start plays it instead of the settings.
  @state() private scenarioSelection: ScenarioSelection = null;
  // A published map picked on the map picker's Custom tab: the game is played
  // on it rather than on selectedMap. Offered only where scenarios are.
  @state() private customMap: CustomMapPick | null = null;
  // Bumped on every custom map pick and clear, so a download that finishes
  // after its pick was replaced is dropped.
  private customMapPick = 0;
  // Identifies the current start attempt. Bumped on every start and on every
  // close, so an attempt that outlives its modal can tell it has been retired.
  private startAttempt: number = 0;
  // Which attempt the starting overlay is up for, so a retired attempt's
  // cleanup cannot hide the overlay a newer attempt has shown.
  private overlayAttempt: number = 0;

  private mapLoader = terrainMapFileLoader;
  private userSettings = new UserSettings();

  @state() private lobbyPresets: LobbyPreset[] = [];
  @state() private selectedPresetName: string = "";

  constructor() {
    super();
    whileConnected(this, () =>
      on(document, "userMeResponse", this.handleUserMeResponse),
    );
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopWatchingCrowdControl = crowdControl().onChange(() => {
      this.crowdControlConnected = crowdControl().isConnected();
    });
    this.lobbyPresets = this.userSettings.getLobbyPresets();
    // It loads on demand (see LazyModals), usually after Main's broadcast
    // went out.
    const last = lastUserMeResponse();
    if (last !== null) {
      this.userMeResponse = last.response;
      this.applyAchievements(last.response);
    }
    void this.loadNationCount();
  }

  disconnectedCallback() {
    this.stopWatchingCrowdControl?.();
    this.stopWatchingCrowdControl = null;
    super.disconnectedCallback();
  }

  private toggleAchievements = () => {
    this.showAchievements = !this.showAchievements;
    if (this.showAchievements) void this.ensureEligibleMaps();
  };

  private async ensureEligibleMaps() {
    if (this.eligibleMaps) return;
    const eligible = await loadAchievementEligibleMaps();
    // Leave eligibleMaps null on a failed/incomplete load so the overview keeps
    // its placeholder total and the next toggle retries.
    if (eligible) this.eligibleMaps = eligible;
  }

  // Medals earned per difficulty, counted only on achievement-eligible maps.
  private medalCounts(): Record<Difficulty, number> {
    const counts: Record<Difficulty, number> = {
      [Difficulty.Easy]: 0,
      [Difficulty.Medium]: 0,
      [Difficulty.Hard]: 0,
      [Difficulty.Impossible]: 0,
    };
    // Until eligibility is loaded, count nothing — otherwise the overview would
    // briefly include wins on non-eligible maps before the manifests resolve.
    if (!this.eligibleMaps) return counts;
    for (const [map, difficulties] of this.mapWins) {
      if (!this.eligibleMaps.has(map)) continue;
      for (const difficulty of difficulties) counts[difficulty]++;
    }
    return counts;
  }

  private handleUserMeResponse = (
    event: CustomEvent<UserMeResponse | false>,
  ) => {
    this.userMeResponse = event.detail;
    // The picker unmounts without telling us; drop what it had open.
    if (!scenarioPickerAllowed(event.detail)) {
      this.scenarioSelection = null;
      if (this.customMap !== null) {
        this.clearCustomMap();
        void this.loadNationCount();
      }
    }
    this.applyAchievements(event.detail);
  };

  private renderNotLoggedInBanner(): TemplateResult {
    if (gamePortal.isOnGamePortal()) {
      return html``;
    }
    return html`<button
      class="px-3 py-2 text-xs font-bold uppercase tracking-wider transition-colors duration-200 rounded-lg bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 whitespace-nowrap shrink-0 cursor-pointer hover:bg-yellow-500/30"
      @click=${() => {
        this.close();
        openSignIn("singleplayer");
      }}
    >
      ${translateText("single_modal.sign_in_for_achievements")}
    </button>`;
  }

  private applyAchievements(userMe: UserMeResponse | false) {
    if (!userMe) {
      this.mapWins = new Map();
      return;
    }

    const completions = userMe.player.achievements.singleplayerMap;

    const winsMap = new Map<GameMapType, Set<Difficulty>>();
    for (const entry of completions) {
      const { mapName, difficulty } = entry ?? {};
      const isValidMap =
        typeof mapName === "string" &&
        Object.values(GameMapType).includes(mapName as GameMapType);
      const isValidDifficulty =
        typeof difficulty === "string" &&
        Object.values(Difficulty).includes(difficulty as Difficulty);
      if (!isValidMap || !isValidDifficulty) continue;

      const map = mapName as GameMapType;
      const set = winsMap.get(map) ?? new Set<Difficulty>();
      set.add(difficulty as Difficulty);
      winsMap.set(map, set);
    }

    this.mapWins = winsMap;
  }

  protected renderHeaderSlot() {
    const signedIn = responseHasLinkedIdentity(this.userMeResponse);
    return modalHeader({
      title: translateText("main.solo") || "Solo",
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      rightContent: html`<div class="flex flex-wrap items-center gap-2">
          <lobby-preset-controls
            .presets=${this.lobbyPresets}
            .selectedName=${this.selectedPresetName}
            @preset-select=${this.handlePresetSelect}
            @preset-load=${this.handlePresetLoad}
            @preset-save=${this.handlePresetSave}
            @preset-delete=${this.handlePresetDelete}
          ></lobby-preset-controls>
          ${
            signedIn
              ? html`<button
                  @click=${this.toggleAchievements}
                  class="flex items-center gap-2 px-3 py-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 transition-all shrink-0 ${
                    this.showAchievements
                      ? "bg-yellow-500/10 border-yellow-500/30 text-yellow-400"
                      : "text-white/60"
                  }"
                >
                  <img
                    src=${assetUrl("images/MedalIconWhite.svg")}
                    class="w-4 h-4 opacity-80 shrink-0"
                    style="${
                      this.showAchievements ? "" : "filter: grayscale(1);"
                    }"
                  />
                  <span
                    class="text-xs font-bold uppercase tracking-wider whitespace-nowrap"
                    >${translateText("single_modal.toggle_achievements")}</span
                  >
                </button>`
              : this.renderNotLoggedInBanner()
          }
        </div>
        ${signedIn && this.showAchievements ? this.renderMedalOverview() : null}`,
    });
  }

  // Compact summary that expands under the header while achievements are on:
  // each colored medal with how many maps you've earned it on, plus the shared
  // "out of N maps" total (N = achievement-eligible maps).
  private renderMedalOverview(): TemplateResult {
    const counts = this.medalCounts();
    const total = this.eligibleMaps?.size ?? null;
    return html`<div class="basis-full w-full">
      <div
        class="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5 rounded-xl border border-yellow-500/20 bg-yellow-500/5"
      >
        <span
          class="text-[11px] font-bold uppercase tracking-wider text-yellow-400/80 shrink-0"
        >
          ${translateText("single_modal.medals_earned")}
        </span>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          ${MEDAL_ORDER.map((difficulty) =>
            this.renderMedalStat(difficulty, counts[difficulty]),
          )}
        </div>
        <span
          class="ml-auto text-[11px] font-semibold uppercase tracking-wider text-white/40 shrink-0"
        >
          ${translateText("single_modal.medals_of_maps", {
            total: total ?? "…",
          })}
        </span>
      </div>
    </div>`;
  }

  private renderMedalStat(
    difficulty: Difficulty,
    count: number,
  ): TemplateResult {
    return html`<div
      class="flex items-center gap-1.5"
      title=${translateText(`difficulty.${difficulty.toLowerCase()}`)}
    >
      ${medalIcon(difficulty, "w-4 h-4")}
      <span class="text-xs font-medium text-white/50 hidden sm:inline"
        >${translateText(`difficulty.${difficulty.toLowerCase()}`)}</span
      >
      <span class="text-sm font-bold text-white tabular-nums">${count}</span>
    </div>`;
  }

  render(): TemplateResult {
    // The picker renders its overlay under <body>, so it covers the whole screen.
    return html`${super.render()}
      <scenario-browser-picker
        @browser-pick=${this.handleBrowserPick}
      ></scenario-browser-picker>`;
  }

  protected renderBody() {
    const inputCards = [
      html`<toggle-input-card
        .labelKey=${"game_settings.max_timer"}
        .checked=${this.maxTimer}
        .inputId=${"end-timer-value"}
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
    ];

    return html`
      <div class="flex flex-col h-full">
        <div
          class="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-6 pt-4 pb-6 mr-1 mx-auto w-full max-w-5xl"
        >
          <saved-games-panel
            class="block mb-6"
            .signedIn=${responseHasLinkedIdentity(this.userMeResponse)}
            .sharedId=${this.sharedSaveId}
            .busy=${this.starting}
            @load-saved-game=${this.handleLoadSavedGame}
            @open-shared-save=${(e: CustomEvent<string>) =>
              (this.sharedSaveId = e.detail)}
          ></saved-games-panel>
          ${
            scenarioPickerAllowed(this.userMeResponse)
              ? html`<scenario-picker-panel
                  class="block mb-6"
                  .busy=${this.starting}
                  @scenario-selection=${this.handleScenarioSelection}
                  @open-scenario-browser=${this.openBrowser}
                ></scenario-picker-panel>`
              : null
          }
          <game-config-settings
            class="block"
            .sectionGapClass=${"space-y-6"}
            .settings=${{
              map: {
                selected:
                  this.customMap === null ? this.selectedMap : CustomGameMap,
                useRandom: this.useRandomMap,
                showMedals: this.showAchievements,
                mapWins: this.mapWins,
                customTab: scenarioPickerAllowed(this.userMeResponse)
                  ? html`<custom-map-list
                      .busy=${this.starting}
                      .selected=${this.customMap}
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
                  defaultValue: this.defaultNationCount,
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
                  ...(this.crowdControlConnected
                    ? [
                        {
                          labelKey: "game_settings.crowd_control",
                          checked: this.crowdControl,
                        },
                      ]
                    : []),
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
                    labelKey: "game_settings.water_nukes",
                    checked: this.waterNukes,
                  },
                  {
                    labelKey: "game_settings.blitzkrieg",
                    checked: this.blitzkrieg,
                  },
                  {
                    labelKey: "game_settings.doomsday_clock",
                    checked: this.doomsdayClock,
                    doomsdayClockSpeed: this.doomsdayClockSpeed,
                  },
                ],
                inputCards,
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
            @unit-toggle-changed=${this.handleConfigUnitToggleChanged}
          ></game-config-settings>
        </div>

        <!-- Footer Action -->
        <div
          class="p-6 compact:py-3 border-t border-white/10 bg-black/20 shrink-0"
        >
          ${
            responseHasLinkedIdentity(this.userMeResponse) &&
            this.scenarioSelection === null &&
            this.hasOptionsChanged()
              ? html`<div
                  class="mb-4 px-4 py-3 rounded-xl bg-yellow-500/20 border border-yellow-500/30 text-yellow-400 text-xs font-bold uppercase tracking-wider text-center"
                >
                  ${translateText("single_modal.options_changed_no_achievements")}
                </div>`
              : null
          }
          <o-button
            variant="primary"
            width="block"
            size="lg"
            translationKey=${
              this.starting ? "game_settings.starting" : "game_settings.start"
            }
            .disable=${
              this.starting ||
              this.scenarioSelection === "pending" ||
              (this.scenarioSelection === null && !this.customMapReady())
            }
            @click=${this.handleStart}
          ></o-button>
        </div>
      </div>
    `;
  }

  // Check if any options other than map and difficulty have been changed from defaults
  private hasOptionsChanged(): boolean {
    return (
      this.nations !== this.defaultNationCount ||
      this.bots !== DEFAULT_OPTIONS.bots ||
      this.infiniteGold !== DEFAULT_OPTIONS.infiniteGold ||
      this.infiniteTroops !== DEFAULT_OPTIONS.infiniteTroops ||
      this.compactMap !== DEFAULT_OPTIONS.compactMap ||
      this.maxTimer !== DEFAULT_OPTIONS.maxTimer ||
      this.instantBuild !== DEFAULT_OPTIONS.instantBuild ||
      this.randomSpawn !== DEFAULT_OPTIONS.randomSpawn ||
      this.crowdControl !== DEFAULT_OPTIONS.crowdControl ||
      this.gameMode !== DEFAULT_OPTIONS.gameMode ||
      this.goldMultiplier !== DEFAULT_OPTIONS.goldMultiplier ||
      this.startingGold !== DEFAULT_OPTIONS.startingGold ||
      this.customAlliances !== DEFAULT_OPTIONS.customAlliances ||
      this.customAllianceMinutes !== DEFAULT_OPTIONS.customAllianceMinutes ||
      this.waterNukes !== DEFAULT_OPTIONS.waterNukes ||
      this.blitzkrieg !== DEFAULT_OPTIONS.blitzkrieg ||
      this.doomsdayClock !== DEFAULT_OPTIONS.doomsdayClock ||
      // Pace only matters when the mode is on (startGame drops it when off).
      (this.doomsdayClock &&
        this.doomsdayClockSpeed !== DEFAULT_OPTIONS.doomsdayClockSpeed) ||
      this.overtime !== DEFAULT_OPTIONS.overtime ||
      this.disabledUnits.length > 0
    );
  }

  protected onClose(): void {
    this.closeCount++;
    // Retires whatever start is still in flight. resetOptions() below hands
    // back a live button, so the player can close, reopen and start again
    // while the previous attempt is still resolving — and that attempt is
    // now describing settings the modal no longer holds. Without this, both
    // attempts dispatch join-lobby with different gameIDs and whichever
    // resolves last wins, which can be the one the player abandoned.
    this.startAttempt++;
    // If the retired attempt still owned the starting overlay it never
    // dispatched join-lobby, so nothing downstream will hide it: without
    // this, dismissing the modal mid-preparation leaves a full-screen
    // overlay blocking the menu until the preparation deadline settles.
    if (this.overlayAttempt !== 0) {
      this.overlayAttempt = 0;
      const startingModal = document.querySelector("game-starting-modal");
      if (startingModal instanceof GameStartingModal) {
        startingModal.hide();
      }
    }
    this.sharedSaveId = null;
    this.scenarioSelection = null;
    // Not upgraded until the browser's chunk loads, and then never opened.
    const picker = this.querySelector("scenario-browser-picker");
    if (picker?.isOpen?.()) picker.close();
    // Drops a downloaded scenario bundle, which can be large.
    this.querySelector("scenario-picker-panel")?.reset();
    this.resetOptions();
  }

  /**
   * Starts the onboarding tutorial (docs/OnboardingTutorial.md) without
   * opening the modal: the Tutorial map, with OnboardingOverlay guiding the
   * player through spawning, attacking and boats.
   */
  public async startTutorial(): Promise<void> {
    // The modal never opens on this path, so onOpen's prewarm never runs.
    void prewarmCosmetics();
    if (this.starting) return;
    await this.launch(async ({ resolvedName, cosmetics }, usernameInput) => {
      const gameID = generateSingleplayerGameID();
      return {
        gameID,
        gameStartInfo: {
          gameID,
          players: [
            {
              clientID: generateID(),
              username: resolvedName.name,
              clanTag: this.resolveClanTag(usernameInput, GameMode.FFA),
              cosmetics,
            },
          ],
          config: {
            gameMap: GameMapType.Tutorial,
            gameMapSize: GameMapSize.Normal,
            gameType: GameType.Singleplayer,
            gameMode: GameMode.FFA,
            difficulty: Difficulty.Easy,
            // Just the map's two positioned nations.
            bots: 0,
            nations: "default",
            infiniteGold: false,
            donateGold: false,
            donateTroops: false,
            infiniteTroops: false,
            instantBuild: false,
            randomSpawn: false,
            disableAlliances: true,
            // The only things built are the nation's silo, port and warship,
            // and the atom bomb the player fires from the silo once captured;
            // the gold is that one bomb's.
            disabledUnits: TUTORIAL_DISABLED_UNITS,
            startingGold: 750_000,
            tutorial: true,
          },
          lobbyCreatedAt: Date.now(),
        },
        source: "singleplayer",
      };
    });
  }

  /**
   * Starts a solo game on the default settings without opening the modal,
   * with the in-game guide switched back on (where the onboarding
   * tutorial's "Play a solo game" leads).
   */
  public async startSoloWithGuide(): Promise<void> {
    // The modal never opens on this path, so onOpen's prewarm never runs.
    // Overlap it with the manifest load below.
    void prewarmCosmetics();
    this.resetOptions();
    // A nation count of 0 means "nations disabled"; wait for the real one.
    await this.loadNationCount();
    new UserSettings().setTutorialDismissed(false);
    await this.startGame();
  }

  // Reset all transient form state to ensure clean slate
  private resetOptions(): void {
    // Belt and braces with the finally in startGame(): closing and reopening
    // the modal must always give the player a live Start button back, whatever
    // left the previous attempt in flight.
    this.starting = false;
    this.selectedPresetName = "";
    this.selectedMap = DEFAULT_OPTIONS.selectedMap;
    // Drops a downloaded map bundle, which can be large.
    this.clearCustomMap();
    this.selectedDifficulty = DEFAULT_OPTIONS.selectedDifficulty;
    this.gameMode = DEFAULT_OPTIONS.gameMode;
    this.useRandomMap = DEFAULT_OPTIONS.useRandomMap;
    this.bots = DEFAULT_OPTIONS.bots;
    this.nations = 0;
    this.defaultNationCount = 0;
    this.infiniteGold = DEFAULT_OPTIONS.infiniteGold;
    this.infiniteTroops = DEFAULT_OPTIONS.infiniteTroops;
    this.compactMap = DEFAULT_OPTIONS.compactMap;
    this.maxTimer = DEFAULT_OPTIONS.maxTimer;
    this.maxTimerValue = DEFAULT_OPTIONS.maxTimerValue;
    this.instantBuild = DEFAULT_OPTIONS.instantBuild;
    this.randomSpawn = DEFAULT_OPTIONS.randomSpawn;
    this.crowdControl = DEFAULT_OPTIONS.crowdControl;
    this.teamCount = DEFAULT_OPTIONS.teamCount;
    this.disabledUnits = [...DEFAULT_OPTIONS.disabledUnits];
    this.goldMultiplier = DEFAULT_OPTIONS.goldMultiplier;
    this.goldMultiplierValue = DEFAULT_OPTIONS.goldMultiplierValue;
    this.startingGold = DEFAULT_OPTIONS.startingGold;
    this.startingGoldValue = DEFAULT_OPTIONS.startingGoldValue;
    this.customAlliances = DEFAULT_OPTIONS.customAlliances;
    this.customAllianceMinutes = DEFAULT_OPTIONS.customAllianceMinutes;
    this.waterNukes = DEFAULT_OPTIONS.waterNukes;
    this.blitzkrieg = DEFAULT_OPTIONS.blitzkrieg;
    this.doomsdayClock = DEFAULT_OPTIONS.doomsdayClock;
    this.doomsdayClockSpeed = DEFAULT_OPTIONS.doomsdayClockSpeed;
    this.overtime = DEFAULT_OPTIONS.overtime;
    this.overtimeStartMinutes = DEFAULT_OPTIONS.overtimeStartMinutes;
  }

  protected onOpen(args?: Record<string, unknown>): void {
    this.crowdControlConnected = crowdControl().isConnected();
    this.lobbyPresets = this.userSettings.getLobbyPresets();
    const save = args?.save;
    this.sharedSaveId = typeof save === "string" ? savedGameIdFrom(save) : null;
    // Saves made since the list last loaded (a game played in between).
    void this.querySelector("saved-games-panel")?.refresh();
    void this.loadNationCount();
    // Opened from the scenario browser with its pick.
    const pick = browserPickFrom(args);
    if (pick !== null) this.applyBrowserPick(pick);
    // Spend the cosmetics round trip while the player is picking a map, not
    // after they commit. startGame() still resolves cosmetics properly; this
    // only moves the network time off the click, for the slow-but-reachable
    // case. It does not help when the backend is unreachable: fetchCosmetics
    // deliberately does not cache a failure, so the click re-pays one bounded
    // attempt. Remembering an unreachable backend is OPE-403.
    void prewarmCosmetics();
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
      nations: sliderToNationsConfig(this.nations, this.defaultNationCount),
      infiniteGold: this.infiniteGold,
      infiniteTroops: this.infiniteTroops,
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
      waterNukes: this.waterNukes,
      blitzkrieg: this.blitzkrieg,
      doomsdayClock: this.doomsdayClock,
      doomsdayClockSpeed: this.doomsdayClockSpeed,
      overtime: this.overtime,
      overtimeStartMinutes: this.overtimeStartMinutes,
    };
  }

  private async importPresetConfig(config: LobbyPresetConfig) {
    this.clearCustomMap();
    this.useRandomMap = config.useRandomMap ?? false;
    this.selectedMap = this.useRandomMap ? getRandomMapType() : config.gameMap;
    this.compactMap = config.compactMap ?? false;
    this.selectedDifficulty = config.difficulty;
    this.gameMode = config.gameMode;
    this.teamCount = config.teamCount;
    this.bots = config.bots;
    this.infiniteGold = config.infiniteGold ?? false;
    this.infiniteTroops = config.infiniteTroops ?? false;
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
    this.blitzkrieg = config.blitzkrieg ?? false;
    this.doomsdayClock = config.doomsdayClock ?? false;
    this.doomsdayClockSpeed = config.doomsdayClockSpeed ?? "normal";
    this.overtime = config.overtime ?? false;
    this.overtimeStartMinutes = config.overtimeStartMinutes;

    await this.loadNationCount();
    if (config.nations !== undefined) {
      this.nations = nationsConfigToSlider(
        config.nations,
        this.defaultNationCount,
      );
    }
  }

  private handlePresetSelect = (e: CustomEvent<string>) => {
    this.selectedPresetName = e.detail;
  };

  private handlePresetLoad = async (e: CustomEvent<string>) => {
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
    // A preset names a stock map; with a custom map picked it would save
    // selectedMap, which isn't the map on screen.
    if (this.customMap !== null) {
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

  private handleSelectRandomMap() {
    this.clearCustomMap();
    this.useRandomMap = true;
    this.selectedMap = getRandomMapType();
    void this.loadNationCount();
  }

  private handleConfigRandomMapSelected = () => {
    this.handleSelectRandomMap();
  };

  private handleMapSelection(value: GameMapType) {
    this.clearCustomMap();
    this.selectedMap = value;
    this.useRandomMap = false;
    void this.loadNationCount();
  }

  private clearCustomMap() {
    this.customMapPick++;
    this.customMap = null;
  }

  /** Whether Start can play the custom map, or none is picked. */
  private customMapReady(): boolean {
    return (
      this.customMap === null || typeof this.customMap.download !== "string"
    );
  }

  private applyBrowserPick(pick: BrowserPick) {
    if (pick.kind === "map") {
      void this.pickCustomMap(pick.entry);
    } else {
      // The panel shows once the render after open has run.
      void this.updateComplete.then(() =>
        this.querySelector("scenario-picker-panel")?.preselect(pick.entry),
      );
    }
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

  private handleBrowserPick = (e: CustomEvent<BrowserPick>) => {
    // The custom map list shows the download and any failure, but only on
    // the map picker's Custom tab.
    if (e.detail.kind === "map") {
      this.querySelector<GameConfigSettings>(
        "game-config-settings",
      )?.showCustomMap();
    }
    this.applyBrowserPick(e.detail);
  };

  /**
   * Downloads and checks the picked map's latest version now, so its nation
   * count is known for the slider and Start doesn't wait on the download.
   */
  private handleCustomMapPick = (e: Event) =>
    this.pickCustomMap((e as CustomEvent<CustomMapEntry>).detail);

  private async pickCustomMap(entry: CustomMapEntry): Promise<void> {
    if (this.starting) return;
    const pick = ++this.customMapPick;
    // A map or a scenario, not both: the map drops the picked scenario.
    this.querySelector("scenario-picker-panel")?.reset();
    this.useRandomMap = false;
    this.customMap = { entry, download: "loading" };
    const download = await downloadPlayableMap(entry.id);
    if (pick !== this.customMapPick) return;
    this.customMap = { entry, download };
    if (typeof download !== "string") {
      this.setNationCount(download.bundle.files.manifest.nations.length);
    }
  }

  private handleConfigMapSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ map: GameMapType }>;
    this.handleMapSelection(customEvent.detail.map);
  };

  private handleDifficultySelection(value: Difficulty) {
    this.selectedDifficulty = value;
  }

  private handleConfigDifficultySelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ difficulty: Difficulty }>;
    this.handleDifficultySelection(customEvent.detail.difficulty);
  };

  private handleConfigDoomsdayClockSpeedSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ speed: DoomsdayClockSpeed }>;
    this.doomsdayClockSpeed = customEvent.detail.speed;
  };

  private handleConfigGameModeSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ mode: GameMode }>;
    this.handleGameModeSelection(customEvent.detail.mode);
  };

  private handleConfigTeamCountSelected = (e: Event) => {
    const customEvent = e as CustomEvent<{ count: TeamCountConfig }>;
    this.handleTeamCountSelection(customEvent.detail.count);
  };

  private handleCompactMapChange(val: boolean) {
    this.compactMap = val;
    this.bots = getBotsForCompactMap(this.bots, val);
    this.nations = getNationsForCompactMap(
      this.nations,
      this.defaultNationCount,
      val,
    );
  }

  private handleConfigOptionToggleChanged = (e: Event) => {
    const customEvent = e as CustomEvent<{
      labelKey: string;
      checked: boolean;
    }>;
    const { labelKey, checked } = customEvent.detail;

    switch (labelKey) {
      case "game_settings.instant_build":
        this.instantBuild = checked;
        break;
      case "game_settings.random_spawn":
        this.randomSpawn = checked;
        break;
      case "game_settings.crowd_control":
        this.crowdControl = checked;
        break;
      case "game_settings.infinite_gold":
        this.infiniteGold = checked;
        break;
      case "game_settings.infinite_troops":
        this.infiniteTroops = checked;
        break;
      case "game_settings.compact_map":
        this.handleCompactMapChange(checked);
        break;
      case "game_settings.water_nukes":
        this.waterNukes = checked;
        break;
      case "game_settings.blitzkrieg":
        this.blitzkrieg = checked;
        break;
      case "game_settings.doomsday_clock":
        this.doomsdayClock = checked;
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
  };

  private handleBotsChange = (e: Event) => {
    const customEvent = e as CustomEvent<{ value: number }>;
    const value = customEvent.detail.value;
    if (isNaN(value) || value < 0 || value > MAX_BOTS) {
      return;
    }
    this.bots = value;
  };

  private handleNationsChange = (e: Event) => {
    const customEvent = e as CustomEvent<{ value: number }>;
    const value = customEvent.detail.value;
    if (isNaN(value) || value < 0 || value > 400) {
      return;
    }
    this.nations = value;
  };

  private handleMaxTimerToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.maxTimer = checked;
    this.maxTimerValue = toOptionalNumber(value);
  };

  private handleGoldMultiplierToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.goldMultiplier = checked;
    this.goldMultiplierValue = toOptionalNumber(value);
  };

  private handleStartingGoldToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.startingGold = checked;
    this.startingGoldValue = toOptionalNumber(value);
  };

  private handleCustomAlliancesToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.customAlliances = checked;
    this.customAllianceMinutes = toOptionalNumber(value);
  };

  private handleOvertimeToggle = (
    checked: boolean,
    value: number | string | undefined,
  ) => {
    this.overtime = checked;
    this.overtimeStartMinutes = toOptionalNumber(value);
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
  };

  private handleCustomAllianceMinutesKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e"]);
  };

  private handleCustomAllianceMinutesInput = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, { min: 0, max: 15 });
    if (value === undefined) {
      return;
    }
    this.customAllianceMinutes = value;
  };

  private handleMaxTimerValueKeyDown = (e: KeyboardEvent) => {
    preventDisallowedKeys(e, ["-", "+", "e"]);
  };

  private getEndTimerInput(): HTMLInputElement | null {
    return (
      (this.renderRoot.querySelector(
        "#end-timer-value",
      ) as HTMLInputElement | null) ??
      (this.querySelector("#end-timer-value") as HTMLInputElement | null)
    );
  }

  private handleMaxTimerValueChanges = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = parseBoundedIntegerFromInput(input, {
      min: 1,
      max: 120,
      stripPattern: /[e+-]/gi,
    });

    this.maxTimerValue = value;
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
  };

  private handleGameModeSelection(value: GameMode) {
    this.gameMode = value;
  }

  private handleTeamCountSelection(value: TeamCountConfig) {
    this.teamCount = value;
  }

  /**
   * The name and cosmetics the dispatch needs, bounded so neither can outlive
   * the button waiting on them.
   *
   * Both waits can reach code with no bound of its own — the Steam name seed
   * is a bare IPC call, cosmetics reach the network — and both degrade to
   * something playable: the interim generated name, default cosmetics. A slow
   * resolution here is a cost with nothing to show for it, so
   * START_PREPARE_DEADLINE_MS cuts it short rather than pinning Start at
   * "Starting…" for the rest of the session, which would take startTutorial()
   * or startSoloWithGuide()
   * down with it on the re-entrancy guard.
   *
   * The midgame ad is deliberately not part of this — see awaitMidgameAd.
   */
  private async resolveNameAndCosmetics(
    usernameInput: UsernameInput | null,
  ): Promise<StartPreparation> {
    const nameNow = () => usernameInput?.resolvedName() ?? fallbackPlayerName();

    const prepared = await withDeadline(
      (async (): Promise<StartPreparation> => {
        // Wait for the one-shot Steam name-seed to settle before reading
        // getUsername(), so a fast single-player start uses the Steam persona
        // rather than the interim generated anon name.
        await usernameInput?.whenSeeded();
        // Name and badge from one resolution, as on the multiplayer join path.
        const resolvedName =
          usernameInput?.rerollIfAnonymized() ?? fallbackPlayerName();
        const anonymized = new UserSettings().anonymizeToggle();
        // onOpen() prewarmed the caches this reads, so it normally resolves
        // without touching the network at all.
        return {
          resolvedName,
          cosmetics: await getPlayerCosmetics({
            verified: resolvedName.verified,
            anonymized,
          }),
        };
      })(),
      START_PREPARE_DEADLINE_MS,
      () => {
        console.warn(
          "Start preparation exceeded its deadline; starting on defaults",
        );
        const resolvedName = nameNow();
        return {
          resolvedName,
          cosmetics: resolvedName.verified ? { verified: true } : {},
        };
      },
    );

    return prepared;
  }

  /**
   * The portal midgame ad, on a bound of its own.
   *
   * Separate from resolveNameAndCosmetics because an ad is not the same kind
   * of wait. It is the player watching something, legitimately for longer than
   * START_PREPARE_DEADLINE_MS — racing it there cut real creatives short and
   * dropped the player into spawn selection underneath a live overlay. So the
   * ad gates the start, the button staying busy while it plays is correct
   * rather than a hang, and MIDGAME_AD_DEADLINE_MS is sized only to catch an
   * SDK that has stopped answering (requestMidgameAd resolves solely from its
   * adFinished/adError callbacks).
   *
   * Only ever called for a start that is still live — an ad shown for a game
   * that will not start is worse than no ad. Off a portal this resolves
   * immediately.
   */
  private awaitMidgameAd(): Promise<void> {
    return withDeadline(
      gamePortal.requestMidgameAd(),
      MIDGAME_AD_DEADLINE_MS,
      () => {
        console.warn("Midgame ad never signalled completion; starting anyway");
      },
    );
  }

  private resolveClanTag(
    usernameInput: UsernameInput | null,
    gameMode: GameMode,
  ): string | null {
    const hide =
      this.userSettings.anonymizeToggle() &&
      (gameMode === GameMode.FFA ||
        this.userSettings.anonymizeHideClanTagInTeams());
    return hide ? null : (usernameInput?.getClanTag() ?? null);
  }

  private async startGame() {
    // A second click while the first is still resolving would dispatch a
    // second join-lobby for a different gameID.
    if (this.starting) return;
    // Validate and clamp maxTimer setting before starting
    let finalMaxTimerValue: number | undefined = undefined;
    if (this.maxTimer) {
      if (!this.maxTimerValue || this.maxTimerValue <= 0) {
        console.error("Max timer is enabled but no valid value is set");
        await showInGameAlert(
          translateText("single_modal.max_timer_invalid") ||
            "Please enter a valid max timer value (1-120 minutes)",
        );
        // Focus the input
        const input = this.getEndTimerInput();
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }
      // Clamp value to valid range
      finalMaxTimerValue = Math.max(1, Math.min(120, this.maxTimerValue));
    }

    // Picked on the Custom tab, downloaded and checked: the game is played
    // on it, from the bundle's own files.
    const download = this.customMap?.download;
    const custom =
      download === undefined || typeof download === "string" ? null : download;
    const useCustomMap =
      custom === null ? undefined : () => useScenarioMap(custom.bundle);
    await this.launch(async ({ resolvedName, cosmetics }, usernameInput) => {
      console.log(
        custom === null
          ? `Starting single player game with map: ${GameMapType[this.selectedMap as keyof typeof GameMapType]}${this.useRandomMap ? " (Randomly selected)" : ""}`
          : `Starting single player game on custom map ${custom.customMap.id} v${custom.customMap.version}`,
      );
      const clientID = generateID();
      const gameID = generateSingleplayerGameID();
      return {
        gameID: gameID,
        gameStartInfo: {
          gameID: gameID,
          players: [
            {
              clientID,
              username: resolvedName.name,
              clanTag: this.resolveClanTag(usernameInput, this.gameMode),
              cosmetics,
            },
          ],
          config: {
            ...(custom === null
              ? { gameMap: this.selectedMap }
              : { gameMap: CustomGameMap, customMap: custom.customMap }),
            gameMapSize: this.compactMap
              ? GameMapSize.Compact
              : GameMapSize.Normal,
            gameType: GameType.Singleplayer,
            gameMode: this.gameMode,
            playerTeams: this.teamCount,
            difficulty: this.selectedDifficulty,
            maxTimerValue: finalMaxTimerValue,
            bots: this.bots,
            infiniteGold: this.infiniteGold,
            donateGold: this.gameMode === GameMode.Team,
            donateTroops: this.gameMode === GameMode.Team,
            infiniteTroops: this.infiniteTroops,
            instantBuild: this.instantBuild,
            randomSpawn: this.randomSpawn,
            // The toggle only shows while connected, so a connection that
            // drops at launch doesn't silently undo the streamer's choice.
            ...(this.crowdControl ? { crowdControl: true } : {}),
            disabledUnits: this.disabledUnits.filter((unit): unit is UnitType =>
              Object.values(UnitType).includes(unit),
            ),
            nations: sliderToNationsConfig(
              this.nations,
              this.defaultNationCount,
            ),
            ...(this.goldMultiplier && this.goldMultiplierValue
              ? { goldMultiplier: this.goldMultiplierValue }
              : {}),
            ...(this.startingGold && this.startingGoldValue !== undefined
              ? {
                  startingGold: Math.round(this.startingGoldValue * 1_000_000),
                }
              : {}),
            ...(this.customAlliances
              ? { customAllianceDuration: this.customAllianceMinutes ?? 0 }
              : {}),
            ...(this.waterNukes ? { waterNukes: true } : {}),
            ...(this.blitzkrieg ? { blitzkrieg: true } : {}),
            ...(this.doomsdayClock
              ? {
                  doomsdayClock: {
                    enabled: true,
                    speed: this.doomsdayClockSpeed,
                  },
                }
              : {}),
            ...(this.overtime
              ? {
                  overtime: {
                    enabled: true,
                    startMinutes: this.overtimeStartMinutes ?? 30,
                  },
                }
              : {}),
          },
          lobbyCreatedAt: Date.now(), // ms; server should be authoritative in MP
        },
        source: "singleplayer",
      };
    }, useCustomMap);
  }

  private handleLoadSavedGame = (e: Event) => {
    const { id, shared } = (e as CustomEvent<LoadSavedGameDetail>).detail;
    void this.startSavedGame(id, shared);
  };

  /**
   * Resumes a saved game, the player's own or a shared one, where it was
   * saved. The game itself comes from the snapshot; the start only supplies
   * who is playing it.
   */
  private async startSavedGame(id: string, shared: boolean) {
    if (this.starting) return;
    try {
      await this.launch(async ({ resolvedName, cosmetics }, usernameInput) => {
        const snapshot = await downloadSavedGame(id, shared);
        if (typeof snapshot === "string") {
          throw new SavedGameLoadError(
            snapshot === "not_found"
              ? "saved_games.error.not_found"
              : "saved_games.error.download_failed",
          );
        }
        // The engine reads it, on a worker of its own (this page can't load
        // the engine).
        const { readSnapshotHeader } = await import("./WorkerClient");
        let header: SnapshotHeader;
        try {
          header = await readSnapshotHeader(snapshot);
        } catch (err) {
          console.warn("Saved game is not a snapshot this build reads", err);
          throw new SavedGameLoadError("saved_games.error.unreadable");
        }
        const human = header.humans[0];
        if (
          header.gameConfig.gameType !== GameType.Singleplayer ||
          header.humans.length !== 1
        ) {
          throw new SavedGameLoadError("saved_games.error.not_singleplayer");
        }
        console.log(
          `Resuming saved game ${id} on ${header.gameConfig.gameMap} at tick ${header.tick}`,
        );
        // A fresh id: a shared save is played by many, each its own game.
        const gameID = generateSingleplayerGameID();
        return {
          gameID,
          gameStartInfo: {
            gameID,
            players: [
              {
                // The saved game's own player: the engine finds a player by
                // the clientID its intents carry.
                clientID: human.clientID,
                username: resolvedName.name,
                clanTag: this.resolveClanTag(
                  usernameInput,
                  header.gameConfig.gameMode,
                ),
                cosmetics,
              },
            ],
            config: header.gameConfig,
            lobbyCreatedAt: Date.now(),
          },
          snapshot,
          source: "singleplayer",
        };
      });
    } catch (err) {
      if (!(err instanceof SavedGameLoadError)) {
        console.error("Failed to start the saved game", err);
      }
      await showInGameAlert(
        translateText(
          err instanceof SavedGameLoadError
            ? err.messageKey
            : "saved_games.error.load_failed",
        ),
      );
    }
  }

  private handleScenarioSelection = (e: Event) => {
    // A panel unmounted mid-download still fires when the download lands.
    if (!(e.currentTarget as Element).isConnected) return;
    this.scenarioSelection = (e as CustomEvent<ScenarioSelection>).detail;
    // A scenario or a map, not both: the scenario drops the picked map.
    if (this.scenarioSelection !== null && this.customMap !== null) {
      this.clearCustomMap();
      void this.loadNationCount();
    }
  };

  private handleStart = () => {
    const selection = this.scenarioSelection;
    if (selection === "pending") return;
    if (selection === null) {
      void this.startGame();
    } else {
      void this.startScenario(selection.bundle, selection.nationID);
    }
  };

  /**
   * Plays a published scenario as one of its nations, from the bundle the
   * picker downloaded and checked. Like a saved game, it starts from a
   * snapshot, so it is not archived and awards nothing.
   */
  private async startScenario(bundle: ScenarioBundle, nationID: string) {
    if (this.starting) return;
    // launch() takes the next attempt; one started after it retires this one.
    const attempt = this.startAttempt + 1;
    try {
      await this.launch(
        async ({ resolvedName, cosmetics }, usernameInput) => {
          // It reads the snapshot on a worker (this page can't load the
          // engine).
          const { scenarioBundleGameStart } =
            await import("./scenario/ScenarioStart");
          return scenarioBundleGameStart(bundle, nationID, {
            username: resolvedName.name,
            clanTag: this.resolveClanTag(usernameInput, GameMode.FFA),
            cosmetics,
          });
        },
        () => useScenarioMap(bundle),
      );
    } catch (err) {
      console.error("Failed to start the scenario", err);
      // A start retired while it downloaded or read the bundle isn't the
      // player's to hear about.
      if (attempt !== this.startAttempt) return;
      await showInGameAlert(
        translateText(
          err instanceof ScenarioBundleError
            ? scenarioPlayErrorKey(err.problem)
            : "scenario_picker.error.start_failed",
        ),
      );
    }
  }

  /**
   * What every solo start shares: the busy button, the starting overlay, the
   * player's name and cosmetics, the midgame ad and the join-lobby dispatch.
   * `build` makes the event once the name and cosmetics are known, before
   * the ad; throwing from it abandons the start (and reaches the caller).
   * `beforeDispatch` runs only for the attempt that dispatches.
   */
  private async launch(
    build: (
      prepared: StartPreparation,
      usernameInput: UsernameInput | null,
    ) => Promise<JoinLobbyEvent>,
    beforeDispatch?: () => void,
  ): Promise<void> {
    // Everything past this point awaits something, some of it network-bound.
    // Hold the button in its busy state until join-lobby is away so the wait
    // reads as loading rather than as a dead click.
    this.starting = true;
    const attempt = ++this.startAttempt;
    // The full-screen starting overlay, up from the click rather than at
    // prestart: it also covers Main's own awaits after the dispatch. On
    // success GameRenderer hides it (a canPlay() refusal hides it in
    // handleJoinLobby); an attempt that never dispatches reaches neither, so
    // onClose (or the finally below, for exits without a close) releases it.
    const startingModal = document.querySelector("game-starting-modal");
    const overlay =
      startingModal instanceof GameStartingModal ? startingModal : null;
    this.overlayAttempt = attempt;
    overlay?.show();
    try {
      const usernameInput = document.querySelector(
        "username-input",
      ) as UsernameInput | null;

      // Resolved before the dispatch rather than inside it, so every wait is
      // attributable to the busy button above, and bounded so none of them
      // can outlive it.
      const prepared = await this.resolveNameAndCosmetics(usernameInput);

      // Retired while this was resolving — the modal was closed, and possibly
      // reopened and started again. The live attempt owns the start; this one
      // would otherwise race it into join-lobby with stale settings.
      //
      // A start has exactly two side effects that leave this component, and
      // BOTH must sit behind this check. Anything added here that escapes the
      // component needs the same gate:
      //   1. awaitMidgameAd() — shows the player a real ad, so an abandoned
      //      attempt reaching it advertises a game that never starts, and a
      //      reopened modal can put a second request in flight beside it.
      //   2. the join-lobby dispatch — and everything downstream of it,
      //      including Main's gameplayStart() and incrementGamesPlayed().
      // resolveNameAndCosmetics() above is deliberately NOT gated: its only
      // writes are validating stored cosmetic selections against the catalog
      // and profile, which happens on any cosmetics resolution (menu
      // background, store, inventory) rather than as a consequence of this
      // start.
      if (attempt !== this.startAttempt) return;

      const detail = await build(prepared, usernameInput);

      // Building can wait on the network (a saved game's download).
      if (attempt !== this.startAttempt) return;

      await this.awaitMidgameAd();

      // The ad is long enough that the modal can be closed while it runs.
      if (attempt !== this.startAttempt) return;

      // Global state the start installs (a scenario's map) goes in here,
      // past the last check, so a retired attempt can't replace the live
      // one's.
      beforeDispatch?.();
      this.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      // The overlay is the join pipeline's now — GameRenderer or Main's
      // canPlay() refusal hides it. Disowning it keeps the close below (and
      // any later onClose) from taking it down mid game-load.
      this.overlayAttempt = 0;
      this.close();
    } finally {
      // Only if this attempt is still the live one: a retired attempt
      // settling later must not clear the busy state of the one that
      // replaced it.
      if (attempt === this.startAttempt) this.starting = false;
      // An attempt that still owns the overlay dispatched nothing, so no
      // downstream hide point will ever fire for it. onClose normally
      // releases it the moment the modal is dismissed; this catches exits
      // without a close, like resolveNameAndCosmetics() throwing.
      if (this.overlayAttempt === attempt) {
        this.overlayAttempt = 0;
        overlay?.hide();
      }
    }
  }

  private async loadNationCount() {
    const currentMap = this.selectedMap;
    try {
      const mapData = this.mapLoader.getMapData(currentMap);
      const manifest = await mapData.manifest();
      // Only update if the map hasn't changed, and no custom map is picked
      // (it sets its own count).
      if (this.selectedMap === currentMap && this.customMap === null) {
        this.setNationCount(manifest.nations.length);
      }
    } catch (error) {
      console.warn("Failed to load nation count", error);
      // Leave existing values unchanged so the UI stays consistent
    }
  }

  private setNationCount(count: number) {
    this.defaultNationCount = count;
    this.nations = this.compactMap
      ? Math.max(0, Math.floor(count * 0.25))
      : count;
  }
}
