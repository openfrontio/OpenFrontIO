import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { responseHasLinkedIdentity } from "../AccountIdentity";
import {
  type CasualHours,
  fetchCasualHours,
  fetchCurrentSeason,
  getUserMe,
} from "../Api";
import { userAuth } from "../Auth";
import { gamePortal } from "../GamePortal";
import type { MatchmakingMode } from "../Matchmaking";
import { translateText } from "../Utils";
import { BaseModal } from "./BaseModal";
import { seasonTiming } from "./ffaRating/FfaSeason";
import {
  trustLockIcon,
  trustRequiredDialog,
  viewerIsTrusted,
} from "./LobbyCard";
import { modalHeader } from "./ui/ModalHeader";

@customElement("ranked-modal")
export class RankedModal extends BaseModal {
  protected routerName = "ranked";

  @state() private elo: number | string = "...";
  @state() private elo2v2: number | string = "...";
  @state() private userMeResponse: UserMeResponse | false = false;
  @state() private errorMessage: string | null = null;
  // Hides the trust lock until /users/@me answers, so a trusted player
  // doesn't see it flash red first.
  @state() private loading = true;
  @state() private showTrustRequired = false;
  // Portal players authenticate through the SDK, not a linked
  // Discord/Google/email account, so track that separately for ranked.
  @state() private portalSignedIn = false;
  // The casual queues' opening hours; null until read, or when unreadable
  // (treated as closed).
  @state() private casualHours: CasualHours | null = null;
  // The season every ladder is in, for the line above the cards.
  @state() private season: Awaited<ReturnType<typeof fetchCurrentSeason>> =
    null;
  // Re-renders the "opens in" countdown once a minute while open.
  private casualTimer: ReturnType<typeof setInterval> | null = null;

  // Eligible to see/play ranked: a linked account or a signed-in portal one.
  private isRankedEligible(): boolean {
    return (
      responseHasLinkedIdentity(this.userMeResponse) || this.portalSignedIn
    );
  }

  constructor() {
    super();
    this.id = "page-ranked";
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener(
      "userMeResponse",
      this.handleUserMeResponse as EventListener,
    );
  }

  disconnectedCallback() {
    this.stopCasualTimer();
    document.removeEventListener(
      "userMeResponse",
      this.handleUserMeResponse as EventListener,
    );
    super.disconnectedCallback();
  }

  private handleUserMeResponse = (
    event: CustomEvent<UserMeResponse | false>,
  ) => {
    this.errorMessage = null;
    this.userMeResponse = event.detail;
    this.updateElo();
  };

  private updateElo() {
    if (this.errorMessage) {
      this.elo = translateText("map_component.error");
      this.elo2v2 = translateText("map_component.error");
      return;
    }

    if (this.isRankedEligible()) {
      const leaderboard = this.userMeResponse
        ? this.userMeResponse.player.leaderboard
        : undefined;
      const noElo = translateText("matchmaking_modal.no_elo");
      this.elo = leaderboard?.oneVone?.elo ?? noElo;
      this.elo2v2 = leaderboard?.twoVtwo?.elo ?? noElo;
    }
  }

  protected override onClose(): void {
    this.stopCasualTimer();
    this.hoursRequest++;
  }

  private stopCasualTimer() {
    if (this.casualTimer !== null) {
      clearInterval(this.casualTimer);
      this.casualTimer = null;
    }
  }

  // Bumped per request and on close: a late answer from an earlier request,
  // or an earlier opening, is dropped rather than overwriting newer hours.
  private hoursRequest = 0;

  private async loadCasualHours() {
    const request = ++this.hoursRequest;
    const hours = await fetchCasualHours();
    if (request === this.hoursRequest) this.casualHours = hours;
  }

  protected override async onOpen(): Promise<void> {
    void this.loadCasualHours();
    void fetchCurrentSeason().then((season) => (this.season = season));
    this.stopCasualTimer();
    // Refetches as well as re-rendering, so the cards flip when the window
    // opens or closes while the menu is up.
    this.casualTimer = setInterval(() => void this.loadCasualHours(), 60_000);
    this.loading = true;
    this.showTrustRequired = false;
    this.elo = "...";
    this.elo2v2 = "...";
    this.errorMessage = null;

    try {
      const userMe = await getUserMe();
      this.userMeResponse = userMe;
      this.portalSignedIn =
        gamePortal.isOnGamePortal() &&
        (await gamePortal.getUserProfile()) !== null;
    } catch (error) {
      console.warn("Failed to fetch user profile for ranked modal", error);
      this.userMeResponse = false;
      this.errorMessage = translateText("map_component.error");
      this.elo = translateText("map_component.error");
      this.elo2v2 = translateText("map_component.error");
    } finally {
      this.loading = false;
      this.updateElo();
    }
  }

  createRenderRoot() {
    return this;
  }

