import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  BuildableUnit,
  CustomGameMap,
  GameType,
  PlayerType,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  ErrorUpdate,
  GameUpdateType,
  GameUpdateViewData,
  HashUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { ClientID, GameID } from "@openfront/engine-api/Schemas";
import { Config } from "@openfront/engine-lib/configuration/Config";
import { TerrainMapData } from "@openfront/engine-lib/game/TerrainMapLoader";
import { findClosestBy } from "@openfront/engine-lib/Util";
import { CloseReason } from "@openfront/shared/CloseCodes";
import { EventBus, type ScopedEventBus } from "@openfront/shared/EventBus";
import { GameMapLoader } from "@openfront/shared/GameMapLoader";
import { replacer } from "@openfront/shared/SharedUtil";
import {
  ClientAnonymize,
  GameRecord,
  GroupTokenEvent,
  LobbyInfoEvent,
  PlayerCosmeticRefs,
  ServerMessage,
  ServerStartGameMessage,
  WireGameStartInfo,
} from "@openfront/shared/WireSchemas";
import { html, render as litRender } from "lit";
import { ClientEnv } from "../client/ClientEnv";
import {
  exitGame,
  reloadForUpdate,
  showToast,
  translateText,
} from "../client/Utils";
import { rememberAdmitted } from "./AdmittedLobbies";
import { AmbientFx } from "./AmbientFx";
import { clearSavedLooks } from "./components/card/SavedLooks";
import { MapLayerController } from "./controllers/MapLayerController";
import { cancelPendingResume, setGameInProgress } from "./Cosmetics";
import { CrowdControlController } from "./crowdcontrol/CrowdControlController";
import { crowdControl } from "./crowdcontrol/CrowdControlService";
import { isDesktopShell } from "./DesktopShell";
import { GameHealth } from "./GameHealth";
import { GameMetrics } from "./GameMetrics";
import { GraphicsMonitor } from "./GraphicsMonitor";
import { migrateLegacyGraphicsSettings } from "./GraphicsPresets";
import { createRenderer, GameRenderer } from "./hud/GameRenderer";
import {
  HUD_BUTTON_MAIN,
  HUD_BUTTON_QUIET,
  hudModalHeader,
} from "./hud/HudModal";
import { GameHealthIndicators } from "./hud/layers/GameHealthIndicators";
import { goldRateTracker } from "./hud/layers/lib/GoldRateTracker";
import { OnboardingOverlay } from "./hud/layers/OnboardingOverlay";
import { UnitDisplay } from "./hud/layers/UnitDisplay";
import { showInGameAlert } from "./InGameModal";
import {
  AutoUpgradeEvent,
  DoBoatAttackEvent,
  DoBreakAllianceEvent,
  DoGroundAttackEvent,
  DoRequestAllianceEvent,
  DoRetaliateAttackEvent,
  DoTargetPlayerEvent,
  InputHandler,
  MouseMoveEvent,
  MouseUpEvent,
  TickMetricsEvent,
  ToggleRenderDebugGuiEvent,
} from "./InputHandler";
import { all, type Cleanup, on } from "./Lifecycle";
import {
  clearIntentionalGameExit,
  setActiveLiveGameID,
} from "./LiveSnapshotRejoinPrompt";
import { LiveSnapshotScheduler } from "./LiveSnapshotScheduler";
import {
  type LoadedLiveSnapshot,
  liveSnapshotStore,
} from "./LiveSnapshotStore";
import { KickRefusedEvent } from "./LobbyEvents";
import { rememberLobbyPublicGameType } from "./LobbyPublicGameType";
import { rememberLobbyRoster } from "./LobbyRosterLevels";
import { pagePin } from "./PagePin";
import { groupTokenOf, loggableStartMessage } from "./PresenceGroup";
import {
  applyGraphicsOverrides,
  createRenderSettings,
  deepAssign,
  GLUnavailableError,
  MapRenderer,
  preloadAtlasData,
  renderDpr,
  type RenderSettings,
  showGLGate,
  trackGLInit,
} from "./render/gl";
import { newYearArt } from "./render/gl/NewYearArt";
import { ALL_UNIT_TYPES } from "./render/types";
import {
  loadLobbyMap,
  loadLobbyScenario,
  lobbyScenarioErrorKey,
  scenarioStartInfo,
} from "./scenario/LobbyScenario";
import { useScenarioMap } from "./scenario/ScenarioBundle";
import { newYearEffectsActive } from "./SeasonalFx";
import { versionedPathForMismatchedGame } from "./ServerList";
import { audioMixer, initAudioMixer } from "./sound/AudioMixer";
import { SoundManager } from "./sound/SoundManager";
import { tabAttention } from "./TabAttention";
import { reportGameError } from "./Telemetry";
import {
  loadCachedTerrainMap,
  terrainMapFileLoader,
} from "./TerrainMapFileLoader";
import { themeProvider } from "./theme/ThemeProvider";
import { PlayTracking } from "./tracking/PlayTracking";
import { GoToPlayerEvent } from "./TransformHandler";
import {
  counterAttackTroops,
  MoveWarshipIntentEvent,
  NewLobbyEvent,
  SendAllianceExtensionIntentEvent,
  SendAllianceRequestIntentEvent,
  SendAttackIntentEvent,
  SendBoatAttackIntentEvent,
  SendBreakAllianceIntentEvent,
  SendHashEvent,
  SendSpawnIntentEvent,
  SendTargetPlayerIntentEvent,
  SendUpgradeStructureIntentEvent,
  Transport,
} from "./Transport";
import {
  GRAPHICS_KEY,
  USER_SETTINGS_CHANGED_EVENT,
  UserSettings,
} from "./UserSettings";
import { prefersReducedMotion } from "./utilities/ReducedMotion";
import { createCanvas } from "./Utils";
import { GameView, PlayerView } from "./view";
import { WebGLFrameBuilder } from "./WebGLFrameBuilder";
import { WorkerClient } from "./WorkerClient";

export interface LobbyConfig {
  cosmetics: PlayerCosmeticRefs;
  anonymize?: ClientAnonymize;
  playerName: string;
  playerClanTag: string | null;
  // In-flight clan-tag ownership check; resolves to the tag to submit (null if
  // it failed). Runs parallel to the WS handshake — only the join waits on it.
  clanTagCheck?: Promise<string | null>;
  playerRole: string | null;
  gameID: GameID;
  turnstileToken: string | null;
  // GameStartInfo only exists when playing a singleplayer game.
  gameStartInfo?: WireGameStartInfo;
  // GameRecord exists when replaying an archived game.
  gameRecord?: GameRecord;
  // Set when resuming a saved singleplayer game: the snapshot to restore.
  snapshot?: Uint8Array;
  // Watch without playing.
  spectator?: boolean;
  // Host only: the play token the lobby was created under, used for the
  // first join so the host joins as the creator (see createLobby).
  creatorToken?: string;
  // Optional fallback to mint a fresh Turnstile token when an initial
  // turnstileToken: null join is rejected for missing/failed Turnstile.
  refreshTurnstileToken?: (signal: AbortSignal) => Promise<string | null>;
  // Notified at most once per joinLobby session when the server admits the
  // player while lobbyConfig.turnstileToken is non-empty.
  onTurnstileTokenAdmitted?: () => void;
}

export interface JoinLobbyResult {
  stop: (force?: boolean) => boolean;
  prestart: Promise<void>;
  join: Promise<void>;
}

