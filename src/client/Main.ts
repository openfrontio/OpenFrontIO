// First: before any component module fetches the catalog.
import "./ExpectExperiments";
import { GAME_ID_REGEX } from "@openfront/engine-api/Schemas";
import {
  clientAuth,
  isRewardClaimable,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import { GameEnv } from "@openfront/shared/configuration/Env";
import { EventBus } from "@openfront/shared/EventBus";
import { toWireGameStartInfo } from "@openfront/shared/SharedUtil";
import {
  encodeClientAnonymize,
  GameInfo,
  GameRecord,
  GroupTokenEvent,
  LobbyInfoEvent,
  PublicGameInfo,
  WireGameStartInfo,
} from "@openfront/shared/WireSchemas";
import { ClientEnv } from "src/client/ClientEnv";
import { renderNavVersion } from "src/client/GameVersion";
import { responseHasLinkedIdentity } from "./AccountIdentity";
import { adGatekeeper } from "./AdGatekeeper";
import { loadAdmiral, onAdmiralMeasured } from "./Admiral";
import { wasAdmitted } from "./AdmittedLobbies";
import {
  getUserMe,
  invalidateUserMe,
  markMessageSeen,
  markNoticeSeen,
} from "./Api";
import {
  getDesktopSessionState,
  reauthAfterPortalChange,
  retrySteamSignIn,
  userAuth,
  type UserAuth,
} from "./Auth";
import {
  bootInterruptsAllowed,
  CLAIM_PROMPT_KEY,
  claimPromptDue,
  claimPromptStringsReady,
  giftEndingStringsReady,
  isBootDialogOpen,
  joinOwnsInFlightFlag,
  lapseShownAfterDispatch,
  nextBootInterruptResolvingSkinDrop,
  parseClaimPromptStore,
  renewalPushedDueThisLaunch,
  renewalPushedOf,
  renewalPushedStringsReady,
  promotionsPromptDueThisLaunch,
  reportThanksDueThisLaunch,
  reportThanksStringsReady,
  runBootInterrupt,
  steamGrantStringsReady,
  whileBootDialogOpen,
} from "./BootInterrupts";
import type { JoinLobbyResult } from "./ClientGameRunner";
import {
  broadcastFreshUserMe,
  fetchCosmetics,
  getPlayerCosmeticsRefs,
  handlePurchaseReturn,
  resolveCosmetics,
  selectedPatternNameFor,
  subscriptionTier,
  translateCosmetic,
} from "./Cosmetics";
import {
  consumeCreatorCodePath,
  resumePendingCreatorCode,
} from "./CreatorCode";
import { crowdControl } from "./crowdcontrol/CrowdControlService";
import { desktopPresence, type PresencePayload } from "./DesktopPresence";
import { subscribeDesktopSessionRecovery } from "./DesktopSessionRecovery";
import {
  desktopUpdate,
  getDesktopUpdateState,
  isDesktopShell,
  isSteamShell,
  type DesktopUpdateState,
} from "./DesktopShell";
import {
  claimGameClientReload,
  loadGameClient,
  prefetchGameClient,
} from "./GameClientLoader";
import "./FeaturedStream";
import {
  GameModeSelector,
  joinIsGateable,
  reportMultiplayerRefusal,
  shouldBlockJoin,
} from "./GameModeSelector";
import { gamePortal } from "./GamePortal";
import { GameStartingModal } from "./GameStartingModal";
import { reportStalePages } from "./GraphicsCrashMarker";
import { syncHashedEmail } from "./HashedEmail";
import type { HelpModal } from "./HelpModal";
import type { HostLobbyModal as HostPrivateLobbyModal } from "./HostLobbyModal";
import "./HomepagePromos";
import { applyHudOpacity } from "./HudOpacity";
import { applyHudScale } from "./HudScale";
import { showInGameAlert, showInGameConfirm } from "./InGameModal";
import type { JoinLobbyModal } from "./JoinLobbyModal";
import {
  analyticsSession,
  startAnalyticsSession,
} from "./tracking/AnalyticsSession";
// The LangSelector class is used as a type; retain this for registration.
// oxlint-disable-next-line import/no-duplicates -- Required custom-element registration.
import "./LangSelector";
import { LangSelector } from "./LangSelector";
import { initLayout } from "./Layout";
import { loadModal, prefetchModals, whenModalLoaded } from "./LazyModals";
import {
  checkAndPromptLiveSnapshotRejoin,
  clearIntentionalGameExit,
  fetchGameExists,
  getActiveLiveGameID,
  isLiveGameActiveInAnotherTab,
  peekIntentionalGameExit,
  recordIntentionalGameExit,
} from "./LiveSnapshotRejoinPrompt";
import { liveSnapshotStore } from "./LiveSnapshotStore";
import {
  SendKickPlayerIntentEvent,
  SendToggleGameStartTimer,
  SendUpdateGameConfigIntentEvent,
} from "./LobbyEvents";
import type { MatchmakingModal, MatchmakingMode } from "./Matchmaking";
import {
  hideMenuChrome,
  menuChromeIsTornDown,
  restoreMenuChrome,
} from "./MenuChrome";
import { modalRouter } from "./ModalRouter";
import { updateAccountNavButton } from "./NavAccountButton";
import { initNavigation } from "./Navigation";
import { capturePagePin } from "./PagePin";
import { setPurchaseAccountRefresh, watchPlayPurchases } from "./Payments";
import { fallbackPlayerName, LAPSE_NOTICE_KEY } from "./PlayerName";
import { updatePortalNavButton } from "./PortalAccountButton";
import { shouldStartPortalTutorial } from "./PortalTutorial";
import {
  GroupTokenTracker,
  presenceLobbyId,
  withGroupToken,
} from "./PresenceGroup";
import { fetchMyGameXp, fetchProgressionConfig } from "./ProgressionApi";
import { startProvisionalProgress } from "./ProvisionalProgress";
import { consumeRequeueUrl } from "./RequeueUrl";
import type { RewardsModal } from "./RewardsModal";
import {
  ensureServerList,
  redirectToGameVersion,
  setServerListInGame,
  startServerListPolling,
} from "./ServerList";
import type { SinglePlayerModal } from "./SinglePlayerModal";
import {
  giftEndingDue,
  paidFactsOf,
  parseSteamGrantStore,
  recordSteamGrant,
  STEAM_GRANT_NOTICE_KEY,
  steamGrantEndedDue,
  steamGrantWelcomeDue,
} from "./SteamGrantNotices";
import { steamHandoffMode } from "./SteamHandoff";
import type { SteamHandoffModal } from "./SteamHandoffModal";
import {
  isSteamLinkHash,
  parseSteamLinkToken,
  resumePendingSteamLink,
  type PendingLinkModal,
} from "./SteamLink";
import type { SteamLinkModal } from "./SteamLinkModal";
import { steamNoticeDue, steamNoticeStringsReady } from "./SteamNotices";
import { steamSDK } from "./SteamSDK";
import {
  showSteamSkinDrop,
  steamSkinDropDueThisLaunch,
  steamSkinDropWhenClean,
  steamSkinDropStringsReady,
  stillSignedInAs,
  unseenSteamSkinDrop,
} from "./SteamSkinDrop";
import type { SteamSkinDropModal } from "./SteamSkinDropModal";
import type { StoreModal } from "./Store";
import { initTelemetry } from "./Telemetry";
import type { TokenLoginModal } from "./TokenLoginModal";
import { resolveLoginReturn } from "./tracking/LoginTracking";
import {
  clearTurnstilePass,
  hasValidTurnstilePass,
  readTurnstilePassTimestamp,
  recordTurnstilePass,
} from "./TurnstilePass";
import {
  requestTurnstileToken,
  resolveTurnstileToken,
  TURNSTILE_LOAD_FAILED_CODE,
  TurnstileError,
  type TurnstileApi,
  type TurnstileToken,
} from "./TurnstileToken";
// Before the first userMeResponse, for the modals that load after it.
import { loadExperiments } from "./Experiments";
import { startFeedbackPlacement } from "./FeedbackPlacement";
import { classicReplayHref } from "./replay/ReplayEntry";
import {
  parseReplayViewerFollow,
  parseReplayViewerHash,
} from "./replay/ReplayViewerRoute";
import type { ScenarioEditor } from "./scenario/ScenarioEditor";
import {
  parseScenarioEditorHash,
  scenarioEditorAvailable,
} from "./scenario/ScenarioEditorRoute";
import { tabAttention } from "./TabAttention";
import "./UserMeBroadcast";
// The UsernameInput class is used as a type; retain this for registration.
// oxlint-disable-next-line import/no-duplicates -- Required custom-element registration.
import "./UsernameInput";
import {
  promotionsPromptDue,
  promotionsPromptStringsReady,
} from "./Promotions";
import {
  maybeOfferStarterPack,
  starterOfferDeps,
} from "./StarterPackOfferTrigger";
import { UsernameInput } from "./UsernameInput";
import { UserSettings } from "./UserSettings";
import "./components/BannedModal";
import "./components/WarningModal";
import "./components/DesktopStatusBar";
import "./components/MarketingConsentToast";
import "./components/PurchaseNudgeModal";
import {
  installCtrlWheelZoomBlocker,
  installDoubleTapZoomBlocker,
  installSafariPinchZoomBlocker,
} from "./utilities/DisableSafariPinchZoom";
import { playerProfileRouteArgs } from "./utilities/PlayerProfileUrl";
import { applyReducedMotion } from "./utilities/ReducedMotion";
import {
  apexPathFor,
  currentPagePath,
  exitGame,
  flushReloadToast,
  homeHref,
  incrementGamesPlayed,
  presenceMapKey,
  reloadForUpdate,
  translateText,
} from "./Utils";
import { isReplayShellHost } from "./VersionedReplay";

import "./components/DesktopNavBar";
import "./components/Footer";
import "./components/MainLayout";
import "./components/MobileNavBar";
import "./components/PlayPage";
import "./components/baseComponents/Button";
import "./components/baseComponents/Modal";
import "./styles.css";
import "./styles/core/typography.css";
import "./styles/core/variables.css";
import "./styles/layout/container.css";
import "./styles/layout/header.css";

type RampUserProfile = { format: "UUP1"; heid: { sha256: string } };

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    adsEnabled: boolean;
    gtag?: (...args: any[]) => void;
    PageOS: {
      session: {
        newPageView: () => void;
      };
    };
    ramp: {
      que: Array<() => void>;
      passiveMode: boolean;
      spaAddAds: (ads: Array<{ type: string; selectorId?: string }>) => void;
      destroyUnits: (adType: string | string[]) => Promise<void>;
      settings?: {
        slots?: any;
      };
      spaNewPage: (url?: string) => void;
      // Hashed email (HEM): `up` is read once at init, setUserProfile after.
      up?: RampUserProfile;
      setUserProfile: (profile: RampUserProfile) => void;
      spaAds: (config?: {
        ads?: Array<{ type: string; selectorId?: string }>;
        countPageview?: boolean;
        path?: string;
      }) => void;
      // Video ad methods
      onPlayerReady: (() => void) | null;
      addUnits: (units: Array<{ type: string }>) => Promise<void>;
      displayUnits: () => void;
    };
    Bolt: {
      on: (unitType: string, event: string, callback: () => void) => void;
      BOLT_AD_REQUEST_START: string;
      BOLT_AD_IMPRESSION: string;
      BOLT_AD_STARTED: string;
      BOLT_FIRST_QUARTILE: string;
      BOLT_MIDPOINT: string;
      BOLT_THIRD_QUARTILE: string;
      BOLT_AD_COMPLETE: string;
      BOLT_AD_ERROR: string;
      BOLT_AD_PAUSED: string;
      BOLT_AD_CLICKED: string;
      SHOW_HIDDEN_CONTAINER: string;
    };
    currentPageId?: string;
    showPage?: (pageId: string) => void;
  }

  // Extend the global interfaces to include your custom events
  interface DocumentEventMap {
    "join-lobby": CustomEvent<JoinLobbyEvent>;
    "kick-player": CustomEvent;
    toggle_game_start_timer: CustomEvent;
    "join-changed": CustomEvent;
    "open-matchmaking": CustomEvent<{ mode?: MatchmakingMode } | undefined>;
    "matchmaking-requeue": CustomEvent<{ mode?: MatchmakingMode } | undefined>;
    userMeResponse: CustomEvent<UserMeResponse | false>;
    "session-cleared": CustomEvent;
    "session-signed-in": CustomEvent;
    "leave-lobby": CustomEvent;
    "game-starting": CustomEvent;
    "menu-restored": CustomEvent;
    "update-game-config": CustomEvent;
  }
}

export interface JoinLobbyEvent {
  // Multiplayer games only have gameID, gameConfig is not known until game starts.
  gameID: string;
  // GameConfig only exists when playing a singleplayer game.
  gameStartInfo?: WireGameStartInfo;
  // GameRecord exists when replaying an archived game.
  gameRecord?: GameRecord;
  // A singleplayer game resumed from a saved game: the uncompressed snapshot
  // the engine restores instead of starting fresh from gameStartInfo.
  snapshot?: Uint8Array;
  source?: "public" | "private" | "host" | "matchmaking" | "singleplayer";
  publicLobbyInfo?: GameInfo | PublicGameInfo;
  // Watch without playing.
  spectator?: boolean;
  // Host only: the play token the lobby was created under (see createLobby).
  creatorToken?: string;
}

/**
 * The single point where "a match is running" is published.
 *
 * Three consumers, and they must never disagree:
 *   - the `.in-game` body class, which the client's own markup keys off to hide
 *     the footer, the nav bars and the desktop update snackbar;
 *   - the Electron shell's updater, which pauses asset downloads and version
 *     polling in-game so a cache-bust cannot saturate a player's connection
 *     mid-match;
 *   - the server-list heartbeat, which pauses in-game: a running match already
 *     knows its server, so polling /cluster.json through it buys nothing.
 *
 * Every add/remove of that class goes through here. Setting the class without
 * telling the shell leaves the updater's pause dead; telling the shell without
 * setting the class leaves downloads paused at a menu forever.
 *
 * `setInGame` is optional by the shell contract (the web build has no bridge at
 * all, and a Steam shell older than the updater has no such method), and the
 * IPC round trip is fire-and-forget: a rejection must never surface as an
 * unhandled rejection in the client.
 */
function setInGameSignal(inGame: boolean): void {
  document.body.classList.toggle("in-game", inGame);
  setServerListInGame(inGame);
  void desktopUpdate()
    ?.setInGame?.(inGame)
    ?.catch(() => {});
}

