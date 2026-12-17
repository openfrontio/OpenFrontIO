import type {
  FriendEntry,
  InboxEntry,
  LobbyInviteEntry,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { ReactiveController, ReactiveControllerHost } from "lit";
import version from "resources/version.txt?raw";
import { responseHasLinkedIdentity } from "../AccountIdentity";
import { peekAuthHeader } from "../Auth";
import { getCosmeticsHash } from "../Cosmetics";
import { crazyGamesSDK } from "../CrazyGamesSDK";
import {
  fetchFriendRequests,
  FRIEND_REQUESTS_UPDATED_EVENT,
  type FriendRequestsSnapshot,
  nextFriendRequestsSeq,
  publishFriendRequests,
} from "../FriendsApi";
import {
  decodeJwtSub,
  dismissInboxEntry,
  fetchLobbyInviteDetails,
  fetchSocialInbox,
  isSocialLobbyInvitesEnabled,
  type LobbyInviteDetails,
} from "../LobbyInviteApi";
import { latestUserMeResponse } from "../NavAccountButton";
import { SocialInboxSocket } from "../SocialInboxSocket";
import { getGamesPlayed } from "../Utils";
import { boosterKind } from "../XpBoostersApi";

const HELP_SEEN_KEY = "helpSeen";
const STORE_SEEN_HASH_KEY = "storeSeenHash";
const NEWS_SEEN_VERSION_KEY = "newsSeenVersion";
// Ids of the unused boosters (XP and Caps) the player has seen in the Inventory, kept
// per account (boosters belong to one): `xpBoostersSeen:<publicId>`.
const BOOSTERS_SEEN_KEY = "xpBoostersSeen";
const FRIEND_REQUEST_POLL_MS = 60_000;
const SOCIAL_INBOX_FALLBACK_POLL_MS = 30_000;
const LOBBY_DETAILS_REVALIDATE_MS = 10_000;

export interface HydratedLobbyInvite extends LobbyInviteEntry {
  gameMode?: string;
  map?: string;
  playerCount?: number;
  maxPlayers?: number;
}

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
  private _lobbyInvites: HydratedLobbyInvite[] = [];

  private currentPublicId: string | null = null;
  private currentAccountSub: string | null = null;
  private _accountGeneration = 0;
  private socialSocket: SocialInboxSocket | null = null;
  private lobbyInviteFallbackPoll: number | null = null;
  private lobbyInviteTicker: number | null = null;
  private nextLobbyInviteSeq = 0;
  private appliedLobbyInviteSeq = 0;
  private lobbyInviteServerOffsetMs = 0;
  private dismissedInviteCreatedAt = new Map<string, number>();
  private lobbyDetailsCache = new Map<
    string,
    { details: LobbyInviteDetails; fetchedAt: number }
  >();
  private lobbyDetailsLastAttemptAt = new Map<string, number>();
  private lobbyDetailsInFlight = new Map<string, symbol>();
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

  get accountGeneration(): number {
    return this._accountGeneration;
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
    this.lobbyDetailsInFlight.clear();
    this.stopFriendRequestPolling();
    this.friendRequestsEnabled = false;
    this.setFriendRequests([]);

    const nextPublicId =
      response !== false && response.player?.publicId
        ? response.player.publicId
        : null;
    if (nextPublicId !== this.currentPublicId) {
      this._accountGeneration++;
      this.stopSocialInbox();
      this.setLobbyInvites([]);
      this.dismissedInviteCreatedAt.clear();
      this.lobbyDetailsCache.clear();
      this.lobbyDetailsLastAttemptAt.clear();
      this.lobbyDetailsInFlight.clear();
      this.currentPublicId = nextPublicId;
      this.currentAccountSub =
        nextPublicId !== null ? decodeJwtSub(peekAuthHeader()) : null;
      if (nextPublicId !== null) {
        this.startSocialInbox();
      }
    }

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

  private startSocialInbox(): void {
    if (
      !isSocialLobbyInvitesEnabled() ||
      !this.currentPublicId ||
      this.friendRequestPollingPaused
    ) {
      return;
    }
    this.socialSocket ??= new SocialInboxSocket({
      getExpectedSub: () => this.currentAccountSub,
      onSnapshot: (entries, serverTime) => {
        this.appliedLobbyInviteSeq = ++this.nextLobbyInviteSeq;
        this.applyInboxSnapshot(entries, serverTime);
      },
      onEntryAdded: (entry, serverTime) => {
        this.appliedLobbyInviteSeq = ++this.nextLobbyInviteSeq;
        this.applyInboxEntryAdded(entry, serverTime);
      },
      onEntryRemoved: (id) => {
        this.appliedLobbyInviteSeq = ++this.nextLobbyInviteSeq;
        this.applyInboxEntryRemoved(id);
      },
      onConnectionChange: (connected) => {
        if (connected) {
          this.appliedLobbyInviteSeq = ++this.nextLobbyInviteSeq;
          this.stopSocialInboxFallbackPoll();
        } else if (
          this.socialSocket !== null &&
          isSocialLobbyInvitesEnabled() &&
          this.currentPublicId &&
          !this.friendRequestPollingPaused
        ) {
          this.startSocialInboxFallbackPoll();
        }
      },
    });
    this.socialSocket.connect();
    // Initial HTTP load on page load while the socket connects; stopped once the socket is up.
    if (!this.socialSocket.isConnected()) {
      this.startSocialInboxFallbackPoll();
    }
  }

  private startSocialInboxFallbackPoll(): void {
    if (this.lobbyInviteFallbackPoll !== null) return;
    this.lobbyInviteFallbackPoll = window.setInterval(
      () => void this.refreshLobbyInvites(),
      SOCIAL_INBOX_FALLBACK_POLL_MS,
    );
    void this.refreshLobbyInvites();
  }

  private stopSocialInboxFallbackPoll(): void {
    if (this.lobbyInviteFallbackPoll !== null) {
      window.clearInterval(this.lobbyInviteFallbackPoll);
      this.lobbyInviteFallbackPoll = null;
    }
  }

  private ensureLobbyInviteTicker(): void {
    if (this._lobbyInvites.length === 0) {
      this.stopLobbyInviteTicker();
      return;
    }
    this.lobbyInviteTicker ??= window.setInterval(
      () => this.pruneLobbyInvitesTick(),
      1000,
    );
  }

  private stopLobbyInviteTicker(): void {
    if (this.lobbyInviteTicker !== null) {
      window.clearInterval(this.lobbyInviteTicker);
      this.lobbyInviteTicker = null;
    }
  }

  private stopSocialInbox(): void {
    this.appliedLobbyInviteSeq = this.nextLobbyInviteSeq;
    const socket = this.socialSocket;
    this.socialSocket = null;
    if (socket) {
      socket.disconnect();
    }
    this.stopSocialInboxFallbackPoll();
    this.stopLobbyInviteTicker();
  }

  private serverNow(): number {
    return Date.now() + this.lobbyInviteServerOffsetMs;
  }

  /**
   * Computes the remaining seconds before `invite` expires using server-adjusted time.
   */
  inviteRemainingSeconds(invite: Pick<LobbyInviteEntry, "expiresAt">): number {
    return Math.max(1, Math.ceil((invite.expiresAt - this.serverNow()) / 1000));
  }

  private pruneLobbyInvitesTick(): void {
    const now = this.serverNow();
    const active = this._lobbyInvites.filter((inv) => inv.expiresAt > now);
    if (active.length !== this._lobbyInvites.length) {
      this._lobbyInvites = active;
      this.ensureLobbyInviteTicker();
      this.notify();
    } else if (active.length > 0) {
      this.notify();
    }
    const wallNow = Date.now();
    for (const invite of this._lobbyInvites) {
      const lastAttempt = this.lobbyDetailsLastAttemptAt.get(invite.gameID);
      if (
        lastAttempt === undefined ||
        wallNow - lastAttempt >= LOBBY_DETAILS_REVALIDATE_MS
      ) {
        void this.ensureLobbyDetails(invite, false);
      }
    }
  }

  private setLobbyInvites(invites: HydratedLobbyInvite[]): void {
    this._lobbyInvites = invites;
    this.ensureLobbyInviteTicker();
    this.notify();
  }

  private hydrateEntry(entry: LobbyInviteEntry): HydratedLobbyInvite {
    const cached = this.lobbyDetailsCache.get(entry.gameID);
    return cached ? { ...entry, ...cached.details } : { ...entry };
  }

  private isLocallyDismissed(entry: LobbyInviteEntry): boolean {
    const dismissedCreatedAt = this.dismissedInviteCreatedAt.get(entry.id);
    if (dismissedCreatedAt === undefined) return false;
    if (entry.createdAt <= dismissedCreatedAt) return true;
    this.dismissedInviteCreatedAt.delete(entry.id);
    return false;
  }

  private applyInboxSnapshot(entries: InboxEntry[], serverTime: number): void {
    if (Number.isFinite(serverTime)) {
      this.lobbyInviteServerOffsetMs = serverTime - Date.now();
    }
    const now = this.serverNow();
    const next: HydratedLobbyInvite[] = [];
    for (const entry of entries) {
      if (entry.type !== "lobby_invite") continue;
      if (entry.expiresAt <= now) continue;
      if (this.isLocallyDismissed(entry)) continue;
      next.push(this.hydrateEntry(entry));
    }
    this.setLobbyInvites(next);
    for (const invite of next) {
      void this.ensureLobbyDetails(invite, true);
    }
  }

  private applyInboxEntryAdded(entry: InboxEntry, serverTime: number): void {
    if (Number.isFinite(serverTime)) {
      this.lobbyInviteServerOffsetMs = serverTime - Date.now();
    }
    if (entry.type !== "lobby_invite") return;
    if (entry.expiresAt <= this.serverNow()) return;
    if (this.isLocallyDismissed(entry)) return;
    const hydrated = this.hydrateEntry(entry);
    const filtered = this._lobbyInvites.filter((i) => i.id !== hydrated.id);
    this.setLobbyInvites([hydrated, ...filtered]);
    void this.ensureLobbyDetails(hydrated, true);
  }

  private applyInboxEntryRemoved(id: string): void {
    const next = this._lobbyInvites.filter((i) => i.id !== id);
    if (next.length !== this._lobbyInvites.length) {
      this.setLobbyInvites(next);
    }
  }

  private async ensureLobbyDetails(
    invite: LobbyInviteEntry,
    forceRevalidate: boolean,
  ): Promise<void> {
    if (this.lobbyDetailsInFlight.has(invite.gameID)) {
      return;
    }
    const lastAttempt = this.lobbyDetailsLastAttemptAt.get(invite.gameID);
    if (
      !forceRevalidate &&
      lastAttempt !== undefined &&
      Date.now() - lastAttempt < LOBBY_DETAILS_REVALIDATE_MS
    ) {
      return;
    }
    this.lobbyDetailsLastAttemptAt.set(invite.gameID, Date.now());
    const inFlightToken = Symbol();
    this.lobbyDetailsInFlight.set(invite.gameID, inFlightToken);
    const authGeneration = this.authGeneration;
    const pollingGeneration = this.friendRequestPollingGeneration;
    try {
      const result = await fetchLobbyInviteDetails(invite.gameID);
      if (
        authGeneration !== this.authGeneration ||
        pollingGeneration !== this.friendRequestPollingGeneration ||
        this.friendRequestPollingPaused
      ) {
        return;
      }
      if (result.status === "gone") {
        this.lobbyDetailsCache.delete(invite.gameID);
        this.lobbyDetailsLastAttemptAt.delete(invite.gameID);
        // Lobby returned 404 or has already started: hide and DELETE every matching entry.
        const matching = this._lobbyInvites.filter(
          (i) => i.gameID === invite.gameID,
        );
        for (const item of matching) {
          this.dismissLobbyInvite(item.id);
        }
        return;
      }
      if (result.status === "active") {
        this.lobbyDetailsCache.set(invite.gameID, {
          details: result.details,
          fetchedAt: Date.now(),
        });
        let updated = false;
        this._lobbyInvites = this._lobbyInvites.map((item) => {
          if (item.gameID !== invite.gameID) return item;
          updated = true;
          return { ...item, ...result.details };
        });
        if (updated) this.notify();
      }
    } finally {
      if (this.lobbyDetailsInFlight.get(invite.gameID) === inFlightToken) {
        this.lobbyDetailsInFlight.delete(invite.gameID);
      }
    }
  }

  async refreshLobbyInvites(): Promise<void> {
    if (
      !isSocialLobbyInvitesEnabled() ||
      !this.currentPublicId ||
      this.friendRequestPollingPaused ||
      document.hidden
    ) {
      return;
    }
    const authGeneration = this.authGeneration;
    const pollingGeneration = this.friendRequestPollingGeneration;
    const refreshSeq = ++this.nextLobbyInviteSeq;
    const publicId = this.currentPublicId;
    const expectedSub = this.currentAccountSub;
    const result = await fetchSocialInbox(expectedSub);
    if (
      authGeneration !== this.authGeneration ||
      pollingGeneration !== this.friendRequestPollingGeneration ||
      this.currentPublicId !== publicId ||
      this.friendRequestPollingPaused ||
      this.socialSocket?.isConnected()
    ) {
      return;
    }
    if (result === false) {
      this.pruneLobbyInvitesTick();
      return;
    }
    if (refreshSeq <= this.appliedLobbyInviteSeq) {
      return;
    }
    this.appliedLobbyInviteSeq = refreshSeq;
    this.applyInboxSnapshot(result.entries, result.serverTime);
  }

  dismissLobbyInvite(inviteId: string): void {
    const existing = this._lobbyInvites.find((i) => i.id === inviteId);
    this.dismissedInviteCreatedAt.set(
      inviteId,
      existing?.createdAt ?? this.serverNow(),
    );
    this.setLobbyInvites(this._lobbyInvites.filter((i) => i.id !== inviteId));
    if (this.currentPublicId && isSocialLobbyInvitesEnabled()) {
      const expectedSub = this.currentAccountSub;
      void dismissInboxEntry(inviteId, expectedSub).then((ok) => {
        if (!ok) {
          console.warn(
            "Failed to dismiss lobby invite on server; keeping local dismissal tombstone",
            inviteId,
          );
        }
      });
    }
  }

  private handleGameStarting = (): void => {
    if (this.friendRequestPollingPaused) return;
    this.friendRequestPollingPaused = true;
    this.stopFriendRequestPolling();
    this.stopSocialInbox();

    // Let a restored menu start a fresh request immediately even if a request
    // from before the match is still in flight. Its generation check below
    // prevents that older response from publishing after the menu returns.
    this.friendRequestPollingGeneration++;
    this.friendRequestFetch = null;
    this.lobbyDetailsInFlight.clear();
  };

  private handleMenuRestored = (): void => {
    if (!this.friendRequestPollingPaused) return;
    this.friendRequestPollingPaused = false;
    if (this.friendRequestsEnabled) this.beginFriendRequestPolling();
    if (this.currentPublicId) {
      this.startSocialInbox();
      if (this._lobbyInvites.length > 0) {
        this.pruneLobbyInvitesTick();
        if (this._lobbyInvites.length > 0) {
          this.ensureLobbyInviteTicker();
        }
      }
    }
  };

  private handleVisibilityChange = (): void => {
    if (!document.hidden) {
      void this.refreshFriendRequests();
      if (!this.socialSocket?.isConnected()) {
        void this.refreshLobbyInvites();
      }
    }
  };

  private handleFocus = (): void => {
    void this.refreshFriendRequests();
    if (!this.socialSocket?.isConnected()) {
      void this.refreshLobbyInvites();
    }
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

  lobbyInvites(): readonly HydratedLobbyInvite[] {
    return this._lobbyInvites;
  }

  // Only show one nav dot at a time to prevent overwhelming users. The bell
  // represents release, friend, and lobby invite notifications and wins priority.
  showBellDot(): boolean {
    return (
      this._hasNewVersion ||
      this._friendRequests.length > 0 ||
      this._lobbyInvites.length > 0
    );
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
    this.stopSocialInbox();
    this.authGeneration++;
    this.hosts.clear();
    this.loaded = false;
    this._helpSeen = false;
    this._hasNewCosmetics = false;
    this._hasNewVersion = false;
    this._friendRequests = [];
    this._lobbyInvites = [];
    this.currentPublicId = null;
    this.currentAccountSub = null;
    this._accountGeneration++;
    this.nextLobbyInviteSeq = 0;
    this.appliedLobbyInviteSeq = 0;
    this.lobbyInviteServerOffsetMs = 0;
    this.dismissedInviteCreatedAt.clear();
    this.lobbyDetailsCache.clear();
    this.lobbyDetailsLastAttemptAt.clear();
    this.lobbyDetailsInFlight.clear();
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

  lobbyInvites(): readonly HydratedLobbyInvite[] {
    return navNotifications.lobbyInvites();
  }

  get accountGeneration(): number {
    return navNotifications.accountGeneration;
  }

  inviteRemainingSeconds(invite: Pick<LobbyInviteEntry, "expiresAt">): number {
    return navNotifications.inviteRemainingSeconds(invite);
  }

  dismissLobbyInvite(inviteId: string): void {
    navNotifications.dismissLobbyInvite(inviteId);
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
