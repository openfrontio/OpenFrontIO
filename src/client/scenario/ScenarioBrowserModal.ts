import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  invalidateUserMe,
  refreshSteamEntitlements,
  type SteamRefreshTrigger,
} from "../Api";
import { currentPublicId } from "../Auth";
import { BaseModal } from "../components/BaseModal";
import { SCENARIO_EDITOR_FEATURE } from "../components/deluxe/DeluxeOffer";
import { FeatureSeenController, newBadge } from "../components/NewBadge";
import {
  CTA_BUTTON_SIZE,
  steamLogo,
  STEAM_CTA_BUTTON,
} from "../components/SteamLogo";
import "../components/OfIcon";
import {
  STEAM_DELUXE_APP_ID,
  steamStoreUrl,
} from "../components/SteamWishlist";
import { DEFAULT_TITLE_CLASS, modalHeader } from "../components/ui/ModalHeader";
import { broadcastFreshUserMe } from "../Cosmetics";
import {
  desktopSteamOwnership,
  desktopWorkshop,
  isSteamShell,
} from "../DesktopShell";
import { all, type Cleanup, on, whileConnected } from "../Lifecycle";
import { featureSeen, markFeatureSeen } from "../NewFeatures";
import { canHandOffToSteam, launchSteam } from "../SteamHandoff";
import { analytics } from "../tracking/Analytics";
import { lastUserMeResponse, whenUserMeKnown } from "../UserMeBroadcast";
import { UserSettings } from "../UserSettings";
import { translateText } from "../Utils";
import {
  type BrowserPick,
  PLAY_SCENARIO_EVENT,
  type PlayScenarioRequest,
} from "./BrowserPick";
import { currentCtaVariant } from "./MakeYourOwnEnv";
import {
  canOpenScenarioEditor,
  canUseScenarioEditor,
  scenarioEditorHash,
} from "./ScenarioEditorRoute";
import { apiErrorText, handOffNewDraft } from "./ScenarioEditorStart";
import {
  ENTRY_CARD,
  ENTRY_GRID,
  entryAuthor,
  entryBadges,
  entryCard,
  entryFactList,
  entryThumbnail,
  type ScenarioEntry,
} from "./ScenarioEntry";
import {
  latestVersion,
  type ScenarioPlayError,
  scenarioPlayErrorKey,
  subscribedWorkshopItemsByKind,
  versionKind,
} from "./ScenarioPicker";
import {
  createScenario,
  downloadVersionDocument,
  getMyScenarioVote,
  getPublishedScenario,
  listMyScenarios,
  listPublishedScenarios,
  reportScenario,
  SCENARIO_REPORT_REASONS,
  saveScenarioDocument,
  type ScenarioDetail,
  type ScenarioListQuery,
  type ScenarioReportReason,
  type ScenarioVote,
  voteOnScenario,
} from "./ScenariosApi";
import { mirrorVoteToWorkshop } from "./WorkshopVote";

/** The scenario editor DLC's Steam store page: what unlocks playing these. */
export const SCENARIO_DLC_APP_ID = STEAM_DELUXE_APP_ID;
export const SCENARIO_DLC_URL = `https://store.steampowered.com/app/${SCENARIO_DLC_APP_ID}/`;

/**
 * How long after an automatic check that answered "not yet" each retry waits
 * (the first, then the second). Steam's web answer can trail a purchase by
 * seconds. With the first check these are the server's whole budget (3 checks
 * per 2 minutes), so a manual click spends from what is left.
 */
export const DLC_RETRY_DELAYS_MS = [10_000, 30_000];

/** How often the Steam app is asked whether the DLC is owned locally. */
export const LOCAL_DLC_POLL_MS = 5000;

/**
 * The server answers a player 3 checks per 2 minutes. Automatic checks (the
 * return, the local flip and their retries) share this one budget, counted
 * over every check this modal sent, so that in the usual flows they don't
 * provoke a 429. It can't see other tabs or devices, and a check is stamped
 * before the server handles it (a token refresh, latency), so the window
 * carries a margin over the server's 120s. A 429 is still handled.
 */
export const AUTO_DLC_CHECKS_PER_WINDOW = 3;
export const AUTO_DLC_WINDOW_MS = 125_000;
/** A retry due while another card's detail loads looks again this soon. */
export const DLC_REARM_MS = 2_500;
const DLC_REARM_MAX = 12;
/** A Retry-After above this is the daily cap, not "wait a moment". */
export const DLC_DAILY_CAP_SECONDS = 300;

// When checks were last sent, per account, for the shared budget: the
// browser and both pickers are separate elements asking the same server.
const dlcCallLog = new Map<string, number[]>();
const dlcCallTimes = (): number[] => {
  const key = currentPublicId() ?? "";
  let times = dlcCallLog.get(key);
  if (times === undefined) dlcCallLog.set(key, (times = []));
  return times;
};
/** For tests: forget every check counted so far. */
export const resetDlcCallLog = (): void => dlcCallLog.clear();

/** What started a check; its retries are sent as "<trigger>_retry". */
type DlcTrigger = "button" | "return" | "local";

/** A retry that is due: which chain it belongs to and how far along. */
type DlcRetry = {
  generation: number;
  trigger: DlcTrigger;
  attempt: number;
  // Times it has been put off while another card's detail loaded.
  rearms?: number;
};

/** Where the "did the DLC land" check stands. */
type DlcCheck =
  | "idle"
  | "checking"
  // Steam answered, but hasn't registered the purchase yet.
  | "not_yet"
  | "unreachable"
  | "rate_limited"
  | "failed";

/** How many a page loads (the API takes up to 50). */
const PAGE_SIZE = 24;
/** The header drawer's id, for its button's aria-controls. */
const EDITOR_DRAWER_ID = "scenario-editor-drawer";
/** How long typing pauses before the search runs. */
const SEARCH_DELAY_MS = 300;

type Tab = "scenarios" | "maps" | "mine" | "workshop";

/** A published entry, from the shared list or the player's own. */
type Card = ScenarioEntry;

type Sort = "newest" | "played" | "rated";

/** The map size filter's buckets, in tiles. */
const SIZES = {
  small: { maxTiles: 500_000 },
  medium: { minTiles: 500_001, maxTiles: 2_000_000 },
  large: { minTiles: 2_000_001 },
} satisfies Record<string, ScenarioListQuery>;
type Size = keyof typeof SIZES | "";

/** The nation count filter's buckets. */
const NATION_COUNTS = {
  few: { maxNations: 10 },
  some: { minNations: 11, maxNations: 40 },
  many: { minNations: 41 },
} satisfies Record<string, ScenarioListQuery>;
type NationCount = keyof typeof NATION_COUNTS | "";

type VoteState = "idle" | "sending" | "own" | "sign_in" | "failed";

type ReportState =
  | "closed"
  | "open"
  | "sending"
  | "sent"
  | "own"
  | "sign_in"
  | "failed";

/**
 * Everyone's published scenarios and maps, the player's own, and in the
 * Steam app the ones they subscribe to on the Workshop: search, filter and
 * sort them, then open one to play it solo or host it. Playing
 * needs the scenario editor entitlement (the DLC); without it the detail
 * offers the DLC. Joining a friend's lobby on one stays free. Play solo and
 * Host fire PLAY_SCENARIO_EVENT, and the homepage opens that modal with the
 * pick made. Remix opens a new draft of the version's document in the
 * editor, credited to it.
 */
@customElement("scenario-browser-modal")
export class ScenarioBrowserModal extends BaseModal {
  protected routerName?: string = "scenarios";
  // The Solo and Host modals' picker: Select instead of Play solo and Host.
  protected picker = false;
  // Clears the editor button's "New" once the editor is opened elsewhere.
  protected featureSeenController = new FeatureSeenController(this);
  // The Steam shell's Workshop bridge; null hides the Workshop tab.
  private readonly workshop = desktopWorkshop();

