import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { BaseModal } from "../components/BaseModal";
import { FeatureSeenController, newBadge } from "../components/NewBadge";
import { DEFAULT_TITLE_CLASS, modalHeader } from "../components/ui/ModalHeader";
import { desktopWorkshop } from "../DesktopShell";
import { featureSeen, markFeatureSeen } from "../NewFeatures";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { translateText } from "../Utils";
import {
  type BrowserPick,
  PLAY_SCENARIO_EVENT,
  type PlayScenarioRequest,
} from "./BrowserPick";
import {
  canOpenScenarioEditor,
  canUseScenarioEditor,
  scenarioEditorHash,
} from "./ScenarioEditorRoute";
import { apiErrorText, handOffNewDraft } from "./ScenarioEditorStart";
import { scenarioThumbnailUrl } from "./ScenarioName";
import {
  latestVersion,
  type ScenarioPlayError,
  scenarioPlayErrorKey,
  subscribedWorkshopItemsByKind,
  versionKind,
} from "./ScenarioPicker";
import {
  createScenario,
  downloadVersionDocument,
  getMyScenarioVote,
  getPublishedScenario,
  listMyScenarios,
  listPublishedScenarios,
  ratingPercent,
  reportScenario,
  SCENARIO_REPORT_REASONS,
  saveScenarioDocument,
  type ScenarioDetail,
  type ScenarioListQuery,
  type ScenarioReportReason,
  type ScenarioVote,
  voteOnScenario,
} from "./ScenariosApi";

/** The scenario editor DLC's Steam store page: what unlocks playing these. */
export const SCENARIO_DLC_URL = "https://store.steampowered.com/app/5037540/";

/** How many a page loads (the API takes up to 50). */
const PAGE_SIZE = 24;
/** How long typing pauses before the search runs. */
const SEARCH_DELAY_MS = 300;

type Tab = "scenarios" | "maps" | "mine" | "workshop";

/** A published entry, from the shared list or the player's own. */
interface Card {
  id: string;
  name: string;
  description: string;
  version: number;
  author?: string | null;
  kinds?: string[];
  mapWidth?: number | null;
  mapHeight?: number | null;
  nations?: number | null;
  players?: number;
  upvotes?: number;
  downvotes?: number;
  publishedAt?: string | null;
}

type Sort = "newest" | "played" | "rated";

/** The map size filter's buckets, in tiles. */
const SIZES = {
  small: { maxTiles: 500_000 },
  medium: { minTiles: 500_001, maxTiles: 2_000_000 },
  large: { minTiles: 2_000_001 },
} satisfies Record<string, ScenarioListQuery>;
type Size = keyof typeof SIZES | "";

/** The nation count filter's buckets. */
const NATION_COUNTS = {
  few: { maxNations: 10 },
  some: { minNations: 11, maxNations: 40 },
  many: { minNations: 41 },
} satisfies Record<string, ScenarioListQuery>;
type NationCount = keyof typeof NATION_COUNTS | "";

type VoteState = "idle" | "sending" | "own" | "sign_in" | "failed";

type ReportState =
  | "closed"
  | "open"
  | "sending"
  | "sent"
  | "own"
  | "sign_in"
  | "failed";

/**
 * Everyone's published scenarios and maps, the player's own, and in the
 * Steam app the ones they subscribe to on the Workshop: search, filter and
 * sort them, then open one to play it solo or host it. Playing
 * needs the scenario editor entitlement (the DLC); without it the detail
 * offers the DLC. Joining a friend's lobby on one stays free. Play solo and
 * Host fire PLAY_SCENARIO_EVENT, and the homepage opens that modal with the
 * pick made. Remix opens a new draft of the version's document in the
 * editor, credited to it.
 */
@customElement("scenario-browser-modal")
export class ScenarioBrowserModal extends BaseModal {
  protected routerName?: string = "scenarios";
  // The Solo and Host modals' picker: Select instead of Play solo and Host.
  protected picker = false;
  // Clears the editor button's "New" once the editor is opened elsewhere.
  protected featureSeenController = new FeatureSeenController(this);
  // The Steam shell's Workshop bridge; null hides the Workshop tab.
  private readonly workshop = desktopWorkshop();

  @state() private search = "";
  @state() private size: Size = "";
  @state() private nationCount: NationCount = "";
  @state() private sort: Sort = "newest";

