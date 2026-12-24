import {
  isVerifiedUsername,
  type PlayerProfile,
  type PlayerStatsTree,
  type PublicProgress,
  type SeasonResult,
} from "@openfront/shared/ApiSchemas";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { PlayerCardRefs } from "@openfront/shared/PlayerCardSchemas";
import type { StaffRole } from "@openfront/shared/StaffTag";
import { html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ClientEnv } from "src/client/ClientEnv";
import { fetchPublicPlayerProfile } from "./Api";
import type { PlayerGameHistoryCache } from "./components/baseComponents/stats/PlayerGameHistoryView";
import "./ClanModal";
import "./components/baseComponents/Button";
import "./components/baseComponents/stats/PlayerGameHistoryView";
import { BaseModal } from "./components/BaseModal";
import "./components/baseComponents/stats/PlayerStatsTree";
import {
  buildPlayerCardView,
  type PlayerCardView,
} from "./components/card/PlayerCardModel";
import "./components/clan/ClanCard";
import {
  ffaSummaryFromProfile,
  type FfaRatingSummaryData,
} from "./components/ffaRating/FfaRatingSummary";
import "./components/PlayerName";
import { renderSeasonResults } from "./components/SeasonResults";
import "./components/card/PlayerCard";
import "./components/ProfileCard";
import { modalHeader } from "./components/ui/ModalHeader";
import "./components/ProfileProgression";
import "./components/ProfileShare";
import { usernameText } from "./components/ui/UsernameText";
import { verifiedBadge } from "./components/ui/VerifiedBadge";
import { fetchCosmetics } from "./Cosmetics";
import "./GameStatsModal";
import "./LeaderboardModal";
import { modalRouter } from "./ModalRouter";
import { loadPlayerProgress } from "./PlayerProgress";
import {
  isOwnAccount,
  PROVISIONAL_PROGRESS_CHANGED,
  provisionalProgress,
  scoredGames,
} from "./ProvisionalProgress";
import { trackProgressionView } from "./tracking/ProgressionTracking";
import {
  parsePlayerProfilePath,
  playerProfileUrl,
} from "./utilities/PlayerProfileUrl";
import { currentPagePath, translateText } from "./Utils";

export { playerProfileUrl };

// Every opening of a profile, numbered: keys the once-per-opening flourishes.
let profileOpenings = 0;

/** Where a profile was opened from, i.e. where its Back button leads. */
export type ProfileOrigin = "clan" | "leaderboard" | "account";

@customElement("player-profile-modal")
export class PlayerProfileModal extends BaseModal {
  protected routerName = "profile";