  protected renderHeaderSlot() {
    return modalHeader({
      title: translateText("mode_selector.ranked_title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
    });
  }

  protected renderBody() {
    return html`
      <div class="custom-scrollbar p-6">
        ${this.renderSeasonLine()}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${this.renderCard(
            translateText("mode_selector.ranked_1v1_title"),
            this.errorMessage ??
              (this.isRankedEligible()
                ? translateText("matchmaking_modal.elo", { elo: this.elo })
                : translateText("mode_selector.ranked_title")),
            () => this.handleRanked("1v1"),
          )}
          ${this.renderCard(
            translateText("mode_selector.ranked_2v2_title"),
            this.errorMessage ??
              (this.isRankedEligible()
                ? translateText("matchmaking_modal.elo", { elo: this.elo2v2 })
                : translateText("mode_selector.ranked_title")),
            () => this.handleRanked("2v2"),
          )}
          ${this.renderCard(
            translateText("mode_selector.ranked_clanwars_title"),
            this.errorMessage ??
              translateText("mode_selector.ranked_clanwars_subtitle"),
            () => this.handleRanked("clanwars"),
            true,
          )}
        </div>
        <p class="mt-6 text-xs text-white/60 leading-relaxed text-center">
          ${translateText("mode_selector.ranked_pairing_note")}
        </p>
        ${this.renderCasual()}
        ${
          this.showTrustRequired
            ? trustRequiredDialog(
                this.isRankedEligible(),
                () => (this.showTrustRequired = false),
                "ranked",
              )
            : ""
        }
      </div>
    `;
  }

  private renderSeasonLine() {
    if (this.season === null) return nothing;
    const { number, startDate, endDate } = this.season;
    return html`<p
      data-season-line
      class="mb-4 text-center text-sm font-bold uppercase tracking-wider text-aquarius"
    >
      ${
        endDate === null
          ? translateText("ranked_modal.season_running", { n: number })
          : translateText("ranked_modal.season_days_left", {
              n: number,
              days: seasonTiming(startDate, endDate, new Date()).daysLeft,
            })
      }
    </p>`;
  }

  // The casual (unrated) 1v1/2v2 queues, open only at peak hours. Closed, the
  // cards stay but are disabled and say when they open.
  private renderCasual() {
    const hours = this.casualHours;
    const open = hours?.open === true;
    const subtitle = open
      ? translateText("ranked_modal.casual_open_until", {
          time: formatUtcTime(hours.closesAt),
        })
      : hours?.opensAt
        ? translateText("ranked_modal.casual_opens_in", {
            time: formatWait(new Date(hours.opensAt).getTime() - Date.now()),
          })
        : translateText("ranked_modal.casual_closed");
    return html`
      <h3
        class="mt-8 mb-3 text-sm font-bold text-white/80 uppercase tracking-widest text-center"
      >
        ${translateText("ranked_modal.casual_title")}
      </h3>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        ${this.renderCard(
          translateText("ranked_modal.casual_1v1"),
          subtitle,
          () => this.handleRanked("casual1v1"),
          false,
          !open,
        )}
        ${this.renderCard(
          translateText("ranked_modal.casual_2v2"),
          subtitle,
          () => this.handleRanked("casual2v2"),
          false,
          !open,
        )}
      </div>
    `;
  }

  private renderCard(
    title: string,
    subtitle: string,
    onClick: () => void,
    wide = false,
    // Set on a casual card: disables it while its queue is closed.
    casualClosed?: boolean,
  ) {
    // Ranked admits trusted accounts only: a green open lock when the
    // player's account is trusted, a red closed one otherwise.
    const lock = this.trustKnown()
      ? trustLockIcon(viewerIsTrusted(this.userMeResponse), {
          tooltipTitle: translateText(
            "mode_selector.ranked_trust_tooltip_title",
          ),
        })
      : "";
    return html`
      <button
        @click=${onClick}
        ?disabled=${casualClosed === true}
        data-casual=${casualClosed === undefined ? nothing : ""}
        class="${
          wide ? "sm:col-span-2 " : ""
        }disabled:opacity-50 disabled:pointer-events-none relative flex flex-col w-full h-28 sm:h-32 rounded-2xl bg-malibu-blue border-0 transition-all duration-200 hover:bg-aquarius hover:scale-[1.03] hover:shadow-[var(--shadow-action-card-hover)] active:bg-malibu-blue/80 active:scale-[0.98] p-6 items-center justify-center gap-3"
      >
        <div class="flex flex-col items-center gap-1 text-center">
          <h3
            class="text-lg sm:text-xl font-bold text-white uppercase tracking-widest leading-tight"
          >
            ${title}
          </h3>
          <p
            class="text-xs text-white/80 uppercase tracking-wider whitespace-pre-line leading-tight"
          >
            ${subtitle}
          </p>
        </div>
        ${lock}
      </button>
    `;
  }

  // Whether /users/@me has answered, so the trust tier can be read.
  private trustKnown(): boolean {
    return !this.loading && this.errorMessage === null;
  }

  private async handleRanked(mode: MatchmakingMode) {
    // Ranked admits trusted accounts only; the popup says how to get there
    // (sign in first when signed out). Unknown tier: the service decides.
    if (this.trustKnown() && !viewerIsTrusted(this.userMeResponse)) {
      this.showTrustRequired = true;
      return;
    }
    if ((await userAuth()) === false) {
      this.close();
      window.showPage?.("page-account");
      return;
    }

    document.dispatchEvent(
      new CustomEvent("open-matchmaking", { detail: { mode } }),
    );
  }
}

// "3h 20m", or "20m" under an hour; at least a minute.
export function formatWait(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0
    ? translateText("ranked_modal.wait_hours_minutes", { h, m })
    : translateText("ranked_modal.wait_minutes", { m });
}

// "22:00 UTC" from an ISO timestamp.
function formatUtcTime(iso: string | null): string {
  if (iso === null) return "";
  return translateText("ranked_modal.time_utc", { time: iso.slice(11, 16) });
}