class Client {
  private lobbyHandle: JoinLobbyResult | null = null;
  /** The game the replay viewer is showing, once it has replaced the menu. */
  private replayViewerID: string | null = null;
  /**
   * The scenario editor once it has replaced the menu: the element, or the
   * draft it opens while its chunk loads.
   */
  private scenarioEditor: Pick<ScenarioEditor, "draftId"> | null = null;
  /** A join closed the scenario editor; the menu is gone. */
  private menuGoneForJoin = false;
  private eventBus: EventBus = new EventBus();

  private currentUrl: string | null = null;

  private usernameInput: UsernameInput | null = null;

  private hostModal: HostPrivateLobbyModal;
  private joinModal: JoinLobbyModal;
  private readonly gamePortal = gamePortal;
  private activeJoinAbortController: AbortController | null = null;
  private rejoinSnapshotChecked = false;

  private get joinLobbyModal(): JoinLobbyModal {
    const modal = this.loadedJoinModal();
    if (modal) return modal;
    return {
      closeWithoutLeaving: () => {},
      close: () => {},
    } as unknown as JoinLobbyModal;
  }

  private gameModeSelector: GameModeSelector;
  private userSettings: UserSettings = new UserSettings();
  private storeModal: StoreModal;
  private tokenLoginModal: TokenLoginModal;
  private matchmakingModal: MatchmakingModal;
  private rewardsModal: RewardsModal;
  private steamLinkModal: SteamLinkModal;
  private steamHandoffModal: SteamHandoffModal | null = null;
  // The Steam link modal loads on demand (see LazyModals), so it's opened
  // through this, which loads it first.
  private readonly steamLink: PendingLinkModal = {
    openWithToken: async (token) => {
      await loadModal("steam-link-modal");
      await this.steamLinkModal?.openWithToken(token);
    },
    openForCodeEntry: async () => {
      await loadModal("steam-link-modal");
      await this.steamLinkModal?.openForCodeEntry();
    },
  };
  private steamHandoffDeclinedFor: string | null = null;
  private mostRecentJoinEvent: number;
  // A join the player has committed to but that has not reached a lobbyHandle
  // yet. `lobbyHandle` alone does not cover this: a public-lobby join awaits
  // userAuth(), whenSeeded(), getPlayerCosmeticsRefs() and
  // getTurnstileToken() before the handle is assigned, and rewrites the URL
  // only once `join` resolves — so throughout that window the page still looks
  // like a pristine homepage and a /users/@me landing in it would open a
  // confirm over a game that is starting.
  private joinInFlight = false;

  // Presence inputs. A private, hosted or matchmade JoinLobbyEvent carries
  // nothing but the game id, so the server's lobby_info is the only place the
  // client ever learns the map, size and roster -- keep the latest view here
  // and reuse it once the game starts, when no lobby_info arrives any more.
  private presenceDetail: Omit<PresencePayload, "state"> = {};
  private presenceSpectating = false;
  private presenceInGame = false;
  /**
   * Whether the home page is currently torn down for a game.
   *
   * For listeners that may not exist when "game-starting" fires: the event
   * carries no history, so anything registered later cannot tell "no game
   * yet" from "a game started while I was loading". The menu audio chunk is
   * exactly that case.
   *
   * Tracks the menu's state rather than just that prestart happened, because
   * "menu-restored" is as easy to miss as "game-starting": a player who
   * leaves the lobby in place before the chunk lands is back on a live home
   * page, and a flag that only ever latched on would keep the theme off it.
   *
   * Its own flag rather than menuChromeIsTornDown(), which the replay viewer
   * also sets without a "game-starting" to go with it. Set and cleared beside
   * those two dispatches, so it says exactly what a listener needs to know:
   * whether it would already have been disarmed had it been there to hear
   * them.
   */
  private menuTornDown = false;
  // Held apart from presenceDetail because that object is REPLACED wholesale
  // on every lobby_info, and the token rides every one of those (once a
  // second) as well as the start message. Merged back in at emit time; see
  // GroupTokenTracker for why a repeat must not re-emit.
  private readonly presenceGroup = new GroupTokenTracker();

  private turnstileTokenPromise: Promise<TurnstileToken> | null = null;