export function joinLobby(
  eventBus: EventBus,
  lobbyConfig: LobbyConfig,
): JoinLobbyResult {
  // Joining a game stops a resume waiting to open the Store.
  cancelPendingResume();
  // Mutable clientID state — assigned by server (multiplayer) or derived from gameStartInfo (singleplayer)
  let clientID: ClientID | undefined;

  let resolvePrestart: () => void;
  let resolveJoin: () => void;
  const prestartPromise = new Promise<void>((r) => (resolvePrestart = r));
  const joinPromise = new Promise<void>((r) => (resolveJoin = r));

  console.log(`joining lobby: gameID: ${lobbyConfig.gameID}`);

  const userSettings: UserSettings = new UserSettings();
  themeProvider.reset(); // fresh colour allocators for this game
  goldRateTracker.resetAll(); // drop samples from a previous in-page game

  const bus = eventBus.scope();
  const transport = new Transport(lobbyConfig, bus);
  const trackLiveGameLock =
    !transport.isLocal && lobbyConfig.gameRecord === undefined;
  const releaseLiveGameLock = () => {
    if (trackLiveGameLock) {
      setActiveLiveGameID(null);
    }
  };
  if (trackLiveGameLock) {
    setActiveLiveGameID(lobbyConfig.gameID);
  }
  const play = new PlayTracking(
    lobbyConfig.gameID,
    () => !transport.acceptsIntents(),
    { skip: lobbyConfig.gameRecord !== undefined },
  );

  let currentGameRunner: ClientGameRunner | null = null;
  // Set once this lobby has been left, so a load that was still pending
  // doesn't start a runner for it.
  let lobbyStopped = false;
  // Set once the game starts prestarting. Main only asks for the "starting"
  // tab flash from that point, so a handle that never got here has nothing to
  // release (e.g. a join that was superseded while it waited for its token).
  let prestarted = false;
  let gameLoading = false;
  let skippedStart: ServerStartGameMessage | null = null;
  let turnstileTokenAdmittedNotified = false;
  const notifyTurnstileTokenAdmitted = () => {
    if (
      !turnstileTokenAdmittedNotified &&
      typeof lobbyConfig.turnstileToken === "string" &&
      lobbyConfig.turnstileToken.length > 0
    ) {
      turnstileTokenAdmittedNotified = true;
      lobbyConfig.onTurnstileTokenAdmitted?.();
    }
  };

  const onconnect = async () => {
    // Drop the tag if the ownership check failed; the server re-checks anyway.
    if (lobbyConfig.clanTagCheck !== undefined) {
      lobbyConfig.playerClanTag = await lobbyConfig.clanTagCheck;
    }
    if (lobbyStopped) return;
    // Always send join - server will detect reconnection via persistentID
    console.log(`Joining game lobby ${lobbyConfig.gameID}`);
    void transport.joinGame();
  };
  // Only begin a terrain preload once the same map has been stable across
  // this many consecutive lobby_info broadcasts (one per second). A host
  // clicking through map selections changes the config every broadcast, so
  // debouncing avoids downloading (and permanently caching) a map that was
  // only shown transiently.
  const MAP_PRELOAD_DEBOUNCE_STREAK = 3;
  // In-flight terrain loads keyed by `map:mapSize`, so re-requesting a map
  // that began loading earlier (even after another map superseded it) reuses
  // the original promise instead of starting a duplicate download/parse while
  // the first one is still running.
  const terrainLoads = new Map<string, Promise<TerrainMapData>>();
  // The load the authoritative start gate consumes (createClientGame) — always
  // the most recent request; dedup makes it the map that actually starts.
  let terrainLoad: Promise<TerrainMapData> | null = null;
  // Map key (map:mapSize) most recently seen in lobby_info and how many
  // consecutive broadcasts it has held. The preload is only triggered once
  // the streak reaches the debounce threshold.
  let pendingPreloadKey: string | null = null;
  let pendingPreloadStreak = 0;
  const requestTerrainLoad = (
    map: Parameters<typeof loadCachedTerrainMap>[0],
    mapSize: Parameters<typeof loadCachedTerrainMap>[1],
  ): Promise<TerrainMapData> => {
    const key = `${map}:${mapSize}`;
    const existing = terrainLoads.get(key);
    if (existing !== undefined) {
      terrainLoad = existing;
      return existing;
    }
    const load = loadCachedTerrainMap(map, mapSize);
    terrainLoads.set(key, load);
    terrainLoad = load;
    void load.catch((e) => {
      // Clear a failed load so the authoritative start gate can retry.
      if (terrainLoads.get(key) === load) {
        terrainLoads.delete(key);
      }
      if (terrainLoad === load) {
        terrainLoad = null;
      }
      // If this map is the one the debounce points at, reset its streak so a
      // persistent failure doesn't re-trigger (and warn-spam) on every
      // subsequent lobby_info broadcast; a transient blip just re-accumulates.
      if (pendingPreloadKey === key) {
        pendingPreloadKey = null;
        pendingPreloadStreak = 0;
      }
      console.warn(
        `lobby: terrain preload failed for "${key}"; will retry at game start`,
        e,
      );
    });
    return load;
  };

  const onmessage = (message: ServerMessage) => {
    // Before the per-type handling below: the token rides two different
    // messages and the listener does not care which one delivered it.
    const groupToken = groupTokenOf(message);
    if (groupToken !== undefined) {
      bus.emit(new GroupTokenEvent(groupToken));
    }
    if (message.type === "kick_refused") {
      showToast(translateText("player_panel.kick_refused"), "red");
      return;
    }
    if (message.type === "lobby_info") {
      // Server tells us our assigned clientID
      clientID = message.myClientID;
      rememberAdmitted(message.lobby.gameID);
      notifyTurnstileTokenAdmitted();
      // The roster has the role the server gave the player.
      const me = message.lobby.clients?.find(
        (c) => c.clientID === message.myClientID,
      );
      play.joined(
        message.lobby.gameConfig,
        me === undefined
          ? lobbyConfig.spectator === true
          : me.spectator === true,
      );
      bus.emit(
        new LobbyInfoEvent(
          message.lobby,
          message.myClientID,
          message.myFriends ?? [],
          message.clanOverflowBlocked === true,
        ),
      );
      // Kept past game start for the in-game level badges.
      rememberLobbyRoster(
        message.lobby.gameID,
        message.lobby.clients,
        message.myClientID,
      );
      // Kept past game start for the win screen's FFA rating check.
      rememberLobbyPublicGameType(
        message.lobby.gameID,
        message.lobby.publicGameType,
      );
      // Preload the map while still in the lobby so game start can reuse the
      // cached result instead of blocking on the download in the short
      // prestart->start window. The preload is debounced: it only fires once
      // the same map has held across several broadcasts, so a host clicking
      // through map selections doesn't trigger a download (which would be
      // permanently cached) for each transient pick. requestTerrainLoad
      // deduplicates in-flight loads, and prestart still re-validates the
      // authoritative map.
      const gameConfig = message.lobby.gameConfig;
      const scenario = message.lobby.scenario;
      if (scenario !== undefined) {
        // A scenario lobby's map comes with its bundle: download that now,
        // so the start doesn't wait on it. The start retries a failure and
        // reports it.
        loadLobbyScenario(scenario).catch((e) =>
          console.warn("lobby: scenario download failed", e),
        );
      }
      if (gameConfig?.customMap !== undefined) {
        // A custom-map lobby's likewise.
        loadLobbyMap(gameConfig.customMap).catch((e) =>
          console.warn("lobby: custom map download failed", e),
        );
      }
      if (gameConfig === undefined || gameConfig.gameMap === CustomGameMap) {
        // No config in this broadcast — reset the debounce so a stale key /
        // streak can't prematurely trigger a preload on a later matching one.
        pendingPreloadKey = null;
        pendingPreloadStreak = 0;
      } else {
        const key = `${gameConfig.gameMap}:${gameConfig.gameMapSize}`;
        if (pendingPreloadKey === key) {
          pendingPreloadStreak++;
        } else {
          pendingPreloadKey = key;
          pendingPreloadStreak = 1;
        }
        if (pendingPreloadStreak >= MAP_PRELOAD_DEBOUNCE_STREAK) {
          void requestTerrainLoad(gameConfig.gameMap, gameConfig.gameMapSize);
        }
      }
      return;
    }
    if (message.type === "prestart") {
      console.log(
        `lobby: game prestarting: ${JSON.stringify(message, replacer)}`,
      );
      // A Custom map comes with a scenario's or a custom map's bundle,
      // loaded at start.
      if (message.gameMap !== CustomGameMap) {
        void requestTerrainLoad(message.gameMap, message.gameMapSize);
      }
      prestarted = true;
      resolvePrestart();
    }
    if (message.type === "start") {
      // Trigger prestart for singleplayer games
      prestarted = true;
      resolvePrestart();
      // Everything in the start message EXCEPT the group token. This log is
      // the whole message verbatim and players paste it into bug reports;
      // the token is the one field in it that must not travel that way.
      console.log(
        `lobby: game started: ${JSON.stringify(
          loggableStartMessage(message),
          replacer,
          2,
        )}`,
      );
      // Server tells us our assigned clientID (also sent on start for late joins)
      clientID = message.myClientID;
      rememberAdmitted(lobbyConfig.gameID);
      notifyTurnstileTokenAdmitted();
      resolveJoin();
      // A reconnect can repeat start mid-load, and two loads raced. The runner
      // rejoins from turn 0, so one load is enough; a failed one retries with
      // the start it skipped.
      if (gameLoading) {
        skippedStart = message;
        return;
      }
      gameLoading = true;
      skippedStart = null;
      // For multiplayer games, GameStartInfo is not known until game starts.
      lobbyConfig.gameStartInfo = message.gameStartInfo;
      // A start the lobby never sent a config for (singleplayer, a late join).
      // The server may have seated a late arrival as a spectator, or moved a
      // player there at the start.
      const spectating = isClientGameSpectator(lobbyConfig, clientID);
      play.joined(message.gameStartInfo?.config, spectating);
      if (spectating) play.spectating();
      // A scenario lobby's game restores the scenario's snapshot, from the
      // bundle the lobby downloaded. A singleplayer scenario brings its own.
      // (A start without gameStartInfo fails in createClientGame.)
      const scenario =
        lobbyConfig.snapshot === undefined
          ? lobbyConfig.gameStartInfo?.scenario
          : undefined;
      // A custom-map lobby's game, or a replay of a custom-map game, plays on
      // the map version its config names. A singleplayer game's was loaded
      // when it was picked.
      const customMap =
        lobbyConfig.snapshot === undefined &&
        scenario === undefined &&
        (lobbyConfig.gameRecord !== undefined ||
          lobbyConfig.gameStartInfo?.config.gameType !== GameType.Singleplayer)
          ? lobbyConfig.gameStartInfo?.config.customMap
          : undefined;
      let scenarioFailed = false;
      let customMapFailed = false;
      const scenarioSnapshot =
        scenario === undefined
          ? customMap === undefined
            ? Promise.resolve(undefined)
            : loadLobbyMap(customMap, true).then(
                (bundle) => {
                  // As for a scenario, below.
                  if (lobbyStopped) throw new Error("lobby left");
                  useScenarioMap(bundle);
                  return undefined;
                },
                (e: unknown) => {
                  customMapFailed = true;
                  throw e;
                },
              )
          : loadLobbyScenario(scenario, true).then(
              ({ bundle, gameConfig }) => {
                // Left while it downloaded: the map slot may be a newer
                // game's by now. The catch below ignores a stopped lobby.
                if (lobbyStopped) throw new Error("lobby left");
                useScenarioMap(bundle);
                lobbyConfig.gameStartInfo = scenarioStartInfo(
                  message.gameStartInfo,
                  gameConfig,
                );
                return bundle.snapshot;
              },
              (e: unknown) => {
                scenarioFailed = true;
                throw e;
              },
            );
      const startClientID = clientID;
      let runner: ClientGameRunner | null = null;
      const serverTurnCount = message.turns.length;
      const liveSnapshotLoad =
        lobbyConfig.snapshot === undefined &&
        lobbyConfig.gameRecord === undefined &&
        !transport.isLocal &&
        serverTurnCount > 0
          ? liveSnapshotStore
              .load(lobbyConfig.gameID, ClientEnv.gitCommit())
              .then((snap) =>
                snap && snap.tick > 0 && snap.tick < serverTurnCount
                  ? snap
                  : undefined,
              )
              .catch(() => undefined)
          : Promise.resolve(undefined);
      Promise.all([scenarioSnapshot, liveSnapshotLoad])
        .then(([snapshot, liveSnapshot]) =>
          createClientGame(
            lobbyConfig,
            startClientID,
            bus,
            transport,
            userSettings,
            // A lobby map preloaded before the scenario or custom map was
            // picked isn't it.
            scenario === undefined && customMap === undefined
              ? terrainLoad
              : null,
            terrainMapFileLoader,
            () => lobbyStopped,
            snapshot,
            liveSnapshot,
          ),
        )
        .then((r) => {
          if (lobbyStopped) {
            // The lobby was left while this was loading. Dispose the runner
            // without starting it, and leave the tab flash alone: it may
            // belong to a newer lobby by now.
            r?.stop(false);
            return;
          }
          if (!r) {
            if (!lobbyStopped) {
              releaseLiveGameLock();
            }
            return;
          }
          currentGameRunner = runner = r;
          r.onGameOver = () => play.finished();
          r.start();
          play.started();
        })
        .catch((e) => {
          if (lobbyStopped) return;
          releaseLiveGameLock();
          console.error("error creating client game", e);

          // A runner whose start() threw still holds the worker and renderer.
          currentGameRunner = null;
          try {
            all(
              () => runner?.stop(),
              transport.isLocal ? () => transport.leaveGame() : undefined,
            )();
          } catch (stopError) {
            console.error(stopError);
          }
          play.failed();
          // A failed load (e.g. a terrain blip) retries on the next start.
          gameLoading = false;
          if (skippedStart !== null) {
            const retry = skippedStart;
            skippedStart = null;
            onmessage(retry);
            return;
          }
          // The game never started, so stop the "starting" tab flash, unless
          // the lobby was already left and the flash may be a newer lobby's.
          if (!lobbyStopped) tabAttention.release();

          const startingModal = document.querySelector(
            "game-starting-modal",
          ) as HTMLElement;
          if (startingModal) {
            startingModal.classList.add("hidden");
          }
          // No GPU-accelerated WebGL2: gate with an actionable message rather
          // than the generic crash modal (the game would crawl at ~1fps).
          if (e instanceof GLUnavailableError) {
            showGLGate(e.glStatus);
            return;
          }
          if (scenarioFailed || customMapFailed) {
            showErrorModal(
              lobbyScenarioErrorKey(e),
              String(e),
              lobbyConfig.gameID,
              clientID,
              // The game can't run, so the dialog stays and offers Exit.
              false,
              false,
              scenarioFailed
                ? "scenario_picker.error.start_failed"
                : "custom_maps.start_failed",
            );
            return;
          }
          showErrorModal(
            e.message,
            e.stack,
            lobbyConfig.gameID,
            clientID,
            true,
            false,
            "error_modal.connection_error",
          );
        });
    }
    if (message.type === "error") {
      play.refused(message.error);
      if (message.error === "full-lobby" || message.error === "game-started") {
        document.dispatchEvent(
          new CustomEvent("leave-lobby", {
            detail: { lobby: lobbyConfig.gameID, cause: message.error },
            bubbles: true,
            composed: true,
          }),
        );
      } else if (message.error === "kick_reason.host_left") {
        void showInGameAlert(translateText("kick_reason.host_left")).then(
          () => {
            document.dispatchEvent(
              new CustomEvent("leave-lobby", {
                detail: { lobby: lobbyConfig.gameID, cause: "host-left" },
                bubbles: true,
                composed: true,
              }),
            );
          },
        );
      } else if (message.error === CloseReason.HostClosedLobby) {
        lobbyStopped = true;
        releaseLiveGameLock();
        if (prestarted) tabAttention.release();
        all(
          () => transport.leaveGame(),
          () => bus.dispose(),
        )();
        void showInGameAlert(translateText(CloseReason.HostClosedLobby)).then(
          () => {
            document.dispatchEvent(
              new CustomEvent("leave-lobby", {
                detail: { lobby: lobbyConfig.gameID, cause: "host-closed" },
                bubbles: true,
                composed: true,
              }),
            );
          },
        );
      } else if (message.error === CloseReason.HostEndedMatch) {
        // Handles HostEndedMatch arriving during the async createClientGame()
        // loading window after "start", before ClientGameRunner.start() replaces onmessage.
        lobbyStopped = true;
        releaseLiveGameLock();
        if (prestarted) tabAttention.release();
        all(
          () => transport.leaveGame(),
          () => bus.dispose(),
        )();
        void showInGameAlert(translateText(CloseReason.HostEndedMatch)).then(
          () => {
            if (prestarted || currentGameRunner !== null) {
              exitGame();
            } else {
              document.dispatchEvent(
                new CustomEvent("leave-lobby", {
                  detail: { lobby: lobbyConfig.gameID, cause: "host-ended" },
                  bubbles: true,
                  composed: true,
                }),
              );
            }
          },
        );
      } else if (message.error === "kick_reason.match_cancelled") {
        // A matched player never connected and the server cancelled the game
        // pre-start. Tear down the dead lobby, then put the matchmaking
        // modal — still open on "waiting for game" (it only closes at
        // prestart) — straight back into the queue so the players who did
        // connect don't have to requeue by hand. A non-blocking toast
        // explains why; an alert here would keep them out of the queue
        // until dismissed.
        document.dispatchEvent(
          new CustomEvent("leave-lobby", {
            detail: { lobby: lobbyConfig.gameID, cause: "match-cancelled" },
            bubbles: true,
            composed: true,
          }),
        );
        document.dispatchEvent(new CustomEvent("matchmaking-requeue"));
        window.dispatchEvent(
          new CustomEvent("show-message", {
            detail: {
              message: translateText("kick_reason.match_cancelled"),
              color: "red",
              duration: 5000,
            },
          }),
        );
      } else if (message.error === "version_mismatch") {
        console.info(
          `version mismatch: bundle ${ClientEnv.gitCommit()}, server ${message.gitCommit}`,
        );
        // The game's server runs a different build than this bundle. On the
        // desktop the shell updates its local overlay itself, so just say
        // what's happening and let its update bar take it from there.
        //
        // On the web, in order: this host's own `/v/<commit>/` page, which
        // keeps the loaded document and the Turnstile token; else the
        // game's host, whose shell serves the matching bundle (and map);
        // else this tab is simply stale (left open across a deploy), so
        // reload. See docs/MultiServer.md (OPE-471).
        if (isDesktopShell()) {
          releaseLiveGameLock();
          void showInGameAlert(translateText("update_available.desktop"));
        } else {
          const versioned = versionedPathForMismatchedGame(
            lobbyConfig.gameID,
            message.gitCommit,
          );
          const r = ClientEnv.resolveGame(lobbyConfig.gameID);
          if (versioned !== null) {
            window.location.href = versioned;
          } else if (r.kind === "cross") {
            window.location.href = `https://${r.host}/game/${lobbyConfig.gameID}${window.location.search}`;
          } else if (pagePin() !== null) {
            // A pinned `/v/<commit>/` page must not reload. The pin comes
            // from PagePin (captured at boot), not from the live pathname:
            // updateJoinUrlForShare has already rewritten the address bar to
            // the version-free share URL by the time any mismatch can
            // arrive, and reading it here would take the branch below.
            // reloadForUpdate
            // strips the pin — right for an ordinary stale tab, fatal here:
            // it lands on `latest`, whose handleUrl sees this same game on
            // this same older server and pins the page straight back, one
            // lap per click. Nothing this page can fetch is the build it
            // needs (that is what a mismatch on a pinned page MEANS: the
            // version's page is not being served), so say so and stop.
            releaseLiveGameLock();
            void showInGameAlert(translateText("update_available.message"));
          } else {
            void showInGameAlert(
              translateText("update_available.message"),
            ).then(() => {
              reloadForUpdate();
            });
          }
        }
      } else {
        releaseLiveGameLock();
        showErrorModal(
          message.error,
          message.message,
          lobbyConfig.gameID,
          clientID,
          true,
          false,
          "error_modal.connection_error",
        );
      }
    }
  };
  try {
    transport.connect(onconnect, onmessage);
  } catch (e) {
    lobbyStopped = true;
    bus.dispose();
    throw e;
  }
  return {
    stop: (force: boolean = false) => {
      if (!force && currentGameRunner?.shouldPreventWindowClose()) {
        console.log("Player is active, prevent leaving game");
        return false;
      }
      console.log("leaving game");
      // Before the teardown, which drops the connection.
      play.left();
      lobbyStopped = true;
      try {
        if (currentGameRunner) {
          const runner = currentGameRunner;
          currentGameRunner = null;
          runner.stop();
        } else {
          // No runner yet to release the flash. Only release if this lobby got
          // as far as asking for one; a handle that never prestarted has none.
          if (prestarted) tabAttention.release();
          releaseLiveGameLock();
          transport.leaveGame();
        }
      } finally {
        bus.dispose();
      }
      return true;
    },
    prestart: prestartPromise,
    join: joinPromise,
  };
}