  @state() private publicId: string | null = null;
  @state() private username: string | null = null;
  @state() private statsTree: PlayerStatsTree | null = null;
  @state() private clans: NonNullable<PlayerProfile["clans"]> = [];
  @state() private displayClanTag: string | null = null;
  // The staff tag, shown in place of the clan tag (null when none or hidden).
  @state() private staffRole: StaffRole | null = null;
  @state() private ffaRating: FfaRatingSummaryData | null = null;
  // The player's saved card (null without one), and the catalogue its items
  // are looked up in (null until it loads: the card then shows without art).
  @state() private card: PlayerCardRefs | null = null;
  @state() private cardCosmetics: Cosmetics | null = null;
  @state() private seasonResults: SeasonResult[] = [];
  // Level / XP, when progression is on and the player has any.
  @state() private progress: PublicProgress | null = null;
  @state() private loading = false;
  // The link this profile was opened from (`openfront.io/player/<id>`), when
  // it was opened from one: the not-found state shows it.
  @state() private openedLink: string | null = null;
  private openedFrom: ProfileOrigin | null = null;
  // Mirrors the account modal's Games tab: keep the accumulated history list +
  // cursor across tab switches (and the game-stats detour) so re-entering Games
  // restores the scroll position the viewer had built up.
  private gameHistoryCache: PlayerGameHistoryCache | null = null;
  private gamesScrollTop = 0;
  private restoreGamesScrollAfterOpen = false;
  // Bumped on every profile load so a superseded in-flight response is dropped.
  private loadGeneration = 0;
  // The Progression tab was asked for (a link, or the tab the profile was
  // last left on) before this player's progress arrived. The tab only exists
  // for a player with progress, so it's selected once that lands.
  private wantsProgressionTab = false;
  // The Progression tab's progression_view went out: once each time the tab
  // shows (an opening, or the tab picked again), when the progress is in.
  private progressionViewSent = false;
  // This opening's link named the Progression tab: its first view is the
  // link's.
  private progressionFromLink = false;
  // Counts fresh openings, to key the profile card's once-per-open flourish.
  private openCount = 0;

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(
      PROVISIONAL_PROGRESS_CHANGED,
      this.handleProvisionalChanged,
    );
  }

  disconnectedCallback(): void {
    document.removeEventListener(
      PROVISIONAL_PROGRESS_CHANGED,
      this.handleProvisionalChanged,
    );
    super.disconnectedCallback();
  }

  // Bumped by every read of the progress, so the last one started wins.
  private progressRead = 0;

  // The player's own level counts XP from games still waiting to be scored,
  // and that changed (ProvisionalProgress.ts).
  private handleProvisionalChanged = (event: Event): void => {
    if (scoredGames(event).length > 0) this.rereadProgress();
    this.requestUpdate();
  };

  // A pending game was scored: on the viewer's own open profile, read the
  // progress again, for its history and milestones. The level holds
  // meanwhile (and on a stale read): the scored game's XP counts onto any
  // figure that doesn't include it yet (ProvisionalProgress.ts).
  private rereadProgress(): void {
    const publicId = this.publicId;
    if (publicId === null || this.progress === null) return;
    if (!this.isConnected || !this.isOpen() || !isOwnAccount(publicId)) return;
    const gen = this.loadGeneration;
    const read = ++this.progressRead;
    void loadPlayerProgress(publicId).then((progress) => {
      if (gen !== this.loadGeneration || read !== this.progressRead) return;
      if (progress === null || this.publicId !== publicId) return;
      this.progress = progress;
    });
  }

  protected onTabEnter(key: string): void {
    if (key === "progression") this.progressionViewSent = false;
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    this.trackProgressionTab();
  }

  // Sends the Progression tab's view once the progress shows. Another
  // player's level and prestige, but never who they are.
  private trackProgressionTab(): void {
    if (this.progressionViewSent || this.activeTab !== "progression") return;
    if (!this.isOpen()) return;
    const view = this.progressView();
    if (view === null) return;
    this.progressionViewSent = true;
    trackProgressionView({
      source: this.progressionFromLink ? "link" : "profile",
      own: isOwnAccount(this.publicId),
      level: view.progress.level,
      prestige: view.progress.prestige,
    });
    this.progressionFromLink = false;
  }

  private progressView() {
    return this.progress === null
      ? null
      : provisionalProgress(this.publicId, this.progress);
  }

  protected modalConfig() {
    return {
      maxWidth: "960px",
      tabs: [
        { key: "stats", label: translateText("account_modal.tab_stats") },
        { key: "games", label: translateText("account_modal.tab_games") },
        { key: "clans", label: translateText("account_modal.tab_clans") },
        // Only for a player with a level: there is nothing to show otherwise.
        ...(this.progress === null
          ? []
          : [
              {
                key: "progression",
                label: translateText("account_modal.tab_progression"),
              },
            ]),
      ],
    };
  }

  protected renderHeaderSlot() {
    return modalHeader({
      title: translateText("player_profile.title"),
      // The account username takes over the title when set — not uppercased
      // like the default title, since name casing is meaningful — and the
      // right chip then always shows the publicId.
      titleContent: this.username
        ? html`<span
            class="text-white text-xl lg:text-2xl font-bold tracking-wide break-words hyphens-auto min-w-0 inline-flex items-center gap-2"
          >
            ${usernameText(this.username)}
            ${
              isVerifiedUsername(this.username)
                ? verifiedBadge("w-5 h-5")
                : nothing
            }
          </span>`
        : undefined,
      onBack: () => this.back(),
      ariaLabel: translateText("common.back"),
      rightContent: this.publicId
        ? html`
            <player-name
              class="shrink-0"
              .publicId=${this.publicId}
              .copyText=${playerProfileUrl(this.publicId)}
            ></player-name>
          `
        : undefined,
    });
  }

  protected renderBody(tab: string) {
    return html`
      <div class="custom-scrollbar mr-1">
        <div class="p-6">${this.renderTab(tab)}</div>
      </div>
    `;
  }

  private renderTab(tab: string) {
    switch (tab) {
      case "games":
        return this.renderGames();
      case "clans":
        return this.renderClans();
      case "progression":
        return this.renderProgression();
      default:
        return this.renderProfile();
    }
  }

  // Clans ride along on the profile response — no extra fetch.
  private renderClans() {
    if (this.loading) {
      return this.renderLoadingSpinner(translateText("player_profile.loading"));
    }
    // A failed load leaves clans empty, which would read as "in no clans".
    if (!this.profileLoaded()) {
      return this.renderNotFound();
    }
    if (this.clans.length === 0) {
      return html`
        <div class="flex flex-col items-center justify-center p-12 text-center">
          <span class="text-4xl mb-4">🛡️</span>
          <p class="text-white/40 text-sm">
            ${translateText("player_profile.no_clans")}
          </p>
        </div>
      `;
    }
    return html`
      <div class="space-y-3">
        ${this.clans.map(
          (clan) => html`
            <clan-card
              .clan=${{
                tag: clan.tag,
                name: clan.name,
                description: "",
                isOpen: false,
                memberCount: clan.memberCount,
                softBalance: clan.softBalance,
                hardBalance: clan.hardBalance,
              }}
              .clanRole=${clan.role}
              @clan-select=${(e: CustomEvent<{ tag: string }>) =>
                this.openClan(e.detail.tag)}
            ></clan-card>
          `,
        )}
      </div>
    `;
  }

  // Hand off to the clan modal, telling it which profile to come back to and
  // where that profile's own Back button leads. The origin travels with the
  // handoff rather than being parked here: the clan modal can route on to
  // another player's profile, which reuses this element, and only the clan
  // modal knows how deep that chain of detours went.
  private openClan(tag: string): void {
    const publicId = this.publicId;
    if (publicId === null) return;
    document
      .querySelector<
        HTMLElement & {
          openFromProfile(
            tag: string,
            publicId: string,
            origin: ProfileOrigin | null,
          ): void;
        }
      >("clan-modal")
      ?.openFromProfile(tag, publicId, this.openedFrom);
  }

  // Called by the clan modal's Back button, handing back the origin openClan()
  // gave it. Reloads rather than restoring: the detour can rename a clan or
  // change this player's role or member count.
  public returnFromClan(publicId: string, origin: ProfileOrigin | null): void {
    this.open({ publicID: publicId, tab: "clans" });
    // open() cleared openedFrom; put this profile's own origin back.
    this.openedFrom = origin;
  }

  private renderGames() {
    const publicId = this.publicId;
    if (!publicId) {
      return html`
        <div class="flex flex-col items-center justify-center p-12 text-center">
          <span class="text-4xl mb-4">🎮</span>
          <p class="text-white/40 text-sm">
            ${translateText("account_modal.no_games")}
          </p>
        </div>
      `;
    }
    return html`
      <player-game-history-view
        .publicId=${publicId}
        .cachedState=${
          this.gameHistoryCache?.publicId === publicId
            ? this.gameHistoryCache
            : null
        }
        @history-updated=${(e: CustomEvent<PlayerGameHistoryCache>) => {
          this.gameHistoryCache = e.detail;
        }}
        @view-stats=${(e: CustomEvent<{ gameId: string }>) =>
          this.openGameStats(e.detail.gameId)}
        @view-game=${(e: CustomEvent<{ gameId: string }>) =>
          this.viewGame(e.detail.gameId)}
      ></player-game-history-view>
    `;
  }

  private renderProfile() {
    if (this.loading) {
      return this.renderLoadingSpinner(translateText("player_profile.loading"));
    }
    const publicId = this.publicId;
    if (!this.profileLoaded() || publicId === null) {
      return this.renderNotFound();
    }
    // The card heads the stats; games and wins stay in the stats below it,
    // and the ways to share the profile follow it.
    const view = this.progressView();
    const card = this.cardView(view?.progress ?? null);
    return html`
      ${
        view === null
          ? html`${
              card === null
                ? nothing
                : html`<player-card
                    class="mb-4 block"
                    size="account"
                    animated
                    .view=${card}
                  ></player-card>`
            }
            ${
              this.ffaRating === null
                ? nothing
                : html`<ffa-rating-summary
                    class="mb-4 block"
                    .rating=${this.ffaRating}
                  ></ffa-rating-summary>`
            }
            ${renderSeasonResults(this.seasonResults, "mb-4")}`
          : html`<profile-card
              class="mb-4 block"
              .username=${this.username ?? this.publicId ?? ""}
              .clanTag=${this.displayClanTag}
              .staffRole=${this.staffRole}
              .progress=${view.progress}
              .provisional=${view.provisional}
              .ffaRating=${this.ffaRating}
              .card=${card}
              .seasonResults=${this.seasonResults}
              .openKey=${`profile-${this.openCount}`}
            ></profile-card>`
      }
      <profile-share
        class="mb-[18px] block"
        .url=${playerProfileUrl(publicId)}
        .name=${this.username ?? publicId}
      ></profile-share>
      <player-stats-tree-view
        .statsTree=${this.statsTree}
      ></player-stats-tree-view>
    `;
  }

  private renderProgression() {
    // The tab is hidden without progress; should it still be selected (a new
    // player opened on top), show the Stats content rather than nothing.
    const view = this.progressView();
    if (view === null) return this.renderProfile();
    // Keyed like the card's flourish: the tab pops in once per opening, not
    // again on a tab switch.
    return html`<profile-progression
      .progress=${view.progress}
      .confirmedLevel=${view.confirmedLevel}
      .provisional=${view.provisional}
      .publicId=${this.publicId}
      .popKey=${`profile-${this.openCount}`}
    ></profile-progression>`;
  }

  // The header's player card, or null for a player without one or with none
  // equipped (no background, or one the catalogue no longer has, as the game
  // server decides it): their saved items looked up in the catalogue, with
  // their name, clan tag and level badge.
  private cardView(
    progress: { level: number; prestige: number; legend: boolean } | null,
  ): PlayerCardView | null {
    const background = this.card?.background;
    if (this.card === null || background === undefined) return null;
    if (
      this.cardCosmetics !== null &&
      this.cardCosmetics.cardBackgrounds?.[background] === undefined
    ) {
      return null;
    }
    return buildPlayerCardView(
      {
        username: this.username ?? this.publicId ?? "",
        clanTag: this.displayClanTag,
        staff: this.staffRole ?? undefined,
        badge:
          progress === null
            ? null
            : {
                level: progress.level,
                prestige: progress.prestige,
                legend: progress.legend,
              },
        card: this.card,
      },
      this.cardCosmetics,
    );
  }

  // False when the fetch failed (missing player, network, bad schema).
  private profileLoaded(): boolean {
    return !!this.publicId && !!this.statsTree;
  }

  private renderNotFound() {
    return html`
      <div
        class="mx-auto flex max-w-2xl flex-col items-center px-6 py-12 text-center"
        data-not-found
      >
        <div
          class="mb-5 flex h-20 w-20 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/50"
        >
          <svg
            width="40"
            height="40"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="9" cy="8" r="4" />
            <path d="M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 3 .8" />
            <path d="M17 14.5a2.5 2.5 0 1 1 3.2 2.4c-.7.2-1.2.8-1.2 1.6" />
            <path d="M19 21h.01" />
          </svg>
        </div>
        <h2 class="text-xl font-bold text-white">
          ${translateText("player_profile.not_found_title")}
        </h2>
        <p class="mt-2 max-w-md text-sm text-white/60">
          ${translateText("player_profile.not_found_body")}
        </p>
        ${
          this.openedLink === null
            ? nothing
            : html`<p
                class="mt-3 break-all font-mono text-xs text-white/35"
                data-opened-link
              >
                ${this.openedLink}
              </p>`
        }
        <!-- Side by side where there's room, stacked on a phone. -->
        <div
          class="mt-6 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center"
          data-not-found-actions
        >
          <o-button
            variant="primary"
            size="md"
            translationKey="player_profile.play"
            data-action="play"
            @click=${() => this.goHome()}
          ></o-button>
          <o-button
            variant="secondary"
            size="md"
            translationKey="player_profile.view_leaderboard"
            data-action="leaderboard"
            @click=${() => this.openLeaderboard()}
          ></o-button>
        </div>
      </div>
    `;
  }

  // Close the profile onto the home page (the URL follows: see ModalRouter).
  private goHome(): void {
    this.close();
  }

  private openLeaderboard(): void {
    this.close();
    document
      .querySelector<HTMLElement & { open(): void }>("leaderboard-modal")
      ?.open();
  }

  // Opening another player's profile over this one: BaseModal syncs the URL
  // only when a modal first opens, which would leave it naming the last
  // player (its `/player/<id>` path, or its `#modal=` hash), with tab changes
  // written onto that and a reload opening the wrong profile. Hand the URL to
  // the new player as an in-app open does. The router ignores this while it
  // is the one opening the modal (from a path or the hash).
  public override open(args?: Record<string, unknown>): void {
    const wasOpen = this.isOpen();
    const before = this.publicId;
    super.open(args);
    if (wasOpen && this.isOpen() && this.publicId !== before) {
      modalRouter.syncOpened(this.routerName, args);
    }
  }

  protected onOpen(args?: Record<string, unknown>): void {
    const publicId =
      typeof args?.publicID === "string" && args.publicID.length > 0
        ? args.publicID
        : null;

    // Returning from the game-stats modal. The page router closed this modal
    // underneath when the stats page showed, but onClose deliberately preserves
    // state (like the account modal) — so restore the scroll and keep the
    // game-history cache instead of refetching. Preserve even when the profile
    // stats never loaded (still pending / failed): the Games tab loads
    // independently, so its list should survive the detour regardless.
    if (
      this.restoreGamesScrollAfterOpen &&
      publicId !== null &&
      publicId === this.publicId
    ) {
      this.restoreGamesScrollAfterOpen = false;
      void this.restoreGamesScroll();
      return;
    }

    // The Progression tab can't be selected until this player's progress is
    // known (BaseModal drops a tab it doesn't list): hold the profile on
    // Stats, and switch once the progress shows up. An explicit tab request
    // decides on its own: when already open, BaseModal calls onOpen before it
    // applies the requested tab, so activeTab may still be the remembered one.
    // Only without a request does the remembered Progression tab carry over.
    // Asked for while already open on another tab (Games, Clans), the profile
    // holds on Stats too, so the switch below still happens.
    this.wantsProgressionTab =
      typeof args?.tab === "string"
        ? args.tab === "progression"
        : this.activeTab === "progression";
    this.progressionViewSent = false;
    this.progressionFromLink = args?.tab === "progression";
    if (this.wantsProgressionTab || this.activeTab === "progression") {
      this.activeTab = "stats";
    }

    // Fresh open (router/share link): clear any stale origin. The openFrom*
    // helpers re-set it right after open() so back() routes home; the
    // return-from-stats path above skips this and keeps the origin intact.
    this.openedFrom = null;
    // A new opening: the profile card plays its flourish again.
    // Counted across every profile modal, so no two openings share a key.
    this.openCount = ++profileOpenings;
    this.publicId = publicId;
    this.username = null;
    this.statsTree = null;
    this.clans = [];
    this.displayClanTag = null;
    this.staffRole = null;
    this.ffaRating = null;
    this.card = null;
    this.seasonResults = [];
    this.progress = null;
    this.gameHistoryCache = null;
    this.gamesScrollTop = 0;
    this.restoreGamesScrollAfterOpen = false;
    // Only while the path is this player's: the URL can still name the last
    // one for the moment (see open()).
    this.openedLink =
      publicId !== null &&
      modalRouter.isPathRouted("profile") &&
      parsePlayerProfilePath(window.location.pathname) === publicId
        ? `${window.location.host}${window.location.pathname}`
        : null;
    this.loading = publicId !== null;
    if (publicId !== null) {
      void this.loadProfile(publicId);
    }
  }

  private async loadProfile(publicId: string): Promise<void> {
    const gen = ++this.loadGeneration;
    // Drop a superseded response: a newer load started, or the modal moved to a
    // different player. onClose no longer clears publicId, so the id check alone
    // can't reject a stale same-player load started before an earlier close.
    const current = () =>
      gen === this.loadGeneration && this.publicId === publicId;
    // The level is a nice-to-have: it lands whenever it arrives and never
    // holds up the profile (its request can take up to its own timeout).
    // Only shown alongside a loaded profile (see renderProfile). Missing
    // progress hides the summary.
    const read = ++this.progressRead;
    void loadPlayerProgress(publicId).then((progress) => {
      if (!current() || read !== this.progressRead) return;
      this.progress = progress;
      const wanted = this.wantsProgressionTab;
      this.wantsProgressionTab = false;
      // Unless the viewer has moved to another tab, or closed the profile
      // (the tab would then be remembered for the next opening), meanwhile.
      if (
        wanted &&
        progress !== null &&
        this.activeTab === "stats" &&
        this.isOpen()
      ) {
        this.setActiveTab("progression");
      } else {
        // The link's tab never showed: a later pick of it is the viewer's.
        this.progressionFromLink = false;
      }
    });
    const profile = await fetchPublicPlayerProfile(publicId);
    if (!current()) return;
    this.loading = false;
    this.statsTree = profile === false ? null : profile.stats;
    this.username = profile === false ? null : (profile.username ?? null);
    this.clans = profile === false ? [] : (profile.clans ?? []);
    this.displayClanTag =
      profile === false ? null : (profile.displayClanTag ?? null);
    this.staffRole = profile === false ? null : (profile.staffRole ?? null);
    this.ffaRating =
      profile === false ? null : ffaSummaryFromProfile(profile.ffaRating);
    this.card = profile === false ? null : (profile.card ?? null);
    // The catalogue the card's items are named in: cached after the first
    // read, so only the first card waits for it.
    if (this.card !== null && this.cardCosmetics === null) {
      void fetchCosmetics()
        .then((cosmetics) => {
          if (cosmetics) this.cardCosmetics = cosmetics;
        })
        .catch(() => {});
    }
    this.seasonResults = profile === false ? [] : (profile.seasonResults ?? []);
  }

  // Intentionally preserves publicId/statsTree/history cache/scroll: the page
  // router closes this modal when the game-stats page opens on top, and the
  // return flow (returnToGames) needs that state intact. onOpen resets it for a
  // genuinely new player. Mirrors the account modal.
  protected onClose(): void {}

  // Open the game-stats modal on top for a game in this player's history. Stash
  // the scroll offset so returning restores it (see returnToGames()).
  private openGameStats(gameId: string): void {
    this.gamesScrollTop = this.modalEl?.getScrollTop() ?? 0;
    const statsModal = document.querySelector<
      HTMLElement & {
        openFromProfile(gameId: string, profilePublicId?: string): void;
      }
    >("game-stats-modal");
    statsModal?.openFromProfile(gameId, this.publicId ?? undefined);
  }

  private viewGame(gameId: string): void {
    this.close();
    const encodedGameId = encodeURIComponent(gameId);
    const newUrl = currentPagePath(ClientEnv.gamePath(gameId));

    history.pushState({ join: gameId }, "", newUrl);
    window.dispatchEvent(
      new CustomEvent("join-changed", { detail: { gameId: encodedGameId } }),
    );
  }

  // Called by the game-stats modal's back button when it was opened from here.
  public returnToGames(): void {
    this.restoreGamesScrollAfterOpen = true;
    this.open({ publicID: this.publicId ?? undefined, tab: "games" });
  }

  private async restoreGamesScroll(): Promise<void> {
    await this.updateComplete;
    await this.modalEl?.updateComplete;
    const historyView = this.querySelector<
      HTMLElement & { updateComplete?: Promise<boolean> }
    >("player-game-history-view");
    await historyView?.updateComplete;
    this.modalEl?.setScrollTop(this.gamesScrollTop);
  }

  // Origin is set after open() in every openFrom* helper: onOpen clears it, and
  // back() only reads it later on the user's click, so assigning here survives
  // to route the back button home (and survives the game-stats detour, which
  // never re-runs onOpen's fresh path).
  public openFromClan(publicId: string): void {
    this.open({ publicID: publicId });
    this.openedFrom = "clan";
  }

  public openFromLeaderboard(publicId: string): void {
    this.open({ publicID: publicId });
    this.openedFrom = "leaderboard";
  }

  public openFromAccount(publicId: string): void {
    this.open({ publicID: publicId });
    this.openedFrom = "account";
  }

  private back(): void {
    const openedFrom = this.openedFrom;
    this.close();
    if (openedFrom === "clan") {
      document
        .querySelector<HTMLElement & { returnFromPlayerProfile(): void }>(
          "clan-modal",
        )
        ?.returnFromPlayerProfile();
    } else if (openedFrom === "leaderboard") {
      document
        .querySelector<HTMLElement & { open(): void }>("leaderboard-modal")
        ?.open();
    } else if (openedFrom === "account") {
      document
        .querySelector<HTMLElement & { returnToFriends(): void }>(
          "account-modal",
        )
        ?.returnToFriends();
    }
  }
}
