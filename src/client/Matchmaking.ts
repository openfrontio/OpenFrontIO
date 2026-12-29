import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  CloseCode,
  CloseReason,
  isTerminalClose,
} from "@openfront/shared/CloseCodes";
import { isCommitLike } from "@openfront/shared/ServerList";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ClientEnv } from "src/client/ClientEnv";
import { responseHasLinkedIdentity } from "./AccountIdentity";
import { getUserMe, invalidateUserMe } from "./Api";
import { getPlayToken } from "./Auth";
import { BaseModal } from "./components/BaseModal";
import "./components/Difficulties";
import { GameStartAlertController } from "./components/GameStartAlertController";
import { DEFAULT_TITLE_CLASS, modalHeader } from "./components/ui/ModalHeader";
import { broadcastFreshUserMe } from "./Cosmetics";
import { gamePortal } from "./GamePortal";
import type { JoinLobbyEvent } from "./Main";
import {
  ensureServerList,
  matchmakingSite,
  redirectToGameVersion,
} from "./ServerList";
import { describeSocketClose } from "./SocketClose";
import { openSignIn } from "./tracking/LoginTracking";
import type { UsernameInput } from "./UsernameInput";
import { translateText } from "./Utils";

// The matchmaking queues: the ranked ones (same strings as RankedType) and the
// casual, unrated 1v1/2v2, open only at peak hours. Same strings as the API's
// `mode` param and the `/?requeue=` value.
export type MatchmakingMode =
  | "1v1"
  | "2v2"
  | "clanwars"
  | "casual1v1"
  | "casual2v2";

type MatchmakingJoin = {
  type: "join";
  jwt: string;
  clanTag?: string;
};

@customElement("matchmaking-modal")
export class MatchmakingModal extends BaseModal {
  private gameCheckInterval: ReturnType<typeof setInterval> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private intentionalClose = false;
  private leaveLobbyOnClose = true;
  private pendingMatchJoin = false;
  private checkGeneration = 0;
  private checkAbortController: AbortController | null = null;
  // Which queue to join; set by Main from the open-matchmaking event
  // before the modal opens.
  public mode: MatchmakingMode = "1v1";
  @state() private connected = false;
  @state() private socket: WebSocket | null = null;
  @state() private gameID: string | null = null;
  @state() private limitReached = false;
  // The matchmaking service refused this account as untrusted (4103). Only
  // the service decides: it gates ranked on trust behind a flag, so the
  // client never pre-checks trustTier.
  @state() private notTrusted = false;
  // The lobby's latest queue-size broadcast. In clan wars it also counts
  // the players queued for this player's clan, themselves included.
  @state() private queueSize: { count: number; clanCount?: number } | null =
    null;
  private selectedClanTag: string | null = null;
  private elo: number | string = "...";
  private readonly gameStartAlert = new GameStartAlertController(
    this,
    () => this.isModalOpen && this.gameID !== null,
  );

  constructor() {
    super();
    this.id = "page-matchmaking";
  }

  createRenderRoot() {
    return this;
  }

  protected renderHeaderSlot() {
    const title = translateText(
      this.mode === "2v2"
        ? "matchmaking_modal.title_2v2"
        : this.mode === "clanwars"
          ? "matchmaking_modal.title_clanwars"
          : this.mode === "casual1v1"
            ? "matchmaking_modal.title_casual_1v1"
            : this.mode === "casual2v2"
              ? "matchmaking_modal.title_casual_2v2"
              : "matchmaking_modal.title",
    );
    return modalHeader({
      titleContent: html`<span class="${DEFAULT_TITLE_CLASS}">${title}</span>
        ${this.gameStartAlert.renderBell()}`,
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
    });
  }

  protected renderBody() {
    // Clan wars rates the clan, so show who the player is playing for instead.
    const eloDisplay = html`
      <p class="text-center mt-2 mb-4 text-white/60">
        ${
          this.mode === "clanwars"
            ? translateText("matchmaking_modal.clanwars_clan", {
                clan: this.selectedClanTag ?? "",
              })
            : this.mode === "casual1v1" || this.mode === "casual2v2"
              ? translateText("matchmaking_modal.casual_unrated")
              : translateText("matchmaking_modal.elo", { elo: this.elo })
        }
      </p>
    `;
    return html`
      <div class="flex flex-col items-center justify-center gap-6 p-6">
        ${eloDisplay} ${this.renderInner()}
      </div>
    `;
  }