  @state() private search = "";
  @state() private size: Size = "";
  @state() private nationCount: NationCount = "";
  @state() private sort: Sort = "newest";

  @state() private cards: Card[] = [];
  // "more" once a full page has loaded, so another may follow.
  @state() private listState: "loading" | "more" | "done" | ScenarioPlayError =
    "loading";
  @state() private detail: {
    card: Card;
    // An error when looking up what one's own entry plays as failed.
    kind: BrowserPick["kind"] | "loading" | ScenarioPlayError;
    // Its versions and credit; null until looked up, or if that failed.
    info: ScenarioDetail | null;
  } | null = null;
  // The player's vote on the detail's scenario, "loading" until looked up.
  @state() private myVote: ScenarioVote | "loading" = null;
  @state() private vote: VoteState = "idle";
  @state() private report: ReportState = "closed";
  @state() private remixing = false;
  @state() private remixError: string | null = null;
  @state() private userMe: UserMeResponse | false = false;
  @state() private dlcCheck: DlcCheck = "idle";
  // The header's drawer under the title: the Deluxe offer, or for a Deluxe
  // owner on the web, where the editor is.
  @state() private editorDrawer = false;
  private settings = new UserSettings();

  // The player went to the store from the offer: the next time the page is
  // back in view the purchase is checked, once. Set again by the next click on
  // "View on Steam"; an automatic check also retries on its own, within the
  // shared budget, so tabbing back and forth can't spend the server's few
  // checks per window.
  private wentToStore = false;
  // The Steam app's ownership hint was owed a check that couldn't be sent (no
  // session): the next return to the page makes it. Not polled for, which
  // would loop for as long as there's no session.
  private owedLocal = false;
  private dlcCooldownUntil = 0;
  private dlcCooldownTimer: ReturnType<typeof setTimeout> | null = null;
  // The pending retry of an automatic check that found nothing yet.
  private dlcRetryTimer: ReturnType<typeof setTimeout> | null = null;
  // A retry whose time came while the page was hidden: it runs once the page
  // is visible again.
  private dlcRetryWaiting: DlcRetry | null = null;
  private stopRetryVisible: Cleanup | null = null;
  // An automatic check is on the wire (until Steam's answer is in).
  private autoInFlight = false;
  // The wait the server asked for is the daily cap's, not a short one.
  private dlcCooldownDaily = false;
  // Bumped when the account changes, so a check still in flight for the old
  // one is dropped.
  private dlcGeneration = 0;
  // The Steam app's own answer (a hint only) is polled while the offer shows.
  private localPollTimer: ReturnType<typeof setInterval> | null = null;
  private localProbing = false;
  // The local answer has had its one automatic refresh (or an in-flight check
  // covered it): polling stops until the next store trip or account.
  private localSettled = false;
  // The flip was seen while a chain of automatic checks was pending: the next
  // automatic check to send reads Steam after it and settles it.
  private localFlipPending = false;
  // Counts the profiles applied (userMeResponse), so a profile read that
  // started before one landed can tell it's no longer the latest.
  private profileSeq = 0;