  async initialize(): Promise<void> {
    // FIRST, ahead of consumeCreatorCodePath() and of handleUrl() below --
    // ahead of every history write this client performs. A page served under
    // `/v/<commit>/` is pinned to that build, and three guards depend on
    // knowing it (isPinnedToAVersion, currentPagePath, ClientGameRunner's
    // version_mismatch branch). The address bar stops being able to answer
    // the moment updateJoinUrlForShare rewrites it to the version-free share
    // URL, so take the value while it is still the URL we were served at.
    // See PagePin.ts.
    capturePagePin();
    // Same reason: the session's entry (join link, creator link) is read from
    // the URL the page was served at.
    startAnalyticsSession();
    // Also before anything reads the hash: a sign-in's return strips its
    // new_account here (see LoginTracking). Its end is sent after the first
    // auth check, below, so that it goes out as the new account.
    const sendLoginReturn = resolveLoginReturn();
    applyHudOpacity(this.userSettings.hudOpacity());
    applyHudScale(this.userSettings);
    applyReducedMotion(this.userSettings);

    flushReloadToast();

    // Stale key still in existing players' storage; nothing reads it.
    localStorage.removeItem("achievements.pushed");

    // A store referral banner / account "copy link" hands out `/c/<code>`.
    // There's nothing to open here yet -- the code only does anything once
    // the player is signed in (resumePendingCreatorCode in onUserMe handles
    // that), so this just stashes it and cleans the URL. See CreatorCode.ts
    // for why an invalid code is silently dropped and the path is stripped
    // either way.
    //
    // Must run before ANY await below (including userAuth()): onUserMe() can
    // fire resumePendingCreatorCode() as soon as getUserMe() settles, and
    // getUserMe() is kicked off right after userAuth() resolves -- racing
    // this against handleUrl() (which used to stash the code) risked
    // consuming an empty stash before the code was ever written, losing the
    // prefill for an already-signed-in visitor hitting /c/CODE directly.
    consumeCreatorCodePath();

    // One mixer for the page: the menu theme here and the SoundManager a game
    // creates later both route through it, so the volume sliders reach both.
    // It and howler are their own chunk, so the page doesn't wait on them. A
    // game that got there first has made the mixer already, and the menu
    // theme has no business starting under it.
    //
    // gameInProgress covers the other order, where this chunk lands while a
    // game is up but before the game client has built a mixer. startMenuMusic
    // only disarms on the "game-starting" it can hear, so arming it in that
    // window would leave it live under a running game, free to start the
    // theme over the gameplay track on the next click or music-volume change.
    // It is still called, so that its "menu-restored" listener exists and a
    // player who leaves the lobby in place gets the theme back.
    //
    // The mixer check stays a skip rather than the same treatment:
    // initAudioMixer disposes whatever is there, so calling it once a game
    // has one would pull the mixer out from under that game.
    Promise.all([
      import("./sound/AudioMixer"),
      import("./sound/MenuMusic"),
    ]).then(
      ([{ audioMixer, initAudioMixer }, { startMenuMusic }]) => {
        if (audioMixer() === null) {
          startMenuMusic(initAudioMixer(this.userSettings), {
            gameInProgress: this.menuTornDown,
          });
        }
      },
      (err) => console.error("Menu audio failed to load:", err),
    );

    // Snapshot the lapse-notice marker SYNCHRONOUSLY, before the first await.
    //
    // Reading it inside onUserMe is too late, and not by a little.
    // <username-input> calls getUserMe() from connectedCallback, ahead of the
    // auth-gated call below, and both share the one in-flight promise — so its
    // .then runs first, announceLapse writes the marker and opens its alert,
    // and by the time onUserMe looks the answer is always "already shown". The
    // rewards popup would then stack on top of the lapse alert, which is the
    // exact collision the sequencer exists to prevent.
    //
    // Re-taken by snapshotLapseMarker() at the top of every path that can
    // re-run onUserMe, again before that path's own await.
    let lapseMarker = localStorage.getItem(LAPSE_NOTICE_KEY);
    const snapshotLapseMarker = () => {
      lapseMarker = localStorage.getItem(LAPSE_NOTICE_KEY);
    };

    void gamePortal.maybeInit();

    // Every exit from a game (win screen, in-game quit, popstate) navigates to
    // "/" and re-runs this, so announcing the menu here also covers "returned
    // to the menu" without hooking each of those paths.
    desktopPresence.set({ state: "menu" });

    // Register modals with the URL router. Lobby modals (join/host) and
    // matchmaking are intentionally omitted — they own their own URL state
    // (path-based) or none at all.
    // Game portals have no checkout: there, store links (a lapsed
    // subscription's prompt, a shared link) are unknown modals, which the
    // router strips.
    if (!gamePortal.isOnGamePortal()) {
      modalRouter.register("store", {
        tag: "store-modal",
        pageId: "page-item-store",
      });
    }
    modalRouter.register("settings", {
      tag: "user-setting",
      pageId: "page-settings",
    });
    modalRouter.register("leaderboard", {
      tag: "leaderboard-modal",
      pageId: "page-leaderboard",
    });
    modalRouter.register("scenarios", {
      tag: "scenario-browser-modal",
      pageId: "page-scenarios",
    });
    // Only the Steam app offers the editor; elsewhere its links are
    // unknown modals, which the router strips.
    if (scenarioEditorAvailable()) {
      modalRouter.register("scenario-editor", {
        tag: "scenario-editor-modal",
        pageId: "page-scenario-editor",
      });
    }
    modalRouter.register("clan", { tag: "clan-modal", pageId: "page-clan" });
    modalRouter.register("account", {
      tag: "account-modal",
      pageId: "page-account",
    });
    // Profile-menu modals: popup style, so no pageId.
    modalRouter.register("account-settings", { tag: "account-settings-modal" });
    modalRouter.register("change-username", { tag: "change-username-modal" });
    modalRouter.register("subscription", { tag: "subscription-modal" });
    modalRouter.register("stats", {
      tag: "game-stats-modal",
      pageId: "page-stats",
    });
    modalRouter.register("profile", {
      tag: "player-profile-modal",
      pageId: "page-profile",
    });
    // The canonical profile link, `/player/<id>` (see playerProfileUrl).
    modalRouter.registerPath("profile", playerProfileRouteArgs);
    modalRouter.register("help", { tag: "help-modal", pageId: "page-help" });
    modalRouter.register("news", { tag: "news-modal" });
    modalRouter.register("language", {
      tag: "language-modal",
      pageId: "page-language",
    });
    modalRouter.register("single-player", {
      tag: "single-player-modal",
      pageId: "page-single-player",
    });
    modalRouter.register("ranked", {
      tag: "ranked-modal",
      pageId: "page-ranked",
    });
    modalRouter.register("detailed-view", {
      tag: "detailed-view-modal",
      pageId: "page-detailed-view",
    });
    modalRouter.register("troubleshooting", {
      tag: "troubleshooting-modal",
      pageId: "page-troubleshooting",
    });
    modalRouter.register("inventory", {
      tag: "inventory-modal",
      pageId: "page-inventory",
    });

    // Kick the server-list fetch off here, before anything below awaits the
    // network, so it overlaps with the rest of boot: by the time a player
    // can click Join or Create the list is already known and the click
    // never waits on a fetch (docs/MultiServer.md, "Server list v2"). It
    // never throws and keeps itself alive with a heartbeat afterwards.
    startServerListPolling();

    // Prefetch turnstile token so it is available when the user joins a lobby.
    // Steam has no Turnstile script and is server-side exempt (a
    // provider="steam" JWT, see planJoinVerify), so skip it — otherwise
    // getTurnstileToken() throws "Failed to load Turnstile script" after its
    // load wait. Not every shell: the Android app has no Steam session, so the
    // server wants a token from it like any browser. Also skip on the
    // versioned replay shells: the replay host may not be on the Turnstile
    // site key's domain allowlist, so rendering the widget there just fails —
    // and replays never send a token anyway (see getTurnstileToken below).
    // Also skip for returning accounts that already hold a valid 6h pass hint.
    this.turnstileTokenPromise = null;
    if (
      !isSteamShell() &&
      !isReplayShellHost(window.location.hostname) &&
      !this.gamePortal.isOnGamePortal()
    ) {
      void userAuth()
        .then((auth) => {
          if (
            auth !== false &&
            clientAuth(auth.claims) === "account" &&
            hasValidTurnstilePass(auth.claims.sub)
          ) {
            return;
          }
          if (
            this.turnstileTokenPromise === null &&
            !this.joinInFlight &&
            this.lobbyHandle === null
          ) {
            const prefetch = getTurnstileToken(undefined, {
              abortOnInteractive: true,
            });
            // A prefetch that fails is not an error anyone has asked about yet:
            // the join path drops it and fetches once more (see getTurnstileToken
            // below), and only that attempt alerts. Mark it handled here so a
            // boot-time rejection nobody is awaiting yet does not surface as an
            // unhandled one.
            prefetch.catch(() => {});
            this.turnstileTokenPromise = prefetch;
          }
        })
        .catch(() => {});
    }

    // Wait for components to render before setting version
    await customElements.whenDefined("mobile-nav-bar");
    await customElements.whenDefined("desktop-nav-bar");

    const openFrontFont = new FontFace(
      "OpenFront",
      `url(${assetUrl("fonts/OpenFront.ttf")})`,
    );
    document.fonts.add(openFrontFont);
    openFrontFont.load().catch(() => {});

    // The tagged version only, so a player's version reads the same across web
    // and Steam. The build's full identity -- the commit on an untagged build,
    // and the shell version on Steam -- is in page-footer instead, where it
    // can be quoted in a bug report without a sha sitting under the logo on
    // the main menu. See renderNavVersion / taggedGameVersion (OPE-387).
    if (renderNavVersion() === 0) {
      console.warn("Game version element not found");
    }

    const langSelector = document.querySelector(
      "lang-selector",
    ) as LangSelector;
    if (!langSelector) {
      console.warn("Lang selector element not found");
    }

    this.usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput;
    if (!this.usernameInput) {
      console.warn("Username input element not found");
    }

    this.gameModeSelector = document.querySelector(
      "game-mode-selector",
    ) as GameModeSelector;

    window.addEventListener("beforeunload", async () => {
      console.log("Browser is closing");
      if (
        this.replayViewerID !== null ||
        this.scenarioEditor !== null ||
        this.menuGoneForJoin
      ) {
        // Leaving the replay viewer or the scenario editor always navigates,
        // so the same applies: nothing else clears the in-game signal they set.
        // menuGoneForJoin: a join closed the editor and goes home without
        // reaching a lobby, so neither the editor nor lobbyHandle is left.
        setInGameSignal(false);
      }
      if (this.lobbyHandle !== null) {
        // Leaving a game by navigating away (the popstate path's
        // `window.location.href = "/"`, or a desktop renderer reload) tears the
        // page down without ever running handleLeaveLobby, so nothing else
        // clears the in-game signal. The body class dies with the document, but
        // the shell's updater lives in the main process and would stay paused
        // forever -- no downloads, no polling -- for the rest of the session.
        setInGameSignal(false);
        this.lobbyHandle.stop(true);
        await gamePortal.gameplayStop();
      }
    });

    // The server's lobby view is the only source for a lobby's real map, size
    // and roster, and the only place the client learns that a play/spectate
    // switch was accepted (the server can refuse it). Both feed presence.
    this.eventBus.on(LobbyInfoEvent, (event) => {
      const config = event.lobby.gameConfig;
      this.presenceDetail = {
        gameType: config?.gameType,
        gameMode: config?.gameMode,
        map: presenceMapKey(config?.gameMap),
        // Seats, not connections: spectators are in the roster but hold none
        // (mirrors LobbyPlayerView and the join modal's own count).
        playerCount: event.lobby.clients?.filter((c) => !c.spectator).length,
        maxPlayers: config?.maxPlayers,
        lobbyId: presenceLobbyId(config, event.lobby.gameID),
      };
      this.presenceSpectating =
        event.lobby.clients?.find((c) => c.clientID === event.myClientID)
          ?.spectator === true;
      this.emitPresence();
    });

    // The game's grouping token, from lobby_info in the lobby or from the
    // start message for someone who joined after it. Spectators get it too:
    // they are in the same group, and it is the shell that decides what a
    // spectator does to the group's size.
    this.eventBus.on(GroupTokenEvent, (event) => {
      if (this.presenceGroup.accept(event.groupToken)) {
        this.emitPresence();
      }
    });

    document.addEventListener("join-lobby", (event) => {
      // A rejected handshake (Turnstile alerts then rejects) never assigns
      // lobbyHandle, so nothing downstream clears the "lobby" presence
      // emitted at the top of the join -- friends would keep being offered a
      // Join into a lobby the player never entered.
      void this.handleJoinLobby(event).catch((error) => {
        this.resetPresenceToMenu();
        // joinInFlight has exactly the same problem: set when the join
        // committed, and cleared only on the two paths that reach a handle.
        // Left set it would silence every boot interrupt for the rest of the
        // session. Guarded on the timestamp so a join that failed after being
        // superseded cannot clear the flag its successor is relying on.
        if (joinOwnsInFlightFlag(this.mostRecentJoinEvent, event.timeStamp)) {
          this.joinInFlight = false;
          // The join closed the scenario editor, which had replaced the
          // menu: nothing is left on the page, so leave as a game does
          // (back to the editor, for its test play).
          if (this.menuGoneForJoin) exitGame();
        }
        console.warn("join-lobby failed:", error);
      });
    });
    document.addEventListener("leave-lobby", this.handleLeaveLobby.bind(this));
    document.addEventListener("kick-player", this.handleKickPlayer.bind(this));
    document.addEventListener(
      "toggle_game_start_timer",
      this.handleToggleGameStartTimer.bind(this),
    );
    document.addEventListener(
      "update-game-config",
      this.handleUpdateGameConfig.bind(this),
    );
    document.addEventListener(
      "open-matchmaking",
      this.handleOpenMatchmaking.bind(this),
    );
    document.addEventListener(
      "matchmaking-requeue",
      this.handleMatchmakingRequeue.bind(this),
    );

    const hlpModal = document.querySelector("help-modal") as HelpModal | null;
    if (!hlpModal) {
      console.warn("Help modal element not found");
    }
    const helpButton = document.getElementById("help-button");
    if (helpButton) {
      helpButton.addEventListener("click", () => {
        loadModal("help-modal").then(
          () => hlpModal?.open(),
          (err) => console.error("help-modal failed to load:", err),
        );
      });
    }
    // Tutorial entry points (play-page card, help page) start the onboarding
    // tutorial; its "Play a solo game" comes back (through ?solo_guide) for a
    // default solo game with the guide on. Neither starts while the username
    // can't play, so the problem stays visible.
    const startSolo = (start: (modal: SinglePlayerModal) => Promise<void>) => {
      // The help modal loads on demand (see LazyModals); until it has, it
      // can't be open.
      if (customElements.get("help-modal") && hlpModal?.isOpen()) {
        hlpModal.close();
      }
      if (this.usernameInput && !this.usernameInput.canPlay()) return;
      whenModalLoaded("single-player-modal", () => {
        // A join started while the chunk loaded: this request is stale.
        if (this.gameUnderway()) return;
        const modal = document.querySelector(
          "single-player-modal",
        ) as SinglePlayerModal | null;
        if (modal) void start(modal);
      });
    };
    document.addEventListener("start-tutorial", () =>
      startSolo((m) => m.startTutorial()),
    );
    document.addEventListener("start-solo-guide", () =>
      startSolo((m) => m.startSoloWithGuide()),
    );

    this.storeModal = document.getElementById("page-item-store") as StoreModal;

    window.addEventListener("showPage", (e: any) => {
      if (typeof e?.detail === "string" && e.detail === "page-play") {
        setTimeout(() => {
          this.refreshStore();
        }, 50);
      }
    });

    this.tokenLoginModal = document.querySelector(
      "token-login",
    ) as TokenLoginModal;
    if (!this.tokenLoginModal) {
      console.warn("Token login modal element not found");
    }

    this.matchmakingModal = document.querySelector(
      "matchmaking-modal",
    ) as MatchmakingModal;
    if (!this.matchmakingModal) {
      console.warn("Matchmaking modal element not found");
    }

    this.rewardsModal = document.querySelector("rewards-modal") as RewardsModal;
    if (!this.rewardsModal) {
      console.warn("Rewards modal element not found");
    }

    this.steamLinkModal = document.querySelector(
      "steam-link-modal",
    ) as SteamLinkModal;
    if (!this.steamLinkModal) {
      console.warn("Steam link modal element not found");
    }

    this.steamHandoffModal = document.querySelector("steam-handoff-modal");

    // Assigned before the userAuth() await below, which can take seconds (on
    // Poki it waits on the SDK): the join-lobby listener is already live, and
    // a lobby clicked meanwhile joined with no modal to show it.
    // Both load on demand (see LazyModals). whenDefined resolves while a
    // modal's module is still evaluating, so they have the bus before
    // whatever loaded them can open them.
    this.hostModal = document.querySelector(
      "host-lobby-modal",
    ) as HostPrivateLobbyModal;
    if (!this.hostModal) {
      console.warn("Host private lobby modal element not found");
    } else {
      void customElements.whenDefined("host-lobby-modal").then(() => {
        this.hostModal.eventBus = this.eventBus;
      });
    }

    this.joinModal = document.querySelector(
      "join-lobby-modal",
    ) as JoinLobbyModal;
    if (!this.joinModal) {
      console.warn("Join lobby modal element not found");
    } else {
      void customElements.whenDefined("join-lobby-modal").then(() => {
        this.joinModal.eventBus = this.eventBus;
      });
    }

    // The XP of games the player died in, still waiting to be scored, shown
    // provisionally on their level until they are. Listening before the
    // first userMeResponse below.
    startProvisionalProgress({
      fetchXp: (gameId) => fetchMyGameXp(gameId),
      loadConfig: fetchProgressionConfig,
      refreshUserMe: broadcastFreshUserMe,
    });
    setPurchaseAccountRefresh(broadcastFreshUserMe);
    crowdControl().resume();
    // Before the first userMeResponse below, which starts the first drain.
    watchPlayPurchases();

    // Counts onUserMe runs: a later one makes its own choice of interrupt.
    let userMeRuns = 0;
    const onUserMe = async (userMeResponse: UserMeResponse | false) => {
      const run = ++userMeRuns;
      if (gamePortal.isOnGamePortal()) {
        void updatePortalNavButton();
      } else {
        updateAccountNavButton(userMeResponse);
      }
      const isAdFree =
        userMeResponse !== false && userMeResponse.player?.adfree === true;
      window.adsEnabled =
        !isAdFree && !gamePortal.isOnGamePortal() && !isDesktopShell();
      syncHashedEmail(userMeResponse, window.adsEnabled).catch((e) =>
        console.warn("Hashed email sync failed", e),
      );
      // Ad-eligible users only: paid/adfree users must never load Admiral (its
      // adblock popup fires autonomously once the payload runs). Start watching
      // adblock state; once a blocker is ever detected the in-game ad is
      // suppressed forever (persisted) — those users are highly ad-sensitive.
      if (window.adsEnabled) {
        loadAdmiral();
        // Admiral's read is more reliable than our DOM bait, so use it as a
        // fast initial signal. A blocker that whitelists this site still shows
        // ads, so "blocked" means adblocking AND not whitelisted.
        onAdmiralMeasured((res) => {
          adGatekeeper.seed(
            res.adblocking === true && res.whitelisted !== true,
          );
        });
        adGatekeeper.start();
      }
      // Once per page load; later broadcasts are no-ops. With ads off there is
      // no adblock reading to wait for.
      analyticsSession().playerKnown(
        userMeResponse === false ? undefined : isAdFree,
        window.adsEnabled ? adGatekeeper : null,
      );
      // Before the dispatch: <username-input> reads this store when it picks
      // the lapse notice's wording, and the record has to be current by then.
      const grantStoreBefore = parseSteamGrantStore(
        localStorage.getItem(STEAM_GRANT_NOTICE_KEY),
      );
      const grantStore = recordSteamGrant(
        grantStoreBefore,
        userMeResponse,
        Date.now(),
      );
      if (grantStore !== grantStoreBefore) {
        localStorage.setItem(
          STEAM_GRANT_NOTICE_KEY,
          JSON.stringify(grantStore),
        );
      }
      // Snapshot in, dispatch and comparison inside — see
      // lapseShownAfterDispatch for why the snapshot cannot be read there.
      const lapseShown = lapseShownAfterDispatch(
        userMeResponse,
        lapseMarker,
        () =>
          document.dispatchEvent(
            new CustomEvent("userMeResponse", {
              detail: userMeResponse,
              bubbles: true,
              cancelable: true,
            }),
          ),
        () => localStorage.getItem(LAPSE_NOTICE_KEY),
      );
      // Re-read, not `grantStore`: a lapse notice that carried the grant
      // sign-off marked it shown from inside the dispatch above.
      const grantStoreAfterDispatch = parseSteamGrantStore(
        localStorage.getItem(STEAM_GRANT_NOTICE_KEY),
      );

      if (userMeResponse !== false) {
        console.log(
          `Your player ID is ${userMeResponse.player.publicId}\n` +
            "Sharing this ID will allow others to view your game history and stats.",
        );

        // Resume a Steam-link flow that was interrupted by a login redirect
        // (Discord/Google OAuth, magic link): the modal stashed either a
        // token or a bare code-entry intent and sent the player to log in
        // via #modal=account, so a login redirect commonly lands back there
        // rather than on a clean "/" — this must NOT be gated on
        // cleanHomepage below. Only resume once login is confirmed:
        // resumePendingSteamLink() consumes the stash on read, so a
        // speculative call while logged out would burn an entry that a
        // *later* successful login should still get to resume.
        //
        // The response is passed in rather than the check being made here:
        // the enclosing `userMeResponse !== false` is NOT that confirmation,
        // because a guest account satisfies it (POST /auth/refresh mints one
        // for any visitor). resumePendingSteamLink owns the real predicate,
        // next to the consumption it protects — see its comment.
        if (resumePendingSteamLink(userMeResponse, this.steamLink)) {
          return;
        }

        // Resume a creator-code binding flow interrupted by the same kind of
        // login redirect (see CreatorCode.ts's stash comment) -- also not
        // gated on cleanHomepage below, for the same reason as steam-link
        // above: the /c/CODE deep link's stash routinely lands back on
        // #modal=account (or wherever the login round-trip returns to)
        // rather than a clean "/".
        if (
          resumePendingCreatorCode((code) => {
            window.location.hash = `modal=account&creatorCode=${encodeURIComponent(code)}`;
          })
        ) {
          return;
        }

        // Popups below only on a clean homepage load, never over a deep link
        // (join URL, #modal=..., #purchase-completed, ...) and never over a
        // lobby the player has already committed to. The lobby guard matters
        // because a /users/@me landing between the click and the handshake
        // still sees a pristine URL — the join only rewrites it once
        // lobbyHandle.join resolves — so without it the confirm opens on top
        // of a game that is starting.
        const homepageIsClean = () =>
          bootInterruptsAllowed(
            window.location,
            isDesktopShell(),
            { joinInFlight: this.joinInFlight, lobbyHandle: this.lobbyHandle },
            getDesktopUpdateState(),
          );

        // One interrupt per boot, chosen by the ordering in BootInterrupts —
        // not by which branch happens to be written first here.
        const { usernameStatus, username, usernameBase, publicId } =
          userMeResponse.player;
        const rewards = userMeResponse.player.rewards ?? [];
        const claimStore = parseClaimPromptStore(
          localStorage.getItem(CLAIM_PROMPT_KEY),
        );
        const steamNotice = steamNoticeDue(
          userMeResponse,
          isSteamShell(),
          Date.now(),
        );
        // The skin popup needs the catalog, which is read only when that
        // popup is the one to show, so every other player and every notice
        // that outranks it skips the request. The page is checked again once
        // it lands: a join can start during the fetch, and a later run (a lost
        // session, a new sign-in) or another account makes this one stale.
        const homepageStillThisProfile = () =>
          homepageIsClean() && userMeRuns === run && stillSignedInAs(publicId);
        const unseenDrop = unseenSteamSkinDrop(
          userMeResponse.steamSkinDrop,
          userMeResponse.noticesSeen ?? [],
        );
        const paid = paidFactsOf(userMeResponse);
        const { interrupt, steamSkinDrop } =
          await nextBootInterruptResolvingSkinDrop(
            {
              // A warning has the screen until it is acknowledged.
              cleanHomepage:
                homepageStillThisProfile() &&
                (userMeResponse.pendingWarnings ?? []).length === 0,
              usernameStatus,
              username,
              usernameBase,
              lapseNoticeDue: lapseShown,
              grantWelcomeDue: steamGrantWelcomeDue(
                grantStoreAfterDispatch,
                userMeResponse,
                Date.now(),
              ),
              grantEndedDue: steamGrantEndedDue(
                grantStoreAfterDispatch,
                userMeResponse,
                Date.now(),
              ),
              grantStringsReady: steamGrantStringsReady(translateText),
              giftEndingDue: giftEndingDue(
                grantStoreAfterDispatch,
                userMeResponse,
                Date.now(),
              ),
              giftEndingStringsReady: giftEndingStringsReady(translateText),
              renewalPushedDue: renewalPushedDueThisLaunch(userMeResponse),
              renewalPushedStringsReady:
                renewalPushedStringsReady(translateText),
              steamNotice,
              steamNoticeStringsReady: steamNoticeStringsReady(translateText),
              // Held rewards can't be claimed yet: on their own they'd open the
              // popup every boot with nothing to do.
              rewardCount: rewards.filter(isRewardClaimable).length,
              claimPromptDue: claimPromptDue(claimStore, Date.now(), publicId),
              claimStringsReady: claimPromptStringsReady(translateText),
              // Not every caller's response went through the schema default.
              reportThanksDue: reportThanksDueThisLaunch(
                userMeResponse.pendingMessages ?? [],
                publicId,
              ),
              reportThanksStringsReady: reportThanksStringsReady(translateText),
              steamSkinDropDue:
                unseenDrop !== null &&
                steamSkinDropDueThisLaunch(publicId, unseenDrop.notice),
              steamSkinDropStringsReady:
                steamSkinDropStringsReady(translateText),
              promotionsPromptDue: promotionsPromptDueThisLaunch(
                promotionsPromptDue(this.userSettings, isSteamShell()),
              ),
              promotionsPromptStringsReady:
                promotionsPromptStringsReady(translateText),
            },
            () =>
              steamSkinDropWhenClean(
                publicId,
                unseenDrop,
                homepageStillThisProfile,
                fetchCosmetics,
                (cosmetics) =>
                  resolveCosmetics(cosmetics, userMeResponse, null),
              ),
          );
        // Only the payer's welcome names a daily amount, so only it waits on
        // the catalog.
        const catalog =
          interrupt === "grant-welcome" && paid !== null
            ? await fetchCosmetics()
            : null;
        // A join or a deep link can land while the catalog loads.
        if (
          interrupt === "grant-welcome" &&
          paid !== null &&
          !bootInterruptsAllowed(
            window.location,
            isDesktopShell(),
            { joinInFlight: this.joinInFlight, lobbyHandle: this.lobbyHandle },
            getDesktopUpdateState(),
          )
        ) {
          return;
        }
        // Nothing else to say this launch: the starter pack offer may take it
        // (OPE-1091). Leaving a finished game reloads the page, so this is
        // also the "back on the homepage" moment.
        // A pending warning or a ban leaves no interrupt chosen too (it makes
        // the homepage "unclean" for them), and must keep the screen to itself.
        const offerBlocked =
          (userMeResponse.pendingWarnings ?? []).length > 0 ||
          Boolean(userMeResponse.ban);
        if (interrupt === null && !offerBlocked) {
          void maybeOfferStarterPack(
            "home",
            {},
            {
              ...starterOfferDeps(),
              userMe: () => userMeResponse,
              // homepageStillThisProfile, not homepageIsClean: a later profile
              // run (a sign-out mid-load) cancels this one, so the offer never
              // shows another account's name or ownership.
              stillWanted: () =>
                homepageStillThisProfile() &&
                !document.body.classList.contains("page-open"),
            },
          );
        }
        await runBootInterrupt(
          interrupt,
          {
            claimStore,
            grantStore: grantStoreAfterDispatch,
            publicId,
            steamNotice,
            steamSkinDrop,
            paid,
            renewalPushed: renewalPushedOf(userMeResponse),
          },
          {
            translate: translateText,
            confirm: (body, heading, confirmText, cancelText) =>
              showInGameConfirm(body, {
                heading,
                // The dialog offers "danger" and "warning" only, and neither
                // of these is a danger.
                variant: "warning",
                confirmText,
                ...(cancelText !== undefined ? { cancelText } : {}),
              }),
            alert: async (body, heading) => {
              await showInGameAlert(body, { heading });
            },
            tierName: (tier) => translateCosmetic("subscriptions", tier),
            dailyPlutonium: (tier) =>
              subscriptionTier(catalog, tier)?.dailyHardCurrency ?? null,
            navigate: (hash) => {
              window.location.hash = hash;
            },
            openRewards: () => {
              // Signed in as for trustRequiredDialog: a linked identity, or a
              // portal sign-in (only the SDK knows that one).
              void (async () => {
                const signedIn =
                  responseHasLinkedIdentity(userMeResponse) ||
                  (gamePortal.isOnGamePortal() &&
                    (await gamePortal.getUserProfile()) !== null);
                whenModalLoaded("rewards-modal", () =>
                  this.rewardsModal?.openWithRewards(rewards, signedIn),
                );
              })();
            },
            storeClaimPrompt: (store) =>
              localStorage.setItem(CLAIM_PROMPT_KEY, JSON.stringify(store)),
            updateSteamGrant: (update) =>
              localStorage.setItem(
                STEAM_GRANT_NOTICE_KEY,
                JSON.stringify(
                  update(
                    parseSteamGrantStore(
                      localStorage.getItem(STEAM_GRANT_NOTICE_KEY),
                    ),
                  ),
                ),
              ),
            markNoticeSeen: (notice) => void markNoticeSeen(notice),
            markMessageSeen: (kind) => void markMessageSeen(kind),
            openSteamSkinDrop: (resolved) =>
              showSteamSkinDrop(
                resolved,
                () => loadModal("steam-skin-drop-modal"),
                () =>
                  document.querySelector<SteamSkinDropModal>(
                    "steam-skin-drop-modal",
                  ),
                homepageStillThisProfile,
              ),
            equipCosmetic: (resolved) =>
              this.userSettings.setSelectedPatternName(
                selectedPatternNameFor(resolved),
              ),
            markPromotionsPromptSeen: () =>
              this.userSettings.markPromotionsPromptSeen(),
            setHidePromotions: (hide) =>
              this.userSettings.setHideSaleBanners(hide),
            now: () => Date.now(),
          },
        );
      }
    };

    // A profile request issued before a logout can still be in flight when the
    // session goes, and its 200 was fetched with a JWT that was valid at the
    // time. Applying it afterwards would put the expired account back in the
    // nav and re-disable ads, so a response is only applied while the session
    // it was fetched under is still current.
    let authGeneration = 0;

    const applyUserMe =
      (generation: number) => (userMeResponse: UserMeResponse | false) => {
        if (generation !== authGeneration) return;
        void onUserMe(userMeResponse);
      };

    // A session dropped in the background — an expired refresh token, a 401 on
    // any endpoint — clears itself deep inside Auth, where none of the above
    // is reachable. Routing it through onUserMe means the nav button, its
    // cached profile and window.adsEnabled all follow, rather than only the
    // components listening for userMeResponse.
    document.addEventListener("session-cleared", () => {
      authGeneration++;
      snapshotLapseMarker();
      void onUserMe(false);
    });

    // Register before initial auth settles: the status bar may already offer
    // Retry while startup is still waiting for its first session.
    subscribeDesktopSessionRecovery(async () => {
      invalidateUserMe();
      snapshotLapseMarker();
      const generation = ++authGeneration;
      const result = await retrySteamSignIn();
      applyUserMe(generation)(result === false ? false : await getUserMe());
    });

    const initialAuthGeneration = authGeneration;
    const initialAuth = await userAuth();
    sendLoginReturn();
    // The player's store experiment groups, in parallel with the profile.
    // Signed out (or on Steam) this settles at once with no request.
    startFeedbackPlacement();
    void loadExperiments().catch(() => undefined);
    if (initialAuth === false) {
      // Not logged in: apply the signed-out profile directly.
      applyUserMe(initialAuthGeneration)(false);
    } else {
      // JWT appears valid: fetch the profile and apply it if still current.
      void getUserMe().then(applyUserMe(initialAuthGeneration));
    }

    // Re-run auth when the player signs into their portal account mid-session.
    // Logout reloads the page, so only login needs handling here.
    void gamePortal.addAuthListener(() => {
      invalidateUserMe();
      snapshotLapseMarker();
      const generation = authGeneration;
      void reauthAfterPortalChange().then((result) =>
        result === false
          ? applyUserMe(generation)(false)
          : getUserMe().then(applyUserMe(generation)),
      );
    });

    // The Android app's in-place Google sign-in before a Play purchase
    // (Auth's googleSignInInPlace) has replaced the session: the same
    // re-read, for the new account.
    document.addEventListener("session-signed-in", () => {
      invalidateUserMe();
      snapshotLapseMarker();
      const generation = ++authGeneration;
      void getUserMe().then(applyUserMe(generation));
    });

    // Subscribe to the bridge directly rather than to the status bar's
    // re-broadcast. The bar subscribes when its element upgrades and the
    // bridge replays the current state immediately, so that event fires long
    // before this code runs (it sits after `await userAuth()`), and a listener
    // added here would miss it. That matters most for a `staged` update, which
    // is persisted across restarts and then never re-emitted -- the gate would
    // sit on a null update state forever. subscribe() replays on subscribe and
    // the updater supports multiple subscribers, so this is safe alongside the
    // bar's own subscription.
    desktopUpdate()?.subscribe((state) => {
      this.desktopUpdateState = state;
    });

    // Attempt to join lobby from the current URL once the document is ready.
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => this.handleUrl());
    } else {
      void this.handleUrl();
    }

    void shouldStartPortalTutorial().then((start) => {
      if (start) document.dispatchEvent(new CustomEvent("start-tutorial"));
    });

    // An invite accepted from outside the app is parked by the shell, because
    // it arrives before this renderer exists. Pull it now that we are alive.
    void desktopPresence
      .consumePendingInvite()
      .then((gameId) => (gameId === null ? undefined : this.openInvite(gameId)))
      .catch(() => undefined);

    // Invites arriving while we are already running. The pushed id is
    // deliberately ignored: the shell parks every invite as well as pushing
    // it, so the push is only a nudge and the parked copy is the single
    // source of truth. Pulling here is what clears it -- otherwise leaving a
    // game (a full page load) would re-run the pull above and force the join
    // modal open on a match that has already finished.
    desktopPresence.subscribeInvites(() => {
      void desktopPresence
        .consumePendingInvite()
        .then((gameId) =>
          gameId === null ? undefined : this.openInvite(gameId),
        )
        .catch(() => undefined);
    });

    let lastHandledHref: string | null = null;

    const onHashUpdate = () => {
      if (lastHandledHref === window.location.href) {
        lastHandledHref = null;
        return;
      }
      lastHandledHref = null;

      if (this.replayViewerID !== null) {
        this.leaveReplayViewer();
        return;
      }
      if (this.scenarioEditor !== null) {
        this.leaveScenarioEditor();
        return;
      }
      // Checked before the join modal is closed below: closing it resets
      // the URL, which would drop the hash before handleUrl reads it.
      const replayViewerID = parseReplayViewerHash(window.location.hash);
      const scenarioEditor = parseScenarioEditorHash(window.location.hash);
      if (replayViewerID !== null || scenarioEditor !== null) {
        // Not over a game that's running, a lobby being waited in, or a join
        // still on its way to one: the viewer (or editor) would open on top
        // of it. Drop the hash, so a reload goes back to the game rather than
        // the viewer. currentUrl is only set once the game starts.
        if (this.gameUnderway()) {
          console.warn(
            `${replayViewerID !== null ? "replay viewer" : "scenario editor"}: ignored, a game is running`,
          );
          history.replaceState(
            null,
            "",
            this.currentUrl ??
              window.location.pathname + window.location.search,
          );
          return;
        }
        // Only the Steam app opens the editor's links. Elsewhere drop the
        // hash, leaving a lobby being waited in alone.
        if (scenarioEditor !== null && !scenarioEditorAvailable()) {
          history.replaceState(
            null,
            "",
            window.location.pathname + window.location.search,
          );
          return;
        }
        if (replayViewerID !== null) void this.openReplayViewer(replayViewerID);
        else if (scenarioEditor!.draft === null) this.openScenarioEditorModal();
        else void this.openScenarioEditor(scenarioEditor!.draft);
        return;
      }
      // Router-managed hash changes (#modal=...) are handled by the router
      // syncing in/out; we don't need to tear down the lobby state for them.
      if (modalRouter.isHashRouted()) {
        modalRouter.routeFromHash();
        return;
      }
      if (modalRouter.closeCurrent()) {
        lastHandledHref = window.location.href;
        return;
      }

      if (this.currentUrl !== null && this.lobbyHandle !== null) return;

      // Reset the UI to its initial state.
      this.loadedJoinModal()?.close();

      onJoinChanged();
    };

    const leaveGame = () => {
      void gamePortal.gameplayStop().then(() => {
        // redirect to the home page
        exitGame({ intentional: true });
      });
    };

    const onPopState = () => {
      // Steam hardware back button fix (Issue #5514):
      // If we navigate back to root on Steam, push state forward so the back button doesn't exit the app
      // and show the blank 'Starting' screen.
      if (
        steamSDK.isOnSteam() &&
        (window.location.hash === "" || window.location.hash === "#")
      ) {
        history.pushState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
      }

      if (this.replayViewerID !== null) {
        this.leaveReplayViewer();
        return;
      }
      if (this.scenarioEditor !== null) {
        this.leaveScenarioEditor();
        return;
      }
      if (this.currentUrl !== null && this.lobbyHandle !== null) {
        console.info("Game is active");
        const activeGameID = getActiveLiveGameID();

        if (!this.lobbyHandle.stop()) {
          console.info("Player is active, ask before leaving game");

          // We can't block navigation on an async confirmation, so restore the
          // history entry immediately and only leave once the player confirms.
          history.pushState(null, "", this.currentUrl);
          void showInGameConfirm(
            translateText("help_modal.exit_confirmation"),
          ).then((isConfirmed) => {
            if (isConfirmed) leaveGame();
          });
          return;
        }

        console.info("Player is not active, leave the game immediately");
        if (activeGameID !== null) {
          recordIntentionalGameExit(`/game/${activeGameID}`);
        }

        leaveGame();
      } else {
        console.info("Game not active, handle hash update");

        onHashUpdate();
      }
    };

    const onJoinChanged = () => {
      if (this.lobbyHandle !== null) {
        void this.handleLeaveLobby();
      }

      // Attempt to join lobby
      void this.handleUrl();
    };

    // Handle browser navigation (back/forward) and manual hash edits.
    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onHashUpdate);
    window.addEventListener("join-changed", onJoinChanged);

    if (
      steamSDK.isOnSteam() &&
      (window.location.hash === "" || window.location.hash === "#")
    ) {
      // Push an initial state so the hardware back button has something to pop,
      // triggering our onPopState trap above instead of exiting the app.
      history.pushState(
        null,
        "",
        window.location.pathname + window.location.search,
      );
    }

    function updateSliderProgress(slider: HTMLInputElement) {
      const percent =
        ((Number(slider.value) - Number(slider.min)) /
          (Number(slider.max) - Number(slider.min))) *
        100;
      slider.style.setProperty("--progress", `${percent}%`);
    }

    document
      .querySelectorAll<HTMLInputElement>(
        "#bots-count, #private-lobby-bots-count",
      )
      .forEach((slider) => {
        updateSliderProgress(slider);
        slider.addEventListener("input", () => updateSliderProgress(slider));
      });
  }

  /**
   * Close the menu's modals and hide its chrome, for something that
   * replaces the menu: a game at prestart, or the replay viewer. Callers
   * dispatch "game-starting" first, so the listeners that stay up through
   * a lobby wait (featured stream, streams feed, menu music) stop too.
   */
  private closeMenu(): void {
    [
      "single-player-modal",
      "game-starting-modal",
      "game-top-bar",
      "help-modal",
      "user-setting",
      // The in-game instance is addressed by id: querySelector("user-setting")
      // above only ever reaches the page's inline one.
      "#game-settings",
      "troubleshooting-modal",
      "inventory-modal",
      "store-modal",
      "language-modal",
      "news-modal",
      "account-button",
      "leaderboard-button",
      "token-login",
      "steam-link-modal",
      "steam-handoff-modal",
      "jj-pack-modal",
      "matchmaking-modal",
      "clan-modal",
      "account-settings-modal",
      "change-username-modal",
      "subscription-modal",
      "lang-selector",
      "scenario-editor-modal",
      "homepage-promos",
    ].forEach((tag) => {
      const modal = document.querySelector(tag) as HTMLElement & {
        close?: () => void;
        isModalOpen?: boolean;
      };
      if (modal?.close) {
        modal.close();
      } else if (modal && "isModalOpen" in modal) {
        modal.isModalOpen = false;
      }
    });
    this.gameModeSelector.stop();
    hideMenuChrome();
  }

  /** A game or lobby is up, or a join is on its way to one. */
  private gameUnderway(): boolean {
    return this.lobbyHandle !== null || this.joinInFlight;
  }

  /**
   * Replace the menu with the replay viewer. Leaving it reloads the page,
   * like leaving a game.
   */
  private async openReplayViewer(gameID: string): Promise<void> {
    // Opening the viewer fires both popstate and hashchange, and both can
    // get here (CrazyGames awaits its SDK first). Only the first opens it.
    if (this.replayViewerID !== null) return;
    this.replayViewerID = gameID;
    let ReplayViewer: typeof import("./replay/ReplayViewer").ReplayViewer;
    try {
      ({ ReplayViewer } = await import("./replay/ReplayViewer"));
    } catch (err) {
      // The viewer's chunk didn't load (a network error, or a deploy that
      // replaced it). The menu is still up, so fall back to the client-side
      // replay. It's a full page load, which also picks up a new deploy.
      console.error("replay viewer failed to load:", err);
      this.replayViewerID = null;
      window.location.assign(classicReplayHref(gameID));
      return;
    }
    // A join may have started while the chunk loaded.
    if (this.gameUnderway()) {
      console.warn("replay viewer: ignored, a game started");
      this.replayViewerID = null;
      return;
    }
    this.replaceMenu();
    setInGameSignal(true);
    const viewer = new ReplayViewer();
    viewer.gameID = gameID;
    viewer.follow = parseReplayViewerFollow(window.location.hash);
    document.body.appendChild(viewer);
  }

  /**
   * The same teardown as starting a game, for a page that replaces the menu
   * (the replay viewer, the scenario editor): the featured stream, ads and
   * menu music stop, and the menu's modals close.
   */
  private replaceMenu(): void {
    const hash = window.location.hash;
    // Set first, as at game prestart: a menu-audio import that finishes
    // later must not start the menu theme under the page.
    this.menuTornDown = true;
    document.dispatchEvent(new CustomEvent("game-starting"));
    // A lobby modal may be open (a #join hash switched to the page): close it
    // the way a game start does, without leaving a lobby it never joined.
    this.loadedHostModal()?.disarmLeaveOnClose();
    this.loadedJoinModal()?.disarmLeaveOnClose();
    this.loadedMatchmakingModal()?.disarmLeaveOnClose();
    this.loadedHostModal()?.closeWithoutLeaving();
    this.loadedJoinModal()?.closeWithoutLeaving();
    this.closeMenu();
    // Closing a modal the router opened clears the hash. Put the page's
    // back, so a reload opens it again.
    if (window.location.hash !== hash) {
      history.replaceState(
        history.state,
        "",
        window.location.pathname + window.location.search + hash,
      );
    }
  }

  /**
   * `#scenario-editor`, the editor's start screen before the modal took it
   * over (an older link, a bookmark), opens the modal.
   */
  private openScenarioEditorModal(): void {
    history.replaceState(
      history.state,
      "",
      window.location.pathname +
        window.location.search +
        "#modal=scenario-editor",
    );
    modalRouter.routeFromHash();
  }

  /**
   * Replace the menu with the scenario editor on a draft. Leaving it reloads
   * the page, like leaving the replay viewer.
   */
  private async openScenarioEditor(draft: string): Promise<void> {
    // Both popstate and hashchange can get here; only the first opens it.
    if (this.scenarioEditor !== null) return;
    const request = { draftId: draft };
    this.scenarioEditor = request;
    let ScenarioEditorClass: typeof ScenarioEditor;
    try {
      ({ ScenarioEditor: ScenarioEditorClass } =
        await import("./scenario/ScenarioEditor"));
    } catch (err) {
      console.error("scenario editor failed to load:", err);
      if (this.scenarioEditor !== request) return;
      this.scenarioEditor = null;
      // Back to the modal, so opening the draft again retries the load.
      if (parseScenarioEditorHash(window.location.hash) !== null) {
        this.openScenarioEditorModal();
      }
      void showInGameAlert(translateText("scenario_editor.load_failed"));
      return;
    }
    // A join may have started while the chunk loaded, and dropped this
    // request even if it has since failed.
    if (this.scenarioEditor !== request || this.gameUnderway()) {
      console.warn("scenario editor: ignored, a game started");
      if (this.scenarioEditor === request) this.scenarioEditor = null;
      return;
    }
    this.replaceMenu();
    setInGameSignal(true);
    const editor = new ScenarioEditorClass();
    editor.draftId = draft;
    this.scenarioEditor = editor;
    document.body.appendChild(editor);
  }

  /**
   * The URL changed under the editor. As for the replay viewer: another
   * draft, or a modal (Back to the editor's), reloads the page, anything
   * else goes home.
   */
  private leaveScenarioEditor(): void {
    const route = parseScenarioEditorHash(window.location.hash);
    // The second of the two events that opened it, or the hash the editor
    // set for the draft it opened.
    if (route !== null && route.draft === this.scenarioEditor?.draftId) return;
    if (route !== null || modalRouter.isHashRouted()) {
      window.location.reload();
    } else {
      window.location.href = homeHref();
    }
  }

  /**
   * The URL changed under the viewer (Back, or an edited hash). The menu
   * isn't there to route it, so load the page again: another replay opens
   * its viewer, anything else goes home, like leaving a game.
   */
  private leaveReplayViewer(): void {
    const gameID = parseReplayViewerHash(window.location.hash);
    // Opening the viewer fires both popstate and hashchange, and the first
    // one opens it. The second still points at the open replay.
    if (gameID === this.replayViewerID) return;
    if (gameID !== null) {
      window.location.reload();
    } else {
      window.location.href = homeHref();
    }
  }

  private async handleUrl() {
    // Portals carry the invite in their own URL, not our hash.
    if (gamePortal.isOnGamePortal()) {
      const lobbyId = await gamePortal.getInviteGameId();
      console.log("got game id", lobbyId);
      if (lobbyId && GAME_ID_REGEX.test(lobbyId)) {
        console.log("game parsed successfully");
        // Wait 2 seconds to ensure all elements are actually loaded,
        // On low end-chromebooks the join modal was not registered in time.
        await new Promise((resolve) => setTimeout(resolve, 2000));
        whenModalLoaded("join-lobby-modal", () => {
          window.showPage?.("page-join-lobby");
          this.joinModal?.open({ lobbyId });
        });
        console.log(`Portal: joining lobby ${lobbyId} from invite param`);
        return;
      }
    }
    void gamePortal.isInstantMultiplayer().then((isInstant) => {
      if (isInstant) {
        console.log(`Portal: hosting instant multiplayer lobby`);
        whenModalLoaded("host-lobby-modal", () => this.hostModal.open());
      }
    });

    const strip = () =>
      history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search,
      );

    const alertAndStrip = (message: string) => {
      void showInGameAlert(message);
      strip();
    };

    const hash = window.location.hash;

    // Decode the hash first to handle encoded characters
    const decodedHash = decodeURIComponent(hash);
    const params = new URLSearchParams(decodedHash.split("?")[1] || "");

    // The replay viewer takes over the page (loaded on demand).
    const replayViewerID = parseReplayViewerHash(hash);
    if (replayViewerID !== null) {
      await this.openReplayViewer(replayViewerID);
      return;
    }
    // So does the scenario editor, in the Steam app only; elsewhere its
    // link is dropped.
    const scenarioEditor = parseScenarioEditorHash(hash);
    if (scenarioEditor !== null) {
      if (!scenarioEditorAvailable()) {
        strip();
        return;
      }
      if (scenarioEditor.draft === null) this.openScenarioEditorModal();
      else await this.openScenarioEditor(scenarioEditor.draft);
      return;
    }

    // The `/c/<code>` share-link path is stashed (and stripped) by
    // consumeCreatorCodePath() at the very start of initialize(), before this
    // method is ever scheduled -- see the comment there for why that has to
    // run ahead of userAuth()/getUserMe() rather than here.

    // Handle different hash sections
    if (decodedHash.startsWith("#purchase-completed")) {
      handlePurchaseReturn(params, {
        strip,
        alertAndStrip,
        alert: (message: string) => showInGameAlert(message),
        openTokenLogin: (token) =>
          whenModalLoaded("token-login", () =>
            this.tokenLoginModal.openWithToken(token),
          ),
        refreshStore: () => this.refreshStore(),
        reload: () => window.location.reload(),
      });
      return;
    }

    if (decodedHash.startsWith("#token-login")) {
      const token = params.get("token-login");

      if (!token) {
        alertAndStrip(translateText("error_modal.login_failed"));
        return;
      }

      strip();
      whenModalLoaded("token-login", () =>
        this.tokenLoginModal.openWithToken(token),
      );
      return;
    }

    // The desktop Electron shell's account-linking gate opens the browser
    // here (see SteamLink.ts for the full handoff). Checked against the raw
    // hash, not decodedHash — parseSteamLinkToken's prefix match is exact
    // and the token itself is opaque, so no decoding is needed or expected.
    const steamLinkToken = parseSteamLinkToken(hash);
    if (steamLinkToken) {
      // Only the token form: the desktop gate opened it in this browser, so
      // the Steam build is on this machine. A typed code can come from a phone.
      this.userSettings.markSteamBuildSeen();
      strip();
      void this.steamLink.openWithToken(steamLinkToken);
      return;
    }

    // Fallback: the gate's browser handoff itself can fail (wrong default
    // browser, an odd Linux setup, Steam's overlay browser), in which case it
    // shows an 8-character code instead and tells the player to enter it on
    // the website. There's no token in that case, so parseSteamLinkToken
    // above returns null — this is the bare `#steam-link` hash the code path
    // lands on instead (see SteamLink.ts's isSteamLinkHash).
    if (isSteamLinkHash(hash)) {
      strip();
      void this.steamLink.openForCodeEntry();
      return;
    }

    // On a versioned replay shell the pathname IS the game id: the worker
    // serves the record's matching build at replay.<domain>/<gameId> (see
    // VersionedReplay.ts).
    if (isReplayShellHost(window.location.hostname)) {
      const replayGameId = window.location.pathname.slice(1);
      if (GAME_ID_REGEX.test(replayGameId)) {
        whenModalLoaded("join-lobby-modal", () => {
          window.showPage?.("page-join-lobby");
          this.joinModal.open({ lobbyId: replayGameId });
        });
        console.log(`joining replay ${replayGameId}`);
        return;
      }
    }

    // Every version's page is also served under /v/<commit>/ (multi-server
    // v2), so the game path may sit behind that prefix.
    const pathMatch = window.location.pathname.match(
      /^(?:\/v\/[^/]+)?\/(?:w\d+\/)?game\/([^/]+)/,
    );
    const lobbyId =
      pathMatch && GAME_ID_REGEX.test(pathMatch[1]) ? pathMatch[1] : null;
    if (lobbyId) {
      const handoff =
        this.steamHandoffDeclinedFor === lobbyId
          ? "none"
          : steamHandoffMode(this.userSettings, window.location.search);
      if (handoff !== "none" && this.steamHandoffModal !== null) {
        const modal = this.steamHandoffModal;
        const decline = () => {
          this.steamHandoffDeclinedFor = lobbyId;
          void this.handleUrl();
        };
        loadModal("steam-handoff-modal").then(
          () => modal.offer(lobbyId, handoff, decline),
          (err) => {
            // Join in the browser rather than leave the link doing nothing.
            console.error("steam-handoff-modal failed to load:", err);
            decline();
          },
        );
        return;
      }
      // Joining needs the API's server list (multi-server v2): the id's
      // letter names the game's server there. No version check: joining an
      // existing game is not starting something new, and the id's letter
      // names its server whatever version that server runs.
      await ensureServerList();
      // A letter this shell's cluster map doesn't know means the map
      // predates the game's deployment (stale CDN shell, or a link into a
      // newer fleet). The apex always serves the freshest map, so re-enter
      // through it; on the apex itself (and dev/desktop) fall through to
      // the join flow's normal not-found handling.
      if (this.redirectUnknownLetterToApex(lobbyId)) return;
      // The game's server may run a different build than this page (a link
      // into a version still draining, or a page served as `latest` after a
      // deploy). Open it at that version's page rather than trying to play
      // it with the wrong bundle. The whole rule -- the loop guard, and the
      // desktop and replay shells that must never be navigated -- lives in
      // redirectToGameVersion.
      if (redirectToGameVersion(lobbyId)) return;
      // ?host means the lobby creator is returning to a successor lobby they
      // reused from the win screen: reopen the host view bound to the existing
      // lobby instead of the join flow. Non-creators who hit this URL still get
      // treated as normal joiners by the server.
      const returningAsHost = new URLSearchParams(window.location.search).has(
        "host",
      );
      if (returningAsHost) {
        // open() reveals the inline page itself (it calls showPage internally).
        // Calling showPage first would open the modal once with no args and
        // spuriously create a lobby before this attach call runs.
        whenModalLoaded("host-lobby-modal", () =>
          this.hostModal.open({ existingLobbyId: lobbyId }),
        );
        console.log(`reopening host lobby ${lobbyId}`);
        return;
      }
      // ?spectate is the watch-only form of the same lobby link, so a cast or
      // an archive can hand out a URL that never takes a player slot.
      const spectate = new URLSearchParams(window.location.search).has(
        "spectate",
      );
      whenModalLoaded("join-lobby-modal", () => {
        window.showPage?.("page-join-lobby");
        this.joinModal.open({ lobbyId, spectate });
      });
      console.log(`${spectate ? "spectating" : "joining"} lobby ${lobbyId}`);
      return;
    }
    // A shared profile link (`/player/<id>`) opens that profile.
    if (modalRouter.routeFromPath()) {
      return;
    }
    if (modalRouter.routeFromHash()) {
      return;
    }
    let handledHomepageAction = false;
    if (decodedHash.startsWith("#affiliate=")) {
      handledHomepageAction = true;
      const affiliateCode = decodedHash.replace("#affiliate=", "");
      strip();
      if (affiliateCode && !gamePortal.isOnGamePortal()) {
        loadModal("store-modal").then(
          () => this.storeModal?.open({ affiliateCode }),
          (err) => console.error("store-modal failed to load:", err),
        );
      }
    }
    if (decodedHash.startsWith("#refresh")) {
      handledHomepageAction = true;
      window.location.href = homeHref();
    }

    if (this.consumeUrlFlag("solo_guide")) {
      handledHomepageAction = true;
      document.dispatchEvent(new CustomEvent("start-solo-guide"));
    }

    const requeueMode = consumeRequeueUrl(window.location, (url) =>
      history.replaceState(null, "", url),
    );
    if (requeueMode !== null) {
      handledHomepageAction = true;
      document.dispatchEvent(
        new CustomEvent("open-matchmaking", {
          detail: { mode: requeueMode },
        }),
      );
    }

    if (!handledHomepageAction && !this.rejoinSnapshotChecked) {
      this.rejoinSnapshotChecked = true;
      void this.maybePromptRejoinLiveSnapshot();
    }
  }

  private async maybePromptRejoinLiveSnapshot(): Promise<void> {
    const canPrompt = (): boolean =>
      bootInterruptsAllowed(
        window.location,
        isDesktopShell(),
        { joinInFlight: this.joinInFlight, lobbyHandle: this.lobbyHandle },
        getDesktopUpdateState(),
      ) &&
      !isBootDialogOpen() &&
      document.querySelector("confirm-dialog") === null;

    await checkAndPromptLiveSnapshotRejoin({
      gitCommit: ClientEnv.gitCommit(),
      canPrompt,
      peekIntentionalExit: peekIntentionalGameExit,
      clearIntentionalExit: clearIntentionalGameExit,
      isGameActiveInOtherTab: isLiveGameActiveInAnotherTab,
      ensureServerList,
      listRejoinableMeta: (commit) =>
        liveSnapshotStore.listRejoinableMeta(commit, {
          allowCommitMismatch: !isDesktopShell(),
        }),
      deleteSnapshot: (gameID) => liveSnapshotStore.delete(gameID),
      checkGameExists: fetchGameExists,
      confirmRejoin: () =>
        whileBootDialogOpen(() =>
          showInGameConfirm(translateText("rejoin_snapshot_prompt.body"), {
            heading: translateText("rejoin_snapshot_prompt.heading"),
            variant: "warning",
            confirmText: translateText("rejoin_snapshot_prompt.rejoin"),
            cancelText: translateText("rejoin_snapshot_prompt.dismiss"),
          }),
        ),
      rejoinGame: (lobbyId) => {
        if (this.redirectUnknownLetterToApex(lobbyId)) return;
        if (redirectToGameVersion(lobbyId)) return;
        whenModalLoaded("join-lobby-modal", () => {
          if (!canPrompt()) return;
          window.showPage?.("page-join-lobby");
          this.joinModal.open({ lobbyId });
        });
      },
    });
  }

  // The lobby modals load on demand (see LazyModals); until one has, it
  // can't be open, so there's nothing to close.
  private loadedJoinModal(): JoinLobbyModal | null {
    return customElements.get("join-lobby-modal") ? this.joinModal : null;
  }

  private loadedHostModal(): HostPrivateLobbyModal | null {
    return customElements.get("host-lobby-modal") ? this.hostModal : null;
  }

  private loadedMatchmakingModal(): MatchmakingModal | null {
    return customElements.get("matchmaking-modal")
      ? this.matchmakingModal
      : null;
  }

  private refreshStore(): void {
    // The store loads on demand (see LazyModals); until it has, there's
    // nothing to refresh.
    if (customElements.get("store-modal")) void this.storeModal?.refresh();
  }

  // True (and drops it from the URL) when the URL carries ?<name>.
  private consumeUrlFlag(name: string): boolean {
    const searchParams = new URLSearchParams(window.location.search);
    if (!searchParams.has(name)) return false;
    searchParams.delete(name);
    history.replaceState(
      null,
      "",
      window.location.pathname +
        (searchParams.toString() ? `?${searchParams.toString()}` : "") +
        window.location.hash,
    );
    return true;
  }

  private desktopUpdateState: DesktopUpdateState | null = null;

  // See the call site in handleUrl. True when a navigation was issued.
  private redirectUnknownLetterToApex(gameID: string): boolean {
    if (!ClientEnv.gameLetterUnknown(gameID)) return false;
    if (isDesktopShell()) return false;
    // With the API's list loaded there is nothing fresher to bounce to: an
    // unknown letter means the game does not exist.
    if (ClientEnv.serverListLoaded()) return false;
    // Only load-balanced deployments have an apex to bounce to; standalone
    // ones (beta, branch previews, dev) have no siteHost injected and fall
    // through to the normal not-found flow, as does the apex shell itself
    // (its map is already the freshest; CDN staleness ages out in minutes).
    const apex = ClientEnv.siteHost();
    if (apex === undefined || window.location.host === apex) return false;
    window.location.href = `https://${apex}${apexPathFor(window.location.pathname)}${window.location.search}`;
    return true;
  }

  /**
   * The real multiplayer gate. The entry-point components dim their own
   * buttons, but EVERY join -- theirs, matchmaking's, a deep link, the
   * host/join modals -- funnels through handleJoinLobby, and most of those
   * never pass a button. Matchmaking is the sharpest case: it dispatches
   * join-lobby itself when a match is found, with no click to intercept, so
   * without this a signed-out player queues, matches, and is closed by the
   * server with the Turnstile error this whole feature exists to replace.
   *
   * The decision itself lives in shouldBlockJoin, which is pure and
   * unit-tested; this adds the shell check, the modal cleanup and the
   * feedback.
   *
   * Both inputs are desktop-only and are read only there. Backend
   * reachability is not among them (OPE-439): by the time a join reaches
   * this funnel its source has already reached a server, so the server-list
   * API being unreachable is no reason to refuse. The lobby cards one step
   * earlier hold to the same rule, so nothing dims or refuses on it there
   * either -- see shouldBlockJoin, and the rule at the top of
   * GameModeSelector.ts.
   *
   * Says why rather than failing silently, matching what the dimmed buttons
   * do.
   */
  private blockedJoin(lobby: JoinLobbyEvent): boolean {
    // The update half applies in every shell; the session half is the Steam
    // sign-in, which only the Steam shell has.
    if (
      !shouldBlockJoin(
        lobby,
        isDesktopShell() ? this.desktopUpdateState : null,
        isSteamShell() ? getDesktopSessionState() : null,
      )
    ) {
      return false;
    }
    // The dispatcher may already have told the player they are in a lobby:
    // JoinLobbyModal dispatches only after it has joined and rendered
    // "joined, waiting", and HostLobbyModal after the server lobby exists.
    // Refusing without closing those would leave the UI claiming a lobby the
    // client never entered, with the game starting without them.
    // Disarm matchmaking before closing any sibling inline modal: BaseModal.close()
    // calls showPage("page-play") even when already closed, which force-closes an
    // open matchmaking modal and would emit leave-lobby for a refused join.
    const closeMatchmaking =
      lobby.source === "matchmaking" && this.loadedMatchmakingModal()?.isOpen();
    if (closeMatchmaking) {
      this.loadedMatchmakingModal()?.disarmLeaveOnClose();
    }
    this.loadedJoinModal()?.close();
    this.loadedHostModal()?.close();
    // Matchmaking dispatches its own join once the server matches it, so a
    // refusal here leaves its modal sitting on "waiting for a game" over a
    // match that will never be entered. closeWithoutLeaving() shuts the queue
    // socket and clears the watchdog without emitting leave-lobby. Scoped to
    // the source that owns that modal: a deep link refused while someone is
    // legitimately queued must not cancel their queue.
    if (closeMatchmaking && this.loadedMatchmakingModal()?.isOpen()) {
      this.matchmakingModal.closeWithoutLeaving();
    }
    // false: the web never refuses here any more, so the only feedback left
    // is the desktop status bar's wiggle -- the bar is already showing the
    // update or session reason that refused this join.
    reportMultiplayerRefusal(false);
    return true;
  }

  private cleanupFailedJoin(event: CustomEvent<JoinLobbyEvent>): void {
    const ownsFlag = this.mostRecentJoinEvent === event.timeStamp;
    if (!ownsFlag) return;

    this.activeJoinAbortController?.abort();
    this.activeJoinAbortController = null;
    const closeMatchmaking =
      event.detail.source === "matchmaking" &&
      this.loadedMatchmakingModal()?.isOpen();
    // Disarm all involved lobby modals before closing any of them so inline
    // showPage("page-play") side effects cannot emit an extra leave-lobby.
    this.loadedHostModal()?.disarmLeaveOnClose();
    this.loadedJoinModal()?.disarmLeaveOnClose();
    if (closeMatchmaking) {
      this.loadedMatchmakingModal()?.disarmLeaveOnClose();
    }
    this.joinLobbyModal.closeWithoutLeaving();
    this.loadedHostModal()?.closeWithoutLeaving();
    if (closeMatchmaking && this.loadedMatchmakingModal()?.isOpen()) {
      this.matchmakingModal.closeWithoutLeaving();
    }
    const startingModal = document.querySelector("game-starting-modal");
    if (startingModal instanceof GameStartingModal) {
      startingModal.hide();
    }
    // handleLeaveLobby only resets the URL once a lobby handle exists.
    history.replaceState(null, "", "/");
    document.dispatchEvent(new CustomEvent("leave-lobby"));
  }

  private async handleJoinLobby(event: CustomEvent<JoinLobbyEvent>) {
    const lobby = event.detail;
    if (this.usernameInput && !this.usernameInput.canPlay()) {
      event.preventDefault();
      if (!this.joinInFlight && this.lobbyHandle === null) {
        this.gameModeSelector?.releaseRefusedJoin(lobby?.gameID);
      }
      // The singleplayer modal shows the starting overlay before dispatching
      // join-lobby; a refused join must release it or it stays over the menu.
      const startingModal = document.querySelector("game-starting-modal");
      if (startingModal instanceof GameStartingModal) {
        startingModal.hide();
      }
      return;
    }
    if (this.blockedJoin(lobby)) {
      event.preventDefault();
      if (!this.joinInFlight && this.lobbyHandle === null) {
        this.gameModeSelector?.releaseRefusedJoin(lobby?.gameID);
      }
      return;
    }
    // Only once the join is actually going ahead: a refused dispatch that
    // bumped this would supersede a legitimate join still awaiting userAuth
    // and cosmetics, stopping it as stale and leaving the player nowhere.
    this.mostRecentJoinEvent = event.timeStamp;
    const joinAbort = new AbortController();
    this.activeJoinAbortController?.abort();
    this.activeJoinAbortController = joinAbort;
    // Cleared on both ways out of the pre-handle window (superseded, or the
    // handle being assigned) and by handleLeaveLobby, which runs its reset
    // above its own lobbyHandle guard precisely because this window exists.
    this.joinInFlight = true;
    // Lazy, so the tag is a plain element until its chunk has loaded.
    if (customElements.get("steam-skin-drop-modal")) {
      document
        .querySelector<SteamSkinDropModal>("steam-skin-drop-modal")
        ?.abandon();
    }

    console.log(`joining lobby ${lobby.gameID}`);
    // Entering a lobby. Singleplayer, public lobbies and replays know their
    // config up front; everything else is filled in by the lobby_info
    // subscription in initialize() a moment later.
    const joinConfig =
      lobby.gameStartInfo?.config ??
      lobby.publicLobbyInfo?.gameConfig ??
      lobby.gameRecord?.info.config;
    const joinInfo = lobby.publicLobbyInfo;
    this.presenceInGame = false;
    this.presenceSpectating = lobby.spectator === true;
    // Dropped here, not on leaving: a game we are joining must never inherit
    // the previous one's group, and singleplayer must carry none at all.
    this.presenceGroup.clear();
    this.presenceDetail = {
      gameType: joinConfig?.gameType,
      gameMode: joinConfig?.gameMode,
      map: presenceMapKey(joinConfig?.gameMap),
      playerCount:
        joinInfo === undefined
          ? undefined
          : "numClients" in joinInfo
            ? joinInfo.numClients
            : joinInfo.clients?.filter((c) => !c.spectator).length,
      maxPlayers: joinConfig?.maxPlayers,
      // Omitted for singleplayer and replays: no server hosts those ids, so
      // advertising one has the shell offer friends a Join that cannot work.
      // The optional field already means "not joinable". presenceLobbyId
      // withholds it for public FFA too, for the same reason the invite
      // button hides there: a friend joining that match is a team.
      lobbyId:
        lobby.source === "singleplayer" || lobby.gameRecord !== undefined
          ? undefined
          : presenceLobbyId(joinConfig, lobby.gameID),
    };
    this.emitPresence();

    if (this.replayViewerID !== null) {
      console.log("joining lobby, tearing down replay viewer");
      this.replayViewerID = null;
      document.querySelector("replay-viewer")?.remove();
      if (parseReplayViewerHash(window.location.hash) !== null) {
        history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
      }
    }
    if (this.scenarioEditor !== null) {
      console.log("joining lobby, tearing down scenario editor");
      // Only the loaded editor has replaced the menu.
      if (this.scenarioEditor instanceof HTMLElement) {
        this.menuGoneForJoin = true;
      }
      this.scenarioEditor = null;
      document.querySelector("scenario-editor")?.remove();
      if (parseScenarioEditorHash(window.location.hash) !== null) {
        history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
      }
    }

    if (this.lobbyHandle !== null) {
      console.log("joining lobby, stopping existing game");
      this.lobbyHandle.stop(true);
      setInGameSignal(false);
    }
    if (lobby.source === "public") {
      // Awaited so the modal opens before the join goes on to close it. A
      // modal that won't load doesn't stop the join.
      await loadModal("join-lobby-modal").catch((err) =>
        console.error("join-lobby-modal failed to load:", err),
      );
      if (joinAbort.signal.aborted) return;
      this.loadedJoinModal()?.open({
        lobbyId: lobby.gameID,
        lobbyInfo: lobby.publicLobbyInfo,
      });
    }
    // Only update URL immediately for private lobbies, not public ones
    if (
      lobby.source !== "public" &&
      lobby.source !== "singleplayer" &&
      !lobby.gameRecord
    ) {
      this.updateJoinUrlForShare(lobby.gameID);
    }
    // Singleplayer runs entirely locally, and the session is only used here
    // for the HUD role — the end-of-game archive establishes its own session
    // via getAuthHeader(). So don't let a token refresh block starting a
    // local game (offline on Steam it waits out the 5s ticket timeout):
    // read the cached JWT and refresh in the background instead.
    const isSingleplayer = lobby.source === "singleplayer";
    if (isSingleplayer) {
      void userAuth();
    }
    const auth = await userAuth(!isSingleplayer);
    if (joinAbort.signal.aborted) return;
    const playerRole = auth !== false ? (auth.claims.role ?? null) : null;
    // Ensure the one-shot Steam name-seed has settled before reading
    // getUsername(), mirroring how getClanCheck() runs in parallel with the
    // handshake. whenSeeded() always resolves (falling back to the generated
    // anon name on failure/timeout), so this can only delay, never block.
    await this.usernameInput?.whenSeeded();
    if (joinAbort.signal.aborted) return;
    // One resolution for the whole join: the name and the verified badge have
    // to describe the same decision, so they are read together rather than
    // asked for separately. Prebuilt starts (replays, singleplayer, scenarios,
    // replay-continue) already carry their resolved player/cosmetics in
    // gameStartInfo or gameRecord, so do not reroll or re-resolve here.
    const hasPrebuiltStart =
      lobby.gameRecord !== undefined || lobby.gameStartInfo !== undefined;
    let joinLobby: typeof import("./ClientGameRunner").joinLobby;
    try {
      ({ joinLobby } = await loadGameClient());
      if (joinAbort.signal.aborted) return;
    } catch (err) {
      // The game's chunk didn't load (a network error, or a deploy that
      // replaced it). A full page load also picks up a new deploy, unless the
      // player has since left or started another join.
      console.error("game client failed to load:", err);
      if (joinAbort.signal.aborted) return;
      if (this.mostRecentJoinEvent !== event.timeStamp) return;
      // The URL names the singleplayer game now, which no server has.
      if (isSingleplayer) history.replaceState(null, "", "/");
      if (claimGameClientReload()) {
        reloadForUpdate();
        return;
      }
      // Go home only once the player has read the alert. Taking the flag
      // also stops beforeunload clearing the editor's in-game signal, so
      // clear it here.
      const menuGone = this.menuGoneForJoin;
      if (menuGone) setInGameSignal(false);
      this.menuGoneForJoin = false;
      this.cleanupFailedJoin(event);
      void showInGameAlert(
        translateText("error_modal.game_client_failed"),
      ).then(() => {
        // Unless the player has joined another game, or opened the editor or
        // a replay, while the alert was up.
        if (
          menuGone &&
          !this.gameUnderway() &&
          this.scenarioEditor === null &&
          this.replayViewerID === null
        ) {
          exitGame();
        }
      });
      return;
    }

    try {
      // Dismissing a managed challenge is a cancelled join: close the lobby
      // modals without a second leave and without an error dialog.
      const cancelJoin = () => this.cleanupFailedJoin(event);
      const turnstileToken = await this.getTurnstileToken(
        lobby,
        auth,
        joinAbort.signal,
        cancelJoin,
      );
      if (joinAbort.signal.aborted) return;

      const userSettings = new UserSettings();
      const aliasStorageKey = `openfront:anonAlias:${lobby.gameID}`;
      const resolveJoinName = (isAnonymized: boolean) => {
        if (hasPrebuiltStart) {
          return this.usernameInput?.resolvedName() ?? fallbackPlayerName();
        }
        if (isAnonymized) {
          try {
            const cached = sessionStorage.getItem(aliasStorageKey);
            if (cached !== null) {
              return { name: cached, verified: false };
            }
          } catch {
            // Ignore private-mode / storage access errors.
          }
        }
        const next =
          this.usernameInput?.rerollIfAnonymized() ?? fallbackPlayerName();
        if (isAnonymized) {
          try {
            sessionStorage.setItem(aliasStorageKey, next.name);
          } catch {
            // Ignore storage quota / private-mode errors.
          }
        }
        return next;
      };
      let anonymized = !hasPrebuiltStart && userSettings.anonymizeToggle();
      let resolvedName = resolveJoinName(anonymized);
      let cosmetics = hasPrebuiltStart
        ? {}
        : await getPlayerCosmeticsRefs({
            verified: resolvedName.verified,
            anonymized,
          });
      if (joinAbort.signal.aborted) return;

      if (!hasPrebuiltStart && userSettings.anonymizeToggle() !== anonymized) {
        anonymized = userSettings.anonymizeToggle();
        resolvedName = resolveJoinName(anonymized);
        cosmetics = await getPlayerCosmeticsRefs({
          verified: resolvedName.verified,
          anonymized,
        });
        if (joinAbort.signal.aborted) return;
      }

      const anonymize = anonymized
        ? encodeClientAnonymize({
            hideClanTagInTeams: userSettings.anonymizeHideClanTagInTeams(),
            hideCard: userSettings.anonymizeCosmeticsMode() !== "unchanged",
          })
        : undefined;

      if (this.mostRecentJoinEvent !== event.timeStamp) return;

      const passPersistentId =
        auth !== false &&
        clientAuth(auth.claims) === "account" &&
        ClientEnv.env() !== GameEnv.Dev &&
        !isSteamShell() &&
        joinIsGateable(lobby) &&
        !wasAdmitted(lobby.gameID)
          ? auth.claims.sub
          : null;
      const attemptPassTimestamp =
        passPersistentId !== null
          ? (readTurnstilePassTimestamp(passPersistentId) ?? Date.now())
          : undefined;

      const newLobbyHandle = joinLobby(this.eventBus, {
        gameID: lobby.gameID,
        cosmetics,
        anonymize,
        turnstileToken,
        ...(passPersistentId !== null
          ? {
              onTurnstileTokenAdmitted: () =>
                recordTurnstilePass(passPersistentId),
              refreshTurnstileToken: (signal?: AbortSignal) => {
                clearTurnstilePass(passPersistentId, attemptPassTimestamp);
                return resolveTurnstileToken({
                  prefetch: null,
                  requestFresh: freshTurnstileRequester(cancelJoin),
                  signal,
                  forceFresh: true,
                });
              },
            }
          : {}),
        playerName: resolvedName.name,
        playerClanTag: this.usernameInput?.getClanTag() ?? null,
        clanTagCheck: this.usernameInput?.getClanCheck(),
        playerRole,
        gameStartInfo:
          lobby.gameStartInfo ??
          // Replays simulate from the archived record; re-apply the server's
          // wire blanking or team games desync (see toWireGameStartInfo).
          (lobby.gameRecord
            ? toWireGameStartInfo(lobby.gameRecord.info)
            : undefined),
        gameRecord: lobby.gameRecord,
        snapshot: lobby.snapshot,
        spectator: lobby.spectator,
        creatorToken: lobby.creatorToken,
      });

      if (this.mostRecentJoinEvent !== event.timeStamp) {
        newLobbyHandle.stop(true);
        console.warn("Join requested, but was superseded");
        // Deliberately NOT clearing joinInFlight. Being here means a newer join
        // has already set it, after this one did, so the flag is that join's and
        // clearing it would re-open the boot interrupts over a lobby the player
        // has committed to. The newer join clears it on its own exits, and if it
        // has already finished, lobbyHandle is the guard. Same ownership rule as
        // joinOwnsInFlightFlag, which is false by construction on this branch.
        return;
      }

      this.lobbyHandle = newLobbyHandle;
      // From here lobbyHandle is the guard.
      this.joinInFlight = false;
      this.menuGoneForJoin = false;
      this.activeJoinAbortController = null;
    } catch (error) {
      if (joinAbort.signal.aborted) return;
      console.warn("Join failed before handle was assigned:", error);
      const menuGone = this.menuGoneForJoin;
      if (menuGone) setInGameSignal(false);
      this.menuGoneForJoin = false;
      this.cleanupFailedJoin(event);
      if (!(error instanceof TurnstileError)) {
        void showInGameAlert(
          translateText("error_modal.game_client_failed"),
        ).then(() => {
          if (
            menuGone &&
            !this.gameUnderway() &&
            this.scenarioEditor === null &&
            this.replayViewerID === null
          ) {
            exitGame();
          }
        });
      } else if (menuGone) {
        exitGame();
      }
      return;
    }

    void this.lobbyHandle.prestart.then(() => {
      // The game is actually starting now (lobby wait is over). Let listeners that stay up
      // through the wait (e.g. the featured-stream panel) hide at this point instead of on join.
      this.menuTornDown = true;
      document.dispatchEvent(new CustomEvent("game-starting"));
      // Flash the tab if the player has switched away while waiting; the game
      // runner takes over (and stops it) once the spawn phase is under way.
      tabAttention.request("starting");
      // Earliest point the lobby is provably closed: the server has stopped
      // broadcasting lobby_info and refuses new seats, so the shell must stop
      // advertising this as joinable even though terrain is still loading.
      this.presenceInGame = true;
      this.emitPresence();
      console.log("Closing modals");
      if (this.usernameInput) {
        // fix edge case where username-validation-error is re-rendered and hidden tag removed
        this.usernameInput.validationError = "";
      }
      document
        .getElementById("username-validation-error")
        ?.classList.add("hidden");
      // Disarm BOTH lobby modals before closing either: closing any
      // page-modal navigates via showPage, which force-closes the currently
      // visible page — the other lobby modal. If that one is still armed,
      // its onClose leaves the lobby and disconnects the player mid
      // game-start (host or joiner, depending on close order).
      this.loadedHostModal()?.disarmLeaveOnClose();
      this.loadedJoinModal()?.disarmLeaveOnClose();
      this.loadedMatchmakingModal()?.disarmLeaveOnClose();
      this.loadedHostModal()?.closeWithoutLeaving();
      this.loadedJoinModal()?.closeWithoutLeaving();
      this.closeMenu();

      gamePortal.loadingStart();

      // show when the game loads
      const startingModal = document.querySelector(
        "game-starting-modal",
      ) as GameStartingModal;
      if (startingModal && startingModal instanceof GameStartingModal) {
        startingModal.show();
      }
    });

    void this.lobbyHandle.join.then(() => {
      this.loadedJoinModal()?.closeWithoutLeaving();
      this.gameModeSelector.stop();
      incrementGamesPlayed();

      hideMenuChrome();

      if (window.PageOS?.session?.newPageView) {
        window.PageOS.session.newPageView();
      }
      gamePortal.loadingStop();
      void gamePortal.gameplayStart();
      setInGameSignal(true);

      const lobbyIdHidden = !this.userSettings.lobbyIdVisibility();
      if (
        isReplayShellHost(window.location.hostname) ||
        isSingleplayer ||
        lobby.gameRecord !== undefined
      ) {
        // Keep the canonical replay URL (replay.<domain>/<gameId>): the
        // /game/<id> shape and the #refresh trampoline only exist on the
        // game-server origin, so rewriting here would leave a URL that 404s
        // when reloaded or shared (see VersionedReplay.ts).
        history.pushState(null, "", window.location.pathname);
      } else {
        // Ensure there's a homepage entry in history before adding the lobby entry
        if (window.location.hash === "" || window.location.hash === "#") {
          history.replaceState(null, "", window.location.origin + "#refresh");
        }
        history.pushState(
          null,
          "",
          currentPagePath(
            lobbyIdHidden
              ? "/streamer-mode"
              : `${ClientEnv.gamePath(lobby.gameID)}?live`,
          ),
        );
      }

      // Store current URL for popstate confirmation
      this.currentUrl = window.location.href;
    });
  }

  // State is derived rather than passed in so every caller agrees on what
  // "spectating" outranks. Emitting is idempotent -- the shell diffs -- so
  // callers never have to know whether anything actually changed.
  private emitPresence() {
    desktopPresence.set(
      withGroupToken(
        {
          state: this.presenceSpectating
            ? "spectating"
            : this.presenceInGame
              ? "game"
              : "lobby",
          ...this.presenceDetail,
        },
        this.presenceGroup.current(),
      ),
    );
  }

  // The starter pack offer on a return to the menu without a reload (the
  // replay host's in-place leave). Most returns reload instead, and the
  // launch path offers it there. Waits a moment for the homepage to settle,
  // and gives up if a page or lobby has opened by then.
  private offerStarterPackOnReturn(): void {
    setTimeout(() => {
      void maybeOfferStarterPack(
        "home",
        {},
        {
          ...starterOfferDeps(),
          // Popup modals (News, account settings) set #modal= but not
          // page-open, and a join sets joinInFlight before any of that.
          stillWanted: () =>
            !menuChromeIsTornDown() &&
            this.lobbyHandle === null &&
            !this.joinInFlight &&
            !new URLSearchParams(window.location.hash.slice(1)).has("modal") &&
            !document.body.classList.contains("page-open"),
        },
      );
    }, 800);
  }

  // Back to the menu, forgetting the lobby we were describing so a later one
  // cannot inherit its map or roster.
  private resetPresenceToMenu() {
    this.presenceDetail = {};
    this.presenceSpectating = false;
    this.presenceInGame = false;
    this.presenceGroup.clear();
    desktopPresence.set({ state: "menu" });
  }

  // An invite lands the player exactly where a /game/<id> link would. The
  // shell validated the id already; re-checking keeps the invariant next to
  // the modal that trusts it.
  private async openInvite(gameId: string): Promise<void> {
    if (!GAME_ID_REGEX.test(gameId)) return;
    // An invite can arrive mid-match, unlike the CrazyGames invite this path
    // was modelled on, which only ever runs at cold start. Force-opening the
    // join UI would leave it overlaying a game whose socket and render loop
    // keep running underneath. Same rule the back-button exit uses: stop
    // silently when the player is not active, ask first when they are, and
    // drop the invite entirely if they decline.
    if (this.lobbyHandle !== null) {
      // stop() without force is the codebase's "is the player actually in
      // this?" test: it tears the game down and returns true when they are
      // not, and refuses (returning false) when they are.
      if (!this.lobbyHandle.stop()) {
        const confirmed = await showInGameConfirm(
          translateText("help_modal.exit_confirmation"),
        );
        if (!confirmed) return;
      }
      // Navigate rather than leaving in place. handleLeaveLobby() was only
      // ever called during the pre-start lobby wait; every exit from a
      // STARTED game goes through a full location.href navigation, and it is
      // that reload -- not handleLeaveLobby -- which restores the started-game
      // teardown. Two pieces of it have no in-place restore path:
      // gameModeSelector.stop() (line ~1139/1157) kills the public lobby
      // socket, whose start() is only ever called from connectedCallback();
      // and the same block hides every .ad element, which nothing ever
      // un-hides. Leaving in place therefore stranded the player on a
      // homepage with a frozen lobby list and no ad rails whenever the join
      // did not complete -- modal closed, or lobby full/already started.
      //
      // Navigating to the lobby's own /game/<id> URL rather than "/" means
      // the invite survives the reload without needing to be stashed: the
      // path parser in handleUrl() opens the join modal on the way back up,
      // which is the same route a shared lobby link takes.
      // The /w<n>/game/<id> shape only exists on the game-server origin, so
      // this root-relative navigation must not run on the replay shell host --
      // it would resolve against replay.<domain>, 404, and lose the invite,
      // which consumePendingInvite() has already taken. Same guard, for the
      // same reason, as handleJoinLobby and updateJoinUrlForShare above.
      //
      // Not reachable from the desktop shell today: it classifies every
      // https:// URL as open-externally, so redirectToVersionedShell() hands
      // the replay host to the OS browser and this window stays on
      // app://openfront/. That is a policy in a different repo though, and
      // nothing here would notice if it changed -- so guard rather than depend
      // on it. On the replay host, fall back to the in-place leave.
      if (!isReplayShellHost(window.location.hostname)) {
        this.resetPresenceToMenu();
        window.location.href = currentPagePath(ClientEnv.gamePath(gameId));
        return;
      }
      await this.handleLeaveLobby();
    }
    // The modal loads on demand (see LazyModals).
    whenModalLoaded("join-lobby-modal", () => {
      window.showPage?.("page-join-lobby");
      this.joinModal?.open({ lobbyId: gameId });
    });
    console.log(`joining lobby ${gameId} from desktop invite`);
  }

  private updateJoinUrlForShare(lobbyId: string) {
    const lobbyIdHidden = !this.userSettings.lobbyIdVisibility();
    let targetUrl: string;
    if (isReplayShellHost(window.location.hostname)) {
      // Keep the canonical replay URL (replay.<domain>/<gameId>): the
      // /game/<id> shape only exists on the game-server origin, so rewriting
      // here would leave a URL that 404s when reloaded or shared (see
      // VersionedReplay.ts).
      targetUrl = window.location.pathname;
    } else {
      // Version-free on purpose, unlike the in-game entry below: this is the
      // URL people copy out of the address bar to invite someone, and a
      // recipient must be routed to the version the GAME'S server runs
      // (handleUrl -> redirectToGameVersion), not pinned to whatever this
      // page happens to be serving.
      targetUrl = lobbyIdHidden
        ? "/streamer-mode"
        : ClientEnv.gamePath(lobbyId);
    }
    const currentUrl = window.location.pathname;

    if (currentUrl !== targetUrl) {
      history.replaceState(null, "", targetUrl);
    }
  }

  private async handleLeaveLobby(event?: CustomEvent) {
    const wasJoining = this.joinInFlight;
    this.activeJoinAbortController?.abort();
    this.activeJoinAbortController = null;
    this.gameModeSelector?.resetJoinState();
    // Above the lobbyHandle guard on purpose. Presence goes to "lobby" when
    // the join starts, but lobbyHandle is only assigned once the handshake
    // finishes; a modal closed during that window dispatches leave-lobby and
    // takes the early return below, stranding the shell on a lobby the player
    // is not in. Leaving in place also means no navigation follows to reset it.
    this.resetPresenceToMenu();
    // Above the guard for the same reason resetPresenceToMenu is: a modal
    // closed during the pre-handle window dispatches leave-lobby and returns
    // early, which would otherwise strand the flag set forever.
    this.joinInFlight = false;
    // And supersede whatever join is still in flight. Clearing the flag alone
    // says the player is not joining while the join carries on to assign a
    // handle and start the game they just left; bumping the timestamp makes
    // that join take the superseded branch above and stop itself. Pre-existing
    // on main -- the flag only made it visible. performance.now() is the same
    // clock Event.timeStamp comes from, so this is always newer than any join
    // already under way and older than any dispatched after it.
    this.mostRecentJoinEvent = performance.now();

    if (this.lobbyHandle === null) {
      if (wasJoining) {
        const canceledLobby = event?.detail?.lobby;
        const pathname = window.location.pathname;
        const matchesCanceledLobby =
          typeof canceledLobby === "string"
            ? pathname === ClientEnv.gamePath(canceledLobby) ||
              pathname === "/streamer-mode"
            : pathname.startsWith("/join/") || pathname === "/streamer-mode";
        if (matchesCanceledLobby) {
          try {
            history.replaceState(null, "", "/");
          } catch (e) {
            console.warn("Failed to restore URL on leave:", e);
          }
        }
      }
      // The join closed the scenario editor, which had replaced the menu, and
      // ended before reaching a lobby: nothing is left on the page, so leave as
      // a game does (back to the editor, for its test play).
      if (this.menuGoneForJoin) exitGame();
      return;
    }
    console.log("leaving lobby, cancelling game");
    this.lobbyHandle.stop(true);
    this.lobbyHandle = null;
    this.currentUrl = null;
    const startingModal = document.querySelector("game-starting-modal");
    if (startingModal instanceof GameStartingModal) {
      startingModal.hide();
    }

    try {
      history.replaceState(null, "", "/");
    } catch (e) {
      console.warn("Failed to restore URL on leave:", e);
    }

    setInGameSignal(false);

    // The inverse of the game-start teardown. Every other exit from a started
    // game navigates, and the reload did this implicitly; this path leaves in
    // place, so it has to do it explicitly (OPE-255). It lives here rather
    // than in openInvite() because handleLeaveLobby is reached from several
    // places and any of them could be the next to hit it after a teardown.
    //
    // The gate asks whether the chrome is torn down, NOT whether we were
    // in-game: the teardown happens at prestart while the in-game signal is
    // only set at join, so gating on the signal missed a leave landing in the
    // window between them. Because the gate no longer reads that signal, it
    // does not matter that setInGameSignal(false) has already run above.
    if (menuChromeIsTornDown()) {
      this.gameModeSelector?.start();
      restoreMenuChrome();
      // The counterpart to "game-starting", and the only signal that the home
      // page is live again without a navigation. MenuMusic tore its gesture
      // listeners down at prestart and needs them back, or the menu theme is
      // silent for the rest of the session.
      this.menuTornDown = false;
      document.dispatchEvent(new CustomEvent("menu-restored"));
      this.offerStarterPackOnReturn();
    }

    if (this.loadedJoinModal()?.isOpen()) {
      this.joinModal.close();
      if (
        event?.detail.cause === "full-lobby" ||
        event?.detail.cause === "game-started"
      ) {
        window.dispatchEvent(
          new CustomEvent("show-message", {
            detail: {
              message: translateText("public_lobby.join_timeout"),
              color: "red",
              duration: 3500,
            },
          }),
        );
      }
    }

    void gamePortal.gameplayStop();
  }

  // Puts the player back into the ranked queue. From a pre-start match
  // cancellation the matchmaking modal is still open and rejoins in place,
  // keeping its mode. From a finished game (WinModal passes the mode) the
  // page needs the reload teardown, so navigate home with the requeue
  // param and let consumeRequeueUrl() reopen the queue. A modeless
  // dispatch with no open modal (the player closed it mid-wait) stays a
  // no-op — don't force them back into a queue they left.
  private handleMatchmakingRequeue(
    event: CustomEvent<{ mode?: MatchmakingMode } | undefined>,
  ) {
    if (this.loadedMatchmakingModal()?.requeue()) {
      return;
    }
    const mode = event.detail?.mode;
    if (mode !== undefined) {
      window.location.href = mode === "1v1" ? "/?requeue" : `/?requeue=${mode}`;
    }
  }

  private handleOpenMatchmaking(
    event: CustomEvent<{ mode?: MatchmakingMode } | undefined>,
  ) {
    if (!this.matchmakingModal) return;
    whenModalLoaded("matchmaking-modal", () => {
      // A game that started while it loaded has the screen now, and the
      // game-start teardown couldn't close a modal that hadn't loaded.
      if (menuChromeIsTornDown()) return;
      // Always set the mode: dispatchers without a detail (homepage button,
      // requeue URL) mean 1v1 and must reset a lingering selection.
      this.matchmakingModal.mode = event.detail?.mode ?? "1v1";
      this.matchmakingModal.open();
    });
  }

  private handleKickPlayer(event: CustomEvent) {
    const { target } = event.detail;

    // Forward to eventBus if available
    if (this.eventBus) {
      this.eventBus.emit(new SendKickPlayerIntentEvent(target));
    }
  }

  private handleToggleGameStartTimer() {
    if (this.eventBus) {
      this.eventBus.emit(new SendToggleGameStartTimer());
    }
  }

  private handleUpdateGameConfig(event: CustomEvent) {
    const { config } = event.detail;

    // Forward to eventBus if available
    if (this.eventBus) {
      this.eventBus.emit(new SendUpdateGameConfigIntentEvent(config));
    }
  }

  private async getTurnstileToken(
    lobby: JoinLobbyEvent,
    auth: UserAuth,
    signal?: AbortSignal,
    onCancel?: () => void,
  ): Promise<string | null> {
    if (signal?.aborted) return null;
    if (
      ClientEnv.env() === GameEnv.Dev ||
      isSteamShell() ||
      // Single-player and replays: no server to verify a token against (and
      // on the CDN replay shells Turnstile cannot load at all). Shared with
      // the desktop gate so the exemption has one definition.
      !joinIsGateable(lobby) ||
      // Rejoining a game the server already let this tab into.
      wasAdmitted(lobby.gameID)
    ) {
      return null;
    }

    if (
      auth !== false &&
      clientAuth(auth.claims) === "account" &&
      hasValidTurnstilePass(auth.claims.sub)
    ) {
      return null;
    }

    const prefetch = this.turnstileTokenPromise;
    // Clear promise so a new token is fetched next time. Unconditional: a
    // prefetch that rejected must not be waited on twice either.
    this.turnstileTokenPromise = null;

    return resolveTurnstileToken({
      prefetch,
      requestFresh: freshTurnstileRequester(onCancel),
      signal: signal ?? this.activeJoinAbortController?.signal,
      // Always request a new token on a portal.
      forceFresh: this.gamePortal.isOnGamePortal(),
      onError: (code) =>
        void showInGameAlert(
          translateText("error_modal.turnstile_error", { code: code ?? "" }),
        ),
    });
  }
}