  private renderInner() {
    if (this.notTrusted) {
      // Portals have no purchases, so their variant only suggests playing.
      const info = gamePortal.isOnGamePortal()
        ? "matchmaking_modal.not_trusted_info_crazygames"
        : "matchmaking_modal.not_trusted_info";
      return html`
        <div class="flex flex-col items-center gap-4 text-center">
          <p class="text-white font-bold">
            ${translateText("matchmaking_modal.not_trusted")}
          </p>
          <p class="text-sm text-white/60">${translateText(info)}</p>
        </div>
      `;
    }
    if (this.limitReached) {
      // Portals have no checkout, so no subscription offer there.
      const onGamePortal = gamePortal.isOnGamePortal();
      return html`
        <div class="flex flex-col items-center gap-4 text-center">
          <p class="text-white font-bold">
            ${translateText("matchmaking_modal.limit_reached")}
          </p>
          <p class="text-sm text-white/60">
            ${translateText(
              onGamePortal
                ? "matchmaking_modal.limit_reached_info_portal"
                : "matchmaking_modal.limit_reached_info",
            )}
          </p>
          ${
            onGamePortal
              ? nothing
              : html`<button
                  @click=${this.openSubscriptions}
                  class="px-6 py-3 bg-purple-600 hover:bg-purple-500 text-white font-bold uppercase tracking-wider rounded-xl transition-colors"
                >
                  ${translateText("matchmaking_modal.limit_upsell")}
                </button>`
          }
        </div>
      `;
    }
    if (!this.connected) {
      return this.renderLoadingSpinner(
        translateText("matchmaking_modal.connecting"),
        "blue",
      );
    }
    if (this.gameID === null) {
      return html`
        ${
          this.queueSize !== null
            ? html`
                <p class="text-center text-white/60">
                  ${translateText("matchmaking_modal.queue_size", {
                    count: this.queueSize.count,
                  })}
                </p>
                ${
                  this.queueSize.clanCount !== undefined
                    ? html`
                        <p class="text-center text-white/60">
                          ${translateText("matchmaking_modal.clan_queue_size", {
                            count: this.queueSize.clanCount,
                            clan: this.selectedClanTag ?? "",
                          })}
                        </p>
                      `
                    : ""
                }
              `
            : ""
        }
        ${this.renderLoadingSpinner(
          translateText("matchmaking_modal.searching"),
          "green",
        )}
      `;
    } else {
      return this.renderLoadingSpinner(
        translateText("matchmaking_modal.waiting_for_game"),
        "yellow",
      );
    }
  }

  // Re-enter the queue after a pre-start match cancellation (a matched
  // player never connected to the game server). The modal is normally still
  // open on "waiting for game" at that point — reset back to searching and
  // reconnect. Returns false when the modal was closed in the meantime, so
  // the caller knows nothing was rejoined.
  public requeue(): boolean {
    if (!this.isModalOpen) {
      return false;
    }
    if (this.gameCheckInterval) {
      clearInterval(this.gameCheckInterval);
      this.gameCheckInterval = null;
    }
    this.checkGeneration++;
    this.checkAbortController?.abort();
    this.checkAbortController = null;
    this.leaveLobbyOnClose = true;
    this.pendingMatchJoin = false;
    this.connected = false;
    this.gameID = null;
    this.intentionalClose = false;
    this.limitReached = false;
    this.notTrusted = false;
    this.queueSize = null;
    this.reconnectAttempts = 0;
    void this.connect();
    return true;
  }

  public disarmLeaveOnClose(): void {
    this.leaveLobbyOnClose = false;
  }

  public closeWithoutLeaving(): void {
    this.disarmLeaveOnClose();
    this.close();
  }

