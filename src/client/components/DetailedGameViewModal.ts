import {
  GameMapType,
  listedMaps,
  type MapInfo,
} from "@openfront/engine-api/game/GameTypes";
import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { PublicGameInfo, PublicGames } from "@openfront/shared/WireSchemas";
import { html, nothing, type PropertyValues, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { getDesktopSessionState } from "../Auth";
import {
  getDesktopUpdateState,
  isDesktopShell,
  isSteamShell,
  type DesktopSessionState,
  type DesktopUpdateState,
} from "../DesktopShell";
import {
  reportMultiplayerRefusal,
  shouldBlockSocketSourcedAction,
} from "../GameModeSelector";
import { gamePortal } from "../GamePortal";
import type { JoinLobbyModal } from "../JoinLobbyModal";
import { whenModalLoaded } from "../LazyModals";
import { PublicLobbySocket } from "../LobbySocket";
import { JoinLobbyEvent } from "../Main";
import {
  publishedScenarioName,
  scenarioThumbnailUrl,
} from "../scenario/ScenarioName";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { UsernameInput } from "../UsernameInput";
import { UserSettings } from "../UserSettings";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import {
  calculateServerTimeOffset,
  getGameModeLabel,
  getSecondsUntilServerTimestamp,
  renderDuration,
  translateText,
} from "../Utils";
import "./baseComponents/Button";
import { BaseModal } from "./BaseModal";
import {
  DEFAULT_FILTERS,
  deleteFilterProfile,
  filterAndSortLobbies,
  flattenLobbies,
  hasFilterProfile,
  loadDefaultFilterProfile,
  loadFilterProfiles,
  LOBBY_MODES,
  LOBBY_SOURCES,
  LobbyFilters,
  LobbyModeFilter,
  LobbySourceFilter,
  NAMED_TEAM_CONFIGS,
  NUMERIC_TEAM_CONFIGS,
  saveDefaultFilterProfile,
  saveFilterProfile,
} from "./DetailedGameViewFilters";
import {
  canJoinTrustedLobby,
  lobbyCard,
  mapAspectRatios,
  trustRequiredDialog,
  viewerIsSignedIn,
  viewerIsTrusted,
} from "./LobbyCard";
import { modalHeader } from "./ui/ModalHeader";
import { styledSelect } from "./ui/StyledSelect";

/** The three scheduled buckets, in the order their panes are laid out. */
const SCHEDULED_PANES = ["ffa", "team", "special"] as const;

/**
 * Slots a pane always renders, matching QUEUED_LOBBIES_PER_TYPE on the master:
 * the lobby counting down plus the queue behind it. Holding the slot count
 * fixed keeps the pane's height steady while a started lobby is replaced.
 */
const PANE_SLOTS = 12;

/** Tab key for the overview: every bucket at once, as three panes. */
const ALL_TAB = "all";

/** Slot height; cards and the spawning placeholder both fill it exactly. */
const SLOT_CLASS = "h-40";

/** How long a card takes to slide into a freed slot. */
const SLIDE_MS = 160;

const MAX_MAP_RESULTS = 20;

type BoundKey =
  | "minJoined"
  | "maxJoined"
  | "minCapacity"
  | "maxCapacity"
  | "minTeamSize"
  | "maxTeamSize";

const CHIP_BASE =
  "px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider " +
  "border transition-colors";
const CHIP_ON = "bg-malibu-blue text-white border-malibu-blue";
const CHIP_OFF =
  "bg-white/5 text-white/60 border-white/10 hover:bg-white/10 hover:text-white";
const PANE_HEADING =
  "block text-sm font-bold uppercase tracking-widest text-white";
const SECTION_LABEL =
  "block text-[10px] font-bold uppercase tracking-widest text-white/40 mb-1.5";
const FIELD_CLASS =
  "px-2 py-1.5 rounded-lg bg-black/30 border border-white/10 text-white " +
  "text-xs focus:outline-none focus:border-malibu-blue";
const BUTTON_CLASS =
  "px-3 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider " +
  "border border-white/10 bg-white/5 text-white/80 hover:bg-white/10 " +
  "hover:text-white transition-colors";

/**
 * The full lobby browser behind the homepage "More Games" button: every lobby
 * the server advertises (not just the one card per bucket the homepage shows),
 * rendered as the same map cards, with filtering, sorting and saved filter
 * profiles.
 */
@customElement("detailed-view-modal")
export class DetailedGameViewModal extends BaseModal {
  protected routerName = "detailed-view";

  @state() private lobbies: PublicGames | null = null;
  @state() private filters: LobbyFilters = { ...DEFAULT_FILTERS };
  @state() private showFilters = false;
  @state() private mapQuery = "";
  @state() private profiles: Record<string, LobbyFilters> = {};
  @state() private selectedProfile = "";
  @state() private defaultProfile = "";
  @state() private profileName = "";
  @state() private desktopUpdateState: DesktopUpdateState | null = null;
  @state() private viewerTrusted: boolean = false;
  @state() private viewerSignedIn: boolean = false;
  @state() private showTrustRequired: boolean = false;
  @state() private desktopSessionState: DesktopSessionState | null = null;
  // No backend-reachability state, deliberately. Every lobby this browser
  // shows arrived over a live game-server socket, and by the reachability
  // rule (GameModeSelector, top of file) the server-list API's health may not
  // gate such a join -- so there is nothing here for the signal to decide.

  private serverTimeOffset = 0;
  private countdownTimer: number | null = null;

  private lobbySocket = new PublicLobbySocket((lobbies) => {
    this.lobbies = lobbies;
    this.serverTimeOffset = calculateServerTimeOffset(lobbies.serverTime);
    for (const lobby of flattenLobbies(lobbies.games)) {
      mapAspectRatios.ensure(lobby.gameConfig?.gameMap as GameMapType, () =>
        this.requestUpdate(),
      );
    }
  });

  constructor() {
    super();
    this.id = "page-detailed-view";
    // Open on the overview rather than the first tab in the strip.
    this.activeTab = ALL_TAB;
  }

  protected override modalConfig() {
    return {
      tabs: [
        ...SCHEDULED_PANES.map((type) => ({
          key: type,
          label: translateText(`detailed_view.pane_${type}`),
        })),
        { key: ALL_TAB, label: translateText("detailed_view.tab_all") },
      ],
    };
  }

  // The account whose default profile is currently applied. Profiles belong to
  // the logged-in account, so a different account starts from its own default,
  // while reopening the menu as the same account keeps the filters as they
  // are. undefined until the first load.
  private appliedForAccount: string | null | undefined = undefined;

  private loadAccountProfiles(): void {
    this.profiles = loadFilterProfiles();
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
    const account = UserSettings.currentPlayerId();
    if (this.appliedForAccount === account) return;
    this.appliedForAccount = account;
    this.filters = { ...DEFAULT_FILTERS };
    this.selectedProfile = "";
    this.profileName = "";
    this.applyProfile(this.defaultProfile);
  }

  protected override onOpen(): void {
    this.loadAccountProfiles();
    void this.lobbySocket.start();
    // Countdowns are derived from server timestamps, so a plain repaint keeps
    // them ticking between socket updates.
    this.countdownTimer ??= window.setInterval(
      () => this.requestUpdate(),
      1000,
    );
  }

  protected override onClose(): void {
    this.lobbySocket.stop();
    this.lobbies = null;
    if (this.countdownTimer !== null) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener(
      "desktop-update-state",
      this.onDesktopUpdateState,
    );
    document.addEventListener("userMeResponse", this.onUserMe);
    // It loads on demand (see LazyModals), usually after Main's broadcast
    // went out.
    const last = lastUserMeResponse();
    if (last !== null) this.applyUserMe(last.response);
    // Seed BOTH from their current values -- this modal mounts well after
    // the update bridge's synchronous replay has already been dispatched and
    // lost, so without the seed its join() gate sees null (OPE-396). The
    // session is the Steam sign-in, so only Steam seeds it.
    if (isDesktopShell()) this.desktopUpdateState = getDesktopUpdateState();
    if (isSteamShell()) this.desktopSessionState = getDesktopSessionState();
    document.addEventListener(
      "desktop-session-state",
      this.onDesktopSessionState,
    );
  }

  disconnectedCallback() {
    document.removeEventListener(
      "desktop-update-state",
      this.onDesktopUpdateState,
    );
    document.removeEventListener("userMeResponse", this.onUserMe);
    document.removeEventListener(
      "desktop-session-state",
      this.onDesktopSessionState,
    );
    this.onClose();
    super.disconnectedCallback();
  }

  private onDesktopUpdateState = (e: Event) => {
    this.desktopUpdateState = (e as CustomEvent<DesktopUpdateState>).detail;
  };

  private onUserMe = (e: Event) => {
    this.applyUserMe((e as CustomEvent<UserMeResponse | false>).detail);
  };

  private applyUserMe(me: UserMeResponse | false): void {
    this.viewerSignedIn = viewerIsSignedIn(me);
    this.viewerTrusted = viewerIsTrusted(me);
    // The account may have changed (login, logout, switch).
    this.loadAccountProfiles();
    // A portal sign-in surfaces as a userMeResponse without a linked
    // identity, so re-read the SDK profile alongside it.
    if (gamePortal.isOnGamePortal()) {
      void gamePortal.getUserProfile().then((user) => {
        if (user !== null) this.viewerSignedIn = true;
      });
    }
  }

  private onDesktopSessionState = (e: Event) => {
    this.desktopSessionState = (e as CustomEvent<DesktopSessionState>).detail;
  };

  // ---- Slot animation ----
  //
  // When the lobby at the top of a pane starts, the one queued behind it takes
  // its slot. Lit reuses the keyed DOM node, so the move is instant; these two
  // hooks replay it as a slide (FLIP): record each slot's position before the
  // render, then animate from the old position to the new one after it.

  private slotTops = new Map<string, number>();

  private slotElements(): HTMLElement[] {
    return Array.from(this.querySelectorAll<HTMLElement>("[data-lobby-slot]"));
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this.slotTops = new Map(
      this.slotElements().map((el) => [
        el.dataset.lobbySlot ?? "",
        el.getBoundingClientRect().top,
      ]),
    );
  }

  protected updated(): void {
    if (prefersReducedMotion()) return;
    for (const el of this.slotElements()) {
      const previousTop = this.slotTops.get(el.dataset.lobbySlot ?? "");
      if (previousTop === undefined) continue;
      const delta = previousTop - el.getBoundingClientRect().top;
      // Sub-pixel shifts are layout noise, not a slot change.
      if (Math.abs(delta) < 1) continue;
      el.style.transition = "none";
      el.style.transform = `translateY(${delta}px)`;
      requestAnimationFrame(() => {
        el.style.transition = `transform ${SLIDE_MS}ms ease-out`;
        el.style.transform = "";
      });
    }
  }

  createRenderRoot() {
    return this;
  }

  protected renderHeaderSlot() {
    const count = this.activeFilterCount();
    return modalHeader({
      title: translateText("detailed_view.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      rightContent: html`<o-button
        variant=${this.showFilters ? "primary" : "secondary"}
        size="sm"
        title=${
          count > 0
            ? translateText("detailed_view.filters_with_count", { count })
            : translateText("detailed_view.filters")
        }
        @click=${() => (this.showFilters = !this.showFilters)}
      ></o-button>`,
    });
  }

  protected renderBody(tab: string): TemplateResult {
    if (this.lobbies === null) {
      return this.renderLoadingSpinner();
    }

    const all = flattenLobbies(this.lobbies.games);
    const shown = filterAndSortLobbies(all, this.filters);
    const ofType = (lobbies: PublicGameInfo[], type: string) =>
      lobbies.filter((lobby) => lobby.publicGameType === type);

    return html`
      <div class="custom-scrollbar p-4 lg:p-6 flex flex-col gap-4">
        ${
          this.showTrustRequired
            ? trustRequiredDialog(
                this.viewerSignedIn,
                () => (this.showTrustRequired = false),
              )
            : nothing
        }
        ${this.showFilters ? this.renderFilterPanel() : nothing}
        ${
          shown.length === 0
            ? html`<p class="py-12 text-center text-sm text-white/50">
                ${translateText("detailed_view.no_lobbies")}
              </p>`
            : tab === ALL_TAB
              ? html`
                  <!-- One pane per scheduled bucket, cards stacked within it. -->
                  <div
                    class="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start"
                  >
                    ${SCHEDULED_PANES.map((type) =>
                      this.renderPane(
                        translateText(`detailed_view.pane_${type}`),
                        ofType(shown, type),
                        ofType(all, type).length,
                      ),
                    )}
                  </div>
                  ${this.renderHostedPane(ofType(shown, "hosted"))}
                `
              : this.renderTypeTab(ofType(shown, tab), ofType(all, tab).length)
        }
      </div>
    `;
  }

  /**
   * A single bucket's tab: the same slots as its pane in the overview, two
   * across instead of the one narrow column it gets there.
   */
  private renderTypeTab(lobbies: PublicGameInfo[], bucketTotal: number) {
    const placeholders = Math.max(0, PANE_SLOTS - bucketTotal);
    if (lobbies.length === 0 && placeholders === 0) {
      return html`<p class="py-12 text-center text-sm text-white/50">
        ${translateText("detailed_view.pane_empty")}
      </p>`;
    }
    return html`
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        ${this.renderSlots(lobbies, placeholders)}
      </div>
    `;
  }

  // ---- Lobby panes ----

  /** Pane heading and its count as one message, so translators own the format. */
  private paneHeading(name: string, count: number): string {
    return translateText("detailed_view.pane_heading", { name, count });
  }

  /**
   * A pane always fills PANE_SLOTS, so its height never changes as lobbies
   * come and go: the queued lobby slides up into the started one's slot and a
   * "spawning" placeholder holds the slot until the master creates its
   * replacement. `bucketTotal` is the unfiltered count, so hiding a lobby with
   * a filter shows one fewer card rather than a placeholder that lies.
   */
  private renderPane(
    name: string,
    lobbies: PublicGameInfo[],
    bucketTotal: number,
  ) {
    const placeholders = Math.max(0, PANE_SLOTS - bucketTotal);
    return html`
      <section class="flex flex-col gap-2 min-w-0">
        <h3 class="${PANE_HEADING}">
          ${this.paneHeading(name, lobbies.length)}
        </h3>
        <div class="flex flex-col gap-4">
          ${
            lobbies.length === 0 && placeholders === 0
              ? html`<p
                  class="py-6 text-center text-xs text-white/30 rounded-xl border border-dashed border-white/10"
                >
                  ${translateText("detailed_view.pane_empty")}
                </p>`
              : nothing
          }
          ${this.renderSlots(lobbies, placeholders)}
        </div>
      </section>
    `;
  }

  /** Keyed lobby slots, then placeholders for the lobbies still to come. */
  private renderSlots(lobbies: PublicGameInfo[], placeholders: number) {
    return html`
      ${repeat(
        lobbies,
        (lobby) => lobby.gameID,
        (lobby) =>
          html`<div class="${SLOT_CLASS}" data-lobby-slot=${lobby.gameID}>
            ${this.renderCard(lobby)}
          </div>`,
      )}
      ${Array.from({ length: placeholders }, () => this.renderSpawningSlot())}
    `;
  }

  /** Placeholder for a lobby the master hasn't created yet. */
  private renderSpawningSlot() {
    return html`
      <div
        class="${SLOT_CLASS} flex flex-col items-center justify-center gap-3 rounded-2xl bg-surface border border-white/10"
      >
        <span
          class="w-8 h-8 border-[3px] border-blue-500/30 border-t-blue-500 rounded-full animate-spin"
        ></span>
        <span class="text-xs uppercase tracking-widest text-white/50">
          ${translateText("detailed_view.spawning")}
        </span>
      </div>
    `;
  }

  /**
   * Subscriber-hosted lobbies don't belong to any scheduled bucket, so they get
   * their own row below the three panes — and only when some exist.
   */
  private renderHostedPane(lobbies: PublicGameInfo[]) {
    if (lobbies.length === 0) return nothing;
    return html`
      <section class="flex flex-col gap-2">
        <h3 class="${PANE_HEADING}">
          ${this.paneHeading(
            translateText("detailed_view.pane_hosted"),
            lobbies.length,
          )}
        </h3>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          ${this.renderSlots(lobbies, 0)}
        </div>
      </section>
    `;
  }

  // ---- Lobby cards ----

  private renderCard(lobby: PublicGameInfo) {
    const config = lobby.gameConfig;
    if (!config) return nothing;
    // The host's Start countdown once armed, otherwise the listing deadline.
    const startAt = lobby.startsAt ?? lobby.autoStartAt;
    return lobbyCard({
      lobby,
      subtitle: getGameModeLabel(config),
      timeDisplay: this.timeDisplay(lobby, startAt),
      timeDisplayUppercase: startAt === undefined,
      heightClass: "h-full",
      // Gated, not disabled: `disabled` also sets pointer-events-none and would
      // swallow the click that's supposed to make the update bar wiggle. join()
      // does the actual refusing.
      //
      // Socket-sourced: the desktop update and session states dim a card, a
      // list-API outage never does. Same predicate join() refuses on.
      blocked: shouldBlockSocketSourcedAction(
        this.desktopUpdateState,
        this.desktopSessionState,
      ),
      viewerTrusted: this.viewerTrusted,
      onClick: () => this.join(lobby),
      scenario: lobby.scenario && {
        name:
          publishedScenarioName(lobby.scenario.id, () =>
            this.requestUpdate(),
          ) ?? translateText("scenario_picker.lobby_label"),
        thumbnailUrl: scenarioThumbnailUrl(
          lobby.scenario.id,
          lobby.scenario.version,
        ),
      },
      customMap: lobby.gameConfig?.customMap && {
        name:
          publishedScenarioName(lobby.gameConfig.customMap.id, () =>
            this.requestUpdate(),
          ) ?? translateText("custom_maps.lobby_label"),
        thumbnailUrl: scenarioThumbnailUrl(
          lobby.gameConfig.customMap.id,
          lobby.gameConfig.customMap.version,
        ),
      },
    });
  }

  private timeDisplay(
    lobby: PublicGameInfo,
    startAt: number | undefined,
  ): string {
    if (startAt === undefined) {
      if (lobby.publicGameType === "hosted") {
        return translateText("public_lobby.waiting_for_players");
      }
      // Use the full server queue so filtering doesn't renumber waiting lobbies.
      const queue = this.lobbies?.games[lobby.publicGameType]?.filter(
        (candidate) => candidate.startsAt === undefined,
      );
      const position =
        (queue?.findIndex((candidate) => candidate.gameID === lobby.gameID) ??
          -1) + 1;
      return translateText("detailed_view.queue_position", { position });
    }
    const seconds = getSecondsUntilServerTimestamp(
      startAt,
      this.serverTimeOffset,
    );
    return seconds > 0
      ? renderDuration(seconds)
      : translateText("public_lobby.starting_game");
  }

  // ---- Filter panel ----

  private renderFilterPanel() {
    return html`
      <div
        class="flex flex-col gap-4 p-4 rounded-2xl bg-black/20 border border-white/10"
      >
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${this.renderChipGroup(
            translateText("detailed_view.mode"),
            LOBBY_MODES.map((mode) => ({
              value: mode,
              label: translateText(`detailed_view.mode_${mode}`),
              active: this.filters.modes.includes(mode),
            })),
            (value) =>
              this.patchFilters({
                modes: toggle(this.filters.modes, value as LobbyModeFilter),
              }),
          )}
          ${this.renderChipGroup(
            translateText("detailed_view.source"),
            LOBBY_SOURCES.map((source) => ({
              value: source,
              label: translateText(`detailed_view.source_${source}`),
              active: this.filters.sources.includes(source),
            })),
            (value) =>
              this.patchFilters({
                sources: toggle(
                  this.filters.sources,
                  value as LobbySourceFilter,
                ),
              }),
          )}
        </div>

        ${this.renderMapFilter()}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${this.renderChipGroup(
            translateText("detailed_view.per_team"),
            NAMED_TEAM_CONFIGS.map((name) => ({
              value: name as string,
              label: translateText(
                `detailed_view.layout_${name.toLowerCase()}`,
              ),
              active: this.filters.teamConfigs.includes(name),
            })),
            (value) => this.toggleTeamConfig(value),
          )}
          ${this.renderChipGroup(
            translateText("detailed_view.team_count"),
            NUMERIC_TEAM_CONFIGS.map((count) => ({
              value: count,
              label: count,
              active: this.filters.teamConfigs.includes(count),
            })),
            (value) => this.toggleTeamConfig(value),
          )}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          ${this.renderRange(
            translateText("detailed_view.joined_players"),
            "minJoined",
            "maxJoined",
          )}
          ${this.renderRange(
            translateText("detailed_view.capacity"),
            "minCapacity",
            "maxCapacity",
          )}
          ${this.renderRange(
            translateText("detailed_view.team_size"),
            "minTeamSize",
            "maxTeamSize",
          )}
        </div>

        <div class="flex items-center justify-between gap-3 flex-wrap">
          <label
            class="flex items-center gap-2 text-xs text-white/70 cursor-pointer"
          >
            <input
              type="checkbox"
              class="w-4 h-4 accent-malibu-blue"
              .checked=${this.filters.hideEmpty}
              @change=${(e: Event) =>
                this.patchFilters({
                  hideEmpty: (e.target as HTMLInputElement).checked,
                })}
            />
            ${translateText("detailed_view.hide_empty")}
          </label>
          <button @click=${() => this.resetFilters()} class="${BUTTON_CLASS}">
            ${translateText("detailed_view.reset")}
          </button>
        </div>

        ${this.renderProfiles()}
      </div>
    `;
  }

  private renderChipGroup(
    label: string,
    options: { value: string; label: string; active: boolean }[],
    onToggle: (value: string) => void,
  ) {
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex flex-wrap gap-1.5">
          ${options.map(
            (option) =>
              html`<button
                @click=${() => onToggle(option.value)}
                aria-pressed=${option.active ? "true" : "false"}
                class="${CHIP_BASE} ${option.active ? CHIP_ON : CHIP_OFF}"
              >
                ${option.label}
              </button>`,
          )}
        </div>
      </div>
    `;
  }

  private renderMapFilter() {
    const selected = this.filters.maps
      .map((type) => listedMaps.find((map) => map.type === type))
      .filter((map): map is MapInfo => map !== undefined)
      .sort((a, b) => mapName(a).localeCompare(mapName(b)));
    const query = this.mapQuery.trim().toLowerCase();
    const matches = query === "" ? [] : searchMaps(query);
    const label = translateText("detailed_view.maps");
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex flex-col gap-2">
          ${
            selected.length > 0
              ? html`<div class="flex flex-wrap gap-1.5">
                  ${selected.map((map) => this.renderMapChip(map, true))}
                </div>`
              : nothing
          }
          <input
            type="text"
            class="${FIELD_CLASS} w-full sm:w-64"
            placeholder=${translateText("map_component.search_maps")}
            aria-label=${label}
            .value=${this.mapQuery}
            @input=${(e: Event) =>
              (this.mapQuery = (e.target as HTMLInputElement).value)}
          />
          ${
            query === ""
              ? nothing
              : matches.length === 0
                ? html`<p class="text-xs text-white/40">
                    ${translateText("map_component.no_results")}
                  </p>`
                : html`<div class="flex flex-wrap items-center gap-1.5">
                    ${matches
                      .slice(0, MAX_MAP_RESULTS)
                      .map((map) => this.renderMapChip(map, false))}
                    ${
                      matches.length > MAX_MAP_RESULTS
                        ? html`<span class="text-xs text-white/40">
                            ${translateText("detailed_view.more_maps", {
                              count: matches.length - MAX_MAP_RESULTS,
                            })}
                          </span>`
                        : nothing
                    }
                  </div>`
          }
        </div>
      </div>
    `;
  }

  /** A selected chip carries a remove mark; a search result toggles in place. */
  private renderMapChip(map: MapInfo, removable: boolean) {
    const active = this.filters.maps.includes(map.type);
    return html`<button
      @click=${() =>
        this.patchFilters({ maps: toggle(this.filters.maps, map.type) })}
      aria-pressed=${active ? "true" : "false"}
      class="${CHIP_BASE} ${active ? CHIP_ON : CHIP_OFF}"
    >
      ${mapName(map)}${
        removable
          ? html`<span class="ml-1.5" aria-hidden="true">×</span>`
          : nothing
      }
    </button>`;
  }

  private renderRange(label: string, minKey: BoundKey, maxKey: BoundKey) {
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex items-center gap-2">
          <input
            type="number"
            min="0"
            class="${FIELD_CLASS} w-full min-w-0 text-center"
            aria-label="${label} ${translateText("detailed_view.min")}"
            placeholder=${translateText("detailed_view.min")}
            .value=${boundValue(this.filters[minKey])}
            @change=${(e: Event) => this.setBound(minKey, e)}
          />
          <span class="text-xs text-white/30">–</span>
          <input
            type="number"
            min="0"
            class="${FIELD_CLASS} w-full min-w-0 text-center"
            aria-label="${label} ${translateText("detailed_view.max")}"
            placeholder=${translateText("detailed_view.max")}
            .value=${boundValue(this.filters[maxKey])}
            @change=${(e: Event) => this.setBound(maxKey, e)}
          />
        </div>
      </div>
    `;
  }

  private renderProfiles() {
    const names = Object.keys(this.profiles).sort((a, b) => a.localeCompare(b));
    return html`
      <div class="pt-3 border-t border-white/10">
        <span class="${SECTION_LABEL}"
          >${translateText("detailed_view.profiles")}</span
        >
        <div class="flex flex-wrap items-center gap-2">
          ${styledSelect({
            options: [
              {
                value: "",
                label: translateText("detailed_view.no_profile"),
              },
              ...names.map((name) => ({ value: name, label: name })),
            ],
            value: this.selectedProfile,
            onChange: (value) => this.applyProfile(value),
            ariaLabel: translateText("detailed_view.profiles"),
            className: "flex-1 min-w-[8rem]",
          })}
          <input
            type="text"
            maxlength="32"
            class="${FIELD_CLASS} flex-1 min-w-[8rem]"
            placeholder=${translateText("detailed_view.profile_name")}
            aria-label=${translateText("detailed_view.profile_name")}
            .value=${this.profileName}
            @input=${(e: Event) =>
              (this.profileName = (e.target as HTMLInputElement).value)}
          />
          <button @click=${() => this.saveProfile()} class="${BUTTON_CLASS}">
            ${translateText("detailed_view.save_profile")}
          </button>
          <button
            @click=${() => this.deleteProfile()}
            ?disabled=${this.selectedProfile === ""}
            class="${BUTTON_CLASS} ${
              this.selectedProfile === "" ? "opacity-40 cursor-not-allowed" : ""
            }"
          >
            ${translateText("detailed_view.delete_profile")}
          </button>
        </div>
        <span class="${SECTION_LABEL} mt-3"
          >${translateText("detailed_view.default_profile")}</span
        >
        ${styledSelect({
          options: [
            {
              value: "",
              label: translateText("detailed_view.no_default_profile"),
            },
            ...names.map((name) => ({ value: name, label: name })),
          ],
          value: this.defaultProfile,
          onChange: (value) => this.setDefaultProfile(value),
          ariaLabel: translateText("detailed_view.default_profile"),
          className: "w-full sm:w-1/2",
        })}
      </div>
    `;
  }

  // ---- Actions ----

  /** How many filters are narrowing the list, for the Filters button badge. */
  private activeFilterCount(): number {
    const f = this.filters;
    const bounds: (number | null)[] = [
      f.minJoined,
      f.maxJoined,
      f.minCapacity,
      f.maxCapacity,
      f.minTeamSize,
      f.maxTeamSize,
    ];
    return (
      (f.modes.length > 0 ? 1 : 0) +
      (f.sources.length > 0 ? 1 : 0) +
      (f.maps.length > 0 ? 1 : 0) +
      (f.teamConfigs.length > 0 ? 1 : 0) +
      (f.hideEmpty ? 1 : 0) +
      bounds.filter((b) => b !== null).length
    );
  }

  private toggleTeamConfig(value: string) {
    this.patchFilters({ teamConfigs: toggle(this.filters.teamConfigs, value) });
  }

  private patchFilters(patch: Partial<LobbyFilters>) {
    this.filters = { ...this.filters, ...patch };
  }

  private setBound(key: BoundKey, event: Event) {
    const raw = (event.target as HTMLInputElement).value.trim();
    if (raw === "") {
      this.patchFilters({ [key]: null } as Partial<LobbyFilters>);
      return;
    }
    // Number() (not parseInt) so "12abc" is rejected outright rather than
    // silently read as 12; fractions floor, matching normalizeFilters.
    const parsed = Number(raw);
    this.patchFilters({
      [key]: Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null,
    } as Partial<LobbyFilters>);
  }

  private resetFilters() {
    this.filters = { ...DEFAULT_FILTERS };
    this.selectedProfile = "";
    this.mapQuery = "";
  }

  private applyProfile(name: string) {
    this.selectedProfile = name;
    if (name === "") return;
    const profile = hasFilterProfile(this.profiles, name)
      ? this.profiles[name]
      : undefined;
    if (profile) {
      this.filters = { ...profile };
      this.profileName = name;
    }
  }

  private saveProfile() {
    const name = this.profileName.trim();
    if (name === "") return;
    this.profiles = saveFilterProfile(name, this.filters);
    this.selectedProfile = hasFilterProfile(this.profiles, name)
      ? name
      : this.selectedProfile;
  }

  private deleteProfile() {
    if (this.selectedProfile === "") return;
    this.profiles = deleteFilterProfile(this.selectedProfile);
    this.selectedProfile = "";
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
  }

  private setDefaultProfile(name: string) {
    saveDefaultFilterProfile(name);
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
  }

  // Silent backstop, mirroring the homepage buttons: an invalid username can't
  // start a game, and the input itself surfaces the reason.
  private canPlay(): boolean {
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    return usernameInput ? usernameInput.canPlay() : true;
  }

  /**
   * Refuses the action and draws attention to the update bar. Returns true
   * when the caller should stop.
   *
   * Mirrors GameModeSelector's blockedFromLobbyJoin() (deliberately not
   * shared: it touches this component's own state fields) -- see that file for
   * why this nudges the bar instead of relying on `disabled`, which would
   * swallow the click.
   *
   * Every lobby here came over a live game-server socket, so reachability is
   * not an input and there is no reachability reason to report: `false` to the
   * refusal report leaves the desktop wiggle as the only feedback, which is
   * all the update and session states need.
   */
  private blockedFromLobbyJoin(): boolean {
    if (
      !shouldBlockSocketSourcedAction(
        this.desktopUpdateState,
        this.desktopSessionState,
      )
    )
      return false;
    reportMultiplayerRefusal(false);
    return true;
  }

  private join(lobby: PublicGameInfo) {
    if (!this.canPlay()) return;
    // Checked -- and the bar nudged -- before close(): a blocked attempt must
    // leave the modal open and tell the player why, not vanish silently. This
    // sits above the hosted/public branch below so both paths are covered.
    if (this.blockedFromLobbyJoin()) return;
    // Also before close(): the popup explains how to become trusted, so it
    // must stay on screen with the browser rather than vanish with it.
    if (!canJoinTrustedLobby(lobby, this.viewerTrusted)) {
      this.showTrustRequired = true;
      return;
    }
    this.close();

    // Hosted lobbies are private games a subscriber listed publicly: joining
    // one goes through the join modal's tracking flow, not the public path.
    if (lobby.publicGameType === "hosted") {
      whenModalLoaded("join-lobby-modal", () =>
        (
          document.querySelector("join-lobby-modal") as JoinLobbyModal | null
        )?.open({ lobbyId: lobby.gameID }),
      );
      return;
    }

    this.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail: {
          gameID: lobby.gameID,
          source: "public",
          publicLobbyInfo: lobby,
        } as JoinLobbyEvent,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  }
}

function toggle<T extends string>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
}

function mapName(map: MapInfo): string {
  return translateText(map.translationKey);
}

/** Maps whose name or id contains the query, name-prefix matches first. */
function searchMaps(query: string): MapInfo[] {
  return listedMaps
    .map((map) => ({ map, name: mapName(map) }))
    .filter(
      ({ map, name }) =>
        name.toLowerCase().includes(query) ||
        map.id.toLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        Number(!a.name.toLowerCase().startsWith(query)) -
          Number(!b.name.toLowerCase().startsWith(query)) ||
        a.name.localeCompare(b.name),
    )
    .map(({ map }) => map);
}

function boundValue(value: number | null): string {
  return value === null ? "" : String(value);
}