// Initialize the client when the DOM is loaded
const bootstrap = () => {
  // First, so the error hooks are in place for everything below. No-op
  // without a collector URL (see Telemetry.ts); never awaited.
  void initTelemetry();
  void reportStalePages();

  // Prevent Safari's page-level pinch-zoom, which ignores `user-scalable=no`
  // on iOS and can softlock the HUD. See issue #2330.
  installSafariPinchZoomBlocker();

  // Same for double-tap "smart zoom", which `touch-action: manipulation`
  // alone does not reliably stop on iOS. See issue #4609.
  installDoubleTapZoomBlocker();

  // Chrome and Firefox report a trackpad pinch as ctrl+wheel, which only the
  // map canvas cancels — so pinching over a HUD panel zoomed the page instead
  // of the map. See issue #5098.
  installCtrlWheelZoomBlocker();

  initLayout();
  void new Client().initialize();
  initNavigation();
  prefetchGameClient();
  prefetchModals();

  // Hides every .no-game-portal element on CrazyGames and Poki (styles.css).
  if (gamePortal.isOnGamePortal()) {
    document.documentElement.classList.add("game-portal");
  }
  // Poki shows its pill (a back button) over the game on touch devices.
  if (
    gamePortal.name() === "poki" &&
    window.matchMedia("(pointer: coarse)").matches
  ) {
    document.documentElement.classList.add("poki-pill");
  }

  // Populate the portal account buttons once the nav/top-bar have rendered
  // (onUserMe also refreshes them after auth and on mid-session sign-in).
  setTimeout(() => void updatePortalNavButton(), 500);
};

