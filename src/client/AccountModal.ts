import {
  PlayerStatsTree,
  PrestigeResponse,
  PublicProgress,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  type Cosmetics,
  effectiveCardBackground,
  ownsPlayerCard,
} from "@openfront/shared/CosmeticSchemas";
import { html, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./components/card/PlayerCard";
import { ClientEnv } from "src/client/ClientEnv";
import {
  hasLinkedIdentity,
  responseHasLinkedIdentity,
} from "./AccountIdentity";
import {
  fetchFfaRankPosition,
  fetchPlayerById,
  getUserMe,
  invalidateUserMe,
} from "./Api";
import { appleLogin, appleSignInAvailable, linkApple } from "./AppleSignIn";
import {
  discordLogin,
  googleLogin,
  linkGoogle,
  linkSteam,
  logOut,
  reauthAfterPortalChange,
  sendMagicLink,
  steamLogin,
} from "./Auth";
import type { PlayerGameHistoryCache } from "./components/baseComponents/stats/PlayerGameHistoryView";
import { BaseModal } from "./components/BaseModal";
import { EDIT_CARD_HASH } from "./components/card/CardLinks";
import { buildPlayerCardView } from "./components/card/PlayerCardModel";
import { xpBarTemplate } from "./components/card/ProfileIdentity";
import type { CreatorChangedDetail } from "./components/CreatorCodePanel";
import "./components/baseComponents/stats/DiscordUserHeader";
import "./components/baseComponents/stats/PlayerGameHistoryView";
import { ffaSummaryFromMe } from "./components/ffaRating/FfaRatingSummary";
import "./components/baseComponents/stats/PlayerStatsTable";
import "./components/baseComponents/stats/PlayerStatsTree";
import "./components/baseComponents/stats/SteamUserHeader";
import type { PrestigeFlow } from "./components/PrestigeFlow";
import "./components/CopyButton";
import "./components/CreatorCodePanel";
import type { RewardsChangedDetail } from "./components/RewardsPanel";
import "./components/CurrencyDisplay";
import "./components/Difficulties";
import { renderSeasonResults } from "./components/SeasonResults";
import "./components/FriendsList";
import { appleButton, appleGlyph } from "./components/ui/AppleButton";
import "./components/ProfileCard";
import { googleLinkButton } from "./components/ui/GoogleLinkButton";
import "./components/ProfileProgression";
import "./components/RewardsPanel";
import { modalHeader } from "./components/ui/ModalHeader";
import { steamGlyph, steamLinkButton } from "./components/ui/SteamLinkButton";
import { xpProgressText } from "./components/XpBar";
import { fetchCosmetics } from "./Cosmetics";
import { desktopLinkGate, isSteamShell } from "./DesktopShell";
import { gamePortal, type PortalUser } from "./GamePortal";
import { showInGameAlert } from "./InGameModal";
import "./GameStatsModal";
import { consumeLinkResult } from "./LinkResult";
import { consumeLoginResult, LoginResult } from "./LoginResult";
import { loadPlayerProgress } from "./PlayerProgress";
import "./PlayerProfileModal";
import { levelFraction } from "./Progression";
import {
  PROVISIONAL_PROGRESS_CHANGED,
  provisionalProgress,
  scoredGames,
} from "./ProvisionalProgress";
import { steamSDK } from "./SteamSDK";
import { playerProfileUrl } from "./utilities/PlayerProfileUrl";
import { currentPagePath, translateText } from "./Utils";

// Each login refusal says its own thing. Sharing one string was fine while
// email_exists was the only recognised result; a player refused because their
// account is pending deletion, or because a Steam OpenID response did not
// verify, must not be told their email is already in use.
const LOGIN_ERROR_KEYS: Record<LoginResult, string> = {
  email_exists: "account_modal.login_email_exists",
  deleted: "account_modal.login_deleted",
  error: "account_modal.login_error",
  no_account: "account_modal.login_no_account",
};

// The prestige confirmation and ceremony only ever open for a player at level
// 100, so they stay out of the startup bundle: fetched as soon as the account
// says the card will offer Prestige, well before the press. A failed fetch is
// tried again on the next press.
let prestigeFlowModule: Promise<unknown> | null = null;
function loadPrestigeFlow(): Promise<unknown> {
  prestigeFlowModule ??= import("./components/PrestigeFlow").catch(
    (err: unknown) => {
      prestigeFlowModule = null;
      throw err;
    },
  );
  return prestigeFlowModule;
}

// Every opening of the account, numbered: keys the once-per-opening
// flourishes.
let accountOpenings = 0;

@customElement("account-modal")
export class AccountModal extends BaseModal {
  protected routerName = "account";

  @state() private email: string = "";
  @state() private flockosAuthMode: "choice" | "login" | "register" = "choice";
  @state() private flockosUsername = "";
  @state() private flockosPassword = "";
  @state() private flockosPasswordConfirm = "";
  @state() private flockosAuthBusy = false;
  @state() private flockosAuthError: string | null = null;
  @state() private flockosAccount: { id: string; username: string } | null = null;
  @state() private flockosProfile: { experience: number | string; level: number | string; games_played: number | string; games_won: number | string } | null = null;
  @state() private isLoadingUser: boolean = false;
  // Counts openings, to key the profile card's and the Progression tab's
  // once-per-open flourish.
  private openCount = 0;
  // Replaceable for tests.
  loadPrestigeFlow: () => Promise<unknown> = loadPrestigeFlow;
  // The Progression tab's progress: the public one, which has the prestige
  // history and milestones /users/@me lacks. Read the first time the tab
  // shows in an opening, not on every opening of the account.
  @state() private progression: PublicProgress | null = null;
  // The player it was read (or is being read) for in this opening.
  private progressionFor: string | null = null;
  // Bumped on every read and drop, so a superseded read is ignored.
  private progressionLoad = 0;
  // The tab a link or caller asked for. BaseModal picks it when the tab is
  // listed at open, but the tabs wait for the account: a modal loaded after
  // the page's /users/@me broadcast doesn't know the player yet, and an
  // opening lists none while it reads /users/@me. Picked once that lands.
  private requestedTab: string | null = null;
  // Set on a portal (CrazyGames, Poki) when its user is signed in. Their
  // identity comes from the SDK, not our backend user object.
  @state() private portalUser: PortalUser | null = null;
  // One-shot outcome of a rejected sign-in, read from the `login=` router
  // arg on open. Reassigned on every open, so reopening clears it.
  @state() private loginError: LoginResult | undefined;
  // One-shot prefill for the creator-code panel's unbound-state input, read
  // from the `creatorCode=` router arg (a `/c/CODE` share-link visit).
  // Reassigned on every open, same as loginError above.
  @state() private prefillCreatorCode: string | undefined;
  // Global FFA position, read from the rank-position call (not /users/@me).
  @state() private ffaGlobalPosition: number | null = null;

  // State, so the page re-renders when a fresh profile arrives (a card
  // saved in the Inventory, say).
  @state() private userMeResponse: UserMeResponse | null = null;
  private statsTree: PlayerStatsTree | null = null;
  // The card's clan tag, from the player's own profile (displayClanTag).
  private displayClanTag: string | null = null;
  // Preserves the Games tab's accumulated list + cursor across tab switches.
  private gameHistoryCache: PlayerGameHistoryCache | null = null;
  private gamesScrollTop = 0;
  private restoreGamesScrollAfterOpen = false;

  constructor() {
    super();

    // The level shown counts XP from games still waiting to be scored, and
    // that changed (ProvisionalProgress.ts).
    document.addEventListener(PROVISIONAL_PROGRESS_CHANGED, (event) => {
      if (scoredGames(event).length > 0) this.rereadProgression();
      this.requestUpdate();
    });

    document.addEventListener("userMeResponse", (event: Event) => {
      // A portal sign-in fires userMeResponse (via Main's auth listener);
      // re-fetch the SDK profile so the modal leaves the sign-in screen.
      this.refreshPortalUser();
      const customEvent = event as CustomEvent;
      if (customEvent.detail) {
        const previousPublicId = this.userMeResponse?.player?.publicId;
        this.userMeResponse = customEvent.detail as UserMeResponse;
        this.prefetchPrestigeFlow();
        // Reset whenever the player identity changes (login, or switching to a
        // different account) so stats/history from the previous player don't
        // linger.
        if (this.userMeResponse?.player?.publicId !== previousPublicId) {
          this.resetPlayerData();
          this.requestUpdate();
        }
      } else {
        this.resetPlayerData();
        this.requestUpdate();
      }
    });
  }

  // Refresh the signed-in portal identity from the SDK. No-op off a
  // portal; drives isLinkedAccount() so the modal shows the profile.
  private refreshPortalUser() {
    if (!gamePortal.isOnGamePortal()) return;
    void gamePortal.getUserProfile().then((user) => {
      this.portalUser = user;
      this.requestUpdate();
    });
  }

  private hasAnyStats(): boolean {
    if (!this.statsTree) return false;
    // Check if statsTree has any data
    return (
      Object.keys(this.statsTree).length > 0 &&
      Object.values(this.statsTree).some(
        (gameTypeStats) =>
          gameTypeStats && Object.keys(gameTypeStats).length > 0,
      )
    );
  }

  protected renderHeaderSlot() {
    const isLoggedIn = !!this.userMeResponse?.user;
    const publicId = this.userMeResponse?.player?.publicId ?? "";
    return modalHeader({
      title: translateText("account_modal.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      // Not on Poki: the profile link leads players off Poki.
      rightContent:
        isLoggedIn &&
        !this.isLoadingUser &&
        publicId &&
        gamePortal.name() !== "poki"
          ? html`
              <copy-button
                class="shrink-0"
                .copyText=${playerProfileUrl(publicId)}
                .displayText=${translateText("player_profile.share")}
                .showVisibilityToggle=${false}
              ></copy-button>
            `
          : undefined,
    });
  }

  private isLinkedAccount(): boolean {
    // The portal identity only counts once the backend token exchange
    // produced a session — otherwise a failed exchange would show a dead
    // "connected as" view with no way to retry.
    return (
      hasLinkedIdentity(this.userMeResponse?.user) ||
      (!!this.portalUser && this.userMeResponse !== null)
    );
  }

  protected modalConfig() {
    if (this.isLoadingUser || !this.isLinkedAccount()) {
      return {};
    }
    return {
      tabs: [
        { key: "account", label: translateText("account_modal.tab_account") },
        { key: "stats", label: translateText("account_modal.tab_stats") },
        { key: "games", label: translateText("account_modal.tab_games") },
        // Where the player profile has it, after Games. Only for a player
        // with a level (progression on), as on the profile: there is nothing
        // to show otherwise.
        ...(this.hasProgress()
          ? [
              {
                key: "progression",
                label: translateText("account_modal.tab_progression"),
              },
            ]
          : []),
        { key: "friends", label: translateText("account_modal.tab_friends") },
      ],
    };
  }

  private hasProgress(): boolean {
    const player = this.userMeResponse?.player;
    return !!player?.publicId && !!player.progress;
  }

  protected renderBody(tab: string) {
    if (this.flockosAccount) {
      return this.renderFlockosAccount();
    }
    if (this.isLoadingUser) {
      return this.renderLoadingSpinner(
        translateText("account_modal.fetching_account"),
      );
    }
    if (!this.isLinkedAccount()) {
      return html`<div class="custom-scrollbar mr-1">
        ${
          gamePortal.isOnGamePortal()
            ? this.renderPortalSignIn()
            : this.renderLoginOptions()
        }
      </div>`;
    }
    return html`
      <div class="custom-scrollbar mr-1">
        <div class="p-6">${this.renderTab(tab)}</div>
      </div>
      <prestige-flow
        .publicId=${this.userMeResponse?.player?.publicId ?? ""}
        @prestiged=${this.handlePrestiged}
        @prestige-stale=${this.handlePrestigeStale}
      ></prestige-flow>
    `;
  }

  private renderTab(tab: string): TemplateResult {
    switch (tab) {
      case "stats":
        return this.renderStatsTab();
      case "games":
        return this.renderGamesTab();
      case "progression":
        return this.renderProgressionTab();
      case "friends":
        return this.renderFriendsTab();
      default:
        return this.renderAccountTab();
    }
  }

  // Email input + "get magic link" button used by the sign-in form.
  private renderEmailField(): TemplateResult {
    return html`
      <input
        type="email"
        .value=${this.email}
        @input=${this.handleEmailInput}
        placeholder=${translateText("account_modal.email_placeholder")}
        class="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-white/20 focus:outline-none focus:ring-2 focus:ring-malibu-blue/50 focus:border-malibu-blue/50 transition-all font-medium hover:bg-white/10"
      />
      <o-button
        variant="primary"
        width="block"
        size="md"
        translationKey="account_modal.get_magic_link"
        @click=${this.handleSubmit}
      ></o-button>
    `;
  }

  private renderFriendsTab(): TemplateResult {
    const myPublicId = this.userMeResponse?.player?.publicId ?? "";
    return html`<friends-list
      .myPublicId=${myPublicId}
      @view-profile=${(e: CustomEvent<{ publicId: string }>) =>
        this.openPlayerProfile(e.detail.publicId)}
    ></friends-list>`;
  }

  private openPlayerProfile(publicId: string): void {
    const profileModal = document.querySelector<
      HTMLElement & { openFromAccount(publicId: string): void }
    >("player-profile-modal");
    profileModal?.openFromAccount(publicId);
  }

  public returnToFriends(): void {
    this.open({ tab: "friends" });
  }

  // The card is edited (or bought) on the Inventory's Player card tab.
  private editCard(): void {
    window.location.hash = EDIT_CARD_HASH;
  }

  private renderAccountTab(): TemplateResult {
    if (this.portalUser) {
      return this.renderPortalAccount(this.portalUser);
    }
    return html`
      <div class="flex flex-col gap-6">
        ${this.renderAccountHeader()}
        <div
          data-account-panels
          class="grid gap-6 md:grid-cols-2 md:items-start"
        >
          <div class="flex flex-col gap-6">
            <div class="bg-white/5 rounded-xl border border-white/10 p-6">
              <div class="flex flex-col items-center gap-4">
                <div
                  class="text-xs text-white/40 uppercase tracking-widest font-bold border-b border-white/5 pb-2 px-8"
                >
                  ${translateText("account_modal.connected_as")}
                </div>
                <div class="flex items-center gap-8 justify-center flex-wrap">
                  <discord-user-header
                    .data=${this.userMeResponse?.user?.discord ?? null}
                  ></discord-user-header>
                  ${
                    this.userMeResponse?.user?.steam
                      ? html`<steam-user-header
                          .data=${this.userMeResponse.user.steam}
                        ></steam-user-header>`
                      : null
                  }
                  ${this.renderLoggedInAs()}
                </div>
              </div>
            </div>
            ${this.renderRewardsPanel()} ${this.renderDesktopLinkGateAction()}
          </div>
          ${this.renderCreatorCodePanel()}
        </div>
      </div>
    `;
  }

  // The page reads as the player's profile: their card for a card owner, with
  // the XP bar under it and "Edit card"; otherwise the profile card as before,
  // with a way to the card.
  // The catalogue the card header resolves the equipped items from: read
  // once, or once per opening until a read succeeds (the store's cache makes
  // it cheap).
  private cardCosmetics: Cosmetics | null = null;
  private cardCosmeticsRequested = false;
  private headerCosmetics(): Cosmetics | null {
    if (!this.cardCosmeticsRequested) {
      this.cardCosmeticsRequested = true;
      void fetchCosmetics()
        .then((c) => {
          this.cardCosmetics = c;
          this.requestUpdate();
        })
        .catch(() => {});
    }
    return this.cardCosmetics;
  }

  private renderAccountHeader(): TemplateResult | typeof nothing {
    const player = this.userMeResponse?.player;
    if (!player || !ownsPlayerCard(player.flares ?? [])) {
      return html`<div class="flex flex-col gap-1.5">
        ${this.renderProfileCard("compact")}
        <button
          type="button"
          data-account-get-card
          class="self-end text-xs font-bold text-sky-300 hover:underline"
          @click=${() => this.editCard()}
        >
          ${translateText("account_modal.get_card_background")}
        </button>
      </div>`;
    }
    // With any XP still waiting to be scored, provisionally, as the profile
    // card shows it.
    const provisional =
      player.progress && player.publicId
        ? provisionalProgress(player.publicId, player.progress)
        : null;
    const progress = provisional?.progress ?? player.progress;
    const cosmetics = this.headerCosmetics();
    const saved = player.card ?? { trackers: [] };
    const card = {
      ...saved,
      background: effectiveCardBackground(
        saved.background,
        player.flares ?? [],
        (name) => cosmetics?.cardBackgrounds?.[name] !== undefined,
      ),
    };
    const view = buildPlayerCardView(
      {
        username: player.username ?? player.publicId ?? "",
        clanTag: this.displayClanTag,
        badge: progress
          ? {
              level: progress.level,
              prestige: progress.prestige,
              legend: progress.legend,
            }
          : null,
        card,
      },
      cosmetics,
    );
    // At level 100 with ranks left, Prestige in the XP bar's place, as on
    // the compact profile card (never on provisional XP: only the confirmed
    // level can prestige).
    const prestige =
      progress?.canPrestige === true && !provisional?.provisional
        ? html`<button
            type="button"
            data-account-prestige
            class="self-end rounded-xl border border-yellow-300/70 bg-gradient-to-b from-yellow-300 to-amber-500 px-6 py-2.5 text-sm font-black uppercase tracking-widest text-zinc-900 transition-transform hover:-translate-y-0.5"
            @click=${this.handlePrestigeRequest}
          >
            ${translateText("prestige.button")}
          </button>`
        : null;
    const bar =
      prestige ??
      (progress?.xpInLevel !== undefined && progress.xpForNext !== undefined
        ? html`<div class="flex items-center gap-3 text-xs font-bold">
            <span class="shrink-0 uppercase text-white/60"
              >${translateText("progression.level", {
                level: progress.level,
              })}</span
            >
            ${xpBarTemplate(
              progress.legend
                ? 1
                : levelFraction(progress.xpInLevel, progress.xpForNext),
              true,
            )}
            <span class="shrink-0 tabular-nums text-white/60"
              >${xpProgressText(progress.xpInLevel, progress.xpForNext)}</span
            >
          </div>`
        : nothing);
    const provisionalLabel = provisional?.provisional
      ? html`<div
          data-account-provisional
          class="text-xs font-semibold text-amber-200/80"
        >
          ${translateText("progression.provisional_label")}
        </div>`
      : nothing;
    return html`<div data-account-card-header class="flex flex-col gap-2">
      <button
        type="button"
        data-account-edit-card
        class="self-end text-xs font-bold text-sky-300 hover:underline"
        @click=${() => this.editCard()}
      >
        ${translateText("account_modal.edit_card")}
      </button>
      <player-card size="account" animated .view=${view}></player-card>
      ${bar} ${provisionalLabel}
    </div>`;
  }

  // Re-entry to the desktop shell's account-linking gate shown at first
  // launch. Absent entirely on plain web (no window.openfrontDesktop there),
  // present whenever the desktop bridge exposes a callable showLinkGate —
  // see desktopLinkGate() in DesktopShell.ts for why the guard is scoped
  // that way. Needed because the desktop app's menu bar will eventually be
  // hidden and the game runs fullscreen borderless, so a dismissed or
  // since-linked player needs another way back to that gate.
  private renderDesktopLinkGateAction(): TemplateResult | typeof nothing {
    if (desktopLinkGate() === null) return nothing;
    return html`
      <o-button
        variant="secondary"
        width="block"
        size="md"
        translationKey="account_modal.link_existing_account"
        @click=${this.handleShowLinkGate}
      ></o-button>
    `;
  }

  private handleShowLinkGate(): void {
    // The bare `void` form swallowed a rejection into an unhandled promise.
    // This is an IPC round trip to the Electron main process, so it can
    // genuinely reject (no window, a main-process throw); catching keeps the
    // failure visible in the console instead of surfacing as a button that
    // silently does nothing.
    desktopLinkGate()
      ?.showLinkGate()
      .catch((err) => {
        console.error("AccountModal: showLinkGate failed", err);
      });
  }

  // Portal "connected as" view: avatar + username from the SDK, plus
  // currency/subscription. No Discord/Google/email link or logout (the portal
  // owns the account and its logout).
  private renderPortalAccount(user: PortalUser): TemplateResult {
    return html`
      <div class="flex flex-col gap-6">
        ${this.renderProfileCard("compact")}
        <div class="bg-white/5 rounded-xl border border-white/10 p-6">
          <div class="flex flex-col items-center gap-4">
            <div
              class="text-xs text-white/40 uppercase tracking-widest font-bold border-b border-white/5 pb-2 px-8"
            >
              ${translateText("account_modal.connected_as")}
            </div>
            <div class="flex flex-col items-center gap-3">
              ${
                user.profilePictureUrl !== null
                  ? html`<img
                      src=${user.profilePictureUrl}
                      alt=${user.username}
                      class="w-16 h-16 rounded-full object-cover"
                      referrerpolicy="no-referrer"
                    />`
                  : nothing
              }
              <div class="text-white text-lg font-medium">${user.username}</div>
              ${this.renderCurrency()}
            </div>
          </div>
        </div>
        ${this.renderRewardsPanel()}
      </div>
    `;
  }

  // Shown when a portal guest opens the modal: hand off to the portal's own
  // sign-in prompt (no Discord/Google/email on a portal).
  private renderPortalSignIn(): TemplateResult {
    return html`
      <div class="flex items-center justify-center p-6 min-h-full">
        <div
          class="w-full max-w-md bg-white/5 rounded-2xl border border-white/10 p-8 text-center"
        >
          <p class="text-white/50 text-sm font-medium mb-6">
            ${translateText("account_modal.sign_in_desc")}
          </p>
          <o-button
            variant="primary"
            width="block"
            size="md"
            translationKey=${
              gamePortal.name() === "viverse"
                ? "account_modal.sign_in_viverse"
                : "main.sign_in"
            }
            @click=${this.handlePortalSignIn}
          ></o-button>
        </div>
      </div>
    `;
  }

  private renderStatsTab(): TemplateResult {
    return html`
      ${this.renderProfileCard("full")}
      ${
        this.hasAnyStats()
          ? html`<player-stats-tree-view
              .statsTree=${this.statsTree}
            ></player-stats-tree-view>`
          : this.renderEmptyState("📊", translateText("account_modal.no_stats"))
      }
    `;
  }

  private renderGamesTab(): TemplateResult {
    const publicId = this.userMeResponse?.player?.publicId ?? "";
    if (!publicId) {
      return this.renderEmptyState(
        "🎮",
        translateText("account_modal.no_games"),
      );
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
          void this.viewGame(e.detail.gameId)}
      ></player-game-history-view>
    `;
  }

  // The player profile's Progression tab, for the signed-in player: the same
  // element, in its owner mode (it reads /users/@me afresh, so the track
  // shows each level's claim status and offers Claim all), and the same
  // once-per-opening pop-in.
  private renderProgressionTab(): TemplateResult {
    const publicId = this.userMeResponse?.player?.publicId;
    // The tab is hidden without progress; should it still be selected (the
    // account changed underneath), show the Account content rather than
    // nothing.
    if (!publicId || !this.hasProgress()) return this.renderAccountTab();
    if (this.progression === null) {
      return this.renderLoadingSpinner(translateText("common.loading"));
    }
    // With any XP still waiting to be scored, provisionally.
    const view = provisionalProgress(publicId, this.progression);
    return html`<profile-progression
      .progress=${view.progress}
      .confirmedLevel=${view.confirmedLevel}
      .provisional=${view.provisional}
      .publicId=${publicId}
      .popKey=${`account-${this.openCount}`}
      @rewards-changed=${this.handleTrackRewardsChanged}
    ></profile-progression>`;
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    this.ensureProgression();
  }

  // Reads the Progression tab's progress once it shows: once per opening
  // (the level moves on between openings), and again after a prestige.
  private ensureProgression(): void {
    if (this.activeTab !== "progression" || this.isLoadingUser) return;
    if (!this.isOpen() || !this.hasProgress()) return;
    const publicId = this.userMeResponse!.player.publicId;
    if (this.progressionFor === publicId) return;
    this.progressionFor = publicId;
    this.progression = null;
    const load = ++this.progressionLoad;
    void loadPlayerProgress(publicId).then((progress) => {
      if (load !== this.progressionLoad) return;
      // The public read failed: the account's own copy still has the level
      // and run (without dates), so the tab never sits on its spinner.
      this.progression =
        progress ?? this.userMeResponse?.player?.progress ?? null;
    });
  }

  // Read afresh the next time the tab shows.
  private dropProgression(): void {
    this.progressionLoad++;
    this.progressionFor = null;
    this.progression = null;
  }

  // A pending game was scored: read the tab's progress again, for its
  // history and milestones. The level holds meanwhile (and on a stale read):
  // the scored game's XP counts onto any figure that doesn't include it yet
  // (ProvisionalProgress.ts).
  private rereadProgression(): void {
    const publicId = this.progressionFor;
    if (publicId === null || this.progression === null) return;
    // Closed, it's read afresh at the next opening anyway.
    if (!this.isConnected || !this.isOpen()) return;
    const load = ++this.progressionLoad;
    void loadPlayerProgress(publicId).then((progress) => {
      if (load !== this.progressionLoad || progress === null) return;
      this.progression = progress;
    });
  }

  // The track's Claim all moved rewards into the balances. Update the
  // account's own copy, as a rewards-panel claim does (the Account tab's
  // rewards list), then re-read /users/@me and tell the page, as a prestige
  // does: the header's account menu among them.
  private handleTrackRewardsChanged = (
    event: CustomEvent<RewardsChangedDetail>,
  ): void => {
    this.handleRewardsChanged(event);
    void this.refreshUserMe().then(() => this.requestUpdate());
  };

  private renderEmptyState(icon: string, message: string): TemplateResult {
    return html`
      <div
        class="bg-white/5 rounded-xl border border-white/10 p-12 flex flex-col items-center justify-center text-center"
      >
        <div class="text-4xl mb-3">${icon}</div>
        <p class="text-white/60 text-sm">${message}</p>
      </div>
    `;
  }

  private renderRewardsPanel(): TemplateResult | "" {
    const rewards = this.userMeResponse?.player?.rewards ?? [];
    if (rewards.length === 0) return "";
    return html`<rewards-panel
      .rewards=${rewards}
      .signedIn=${
        responseHasLinkedIdentity(this.userMeResponse ?? false) ||
        this.portalUser !== null
      }
      @rewards-changed=${this.handleRewardsChanged}
    ></rewards-panel>`;
  }

  // Not rendered on the portal account branch (renderPortalAccount) — the
  // portal identity comes from the SDK, not the /users/@me `player`
  // record this panel reads its state from.
  private renderCreatorCodePanel(): TemplateResult {
    return html`<creator-code-panel
      .creator=${this.userMeResponse?.player?.creator}
      .prefillCode=${this.prefillCreatorCode}
      @creator-changed=${this.handleCreatorChanged}
    ></creator-code-panel>`;
  }

  // A claim moved unclaimed rewards into the balances; both were returned by
  // the claim endpoint, so update in place instead of re-fetching /users/@me.
  private handleRewardsChanged = (
    event: CustomEvent<RewardsChangedDetail>,
  ): void => {
    if (!this.userMeResponse) return;
    this.userMeResponse.player.rewards = event.detail.rewards;
    if (event.detail.currency) {
      this.userMeResponse.player.currency = event.detail.currency;
    }
    this.requestUpdate();
  };

  // The panel already re-fetched /users/@me itself (its mutating calls
  // invalidate the cache) after a successful set/switch/unsupport — patch the
  // fresh creator field into our own cached copy in place, same idiom as
  // handleRewardsChanged above, rather than reloading the page.
  private handleCreatorChanged = (
    event: CustomEvent<CreatorChangedDetail>,
  ): void => {
    if (!this.userMeResponse) return;
    this.userMeResponse.player.creator = event.detail.creator;
    // One-shot: a share-link prefill must not reappear in the input after the
    // player has bound or unbound a creator in this session.
    this.prefillCreatorCode = undefined;
    this.requestUpdate();
  };

  // Your level at a glance, the way a shared profile link shows it: one row
  // on the account page, the full card heading the Stats tab. Nothing while
  // progression is off.
  private renderProfileCard(
    variant: "full" | "compact",
  ): TemplateResult | typeof nothing {
    const player = this.userMeResponse?.player;
    const meRating = ffaSummaryFromMe(player?.leaderboard?.ffa);
    const ffaRating =
      meRating?.kind === "rated"
        ? { ...meRating, globalPosition: this.ffaGlobalPosition }
        : meRating;
    // No level to show (progression off): the full tab still shows the rating
    // and past seasons.
    // Past seasons too, which the card would otherwise carry.
    if (player?.publicId && !player.progress) {
      if (variant !== "full") return nothing;
      return html`${
        ffaRating === null
          ? nothing
          : html`<ffa-rating-summary
              class="mb-4 block"
              .rating=${ffaRating}
            ></ffa-rating-summary>`
      }
      ${renderSeasonResults(player.seasonResults ?? [], "mb-4")}`;
    }
    if (!player?.publicId || !player.progress) return nothing;
    // With any XP still waiting to be scored, provisionally: it never offers
    // Prestige (only the confirmed level can).
    const view = provisionalProgress(player.publicId, player.progress);
    return html`<profile-card
      class=${variant === "full" ? "mb-4 block" : "block"}
      .variant=${variant}
      .username=${player.username ?? player.publicId}
      .clanTag=${this.displayClanTag}
      .progress=${view.progress}
      .provisional=${view.provisional}
      .ffaRating=${ffaRating}
      .seasonResults=${player?.seasonResults ?? []}
      .openKey=${`account-${this.openCount}`}
      prestigeable
      @prestige-request=${this.handlePrestigeRequest}
    ></profile-card>`;
  }

  // Fetches the prestige flow when /users/@me says the card will offer
  // Prestige, so it's there by the press.
  private prefetchPrestigeFlow(): void {
    if (!this.userMeResponse?.player?.progress?.canPrestige) return;
    this.loadPrestigeFlow().catch((err: unknown) =>
      console.warn("AccountModal: prestige flow failed to load", err),
    );
  }

  private handlePrestigeRequest = async (): Promise<void> => {
    if (!this.userMeResponse?.player?.progress) return;
    try {
      // Normally loaded already (see prefetchPrestigeFlow).
      await this.loadPrestigeFlow();
    } catch (err) {
      console.warn("AccountModal: prestige flow failed to load", err);
      await showInGameAlert(translateText("prestige.load_failed"));
      return;
    }
    // The account as it is now: it may have been re-read meanwhile.
    const progress = this.userMeResponse?.player?.progress;
    if (!progress) return;
    this.querySelector<PrestigeFlow>("prestige-flow")?.open(progress);
  };

  // The server has prestiged the player: show the new rank behind the
  // ceremony, list the rewards it granted, and drop the cached /users/@me.
  private handlePrestiged = (event: CustomEvent<PrestigeResponse>): void => {
    if (!this.userMeResponse) return;
    const player = this.userMeResponse.player;
    player.progress = event.detail.progress;
    // A replayed answer can list a reward this page already holds.
    const held = new Set((player.rewards ?? []).map((r) => r.id));
    const added = event.detail.rewards.filter((r) => !held.has(r.id));
    if (added.length > 0) {
      player.rewards = [...(player.rewards ?? []), ...added];
    }
    // A new run: the Progression tab's history and track moved on.
    this.dropProgression();
    this.requestUpdate();
    // Then the real thing, for the header and everything else showing the
    // account.
    void this.refreshUserMe();
  };

  // The server says the player can't prestige from where this page thinks
  // they are: most likely an earlier prestige whose answer never arrived.
  // Reload the account so the card shows where they really are, and say so.
  private handlePrestigeStale = async (): Promise<void> => {
    const fresh = await this.refreshUserMe();
    await showInGameAlert(
      fresh === false
        ? translateText("prestige.stale_failed")
        : translateText("prestige.stale"),
    );
  };

  // Re-reads /users/@me and tells the rest of the page (the header's account
  // menu among them), as a purchase does. This modal listens too, so its own
  // copy updates with it. A failed read leaves everything as it is rather
  // than broadcasting a signed-out state.
  private async refreshUserMe(): Promise<UserMeResponse | false> {
    invalidateUserMe();
    const fresh = await getUserMe();
    if (fresh === false) return false;
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: fresh,
        bubbles: true,
        cancelable: true,
      }),
    );
    return fresh;
  }

  // Escape belongs to the prestige confirmation or ceremony while it's up,
  // not to the page behind it.
  public confirmBeforeClose(): boolean | Promise<boolean> {
    if (this.querySelector<PrestigeFlow>("prestige-flow")?.isOpen) {
      return false;
    }
    return super.confirmBeforeClose();
  }

  private renderCurrency(): TemplateResult {
    const currency = this.userMeResponse?.player?.currency;
    if (!currency) return html``;

    return html`
      <currency-display
        .hard=${currency.hard}
        .soft=${currency.soft}
      ></currency-display>
    `;
  }

  private renderLoggedInAs(): TemplateResult {
    const me = this.userMeResponse?.user;
    if (me?.discord) {
      return html`
        <div class="flex flex-col items-center gap-3 w-full">
          ${this.renderCurrency()} ${this.renderGoogleLink()}
          ${this.renderAppleLink()} ${this.renderSteamLink()}
        </div>
      `;
    } else if (me?.google) {
      return html`
        <div class="flex flex-col items-center gap-3 w-full">
          <div class="text-white text-lg font-medium">
            ${translateText("account_modal.linked_account", {
              account_name: me.google.email,
            })}
          </div>
          ${this.renderCurrency()} ${this.renderAppleLink()}
          ${this.renderSteamLink()}
        </div>
      `;
    } else if (me?.email) {
      return html`
        <div class="flex flex-col items-center gap-3 w-full">
          <div class="text-white text-lg font-medium">
            ${translateText("account_modal.linked_account", {
              account_name: me.email,
            })}
          </div>
          ${this.renderCurrency()} ${this.renderGoogleLink()}
          ${this.renderAppleLink()} ${this.renderSteamLink()}
        </div>
      `;
    } else if (me?.apple) {
      // Apple-primary: a player with only an Apple identity. The address is
      // often Apple's private relay, which means nothing to the player, so it
      // is not shown.
      return html`
        <div class="flex flex-col items-center gap-3 w-full">
          <div class="text-white text-lg font-medium">
            ${translateText("account_modal.signed_in_with_apple")}
          </div>
          ${this.renderCurrency()} ${this.renderGoogleLink()}
          ${this.renderSteamLink()}
        </div>
      `;
    } else if (me?.steam) {
      // Steam is the primary login and v1 does not support linking a second
      // identity or unlinking Steam itself, so no Discord/Google CTA here —
      // just the currency balance and (session) logout.
      return html`
        <div class="flex flex-col items-center gap-3 w-full">
          ${this.renderCurrency()}
        </div>
      `;
    }
    return html``;
  }

  // Show the Google link state: a confirmation line when a Google account is
  // already linked, otherwise the button to link one.
  private renderGoogleLink(): TemplateResult {
    const google = this.userMeResponse?.user?.google;
    if (google) {
      const label = google.email
        ? translateText("account_modal.linked_to_google_email", {
            email: google.email,
          })
        : translateText("account_modal.linked_to_google");
      return html`
        <div class="flex items-center gap-2 text-white/70 text-sm">
          <img
            src=${assetUrl("images/GoogleLogo.svg")}
            alt=${translateText("account_modal.google_alt")}
            class="w-4 h-4"
          />
          <span>${label}</span>
        </div>
      `;
    }
    return this.renderLinkGoogleButton();
  }

  // Shown when logged in without a Google identity yet. Lets the user attach
  // Google to their existing account (we never auto-merge by email).
  private renderLinkGoogleButton(): TemplateResult {
    if (this.userMeResponse?.user?.google) return html``;
    return googleLinkButton(
      this.handleLinkGoogle,
      // The shell sends the player to the website for this (see linkGoogle
      // in Auth.ts); the caption has to say so.
      isSteamShell()
        ? "account_modal.link_google_on_web"
        : "account_modal.link_google",
    );
  }

  // Apple link state: a confirmation line when Apple is linked, otherwise the
  // button to link it, on the website and in the iOS app only (see
  // appleSignInAvailable).
  private renderAppleLink(): TemplateResult {
    if (this.userMeResponse?.user?.apple) {
      return html`
        <div class="flex items-center gap-2 text-white/70 text-sm">
          ${appleGlyph("w-4 h-4")}
          <span>${translateText("account_modal.linked_to_apple")}</span>
        </div>
      `;
    }
    if (!appleSignInAvailable()) return html``;
    return appleButton(this.handleLinkApple, "account_modal.link_apple");
  }

  // Steam link state (OPE-115): the linked account when there is one,
  // otherwise the button to link one.
  //
  // NOTE THE ASYMMETRY WITH GOOGLE, WHICH IS DELIBERATE: there is no unlink
  // control here, and there is a permanence warning on the button. Steam
  // recommends that users cannot self-unlink Steam from an external account,
  // so this is a one-way change that only support can reverse — the warning
  // has to be readable BEFORE the click, because afterwards the link exists.
  //
  // Not shown inside the desktop shell: a shell player already holds this
  // identity through the native Steam ticket.
  private renderSteamLink(): TemplateResult {
    if (isSteamShell()) return html``;
    const steam = this.userMeResponse?.user?.steam;
    if (steam) {
      // The attached account is NAMED, not merely reported as linked: a wrong
      // link — the player's browser was signed into someone else's Steam when
      // they clicked — cannot be undone by them, so noticing it immediately is
      // the difference between a quick support fix and a permanent one.
      // Steam's own consent page is the first defence; this is the second.
      //
      // The persona and avatar come from the <steam-user-header> that
      // renderAccountTab already renders whenever user.steam is set, for every
      // branch including Steam-primary. Rendering a second one here showed it
      // TWICE to exactly the players this row is for — anyone Discord-,
      // Google- or email-primary with Steam linked.
      return html`
        <div class="flex flex-col items-center gap-1">
          <div class="flex items-center gap-2 text-white/70 text-sm">
            ${steamGlyph("w-4 h-4 shrink-0")}
            <span>${translateText("account_modal.linked_to_steam")}</span>
          </div>
          <span class="text-white/40 text-xs text-center">
            ${translateText("account_modal.link_steam_permanent")}
          </span>
        </div>
      `;
    }
    return html`
      <div class="w-full flex flex-col gap-1">
        ${steamLinkButton(this.handleLinkSteam)}
        <span class="text-white/40 text-xs text-center">
          ${translateText("account_modal.link_steam_permanent")}
        </span>
      </div>
    `;
  }

  private handleLinkSteam = async (): Promise<void> => {
    // On success linkSteam navigates to Steam; the result comes back as a
    // `link=...` router arg handled by consumeLinkResult. A false return means
    // we couldn't start it.
    const started = await linkSteam();
    if (!started) {
      await showInGameAlert(translateText("account_modal.link_steam_failed"));
    }
  };

  private async viewGame(gameId: string): Promise<void> {
    this.close();
    const encodedGameId = encodeURIComponent(gameId);
    const newUrl = currentPagePath(ClientEnv.gamePath(gameId));

    history.pushState({ join: gameId }, "", newUrl);
    window.dispatchEvent(
      new CustomEvent("join-changed", { detail: { gameId: encodedGameId } }),
    );
  }

  private openGameStats(gameId: string): void {
    this.gamesScrollTop = this.modalEl?.getScrollTop() ?? 0;
    const statsModal = document.querySelector<
      HTMLElement & { openFromAccount(gameId: string): void }
    >("game-stats-modal");
    statsModal?.openFromAccount(gameId);
  }

  public returnToGames(): void {
    this.restoreGamesScrollAfterOpen = true;
    this.open({ tab: "games" });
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

  private finishLoadingUser(opening: number): void {
    if (opening !== this.openCount) return;
    this.isLoadingUser = false;
    this.requestUpdate();
    // The tabs are listed now: pick the one asked for, if this account has
    // it (the Progression tab needs a level). The modal can have been closed
    // meanwhile; the tab is then left for the next opening to decide.
    const tab = this.requestedTab;
    this.requestedTab = null;
    if (tab !== null && this.isOpen()) this.setActiveTab(tab);
    if (this.restoreGamesScrollAfterOpen) {
      this.restoreGamesScrollAfterOpen = false;
      void this.restoreGamesScroll();
    }
  }

  private resetPlayerData(): void {
    this.statsTree = null;
    this.displayClanTag = null;
    this.dropProgression();
    this.gameHistoryCache = null;
    this.gamesScrollTop = 0;
    this.restoreGamesScrollAfterOpen = false;
  }

  // Shown when a sign-in was rejected because the provider's verified email
  // already belongs to an account. We deliberately don't name which provider
  // that account uses — the visitor has only proven control of the email.
  private renderLoginError(): TemplateResult {
    if (this.loginError === undefined) return html``;
    return html`
      <div
        class="mb-6 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4"
      >
        <span class="text-red-400 text-lg leading-none" aria-hidden="true">
          &#9888;
        </span>
        <p class="flex-1 text-sm text-red-200">
          ${translateText(LOGIN_ERROR_KEYS[this.loginError])}
        </p>
        <button
          class="text-red-200/60 hover:text-red-200 text-lg leading-none"
          aria-label=${translateText("common.close")}
          @click=${() => (this.loginError = undefined)}
        >
          &times;
        </button>
      </div>
    `;
  }

  private renderLoginOptions(): TemplateResult {
    const fieldClass = "w-full px-4 py-3 bg-[#101827] border border-[#B7C4D8]/20 rounded-xl text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-[#D6A84B]/50 focus:border-[#D6A84B] transition-all";
    const primaryClass = "w-full px-5 py-3 rounded-xl bg-[#D6A84B] text-[#101827] font-extrabold tracking-wide hover:bg-[#E8C878] disabled:opacity-50 disabled:cursor-not-allowed transition-colors";
    return html`
      <div class="flex items-center justify-center p-6 min-h-full">
        <div class="w-full max-w-md rounded-2xl border border-[#D6A84B]/25 bg-[#101827] p-7 shadow-2xl">
          <div class="text-center mb-7">
            <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#D6A84B]/30 bg-[#D6A84B]/10 text-2xl font-black text-[#E8C878]">F</div>
            <h2 class="text-2xl font-black tracking-wide text-white">FLOCKOS<span class="text-[#D6A84B]">WARS</span></h2>
            <p class="mt-2 text-sm text-[#B7C4D8]">Connecte-toi pour retrouver ton compte.</p>
          </div>
          ${this.flockosAuthError ? html`<div role="alert" class="mb-4 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-200">${this.flockosAuthError}</div>` : nothing}
          ${this.flockosAuthMode === "choice" ? html`
            <div class="space-y-3">
              <button class="${primaryClass}" @click=${() => { this.flockosAuthMode = "login"; this.flockosAuthError = null; }}>Se connecter</button>
              <button class="w-full rounded-xl border border-[#D6A84B]/50 px-5 py-3 font-bold text-[#E8C878] hover:bg-[#D6A84B]/10 transition-colors" @click=${() => { this.flockosAuthMode = "register"; this.flockosAuthError = null; }}>Créer un compte</button>
            </div>
          ` : html`
            <form class="space-y-4" @submit=${(e: Event) => { e.preventDefault(); void this.submitFlockosAuth(); }}>
              <div class="flex items-center justify-between">
                <h3 class="text-lg font-bold text-white">${this.flockosAuthMode === "register" ? "Créer un compte" : "Se connecter"}</h3>
                <button type="button" class="text-sm text-[#E8C878] hover:underline" @click=${() => { this.flockosAuthMode = "choice"; this.flockosAuthError = null; }}>Retour</button>
              </div>
              <label class="block space-y-2 text-sm font-semibold text-[#B7C4D8]">Pseudo
                <input class="${fieldClass}" type="text" autocomplete="username" minlength="3" maxlength="24" pattern="[A-Za-z0-9_]+" required .value=${this.flockosUsername} @input=${(e: Event) => this.flockosUsername = (e.target as HTMLInputElement).value} placeholder="Ton pseudo" />
              </label>
              <label class="block space-y-2 text-sm font-semibold text-[#B7C4D8]">Mot de passe
                <input class="${fieldClass}" type="password" autocomplete=${this.flockosAuthMode === "register" ? "new-password" : "current-password"} minlength="8" maxlength="128" required .value=${this.flockosPassword} @input=${(e: Event) => this.flockosPassword = (e.target as HTMLInputElement).value} placeholder="8 caractères minimum" />
              </label>
              ${this.flockosAuthMode === "register" ? html`
                <label class="block space-y-2 text-sm font-semibold text-[#B7C4D8]">Confirmer le mot de passe
                  <input class="${fieldClass}" type="password" autocomplete="new-password" minlength="8" maxlength="128" required .value=${this.flockosPasswordConfirm} @input=${(e: Event) => this.flockosPasswordConfirm = (e.target as HTMLInputElement).value} placeholder="Répète ton mot de passe" />
                </label>` : nothing}
              <button class="${primaryClass}" type="submit" ?disabled=${this.flockosAuthBusy}>${this.flockosAuthBusy ? "Patiente..." : this.flockosAuthMode === "register" ? "Créer mon compte" : "Connexion"}</button>
            </form>
          `}
          <p class="mt-6 text-center text-xs text-[#B7C4D8]/60">Pseudo de 3 à 24 caractères. Mot de passe de 8 caractères minimum.</p>
        </div>
      </div>
    `;
  }

  private async submitFlockosAuth(): Promise<void> {
    if (this.flockosAuthBusy) return;
    if (this.flockosAuthMode === "register" && this.flockosPassword !== this.flockosPasswordConfirm) {
      this.flockosAuthError = "Les deux mots de passe ne correspondent pas.";
      return;
    }
    this.flockosAuthBusy = true;
    this.flockosAuthError = null;
    try {
      const response = await fetch(`/w0/api/auth/${this.flockosAuthMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username: this.flockosUsername, password: this.flockosPassword }),
      });
      const result = await response.json().catch(() => ({})) as {
        user?: { id: string; username: string; createdAt?: string };
        account?: { id: string; username: string };
        message?: string;
        error?: string;
      };
      const authenticatedUser = result.user ?? result.account;
      if (!response.ok || !authenticatedUser) {
        this.flockosAuthError = result.message ?? ({
          username_taken: "Ce pseudo est déjà utilisé.",
          invalid_username: "Le pseudo doit contenir entre 3 et 24 caractères (lettres, chiffres ou _).",
          invalid_password: "Le mot de passe doit contenir entre 8 et 128 caractères.",
          database_unavailable: "La base de données est temporairement indisponible. Réessaie dans un instant.",
          registration_failed: "La création du compte a échoué côté serveur. Réessaie dans un instant.",
          server_error: "Le serveur a rencontré une erreur pendant la création du compte.",
          too_many_attempts: "Trop de tentatives. Attends 15 minutes avant de réessayer.",
        }[result.error ?? ""] ?? `Erreur serveur (${response.status}). Vérifie les informations et réessaie.`);
        return;
      }
      this.flockosAccount = { id: authenticatedUser.id, username: authenticatedUser.username };
      document.dispatchEvent(new CustomEvent("flockosAccountChanged", { detail: this.flockosAccount }));
      void this.loadFlockosProfile();
      this.flockosPassword = "";
      this.flockosPasswordConfirm = "";
      this.flockosAuthMode = "choice";
      this.requestUpdate();
    } catch (error) {
      console.error("FlockosWars account request failed", error);
      this.flockosAuthError = "Le serveur est injoignable. Réessaie dans quelques instants.";
    } finally {
      this.flockosAuthBusy = false;
    }
  }

  private renderFlockosAccount(): TemplateResult {
    return html`
      <div class="flex min-h-full items-center justify-center p-6">
        <div class="w-full max-w-md rounded-2xl border border-[#D6A84B]/25 bg-[#101827] p-8 text-center">
          <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[#4C9B87]/15 text-2xl text-[#4C9B87]">✓</div>
          <h2 class="text-xl font-black text-white">Connecté à FlockosWars</h2>
          <p class="mt-3 text-sm text-[#B7C4D8]">Bienvenue, <strong class="text-[#E8C878]">${this.flockosAccount?.username}</strong>.</p>
          <p class="mt-4 text-xs text-[#B7C4D8]/70">Ton compte FlockosWars est actif. Tes données de profil et de progression sont enregistrées.</p>
          ${this.flockosProfile ? html`
            <div class="mt-6 grid grid-cols-2 gap-3 text-left">
              <div class="rounded-xl bg-white/5 p-3"><p class="text-xs text-[#B7C4D8]">Niveau</p><p class="mt-1 text-xl font-black text-[#E8C878]">${this.flockosProfile.level}</p></div>
              <div class="rounded-xl bg-white/5 p-3"><p class="text-xs text-[#B7C4D8]">Expérience</p><p class="mt-1 text-xl font-black text-white">${this.flockosProfile.experience}</p></div>
              <div class="rounded-xl bg-white/5 p-3"><p class="text-xs text-[#B7C4D8]">Parties jouées</p><p class="mt-1 text-xl font-black text-white">${this.flockosProfile.games_played}</p></div>
              <div class="rounded-xl bg-white/5 p-3"><p class="text-xs text-[#B7C4D8]">Victoires</p><p class="mt-1 text-xl font-black text-white">${this.flockosProfile.games_won}</p></div>
            </div>` : html`<p class="mt-4 text-xs text-[#B7C4D8]/60">Chargement du profil…</p>`}
          <button class="mt-7 w-full rounded-xl border border-red-400/30 px-5 py-3 font-bold text-red-200 hover:bg-red-500/10" @click=${this.handleFlockosLogout}>Se déconnecter</button>
        </div>
      </div>
    `;
  }

  private async loadFlockosProfile(): Promise<void> {
    try {
      const response = await fetch("/w0/api/profile", { credentials: "include" });
      if (!response.ok) return;
      const result = await response.json() as { profile?: { experience: number | string; level: number | string; games_played: number | string; games_won: number | string } };
      if (result.profile) {
        this.flockosProfile = result.profile;
        this.requestUpdate();
      }
    } catch (error) {
      console.warn("FlockosWars profile request failed", error);
    }
  }

  private async handleFlockosLogout(): Promise<void> {
    await fetch("/w0/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
    this.flockosAccount = null;
    document.dispatchEvent(new CustomEvent("flockosAccountChanged", { detail: null }));
    this.flockosProfile = null;
    this.flockosAuthMode = "choice";
    this.requestUpdate();
  }

  private handleEmailInput(e: Event) {
    const target = e.target as HTMLInputElement;
    this.email = target.value;
  }

  private async handleSubmit() {
    if (!this.email) {
      await showInGameAlert(translateText("account_modal.enter_email_address"));
      return;
    }

    const success = await sendMagicLink(this.email);
    await showInGameAlert(
      success
        ? translateText("account_modal.recovery_email_sent", {
            email: this.email,
          })
        : translateText("account_modal.failed_to_send_recovery_email"),
    );
  }

  // Portal sign-in: after their prompt completes, exchange the new token
  // for a session and refresh the modal so it shows the signed-in profile.
  private async handlePortalSignIn() {
    await gamePortal.showAuthPrompt();
    const profile = await gamePortal.getUserProfile();
    if (!profile) return; // prompt cancelled / still not signed in
    invalidateUserMe();
    await reauthAfterPortalChange();
    const userMe = await getUserMe();
    if (userMe) {
      this.userMeResponse = userMe;
      this.prefetchPrestigeFlow();
    }
    this.portalUser = profile;
    this.requestUpdate();
  }

  private handleDiscordLogin() {
    void discordLogin();
  }

  private handleGoogleLogin() {
    void googleLogin();
  }

  private handleSteamLogin() {
    steamLogin();
  }

  private handleAppleLogin() {
    void appleLogin();
  }

  private handleLinkApple = async (): Promise<void> => {
    if (!(await linkApple())) {
      await showInGameAlert(translateText("account_modal.link_apple_error"));
    }
  };

  private handleLinkGoogle = async (): Promise<void> => {
    // On success linkGoogle navigates to Google; the result comes back as a
    // `link=...` router arg handled by consumeLinkResult. A false return
    // means we couldn't start it.
    const started = await linkGoogle();
    if (!started) {
      await showInGameAlert(translateText("account_modal.link_google_failed"));
    }
  };

  // Reads the one-shot `creatorCode=` router arg and strips it from the URL,
  // same idiom as consumeLoginResult above — a refresh or re-open must not
  // replay a stale prefill into the (by-then possibly bound) panel.
  private consumeCreatorCodeArg(
    args?: Record<string, unknown>,
  ): string | undefined {
    const code =
      typeof args?.creatorCode === "string" ? args.creatorCode : undefined;
    // Empty string counts as absent, same as undefined: a bare
    // `creatorCode=` in the hash (or an upstream edge case that resolves to
    // "") must never reach the panel as a prefill -- normalizeCreatorCodeInput
    // would reject it as too short and the panel would show a spurious
    // "invalid code" error for a player who never actually had one.
    if (!code) return undefined;

    const params = new URLSearchParams(window.location.hash.slice(1));
    params.delete("creatorCode");
    const rest = params.toString();
    history.replaceState(
      null,
      "",
      rest ? `#${rest}` : window.location.pathname + window.location.search,
    );

    return code;
  }

  protected onOpen(args?: Record<string, unknown>): void {
    // A new opening: the full profile card and the Progression tab play
    // their flourish again, and the tab reads the player's progress afresh.
    // Counted across every account modal, as the profile counts its own, so
    // no two openings share a key.
    const opening = (this.openCount = ++accountOpenings);
    this.dropProgression();
    // A catalogue read that failed (or is still missing) is tried again at
    // this opening; a good one stays cached.
    if (this.cardCosmetics === null) this.cardCosmeticsRequested = false;
    this.isLoadingUser = true;
    this.requestedTab = typeof args?.tab === "string" ? args.tab : null;
    consumeLinkResult(args);
    this.loginError = consumeLoginResult(args);
    this.prefillCreatorCode = this.consumeCreatorCodeArg(args);

    this.refreshPortalUser();

    void fetch("/w0/api/auth/me", { credentials: "include" })
      .then(async (response) => response.ok ? response.json() as Promise<{ user: { id: string; username: string } }> : null)
      .then((result) => {
        if (result?.user) {
          this.flockosAccount = { id: result.user.id, username: result.user.username };
          document.dispatchEvent(new CustomEvent("flockosAccountChanged", { detail: this.flockosAccount }));
          void this.loadFlockosProfile();
          this.requestUpdate();
        }
      })
      .catch(() => {});
    void getUserMe()
      .then((userMe) => {
        if (userMe) {
          this.userMeResponse = userMe;
          this.prefetchPrestigeFlow();
          if (this.userMeResponse?.player?.publicId) {
            void this.loadPlayerProfile(this.userMeResponse.player.publicId);
            void this.loadFfaGlobalPosition(this.userMeResponse);
          }
        }
        this.finishLoadingUser(opening);
      })
      .catch((err) => {
        console.warn("Failed to fetch user info in AccountModal.open():", err);
        this.finishLoadingUser(opening);
      });
    this.requestUpdate();
  }

  // Global position only comes from the rank-position endpoint, and only a
  // rated player has one.
  private async loadFfaGlobalPosition(userMe: UserMeResponse): Promise<void> {
    this.ffaGlobalPosition = null;
    if (ffaSummaryFromMe(userMe.player.leaderboard?.ffa)?.kind !== "rated") {
      return;
    }
    const result = await fetchFfaRankPosition();
    if (this.userMeResponse?.player?.publicId !== userMe.player.publicId) {
      return;
    }
    this.ffaGlobalPosition = result?.globalPosition ?? null;
  }

  protected onClose(): void {
    this.dispatchEvent(
      new CustomEvent("close", { bubbles: true, composed: true }),
    );
  }

  private async handleLogout() {
    await logOut();
    this.close();
    // Refresh the page after logout to update the UI state
    window.location.reload();
  }

  private async loadPlayerProfile(publicId: string): Promise<void> {
    try {
      const data = await fetchPlayerById(publicId);
      if (!data) {
        this.requestUpdate();
        return;
      }

      this.statsTree = data.stats;
      this.displayClanTag = data.displayClanTag ?? null;

      this.requestUpdate();
    } catch (err) {
      console.warn("Failed to load player data:", err);
      this.requestUpdate();
    }
  }
}
