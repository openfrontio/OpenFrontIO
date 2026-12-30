import type {
  StoreOpenSource,
  StorePlacement,
} from "@openfront/shared/ApiSchemas";
import {
  type AnalyticsPlatform,
  CLIENT_PLATFORM_PARAM,
} from "@openfront/shared/WireSchemas";
import { getApiBase } from "../ApiBase";
import {
  currentSessionSub,
  knownSignedOut,
  peekAuthHeader,
  sessionSubOf,
} from "../Auth";
import type { DeluxePlacement } from "../components/deluxe/DeluxeOffer";
import { crazyGamesSDK } from "../CrazyGamesSDK";
import { isDesktopShell, isIosAppShell, isSteamShell } from "../DesktopShell";
import type { GamePortalName } from "../GamePortal";
import { currentGameVersion } from "../GameVersion";
import { all, type Cleanup, on } from "../Lifecycle";
import { Platform } from "../Platform";
import type { CtaVariant } from "../scenario/MakeYourOwn";
import { generateCryptoRandomUUID } from "../Utils";
import type { CheckoutAnswer } from "./CheckoutTracking";
import type {
  LoginFailReason,
  LoginMethod,
  LoginTrigger,
} from "./LoginTracking";
import type {
  ProgressionViewSource,
  XpPanelViewState,
} from "./ProgressionTracking";

// Player analytics: every client event goes through one tracker, which sends
// them to the API's POST /events (infra lib/ClientEvents.ts) every 30 s and
// when the page is hidden or closed. The API adds who the player is, their
// country and their experiment arms; the client never sends those.
//
// Losing a few events is better than slowing the game: a batch that fails is
// sent once more with the next one, then dropped. Each event carries a random
// event_id, so a batch the API stored but whose answer was lost is stored once
// when it is sent again.
//
// The API takes whose events they are from the token a batch is sent with,
// read when it is sent. Most events are true whoever sends them, but some
// describe the account that was signed in when they happened: those go only
// with that account's token, wait a while for it while it is being renewed
// (or a renewal went unanswered), and are dropped once that account is gone
// (signed out, or another account signed in) or the wait is over.

const FLUSH_MS = 30_000;
// The API takes at most 50 events a request. Browsers cap all in-flight
// keepalive bodies at 64 KiB together, about 10 full requests, so a pagehide
// flush of several hundred queued events would lose the later batches; the
// 30 s flush keeps the queue far below that.
const MAX_BATCH = 50;
// The events whose fields describe the signed-in account (what it can open or
// owns, or the guest it signed in from): sent only as the account they were
// tracked for.
const ACCOUNT_EVENTS: ReadonlySet<AnalyticsEvent["event"]> = new Set([
  "editor_cta_impression",
  "editor_cta_click",
  "guest_signed_in",
]);
// How many flushes an account's event waits for its token (~5 min).
const MAX_WAITS = 10;
// The API's pattern for client_version.
const CLIENT_VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;

// The events this client sends, with their own fields (the API's
// ClientEventSchemas).
export type AnalyticsEvent =
  | {
      event: "session_start";
      entry: string;
      first_session?: boolean;
      adblock?: boolean;
      ad_free?: boolean;
    }
  | { event: "session_end"; seconds: number }
  | { event: "shop_open"; source: StoreOpenSource }
  | {
      event: "item_impression" | "item_click";
      item: string;
      placement: StorePlacement;
    }
  | {
      // The "Make your own" link after a custom map's credit in its lobby
      // (scenario/MakeYourOwnCta); the Deluxe offer
      // (components/deluxe/DeluxeOffer): the scenario detail, the scenario
      // browser's header, the end screen's promo, and the end screen of a
      // custom map (end_screen: the offer, or the credit's link for a player
      // with the editor); and the scenario browser's "Scenario editor"
      // button for a player who can't open the editor there
      // (scenario_header_button, clicks only).
      event: "editor_cta_impression" | "editor_cta_click";
      placement:
        | "lobby_map"
        | "lobby_scenario"
        | "scenario_header_button"
        | DeluxePlacement;
      variant: Exclude<CtaVariant, "hidden">;
    }
  | {
      // The Steam store widget (components/SteamWishlist) and the "Buy on
      // Steam" button (components/SteamWishlistButton). placement is the
      // UTM campaign. Clicks inside the widget's iframe are Steam's and can't
      // be seen, so only the button sends clicks.
      event: "steam_cta_view" | "steam_cta_click";
      placement: string;
      kind: "widget" | "button";
    }
  | { event: "shop_tab"; tab: string; sub_tab?: string }
  | { event: "shop_close"; seconds: number; items_seen: number }
  | {
      event: "checkout_start";
      item: string;
      placement?: StorePlacement;
      price?: number;
      currency: "plutonium" | "caps" | "cash";
      provider?: "stripe" | "steam" | "google";
    }
  | {
      event: "checkout_end";
      outcome?: "paid" | "cancelled" | "failed";
      provider?: "stripe" | "steam";
      reason?: string;
      seconds?: number;
      attempt?: number;
      order_id?: string;
    }
  | {
      event: "checkout_question_view";
      item: string;
      provider: "steam";
      order_id: string;
    }
  | {
      event: "checkout_question_answer";
      item: string;
      provider: "steam";
      order_id: string;
      answer: CheckoutAnswer | "skipped";
    }
  | {
      event: "buy_click";
      item: string;
      placement?: StorePlacement;
      currency: "plutonium" | "caps" | "cash";
      price?: number;
      result: BuyClickResult;
      shortfall?: number;
    }
  | {
      event: "lobby_join";
      kind: "public" | "private" | "singleplayer" | "ranked" | "casual";
      mode: "ffa" | "team";
    }
  | {
      event: "lobby_exit";
      seconds: number;
      outcome: "started" | "left" | "kicked" | "error" | "spectating";
    }
  | {
      event: "game_leave";
      seconds: number;
      outcome: "finished" | "quit" | "disconnected";
      game_id: string;
    }
  | {
      event: "ad_slot";
      slot: string;
      requests: number;
      filled: number;
      seconds_visible: number;
    }
  | {
      event: "progression_view";
      source: ProgressionViewSource;
      own: boolean;
      level?: number;
      prestige?: number;
    }
  | {
      event: "xp_panel_view";
      state: XpPanelViewState;
      xp?: number;
      levels_gained?: number;
    }
  | { event: "login_prompt_shown"; trigger: LoginTrigger }
  | {
      event: "login_start";
      method: LoginMethod;
      trigger: LoginTrigger;
      attempt_id: string;
    }
  | {
      event: "login_fail";
      method: LoginMethod;
      reason: LoginFailReason;
      attempt_id?: string;
    }
  | {
      event: "login_complete";
      method: LoginMethod;
      new_account?: boolean;
      previous_public_id?: string;
      attempt_id?: string;
    }
  // A game-portal guest signed in through the portal (LoginTracking).
  | {
      event: "guest_signed_in";
      guest_public_id: string;
      method: GamePortalName;
    };