// The manifest makes the site installable, so Chrome on Android offers to
// install it. Players should get the Android app instead, so cancel that
// prompt. Registered at load because Chrome can fire it before bootstrap.
// Installing from Chrome's menu still works, and existing installs keep
// working.
window.addEventListener("beforeinstallprompt", (e) => e.preventDefault());

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}

// Join-time requests may show a managed challenge. onCancel runs synchronously
// when the player dismisses it, before the rejection reaches any awaiter.
function freshTurnstileRequester(
  onCancel?: () => void,
): (signal?: AbortSignal) => Promise<TurnstileToken> {
  return (signal) =>
    getTurnstileToken(signal, {
      onCancel,
      cancelLabel: translateText("common.cancel"),
      dialogLabel: translateText("error_modal.turnstile_challenge_label"),
    });
}

async function getTurnstileToken(
  signal?: AbortSignal,
  managed: {
    abortOnInteractive?: boolean;
    onCancel?: () => void;
    cancelLabel?: string;
    dialogLabel?: string;
  } = {},
): Promise<TurnstileToken> {
  // Wait for Turnstile script to load (handles slow connections)
  let attempts = 0;
  while (window.turnstile === undefined && attempts < 100) {
    if (signal?.aborted) {
      throw new DOMException("The operation was aborted", "AbortError");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    attempts++;
  }

  if (signal?.aborted) {
    throw new DOMException("The operation was aborted", "AbortError");
  }

  const turnstile = window.turnstile;
  if (turnstile === undefined) {
    throw new TurnstileError(
      TURNSTILE_LOAD_FAILED_CODE,
      "Failed to load Turnstile script",
    );
  }

  // The render/execute choreography (and why the callbacks go on render)
  // lives in TurnstileToken.ts.
  return requestTurnstileToken(turnstile, {
    sitekey: ClientEnv.turnstileSiteKey(),
    container: document.getElementById("turnstile-container") ?? document.body,
    signal,
    ...managed,
  });
}