  @state() private cards: Card[] = [];
  // "more" once a full page has loaded, so another may follow.
  @state() private listState: "loading" | "more" | "done" | ScenarioPlayError =
    "loading";
  @state() private detail: {
    card: Card;
    // An error when looking up what one's own entry plays as failed.
    kind: BrowserPick["kind"] | "loading" | ScenarioPlayError;
    // Its versions and credit; null until looked up, or if that failed.
    info: ScenarioDetail | null;
  } | null = null;
  // The player's vote on the detail's scenario, "loading" until looked up.
  @state() private myVote: ScenarioVote | "loading" = null;
  @state() private vote: VoteState = "idle";
  @state() private report: ReportState = "closed";
  @state() private remixing = false;
  @state() private remixError: string | null = null;
  @state() private userMe: UserMeResponse | false = false;
  // Thumbnails that failed to load.
  @state() private brokenThumbs = new Set<string>();

  private nextPage = 1;
  // Bumped on every reload, so a page that lands after one is dropped.
  private generation = 0;
  // Bumped on every detail opened, so a late lookup is dropped.
  private detailLoad = 0;
  private voteLoad = 0;
  private voteSent = 0;
  /** Per scenario, the latest vote whose counts are shown. */
  private countsFrom = new Map<string, number>();
  /** Per scenario, the newest vote still being sent. */
  private votesInFlight = new Map<string, number>();
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.userMe = lastUserMeResponse()?.response ?? false;
    document.addEventListener("userMeResponse", this.onUserMe);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.clearSearchTimer();
  }

  private onUserMe = (e: Event) => {
    const before = this.userMe === false ? false : this.userMe.player.publicId;
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
    const after = this.userMe === false ? false : this.userMe.player.publicId;
    // Another account (or none): the list of one's own was the old one's.
    if (before !== after && this.isModalOpen && this.tab === "mine") {
      this.closeDetail();
      this.reload();
    } else if (
      before !== after &&
      this.detail !== null &&
      this.tab !== "mine"
    ) {
      // The vote shown was the old account's (or none, before it loaded).
      this.loadMyVote(this.detail.card.id);
    }
  };

  protected modalConfig() {
    return {
      tabs: [
        {
          key: "scenarios",
          label: translateText("scenario_browser.tab_scenarios"),
        },
        { key: "maps", label: translateText("scenario_browser.tab_maps") },
        { key: "mine", label: translateText("scenario_browser.tab_mine") },
        ...(this.workshop === null
          ? []
          : [
              {
                key: "workshop",
                label: translateText("scenario_browser.tab_workshop"),
              },
            ]),
      ],
    };
  }

  protected onOpen(): void {
    markFeatureSeen("scenarios");
  }

  protected onTabEnter(): void {
    this.closeDetail();
    this.reload();
  }

  protected onClose(): void {
    this.clearSearchTimer();
    this.closeDetail();
  }

  private get tab(): Tab {
    return this.activeTab as Tab;
  }

  private clearSearchTimer() {
    if (this.searchTimer !== null) clearTimeout(this.searchTimer);
    this.searchTimer = null;
  }

  /** Drops the list and loads it again from the first page. */
  private reload() {
    this.generation++;
    this.cards = [];
    this.nextPage = 1;
    void (this.tab === "mine"
      ? this.loadMine()
      : this.tab === "workshop"
        ? this.loadWorkshop()
        : this.loadPage());
  }

  private query(): ScenarioListQuery {
    return {
      ...(this.tab === "maps" ? { kind: "map" as const } : {}),
      ...(this.search.trim() === "" ? {} : { search: this.search }),
      ...(this.sort === "newest" ? {} : { sort: this.sort }),
      ...(this.size === "" ? {} : SIZES[this.size]),
      ...(this.nationCount === "" ? {} : NATION_COUNTS[this.nationCount]),
    };
  }

  private async loadPage(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    const list = await listPublishedScenarios(
      this.nextPage,
      PAGE_SIZE,
      this.query(),
    );
    if (generation !== this.generation) return;
    if (typeof list === "string") {
      this.listState = list;
      return;
    }
    // Something published since the last page shifts this one down; skip
    // what is already listed.
    const listed = new Set(this.cards.map((c) => c.id));
    this.cards = [
      ...this.cards,
      ...list
        .filter((s) => !listed.has(s.id))
        .map((s) => ({ ...s, version: s.latestVersion })),
    ];
    this.nextPage++;
    this.listState = list.length < PAGE_SIZE ? "done" : "more";
  }

  private async loadMine(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    const list = await listMyScenarios();
    if (generation !== this.generation) return;
    if (typeof list === "string") {
      this.listState = list;
      return;
    }
    // A draft never published has nothing to play.
    this.cards = list.flatMap((s) =>
      s.latestVersion === null ? [] : [{ ...s, version: s.latestVersion }],
    );
    this.listState = "done";
  }

  /**
   * The scenarios and maps the player subscribes to on the Workshop. Loaded
   * on every entry to the tab: subscriptions change in the Steam overlay.
   */
  private async loadWorkshop(): Promise<void> {
    const generation = this.generation;
    this.listState = "loading";
    // The tab is only offered with the bridge.
    const workshop = this.workshop!;
    const byKind = await subscribedWorkshopItemsByKind(workshop);
    if (generation !== this.generation) return;
    const lists = (["scenario", "map"] as const).map((kind) => {
      const list = byKind[kind];
      return list === "request_failed"
        ? list
        : list.map((e): Card => ({ ...e, kinds: [kind] }));
    });
    const found = lists.flatMap((l) => (l === "request_failed" ? [] : l));
    // As each list does: a Retry rather than "subscribes to nothing".
    if (found.length === 0 && lists.includes("request_failed")) {
      this.listState = "request_failed";
      return;
    }
    this.cards = [...new Map(found.map((c) => [c.id, c])).values()];
    this.listState = "done";
  }

  /** The cards to show: the player's own are searched here, by name. */
  private shown(): Card[] {
    const search = this.search.trim().toLowerCase();
    if (this.tab !== "mine" || search === "") return this.cards;
    return this.cards.filter((c) => c.name.toLowerCase().includes(search));
  }

  private onSearchInput(e: Event) {
    this.search = (e.target as HTMLInputElement).value;
    if (this.tab === "mine") return;
    // The listed pages are the old search's: drop any still loading, and
    // hold Load more until the new search runs.
    this.generation++;
    this.listState = "loading";
    this.clearSearchTimer();
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.reload();
    }, SEARCH_DELAY_MS);
  }

  private setFilter(apply: () => void) {
    apply();
    this.reload();
  }

  private openDetail(card: Card) {
    const load = ++this.detailLoad;
    this.report = "closed";
    this.vote = "idle";
    this.myVote = null;
    this.remixing = false;
    this.remixError = null;
    const mine = this.tab === "mine";
    this.detail = {
      card,
      // The list of one's own doesn't say what the latest version plays as.
      kind: mine
        ? "loading"
        : this.tab === "maps" ||
            (this.tab === "workshop" && card.kinds?.includes("map"))
          ? "map"
          : "scenario",
      info: null,
    };
    // One's own can't be voted on.
    if (!mine) this.loadMyVote(card.id);
    // Its versions also say what can be remixed, and what it remixes.
    void getPublishedScenario(card.id).then((d) => {
      if (load !== this.detailLoad || this.detail === null) return;
      // A vote cast meanwhile has newer counts than the card opened with.
      const { card } = this.detail;
      if (typeof d === "string") {
        // Only one's own needs them to play.
        if (mine) this.detail = { card, kind: d, info: null };
        return;
      }
      let shownCard = card;
      let kind = this.detail.kind;
      if (mine) {
        // A newer version may have been published since the list loaded.
        const latest = latestVersion(d);
        shownCard = { ...card, version: latest.version };
        // A scenario's map plays too, but the scenario is what it was made
        // as.
        kind = versionKind(latest);
      }
      this.detail = { card: shownCard, kind, info: d };
    });
  }

  /**
   * Looks up the player's vote on the open detail. A failed lookup shows
   * `known` (no vote by default; voting still works).
   */
  private loadMyVote(id: string, known: ScenarioVote = null) {
    const load = this.detailLoad;
    const lookup = ++this.voteLoad;
    this.vote = "idle";
    this.myVote = "loading";
    void getMyScenarioVote(id).then((v) => {
      if (load !== this.detailLoad || lookup !== this.voteLoad) return;
      this.myVote = v === "up" || v === "down" || v === null ? v : known;
    });
  }

  private closeDetail() {
    this.detailLoad++;
    this.detail = null;
    this.report = "closed";
  }

  private choose(pick: BrowserPick) {
    this.dispatchEvent(
      new CustomEvent<BrowserPick>("browser-pick", {
        detail: pick,
        bubbles: true,
        composed: true,
      }),
    );
    this.close();
  }

  private play(mode: PlayScenarioRequest["mode"], pick: BrowserPick) {
    document.dispatchEvent(
      new CustomEvent<PlayScenarioRequest>(PLAY_SCENARIO_EVENT, {
        detail: { mode, pick },
      }),
    );
  }

  /** The version shown, if its document is stored to remix. */
  private remixVersion(): number | null {
    const { card, info } = this.detail!;
    const shown = info?.versions.find((v) => v.version === card.version);
    return shown?.hasDocument === true ? shown.version : null;
  }

  /**
   * Creates a draft of the version's document, credited to it, and opens
   * it in the editor as the editor's modal opens a new draft.
   */
  private async remix(id: string, version: number) {
    if (this.remixing) return;
    const load = this.detailLoad;
    const current = () => load === this.detailLoad;
    this.remixing = true;
    this.remixError = null;
    try {
      const doc = await downloadVersionDocument(id, version);
      if (doc === null || typeof doc === "string") {
        if (current()) {
          this.remixError = translateText("scenario_browser.remix_failed");
        }
        return;
      }
      const created = await createScenario(doc.meta, {
        scenarioId: id,
        version,
      });
      if (typeof created === "string") {
        if (current()) this.remixError = apiErrorText(created);
        return;
      }
      // Kept even if the detail closed meanwhile: the draft is in the
      // editor's list, and opens with this document.
      handOffNewDraft({ id: created.id, doc });
      if (current() && this.isModalOpen) {
        window.location.hash = scenarioEditorHash(created.id);
      } else {
        // No editor opens it to save it, so a reload would leave it blank.
        const saved = await saveScenarioDocument(created.id, doc);
        if (typeof saved === "string") {
          console.warn("scenario browser: saving the remix failed:", saved);
        }
      }
    } catch (e) {
      console.error("scenario browser: remixing failed:", e);
      if (current()) {
        this.remixError = translateText("scenario_browser.remix_failed");
      }
    } finally {
      if (current()) this.remixing = false;
    }
  }

  /** Votes `vote`, or takes the vote back when it's the one already cast. */
  private async castVote(card: Card, vote: "up" | "down") {
    const load = this.detailLoad;
    // A lookup since then (another account) makes this result stale.
    const lookup = this.voteLoad;
    const current = () => load === this.detailLoad && lookup === this.voteLoad;
    const next = this.myVote === vote ? null : vote;
    const sent = ++this.voteSent;
    this.votesInFlight.set(card.id, sent);
    this.vote = "sending";
    const result = await voteOnScenario(card.id, next);
    if (this.votesInFlight.get(card.id) === sent) {
      this.votesInFlight.delete(card.id);
    }
    if (typeof result === "string") {
      if (!current()) return;
      // An earlier vote may have landed meanwhile: show what's stored.
      if (this.detail?.card.id === card.id) {
        this.loadMyVote(
          card.id,
          this.myVote === "loading" ? null : this.myVote,
        );
      }
      this.vote =
        result === "own_scenario"
          ? "own"
          : result === "unauthorized"
            ? "sign_in"
            : "failed";
      return;
    }
    // The vote is stored even if the player went back (or reopened it)
    // meanwhile, unless a later vote's counts are already in.
    if ((this.countsFrom.get(card.id) ?? 0) < sent) {
      this.countsFrom.set(card.id, sent);
      const counts = { upvotes: result.upvotes, downvotes: result.downvotes };
      this.cards = this.cards.map((c) =>
        c.id === card.id ? { ...c, ...counts } : c,
      );
      if (this.detail?.card.id === card.id) {
        this.detail = {
          ...this.detail,
          card: { ...this.detail.card, ...counts },
        };
      }
    }
    if (!current()) {
      // Reopened (or another account) since: a lookup sent before this
      // vote was stored may have missed it. A newer vote on it still being
      // sent settles it itself.
      if (
        !this.votesInFlight.has(card.id) &&
        this.detail?.card.id === card.id
      ) {
        this.loadMyVote(card.id);
      }
      return;
    }
    this.myVote = result.vote;
    this.vote = "idle";
  }

  private async sendReport(card: Card, reason: ScenarioReportReason) {
    const load = this.detailLoad;
    this.report = "sending";
    const result = await reportScenario(card.id, reason, card.version);
    if (load !== this.detailLoad) return;
    this.report =
      result === true
        ? "sent"
        : result === "own_scenario"
          ? "own"
          : result === "unauthorized"
            ? "sign_in"
            : "failed";
  }

  // ---- Rendering ----

  protected renderHeaderSlot(): TemplateResult {
    return modalHeader({
      // Marked alpha so players expect rough edges.
      titleContent: html`<span class="flex items-center gap-3">
        <span class=${DEFAULT_TITLE_CLASS}
          >${translateText("scenario_browser.title")}</span
        >
        <span
          data-alpha-badge
          class="shrink-0 rounded-full border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-amber-300"
          >${translateText("scenario_browser.alpha")}</span
        >
      </span>`,
      onBack: () => (this.detail === null ? this.close() : this.closeDetail()),
      ariaLabel: translateText("common.back"),
      rightContent: this.renderEditorButton(),
    });
  }

  // The way into the editor, for the accounts that have it in this app.
  private renderEditorButton(): TemplateResult | undefined {
    if (this.picker || !canOpenScenarioEditor(this.userMe)) return undefined;
    return html`<button
      type="button"
      class="relative px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors bg-blue-600 hover:bg-blue-500 text-white"
      data-open-editor
      @click=${() => (window.location.hash = "modal=scenario-editor")}
    >
      ${translateText("scenario_browser.open_editor")}
      ${
        featureSeen("scenario-editor")
          ? null
          : newBadge("absolute -top-2 -right-2")
      }
    </button>`;
  }

  protected renderBody(): TemplateResult {
    return html`<div class="flex flex-col gap-4 p-4 lg:p-6">
      ${this.detail === null ? this.renderBrowse() : this.renderDetail()}
    </div>`;
  }

  private renderBrowse(): TemplateResult {
    // The Workshop list is short and its own: nothing to search or filter.
    return html`${this.tab === "workshop" ? null : this.renderFilters()}
      <div class="flex flex-col gap-3" data-scenario-list>
        ${this.renderCards()} ${this.renderListFooter()}
      </div>`;
  }

  private select<T extends string>(
    label: string,
    value: T,
    options: [T, string][],
    onChange: (value: T) => void,
  ): TemplateResult {
    return html`<select
      class="rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white"
      aria-label=${label}
      .value=${value}
      @change=${(e: Event) =>
        onChange((e.target as HTMLSelectElement).value as T)}
    >
      ${options.map(
        ([key, labelKey]) =>
          html`<option
            class="bg-gray-900"
            value=${key}
            ?selected=${key === value}
          >
            ${translateText(labelKey)}
          </option>`,
      )}
    </select>`;
  }

  private renderFilters(): TemplateResult {
    const placeholder = translateText("scenario_browser.search_placeholder");
    return html`<div class="flex flex-wrap gap-2" data-filters>
      <input
        type="search"
        class="flex-1 min-w-48 rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white placeholder-white/40"
        placeholder=${placeholder}
        aria-label=${placeholder}
        maxlength="64"
        .value=${this.search}
        @input=${(e: Event) => this.onSearchInput(e)}
        data-search
      />
      ${
        // The player's own list has no filters server-side, and is short.
        this.tab === "mine"
          ? null
          : html`${this.select<Size>(
              translateText("scenario_browser.size_any"),
              this.size,
              [
                ["", "scenario_browser.size_any"],
                ["small", "scenario_browser.size_small"],
                ["medium", "scenario_browser.size_medium"],
                ["large", "scenario_browser.size_large"],
              ],
              (v) => this.setFilter(() => (this.size = v)),
            )}
            ${this.select<NationCount>(
              translateText("scenario_browser.nations_any"),
              this.nationCount,
              [
                ["", "scenario_browser.nations_any"],
                ["few", "scenario_browser.nations_few"],
                ["some", "scenario_browser.nations_some"],
                ["many", "scenario_browser.nations_many"],
              ],
              (v) => this.setFilter(() => (this.nationCount = v)),
            )}
            ${this.select<Sort>(
              translateText("scenario_browser.sort_newest"),
              this.sort,
              [
                ["newest", "scenario_browser.sort_newest"],
                ["played", "scenario_browser.sort_played"],
                ["rated", "scenario_browser.sort_rated"],
              ],
              (v) => this.setFilter(() => (this.sort = v)),
            )}`
      }
    </div>`;
  }

  private message(key: string): TemplateResult {
    return html`<div class="text-sm text-white/50">${translateText(key)}</div>`;
  }

  private renderCards(): TemplateResult | null {
    const cards = this.shown();
    if (cards.length > 0) {
      return html`<ul
        class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]"
      >
        ${cards.map((c) => this.renderCard(c))}
      </ul>`;
    }
    if (this.listState === "loading") {
      return this.message("scenario_picker.loading");
    }
    if (this.listState === "done") {
      return this.message(
        this.tab === "mine" && this.cards.length === 0
          ? "scenario_picker.mine_empty"
          : this.tab === "workshop"
            ? "scenario_browser.workshop_empty"
            : "scenario_browser.empty",
      );
    }
    return null;
  }

  private renderListFooter(): TemplateResult | null {
    const state = this.listState;
    if (state === "done") return null;
    const failed = state !== "loading" && state !== "more";
    if (!failed && this.cards.length === 0) return null;
    // Signing in again is what fixes that one, not a retry.
    const retry = failed && state !== "unauthorized";
    return html`${
      failed
        ? html`<div class="text-sm text-red-400" data-scenario-error>
            ${translateText(scenarioPlayErrorKey(state))}
          </div>`
        : null
    }
    ${
      failed && !retry
        ? null
        : html`<button
            type="button"
            class="self-center px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
            data-load-more
            ?disabled=${state === "loading"}
            @click=${() =>
              // A failed first page or own list starts over; a failed
              // later page asks for that page again.
              this.cards.length === 0 || this.tab === "mine"
                ? this.reload()
                : void this.loadPage()}
          >
            ${translateText(
              state === "loading"
                ? "scenario_picker.loading"
                : retry
                  ? "scenario_picker.retry"
                  : "scenario_picker.load_more",
            )}
          </button>`
    }`;
  }

  private thumbnail(card: Card, size: string): TemplateResult {
    const key = `${card.id}:${card.version}`;
    if (this.brokenThumbs.has(key)) {
      return html`<div
        class="${size} rounded-md bg-white/5 border border-white/10 flex items-center justify-center text-white/30"
        data-thumbnail-placeholder
      >
        <svg
          class="w-8 h-8"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" />
        </svg>
      </div>`;
    }
    return html`<img
      class="${size} rounded-md object-cover bg-black/30 border border-white/10"
      src=${scenarioThumbnailUrl(card.id, card.version)}
      alt=""
      loading="lazy"
      @error=${() => {
        this.brokenThumbs = new Set(this.brokenThumbs).add(key);
      }}
    />`;
  }

  /** The card's facts that are known, as short labels. */
  private facts(card: Card): string[] {
    const facts: string[] = [];
    if (card.mapWidth && card.mapHeight) {
      facts.push(`${card.mapWidth}×${card.mapHeight}`);
    }
    if (typeof card.nations === "number") {
      facts.push(
        translateText("scenario_browser.nation_count", { count: card.nations }),
      );
    }
    if (typeof card.players === "number") {
      facts.push(
        translateText("scenario_browser.player_count", { count: card.players }),
      );
    }
    if (
      typeof card.upvotes === "number" &&
      typeof card.downvotes === "number"
    ) {
      const percent = ratingPercent(card.upvotes, card.downvotes);
      facts.push(
        percent === null
          ? translateText("scenario_browser.not_rated")
          : translateText("scenario_browser.rating", { percent }),
      );
    }
    if (card.publishedAt) {
      facts.push(
        translateText("scenario_browser.published", {
          date: new Date(card.publishedAt).toLocaleDateString(),
        }),
      );
    }
    return facts;
  }

  private badges(card: Card): TemplateResult[] {
    return (card.kinds ?? [])
      .filter((k) => k === "scenario" || k === "map")
      .map(
        (k) =>
          html`<span
            class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
              k === "map"
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-sky-500/20 text-sky-300"
            }"
            data-kind=${k}
            >${translateText(`scenario_browser.badge_${k}`)}</span
          >`,
      );
  }

  private author(card: Card): TemplateResult | null {
    // The player's own list doesn't name its author: it's them.
    if (card.author === undefined) return null;
    return html`<div class="text-xs text-white/60 truncate">
      ${
        card.author === null
          ? translateText("scenario_browser.unknown_author")
          : translateText("scenario_browser.by_author", { author: card.author })
      }
    </div>`;
  }

  private renderCard(card: Card): TemplateResult {
    return html`<li>
      <button
        type="button"
        class="w-full h-full flex flex-col gap-2 rounded-lg bg-white/5 border border-white/10 p-3 text-left transition-colors hover:bg-white/10"
        data-scenario-id=${card.id}
        @click=${() => this.openDetail(card)}
      >
        ${this.thumbnail(card, "w-full aspect-[16/9]")}
        <div class="flex items-center gap-2 min-w-0">
          <div class="flex-1 font-semibold text-white truncate">
            ${card.name}
          </div>
          ${this.badges(card)}
        </div>
        ${this.author(card)}
        <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-white/50">
          ${this.facts(card).map((f) => html`<span>${f}</span>`)}
        </div>
      </button>
    </li>`;
  }

  private renderDetail(): TemplateResult {
    const { card, kind, info } = this.detail!;
    return html`<div class="flex flex-col gap-4" data-scenario-detail>
      <div class="flex flex-col lg:flex-row gap-4">
        ${this.thumbnail(card, "w-full lg:w-96 aspect-[16/9] shrink-0")}
        <div class="flex flex-col gap-2 min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="text-xl font-bold text-white break-words">
              ${card.name}
            </h2>
            ${this.badges(card)}
          </div>
          ${this.author(card)}
          ${
            info?.remixedFrom
              ? html`<div
                  class="text-xs text-white/60 truncate"
                  data-remixed-from
                >
                  ${translateText("scenario_browser.remixed_from", {
                    name: info.remixedFrom.name,
                  })}
                </div>`
              : null
          }
          ${
            card.description === ""
              ? null
              : html`<p class="text-sm text-white/70 whitespace-pre-line">
                  ${card.description}
                </p>`
          }
          <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-white/50">
            ${this.facts(card).map((f) => html`<span>${f}</span>`)}
          </div>
        </div>
      </div>
      ${
        kind === "loading"
          ? this.message("scenario_picker.loading")
          : kind === "scenario" || kind === "map"
            ? this.renderPlay(card, kind)
            : this.renderLookupError(card, kind)
      }
      ${this.tab === "mine" ? null : this.renderVote(card)}
      ${this.tab === "mine" ? null : this.renderReport(card)}
    </div>`;
  }

  private renderLookupError(
    card: Card,
    error: ScenarioPlayError,
  ): TemplateResult {
    return html`<div class="flex flex-wrap items-center gap-3">
      <div class="text-sm text-red-400" data-scenario-error>
        ${translateText(scenarioPlayErrorKey(error))}
      </div>
      <button
        type="button"
        class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10"
        data-retry-detail
        @click=${() => this.openDetail(card)}
      >
        ${translateText("scenario_picker.retry")}
      </button>
    </div>`;
  }

  private renderPlay(card: Card, kind: BrowserPick["kind"]): TemplateResult {
    if (!canUseScenarioEditor(this.userMe)) {
      return html`<div
        class="flex flex-wrap items-center gap-3 rounded-lg bg-amber-500/10 border border-amber-500/30 p-3"
        data-dlc-offer
      >
        <div class="flex-1 text-sm text-amber-100">
          ${translateText("scenario_browser.dlc_needed")}
        </div>
        <a
          class="px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider bg-amber-500 hover:bg-amber-400 text-black"
          href=${SCENARIO_DLC_URL}
          target="_blank"
          rel="noopener"
          >${translateText("scenario_browser.get_dlc")}</a
        >
      </div>`;
    }
    const pick: BrowserPick = {
      kind,
      entry: {
        id: card.id,
        name: card.name,
        description: card.description,
        version: card.version,
      },
    };
    const button =
      "px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors";
    if (this.picker) {
      return html`<button
        type="button"
        class="${button} self-start bg-blue-600 hover:bg-blue-500 text-white"
        data-select
        @click=${() => this.choose(pick)}
      >
        ${translateText("scenario_browser.select")}
      </button>`;
    }
    return html`<div class="flex flex-wrap gap-2">
      <button
        type="button"
        class="${button} bg-blue-600 hover:bg-blue-500 text-white"
        data-play-solo
        @click=${() => this.play("solo", pick)}
      >
        ${translateText("scenario_browser.play_solo")}
      </button>
      <button
        type="button"
        class="${button} bg-white/10 hover:bg-white/20 text-white border border-white/10"
        data-host
        @click=${() => this.play("host", pick)}
      >
        ${translateText("scenario_browser.host")}
      </button>
      ${this.renderRemix(card, button)}
    </div>`;
  }

  private renderRemix(card: Card, button: string): TemplateResult | null {
    // Remixing opens the editor, which only the Steam app offers.
    if (!canOpenScenarioEditor(this.userMe)) return null;
    const version = this.remixVersion();
    if (version === null) return null;
    return html`<button
        type="button"
        class="${button} bg-white/10 hover:bg-white/20 text-white border border-white/10 disabled:opacity-50"
        data-remix
        ?disabled=${this.remixing}
        @click=${() => void this.remix(card.id, version)}
      >
        ${translateText(
          this.remixing
            ? "scenario_browser.remixing"
            : "scenario_browser.remix",
        )}
      </button>
      ${
        this.remixError === null
          ? null
          : html`<div class="w-full text-sm text-red-400" data-remix-error>
              ${this.remixError}
            </div>`
      }`;
  }

  private renderVote(card: Card): TemplateResult {
    const thumb = (vote: "up" | "down", count: number | undefined) => {
      const pressed = this.myVote === vote;
      return html`<button
        type="button"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-colors border disabled:opacity-50 ${
          pressed
            ? "bg-blue-600/30 border-blue-400/60 text-white"
            : "bg-white/5 hover:bg-white/10 border-white/10 text-white/80"
        }"
        data-vote=${vote}
        aria-pressed=${pressed ? "true" : "false"}
        aria-label=${translateText(`scenario_browser.vote_${vote}`)}
        title=${translateText(`scenario_browser.vote_${vote}`)}
        ?disabled=${this.myVote === "loading" || this.vote === "sending"}
        @click=${() => void this.castVote(card, vote)}
      >
        <svg
          class="w-4 h-4 ${vote === "down" ? "rotate-180" : ""}"
          viewBox="0 0 24 24"
          fill=${pressed ? "currentColor" : "none"}
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path
            d="M7 10v11H3V10h4zm0 0 4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.1 21H7"
          />
        </svg>
        ${count === undefined ? null : html`<span>${count}</span>`}
      </button>`;
    };
    const vote = this.vote;
    return html`<div class="flex flex-wrap items-center gap-2" data-votes>
      ${thumb("up", card.upvotes)} ${thumb("down", card.downvotes)}
      ${
        vote === "idle" || vote === "sending"
          ? null
          : html`<div class="text-sm text-red-400" data-vote-result=${vote}>
              ${translateText(`scenario_browser.vote_${vote}`)}
            </div>`
      }
    </div>`;
  }

  private renderReport(card: Card): TemplateResult {
    const report = this.report;
    if (report === "closed") {
      return html`<button
        type="button"
        class="self-start text-xs text-white/50 hover:text-white underline"
        data-report
        @click=${() => (this.report = "open")}
      >
        ${translateText("scenario_browser.report")}
      </button>`;
    }
    if (report === "open" || report === "sending") {
      return html`<div class="flex flex-col gap-2" data-report-reasons>
        <div class="text-sm text-white/70">
          ${translateText("scenario_browser.report_title")}
        </div>
        <div class="flex flex-wrap gap-2">
          ${SCENARIO_REPORT_REASONS.map(
            (reason) =>
              html`<button
                type="button"
                class="px-3 py-1.5 rounded-lg text-xs transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
                data-reason=${reason}
                ?disabled=${report === "sending"}
                @click=${() => void this.sendReport(card, reason)}
              >
                ${translateText(`scenario_browser.report_reason.${reason}`)}
              </button>`,
          )}
          <button
            type="button"
            class="px-3 py-1.5 rounded-lg text-xs text-white/50 hover:text-white"
            ?disabled=${report === "sending"}
            @click=${() => (this.report = "closed")}
          >
            ${translateText("common.cancel")}
          </button>
        </div>
      </div>`;
    }
    return html`<div
      class="text-sm ${report === "sent" ? "text-white/70" : "text-red-400"}"
      data-report-result=${report}
    >
      ${translateText(`scenario_browser.report_${report}`)}
    </div>`;
  }
}

/**
 * The browser as the Solo and Host modals' picker: opened over them (as a
 * page it would close them), with one Select button that fires
 * `browser-pick` and closes. Its own tag, so the modal router's
 * #modal=scenarios still finds the page.
 *
 * It renders into a <div> of its own under <body>, like ConfirmDialog: the
 * page it sits in is a stacking context below the site's nav and footer, so
 * in there its full-screen overlay had both drawn over its first and last
 * rows.
 */
@customElement("scenario-browser-picker")
export class ScenarioBrowserPicker extends ScenarioBrowserModal {
  protected routerName = undefined;
  protected picker = true;

  createRenderRoot() {
    return document.createElement("div");
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.body.append(this.renderRoot);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    (this.renderRoot as HTMLElement).remove();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "scenario-browser-picker": ScenarioBrowserPicker;
  }
}