// Build the WebGL view + its glCanvas. Must run before createRenderer so the
// controllers can be wired directly to the view.
function createWebGLView(
  terrainMap: TerrainMapData,
  config: Config,
  settings: RenderSettings,
  newYearEffects: boolean,
): {
  view: MapRenderer;
  glCanvas: HTMLCanvasElement;
  cachedWebGLFrameCallback: { current: FrameRequestCallback | null };
} {
  const gameMap = terrainMap.gameMap;
  const mapWidth = gameMap.width();
  const mapHeight = gameMap.height();

  // Provider, not a buffer: per-tile terrain bytes are map-sized (8 MB on
  // the giant map), so consumers regenerate them on demand (initial bake,
  // context restore, theme change) instead of anyone retaining a copy.
  // gameMap is updated live by water-nuke conversions, so a regenerated
  // array always reflects them.
  const terrainSource = (): Uint8Array => {
    const terrainBytes = new Uint8Array(mapWidth * mapHeight);
    for (let y = 0; y < mapHeight; y++) {
      for (let x = 0; x < mapWidth; x++) {
        terrainBytes[y * mapWidth + x] = gameMap.terrainByte(gameMap.ref(x, y));
      }
    }
    return terrainBytes;
  };

  const glCanvas = createCanvas();
  glCanvas.id = "webgl-debug-canvas";
  glCanvas.style.pointerEvents = "none";
  document.body.insertBefore(glCanvas, document.body.firstChild);

  // Capture the WebGL renderer's animation-frame callback rather than letting
  // it run its own RAF loop. Two independent RAF loops race: when the user
  // pans, the WebGL renderer can draw with one-frame-stale camera state
  // because its RAF fires before canvas2D's RAF (which would have synced the
  // camera). Driving WebGL's draw synchronously from canvas2D's onPreRender
  // hook locks them to the same frame.
  const cachedWebGLFrameCallback: { current: FrameRequestCallback | null } = {
    current: null,
  };
  const captureRaf = (cb: FrameRequestCallback): number => {
    cachedWebGLFrameCallback.current = cb;
    return 0;
  };
  const captureCaf = (_id: number): void => {
    cachedWebGLFrameCallback.current = null;
  };

  const palette = new Float32Array(4096 * 2 * 4);
  // Log the GPU init result on every session so we can size the real % of
  // users on software/missing WebGL2. MapRenderer constructs the GL context;
  // a non-accelerated context throws GLUnavailableError (handled by the
  // game-start catch, which shows the gate).
  let view: MapRenderer;
  try {
    view = new MapRenderer(
      glCanvas,
      {
        mapWidth,
        mapHeight,
        unitTypes: [...ALL_UNIT_TYPES],
        players: [],
        // Pre-allocate NamePass textures for 1024 players. We add players
        // dynamically via view.addPlayers() as they come in from the
        // simulation; NamePass grows its textures if a game has more.
        maxPlayers: 1024,
      },
      terrainSource,
      palette,
      config,
      settings,
      captureRaf,
      captureCaf,
      newYearEffects ? newYearArt() : undefined,
      prefersReducedMotion,
    );
  } catch (e) {
    if (e instanceof GLUnavailableError) {
      trackGLInit({
        status: e.glStatus,
        renderer: e.renderer,
        statusMessage: e.statusMessage,
      });
    }
    // The renderer never took ownership of the canvas, so remove it here —
    // otherwise it lingers in the DOM holding a (possibly software) GL context.
    glCanvas.remove();
    throw e;
  }
  // Fingerprint-capped context (#4357): the game runs, but the map may render
  // with black areas. Warn with fix instructions; the player can continue.
  if (view.glLimited) {
    trackGLInit({
      status: "limited",
      renderer: view.glLimited.renderer,
      maxTextureSize: view.glLimited.maxTextureSize,
    });
    showGLGate("limited");
  } else {
    trackGLInit({
      status: "ok",
      renderer: view.gpu?.renderer ?? "",
      maxTextureSize: view.gpu?.maxTextureSize,
    });
  }

  (window as unknown as { __webglView?: unknown }).__webglView = view;

  return { view, glCanvas, cachedWebGLFrameCallback };
}

