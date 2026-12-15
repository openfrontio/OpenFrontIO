import type { FriendEntry, UserMeResponse } from "@openfront/shared/ApiSchemas";
import { ReactiveController, ReactiveControllerHost } from "lit";
import version from "resources/version.txt?raw";
import { responseHasLinkedIdentity } from "../AccountIdentity";
import { getCosmeticsHash } from "../Cosmetics";
import { crazyGamesSDK } from "../CrazyGamesSDK";
import {
  fetchFriendRequests,
  FRIEND_REQUESTS_UPDATED_EVENT,
  type FriendRequestsSnapshot,
  nextFriendRequestsSeq,
  publishFriendRequests,
} from "../FriendsApi";
import { latestUserMeResponse } from "../NavAccountButton";
import { getGamesPlayed } from "../Utils";
import { boosterKind } from "../XpBoostersApi";

const HELP_SEEN_KEY = "helpSeen";
const STORE_SEEN_HASH_KEY = "storeSeenHash";
const NEWS_SEEN_VERSION_KEY = "newsSeenVersion";
// Ids of the unused boosters (XP and Caps) the player has seen in the Inventory, kept
// per account (boosters belong to one): `xpBoostersSeen:<publicId>`.
const BOOSTERS_SEEN_KEY = "xpBoostersSeen";
const FRIEND_REQUEST_POLL_MS = 60_000;

function boostersSeenKey(publicId: string): string {
  return `${BOOSTERS_SEEN_KEY}:${publicId}`;
}

// Whether the Inventory is the page on screen. Asks the page itself:
// window.currentPageId says "page-play" when the Inventory replaced another
// open page, because closing that one goes back through showPage.
function inventoryShowing(): boolean {
  const page = document.getElementById("page-inventory");
  return (
    page !== null &&
    !page.classList.contains("hidden") &&
    !document.body.classList.contains("in-game")
  );
}