// What a buy button press did: "sent" to the purchase, or stopped before it.
export type BuyClickResult =
  | "sent"
  | "insufficient"
  | "signed_out"
  | "unreachable"
  | "debt";

type QueuedEvent = AnalyticsEvent & { event_id: string; client_ts: number };

export interface EventsBody {
  platform: AnalyticsPlatform;
  client_version: string;
  device: "desktop" | "mobile" | "tablet";
  session_id: string;
  events: QueuedEvent[];
}

// "retry": the API was unreachable or busy, so the batch may go once more.
// "drop": the API refused it; it would refuse it again.
export type SendResult = "ok" | "retry" | "drop";

export function analyticsPlatform(): EventsBody["platform"] {
  if (isSteamShell()) return "steam";
  // Before the shell check: the iOS app may define the shell global too.
  if (isIosAppShell()) return "ios";
  // Then only the Android app is left.
  if (isDesktopShell()) return "android";
  if (crazyGamesSDK.isOnCrazyGames()) return "crazygames";
  return "web";
}

// The URL with this client's platform added as a query parameter, for the
// API and game server calls whose spend or order is recorded per platform
// (shop buys, checkout, reward claims, donations, lobby queue and boost) and
// for the game socket. Analytics only: nothing is decided on it. A query
// parameter rather than a header, so an API or game server that doesn't read
// it yet ignores it, and no CORS preflight changes.
export function withClientPlatform(url: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${CLIENT_PLATFORM_PARAM}=${analyticsPlatform()}`;
}

export function analyticsDevice(): EventsBody["device"] {
  if (!Platform.isTouch) return "desktop";
  return Math.min(screen.width, screen.height) >= 600 ? "tablet" : "mobile";
}

function clientVersion(): string {
  try {
    const version = currentGameVersion();
    return CLIENT_VERSION_RE.test(version) ? version : "unknown";
  } catch {
    // No BOOTSTRAP_CONFIG on this page.
    return "unknown";
  }
}

// Fire and forget, with keepalive so the request outlives the page on
// pagehide. Not sendBeacon: it can't send the token that says whose events
// these are. Nothing about the body or player is logged. `auth` is the cached
// token, read synchronously: analytics never triggers a refresh, and fetch
// must be issued in this tick so it survives pagehide.
export async function sendEvents(
  body: EventsBody,
  auth: string = peekAuthHeader(),
): Promise<SendResult> {
  try {
    const response = await fetch(`${getApiBase()}/events`, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        ...(auth !== "" ? { Authorization: auth } : {}),
      },
      body: JSON.stringify(body),
    });
    if (response.ok) return "ok";
    return response.status === 429 || response.status >= 500 ? "retry" : "drop";
  } catch {
    // Unreachable. Analytics never surfaces an error.
    return "retry";
  }
}

export interface EventTrackerDeps {
  send?: (body: EventsBody, auth: string) => Promise<SendResult>;
  // The bearer header to send with, "" for none (peekAuthHeader).
  auth?: () => string;
  // The signed-in account's subject, null for none (currentSessionSub).
  account?: () => string | null;
  // No account, for sure: not a token dropped by a renewal that went
  // unanswered (knownSignedOut).
  signedOut?: () => boolean;
}

export class EventTracker {
  private readonly send: (
    body: EventsBody,
    auth: string,
  ) => Promise<SendResult>;
  private readonly auth: () => string;
  private readonly account: () => string | null;
  private readonly signedOut: () => boolean;
  // The account an ACCOUNT_EVENTS event was tracked for (null: none), and
  // the flushes it has waited for that account's token.
  private readonly trackedFor = new WeakMap<
    QueuedEvent,
    { account: string | null; waits: number }
  >();
  // The account last seen signed in, while no one is known to have signed
  // out since: whose a token dropped by an unanswered renewal was.
  private lastAccount: string | null = null;
  // One per page load.
  private readonly sessionId = generateCryptoRandomUUID();
  private queue: QueuedEvent[] = [];
  // Events whose batch failed once: they go with the next batch, and are
  // dropped if that fails too.
  private retrying: QueuedEvent[] = [];
  private readonly interval: ReturnType<typeof setInterval>;
  private readonly stopListening: Cleanup;
  private readonly hideListeners: (() => void)[] = [];

  constructor(deps: EventTrackerDeps = {}) {
    this.send = deps.send ?? sendEvents;
    this.auth = deps.auth ?? (() => peekAuthHeader());
    this.account = deps.account ?? (() => currentSessionSub());
    this.signedOut = deps.signedOut ?? (() => knownSignedOut());
    this.interval = setInterval(() => this.flush(), FLUSH_MS);
    this.stopListening = all(
      on(window, "pagehide", this.onPageHide),
      on(document, "visibilitychange", this.onVisibility),
    );
  }

  private readonly onPageHide = () => this.hidden();
  private readonly onVisibility = () => {
    if (document.visibilityState === "hidden") this.hidden();
  };

  // Runs `fn` each time the page is hidden or closed, just before that flush,
  // so what it tracks goes out with it.
  onHide(fn: () => void): () => void {
    this.hideListeners.push(fn);
    return () => {
      const i = this.hideListeners.indexOf(fn);
      if (i !== -1) this.hideListeners.splice(i, 1);
    };
  }

  private hidden(): void {
    for (const fn of this.hideListeners) fn();
    this.flush();
  }

  track(event: AnalyticsEvent): void {
    const queued: QueuedEvent = {
      ...event,
      event_id: generateCryptoRandomUUID(),
      client_ts: Date.now(),
    };
    if (ACCOUNT_EVENTS.has(event.event))
      this.trackedFor.set(queued, { account: this.subject(), waits: 0 });
    this.queue.push(queued);
  }

  // Who is signed in. With no token and no sign-out settled (a renewal that
  // went unanswered drops the token, not the session), the account last seen.
  private subject(): string | null {
    try {
      const account = this.account();
      if (account !== null) this.lastAccount = account;
      else if (this.signedOut()) this.lastAccount = null;
    } catch {
      // Analytics never surfaces an error: as last seen.
    }
    return this.lastAccount;
  }

  flush(): void {
    const retrying = this.retrying;
    const fresh = this.queue;
    this.retrying = [];
    this.queue = [];
    // Analytics never surfaces an error: no token readable is none.
    let auth = "";
    try {
      auth = this.auth();
    } catch {
      // Sent as no one.
    }
    const session = this.subject();
    const sender = auth.startsWith("Bearer ")
      ? sessionSubOf(auth.slice("Bearer ".length))
      : null;
    // An account's event goes with its token. Its account still signed in
    // but without a usable token (one about to expire, or a renewal that went
    // unanswered): it waits for a later flush, where it is checked again.
    const fate = (e: QueuedEvent): "send" | "wait" | "drop" => {
      const tracked = this.trackedFor.get(e);
      if (tracked === undefined || tracked.account === sender) return "send";
      if (tracked.account === null || tracked.account !== session) {
        return "drop";
      }
      tracked.waits++;
      return tracked.waits <= MAX_WAITS ? "wait" : "drop";
    };
    const events: QueuedEvent[] = [];
    for (const e of retrying) {
      const f = fate(e);
      if (f === "send") events.push(e);
      else if (f === "wait") this.retrying.push(e);
    }
    for (const e of fresh) {
      const f = fate(e);
      if (f === "send") events.push(e);
      else if (f === "wait") this.queue.push(e);
    }
    if (events.length === 0) return;
    const firstTry = new Set(fresh);
    const base = {
      platform: analyticsPlatform(),
      client_version: clientVersion(),
      device: analyticsDevice(),
      session_id: this.sessionId,
    };
    for (let i = 0; i < events.length; i += MAX_BATCH) {
      const batch = events.slice(i, i + MAX_BATCH);
      void this.send({ ...base, events: batch }, auth).then((result) => {
        if (result !== "retry") return;
        this.retrying.push(...batch.filter((e) => firstTry.has(e)));
      });
    }
  }

  dispose(): void {
    this.flush();
    clearInterval(this.interval);
    this.stopListening();
  }
}

let shared: EventTracker | null = null;

// The page's tracker, made on first use.
export function analytics(): EventTracker {
  shared ??= new EventTracker();
  return shared;
}