function mountWebGLFrameLoop(
  terrainMap: TerrainMapData,
  view: MapRenderer,
  glCanvas: HTMLCanvasElement,
  cachedWebGLFrameCallback: { current: FrameRequestCallback | null },
  transformHandler: import("./TransformHandler").TransformHandler,
  gameView: GameView,
  eventBus: EventBus,
  onFrame: (nowMs: number) => void,
  newYearEffects: boolean,
): { builder: WebGLFrameBuilder; stopFrameLoop: () => void } {
  const gameMap = terrainMap.gameMap;
  const mapWidth = gameMap.width();
  const mapHeight = gameMap.height();
  // Before the loop and observer start: if it throws, nothing is left running.
  const builder = new WebGLFrameBuilder(
    view,
    newYearEffects
      ? new AmbientFx(gameMap, (tile) => view.spawnAmbientFx(tile))
      : undefined,
  );

  // Cache canvas dimensions to avoid forced reflows every frame. Reading
  // clientWidth/clientHeight flushes pending layout — at 60fps that's a
  // measurable cost. Only update on resize events from the observer.
  let cachedCanvasW = glCanvas.clientWidth;
  let cachedCanvasH = glCanvas.clientHeight;
  const resizeObs = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        cachedCanvasW = width;
        cachedCanvasH = height;
      }
    }
  });
  resizeObs.observe(glCanvas);

  const syncCamera = (): void => {
    const scale = transformHandler.scale;
    const dpr = renderDpr();
    const centerX =
      transformHandler.offsetX +
      mapWidth / 2 +
      (cachedCanvasW - mapWidth) / (2 * scale);
    const centerY =
      transformHandler.offsetY +
      mapHeight / 2 +
      (cachedCanvasH - mapHeight) / (2 * scale);
    view.setCameraState(centerX, centerY, scale * dpr);
    // Invoke the WebGL renderer's frame callback synchronously, with the just-
    // updated camera state. The callback re-arms itself via captureRaf, so
    // we'll get a fresh callback ready for the next canvas2D frame.
    const cb = cachedWebGLFrameCallback.current;
    cachedWebGLFrameCallback.current = null;
    cb?.(performance.now());
  };

  // Move-target chevrons: when the player issues a warship move, show the
  // animated chevron pass at the target tile. The renderer needs the target's
  // tile x/y and the warship's owner smallID (so the chevrons use the right
  // color).
  eventBus.on(MoveWarshipIntentEvent, (e) => {
    const tile = e.tile;
    const tx = gameView.x(tile);
    const ty = gameView.y(tile);
    // Resolve owner via the first unit in the move set.
    const firstUnit = gameView.unit(e.unitIds[0]);
    if (firstUnit === undefined) return;
    view.showMoveIndicator(tx, ty, firstUnit.owner().smallID());
  });

  // Self-driving RAF: syncCamera reads the latest camera state from
  // TransformHandler, pushes it to WebGL, and synchronously invokes the
  // renderer's captured frame callback (which draws). One RAF = one
  // synchronized camera-update + WebGL render.
  let rafId: number | null = null;
  const driveFrame = (nowMs: number): void => {
    onFrame(nowMs);
    syncCamera();
    rafId = requestAnimationFrame(driveFrame);
  };
  rafId = requestAnimationFrame(driveFrame);

  // Tear down the per-frame loop so a stopped game stops driving WebGL and
  // releases the view for disposal. Left running, the RAF keeps the WebGL
  // context referenced (and alive) forever — each new game would then stack
  // another context until the browser's limit is hit.
  const stopFrameLoop = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    resizeObs.disconnect();
  };

  // When context is lost and restored, WebGL loses all textures and geometry.
  view.onContextRestored = () => builder.restoreContext(gameView);

  return { builder, stopFrameLoop };
}

export function isClientGameSpectator(
  lobbyConfig: Pick<LobbyConfig, "gameRecord" | "gameStartInfo" | "spectator">,
  clientID: ClientID | undefined,
): boolean {
  if (
    lobbyConfig.gameRecord === undefined &&
    clientID !== undefined &&
    lobbyConfig.gameStartInfo !== undefined
  ) {
    return !lobbyConfig.gameStartInfo.players.some(
      (p) => p.clientID === clientID,
    );
  }
  return lobbyConfig.spectator === true;
}

