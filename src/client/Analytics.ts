import type {
  StoreOpenSource,
  StorePlacement,
} from "@openfront/shared/ApiSchemas";
import { getApiBase } from "./ApiBase";
import { peekAuthHeader } from "./Auth";
import type { DeluxePlacement } from "./components/deluxe/DeluxeOffer";
import { crazyGamesSDK } from "./CrazyGamesSDK";
import { isDesktopShell, isIosAppShell, isSteamShell } from "./DesktopShell";
import { currentGameVersion } from "./GameVersion";
import { all, type Cleanup, on } from "./Lifecycle";
import type {
  LoginFailReason,
  LoginMethod,
  LoginTrigger,
} from "./LoginTracking";
import { Platform } from "./Platform";
import type {
  ProgressionViewSource,
  XpPanelViewState,
} from "./ProgressionTracking";
import type { CtaVariant } from "./scenario/MakeYourOwn";
import { generateCryptoRandomUUID } from "./Utils";

// Player analytics: every client event goes through one tracker, which sends
// them to the API's POST /events (infra lib/ClientEvents.ts) every 30 s and
// when the page is hidden or closed. The API adds who the player is, their
// country and their experiment arms; the client never sends those.
//
// Losing a few events is better than slowing the game: a batch that fails is
// sent once more with the next one, then dropped. Each event carries a random
// event_id, so a batch the API stored but whose answer was lost is stored once
// when it is sent again.

const FLUSH_MS = 30_000;
// The API takes at most 50 events a request. Browsers cap all in-flight
// keepalive bodies at 64 KiB together, about 10 full requests, so a pagehide
// flush of several hundred queued events would lose the later batches; the
// 30 s flush keeps the queue far below that.
const MAX_BATCH = 50;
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
  | { event: "checkout_end"; outcome?: "paid" | "cancelled" | "failed" }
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
  platform: "web" | "steam" | "crazygames" | "android" | "ios";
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
// these are. Nothing about the body or player is logged.
export async function sendEvents(body: EventsBody): Promise<SendResult> {
  try {
    // Read the cached token synchronously: analytics never triggers a refresh,
    // and fetch must be issued in this tick so it survives pagehide.
    const auth = peekAuthHeader();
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
  send?: (body: EventsBody) => Promise<SendResult>;
}

export class EventTracker {
  private readonly send: (body: EventsBody) => Promise<SendResult>;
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
    this.queue.push({
      ...event,
      event_id: generateCryptoRandomUUID(),
      client_ts: Date.now(),
    });
  }

  flush(): void {
    const retrying = this.retrying;
    const fresh = this.queue;
    this.retrying = [];
    this.queue = [];
    const events = [...retrying, ...fresh];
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
      void this.send({ ...base, events: batch }).then((result) => {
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
