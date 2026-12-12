import type { AdblockState } from "./AdGatekeeper";
import { analytics, type EventTracker } from "./Analytics";
import { gamePortal, type GamePortalName } from "./GamePortal";

// Session events (OPE-927): one session_start per page load, once the first
// /users/@me answer says who the player is, and a session_end each time the
// page is hidden or closed. session_end is best effort: a killed tab or a
// phone that drops the page in the background never sends one, so a session's
// length is read from its last event of any kind, and a session that was
// hidden and came back sends more than one session_end (the last is longest).

// How the player reached this page load. A fixed list: never the referrer URL.
export type SessionEntry =
  | GamePortalName
  | "join_link"
  | "creator_link"
  | "discord"
  | "youtube"
  | "reddit"
  | "search"
  | "other_site"
  | "direct";

// The longest session_start waits for the ad gate's first adblock reading.
// Without one by then it is sent without `adblock`.
const ADBLOCK_WAIT_MS = 5_000;
// Set on the first session in this browser.
const SEEN_KEY = "analytics-seen";

const SEARCH_RE =
  /(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|qwant|startpage)\./;

// The last two labels of a hostname: www.openfront.io and openfront.io are one
// site.
function site(host: string): string {
  return host.split(".").slice(-2).join(".");
}

export function sessionEntry(
  pathname: string,
  referrer: string,
  ownHost: string,
  portal: GamePortalName | null,
): SessionEntry {
  if (portal !== null) return portal;
  // The same paths Main.ts's handleUrl and CreatorCode.ts open.
  if (/^(?:\/v\/[^/]+)?\/(?:w\d+\/)?game\/[^/]+/.test(pathname)) {
    return "join_link";
  }
  if (/^\/c\/[^/]+$/.test(pathname)) return "creator_link";
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    // No referrer: typed, bookmarked, or opened from an app.
    return "direct";
  }
  if (site(host) === site(ownHost.toLowerCase())) return "direct";
  if (/(^|\.)(discord\.com|discordapp\.com|discord\.gg)$/.test(host)) {
    return "discord";
  }
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return "youtube";
  if (/(^|\.)reddit\.com$/.test(host)) return "reddit";
  if (SEARCH_RE.test(host) || host === "search.brave.com") return "search";
  return "other_site";
}

// True the first time this browser has a session; undefined when storage is
// unavailable. A new browser gets a new guest account at the same time, so
// for most players this is their account's first session.
export function firstSession(storage: Storage): boolean | undefined {
  try {
    if (storage.getItem(SEEN_KEY) !== null) return false;
    storage.setItem(SEEN_KEY, "1");
    return true;
  } catch {
    return undefined;
  }
}

// The ad gate's adblock reading (AdGatekeeper's subscribe).
export interface AdblockSource {
  subscribe(fn: (state: AdblockState) => void): () => void;
}

export interface AnalyticsSessionDeps {
  tracker: Pick<EventTracker, "track" | "onHide">;
  entry: SessionEntry;
  firstSession: boolean | undefined;
}

export class AnalyticsSession {
  private readonly tracker: AnalyticsSessionDeps["tracker"];
  private readonly entry: SessionEntry;
  private readonly firstSession: boolean | undefined;
  private readonly startedAt = Date.now();
  private playerSeen = false;
  private adFree: boolean | undefined;
  private started = false;
  // Stops waiting for the adblock reading.
  private stopWaiting = () => {};
  // A session_end was sent and the page hasn't been shown since.
  private ended = false;

  constructor(deps: AnalyticsSessionDeps) {
    this.tracker = deps.tracker;
    this.entry = deps.entry;
    this.firstSession = deps.firstSession;
    this.tracker.onHide(() => this.hidden());
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  private readonly onVisibility = () => {
    if (document.visibilityState === "visible") this.ended = false;
  };

  // The first /users/@me answer (false when there is no session). `adblock`
  // is the ad gate when ads may show, null when they never do (ad-free,
  // portals, the apps): then there's no reading to wait for.
  playerKnown(adFree: boolean | undefined, adblock: AdblockSource | null) {
    if (this.playerSeen) return;
    this.playerSeen = true;
    // Hidden before this, and the start went out then.
    if (this.started) return;
    this.adFree = adFree;
    if (adblock === null) {
      this.start(undefined);
      return;
    }
    const timer = setTimeout(() => this.start(undefined), ADBLOCK_WAIT_MS);
    let unsubscribe: (() => void) | null = null;
    this.stopWaiting = () => {
      clearTimeout(timer);
      unsubscribe?.();
    };
    unsubscribe = adblock.subscribe((state) => this.start(state === "blocked"));
    // The reading was already known and start() ran inside subscribe.
    if (this.started) unsubscribe();
  }

  private start(adblock: boolean | undefined): void {
    if (this.started) return;
    this.started = true;
    this.stopWaiting();
    this.tracker.track({
      event: "session_start",
      entry: this.entry,
      ...(this.firstSession !== undefined
        ? { first_session: this.firstSession }
        : {}),
      ...(adblock !== undefined ? { adblock } : {}),
      ...(this.adFree !== undefined ? { ad_free: this.adFree } : {}),
    });
  }

  // Hidden or closed before the start was sent: send it now, with what is
  // known, so the session isn't lost.
  private hidden(): void {
    this.start(undefined);
    if (this.ended) return;
    this.ended = true;
    this.tracker.track({
      event: "session_end",
      seconds: Math.max(0, Math.round((Date.now() - this.startedAt) / 1000)),
    });
  }

  dispose(): void {
    this.stopWaiting();
    document.removeEventListener("visibilitychange", this.onVisibility);
  }
}

let shared: AnalyticsSession | null = null;

// Starts the page's session. Call at boot, before anything rewrites the
// address bar: the entry is read from the URL the page was served at.
export function startAnalyticsSession(): void {
  shared ??= new AnalyticsSession({
    tracker: analytics(),
    entry: sessionEntry(
      window.location.pathname,
      document.referrer,
      window.location.hostname,
      gamePortal.name(),
    ),
    firstSession: firstSession(window.localStorage),
  });
}

// The page's session; a no-op before startAnalyticsSession.
export function analyticsSession(): Pick<AnalyticsSession, "playerKnown"> {
  return shared ?? { playerKnown: () => {} };
}