async function createClientGame(
  lobbyConfig: LobbyConfig,
  clientID: ClientID | undefined,
  lobbyBus: EventBus,
  transport: Transport,
  userSettings: UserSettings,
  terrainLoad: Promise<TerrainMapData> | null,
  mapLoader: GameMapLoader,
  isStopped?: () => boolean,
  // A scenario lobby's snapshot: restored like a save, but not one.
  scenarioSnapshot?: Uint8Array,
  // A cached live-game snapshot for fast reconnects (validated against commit).
  liveSnapshot?: LoadedLiveSnapshot,
): Promise<ClientGameRunner | undefined> {
  if (lobbyConfig.gameStartInfo === undefined) {
    throw new Error("missing gameStartInfo");
  }
  const config = new Config(
    lobbyConfig.gameStartInfo.config,
    lobbyConfig.gameRecord !== undefined,
    lobbyConfig.gameStartInfo.listed,
    isClientGameSpectator(lobbyConfig, clientID),
  );
  let gameMap: TerrainMapData;

  if (terrainLoad) {
    gameMap = await terrainLoad;
  } else {
    gameMap = await loadCachedTerrainMap(
      lobbyConfig.gameStartInfo.config.gameMap,
      lobbyConfig.gameStartInfo.config.gameMapSize,
    );
  }
  if (isStopped?.()) return;
  // Kick off the font-atlas fetch so it overlaps with worker init; the
  // render passes need it parsed before createWebGLView runs.
  const atlasDataLoad = preloadAtlasData();
  let restoredLiveSnapshotTick = 0;
  let worker: WorkerClient;
  if (liveSnapshot !== undefined) {
    const liveWorker = new WorkerClient(
      lobbyConfig.gameStartInfo,
      clientID,
      liveSnapshot.bytes,
      undefined,
      false,
    );
    try {
      await liveWorker.initialize();
      worker = liveWorker;
      restoredLiveSnapshotTick = liveSnapshot.tick;
    } catch (err) {
      // Never block a reconnect on a corrupt/incompatible cached snapshot:
      // discard it and fall back cleanly to a full replay from turn 0.
      console.warn(
        "live snapshot restore failed, falling back to full replay",
        err,
      );
      liveWorker.cleanup();
      void liveSnapshotStore.delete(lobbyConfig.gameID);
      worker = new WorkerClient(
        lobbyConfig.gameStartInfo,
        clientID,
        lobbyConfig.snapshot ?? scenarioSnapshot,
      );
      try {
        await worker.initialize();
      } catch (fallbackErr) {
        void atlasDataLoad.catch(() => {});
        worker.cleanup();
        throw fallbackErr;
      }
    }
  } else {
    worker = new WorkerClient(
      lobbyConfig.gameStartInfo,
      clientID,
      lobbyConfig.snapshot ?? scenarioSnapshot,
    );
    try {
      await worker.initialize();
    } catch (e) {
      void atlasDataLoad.catch(() => {});
      worker.cleanup();
      throw e;
    }
  }
  try {
    if (isStopped?.()) {
      void atlasDataLoad.catch(() => {});
      worker.cleanup();
      return;
    }
    await atlasDataLoad;
  } catch (e) {
    void atlasDataLoad.catch(() => {});
    worker.cleanup();
    throw e;
  }
  if (isStopped?.()) {
    worker.cleanup();
    return;
  }
  // Games share the page, and browsers allow only a few WebGL contexts.
  const cleanups: Cleanup[] = [];
  // The runner's own teardown releases these once it exists.
  const runnerOwned: Cleanup[] = [() => worker.cleanup()];
  try {
    const gameView = new GameView(
      worker,
      config,
      gameMap,
      clientID,
      lobbyConfig.playerName,
      lobbyConfig.playerClanTag,
      lobbyConfig.gameStartInfo.gameID,
      lobbyConfig.gameStartInfo.players,
      lobbyConfig.snapshot !== undefined,
      scenarioSnapshot !== undefined,
      lobbyConfig.gameStartInfo.scenario ?? null,
    );

    // Transparent fullscreen overlay used purely as the pointer-event /
    // bounding-rect target for InputHandler + TransformHandler. The actual
    // map drawing happens on the WebGL canvas created in createWebGLView.
    const inputOverlay = document.createElement("div");
    inputOverlay.id = "game-input-overlay";
    inputOverlay.style.position = "fixed";
    inputOverlay.style.left = "0";
    inputOverlay.style.top = "0";
    inputOverlay.style.width = "100%";
    inputOverlay.style.height = "100%";
    inputOverlay.style.touchAction = "none";
    document.body.appendChild(inputOverlay);
    cleanups.unshift(() => inputOverlay.remove());

    // Its own scope, so stop() drops the game's subscriptions without the lobby's.
    const eventBus = lobbyBus.scope();
    runnerOwned.unshift(() => eventBus.dispose());
    // Main.ts creates the mixer on page load; fall back for entry points that
    // start a game without it (tests, embedded shells).
    const soundManager = new SoundManager(
      eventBus,
      audioMixer() ?? initAudioMixer(userSettings),
    );
    runnerOwned.unshift(() => soundManager.dispose());

    // Pre-preset graphics settings become a saved preset at game start, even
    // if settings are never opened. Before the renderer and the graphics
    // listener: it can rewrite the overrides they read.
    migrateLegacyGraphicsSettings(userSettings);

    // Resolve render settings (defaults + user overrides) up front so the
    // renderer is built with the final values — no construct-with-defaults,
    // re-apply-overrides dance, and texture-baking passes (terrain) get the
    // right colors on the first build.
    const resolveRenderSettings = (): RenderSettings => {
      const settings = createRenderSettings();
      applyGraphicsOverrides(settings, userSettings.graphicsOverrides());
      return settings;
    };

    const newYearEffects = newYearEffectsActive(
      userSettings,
      new Date(),
      config.isReplay(),
    );
    const { view, glCanvas, cachedWebGLFrameCallback } = createWebGLView(
      gameMap,
      config,
      resolveRenderSettings(),
      newYearEffects,
    );
    cleanups.unshift(
      () => view.dispose(),
      () => glCanvas.remove(),
    );
    const graphicsMonitor = new GraphicsMonitor(view, {
      gameID: lobbyConfig.gameID,
      map: String(lobbyConfig.gameStartInfo.config.gameMap),
      players: () => gameView.playerViews().length,
      tick: () => gameView.ticks(),
    });
    graphicsMonitor.start();
    cleanups.unshift(() => graphicsMonitor.stop());

    const mapLayerAbort = new AbortController();
    cleanups.unshift(() => mapLayerAbort.abort());

    const mapLayerController = new MapLayerController(
      view,
      gameMap,
      userSettings,
      lobbyConfig.gameStartInfo.config.gameMap,
      lobbyConfig.gameStartInfo.config.gameMapSize,
      mapLoader,
      mapLayerAbort.signal,
    );

    // Re-resolve names drawn on the map when the anonymous-names setting toggles
    // so they switch live, like the leaderboard.
    cleanups.unshift(
      on(
        globalThis,
        `${USER_SETTINGS_CHANGED_EVENT}:settings.anonymousNames`,
        () => {
          webglBuilder.refreshNames(gameView);
          gameView.invalidateTeamClanTags();
        },
      ),
    );

    // Re-resolve settings and copy them onto the renderer's live object in
    // place (passes hold a reference to it, so they pick the change up).
    const regenerateRenderSettings = (): void => {
      deepAssign(view.getSettings(), resolveRenderSettings());
    };
    // Rebuild the GPU-derived graphics state that the per-frame passes don't
    // pick up from the live settings object on their own.
    const refreshDerivedGraphics = (): void => {
      // Terrain is baked into a GPU texture rather than read per-frame, so a
      // terrain-color override (e.g. ocean) needs an explicit texture rebuild.
      view.rebuildTerrain();
      // A graphics override can switch the active theme (e.g. colorblind mode),
      // so re-theme existing players and re-upload the palette to recolor their
      // territory fills/borders live.
      gameView.refreshPlayerColors();
      webglBuilder.refreshPalette(gameView);
    };
    // Re-apply render settings, then re-theme and recolor players, on a
    // graphics-override change (covers a theme switch such as colorblind mode).
    // Flag opacity is a render setting, not visibility, so it's left out.
    const cosmeticVisibilityKey = (): string =>
      JSON.stringify({
        ...userSettings.graphicsOverrides().cosmetics,
        flagOpacity: undefined,
      });
    let cosmeticVisibility = cosmeticVisibilityKey();
    const onGraphicsChanged = (): void => {
      regenerateRenderSettings();
      refreshDerivedGraphics();
      // Re-resolving every player's cosmetics is heavier than the rest, so
      // only do it when the cosmetics visibility itself changed.
      const nextCosmeticVisibility = cosmeticVisibilityKey();
      if (nextCosmeticVisibility !== cosmeticVisibility) {
        cosmeticVisibility = nextCosmeticVisibility;
        webglBuilder.refreshCosmetics(gameView);
      }
    };
    // No initial regenerate or terrain rebuild needed — the renderer was
    // constructed with the resolved settings above, so the terrain texture
    // already bakes any saved ocean-color override.
    cleanups.unshift(
      on(
        globalThis,
        `${USER_SETTINGS_CHANGED_EVENT}:${GRAPHICS_KEY}`,
        onGraphicsChanged,
      ),
    );

    // Loaded on demand so lil-gui and the debug GUI stay out of the main bundle.
    // Two folders: "Effect Editor" and "Render Settings".
    let debugGui: { open(): void; destroy(): void } | null = null;
    let debugGuiLoading = false;
    let debugGuiClosed = false;
    cleanups.unshift(() => {
      debugGuiClosed = true;
      debugGui?.destroy();
    });
    eventBus.on(ToggleRenderDebugGuiEvent, () => {
      if (debugGui === null) {
        if (debugGuiLoading) return;
        debugGuiLoading = true;
        void import("./render/gl/debug/index")
          .then(({ createDebugGui }) => {
            // The game ended while it loaded.
            if (debugGuiClosed) return;
            debugGui = createDebugGui(
              view.getSettings(),
              {
                setOverride: (effectType, attrs) =>
                  webglBuilder.setEffectOverride(effectType, attrs),
              },
              resolveRenderSettings,
              refreshDerivedGraphics,
            );
            debugGui.open();
          })
          .finally(() => {
            debugGuiLoading = false;
          });
      } else {
        debugGui.destroy();
        debugGui = null;
      }
    });

    const gameRenderer = createRenderer(
      inputOverlay,
      gameView,
      eventBus,
      lobbyConfig.playerRole,
      view,
      mapLayerController,
      lobbyConfig.gameStartInfo.visibleAt,
    );
    cleanups.unshift(() => gameRenderer.dispose());

    const metrics = new GameMetrics(lobbyConfig.gameID, clientID);
    metrics.gpuMB = () => graphicsMonitor.gpuMB();
    const health = new GameHealth();
    const { builder: webglBuilder, stopFrameLoop } = mountWebGLFrameLoop(
      gameMap,
      view,
      glCanvas,
      cachedWebGLFrameCallback,
      gameRenderer.transformHandler,
      gameView,
      eventBus,
      (nowMs) => {
        metrics.recordFrame(nowMs);
        health.recordFrame(nowMs);
        graphicsMonitor.onFrame();
      },
      newYearEffects,
    );
    cleanups.unshift(stopFrameLoop);
    // Now rather than at the first tick: it takes some frames, best before play.
    webglBuilder.prepareExplosions(gameView.startingCosmetics());

    console.log(
      `creating private game got difficulty: ${lobbyConfig.gameStartInfo.config.difficulty}`,
    );

    const inputHandler = new InputHandler(
      gameView,
      gameRenderer.uiState,
      inputOverlay,
      eventBus,
    );
    const unitDisplay = document.querySelector(
      "unit-display",
    ) as UnitDisplay | null;
    if (unitDisplay) {
      unitDisplay.inputHandler = inputHandler;
    }
    const onboardingOverlay = document.querySelector(
      "onboarding-overlay",
    ) as OnboardingOverlay | null;
    if (onboardingOverlay) {
      onboardingOverlay.inputHandler = inputHandler;
    }

    return new ClientGameRunner(
      lobbyConfig,
      clientID,
      eventBus,
      gameRenderer,
      inputHandler,
      transport,
      worker,
      gameView,
      soundManager,
      userSettings,
      webglBuilder,
      all(...cleanups),
      metrics,
      health,
      new CrowdControlController(
        crowdControl(),
        gameView,
        eventBus,
        gameRenderer.transformHandler,
        glCanvas,
        () => transport.acceptsIntents(),
      ),
      restoredLiveSnapshotTick,
    );
  } catch (err) {
    // The setup error decides what the player sees (e.g. the WebGL gate).
    try {
      all(...cleanups, ...runnerOwned)();
    } catch (cleanupError) {
      console.error(cleanupError);
    }
    throw err;
  }
}

export class ClientGameRunner {
  private myPlayer: PlayerView | null = null;
  private isActive = false;
  private hasStarted = false;
  private isStopped = false;
  private endedByHost = false;

  private turnsSeen = 0;
  // True from a (re)join request until the server's start message answers it.
  // Live turns that land in that window arrive ahead of turnsSeen and are
  // dropped; the start message replays them, so dropping them is expected.
  private awaitingStart = true;
  private lastMousePosition: { x: number; y: number } | null = null;

  private lastMessageTime: number = 0;

  private lastTickReceiveTime: number = 0;
  private currentTickDelay: number | undefined = undefined;
  private healthPaused = false;
  private healthIndicators: GameHealthIndicators | null = null;
  private teardown: Cleanup;
  private stopMonitors: Cleanup = () => {};
  // Called on each Win update that has a winner.
  public onGameOver: () => void = () => {};
  private liveSnapshotScheduler: LiveSnapshotScheduler | null = null;
  private lastTick = 0;
  private wasAliveForSnapshot = false;

