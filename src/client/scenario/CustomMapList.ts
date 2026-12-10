import {
  html,
  LitElement,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import { scenarioThumbnailUrl } from "./ScenarioName";
import {
  type CustomMapEntry,
  type DownloadedMap,
  myPublishedMaps,
  type ScenarioPlayError,
  scenarioPlayErrorKey,
} from "./ScenarioPicker";
import { listPublishedScenarios } from "./ScenariosApi";

/** The map picked from the list, and how its download is going. */
export interface CustomMapPick {
  entry: CustomMapEntry;
  download: DownloadedMap | "loading" | ScenarioPlayError;
}

/** How many shared maps a page loads (the API takes up to 50). */
const PAGE_SIZE = 20;

/**
 * The map picker's Custom tab in the Solo modal: published maps, the
 * player's own first, then everyone's. Picking one fires `custom-map-pick`
 * with its CustomMapEntry; the modal downloads it and passes the pick back
 * as `selected`, so it outlives the tab.
 */
@customElement("custom-map-list")
export class CustomMapList extends LitElement {
  /** Whether to list the player's own maps (a signed-in account). */
  @property({ type: Boolean }) signedIn = false;
  /** A game is starting: no other pick. */
  @property({ type: Boolean }) busy = false;
  @property({ attribute: false }) selected: CustomMapPick | null = null;

  @state() private mine: CustomMapEntry[] | "loading" | ScenarioPlayError =
    "loading";
  @state() private shared: CustomMapEntry[] = [];
  @state() private sharedState:
    | "loading"
    | "more"
    | "done"
    | ScenarioPlayError = "loading";
  // The page of shared maps "load more" asks for, from 1.
  private nextPage = 1;
  // Bumped when the element leaves the page, so a list that loads after is
  // dropped.
  private generation = 0;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.signedIn) void this.loadMine();
    void this.loadShared();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // Signing in while the list is open lists one's own maps then; the
    // first render's is connectedCallback's.
    if (changed.has("signedIn") && this.signedIn && this.hasUpdated) {
      void this.loadMine();
    }
  }

  disconnectedCallback(): void {
    this.generation++;
    super.disconnectedCallback();
  }

  private async loadMine(): Promise<void> {
    const generation = this.generation;
    this.mine = "loading";
    const list = await myPublishedMaps();
    if (generation !== this.generation) return;
    this.mine = list;
  }

  private async loadShared(): Promise<void> {
    const generation = this.generation;
    this.sharedState = "loading";
    const list = await listPublishedScenarios(this.nextPage, PAGE_SIZE, {
      kind: "map",
    });
    if (generation !== this.generation) return;
    if (typeof list === "string") {
      this.sharedState = list;
      return;
    }
    // Something published since the last page shifts this one down; skip
    // what is already listed.
    const listed = new Set(this.shared.map((s) => s.id));
    this.shared = [
      ...this.shared,
      ...list
        .filter((s) => !listed.has(s.id))
        .map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          version: s.latestVersion,
        })),
    ];
    this.nextPage++;
    this.sharedState = list.length < PAGE_SIZE ? "done" : "more";
  }

  private pick(entry: CustomMapEntry) {
    this.dispatchEvent(
      new CustomEvent<CustomMapEntry>("custom-map-pick", {
        detail: entry,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private message(key: string) {
    return html`<div class="text-sm text-white/50">${translateText(key)}</div>`;
  }

  private errorText(error: ScenarioPlayError) {
    return html`<div class="text-sm text-red-400" data-custom-map-error>
      ${translateText(scenarioPlayErrorKey(error))}
    </div>`;
  }

  private button(key: string, onClick: () => void, disabled = false) {
    return html`<button
      type="button"
      class="self-center px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors bg-white/5 hover:bg-white/10 text-white/80 border border-white/10 disabled:opacity-50"
      ?disabled=${disabled}
      @click=${onClick}
    >
      ${translateText(key)}
    </button>`;
  }

  private renderStatus(entry: CustomMapEntry): TemplateResult | null {
    const selected = this.selected;
    if (selected === null || selected.entry.id !== entry.id) return null;
    const { download } = selected;
    if (download === "loading") {
      return html`<div class="flex items-center gap-2 text-sm text-white/50">
        <div
          class="size-4 shrink-0 rounded-full border-2 border-white/20 border-t-white animate-spin"
        ></div>
        ${translateText("custom_maps.downloading")}
      </div>`;
    }
    if (typeof download === "string") {
      return html`<div class="flex items-center gap-3">
        <div class="flex-1">${this.errorText(download)}</div>
        ${this.button("scenario_picker.retry", () => this.pick(entry), this.busy)}
      </div>`;
    }
    return null;
  }

  private renderEntry(entry: CustomMapEntry): TemplateResult {
    const isSelected = this.selected?.entry.id === entry.id;
    return html`<li class="flex flex-col gap-2">
      <button
        type="button"
        class="w-full flex items-center gap-3 rounded-lg border p-3 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
          isSelected
            ? "bg-malibu-blue/20 border-malibu-blue/50"
            : "bg-white/5 border-white/10 hover:bg-white/10"
        }"
        aria-pressed=${isSelected}
        data-custom-map-id=${entry.id}
        ?disabled=${this.busy}
        @click=${() => this.pick(entry)}
      >
        <img
          class="w-20 h-14 shrink-0 rounded-md object-cover bg-black/30 border border-white/10"
          src=${scenarioThumbnailUrl(entry.id, entry.version)}
          alt=""
          loading="lazy"
        />
        <div class="flex-1 min-w-0">
          <div class="font-semibold text-white truncate">${entry.name}</div>
          ${
            entry.description === ""
              ? null
              : html`<div class="text-xs text-white/50 line-clamp-2">
                  ${entry.description}
                </div>`
          }
        </div>
      </button>
      ${this.renderStatus(entry)}
    </li>`;
  }

  private renderList(entries: CustomMapEntry[]): TemplateResult {
    return html`<ul class="flex flex-col gap-2">
      ${entries.map((e) => this.renderEntry(e))}
    </ul>`;
  }

  private heading(key: string) {
    return html`<h4
      class="text-xs font-bold text-white/40 uppercase tracking-widest pl-2"
    >
      ${translateText(key)}
    </h4>`;
  }

  private renderMine(): TemplateResult {
    const mine = this.mine;
    let body: TemplateResult;
    if (mine === "loading") {
      body = this.message("scenario_picker.loading");
    } else if (typeof mine === "string") {
      body = html`${this.errorText(mine)}
      ${
        // Signing in again is what fixes that one, not a retry.
        mine === "unauthorized"
          ? null
          : this.button("scenario_picker.retry", () => void this.loadMine())
      }`;
    } else if (mine.length === 0) {
      body = this.message("custom_maps.mine_empty");
    } else {
      body = this.renderList(mine);
    }
    return html`<div class="flex flex-col gap-2" data-my-maps>
      ${this.heading("custom_maps.mine")} ${body}
    </div>`;
  }

  private renderShared(): TemplateResult {
    const state = this.sharedState;
    const failed = state !== "loading" && state !== "more" && state !== "done";
    // The player's own maps are listed above, not again here.
    const own = new Set(
      Array.isArray(this.mine) ? this.mine.map((m) => m.id) : [],
    );
    const shared = this.shared.filter((s) => !own.has(s.id));
    let list: TemplateResult | null = null;
    if (shared.length > 0) {
      list = this.renderList(shared);
    } else if (state === "done") {
      list = this.message("custom_maps.shared_empty");
    } else if (state === "loading") {
      list = this.message("scenario_picker.loading");
    }
    const more = failed || (this.shared.length > 0 && state !== "done");
    return html`<div class="flex flex-col gap-2" data-shared-maps>
      ${this.heading("custom_maps.shared")} ${list}
      ${failed ? this.errorText(state) : null}
      ${
        more
          ? this.button(
              state === "loading"
                ? "scenario_picker.loading"
                : failed
                  ? "scenario_picker.retry"
                  : "scenario_picker.load_more",
              () => void this.loadShared(),
              state === "loading",
            )
          : null
      }
    </div>`;
  }

  render() {
    return html`<div class="flex flex-col gap-6">
      ${this.signedIn ? this.renderMine() : null} ${this.renderShared()}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "custom-map-list": CustomMapList;
  }
}