  private nextPage = 1;
  // Bumped on every reload, so a page that lands after one is dropped.
  private generation = 0;
  // Bumped on every detail opened, so a late lookup is dropped.
  private detailLoad = 0;
  private voteLoad = 0;
  private voteSent = 0;
  /** Per scenario, the latest vote whose counts are shown. */
  private countsFrom = new Map<string, number>();
  /** Per scenario, the newest vote still being sent. */
  private votesInFlight = new Map<string, number>();
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    whileConnected(this, () =>
      all(
        on(document, "userMeResponse", this.onUserMe),
        // Ahead of the modal's own Escape, which closes the browser (on the
        // window): a tooltip's (on the window too, before this) goes first.
        on(document, "keydown", this.onDrawerEscape, true),
        // Everything about the DLC purchase check is the Steam shell's
        // alone: on the web and in the Android shell the offer is the plain
        // store link.
        ...(isSteamShell()
          ? [
              on(document, "visibilitychange", this.onReturn),
              on(window, "focus", this.onReturn),
            ]
          : []),
      ),
    );
  }

  connectedCallback(): void {
    super.connectedCallback();
    const before = this.userMe === false ? false : this.userMe.player.publicId;
    this.userMe = lastUserMeResponse()?.response ?? false;
    const after = this.userMe === false ? false : this.userMe.player.publicId;
    // The account may have changed while detached (no listener then): the old
    // one's trip to the store and cooldown aren't this one's.
    if (before !== after && isSteamShell()) this.resetDlcState();
    // A cooldown whose timer was cleared at disconnect: resume it, or lift it.
    if (this.dlcCheck === "rate_limited") {
      this.startDlcCooldown(this.dlcCooldownUntil - Date.now());
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.clearDlcCooldownTimer();
    this.clearDlcRetryTimer();
    this.stopLocalPoll();
    this.clearSearchTimer();
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    // The drawer went with its pitch (Deluxe bought, a sign-out): it isn't
    // open any more, so Escape mustn't be spent closing it.
    const pitch = this.editorPitch();
    if (pitch !== "steam") {
      this.clearSteamLaunch();
    }
    if (this.editorDrawer && pitch === null) {
      this.editorDrawer = false;
    }
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    this.syncLocalPoll();
  }

  // Whether the DLC offer is on screen for a signed-in player without it:
  // in the detail, or in the header's drawer.
  private offerShown(): boolean {
    const inDetail =
      this.detail !== null &&
      (this.detail.kind === "scenario" || this.detail.kind === "map") &&
      // Hidden, the Steam app still has "I've bought Deluxe" (renderPlay).
      (isSteamShell() ||
        currentCtaVariant(this.userMe, this.settings) !== "hidden");
    const inDrawer = this.editorDrawer && this.editorPitch() === "offer";
    return (
      this.isModalOpen &&
      this.userMe !== false &&
      !canUseScenarioEditor(this.userMe) &&
      (inDetail || inDrawer)
    );
  }

  // What the header offers a player who can't open the editor here: the
  // Deluxe offer, the way to the Steam app (Deluxe, on the web), or nothing
  // (as for the "make your own" button: not on portals, in the mobile apps,
  // or with the Steam app's promotions off).
  private editorPitch(): "offer" | "steam" | null {
    if (this.picker || canOpenScenarioEditor(this.userMe)) return null;
    const variant = currentCtaVariant(this.userMe, this.settings);
    if (variant === "web_access") return "steam";
    return variant === "deluxe_store" || variant === "game_store"
      ? "offer"
      : null;
  }

  // Escape closes the open drawer, not the browser. Only Escape: a click on
  // the sidebar or outside still leaves, drawer and all.
  private onDrawerEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.editorDrawer) return;
    if (this.editorPitch() === null) return;
    // Not the Escape of something over the browser: another modal opened
    // since, or a dialog with focus.
    if (!this.isTopModal()) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && !this.contains(active)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.closeEditorDrawer();
  };

  private cancelSteamLaunch: (() => void) | null = null;

  private clearSteamLaunch() {
    this.cancelSteamLaunch?.();
    this.cancelSteamLaunch = null;
  }

  private toggleEditorDrawer = () => {
    this.editorDrawer = !this.editorDrawer;
    if (this.editorDrawer) {
      this.trackEditorButton();
      if (this.editorPitch() === "steam" && canHandOffToSteam()) {
        this.clearSteamLaunch();
        this.cancelSteamLaunch = launchSteam();
      }
    } else {
      this.clearSteamLaunch();
    }
  };

  // A player who went for the editor and can't open it here: counted when
  // the drawer opens, not when it closes, as the kind of player their account
  // says. Clicked before it answered, it is counted once it does, unless it
  // turns out the button wasn't theirs (they can open the editor here).
  private trackEditorButton() {
    whenUserMeKnown((me) => {
      const variant = currentCtaVariant(me, this.settings);
      if (
        variant !== "web_access" &&
        variant !== "deluxe_store" &&
        variant !== "game_store"
      ) {
        return;
      }
      analytics().track({
        event: "editor_cta_click",
        placement: "scenario_header_button",
        variant,
      });
    });
  }

  // Focus inside goes back to the button that opened it, not to the page:
  // the closed drawer is out of reach (inert).
  private closeEditorDrawer = () => {
    this.clearSteamLaunch();
    const drawer = this.querySelector(`#${EDITOR_DRAWER_ID}`);
    if (drawer?.contains(document.activeElement)) {
      this.querySelector<HTMLElement>("[data-editor-drawer-toggle]")?.focus();
    }
    this.editorDrawer = false;
  };

  private syncLocalPoll(): void {
    const want =
      isSteamShell() &&
      !this.localSettled &&
      this.offerShown() &&
      document.visibilityState !== "hidden" &&
      desktopSteamOwnership() !== null;
    if (!want) {
      this.stopLocalPoll();
    } else if (this.localPollTimer === null) {
      this.localPollTimer = setInterval(
        () => void this.probeLocalDlc(),
        LOCAL_DLC_POLL_MS,
      );
      void this.probeLocalDlc();
    }
  }

  private stopLocalPoll(): void {
    if (this.localPollTimer !== null) clearInterval(this.localPollTimer);
    this.localPollTimer = null;
  }

  // Asks the Steam app whether the DLC is owned. A rejection or a throw reads
  // as "no" and never reaches the player.
  private async probeLocalDlc(): Promise<void> {
    const bridge = desktopSteamOwnership();
    if (bridge === null || this.localProbing) return;
    this.localProbing = true;
    const generation = this.dlcGeneration;
    let owned = false;
    try {
      owned = (await bridge.isSubscribedApp(SCENARIO_DLC_APP_ID)) === true;
    } catch {
      owned = false;
    } finally {
      this.localProbing = false;
    }
    if (!owned || generation !== this.dlcGeneration) return;
    if (this.localSettled || !this.offerShown()) return;
    // Hidden while Steam was asked: the hint is not used up, the next poll
    // once the page is back in view asks again.
    if (document.visibilityState === "hidden") return;
    // A check already running may have read Steam before this flip, so it
    // doesn't cover it: keep polling, and the next probe after it settles
    // starts the one refresh (a check that finds Deluxe settles the flip).
    if (this.dlcCheck === "checking") return;
    if (Date.now() < this.dlcCooldownUntil) return;
    // A chain of automatic checks is waiting to look again, and its next
    // check reads Steam after this flip. But that retry may not send (the
    // budget, the offer gone, the modal closed), so the flip isn't settled
    // yet: it is once an automatic check really sends after it, and until
    // then polling goes on, so a flip left unchecked is checked later, within
    // the budget.
    if (this.autoChainPending()) {
      this.localFlipPending = true;
      return;
    }
    // Out of budget: polling goes on (it costs the server nothing), and the
    // flip is checked once the window has room.
    if (!this.autoBudgetLeft()) return;
    // The one automatic refresh for this flip, whatever it answers.
    this.localSettled = true;
    this.wentToStore = false;
    this.stopLocalPoll();
    void this.checkDlc("local");
  }

  // Back from the store (or any other tab): check the purchase if that's
  // where the player went.
  private onReturn = () => {
    if (!isSteamShell()) return;
    this.syncLocalPoll();
    if (document.visibilityState === "hidden" || !this.isModalOpen) return;
    if (!(this.wentToStore || this.owedLocal)) return;
    if (this.dlcCheck === "checking") return;
    if (Date.now() < this.dlcCooldownUntil) return;
    if (this.userMe === false || canUseScenarioEditor(this.userMe)) return;
    // A chain already pending covers this return, and without budget there is
    // nothing to spend: the trip stays pending for the next return.
    if (this.autoChainPending() || !this.autoBudgetLeft()) return;
    const trigger = this.wentToStore ? "return" : "local";
    this.wentToStore = false;
    this.owedLocal = false;
    void this.checkDlc(trigger);
  };

  private clearDlcRetryTimer(): void {
    if (this.dlcRetryTimer !== null) clearTimeout(this.dlcRetryTimer);
    this.dlcRetryTimer = null;
    this.dlcRetryWaiting = null;
    this.stopRetryVisible?.();
    this.stopRetryVisible = null;
  }

  // An automatic chain is in flight or waiting for its next retry.
  private autoChainPending(): boolean {
    return (
      this.autoInFlight ||
      this.dlcRetryTimer !== null ||
      this.dlcRetryWaiting !== null
    );
  }

  private autoBudgetLeft(): boolean {
    const from = Date.now() - AUTO_DLC_WINDOW_MS;
    const times = dlcCallTimes();
    const fresh = times.filter((t) => t > from);
    times.splice(0, times.length, ...fresh);
    return fresh.length < AUTO_DLC_CHECKS_PER_WINDOW;
  }

  private onRetryVisible = () => {
    if (document.visibilityState === "hidden") return;
    const waiting = this.dlcRetryWaiting;
    this.clearDlcRetryTimer();
    if (waiting !== null) this.fireDlcRetry(waiting);
  };

  private fireDlcRetry(retry: DlcRetry): void {
    // Account changed or the modal left: drop it.
    if (retry.generation !== this.dlcGeneration) return;
    if (!this.isConnected) return;
    // Another card's detail is loading: the offer is only out of sight for a
    // moment, so look again shortly (a bounded number of times) rather than
    // lose the chain.
    const rearms = retry.rearms ?? 0;
    if (
      !this.offerShown() &&
      this.isModalOpen &&
      this.userMe !== false &&
      !canUseScenarioEditor(this.userMe) &&
      this.detail?.kind === "loading" &&
      rearms < DLC_REARM_MAX
    ) {
      this.dlcRetryTimer = setTimeout(() => {
        this.dlcRetryTimer = null;
        this.fireDlcRetry({ ...retry, rearms: rearms + 1 });
      }, DLC_REARM_MS);
      return;
    }
    // Modal closed, signed out, unlocked or the offer left: drop it.
    if (!this.offerShown()) return;
    // A hidden page spends nothing: wait until it is in view.
    if (document.visibilityState === "hidden") {
      this.dlcRetryWaiting = retry;
      this.stopRetryVisible ??= on(
        document,
        "visibilitychange",
        this.onRetryVisible,
      );
      return;
    }
    // Never over a check in flight, nor inside a server-requested wait.
    if (this.dlcCheck === "checking") return;
    if (Date.now() < this.dlcCooldownUntil) return;
    void this.checkDlc(retry.trigger, retry.attempt + 1);
  }

  // Another look after an automatic check that was answered with no unlock.
  // `attempt` indexes the delay to wait; past the last there is no retry.
  private scheduleDlcRetry(trigger: DlcTrigger, attempt: number): void {
    const delay = DLC_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    const generation = this.dlcGeneration;
    this.clearDlcRetryTimer();
    this.dlcRetryTimer = setTimeout(() => {
      this.dlcRetryTimer = null;
      this.fireDlcRetry({ generation, trigger, attempt });
    }, delay);
  }

  private clearDlcCooldownTimer(): void {
    if (this.dlcCooldownTimer !== null) clearTimeout(this.dlcCooldownTimer);
    this.dlcCooldownTimer = null;
  }

  private startDlcCooldown(waitMs: number): void {
    this.clearDlcCooldownTimer();
    if (waitMs <= 0) {
      this.dlcCooldownUntil = 0;
      this.dlcCheck = "idle";
      return;
    }
    this.dlcCooldownUntil = Date.now() + waitMs;
    this.dlcCooldownDaily = waitMs > DLC_DAILY_CAP_SECONDS * 1000;
    this.dlcCheck = "rate_limited";
    // A detached modal holds only the deadline: connectedCallback arms the
    // timer again, and a timer now would keep the element alive until then.
    if (!this.isConnected) return;
    this.dlcCooldownTimer = setTimeout(() => {
      this.dlcCooldownTimer = null;
      this.dlcCooldownUntil = 0;
      if (this.dlcCheck === "rate_limited") this.dlcCheck = "idle";
      // A return from the store during the cooldown was held back: check it
      // now, under the same guards as any return (one automatic check a trip).
      this.onReturn();
    }, waitMs);
  }

  // Another account (or none): the old one's trip to the store, cooldown and
  // answer don't carry over.
  private resetDlcState(): void {
    this.dlcGeneration++;
    this.wentToStore = false;
    this.owedLocal = false;
    this.localSettled = false;
    this.localFlipPending = false;
    this.dlcCooldownUntil = 0;
    this.clearDlcCooldownTimer();
    this.clearDlcRetryTimer();
    this.autoInFlight = false;
    this.dlcCooldownDaily = false;
    this.dlcCheck = "idle";
  }

  // `attempt` is how many retries of an automatic check have run (0 for the
  // check itself); the manual button never retries.
  private async checkDlc(trigger: DlcTrigger, attempt = 0): Promise<void> {
    if (!isSteamShell()) return;
    if (this.dlcCheck === "checking" || this.userMe === false) return;
    // A server-requested wait holds for every trigger, the manual one too.
    if (Date.now() < this.dlcCooldownUntil) return;
    const automatic = trigger !== "button";
    if (automatic) {
      // One chain at a time (a retry is its chain's own), within the budget.
      if (attempt === 0 && this.autoChainPending()) return;
      if (!this.autoBudgetLeft()) return;
    }
    const generation = this.dlcGeneration;
    // Any check in hand replaces a retry that was waiting.
    this.clearDlcRetryTimer();
    this.dlcCheck = "checking";
    this.autoInFlight = automatic;
    const sentAt = Date.now();
    const log = dlcCallTimes();
    log.push(sentAt);
    const handledPendingFlip = automatic && this.localFlipPending;
    if (handledPendingFlip) {
      this.localFlipPending = false;
      this.localSettled = true;
      this.stopLocalPoll();
    }
    const result = await refreshSteamEntitlements(
      attempt > 0 ? (`${trigger}_retry` as SteamRefreshTrigger) : trigger,
    );
    if (generation !== this.dlcGeneration) return;
    this.autoInFlight = false;
    if (!result.ok && result.code === "not_sent") {
      // No request went out (no usable session): nothing was spent, so it
      // isn't counted, and the trip to the store is still owed: the next
      // return from the page checks it. The Steam app's hint is owed the same
      // way, and not by polling, which would ask again at once, in a loop,
      // for as long as there's no session.
      const at = log.lastIndexOf(sentAt);
      if (at >= 0) log.splice(at, 1);
      // A retry that can't be sent loses the rest of its chain, so it is owed
      // for the whole chain, not only its first check.
      if (trigger === "return") this.wentToStore = true;
      // The Steam app's hint, handed to this check or its chain, is owed too.
      if (trigger === "local" || handledPendingFlip) this.owedLocal = true;
      this.dlcCheck = "failed";
      return;
    }
    if (!result.ok) {
      if (result.code === "rate_limited") {
        this.startDlcCooldown(result.retryAfterSeconds * 1000);
      } else {
        // Any other refusal, a Steam account that isn't linked included (the
        // Steam app's player always has one): a retryable failure.
        this.dlcCheck = "failed";
      }
      return;
    }
    if (result.scenarioEditor) {
      this.localSettled = true;
      this.wentToStore = false;
      this.owedLocal = false;
      // /users/@me carries both the entitlement and the flares the DLC's
      // cosmetics were just granted as: one re-read, broadcast to everyone.
      // A failed read leaves the offer up: say so, and the button retries.
      const seq = this.profileSeq;
      const fresh = await broadcastFreshUserMe();
      // The account changed while the profile was read: not this one's.
      if (generation !== this.dlcGeneration) return;
      // Still "checking" until here, so the button stayed off (a second click
      // would spend another of the server's few checks).
      this.dlcCheck = "idle";
      // Read again: it may have changed across the awaits above.
      const current = this.userMe as UserMeResponse | false;
      if (fresh === false) {
        // The read failed, and Api remembers a failed read: the next reader
        // (the lobby's public-listing check among them) would get it too.
        // Forget it, so it is read again.
        invalidateUserMe();
        this.dlcCheck = "failed";
      } else if (typeof fresh === "object") {
        // The helper doesn't publish when a newer read owns the broadcast
        // (which may then fail), so the offer, and the other screens holding
        // a profile, would stay as they were. Publish this account's verified
        // profile ourselves, unless a profile landed since this read began (it
        // is newer, and this one may be the older).
        // Only while this modal is still on the page and the session it read
        // under is still the signed-in one: a profile read across a sign-out
        // is the helper's to refuse (this modal, detached, never heard of it).
        if (
          this.isConnected &&
          seq === this.profileSeq &&
          current !== false &&
          fresh.player.publicId === current.player.publicId &&
          currentPublicId() === fresh.player.publicId
        ) {
          document.dispatchEvent(
            new CustomEvent("userMeResponse", {
              detail: fresh,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
        const now = this.userMe as UserMeResponse | false;
        if (now !== false && !canUseScenarioEditor(now)) {
          this.dlcCheck = "not_yet";
        }
      }
      return;
    }
    this.dlcCheck = result.answered ? "not_yet" : "unreachable";
    // Answered, but Steam's web side may still trail the purchase by seconds:
    // an automatic check looks again, twice at most. Not a manual click.
    // Not when the modal was closed or detached meanwhile: an answer that
    // lands after that must not arm a retry for a later opening.
    if (
      result.answered &&
      trigger !== "button" &&
      this.isConnected &&
      this.isModalOpen
    ) {
      this.scheduleDlcRetry(trigger, attempt);
    }
  }

  private onUserMe = (e: Event) => {
    this.profileSeq++;
    const before = this.userMe === false ? false : this.userMe.player.publicId;
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
    const after = this.userMe === false ? false : this.userMe.player.publicId;
    if (before !== after && isSteamShell()) this.resetDlcState();
    // Another account (or none): the list of one's own was the old one's.
    if (before !== after && this.isModalOpen && this.tab === "mine") {
      this.closeDetail();
      this.reload();
    } else if (
      before !== after &&
      this.detail !== null &&
      this.tab !== "mine"
    ) {
      // The vote shown was the old account's (or none, before it loaded).
      this.loadMyVote(this.detail.card.id);
    }
  };

  protected modalConfig() {
    return {
      tabs: [
        {
          key: "scenarios",
          label: translateText("scenario_browser.tab_scenarios"),
        },
        { key: "maps", label: translateText("scenario_browser.tab_maps") },
        { key: "mine", label: translateText("scenario_browser.tab_mine") },
        ...(this.workshop === null
          ? []
          : [
              {
                key: "workshop",
                label: translateText("scenario_browser.tab_workshop"),
              },
            ]),
      ],
    };
  }

  protected onOpen(): void {
    markFeatureSeen("scenarios");
  }

  protected onTabEnter(): void {
    this.closeDetail();
    this.reload();
  }

  protected onClose(): void {
    this.clearSteamLaunch();
    this.editorDrawer = false;
    this.clearDlcRetryTimer();
    this.clearSearchTimer();
    this.closeDetail();
  }

  private get tab(): Tab {
    return this.activeTab as Tab;
  }

  private clearSearchTimer() {
    if (this.searchTimer !== null) clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  /** Drops the list and loads it again from the first page. */
  private reload() {
    this.generation++;
    this.cards = [];
    this.nextPage = 1;
    void (this.tab === "mine"
      ? this.loadMine()
      : this.tab === "workshop"
        ? this.loadWorkshop()
        : this.loadPage());
  }

  private query(): ScenarioListQuery {
    return {
      ...(this.tab === "maps" ? { kind: "map" as const } : {}),
      ...(this.search.trim() === "" ? {} : { search: this.search }),
      ...(this.sort === "newest" ? {} : { sort: this.sort }),
      ...(this.size === "" ? {} : SIZES[this.size]),
      ...(this.nationCount === "" ? {} : NATION_COUNTS[this.nationCount]),
    };
  }

  private async loadPage(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    const list = await listPublishedScenarios(
      this.nextPage,
      PAGE_SIZE,
      this.query(),
    );
    if (generation !== this.generation) return;
    if (typeof list === "string") {
      this.listState = list;
      return;
    }
    // Something published since the last page shifts this one down; skip
    // what is already listed.
    const listed = new Set(this.cards.map((c) => c.id));
    this.cards = [
      ...this.cards,
      ...list
        .filter((s) => !listed.has(s.id))
        .map((s) => ({ ...s, version: s.latestVersion })),
    ];
    this.nextPage++;
    this.listState = list.length < PAGE_SIZE ? "done" : "more";
  }

  private async loadMine(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    const list = await listMyScenarios();
    if (generation !== this.generation) return;
    if (typeof list === "string") {
      this.listState = list;
      return;
    }
    // A draft never published has nothing to play.
    this.cards = list.flatMap((s) =>
      s.latestVersion === null ? [] : [{ ...s, version: s.latestVersion }],
    );
    this.listState = "done";
  }

  /**
   * The scenarios and maps the player subscribes to on the Workshop. Loaded
   * on every entry to the tab: subscriptions change in the Steam overlay.
   */
  private async loadWorkshop(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    // The tab is only offered with the bridge.
    const workshop = this.workshop!;
    const byKind = await subscribedWorkshopItemsByKind(workshop);
    if (generation !== this.generation) return;
    const lists = (["scenario", "map"] as const).map((kind) => {
      const list = byKind[kind];
      return list === "request_failed"
        ? list
        : list.map((e): Card => ({ ...e, kinds: [kind] }));
    });
    const found = lists.flatMap((l) => (l === "request_failed" ? [] : l));
    // As each list does: a Retry rather than "subscribes to nothing".
    if (found.length === 0 && lists.includes("request_failed")) {
      this.listState = "request_failed";
      return;
    }
    this.cards = [...new Map(found.map((c) => [c.id, c])).values()];
    this.listState = "done";
  }

  /** The cards to show: the player's own are searched here, by name. */
  private shown(): Card[] {
    const search = this.search.trim().toLowerCase();
    if (this.tab !== "mine" || search === "") return this.cards;
    return this.cards.filter((c) => c.name.toLowerCase().includes(search));
  }

  private onSearchInput(e: Event) {
    this.search = (e.target as HTMLInputElement).value;
    if (this.tab === "mine") return;
    // The listed pages are the old search's: drop any still loading, and
    // hold Load more until the new search runs.
    this.generation++;
    this.listState = "loading";
    this.clearSearchTimer();
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.reload();
    }, SEARCH_DELAY_MS);
  }

  private setFilter(apply: () => void) {
    apply();
    this.reload();
  }

  private openDetail(card: Card) {
    const load = ++this.detailLoad;
    this.report = "closed";
    this.vote = "idle";
    this.myVote = null;
    this.remixing = false;
    this.remixError = null;
    const mine = this.tab === "mine";
    this.detail = {
      card,
      // The list of one's own doesn't say what the latest version plays as.
      kind: mine
        ? "loading"
        : this.tab === "maps" ||
            (this.tab === "workshop" && card.kinds?.includes("map"))
          ? "map"
          : "scenario",
      info: null,
    };
    // One's own can't be voted on.
    if (!mine) this.loadMyVote(card.id);
    // Its versions also say what can be remixed, and what it remixes.
    void getPublishedScenario(card.id).then((d) => {
      if (load !== this.detailLoad || this.detail === null) return;
      // A vote cast meanwhile has newer counts than the card opened with.
      const { card } = this.detail;
      if (typeof d === "string") {
        // Only one's own needs them to play.
        if (mine) this.detail = { card, kind: d, info: null };
        return;
      }
      let shownCard = card;
      let kind = this.detail.kind;
      if (mine) {
        // A newer version may have been published since the list loaded.
        const latest = latestVersion(d);
        shownCard = { ...card, version: latest.version };
        // A scenario's map plays too, but the scenario is what it was made
        // as.
        kind = versionKind(latest);
      }
      this.detail = { card: shownCard, kind, info: d };
    });
  }

  /**
   * Looks up the player's vote on the open detail. A failed lookup shows
   * `known` (no vote by default; voting still works).
   */
  private loadMyVote(id: string, known: ScenarioVote = null) {
    const load = this.detailLoad;
    const lookup = ++this.voteLoad;
    this.vote = "idle";
    this.myVote = "loading";
    void getMyScenarioVote(id).then((v) => {
      if (load !== this.detailLoad || lookup !== this.voteLoad) return;
      this.myVote = v === "up" || v === "down" || v === null ? v : known;
    });
  }

  private closeDetail() {
    this.detailLoad++;
    this.detail = null;
    this.report = "closed";
  }

  private choose(pick: BrowserPick) {
    this.dispatchEvent(
      new CustomEvent<BrowserPick>("browser-pick", {
        detail: pick,
        bubbles: true,
        composed: true,
      }),
    );
    this.close();
  }

  private play(mode: PlayScenarioRequest["mode"], pick: BrowserPick) {
    document.dispatchEvent(
      new CustomEvent<PlayScenarioRequest>(PLAY_SCENARIO_EVENT, {
        detail: { mode, pick },
      }),
    );
  }

  /** The version shown, if its document is stored to remix. */
  private remixVersion(): number | null {
    const { card, info } = this.detail!;
    const shown = info?.versions.find((v) => v.version === card.version);
    return shown?.hasDocument === true ? shown.version : null;
  }

  /**
   * Creates a draft of the version's document, credited to it, and opens
   * it in the editor as the editor's modal opens a new draft.
   */
  private async remix(id: string, version: number) {
    if (this.remixing) return;
    const load = this.detailLoad;
    const current = () => load === this.detailLoad;
    this.remixing = true;
    this.remixError = null;
    try {
      const doc = await downloadVersionDocument(id, version);
      if (doc === null || typeof doc === "string") {
        if (current()) {
          this.remixError = translateText("scenario_browser.remix_failed");
        }
        return;
      }
      const created = await createScenario(doc.meta, {
        scenarioId: id,
        version,
      });
      if (typeof created === "string") {
        if (current()) this.remixError = apiErrorText(created);
        return;
      }
      // Kept even if the detail closed meanwhile: the draft is in the
      // editor's list, and opens with this document.
      handOffNewDraft({ id: created.id, doc });
      if (current() && this.isModalOpen) {
        window.location.hash = scenarioEditorHash(created.id);
      } else {
        // No editor opens it to save it, so a reload would leave it blank.
        const saved = await saveScenarioDocument(created.id, doc);
        if (typeof saved === "string") {
          console.warn("scenario browser: saving the remix failed:", saved);
        }
      }
    } catch (e) {
      console.error("scenario browser: remixing failed:", e);
      if (current()) {
        this.remixError = translateText("scenario_browser.remix_failed");
      }
    } finally {
      if (current()) this.remixing = false;
    }
  }

  /** Votes `vote`, or takes the vote back when it's the one already cast. */
  private async castVote(card: Card, vote: "up" | "down") {
    const load = this.detailLoad;
    // A lookup since then (another account) makes this result stale.
    const lookup = this.voteLoad;
    const current = () => load === this.detailLoad && lookup === this.voteLoad;
    const next = this.myVote === vote ? null : vote;
    const sent = ++this.voteSent;
    this.votesInFlight.set(card.id, sent);
    this.vote = "sending";
    const result = await voteOnScenario(card.id, next);
    if (this.votesInFlight.get(card.id) === sent) {
      this.votesInFlight.delete(card.id);
    }
    if (typeof result === "string") {
      if (!current()) return;
      // An earlier vote may have landed meanwhile: show what's stored.
      if (this.detail?.card.id === card.id) {
        this.loadMyVote(
          card.id,
          this.myVote === "loading" ? null : this.myVote,
        );
      }
      this.vote =
        result === "own_scenario"
          ? "own"
          : result === "unauthorized"
            ? "sign_in"
            : "failed";
      return;
    }
    // The vote is stored even if the player went back (or reopened it)
    // meanwhile, unless a later vote's counts are already in.
    if ((this.countsFrom.get(card.id) ?? 0) < sent) {
      this.countsFrom.set(card.id, sent);
      void mirrorVoteToWorkshop(card.id, result.vote);
      const counts = { upvotes: result.upvotes, downvotes: result.downvotes };
      this.cards = this.cards.map((c) =>
        c.id === card.id ? { ...c, ...counts } : c,
      );
      if (this.detail?.card.id === card.id) {
        this.detail = {
          ...this.detail,
          card: { ...this.detail.card, ...counts },
        };
      }
    }
    if (!current()) {
      // Reopened (or another account) since: a lookup sent before this
      // vote was stored may have missed it. A newer vote on it still being
      // sent settles it itself.
      if (
        !this.votesInFlight.has(card.id) &&
        this.detail?.card.id === card.id
      ) {
        this.loadMyVote(card.id);
      }
      return;
    }
    this.myVote = result.vote;
    this.vote = "idle";
  }

  private async sendReport(card: Card, reason: ScenarioReportReason) {
    const load = this.detailLoad;
    this.report = "sending";
    const result = await reportScenario(card.id, reason, card.version);
    if (load !== this.detailLoad) return;
    this.report =
      result === true
        ? "sent"
        : result === "own_scenario"
          ? "own"
          : result === "unauthorized"
            ? "sign_in"
            : "failed";
  }

  // ---- Rendering ----

  protected renderHeaderSlot(): TemplateResult {
    return html`${this.renderHeader()}${this.renderEditorDrawer()}`;
  }

  private renderHeader(): TemplateResult {
    return modalHeader({
      // Marked alpha so players expect rough edges.
      titleContent: html`<span class="flex items-center gap-3">
        <span class=${DEFAULT_TITLE_CLASS}
          >${translateText("scenario_browser.title")}</span
        >
        <span
          data-alpha-badge
          class="shrink-0 rounded-full border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-amber-300"
          >${translateText("scenario_browser.alpha")}</span
        >
      </span>`,
      onBack: () => (this.detail === null ? this.close() : this.closeDetail()),
      ariaLabel: translateText("common.back"),
      rightContent: this.renderEditorButton(),
    });
  }

  // The way into the editor, for the accounts that have it in this app; for
  // the rest, the button that opens the drawer saying how to get it.
  private renderEditorButton(): TemplateResult | undefined {
    if (this.picker) return undefined;
    if (!canOpenScenarioEditor(this.userMe)) return this.renderDrawerButton();
    return html`<button
      type="button"
      class="relative px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors bg-blue-600 hover:bg-blue-500 text-white"
      data-open-editor
      @click=${() => (window.location.hash = "modal=scenario-editor")}
    >
      ${translateText("scenario_browser.open_editor")}
      ${
        featureSeen("scenario-editor")
          ? null
          : newBadge("absolute -top-2 -right-2")
      }
    </button>`;
  }

  // Locked for a player without Deluxe; the Steam logo for one who has it on
  // the web, where the editor doesn't run.
  private renderDrawerButton(): TemplateResult | undefined {
    const pitch = this.editorPitch();
    if (pitch === null) return undefined;
    return html`<button
      type="button"
      class="deluxe-header-button inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-white"
      aria-expanded=${this.editorDrawer ? "true" : "false"}
      aria-controls=${EDITOR_DRAWER_ID}
      data-editor-drawer-toggle=${pitch}
      @click=${this.toggleEditorDrawer}
    >
      ${
        pitch === "offer"
          ? html`<of-icon
              class="text-cyber-yellow"
              name="lock"
              .size=${14}
            ></of-icon>`
          : steamLogo()
      }
      ${translateText("scenario_browser.open_editor")}
    </button>`;
  }

  // Under the header, full width, opening to its height. Kept on the page
  // while closed so it can slide shut, but out of reach (inert).
  private renderEditorDrawer(): TemplateResult | typeof nothing {
    const pitch = this.editorPitch();
    if (pitch === null) return nothing;
    return html`<div
      id=${EDITOR_DRAWER_ID}
      class="deluxe-drawer"
      ?data-open=${this.editorDrawer}
      ?inert=${!this.editorDrawer}
      data-editor-drawer=${pitch}
    >
      <div>
        ${pitch === "offer" ? this.renderDrawerOffer() : this.renderSteamHint()}
      </div>
    </div>`;
  }

  // The purchase check's controls only while it is open: a closed drawer
  // holds no second copy of the detail's.
  private renderDrawerOffer(): TemplateResult {
    const check = isSteamShell() && this.editorDrawer;
    return html`<deluxe-offer
      variant="drawer"
      campaign="scenario_editor_header"
      placement="scenario_header"
      .feature=${SCENARIO_EDITOR_FEATURE}
      .onStoreClick=${isSteamShell() ? this.onGetDlc : null}
      .actions=${check ? this.renderDlcBought() : nothing}
      .notice=${check ? this.renderDlcCheck() : null}
      .onClose=${this.closeEditorDrawer}
    ></deluxe-offer>`;
  }

  // A Deluxe owner on the web: the editor is in the Steam app, whose store
  // page is where they play.
  private renderSteamHint(): TemplateResult {
    return html`<div
      class="relative flex flex-wrap items-center justify-center gap-4 border-b border-white/10 bg-surface px-5 py-3 pr-11"
    >
      <p class="text-sm text-white/90">
        ${translateText("make_your_own.open_on_steam")}
      </p>
      <a
        class="${STEAM_CTA_BUTTON} ${CTA_BUTTON_SIZE} uppercase tracking-wider"
        href=${steamStoreUrl("scenario_editor_header")}
        target="_blank"
        rel="noopener noreferrer"
        data-editor-steam-link
        @click=${() =>
          analytics().track({
            event: "editor_cta_click",
            placement: "scenario_header",
            variant: "web_access",
          })}
        >${steamLogo()}${translateText("scenario_browser.get_dlc")}</a
      >
      <button
        type="button"
        class="deluxe-offer__close"
        aria-label=${translateText("common.close")}
        data-deluxe-close
        @click=${this.closeEditorDrawer}
      >
        <of-icon name="close" .size=${12}></of-icon>
      </button>
    </div>`;
  }

  protected renderBody(): TemplateResult {
    return html`<div class="flex flex-col gap-4 p-4 lg:p-6">
      ${this.detail === null ? this.renderBrowse() : this.renderDetail()}
    </div>`;
  }

  private renderBrowse(): TemplateResult {
    // The Workshop list is short and its own: nothing to search or filter.
    return html`${this.tab === "workshop" ? null : this.renderFilters()}
      <div class="flex flex-col gap-3" data-scenario-list>
        ${this.renderCards()} ${this.renderListFooter()}
      </div>`;
  }

  private select<T extends string>(
    label: string,
    value: T,
    options: [T, string][],
    onChange: (value: T) => void,
  ): TemplateResult {
    return html`<select
      class="rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white"
      aria-label=${label}
      .value=${value}
      @change=${(e: Event) =>
        onChange((e.target as HTMLSelectElement).value as T)}
    >
      ${options.map(
        ([key, labelKey]) =>
          html`<option
            class="bg-gray-900"
            value=${key}
            ?selected=${key === value}
          >
            ${translateText(labelKey)}
          </option>`,
      )}
    </select>`;
  }

  private renderFilters(): TemplateResult {
    const placeholder = translateText("scenario_browser.search_placeholder");
    return html`<div class="flex flex-wrap gap-2" data-filters>
      <input
        type="search"
        class="flex-1 min-w-48 rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white placeholder-white/40"
        placeholder=${placeholder}
        aria-label=${placeholder}
        maxlength="64"
        .value=${this.search}
        @input=${(e: Event) => this.onSearchInput(e)}
        data-search
      />
      ${
        // The player's own list has no filters server-side, and is short.
        this.tab === "mine"
          ? null
          : html`${this.select<Size>(
              translateText("scenario_browser.size_any"),
              this.size,
              [
                ["", "scenario_browser.size_any"],
                ["small", "scenario_browser.size_small"],
                ["medium", "scenario_browser.size_medium"],
                ["large", "scenario_browser.size_large"],
              ],
              (v) => this.setFilter(() => (this.size = v)),
            )}
            ${this.select<NationCount>(
              translateText("scenario_browser.nations_any"),
              this.nationCount,
              [
                ["", "scenario_browser.nations_any"],
                ["few", "scenario_browser.nations_few"],
                ["some", "scenario_browser.nations_some"],
                ["many", "scenario_browser.nations_many"],
              ],
              (v) => this.setFilter(() => (this.nationCount = v)),
            )}
            ${this.select<Sort>(
              translateText("scenario_browser.sort_newest"),
              this.sort,
              [
                ["newest", "scenario_browser.sort_newest"],
                ["played", "scenario_browser.sort_played"],
                ["rated", "scenario_browser.sort_rated"],
              ],
              (v) => this.setFilter(() => (this.sort = v)),
            )}`
      }
    </div>`;
  }

  private message(key: string): TemplateResult {
    return html`<div class="text-sm text-white/50">${translateText(key)}</div>`;
  }

  private renderCards(): TemplateResult | null {
    const cards = this.shown();
    if (cards.length > 0) {
      return html`<ul class=${ENTRY_GRID}>
        ${cards.map((c) => this.renderCard(c))}
      </ul>`;
    }
    if (this.listState === "loading") {
      return this.message("scenario_picker.loading");
    }
    if (this.listState === "done") {
      return this.message(
        this.tab === "mine" && this.cards.length === 0
          ? "scenario_picker.mine_empty"
          : this.tab === "workshop"
            ? "scenario_browser.workshop_empty"
            : "scenario_browser.empty",
      );
    }
    return null;
  }

  private renderListFooter(): TemplateResult | null {
    const state = this.listState;
    if (state === "done") return null;
    const failed = state !== "loading" && state !== "more";
    if (!failed && this.cards.length === 0) return null;
    // Signing in again is what fixes that one, not a retry.
    const retry = failed && state !== "unauthorized";
    return html`${
      failed
        ? html`<div class="text-sm text-red-400" data-scenario-error>
            ${translateText(scenarioPlayErrorKey(state))}
          </div>`
        : null
    }
    ${
      failed && !retry
        ? null
        : html`<button
            type="button"
            class="self-center px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
            data-load-more
            ?disabled=${state === "loading"}
            @click=${() =>
              // A failed first page or own list starts over; a failed
              // later page asks for that page again.
              this.cards.length === 0 || this.tab === "mine"
                ? this.reload()
                : void this.loadPage()}
          >
            ${translateText(
              state === "loading"
                ? "scenario_picker.loading"
                : retry
                  ? "scenario_picker.retry"
                  : "scenario_picker.load_more",
            )}
          </button>`
    }`;
  }

  private renderCard(card: Card): TemplateResult {
    return html`<li>
      <button
        type="button"
        class=${ENTRY_CARD}
        data-scenario-id=${card.id}
        @click=${() => this.openDetail(card)}
      >
        ${entryCard(card)}
      </button>
    </li>`;
  }

  private renderDetail(): TemplateResult {
    const { card, kind, info } = this.detail!;
    return html`<div class="flex flex-col gap-4" data-scenario-detail>
      <div class="flex flex-col lg:flex-row gap-4">
        ${entryThumbnail(card, "w-full lg:w-96 aspect-[16/9] shrink-0")}
        <div class="flex flex-col gap-2 min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="text-xl font-bold text-white break-words">
              ${card.name}
            </h2>
            ${entryBadges(card)}
          </div>
          ${entryAuthor(card)}
          ${
            info?.remixedFrom
              ? html`<div
                  class="text-xs text-white/60 truncate"
                  data-remixed-from
                >
                  ${translateText("scenario_browser.remixed_from", {
                    name: info.remixedFrom.name,
                  })}
                </div>`
              : null
          }
          ${
            card.description === ""
              ? null
              : html`<p class="text-sm text-white/70 whitespace-pre-line">
                  ${card.description}
                </p>`
          }
          ${entryFactList(card)}
        </div>
      </div>
      ${
        kind === "loading"
          ? this.message("scenario_picker.loading")
          : kind === "scenario" || kind === "map"
            ? this.renderPlay(card, kind)
            : this.renderLookupError(card, kind)
      }
      ${this.tab === "mine" ? null : this.renderVote(card)}
      ${this.tab === "mine" ? null : this.renderReport(card)}
    </div>`;
  }

  private renderLookupError(
    card: Card,
    error: ScenarioPlayError,
  ): TemplateResult {
    return html`<div class="flex flex-wrap items-center gap-3">
      <div class="text-sm text-red-400" data-scenario-error>
        ${translateText(scenarioPlayErrorKey(error))}
      </div>
      <button
        type="button"
        class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10"
        data-retry-detail
        @click=${() => this.openDetail(card)}
      >
        ${translateText("scenario_picker.retry")}
      </button>
    </div>`;
  }

  private renderDlcCheck(): TemplateResult | null {
    const key = {
      idle: null,
      checking: null,
      not_yet: "scenario_browser.dlc_not_yet",
      unreachable: "scenario_browser.dlc_unreachable",
      rate_limited: this.dlcCooldownDaily
        ? "scenario_browser.dlc_rate_limited_daily"
        : "scenario_browser.dlc_rate_limited",
      failed: "scenario_browser.dlc_failed",
    }[this.dlcCheck];
    if (key === null) return null;
    return html`<div
      class="text-xs text-amber-100"
      data-dlc-status=${this.dlcCheck}
    >
      ${translateText(key)}
    </div>`;
  }

  // The player went to the store: check the purchase when they come back.
  private onGetDlc = () => {
    if (!isSteamShell()) return;
    this.wentToStore = true;
    // A new store trip: the local answer may flip again.
    this.localSettled = false;
    this.localFlipPending = false;
    this.syncLocalPoll();
  };

  // The manual "I've bought it" retry, under the offer's Steam button: Steam
  // shell only. Its answer is renderDlcCheck.
  private renderDlcBought(): TemplateResult | typeof nothing {
    if (this.userMe === false) return nothing;
    return html`<button
      type="button"
      class="text-xs font-semibold text-white/70 underline decoration-white/30 underline-offset-2 hover:text-white disabled:opacity-50"
      data-dlc-bought
      ?disabled=${this.dlcCheck === "checking" || this.dlcCheck === "rate_limited"}
      @click=${() => void this.checkDlc("button")}
    >
      ${translateText(
        this.dlcCheck === "checking"
          ? "scenario_browser.dlc_checking"
          : "scenario_browser.dlc_bought",
      )}
    </button>`;
  }

  private renderPlay(card: Card, kind: BrowserPick["kind"]): TemplateResult {
    if (!canUseScenarioEditor(this.userMe)) {
      const lobbyFree = html`<p
        class="text-center text-xs text-white/50"
        data-lobby-free
      >
        ${translateText("scenario_browser.lobby_free")}
      </p>`;
      const shell = isSteamShell();
      // No offer where purchases aren't shown (portals, the mobile apps, the
      // Steam app with promotions off), as in the header: only who can play
      // it. Checking a purchase isn't a promotion, so the Steam app keeps
      // "I've bought Deluxe".
      if (currentCtaVariant(this.userMe, this.settings) === "hidden") {
        const notice = shell ? this.renderDlcCheck() : null;
        return html`<div
          class="flex flex-col items-center gap-2 text-center"
          data-dlc-owners-only
        >
          <p class="m-0 text-sm text-white/70">
            ${translateText("deluxe_early_access.open_to_owners", {
              features: translateText(
                "scenario_browser.feature_community_content",
              ),
              count: 2,
            })}
          </p>
          ${shell ? this.renderDlcBought() : nothing} ${notice ?? nothing}
          ${lobbyFree}
        </div>`;
      }
      // Joining a friend's lobby stays free: said under the offer, not in it.
      return html`<div class="flex flex-col gap-2" data-dlc-offer>
        <deluxe-offer
          variant="card"
          campaign="scenario_offer"
          placement="scenario_offer"
          .feature=${SCENARIO_EDITOR_FEATURE}
          .onStoreClick=${shell ? this.onGetDlc : null}
          .actions=${shell ? this.renderDlcBought() : nothing}
          .notice=${shell ? this.renderDlcCheck() : null}
        ></deluxe-offer>
        ${lobbyFree}
      </div>`;
    }
    const pick: BrowserPick = {
      kind,
      entry: {
        id: card.id,
        name: card.name,
        description: card.description,
        version: card.version,
      },
    };
    const button =
      "px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors";
    if (this.picker) {
      return html`<button
        type="button"
        class="${button} self-start bg-blue-600 hover:bg-blue-500 text-white"
        data-select
        @click=${() => this.choose(pick)}
      >
        ${translateText("scenario_browser.select")}
      </button>`;
    }
    return html`<div class="flex flex-wrap gap-2">
      <button
        type="button"
        class="${button} bg-blue-600 hover:bg-blue-500 text-white"
        data-play-solo
        @click=${() => this.play("solo", pick)}
      >
        ${translateText("scenario_browser.play_solo")}
      </button>
      <button
        type="button"
        class="${button} bg-white/10 hover:bg-white/20 text-white border border-white/10"
        data-host
        @click=${() => this.play("host", pick)}
      >
        ${translateText("scenario_browser.host")}
      </button>
      ${this.renderRemix(card, button)}
    </div>`;
  }

  private renderRemix(card: Card, button: string): TemplateResult | null {
    // Remixing opens the editor, which only the Steam app offers.
    if (!canOpenScenarioEditor(this.userMe)) return null;
    const version = this.remixVersion();
    if (version === null) return null;
    return html`<button
        type="button"
        class="${button} bg-white/10 hover:bg-white/20 text-white border border-white/10 disabled:opacity-50"
        data-remix
        ?disabled=${this.remixing}
        @click=${() => void this.remix(card.id, version)}
      >
        ${translateText(
          this.remixing
            ? "scenario_browser.remixing"
            : "scenario_browser.remix",
        )}
      </button>
      ${
        this.remixError === null
          ? null
          : html`<div class="w-full text-sm text-red-400" data-remix-error>
              ${this.remixError}
            </div>`
      }`;
  }

  private renderVote(card: Card): TemplateResult {
    const thumb = (vote: "up" | "down", count: number | undefined) => {
      const pressed = this.myVote === vote;
      return html`<button
        type="button"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-colors border disabled:opacity-50 ${
          pressed
            ? "bg-blue-600/30 border-blue-400/60 text-white"
            : "bg-white/5 hover:bg-white/10 border-white/10 text-white/80"
        }"
        data-vote=${vote}
        aria-pressed=${pressed ? "true" : "false"}
        aria-label=${translateText(`scenario_browser.vote_${vote}`)}
        title=${translateText(`scenario_browser.vote_${vote}`)}
        ?disabled=${this.myVote === "loading" || this.vote === "sending"}
        @click=${() => void this.castVote(card, vote)}
      >
        <svg
          class="w-4 h-4 ${vote === "down" ? "rotate-180" : ""}"
          viewBox="0 0 24 24"
          fill=${pressed ? "currentColor" : "none"}
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path
            d="M7 10v11H3V10h4zm0 0 4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.1 21H7"
          />
        </svg>
        ${count === undefined ? null : html`<span>${count}</span>`}
      </button>`;
    };
    const vote = this.vote;
    return html`<div class="flex flex-wrap items-center gap-2" data-votes>
      ${thumb("up", card.upvotes)} ${thumb("down", card.downvotes)}
      ${
        vote === "idle" || vote === "sending"
          ? null
          : html`<div class="text-sm text-red-400" data-vote-result=${vote}>
              ${translateText(`scenario_browser.vote_${vote}`)}
            </div>`
      }
    </div>`;
  }

  private renderReport(card: Card): TemplateResult {
    const report = this.report;
    if (report === "closed") {
      return html`<button
        type="button"
        class="self-start text-xs text-white/50 hover:text-white underline"
        data-report
        @click=${() => (this.report = "open")}
      >
        ${translateText("scenario_browser.report")}
      </button>`;
    }
    if (report === "open" || report === "sending") {
      return html`<div class="flex flex-col gap-2" data-report-reasons>
        <div class="text-sm text-white/70">
          ${translateText("scenario_browser.report_title")}
        </div>
        <div class="flex flex-wrap gap-2">
          ${SCENARIO_REPORT_REASONS.map(
            (reason) =>
              html`<button
                type="button"
                class="px-3 py-1.5 rounded-lg text-xs transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
                data-reason=${reason}
                ?disabled=${report === "sending"}
                @click=${() => void this.sendReport(card, reason)}
              >
                ${translateText(`scenario_browser.report_reason.${reason}`)}
              </button>`,
          )}
          <button
            type="button"
            class="px-3 py-1.5 rounded-lg text-xs text-white/50 hover:text-white"
            ?disabled=${report === "sending"}
            @click=${() => (this.report = "closed")}
          >
            ${translateText("common.cancel")}
          </button>
        </div>
      </div>`;
    }
    return html`<div
      class="text-sm ${report === "sent" ? "text-white/70" : "text-red-400"}"
      data-report-result=${report}
    >
      ${translateText(`scenario_browser.report_${report}`)}
    </div>`;
  }
}

/**
 * The browser as the Solo and Host modals' picker: opened over them (as a
 * page it would close them), with one Select button that fires
 * `browser-pick` and closes. Its own tag, so the modal router's
 * #modal=scenarios still finds the page.
 *
 * It renders into a <div> of its own under <body>, like ConfirmDialog: the
 * page it sits in is a stacking context below the site's nav and footer, so
 * in there its full-screen overlay had both drawn over its first and last
 * rows.
 */
@customElement("scenario-browser-picker")
export class ScenarioBrowserPicker extends ScenarioBrowserModal {
  protected routerName = undefined;
  protected picker = true;

  createRenderRoot() {
    return document.createElement("div");
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.body.append(this.renderRoot);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    (this.renderRoot as HTMLElement).remove();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "scenario-browser-picker": ScenarioBrowserPicker;
  }
}