  private isPlayerAliveForSnapshot(): boolean {
    return (
      !(this.gameView.config()?.isIntentionalSpectator?.() ?? false) &&
      (this.gameView.myPlayer?.()?.isAlive?.() ?? false)
    );
  }

  private onVisibilityChangeForSnapshot = (): void => {
    if (
      !document.hidden ||
      !this.liveSnapshotScheduler ||
      this.gameView.gameOver?.()
    ) {
      return;
    }
    this.liveSnapshotScheduler.onVisibilityHidden({
      tick: this.lastTick,
      inSpawnPhase: this.gameView.inSpawnPhase(),
      catchingUp: this.gameView.isCatchingUp(),
    });
  };

  private invalidateLiveSnapshots(): void {
    const scheduler = this.liveSnapshotScheduler;
    this.liveSnapshotScheduler = null;
    document.removeEventListener(
      "visibilitychange",
      this.onVisibilityChangeForSnapshot,
    );
    if (scheduler) {
      void scheduler.invalidate();
    } else {
      void liveSnapshotStore.delete(this.lobby.gameID);
    }
  }

  private updateHealth = (): void => {
    const status = this.health.update(performance.now(), {
      catchingUp:
        !this.gameView.config().isReplay() && this.gameView.isCatchingUp(),
      paused: this.healthPaused,
      hidden: document.hidden,
      networkEnabled:
        !this.transport.isLocal && !this.gameView.config().isReplay(),
      active: this.isActive && !this.awaitingStart,
    });
    const indicators = this.healthIndicators;
    if (
      indicators &&
      (indicators.status.highLatency !== status.highLatency ||
        indicators.status.connectionUnstable !== status.connectionUnstable ||
        indicators.status.performance !== status.performance)
    )
      indicators.status = { ...status };
  };

  constructor(
    private lobby: LobbyConfig,
    private clientID: ClientID | undefined,
    private eventBus: ScopedEventBus,
    private renderer: GameRenderer,
    private input: InputHandler,
    private transport: Transport,
    private worker: WorkerClient,
    private gameView: GameView,
    private soundManager: SoundManager,
    private userSettings: UserSettings,
    private webglBuilder: WebGLFrameBuilder | null = null,
    dispose: Cleanup | null = null,
    private metrics: GameMetrics | null = null,
    private health: GameHealth = new GameHealth(),
    private crowdControl: CrowdControlController | null = null,
    initialTurnsSeen = 0,
  ) {
    this.turnsSeen = initialTurnsSeen;
    this.lastMessageTime = Date.now();
    this.teardown = all(
      () => this.eventBus.dispose(),
      () => this.soundManager.dispose(),
      // The bus scope doesn't cover its DOM listeners.
      () => this.input.destroy(),
      () => this.crowdControl?.stop(),
      dispose ?? undefined,
      // Also for a runner never started (lobby left mid-load): nothing else
      // stops its worker.
      () => this.worker.cleanup(),
    );
  }

  /**
   * Determines whether window closing should be prevented.
   *
   * Used to show a confirmation dialog when the user attempts to close
   * the window or navigate away during an active game session.
   *
   * @returns {boolean} `true` if the window close should be prevented
   * (when the player is alive in the game), `false` otherwise
   * (when the player is not alive or doesn't exist)
   */
  public shouldPreventWindowClose(): boolean {
    if (this.isStopped || this.endedByHost) return false;
    // Show confirmation dialog if player is alive in the game, including
    // restored/rejoined players who haven't clicked the map yet.
    return !!(this.myPlayer ?? this.gameView.myPlayer?.())?.isAlive();
  }

  public start() {
    if (this.hasStarted || this.isActive || this.isStopped) return;
    this.hasStarted = true;
    // A resume waiting for a top-up's Plutonium never opens the Store now.
    setGameInProgress(true);

    this.soundManager.playBackgroundMusic();
    console.log("starting client game");

    this.isActive = true;
    this.lastMessageTime = Date.now();
    this.metrics?.start();
    this.health.reset(performance.now());
    this.healthPaused = false;
    this.healthIndicators = new GameHealthIndicators();
    document.body.append(this.healthIndicators);
    const healthTimer = setInterval(this.updateHealth, 250);
    const stopVisibilityListener = on(
      document,
      "visibilitychange",
      this.updateHealth,
    );
    let stopSnapshotListener: Cleanup = () => {};
    if (!this.transport.isLocal && !this.gameView.config().isReplay()) {
      setActiveLiveGameID(this.lobby.gameID);
      clearIntentionalGameExit(this.lobby.gameID);
      this.wasAliveForSnapshot =
        this.turnsSeen > 0 &&
        !(this.gameView.config()?.isIntentionalSpectator?.() ?? false);
      this.liveSnapshotScheduler = new LiveSnapshotScheduler(
        this.lobby.gameID,
        ClientEnv.gitCommit(),
        this.worker,
        liveSnapshotStore,
        { isPlayerAlive: () => this.isPlayerAliveForSnapshot() },
      );
      stopSnapshotListener = on(
        document,
        "visibilitychange",
        this.onVisibilityChangeForSnapshot,
      );
    }
    let connectionCheckInterval: ReturnType<typeof setInterval> | undefined;
    const connectionCheckTimeout = setTimeout(() => {
      connectionCheckInterval = setInterval(
        () => this.onConnectionCheck(),
        1000,
      );
    }, 20000);
    let goToPlayerTimeout: ReturnType<typeof setTimeout> | undefined;
    this.stopMonitors = all(
      () => clearInterval(healthTimer),
      () => clearTimeout(connectionCheckTimeout),
      () => clearInterval(connectionCheckInterval),
      stopVisibilityListener,
      () => {
        this.healthIndicators?.remove();
        this.healthIndicators = null;
        this.health.reset(performance.now());
      },
    );
    this.teardown = all(
      () => (this.isActive = false),
      this.stopMonitors,
      stopSnapshotListener,
      () => {
        this.liveSnapshotScheduler?.stop();
        this.liveSnapshotScheduler = null;
        setActiveLiveGameID(null);
      },
      () => clearTimeout(goToPlayerTimeout),
      () => this.metrics?.stop(),
      this.teardown,
    );
    this.updateHealth();

    this.eventBus.on(MouseUpEvent, (e) => this.inputEvent(e));
    this.eventBus.on(MouseMoveEvent, (e) => this.onMouseMove(e));
    this.eventBus.on(AutoUpgradeEvent, (e) => this.autoUpgradeEvent(e));
    this.eventBus.on(DoBoatAttackEvent, (e) => this.doBoatAttackUnderCursor(e));
    this.eventBus.on(DoGroundAttackEvent, () =>
      this.doGroundAttackUnderCursor(),
    );
    this.eventBus.on(DoRetaliateAttackEvent, () =>
      this.doRetaliateAttackMostRecent(),
    );
    this.eventBus.on(DoRequestAllianceEvent, (e) =>
      this.doRequestAllianceUnderCursor(e),
    );
    this.eventBus.on(DoBreakAllianceEvent, (e) =>
      this.doBreakAllianceUnderCursor(e),
    );
    this.eventBus.on(DoTargetPlayerEvent, (e) =>
      this.doTargetPlayerUnderCursor(e),
    );

    this.renderer.initialize();
    this.input.initialize();
    this.crowdControl?.start();
    this.worker.start((gu: GameUpdateViewData | ErrorUpdate) => {
      if (this.lobby.gameStartInfo === undefined) {
        throw new Error("missing gameStartInfo");
      }
      if ("errMsg" in gu) {
        showErrorModal(
          gu.errMsg,
          gu.stack ?? "missing",
          this.lobby.gameStartInfo.gameID,
          this.clientID,
        );
        console.error(gu.stack);
        this.stop();
        return;
      }
      this.transport.turnComplete();
      gu.updates[GameUpdateType.Hash].forEach((hu: HashUpdate) => {
        this.eventBus.emit(new SendHashEvent(hu.tick, hu.hash));
      });
      this.gameView.update(gu);
      // A Win update with no winner is a cancelled match.
      if (gu.updates[GameUpdateType.Win]?.some((w) => w.winner !== undefined))
        this.onGameOver();
      const pauseUpdates = gu.updates[GameUpdateType.GamePaused];
      if (pauseUpdates?.length) {
        this.healthPaused = pauseUpdates[pauseUpdates.length - 1].paused;
      }
      this.updateHealth();
      this.webglBuilder?.update(this.gameView);
      this.renderer.tick();
      this.updateTabAttention();
      if (gu.tickExecutionDuration !== undefined) {
        this.metrics?.recordTickExecution(gu.tickExecutionDuration);
      }

      this.lastTick = gu.tick;
      if (gu.updates[GameUpdateType.Win]?.length) {
        this.invalidateLiveSnapshots();
      } else if (!this.gameView.gameOver?.()) {
        if (this.liveSnapshotScheduler && !this.gameView.inSpawnPhase()) {
          const alive = this.isPlayerAliveForSnapshot();
          if (alive) {
            this.wasAliveForSnapshot = true;
          } else if (this.wasAliveForSnapshot) {
            this.wasAliveForSnapshot = false;
            void liveSnapshotStore.markPlayerDead(this.lobby.gameID);
          }
        }
        this.liveSnapshotScheduler?.onTick({
          tick: gu.tick,
          inSpawnPhase: this.gameView.inSpawnPhase(),
          catchingUp: this.gameView.isCatchingUp(),
          paused: this.healthPaused,
          tickDurationMs: gu.tickExecutionDuration,
        });
      }

      // Emit tick metrics event for performance overlay
      this.eventBus.emit(
        new TickMetricsEvent(gu.tickExecutionDuration, this.currentTickDelay),
      );

      // Reset tick delay for next measurement
      this.currentTickDelay = undefined;
    });

    const onconnect = () => {
      console.log("Connected to game server!");
      this.awaitingStart = true;
      this.updateHealth();
      void this.transport.rejoinGame(this.turnsSeen);
    };

    let hasGoneToPlayer = false;
    let hasSoughtRandomSpawn = false;
    const onmessage = (message: ServerMessage) => {
      this.lastMessageTime = Date.now();
      if (message.type === "start") {
        console.log("starting game! in client game runner");
        this.awaitingStart = false;
        this.health.recordTurn(performance.now());
        this.updateHealth();

        // A reconnect sends start again; the camera moves to the spawn once.
        if (this.gameView.config().isRandomSpawn() && !hasSoughtRandomSpawn) {
          hasSoughtRandomSpawn = true;
          const goToPlayer = () => {
            const myPlayer = this.gameView.myPlayer();

            if (this.gameView.inSpawnPhase() && !myPlayer?.hasSpawned()) {
              goToPlayerTimeout = setTimeout(goToPlayer, 1000);
              return;
            }

            if (!myPlayer) {
              return;
            }

            if (!this.gameView.inSpawnPhase() && !myPlayer.hasSpawned()) {
              showErrorModal(
                "spawn_failed",
                translateText("error_modal.spawn_failed.description"),
                this.lobby.gameID,
                this.clientID,
                true,
                false,
                "error_modal.spawn_failed.title",
              );
              return;
            }

            this.eventBus.emit(new GoToPlayerEvent(myPlayer, 10));
          };

          goToPlayer();
        }

        for (const turn of message.turns) {
          if (turn.turnNumber < this.turnsSeen) {
            continue;
          }
          while (turn.turnNumber - 1 > this.turnsSeen) {
            this.worker.sendTurn({
              turnNumber: this.turnsSeen,
              intents: [],
            });
            this.turnsSeen++;
          }
          this.worker.sendTurn(turn);
          this.turnsSeen++;
        }
      }
      if (message.type === "desync") {
        if (this.lobby.gameStartInfo === undefined) {
          throw new Error("missing gameStartInfo");
        }
        // Permanently disable live snapshots for this game and clear any cached
        // checkpoint (including in-flight encodes/saves) so reload recovers from turn 0.
        this.invalidateLiveSnapshots();
        showErrorModal(
          `desync from server: ${JSON.stringify(message)}`,
          "",
          this.lobby.gameStartInfo.gameID,
          this.clientID,
          true,
          false,
          "error_modal.desync_notice",
        );
      }
      if (message.type === "error") {
        if (
          message.error === CloseReason.HostEndedMatch ||
          message.error === CloseReason.HostClosedLobby
        ) {
          this.endedByHost = true;
          this.transport.leaveGame();
          this.stopMonitors();
          void showInGameAlert(translateText(message.error)).then(() => {
            exitGame();
          });
        } else {
          showErrorModal(
            message.error,
            message.message,
            this.lobby.gameID,
            this.clientID,
            true,
            false,
            "error_modal.connection_error",
          );
        }
      }
      if (message.type === "pong") {
        const now = performance.now();
        const roundTrip = Math.floor(now) - message.sentAt;
        this.metrics?.recordRoundTrip(roundTrip);
        this.updateHealth();
        this.health.recordRoundTrip(roundTrip, now);
        this.updateHealth();
      }
      if (message.type === "kick_refused") {
        this.eventBus.emit(new KickRefusedEvent(message.target));
      }
      if (message.type === "new_lobby") {
        // The host reused this private lobby: surface the successor id so the
        // group can hop over. NewLobbyPrompt navigates the host and prompts
        // everyone else.
        this.eventBus.emit(new NewLobbyEvent(message.gameID));
      }
      if (message.type === "turn") {
        this.health.recordTurn(performance.now());
        if (
          !this.gameView.inSpawnPhase() &&
          !hasGoneToPlayer &&
          this.gameView.myPlayer() &&
          this.userSettings.goToPlayer()
        ) {
          hasGoneToPlayer = true;
          this.eventBus.emit(new GoToPlayerEvent(this.gameView.myPlayer()!, 8));
        }

        // Track when we receive the turn to calculate delay
        const now = Date.now();
        if (this.lastTickReceiveTime > 0) {
          // Calculate delay between receiving turn messages
          this.currentTickDelay = now - this.lastTickReceiveTime;
          // Only the wire is worth measuring; a local game paces itself.
          if (!this.transport.isLocal) {
            this.metrics?.recordTickInterval(this.currentTickDelay);
          }
        }
        this.lastTickReceiveTime = now;

        if (this.turnsSeen !== message.turn.turnNumber) {
          // Expected while the start message is still on its way (every
          // multiplayer game start hits this); an error once it has arrived.
          (this.awaitingStart ? console.debug : console.error)(
            `got wrong turn have turns ${this.turnsSeen}, received turn ${message.turn.turnNumber}`,
          );
        } else {
          this.worker.sendTurn(
            // Filter out pause intents in replays
            this.gameView.config().isReplay()
              ? {
                  ...message.turn,
                  intents: message.turn.intents.filter(
                    (i) => i.type !== "toggle_pause",
                  ),
                }
              : message.turn,
          );
          this.turnsSeen++;
        }
      }
    };
    this.transport.updateCallback(onconnect, onmessage);
    this.teardown = all(() => this.transport.leaveGame(), this.teardown);
    console.log("sending join game");
    // Rejoin game from the restored snapshot tick (or 0 for a fresh start).
    void this.transport.rejoinGame(this.turnsSeen);
  }