  private openSubscriptions = () => {
    // The matchmaking modal isn't registered with the modal router, so it
    // won't be closed by the store opening from the hash change.
    this.close();
    window.location.hash = "modal=store&tab=subscriptions&from=matchmaking";
  };

  // The lobby writes to every queued socket every ~3s (queue-size), so
  // prolonged silence means the connection died without a close frame
  // (locked phone, dropped wifi). Left alone, that leaves a ghost in the
  // queue and games start short-handed — only the client can detect this,
  // so reconnect. Rejoining is safe: one account holds one queue slot.
  private resetWatchdog() {
    this.clearWatchdog();
    this.watchdogTimeout = setTimeout(() => {
      console.warn("[Matchmaking] no server message for 15s, reconnecting");
      if (this.socket) {
        // A dead socket can take a long time to emit its close event;
        // detach handlers so it can't trigger a second reconnect later.
        this.socket.onclose = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.close();
      }
      this.connected = false;
      this.queueSize = null;
      void this.connect();
    }, 15000);
  }

  private clearWatchdog() {
    if (this.watchdogTimeout) {
      clearTimeout(this.watchdogTimeout);
      this.watchdogTimeout = null;
    }
  }

  private selectedClanFrom(userMe: UserMeResponse): string | null {
    // A 2v2 tag (ranked or casual) keeps clanmates together.
    if (
      this.mode !== "2v2" &&
      this.mode !== "casual2v2" &&
      this.mode !== "clanwars"
    ) {
      return null;
    }
    const selectedTag = document
      .querySelector<UsernameInput>("username-input")
      ?.getClanTag();
    if (selectedTag === null || selectedTag === undefined) {
      return null;
    }
    return (
      userMe.player.clans?.find(
        (clan) => clan.tag.toUpperCase() === selectedTag.toUpperCase(),
      )?.tag ?? null
    );
  }

  private showMatchmakingError(messageKey: string) {
    window.dispatchEvent(
      new CustomEvent("show-message", {
        detail: {
          message: translateText(messageKey),
          color: "red",
          duration: 5000,
        },
      }),
    );
  }

  private handleInvalidClan() {
    const rejectedClanTag = this.selectedClanTag;
    this.connected = false;
    this.close();
    this.showMatchmakingError("matchmaking_modal.invalid_clan");

    invalidateUserMe();
    void getUserMe().then((userMe) => {
      if (userMe === false || rejectedClanTag === null) {
        return;
      }
      const stillMember = userMe.player.clans?.some(
        (clan) => clan.tag.toUpperCase() === rejectedClanTag.toUpperCase(),
      );
      if (!stillMember) {
        document
          .querySelector<UsernameInput>("username-input")
          ?.clearClanTag(rejectedClanTag);
      }
    });
  }