function readSeenBoosters(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function normalizedVersion(): string {
  const trimmed = version.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

/**
 * Shared notification state for the nav.
 *
 * One store, not one per component: desktop and mobile can both render the
 * utility cluster, but only one poller should fetch friend requests. The dots
 * are also prioritised against each other (bell > store > help), so dismissing
 * one notification must update every component before revealing the next.
 */
class NavNotificationsStore {
  private hosts = new Set<ReactiveControllerHost>();
  private loaded = false;

  private _helpSeen = false;
  private _hasNewCosmetics = false;
  private _hasNewVersion = false;
  private _friendRequests: FriendEntry[] = [];
  // Unused XP boosters not yet seen in the Inventory.
  private _unseenBoosterIds: string[] = [];

  private friendRequestsEnabled = false;
  private friendRequestPollingPaused = false;
  private friendRequestPollingGeneration = 0;
  private friendRequestPoll: number | null = null;
  private friendRequestFetch: {
    authGeneration: number;
    pollingGeneration: number;
    promise: Promise<void>;
  } | null = null;
  private authGeneration = 0;
  // Seq of the snapshot on the bell; see nextFriendRequestsSeq.
  private friendRequestsSeq = 0;

  subscribe(host: ReactiveControllerHost): void {
    this.hosts.add(host);
    this.load();
  }

  unsubscribe(host: ReactiveControllerHost): void {
    this.hosts.delete(host);
  }

  private notify(): void {
    for (const host of this.hosts) host.requestUpdate();
  }

  // Read and attach once per page load; every later subscriber reuses the
  // result and, importantly, the same friend-request interval.
  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.friendRequestPollingPaused =
      document.body.classList.contains("in-game");

    this._helpSeen = localStorage.getItem(HELP_SEEN_KEY) === "true";

    getCosmeticsHash()
      .then((hash: string | null) => {
        const seenHash = localStorage.getItem(STORE_SEEN_HASH_KEY);
        this._hasNewCosmetics = hash !== null && hash !== seenHash;
        this.notify();
      })
      .catch(() => {});

    const currentVersion = normalizedVersion();
    const seenVersion = localStorage.getItem(NEWS_SEEN_VERSION_KEY);
    this._hasNewVersion =
      seenVersion !== null && seenVersion !== currentVersion;
    if (seenVersion === null) {
      localStorage.setItem(NEWS_SEEN_VERSION_KEY, currentVersion);
    }

    document.addEventListener("userMeResponse", this.handleUserMeResponse);
    document.addEventListener(
      FRIEND_REQUESTS_UPDATED_EVENT,
      this.handleFriendRequestsUpdated,
    );
    document.addEventListener("game-starting", this.handleGameStarting);
    document.addEventListener("menu-restored", this.handleMenuRestored);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("focus", this.handleFocus);
    window.addEventListener("showPage", this.handleShowPage);

    // Auth normally resolves before late-created mobile/desktop nav instances.
    // Seed from its cache so such an instance does not wait for an event that
    // has already fired.
    const cached = latestUserMeResponse();
    if (cached !== null) this.applyUserMeResponse(cached);
  }

  // Every way into the Inventory (the nav buttons, the pack modal, the
  // route) goes through showPage, so opening it marks the boosters seen.
  private handleShowPage = (event: Event): void => {
    if ((event as CustomEvent<unknown>).detail === "page-inventory") {
      this.onInventoryClick();
    }
  };

  private handleUserMeResponse = (event: Event): void => {
    this.applyUserMeResponse(
      (event as CustomEvent<UserMeResponse | false>).detail,
    );
  };

  private applyUserMeResponse(response: UserMeResponse | false): void {
    this.applyBoosters(response);
    const generation = ++this.authGeneration;
    this.stopFriendRequestPolling();
    this.friendRequestsEnabled = false;
    this.setFriendRequests([]);

    if (responseHasLinkedIdentity(response)) {
      this.startFriendRequestPolling(generation);
      return;
    }

    // CrazyGames owns its identity outside UserMeResponse. Once its token has
    // produced a backend session, the friends API is available even though no
    // Discord/Google/email/Steam identity appears in the response.
    if (response !== false && crazyGamesSDK.isOnCrazyGames()) {
      void crazyGamesSDK
        .getUserProfile()
        .then((profile) => {
          if (generation !== this.authGeneration || profile === null) return;
          this.startFriendRequestPolling(generation);
        })
        .catch(() => {});
    }
  }

  private startFriendRequestPolling(generation: number): void {
    if (generation !== this.authGeneration) return;
    this.friendRequestsEnabled = true;
    if (this.friendRequestPollingPaused) return;
    this.beginFriendRequestPolling();
  }

  private beginFriendRequestPolling(): void {
    if (this.friendRequestPoll !== null) return;
    this.friendRequestPoll = window.setInterval(
      () => void this.refreshFriendRequests(),
      FRIEND_REQUEST_POLL_MS,
    );
    void this.refreshFriendRequests();
  }

  private stopFriendRequestPolling(): void {
    if (this.friendRequestPoll !== null) {
      window.clearInterval(this.friendRequestPoll);
      this.friendRequestPoll = null;
    }
  }

  private handleGameStarting = (): void => {
    if (this.friendRequestPollingPaused) return;
    this.friendRequestPollingPaused = true;
    this.stopFriendRequestPolling();

    // Let a restored menu start a fresh request immediately even if a request
    // from before the match is still in flight. Its generation check below
    // prevents that older response from publishing after the menu returns.
    this.friendRequestPollingGeneration++;
    this.friendRequestFetch = null;
  };

  private handleMenuRestored = (): void => {
    if (!this.friendRequestPollingPaused) return;
    this.friendRequestPollingPaused = false;
    if (this.friendRequestsEnabled) this.beginFriendRequestPolling();
  };

  private handleVisibilityChange = (): void => {
    if (!document.hidden) void this.refreshFriendRequests();
  };

  private handleFocus = (): void => {
    void this.refreshFriendRequests();
  };

  private handleFriendRequestsUpdated = (event: Event): void => {
    if (!this.friendRequestsEnabled) return;
    const snapshot = (event as CustomEvent<FriendRequestsSnapshot>).detail;
    // Keep the highest seq: a poll that started before the Friends tab's edit
    // or refetch must not resurrect a request it has since resolved, however
    // late its response arrives.
    if (snapshot.seq <= this.friendRequestsSeq) return;
    this.friendRequestsSeq = snapshot.seq;
    this.setFriendRequests(snapshot.incoming);
  };

  private setFriendRequests(requests: FriendEntry[]): void {
    const unchanged =
      requests.length === this._friendRequests.length &&
      requests.every((request, index) => {
        const current = this._friendRequests[index];
        return (
          current?.publicId === request.publicId &&
          current.username === request.username &&
          current.createdAt === request.createdAt
        );
      });
    if (unchanged) return;
    this._friendRequests = [...requests];
    this.notify();
  }

  async refreshFriendRequests(): Promise<void> {
    if (
      !this.friendRequestsEnabled ||
      this.friendRequestPollingPaused ||
      document.hidden
    ) {
      return;
    }
    if (
      this.friendRequestFetch?.authGeneration === this.authGeneration &&
      this.friendRequestFetch.pollingGeneration ===
        this.friendRequestPollingGeneration
    ) {
      return this.friendRequestFetch.promise;
    }

    const authGeneration = this.authGeneration;
    const pollingGeneration = this.friendRequestPollingGeneration;
    const seq = nextFriendRequestsSeq();
    const request = (async () => {
      const requests = await fetchFriendRequests();
      if (
        requests === false ||
        authGeneration !== this.authGeneration ||
        pollingGeneration !== this.friendRequestPollingGeneration ||
        !this.friendRequestsEnabled ||
        this.friendRequestPollingPaused
      ) {
        return;
      }
      publishFriendRequests(requests, seq);
    })();
    this.friendRequestFetch = {
      authGeneration,
      pollingGeneration,
      promise: request,
    };
    try {
      await request;
    } finally {
      if (this.friendRequestFetch?.promise === request) {
        this.friendRequestFetch = null;
      }
    }
  }

  currentVersion(): string {
    return normalizedVersion();
  }

  hasNewVersion(): boolean {
    return this._hasNewVersion;
  }

  friendRequests(): readonly FriendEntry[] {
    return this._friendRequests;
  }

  // Only show one nav dot at a time to prevent overwhelming users. The bell
  // represents both release and friend notifications and wins the priority.
  showBellDot(): boolean {
    return this._hasNewVersion || this._friendRequests.length > 0;
  }

  // A booster waiting to be turned on outranks new Store items: it's
  // something the player already owns.
  showInventoryDot(): boolean {
    return this._unseenBoosterIds.length > 0 && !this.showBellDot();
  }

  showStoreDot(): boolean {
    return (
      this._hasNewCosmetics && !this.showBellDot() && !this.showInventoryDot()
    );
  }

  showHelpDot(): boolean {
    return (
      getGamesPlayed() < 10 &&
      !this._helpSeen &&
      !this.showBellDot() &&
      !this.showInventoryDot() &&
      !this.showStoreDot()
    );
  }

  private applyBoosters(response: UserMeResponse | false): void {
    const unused =
      response === false
        ? []
        : (response.player.xpBoosters ?? [])
            // A kind this client doesn't show wouldn't be in the Inventory.
            .filter((b) => b.state === "unused" && boosterKind(b) !== null)
            .map((b) => b.id);
    this._boostersSeenKey =
      response === false ? null : boostersSeenKey(response.player.publicId);
    const seen = new Set(
      this._boostersSeenKey === null
        ? []
        : readSeenBoosters(this._boostersSeenKey),
    );
    this._unseenBoosterIds = unused.filter((id) => !seen.has(id));
    this._unusedBoosterIds = unused;
    // Already on screen: seen as they arrive, since clicking the nav button
    // of the open page does nothing.
    if (inventoryShowing()) this.onInventoryClick();
    this.notify();
  }

  // The unused boosters as of the last profile, for marking them seen.
  private _unusedBoosterIds: string[] = [];
  // Where the last profile's account keeps its seen boosters.
  private _boostersSeenKey: string | null = null;

  onInventoryClick = (): void => {
    if (this._unseenBoosterIds.length === 0) return;
    // Only ids still unused are kept, so the list doesn't grow forever.
    if (this._boostersSeenKey !== null) {
      try {
        localStorage.setItem(
          this._boostersSeenKey,
          JSON.stringify(this._unusedBoosterIds),
        );
      } catch {
        // Storage blocked: the dot clears for this visit only.
      }
    }
    this._unseenBoosterIds = [];
    this.notify();
  };

  markVersionSeen(): void {
    this._hasNewVersion = false;
    localStorage.setItem(NEWS_SEEN_VERSION_KEY, normalizedVersion());
    this.notify();
  }

  onStoreClick = (): void => {
    this._hasNewCosmetics = false;
    getCosmeticsHash()
      .then((hash: string | null) => {
        if (hash !== null) {
          localStorage.setItem(STORE_SEEN_HASH_KEY, hash);
        }
      })
      .catch(() => {});
    this.notify();
  };

  onHelpClick = (): void => {
    localStorage.setItem(HELP_SEEN_KEY, "true");
    this._helpSeen = true;
    this.notify();
  };

  /** Test seam: drop all state so a fresh load re-reads localStorage. */
  reset(): void {
    if (this.loaded) {
      document.removeEventListener("userMeResponse", this.handleUserMeResponse);
      document.removeEventListener(
        FRIEND_REQUESTS_UPDATED_EVENT,
        this.handleFriendRequestsUpdated,
      );
      document.removeEventListener("game-starting", this.handleGameStarting);
      document.removeEventListener("menu-restored", this.handleMenuRestored);
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
      window.removeEventListener("focus", this.handleFocus);
      window.removeEventListener("showPage", this.handleShowPage);
    }
    this.stopFriendRequestPolling();
    this.authGeneration++;
    this.hosts.clear();
    this.loaded = false;
    this._helpSeen = false;
    this._hasNewCosmetics = false;
    this._hasNewVersion = false;
    this._friendRequests = [];
    this._unseenBoosterIds = [];
    this._unusedBoosterIds = [];
    this._boostersSeenKey = null;
    this.friendRequestsEnabled = false;
    this.friendRequestPollingPaused = false;
    this.friendRequestPollingGeneration++;
    this.friendRequestFetch = null;
    this.friendRequestsSeq = 0;
  }
}

export const navNotifications = new NavNotificationsStore();

/**
 * Host-facing view of {@link navNotifications}: keeps the component subscribed
 * for its lifetime and forwards notification state and actions.
 */
export class NavNotificationsController implements ReactiveController {
  private host: ReactiveControllerHost;

  constructor(host: ReactiveControllerHost) {
    this.host = host;
    host.addController(this);
  }

  hostConnected(): void {
    navNotifications.subscribe(this.host);
  }

  hostDisconnected(): void {
    navNotifications.unsubscribe(this.host);
  }

  currentVersion(): string {
    return navNotifications.currentVersion();
  }

  hasNewVersion(): boolean {
    return navNotifications.hasNewVersion();
  }

  friendRequests(): readonly FriendEntry[] {
    return navNotifications.friendRequests();
  }

  showBellDot(): boolean {
    return navNotifications.showBellDot();
  }

  showStoreDot(): boolean {
    return navNotifications.showStoreDot();
  }

  showInventoryDot(): boolean {
    return navNotifications.showInventoryDot();
  }

  showHelpDot(): boolean {
    return navNotifications.showHelpDot();
  }

  markVersionSeen(): void {
    navNotifications.markVersionSeen();
  }

  onStoreClick = (): void => navNotifications.onStoreClick();
  onInventoryClick = (): void => navNotifications.onInventoryClick();
  onHelpClick = (): void => navNotifications.onHelpClick();
}