  // Flash the tab while the player still has to pick a spawn and has switched
  // to another tab; the flashing ends once they spawn or the phase is over.
  private updateTabAttention(): void {
    const config = this.gameView.config();
    const canPickSpawn =
      this.gameView.inSpawnPhase() &&
      !config.isRandomSpawn() &&
      !config.isReplay() &&
      !config.isIntentionalSpectator();
    if (!canPickSpawn) {
      tabAttention.release();
      return;
    }
    const me = this.gameView.myPlayer();
    // Before the player shows up in the view, leave any "starting" flash alone.
    if (me === null) return;
    if (me.hasSpawned()) {
      tabAttention.release();
    } else {
      tabAttention.request("spawn");
    }
  }

  // releaseTabAttention is false when disposing a runner for a lobby that was
  // already left: its flash (if any) isn't this runner's to clear anymore.
  public stop(releaseTabAttention: boolean = true) {
    this.isStopped = true;
    if (releaseTabAttention) {
      tabAttention.release();
      // Looks saved from the player panel belong to this game. A runner
      // disposed for a lobby already left skips this: a newer game may be
      // running by now.
      clearSavedLooks();
      setGameInProgress(false);
    }
    this.teardown();
  }

  private inputEvent(event: MouseUpEvent) {
    if (!this.isActive || this.renderer.uiState.ghostStructure !== null) {
      return;
    }
    const cell = this.renderer.transformHandler.screenToWorldCoordinates(
      event.x,
      event.y,
    );
    if (!this.gameView.isValidCoord(cell.x, cell.y)) {
      return;
    }
    console.log(`clicked cell ${cell}`);
    const tile = this.gameView.ref(cell.x, cell.y);
    if (
      this.gameView.isLand(tile) &&
      !this.gameView.hasOwner(tile) &&
      this.gameView.inSpawnPhase() &&
      !this.gameView.config().isRandomSpawn()
    ) {
      this.eventBus.emit(new SendSpawnIntentEvent(tile));
      return;
    }
    if (this.gameView.inSpawnPhase()) {
      return;
    }
    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }
    this.myPlayer
      .actions(tile, [UnitType.TransportShip])
      .then((actions) => {
        if (actions.canAttack) {
          this.eventBus.emit(
            new SendAttackIntentEvent(
              this.gameView.owner(tile).id(),
              this.myPlayer!.troops() * this.renderer.uiState.attackRatio,
            ),
          );
        } else if (this.canAutoBoat(actions.buildableUnits, tile)) {
          this.sendBoatAttackIntent(tile);
        }
      })
      .catch((error) => {
        console.warn("Failed to check boat attack actions:", error);
      });
  }

  private autoUpgradeEvent(event: AutoUpgradeEvent) {
    if (!this.isActive) {
      return;
    }

    const cell = this.renderer.transformHandler.screenToWorldCoordinates(
      event.x,
      event.y,
    );
    if (!this.gameView.isValidCoord(cell.x, cell.y)) {
      return;
    }

    const tile = this.gameView.ref(cell.x, cell.y);

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    if (this.gameView.inSpawnPhase()) {
      return;
    }

    this.findAndUpgradeNearestBuilding(tile);
  }

  private findAndUpgradeNearestBuilding(clickedTile: TileRef) {
    this.myPlayer!.actions(clickedTile, Structures.types)
      .then((actions) => {
        const upgradeUnits: {
          unitId: number;
          unitType: UnitType;
          distance: number;
        }[] = [];

        for (const bu of actions.buildableUnits) {
          if (bu.canUpgrade !== false) {
            const existingUnit = this.gameView
              .units()
              .find((unit) => unit.id() === bu.canUpgrade);
            if (existingUnit) {
              const distance = this.gameView.manhattanDist(
                clickedTile,
                existingUnit.tile(),
              );

              upgradeUnits.push({
                unitId: bu.canUpgrade,
                unitType: bu.type,
                distance: distance,
              });
            }
          }
        }

        if (upgradeUnits.length === 0) {
          return;
        }

        // Upgrade the closest affordable building. But if there's an unaffordable
        // building (any type) that's closer to clickedTile than the best candidate,
        // do nothing — the player clicked on that unaffordable building intending
        // to upgrade it, and we must not spend their gold on a different building.
        const bestUpgrade = findClosestBy(upgradeUnits, (u) => u.distance);
        if (!bestUpgrade) {
          return;
        }

        // Check if any unaffordable building is closer than bestUpgrade
        for (const bu of actions.buildableUnits) {
          if (bu.canUpgrade === false && bu.type !== bestUpgrade.unitType) {
            const myPlayerID = this.myPlayer!.id();
            const closestOfType = this.gameView
              .nearbyUnits(
                clickedTile,
                this.gameView.config().structureMinDist(),
                bu.type,
              )
              .filter(({ unit }) => unit.owner().id() === myPlayerID)
              .sort((a, b) => a.distSquared - b.distSquared)[0];

            if (closestOfType) {
              const dist = this.gameView.manhattanDist(
                clickedTile,
                closestOfType.unit.tile(),
              );
              if (dist <= bestUpgrade.distance) {
                // An unaffordable building of type bu.type is at least as close
                // as bestUpgrade — player clicked on it, not on bestUpgrade.
                return;
              }
            }
          }
        }

        this.eventBus.emit(
          new SendUpgradeStructureIntentEvent(
            bestUpgrade.unitId,
            bestUpgrade.unitType,
          ),
        );
      })
      .catch((error) => {
        console.warn("Failed to check structure upgrade actions:", error);
      });
  }

  private doBoatAttackUnderCursor(e: DoBoatAttackEvent): void {
    const tile = this.actionTile(e.tile);
    if (tile === null) {
      return;
    }

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    this.myPlayer
      .buildables(tile, [UnitType.TransportShip])
      .then((buildables) => {
        if (this.canBoatAttack(buildables) !== false) {
          this.sendBoatAttackIntent(tile);
        } else {
          console.warn(
            "Boat attack triggered but can't send Transport Ship to tile",
          );
        }
      })
      .catch((error) => {
        console.warn("Failed to check boat attack actions:", error);
      });
  }

  private doGroundAttackUnderCursor(): void {
    const tile = this.getTileUnderCursor();
    if (tile === null) {
      return;
    }

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    this.myPlayer
      .actions(tile, null)
      .then((actions) => {
        if (actions.canAttack) {
          this.eventBus.emit(
            new SendAttackIntentEvent(
              this.gameView.owner(tile).id(),
              this.myPlayer!.troops() * this.renderer.uiState.attackRatio,
            ),
          );
        }
      })
      .catch((error) => {
        console.warn("Failed to check ground attack actions:", error);
      });
  }

  private doRetaliateAttackMostRecent(): void {
    if (!this.isActive || this.gameView.inSpawnPhase()) {
      return;
    }

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    const incomingAttacks = this.myPlayer.incomingAttacks().filter((a) => {
      const t = (
        this.gameView.playerBySmallID(a.attackerID) as PlayerView
      ).type();
      return t !== PlayerType.Bot;
    });

    if (incomingAttacks.length === 0) return;

    const mostRecentAttack = incomingAttacks[incomingAttacks.length - 1];

    const attacker = this.gameView.playerBySmallID(
      mostRecentAttack.attackerID,
    ) as PlayerView;
    if (!attacker) return;

    const counterTroops = counterAttackTroops(
      mostRecentAttack.troops,
      this.renderer.uiState.attackRatio * this.myPlayer.troops(),
    );
    this.eventBus.emit(new SendAttackIntentEvent(attacker.id(), counterTroops));
  }

  private doRequestAllianceUnderCursor(e: DoRequestAllianceEvent): void {
    const tile = this.actionTile(e.tile);
    if (tile === null) return;

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    const myPlayer = this.myPlayer;

    const tileOwner = this.gameView.owner(tile);
    if (!tileOwner.isPlayer()) return;
    if (e.playerID !== undefined && tileOwner.id() !== e.playerID) return;
    const recipient = tileOwner as PlayerView;

    myPlayer
      .actions(tile)
      .then((actions) => {
        if (actions.interaction?.canSendAllianceRequest) {
          this.eventBus.emit(
            new SendAllianceRequestIntentEvent(myPlayer, recipient),
          );
        } else if (actions.interaction?.allianceInfo?.canExtend) {
          this.eventBus.emit(new SendAllianceExtensionIntentEvent(recipient));
        }
      })
      .catch((error) => {
        console.warn("Failed to check alliance actions:", error);
      });
  }

  private doBreakAllianceUnderCursor(e: DoBreakAllianceEvent): void {
    const tile = this.actionTile(e.tile);
    if (tile === null) return;

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    const myPlayer = this.myPlayer;

    const tileOwner = this.gameView.owner(tile);
    if (!tileOwner.isPlayer()) return;
    if (e.playerID !== undefined && tileOwner.id() !== e.playerID) return;
    const recipient = tileOwner as PlayerView;

    myPlayer
      .actions(tile)
      .then((actions) => {
        if (actions.interaction?.canBreakAlliance) {
          this.eventBus.emit(
            new SendBreakAllianceIntentEvent(myPlayer, recipient),
          );
        }
      })
      .catch((error) => {
        console.warn("Failed to check alliance actions:", error);
      });
  }

  private doTargetPlayerUnderCursor(e: DoTargetPlayerEvent): void {
    const tile = this.actionTile(e.tile);
    if (tile === null) return;

    if (this.myPlayer === null) {
      if (!this.clientID) return;
      const myPlayer = this.gameView.playerByClientID(this.clientID);
      if (myPlayer === null) return;
      this.myPlayer = myPlayer;
    }

    const tileOwner = this.gameView.owner(tile);
    if (!tileOwner.isPlayer()) return;
    if (e.playerID !== undefined && tileOwner.id() !== e.playerID) return;
    const target = tileOwner as PlayerView;

    this.myPlayer
      .actions(tile)
      .then((actions) => {
        if (actions.interaction?.canTarget) {
          this.eventBus.emit(new SendTargetPlayerIntentEvent(target.id()));
        }
      })
      .catch((error) => {
        console.warn("Failed to check target actions:", error);
      });
  }

  // The tile a player action event names (a panel button), or else the one
  // under the cursor (a keybind).
  private actionTile(tile: TileRef | undefined): TileRef | null {
    if (tile === undefined) return this.getTileUnderCursor();
    if (!this.isActive || this.gameView.inSpawnPhase()) return null;
    return tile;
  }

  private getTileUnderCursor(): TileRef | null {
    if (!this.isActive || !this.lastMousePosition) {
      return null;
    }
    if (this.gameView.inSpawnPhase()) {
      return null;
    }
    const cell = this.renderer.transformHandler.screenToWorldCoordinates(
      this.lastMousePosition.x,
      this.lastMousePosition.y,
    );
    if (!this.gameView.isValidCoord(cell.x, cell.y)) {
      return null;
    }
    return this.gameView.ref(cell.x, cell.y);
  }

  private canBoatAttack(buildables: BuildableUnit[]): false | TileRef {
    const bu = buildables.find((bu) => bu.type === UnitType.TransportShip);
    return bu?.canBuild ?? false;
  }

  private sendBoatAttackIntent(tile: TileRef) {
    if (!this.myPlayer) return;

    this.eventBus.emit(
      new SendBoatAttackIntentEvent(
        tile,
        this.myPlayer.troops() * this.renderer.uiState.attackRatio,
      ),
    );
  }

  private canAutoBoat(buildables: BuildableUnit[], tile: TileRef): boolean {
    if (!this.gameView.isLand(tile)) return false;

    const canBuild = this.canBoatAttack(buildables);
    if (canBuild === false) return false;

    // TODO: honor a global auto-boat enable flag once it exists.
    // if (!this.userSettings.autoBoat()) return false;
    // TODO: honor a global "limit auto-boat to nearby shore" flag once it exists.
    // if (!this.userSettings.autoBoatNearbyOnly()) return true;
    const distanceSquared = this.gameView.euclideanDistSquared(tile, canBuild);
    const limit = 100;
    const limitSquared = limit * limit;
    return distanceSquared < limitSquared;
  }

  private onMouseMove(event: MouseMoveEvent) {
    this.lastMousePosition = { x: event.x, y: event.y };
  }

  private onConnectionCheck() {
    if (this.transport.isLocal) {
      return;
    }
    const now = Date.now();
    const timeSinceLastMessage = now - this.lastMessageTime;
    if (timeSinceLastMessage > 5000) {
      console.log(
        `No message from server for ${timeSinceLastMessage} ms, reconnecting`,
      );
      this.lastMessageTime = now;
      this.transport.reconnect();
    }
  }
}