  private async connect() {
    // Pending timers from a previous socket must not fire on this one.
    this.clearWatchdog();
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    // Nor may the previous socket itself: requeue()/onOpen() reset
    // intentionalClose and gameID before reconnecting, so a delayed close
    // event from the old socket would look unexpected and schedule a
    // duplicate connection — the server would then kick this one as
    // "replaced by newer connection".
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onclose = null;
      if (this.socket.readyState !== WebSocket.CLOSED) {
        this.socket.close();
      }
    }
    // instance_id is the rendering server's own id, which the API ignores
    // (docs/MultiServer.md) and a static page does not have. Sent only when
    // the page carries one, rather than as an empty parameter.
    const instanceId = ClientEnv.instanceId();
    const instanceParam =
      instanceId === "" ? "" : `instance_id=${encodeURIComponent(instanceId)}&`;
    // The queue is partitioned by build (OPE-470), so a match is only ever
    // assigned on a server this page can play on. Sent only when the build
    // names a commit: the API rejects anything else, and a label like "DEV"
    // names no build to partition by.
    const ownCommit = ClientEnv.gitCommit();
    const versionParam = isCommitLike(ownCommit)
      ? `&version=${encodeURIComponent(ownCommit)}`
      : "";
    // The queue is also partitioned by SITE: a matched game id is resolved
    // through this page's server list, so the API pools this page only with
    // servers registered under the site that list is read for. Without it,
    // any server on the API that shared blue's letter and build could win
    // the match — a branch preview did, on 15 Sept 2026 — and the id would
    // point at a host this page cannot reach. Sent only when the site is a
    // name the API accepts; a page with none joins the legacy shared pool.
    const site = matchmakingSite();
    const siteParam =
      site === undefined ? "" : `&site=${encodeURIComponent(site)}`;
    const socket = new WebSocket(
      `${ClientEnv.jwtIssuer()}/matchmaking/join?${instanceParam}mode=${this.mode}${versionParam}${siteParam}`,
    );
    this.socket = socket;
    let openedAt: number | null = null;
    this.socket.onopen = async () => {
      openedAt = Date.now();
      console.log("Connected to matchmaking server");
      this.connectTimeout = setTimeout(async () => {
        if (this.socket?.readyState !== WebSocket.OPEN) {
          console.warn("[Matchmaking] socket not ready");
          return;
        }
        // Set a delay so the user can see the "connecting" message,
        // otherwise the "searching" message will be shown immediately.
        // Also wait so people who back out immediately aren't added
        // to the matchmaking queue.
        const jwt = await getPlayToken();
        if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        const message: MatchmakingJoin = {
          type: "join",
          jwt,
          ...(this.selectedClanTag === null
            ? {}
            : { clanTag: this.selectedClanTag }),
        };
        socket.send(JSON.stringify(message));
        this.connected = true;
        // The server starts broadcasting queue-size once we're queued;
        // from here on, silence means the connection is dead.
        this.resetWatchdog();
        this.requestUpdate();
      }, 2000);
    };
    this.socket.onmessage = (event) => {
      console.log(event.data);
      this.resetWatchdog();
      const data = JSON.parse(event.data);
      if (data.type === "queue-size") {
        this.queueSize = { count: data.count, clanCount: data.clanCount };
        return;
      }
      if (data.type === "match-assignment") {
        this.clearWatchdog();
        this.intentionalClose = true;
        this.socket?.close();
        console.log(`matchmaking: got game ID: ${data.gameId}`);
        this.gameID = data.gameId;
        this.gameCheckInterval = setInterval(() => this.checkGame(), 1000);
      }
    };
    this.socket.onclose = (event: CloseEvent) => {
      const detail = `Matchmaking socket ${describeSocketClose(socket.url, event, openedAt)}`;
      if (this.intentionalClose || this.gameID !== null) {
        console.log(detail);
      } else {
        console.warn(detail);
      }
      this.clearWatchdog();
      this.queueSize = null;
      if (this.intentionalClose || this.gameID !== null) {
        return;
      }
      // The live matchmaking service still sends these rejections as
      // 1008/1011 with a bare reason; it is moving to the 41xx codes. Accept
      // both until that has shipped, or a player out of free ranked matches
      // would be re-queued by the retry path below instead of told.
      const legacyReason =
        event.code === 1008 || event.code === 1011 ? event.reason : null;
      // Out of free ranked plays — the server will keep refusing until the
      // next UTC day (or a subscription), so don't reconnect.
      if (
        event.code === CloseCode.RankedLimitReached ||
        legacyReason === "ranked_limit_reached"
      ) {
        this.connected = false;
        this.limitReached = true;
        return;
      }
      // Not a trusted account — the server will keep refusing until it is,
      // so don't reconnect.
      if (event.code === CloseCode.NotTrusted) {
        this.connected = false;
        this.notTrusted = true;
        return;
      }
      if (
        event.code === CloseCode.InvalidClan ||
        legacyReason === "invalid_clan"
      ) {
        this.handleInvalidClan();
        return;
      }
      if (
        event.code === CloseCode.ClanVerificationFailed ||
        legacyReason === "clan_verification_failed"
      ) {
        this.connected = false;
        this.close();
        this.showMatchmakingError("matchmaking_modal.clan_verification_failed");
        return;
      }
      if (event.code === CloseCode.Normal) {
        // A newer connection for this account (e.g. a second tab) took the
        // queue slot; this socket was replaced. Do not retry.
        window.dispatchEvent(
          new CustomEvent("show-message", {
            detail: {
              message: translateText("matchmaking_modal.replaced"),
              color: "red",
              duration: 5000,
            },
          }),
        );
        this.close();
        return;
      }
      if (event.code === CloseCode.QueueClosed) {
        // A casual queue outside its hours; the ranked menu says when it
        // opens. Do not retry.
        this.connected = false;
        this.close();
        this.showMatchmakingError(CloseReason.QueueClosed);
        return;
      }
      if (event.code === CloseCode.WarningPending) {
        // Warned since this page loaded: read the account again, so the
        // warning opens here to be acknowledged. Do not retry.
        this.connected = false;
        this.close();
        this.showMatchmakingError(CloseReason.WarningPending);
        void broadcastFreshUserMe();
        return;
      }
      if (event.code === CloseCode.ModeRetired) {
        // The queue this client asked for no longer exists. Do not retry.
        this.connected = false;
        this.close();
        this.showMatchmakingError(CloseReason.ModeRetired);
        return;
      }
      if (isTerminalClose(event.code)) {
        this.connected = false;
        this.close();
        this.showMatchmakingError("matchmaking_modal.rejected");
        return;
      }
      // 1008: the jwt was rejected — getPlayToken() refreshes expired tokens,
      // so rejoining sends a fresh one. Anything else is a server
      // restart/deploy; the queue is in-memory only, so rejoin. Back off in
      // case the failure repeats.
      this.connected = false;
      const delay = Math.min(1000 * 2 ** this.reconnectAttempts++, 15000);
      this.reconnectTimeout = setTimeout(() => this.connect(), delay);
    };
  }

  protected async onOpen(): Promise<void> {
    // Like a lobby bell, a new matchmaking session starts from the saved
    // default; a cancellation requeue keeps any per-session override.
    this.gameStartAlert.reset();
    this.checkAbortController?.abort();
    this.checkAbortController = null;
    this.leaveLobbyOnClose = true;
    this.pendingMatchJoin = false;
    this.gameID = null;
    this.checkGeneration++;
    const userMe = await getUserMe();
    // Early return if modal was closed during async operation
    if (!this.isModalOpen) {
      return;
    }

    // Portal players authenticate through the SDK rather than a linked
    // account, so a signed-in portal user counts as logged in for ranked.
    const portalSignedIn =
      gamePortal.isOnGamePortal() &&
      (await gamePortal.getUserProfile()) !== null;
    if (!this.isModalOpen) {
      return;
    }

    // The `userMe === false` term is not redundant with the predicate below,
    // which also returns false for `false`: it is what stops a signed-in
    // portal player with no /users/@me from falling through to the
    // leaderboard read, which would dereference `false`. It also narrows the
    // type for that read.
    if (
      userMe === false ||
      (!responseHasLinkedIdentity(userMe) && !portalSignedIn)
    ) {
      window.dispatchEvent(
        new CustomEvent("show-message", {
          detail: {
            message: translateText("matchmaking_modal.must_login"),
            color: "red",
            duration: 3000,
          },
        }),
      );
      this.close();
      openSignIn("matchmaking");
      return;
    }

    const row =
      this.mode === "2v2"
        ? userMe.player.leaderboard?.twoVtwo
        : userMe.player.leaderboard?.oneVone;
    this.elo = row?.elo ?? translateText("matchmaking_modal.no_elo");
    this.selectedClanTag = this.selectedClanFrom(userMe);
    // Clan wars is played for a clan: without one of the player's own clans
    // selected the service would only refuse the join.
    if (this.mode === "clanwars" && this.selectedClanTag === null) {
      this.close();
      this.showMatchmakingError("matchmaking_modal.clan_required");
      return;
    }

    this.connected = false;
    this.gameID = null;
    this.intentionalClose = false;
    this.limitReached = false;
    this.queueSize = null;
    this.reconnectAttempts = 0;
    this.notTrusted = false;
    void this.connect();
  }

  protected onClose(): void {
    this.checkGeneration++;
    this.checkAbortController?.abort();
    this.checkAbortController = null;
    const shouldLeave = this.leaveLobbyOnClose && this.pendingMatchJoin;
    const canceledLobbyId = this.gameID;
    this.pendingMatchJoin = false;
    this.gameID = null;

    this.gameStartAlert.reset();
    this.connected = false;
    this.intentionalClose = true;
    this.socket?.close();
    this.clearWatchdog();
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.gameCheckInterval) {
      clearInterval(this.gameCheckInterval);
      this.gameCheckInterval = null;
    }

    if (shouldLeave) {
      const ev = new CustomEvent("leave-lobby", {
        detail: canceledLobbyId ? { lobby: canceledLobbyId } : undefined,
        bubbles: true,
        composed: true,
      });
      if (this.isConnected) {
        this.dispatchEvent(ev);
      } else {
        document.dispatchEvent(ev);
      }
    }
  }

  disconnectedCallback(): void {
    this.onClose();
    super.disconnectedCallback();
  }

  private static readonly CHECK_GAME_TIMEOUT_MS = 3000;

  private async checkGame() {
    const targetGameId = this.gameID;
    const gen = this.checkGeneration;
    if (
      this.checkAbortController !== null ||
      this.pendingMatchJoin ||
      !this.isModalOpen ||
      targetGameId === null
    ) {
      return;
    }

    const abort = new AbortController();
    this.checkAbortController = abort;
    const timeoutId = setTimeout(() => {
      abort.abort();
      if (this.checkAbortController === abort) {
        this.checkAbortController = null;
      }
    }, MatchmakingModal.CHECK_GAME_TIMEOUT_MS);
    abort.signal.addEventListener("abort", () => clearTimeout(timeoutId), {
      once: true,
    });
    try {
      // The matched game may carry any server's letter: resolve it through
      // the API's list (multi-server v2) rather than this page's own map. The
      // version check waits until the game exists, below: this poll fires
      // every second and must never navigate.
      await ensureServerList();
      if (
        abort.signal.aborted ||
        !this.isModalOpen ||
        this.gameID !== targetGameId ||
        this.checkGeneration !== gen
      ) {
        return;
      }
      const url = `${ClientEnv.gameHttpBase(targetGameId)}/${ClientEnv.gameWorkerPath(targetGameId)}/api/game/${targetGameId}/exists`;

      const response = await fetch(url, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: abort.signal,
      });
      if (
        abort.signal.aborted ||
        !this.isModalOpen ||
        this.gameID !== targetGameId ||
        this.checkGeneration !== gen
      ) {
        return;
      }

      const gameInfo = await response.json();
      if (
        abort.signal.aborted ||
        !this.isModalOpen ||
        this.gameID !== targetGameId ||
        this.checkGeneration !== gen
      ) {
        return;
      }

      if (response.status !== 200) {
        console.warn(`Error checking game ${targetGameId}: ${response.status}`);
        return;
      }

      if (!gameInfo.exists) {
        console.info(
          `Game ${targetGameId} does not exist or hasn't started yet`,
        );
        return;
      }

      if (this.gameCheckInterval) {
        clearInterval(this.gameCheckInterval);
        this.gameCheckInterval = null;
      }

      // A match is made by rating, not by build, so it can land on a server
      // running another version. Open the game at that version now: being
      // bounced at join time costs a page load, which a ranked game's start
      // deadline does not allow. See docs/MultiServer.md, "Opening a game at
      // its server's version" (OPE-471).
      if (redirectToGameVersion(targetGameId)) {
        return;
      }

      this.pendingMatchJoin = true;
      const dispatched = this.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: {
            gameID: targetGameId,
            source: "matchmaking",
          } as JoinLobbyEvent,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      if (!dispatched || !this.isModalOpen || this.checkGeneration !== gen) {
        this.pendingMatchJoin = false;
      }
    } catch (err) {
      if (
        abort.signal.aborted ||
        (err instanceof Error &&
          (err.name === "AbortError" || err.name === "TimeoutError"))
      ) {
        return;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      if (this.checkAbortController === abort) {
        this.checkAbortController = null;
      }
    }
  }
}