function showErrorModal(
  error: string,
  message: string | undefined,
  gameID: GameID,
  clientID: ClientID | undefined,
  closable = false,
  showDiscord = true,
  heading = "error_modal.crashed",
) {
  if (document.querySelector("#error-modal")) {
    return;
  }

  reportGameError(error, message, gameID, clientID, heading);

  const translatedError = translateText(error);
  const displayError = translatedError === error ? error : translatedError;

  // The report the player pastes into Discord: shown as-is and copied whole.
  const content = [
    translateText(heading),
    `game id: ${gameID}`,
    `client id: ${clientID}`,
    `Error: ${displayError}`,
    message ? `Message: ${message}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const modal = document.createElement("div");
  modal.id = "error-modal";
  modal.className =
    "fixed inset-0 z-9999 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs";

  const copy = async (e: Event) => {
    const button = e.currentTarget as HTMLButtonElement;
    try {
      await navigator.clipboard.writeText(content);
      button.textContent = translateText("common.copied");
    } catch {
      button.textContent = translateText("common.failed_copy");
    }
  };

  litRender(
    html`
      <div
        class="hud-modal flex max-h-[86dvh] w-full max-w-[560px] flex-col overflow-hidden text-white animate-hud-rise motion-reduce:animate-none"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="error-modal-title"
      >
        ${hudModalHeader({
          title: translateText(heading),
          titleId: "error-modal-title",
          onClose: closable ? () => modal.remove() : undefined,
        })}
        <div class="flex min-h-0 flex-col gap-3 p-4">
          ${
            showDiscord
              ? html`<p class="m-0 text-sm text-white/70">
                  ${translateText("error_modal.paste_discord")}
                </p>`
              : ""
          }
          <pre
            class="m-0 min-h-0 overflow-auto rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-white/85 select-text"
            .textContent=${content}
          ></pre>
          <div class="flex gap-2">
            ${
              // A dialog that can't be closed covers the HUD, Exit included,
              // so it offers the way out itself.
              closable
                ? ""
                : html`<button
                    type="button"
                    class="${HUD_BUTTON_QUIET} flex-1"
                    @click=${() => exitGame()}
                  >
                    ${translateText("error_modal.exit_game")}
                  </button>`
            }
            <button
              type="button"
              class="${HUD_BUTTON_MAIN} flex-1"
              @click=${copy}
            >
              ${translateText("error_modal.copy_clipboard")}
            </button>
          </div>
        </div>
      </div>
    `,
    modal,
  );

  document.body.appendChild(modal);
}
